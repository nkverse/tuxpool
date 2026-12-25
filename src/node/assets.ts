/**
 * Static file handler for the built Cockpit in the Node server.
 *
 * Mirrors the Worker assets binding: normal files load by URL path, a missing
 * path without a file extension falls back to `index.html` for deep links
 * (the single-page-application fallback), and a missing hashed asset stays a
 * 404. The shared edge adds the security headers after this returns.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

export interface StaticAssetServer {
  fetch(request: Request): Promise<Response>;
}

function contentType(filePath: string): string {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

async function readAsset(filePath: string): Promise<Buffer | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return null;
    return await readFile(filePath);
  } catch {
    return null;
  }
}

/** Serve one built Cockpit directory with SPA fallback. */
export function createStaticAssetServer(distDir: string): StaticAssetServer {
  const root = path.resolve(distDir);
  const indexFile = path.join(root, "index.html");

  return {
    async fetch(request: Request): Promise<Response> {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("method not allowed", {
          status: 405,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      const url = new URL(request.url);
      let pathname: string;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return new Response("bad request", {
          status: 400,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      if (pathname.includes("\0")) {
        return new Response("bad request", {
          status: 400,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      const relative = pathname.replace(/^\/+/, "");
      const candidate = path.resolve(root, relative);
      const inside = candidate === root || candidate.startsWith(`${root}${path.sep}`);
      let filePath = inside ? candidate : null;
      let body = filePath === null ? null : await readAsset(filePath);
      const looksLikeFile = path.extname(relative) !== "" || relative.startsWith("assets/");
      if (body === null && !looksLikeFile && inside) {
        filePath = indexFile;
        body = await readAsset(indexFile);
      }
      if (body === null || filePath === null) {
        return new Response("not found", {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      const headers: Record<string, string> = {
        "content-type": contentType(filePath),
      };
      if (request.method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }
      return new Response(new Uint8Array(body), { status: 200, headers });
    },
  };
}
