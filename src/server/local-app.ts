import { createServer } from "node:http";
import next from "next";
import { localOrigin, withLocalRequest } from "./workspaces/node-boundary.ts";

// Application launcher only; Flow and Orca lifecycle entry points are separate.
const origin = process.env.BN4J_TRUSTED_LOCAL_ORIGIN;
const configured = localOrigin(origin);
if (origin && configured?.protocol !== "http:")
  throw new Error("Invalid local application configuration");
const port = configured ? Number(configured.port || 80) : 3000;
const hostname =
  configured?.hostname === "[::1]"
    ? "::1"
    : (configured?.hostname ?? "127.0.0.1");
const bindAddress = hostname === "::1" ? "::1" : "127.0.0.1";
export const app = next({
  dev:
    !process.argv.includes("--production") &&
    process.env.NODE_ENV !== "production",
  hostname,
  port,
  webpack: true,
});
await app.prepare();
const dispatch = app.getRequestHandler();
export const server = createServer((req, res) => {
  void withLocalRequest(req, origin, () => dispatch(req, res)).catch(() => {
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
    res.end("Request failed");
  });
});
server.listen(port, bindAddress, () =>
  console.log(`Local application listening on ${bindAddress}:${port}`),
);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    server.close(() => {
      void app.close().then(() => process.exit(0));
    });
  });
