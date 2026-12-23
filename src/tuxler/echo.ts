/**
 * The shared IP-echo probe used by Tuxler Exit verification and P2P exit-fill.
 *
 * A caller injects the dial (a relay tunnel or an upstream proxy), an optional
 * abort signal, and an optional redactor so credentials never reach a detail.
 * The response parser is one implementation: plain HTTP/1.1 GET with a capped
 * header and body, decoding the endpoint's `{ success, ip, country_code }` JSON.
 */
import net from "node:net";
import type { Duplex } from "node:stream";

import type { ProbeEndpoint, ProbeResult } from "../tree.ts";

/** The default IP echo endpoint; `EXIT_PROBE_URL` overrides it. */
export const ECHO_DEFAULT_URL = "http://ipwho.is/";
/** Per-probe timeout for Tuxler and P2P liveness probes. */
export const ECHO_PROBE_TIMEOUT_MS = 5_000;

const ECHO_MAX_HEADER_BYTES = 16 * 1024;
const ECHO_MAX_BODY_BYTES = 64 * 1024;

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface EchoEndpointInput {
  endpoint: ProbeEndpoint | null;
  timeoutMs: number;
  dial: (target: { host: string; port: number }) => Promise<Duplex>;
  signal?: AbortSignal;
  /** Redact credentials from returned error details; identity by default. */
  redact?: (text: string) => string;
}

/** Connect through the injected dialer and read one echo endpoint answer. */
export async function probeEchoEndpoint(input: EchoEndpointInput): Promise<ProbeResult> {
  const endpoint = input.endpoint;
  if (endpoint === null) {
    return {
      kind: "endpoint",
      detail: "EXIT_PROBE_URL must be an http:// URL; https:// needs a TLS client",
    };
  }
  if (input.signal?.aborted === true) {
    return { kind: "tunnel", detail: "connect aborted" };
  }
  const redact = input.redact ?? ((text: string) => text);
  let stream: Duplex;
  try {
    stream = await input.dial({ host: endpoint.host, port: endpoint.port });
  } catch (error) {
    return { kind: "tunnel", detail: `dial: ${redact(errorDetail(error))}` };
  }

  const request =
    `GET ${endpoint.path} HTTP/1.1\r\n` +
    `Host: ${endpoint.host}\r\n` +
    `Connection: close\r\n` +
    `User-Agent: tuxpool-exit-probe\r\n\r\n`;

  return new Promise<ProbeResult>((resolve) => {
    let settled = false;
    let buffer = Buffer.alloc(0);
    const finish = (result: ProbeResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      stream.destroy();
      resolve(result);
    };
    const onAbort = (): void => finish({ kind: "timeout", detail: "connect aborted" });
    input.signal?.addEventListener("abort", onAbort, { once: true });
    // This timer settles the promise the caller awaits, so it must not be unref'd.
    const timer = setTimeout(
      () => finish({ kind: "timeout", detail: "timeout" }),
      Math.max(1, input.timeoutMs),
    );

    const parse = (): void => {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (buffer.length > ECHO_MAX_HEADER_BYTES) {
          finish({ kind: "endpoint", detail: "response headers too large" });
        }
        return;
      }
      const header = buffer.subarray(0, headerEnd).toString("latin1");
      const lines = header.split("\r\n");
      const status = /^HTTP\/\d\.\d\s+(\d{3})/.exec(lines[0] ?? "");
      if (status === null) {
        finish({ kind: "endpoint", detail: "bad HTTP status line" });
        return;
      }
      const code = Number(status[1]);
      const lengthLine = lines
        .slice(1)
        .find((line: string) => line.toLowerCase().startsWith("content-length:"));
      if (lengthLine === undefined) {
        finish({ kind: "endpoint", detail: "response had no Content-Length" });
        return;
      }
      const length = Number(lengthLine.slice(lengthLine.indexOf(":") + 1).trim());
      if (!Number.isInteger(length) || length < 0) {
        finish({ kind: "endpoint", detail: "response had a bad Content-Length" });
        return;
      }
      if (length > ECHO_MAX_BODY_BYTES) {
        finish({ kind: "endpoint", detail: "response body exceeded the 64 KiB cap" });
        return;
      }
      const bodyStart = headerEnd + 4;
      if (buffer.length < bodyStart + length) return;
      if (code !== 200) {
        finish({ kind: "endpoint", detail: `endpoint answered HTTP ${code}` });
        return;
      }
      let body: unknown;
      try {
        body = JSON.parse(buffer.subarray(bodyStart, bodyStart + length).toString("utf8"));
      } catch {
        finish({ kind: "endpoint", detail: "endpoint body was not JSON" });
        return;
      }
      if (body === null || typeof body !== "object" || Array.isArray(body)) {
        finish({ kind: "endpoint", detail: "endpoint JSON was not an object" });
        return;
      }
      const record = body as Record<string, unknown>;
      const seenIp = typeof record.ip === "string" ? record.ip.trim() : null;
      const seenCountry =
        typeof record.country_code === "string"
          ? record.country_code.trim().toUpperCase()
          : null;
      if (record.success !== true) {
        finish({
          kind: "mismatch",
          ip: seenIp,
          country: seenCountry,
          detail: "endpoint did not confirm success",
        });
        return;
      }
      if (seenIp === null || net.isIP(seenIp) === 0) {
        finish({
          kind: "mismatch",
          ip: seenIp,
          country: seenCountry,
          detail: "endpoint did not name a valid echoed IP",
        });
        return;
      }
      finish({ kind: "ok", ip: seenIp, country: seenCountry });
    };

    stream.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      parse();
    });
    const closed = (): void =>
      finish({ kind: "tunnel", detail: "tunnel closed before the echo answered" });
    stream.on("end", closed);
    stream.on("close", closed);
    stream.on("error", (error: Error) =>
      finish({ kind: "tunnel", detail: `tunnel read: ${redact(errorDetail(error))}` }),
    );
    try {
      stream.write(request);
    } catch (error) {
      finish({ kind: "tunnel", detail: `tunnel write: ${redact(errorDetail(error))}` });
    }
  });
}
