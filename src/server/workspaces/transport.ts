import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import type { AppRouter } from "../router";
import { LIMITS } from "./state";

export const REQUEST_BYTES = LIMITS.bytes;
const rejected = (status: number) =>
  new Response("Request failed", {
    status,
    headers: { "cache-control": "no-store", "content-type": "text/plain" },
  });

/** Configuration asserts a loopback-bound, direct server with no remote proxy.
 * Request headers alone cannot establish the transport peer in Next's Fetch API.
 * Leave unset unless the deployment enforces that assertion independently.
 */
function trusted(request: Request, localOrigin?: string): boolean {
  if (!localOrigin) return false;
  try {
    const configured = new URL(localOrigin);
    const url = new URL(request.url);
    if (
      configured.origin !== localOrigin ||
      !["http:", "https:"].includes(configured.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(configured.hostname) ||
      configured.username ||
      configured.password ||
      url.origin !== localOrigin ||
      request.headers.get("host") !== configured.host
    )
      return false;
    for (const [name] of request.headers) {
      if (
        name === "forwarded" ||
        name.startsWith("x-forwarded-") ||
        name === "x-real-ip"
      )
        return false;
    }
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return false;
    const origin = request.headers.get("origin");
    return (
      origin === localOrigin ||
      (request.method === "GET" && origin === null && site === "same-origin")
    );
  } catch {
    return false;
  }
}

export function createLocalRequestHandler(
  router: AppRouter,
  localOrigin?: string,
) {
  return async (request: Request): Promise<Response> => {
    const local = trusted(request, localOrigin);
    try {
      // Deny workspace requests before reading or parsing their bodies. The context
      // check remains authoritative for batches, encoding and unknown paths.
      if (
        decodeURIComponent(new URL(request.url).pathname).includes(
          "workspaces.",
        ) &&
        !local
      )
        return rejected(403);
      if (request.method !== "GET" && request.method !== "POST")
        return rejected(405);
      if (Buffer.byteLength(request.url) > REQUEST_BYTES) return rejected(413);
      const length = request.headers.get("content-length");
      if (
        length !== null &&
        (!/^\d+$/.test(length) || Number(length) > REQUEST_BYTES)
      )
        return rejected(413);
      if (request.headers.has("content-encoding")) return rejected(400);
      let bounded = request;
      if (request.method === "POST") {
        if (
          request.headers
            .get("content-type")
            ?.split(";")[0]
            .trim()
            .toLowerCase() !== "application/json"
        )
          return rejected(415);
        const reader = request.body?.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        if (reader) {
          try {
            while (true) {
              const item = await reader.read();
              if (item.done) break;
              size += item.value.byteLength;
              if (size > REQUEST_BYTES) {
                await reader.cancel();
                return rejected(413);
              }
              chunks.push(item.value);
            }
          } finally {
            reader.releaseLock();
          }
        }
        bounded = new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: Buffer.concat(chunks),
          signal: request.signal,
        });
      }
      const response = await fetchRequestHandler({
        endpoint: "/api/trpc",
        req: bounded,
        router,
        createContext: () => ({
          signal: request.signal,
          trustedLocalWorkspace: local,
        }),
      });
      response.headers.set("cache-control", "no-store");
      return response;
    } catch {
      return rejected(400);
    }
  };
}
