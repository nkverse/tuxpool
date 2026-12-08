/**
 * The SOCKS5 client frames, parsed without a socket.
 *
 * The Gateway listener and the future Router read the same greeting and
 * username/password bytes, so the rules live here once: what completes a frame,
 * where a declared length ends, and which input is refused instead of guessed
 * at. This module owns no socket, timer, logger or environment; a caller hands
 * it the bytes it has and trims the buffer by `consumed` when a frame completes.
 *
 * A short buffer is `incomplete`, because more bytes may still arrive. Once the
 * peer can send no more (`atEnd`), a short frame becomes `length` malformed, so
 * a half-closed handshake is refused rather than parked forever.
 */

export const SOCKS_VERSION = 0x05;
export const AUTH_VERSION = 0x01;
export const METHOD_NO_AUTH = 0x00;
export const METHOD_USERNAME_PASSWORD = 0x02;

/** The destination of one CONNECT, after the address type is decoded. */
export interface SocksTarget {
  host: string;
  port: number;
}

export interface SocksParsedOptions {
  /**
   * Longest declared field this caller will hold. Defaults to the wire's own
   * 255-byte limit; a caller that knows shorter fields (a Lease id, a token)
   * can lower it and have the excess refused instead of buffered.
   */
  maxFieldBytes?: number;
  /** No more bytes can arrive: a still-short frame is malformed, not incomplete. */
  atEnd?: boolean;
}

export interface SocksGreetingInput extends SocksParsedOptions {
  stage: "greeting";
  /** Methods this endpoint can speak; a greeting offering none is malformed. */
  methods: readonly number[];
}

export interface SocksAuthInput extends SocksParsedOptions {
  stage: "auth";
}

export interface SocksConnectInput extends SocksParsedOptions {
  stage: "connect";
}

export type SocksParseInput = SocksGreetingInput | SocksAuthInput | SocksConnectInput;

export interface SocksGreetingFrame {
  kind: "greeting";
  methods: readonly number[];
  /** The method both sides will speak. */
  method: number;
  /** Bytes this frame used; the rest belongs to the next stage. */
  consumed: number;
}

export interface SocksAuthFrame {
  kind: "auth";
  username: string;
  password: string;
  consumed: number;
}

export interface SocksConnectFrame {
  kind: "connect";
  command: number;
  target: SocksTarget;
  /** Bytes the client sent after the request; they belong to the tunnel. */
  rest: Buffer;
  consumed: number;
}

export interface SocksIncompleteFrame {
  kind: "incomplete";
}

export type SocksMalformedReason =
  | "version"
  | "method"
  | "length"
  | "oversized"
  | "address-type";

export interface SocksMalformedFrame {
  kind: "malformed";
  reason: SocksMalformedReason;
}

export type SocksFrame =
  | SocksGreetingFrame
  | SocksAuthFrame
  | SocksConnectFrame
  | SocksIncompleteFrame
  | SocksMalformedFrame;

export type SocksGreetingResult = SocksGreetingFrame | SocksIncompleteFrame | SocksMalformedFrame;
export type SocksAuthResult = SocksAuthFrame | SocksIncompleteFrame | SocksMalformedFrame;
export type SocksConnectResult = SocksConnectFrame | SocksIncompleteFrame | SocksMalformedFrame;

const DEFAULT_MAX_FIELD_BYTES = 255;

/** IPv6 groups stay uncompressed, matching what the listener has always logged. */
function formatIPv6(bytes: Buffer): string {
  const groups: string[] = [];
  for (let index = 0; index < 16; index += 2) {
    groups.push(bytes.readUInt16BE(index).toString(16));
  }
  return groups.join(":");
}

function malformed(reason: SocksMalformedReason): SocksMalformedFrame {
  return { kind: "malformed", reason };
}

/** A frame needs more bytes than the caller has. */
function short(options: SocksParsedOptions): SocksIncompleteFrame | SocksMalformedFrame {
  return options.atEnd ? malformed("length") : { kind: "incomplete" };
}

function fieldLimit(options: SocksParsedOptions): number {
  return options.maxFieldBytes ?? DEFAULT_MAX_FIELD_BYTES;
}

export function parseSocksFrame(
  input: SocksGreetingInput,
  buffer: Buffer,
): SocksGreetingResult;
export function parseSocksFrame(input: SocksAuthInput, buffer: Buffer): SocksAuthResult;
export function parseSocksFrame(input: SocksConnectInput, buffer: Buffer): SocksConnectResult;
export function parseSocksFrame(input: SocksParseInput, buffer: Buffer): SocksFrame;
export function parseSocksFrame(input: SocksParseInput, buffer: Buffer): SocksFrame {
  if (input.stage === "greeting") return parseGreeting(input, buffer);
  if (input.stage === "auth") return parseAuth(input, buffer);
  return parseConnect(input, buffer);
}

function parseGreeting(input: SocksGreetingInput, buffer: Buffer): SocksGreetingResult {
  if (buffer.length < 2) return short(input);
  if (buffer[0] !== SOCKS_VERSION) return malformed("version");
  const count = buffer[1];
  if (count > fieldLimit(input)) return malformed("oversized");
  const needed = 2 + count;
  if (buffer.length < needed) return short(input);
  const methods = Array.from(buffer.subarray(2, needed));
  const method = methods.find((candidate) => input.methods.includes(candidate));
  if (method === undefined) return malformed("method");
  return { kind: "greeting", methods, method, consumed: needed };
}

function parseAuth(input: SocksAuthInput, buffer: Buffer): SocksAuthResult {
  if (buffer.length < 2) return short(input);
  if (buffer[0] !== AUTH_VERSION) return malformed("version");
  const usernameLength = buffer[1];
  if (usernameLength > fieldLimit(input)) return malformed("oversized");
  const passwordLengthAt = 2 + usernameLength;
  if (buffer.length < passwordLengthAt + 1) {
    return short(input);
  }
  const passwordLength = buffer[passwordLengthAt];
  if (passwordLength > fieldLimit(input)) return malformed("oversized");
  const needed = passwordLengthAt + 1 + passwordLength;
  if (buffer.length < needed) return short(input);
  return {
    kind: "auth",
    username: buffer.subarray(2, passwordLengthAt).toString("latin1"),
    password: buffer.subarray(passwordLengthAt + 1, needed).toString("latin1"),
    consumed: needed,
  };
}

function parseConnect(input: SocksConnectInput, buffer: Buffer): SocksConnectResult {
  if (buffer.length < 4) return short(input);
  const command = buffer[1];
  const addressType = buffer[3];
  let offset = 4;
  let host: string;
  if (addressType === 0x01) {
    const needed = offset + 4 + 2;
    if (buffer.length < needed) return short(input);
    host = `${buffer[offset]}.${buffer[offset + 1]}.${buffer[offset + 2]}.${buffer[offset + 3]}`;
    offset += 4;
  } else if (addressType === 0x04) {
    const needed = offset + 16 + 2;
    if (buffer.length < needed) return short(input);
    host = formatIPv6(buffer.subarray(offset, offset + 16));
    offset += 16;
  } else if (addressType === 0x03) {
    if (buffer.length < offset + 1) return short(input);
    const length = buffer[offset];
    if (length > fieldLimit(input)) return malformed("oversized");
    offset += 1;
    const needed = offset + length + 2;
    if (buffer.length < needed) return short(input);
    host = buffer.subarray(offset, offset + length).toString("latin1").toLowerCase();
    offset += length;
  } else {
    return malformed("address-type");
  }
  const port = buffer.readUInt16BE(offset);
  offset += 2;
  return {
    kind: "connect",
    command,
    target: { host, port },
    rest: buffer.subarray(offset),
    consumed: offset,
  };
}
