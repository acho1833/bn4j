import { AsyncLocalStorage } from "node:async_hooks";
import type { IncomingMessage } from "node:http";

interface Proof {
  readonly origin: string;
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly peer: string;
}
// Next bundles the route separately from the Node launcher. Share only server-owned
// async context, never a header or another value supplied by the client.
const key = Symbol.for("bn4j.local-request-context.v1");
const shared = globalThis as typeof globalThis & {
  [key]?: AsyncLocalStorage<Proof | undefined>;
};
shared[key] ??= new AsyncLocalStorage<Proof | undefined>();
const context = shared[key];
const proxyHeader = (name: string) =>
  name === "forwarded" ||
  name.startsWith("x-forwarded-") ||
  name === "x-real-ip";

export function localOrigin(value?: string): URL | undefined {
  try {
    if (!value) return;
    const url = new URL(value);
    if (
      url.origin === value &&
      ["http:", "https:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      !url.username &&
      !url.password
    )
      return url;
  } catch {
    return;
  }
}

function originalProof(
  req: IncomingMessage,
  origin?: string,
): Proof | undefined {
  const configured = localOrigin(origin);
  const peer = req.socket.remoteAddress;
  if (
    !configured ||
    !peer ||
    !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer)
  )
    return;
  const encrypted = "encrypted" in req.socket && req.socket.encrypted === true;
  if (configured.protocol !== (encrypted ? "https:" : "http:")) return;
  const headers: Record<string, string> = Object.create(null);
  if (req.rawHeaders.length % 2 !== 0) return;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    if (name in headers || proxyHeader(name)) return;
    headers[name] = req.rawHeaders[i + 1];
  }
  // Do not accept an inconsistent parser view, arrays or coalesced duplicates.
  for (const [name, value] of Object.entries(req.headers))
    if (typeof value !== "string" || headers[name] !== value) return;
  if (Object.keys(headers).length !== Object.keys(req.headers).length) return;
  if (headers.host !== configured.host) return;
  if (
    !req.url?.startsWith("/") ||
    req.url.startsWith("//") ||
    req.url.includes("#")
  )
    return;
  const url = configured.origin + req.url;
  if (new URL(url).href !== url) return;
  const site = headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin") return;
  if (
    headers.origin !== origin &&
    !(
      req.method === "GET" &&
      headers.origin === undefined &&
      site === "same-origin"
    )
  )
    return;
  if (!req.method) return;
  return { origin: configured.origin, url, method: req.method, headers, peer };
}

/** Call exactly once on the original IncomingMessage, before Next touches it. */
export function withLocalRequest<T>(
  req: IncomingMessage,
  origin: string | undefined,
  dispatch: () => T,
): T {
  return context.run(originalProof(req, origin), dispatch);
}

export function provenLocalRequestUrl(
  request: Request,
  origin?: string,
): string | undefined {
  const proof = context.getStore();
  if (!proof || proof.origin !== origin || proof.method !== request.method)
    return;
  // Pinned NextURL rewrites loopback IP hostnames to localhost. Accept only
  // that exact transformation of the already validated original URL, not a
  // client-selected alternate origin, path, query, port or protocol.
  const normalized = new URL(proof.url);
  normalized.hostname = "localhost";
  if (request.url !== proof.url && request.url !== normalized.href) return;
  // Next may add exactly these forwarding values. They are consistency checks,
  // not peer proof: originalProof already rejected every original proxy header.
  const generated: Record<string, string> = {
    "x-forwarded-host": new URL(proof.origin).host,
    "x-forwarded-port":
      new URL(proof.origin).port ||
      (proof.origin.startsWith("https:") ? "443" : "80"),
    "x-forwarded-proto": new URL(proof.origin).protocol.slice(0, -1),
    "x-forwarded-for": proof.peer,
  };
  for (const [name, value] of request.headers) {
    if (proxyHeader(name) && generated[name] !== value) return;
  }
  for (const name of [
    "host",
    "origin",
    "sec-fetch-site",
    "content-type",
    "content-length",
    "content-encoding",
    "transfer-encoding",
  ])
    if (request.headers.get(name) !== (proof.headers[name] ?? null)) return;
  return proof.url;
}
