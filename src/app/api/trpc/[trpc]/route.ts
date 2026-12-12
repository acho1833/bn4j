import { appRouter } from "../../../../server/router";
import { createLocalRequestHandler } from "../../../../server/workspaces/transport";

export const runtime = "nodejs";
const handler = createLocalRequestHandler(
  appRouter,
  process.env.BN4J_TRUSTED_LOCAL_ORIGIN,
);

export { handler as GET, handler as POST };
