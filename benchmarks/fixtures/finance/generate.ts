import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";
import type {
  Graph,
  GraphNode,
  GraphRelationship,
} from "../../../src/graph/model/index.ts";

const Options = Schema.Struct({
  seed: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 4294967295 }),
  ),
});

export interface FinanceWorkload {
  readonly graph: Graph;
  readonly metadata: {
    readonly version: "finance-v1";
    readonly seed: number;
    readonly totals: {
      readonly suppliers: 10000;
      readonly accounts: 4000;
      readonly payments: 6000;
      readonly nodes: 20000;
      readonly relationships: 40000;
    };
    readonly relationshipTypes: Readonly<Record<string, number>>;
    /** SHA-256 of UTF-8 JSON.stringify(graph), in generation order. */
    readonly checksum: string;
  };
}

const key = (prefix: string, index: number) =>
  `${prefix}-${String(index).padStart(3, "0")}`;

function build({ seed }: typeof Options.Type): FinanceWorkload {
  // Mulberry32: private unsigned state; no clock, I/O or global random state.
  let state = seed;
  const pick = (size: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return Math.floor((((value ^ (value >>> 14)) >>> 0) / 4294967296) * size);
  };
  const nodes: GraphNode[] = [];
  for (const [prefix, label, count] of [
    ["S", "Supplier", 10000],
    ["A", "Account", 4000],
    ["P", "Payment", 6000],
  ] as const) {
    for (let i = 1; i <= count; i++) {
      const id = key(prefix, i);
      nodes.push({
        id,
        labels: [label],
        properties: {
          key: id,
          caption:
            prefix === "S" && i <= 2 ? "Synthetic Supplier" : `${label} ${i}`,
          synthetic: true,
          ...(prefix === "P"
            ? {
                amountCents: 100 + pick(999901),
                currency: "USD",
                date: new Date(Date.UTC(2024, 0, 1) + pick(366) * 86400000)
                  .toISOString()
                  .slice(0, 10),
              }
            : {}),
        },
      });
    }
  }
  const relationships: GraphRelationship[] = [];
  const relationshipTypes: Record<string, number> = {};
  const add = (source: string, target: string, type: string) => {
    const id = key("R", relationships.length + 1);
    relationships.push({ id, source, target, type, properties: { key: id } });
    relationshipTypes[type] = (relationshipTypes[type] ?? 0) + 1;
  };
  add("S-001", "A-007", "USES_ACCOUNT");
  add("S-001", "A-007", "USES_ACCOUNT");
  add("S-001", "A-008", "USES_ACCOUNT");
  add("S-002", "A-007", "USES_ACCOUNT");
  for (let i = 9; i <= 508; i++) add("S-003", key("A", i), "USES_ACCOUNT");
  // Background excludes S-001/S-002, A-007/A-008 and isolated S-10000.
  const supplier = () => key("S", 3 + pick(9997));
  const account = () => {
    const i = 1 + pick(3998);
    return key("A", i >= 7 ? i + 2 : i);
  };
  while (relationships.length < 20000)
    add(supplier(), account(), "USES_ACCOUNT");
  add("S-004", "S-005", "RELATED_TO");
  add("S-005", "S-004", "RELATED_TO");
  add("S-006", "S-006", "RELATED_TO");
  // Two payment passes give every payment two supplier records.
  for (let i = 0; i < 12000; i++)
    add(supplier(), key("P", (i % 6000) + 1), "MAKES_PAYMENT");
  for (let i = 0; i < 7997; i++)
    add(key("P", (i % 6000) + 1), account(), "PAID_TO");
  const graph: Graph = { nodes, relationships };
  return {
    graph,
    metadata: {
      version: "finance-v1",
      seed,
      totals: {
        suppliers: 10000,
        accounts: 4000,
        payments: 6000,
        nodes: 20000,
        relationships: 40000,
      },
      relationshipTypes,
      checksum: createHash("sha256")
        .update(JSON.stringify(graph), "utf8")
        .digest("hex"),
    },
  };
}

/** Pure, linear generation; invalid untrusted options fail with SchemaError. */
export const generateFinanceWorkload = (input: unknown) =>
  Schema.decodeUnknownEffect(Options, { onExcessProperty: "error" })(
    input,
  ).pipe(Effect.map(build));
