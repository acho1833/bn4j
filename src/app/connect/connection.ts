import { Effect, Schema } from "effect";

export const schemes = [
  "neo4j",
  "neo4j+s",
  "neo4j+ssc",
  "bolt",
  "bolt+s",
  "bolt+ssc",
] as const;
export type Scheme = (typeof schemes)[number];
const SchemeSchema = Schema.Literals(schemes);
const Text = Schema.String.check(
  Schema.makeFilter<string>((s) => s.length <= 2048),
);

/** Only endpoint authorities are accepted. Never include input in diagnostics. */
export function parseEndpoint(input: unknown): string | null {
  if (!Schema.is(Text)(input)) return null;
  const value = input.trim();
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)\/?$/i.exec(value);
  if (!match || !Schema.is(SchemeSchema)(match[1].toLowerCase())) return null;
  const authority = match[2];
  if (/[\s@%\\]/.test(authority)) return null;
  try {
    const url = new URL(`http://${authority}`);
    if (!url.hostname || url.username || url.password) return null;
    if (
      !url.hostname.startsWith("[") &&
      !url.hostname
        .split(".")
        .every(
          (label) =>
            label.length <= 63 &&
            /^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
        )
    )
      return null;
    if (authority.endsWith(":")) return null;
    const port = /:(\d+)$/.exec(authority)?.[1];
    if (port && (Number(port) < 1 || Number(port) > 65535)) return null;
    return `${match[1].toLowerCase()}://${authority}`;
  } catch {
    return null;
  }
}

export function changeScheme(endpoint: string, scheme: Scheme): string {
  return `${scheme}://${endpoint.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")}`;
}

export type ConnectionRequest = Readonly<{
  endpoint: string;
  username: string;
  password: string;
}>;
const Result = Schema.Union([
  Schema.Struct({ status: Schema.Literal("connected") }),
  Schema.Struct({ status: Schema.Literal("authentication") }),
  Schema.Struct({ status: Schema.Literal("unavailable") }),
]);
/** Synthetic-only until the host's credential boundary has a separate review. */
export type Connect = (
  request: ConnectionRequest,
  signal: AbortSignal,
) => Promise<unknown>;
export type FocusTarget = "endpoint" | "username" | "password" | "connect";
export interface ConnectionState {
  readonly status:
    | "idle"
    | "invalid"
    | "pending"
    | "cancelled"
    | "connected"
    | "failed";
  readonly message: string;
  readonly focus: FocusTarget | null;
}
const initial: ConnectionState = {
  status: "idle",
  message: "Ready to connect.",
  focus: null,
};

/** State and notifications contain no credentials, endpoint, or driver errors. */
export function createConnection(connect: Connect) {
  let state = initial;
  let generation = 0;
  let active: AbortController | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: ConnectionState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    cancel(notify = true) {
      generation++;
      const previous = active;
      active = null;
      if (notify)
        publish({
          status: "cancelled",
          message: "Connection cancelled. Enter your password to try again.",
          focus: "password",
        });
      previous?.abort();
    },
    async submit(endpoint: string, username: string, password: string) {
      if (active) return;
      const parsed = parseEndpoint(endpoint);
      if (!parsed) {
        publish({
          status: "invalid",
          message:
            "Enter a Bolt or Neo4j URL with a host and optional port. Remove embedded credentials, paths and query text.",
          focus: "endpoint",
        });
        return;
      }
      if (!username.trim() || username.length > 256) {
        publish({
          status: "invalid",
          message: "Enter a username (up to 256 characters).",
          focus: "username",
        });
        return;
      }
      if (!password || password.length > 4096) {
        publish({
          status: "invalid",
          message: "Enter a password (up to 4096 characters).",
          focus: "password",
        });
        return;
      }
      const token = ++generation;
      const controller = new AbortController();
      active = controller;
      publish({
        status: "pending",
        message: "Connecting… You can cancel this request.",
        focus: null,
      });
      const outcome = await Effect.runPromise(
        Effect.tryPromise({
          try: async () => {
            const result = await connect(
              { endpoint: parsed, username: username.trim(), password },
              controller.signal,
            );
            const snapshot = {
              status:
                typeof result === "object" && result !== null
                  ? (result as { readonly status?: unknown }).status
                  : undefined,
            };
            return Schema.is(Result)(snapshot)
              ? snapshot.status
              : ("unavailable" as const);
          },
          catch: () => "unavailable" as const,
        }).pipe(
          Effect.match({
            onFailure: () => "unavailable" as const,
            onSuccess: (status) => status,
          }),
        ),
      );
      if (token !== generation) return;
      active = null;
      publish(
        outcome === "connected"
          ? {
              status: "connected",
              message: "Connected. Your workspace is ready.",
              focus: "connect",
            }
          : {
              status: "failed",
              message:
                outcome === "authentication"
                  ? "Sign-in failed. Check your username and enter your password again."
                  : "Could not connect. Check the URL, TLS scheme and server availability, then enter your password again.",
              focus: "password",
            },
      );
    },
  };
}
