import { Effect, Schema } from "effect";
import { GraphSchema } from "../model";
import { explore } from "./exploration";

const Request = Schema.Struct({
  graph: GraphSchema,
  question: Schema.Struct({
    source: Schema.String,
    target: Schema.String,
    kind: Schema.Literals([
      "exactly-two",
      "within-two",
      "connection",
      "similar",
    ]),
    direction: Schema.Literals(["incoming", "outgoing", "either"]),
    relationshipTypes: Schema.optional(Schema.Array(Schema.String)),
    exhaustive: Schema.Boolean,
  }),
});

self.onmessage = (event: MessageEvent<unknown>) => {
  const response = Schema.decodeUnknownEffect(Request)(event.data).pipe(
    Effect.map((request) => ({
      ok: true as const,
      answer: explore(request.graph, request.question),
    })),
    Effect.catch(() => Effect.succeed({ ok: false as const })),
  );
  self.postMessage(Effect.runSync(response));
};
