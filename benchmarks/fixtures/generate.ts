import { Effect, Schema } from "effect";

export const NODE_COUNTS = [100, 1000, 10000, 50000, 100000] as const;
export const Options = Schema.Struct({
  nodeCount: Schema.Literals(NODE_COUNTS),
  seed: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 4294967295 }),
  ),
});

export type FixtureNode = {
  id: string;
  component: number;
  role: "community" | "hub" | "chain" | "isolated";
};
export type EdgeKind = "community" | "hub" | "chain" | "parallel" | "self";
export type FixtureEdge = {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
};
export type GraphPayload = { nodes: FixtureNode[]; edges: FixtureEdge[] };
export type Workload = {
  graph: GraphPayload;
  metadata: {
    version: 1;
    seed: number;
    distribution: "mixed-v1";
    nodeCount: number;
    edgeCount: number;
    edgeBudget: number;
    componentCount: number;
    edgeKinds: Record<EdgeKind, number>;
    /** UTF-8 bytes of JSON.stringify(graph), excluding metadata and metrics. */
    payloadBytes: number;
  };
};

// Mulberry32, with explicitly unsigned 32-bit state. No global random state.
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function build({ nodeCount, seed }: typeof Options.Type): Workload {
  const next = random(seed);
  const nodes: FixtureNode[] = [];
  const edges: FixtureEdge[] = [];
  const edgeKinds: Record<EdgeKind, number> = {
    community: 0,
    hub: 0,
    chain: 0,
    parallel: 0,
    self: 0,
  };
  const add = (source: number, target: number, kind: EdgeKind) => {
    edges.push({
      id: `e${edges.length}`,
      source: `n${source}`,
      target: `n${target}`,
      kind,
    });
    edgeKinds[kind]++;
  };
  const communitySize = (nodeCount * 0.6) / 4;
  let offset = 0;
  for (let component = 0; component < 4; component++) {
    for (let i = 0; i < communitySize; i++) {
      nodes.push({ id: `n${offset + i}`, component, role: "community" });
      if (i > 0) add(offset + i - 1, offset + i, "community");
      // One additional local edge per node keeps sparse communities connected.
      const target =
        (i + 1 + Math.floor(next() * (communitySize - 1))) % communitySize;
      add(offset + i, offset + target, "community");
    }
    offset += communitySize;
  }
  const hubStart = offset;
  const hubSize = nodeCount * 0.2;
  for (let i = 0; i < hubSize; i++) {
    nodes.push({ id: `n${offset + i}`, component: 4, role: "hub" });
    if (i > 0) add(hubStart, offset + i, "hub");
  }
  offset += hubSize;
  const chainStart = offset;
  for (let i = offset; i < nodeCount - 1; i++) {
    nodes.push({ id: `n${i}`, component: 5, role: "chain" });
    if (i > chainStart) add(i - 1, i, "chain");
  }
  nodes.push({ id: `n${nodeCount - 1}`, component: 6, role: "isolated" });
  add(hubStart, hubStart + 1, "parallel");
  add(hubStart, hubStart + 1, "parallel");
  add(hubStart, hubStart, "self");
  add(chainStart, chainStart, "self");
  const graph = { nodes, edges };
  return {
    graph,
    metadata: {
      version: 1,
      seed,
      distribution: "mixed-v1",
      nodeCount: nodes.length,
      edgeCount: edges.length,
      edgeBudget: nodeCount * 2,
      componentCount: 7,
      edgeKinds,
      payloadBytes: new TextEncoder().encode(JSON.stringify(graph)).byteLength,
    },
  };
}

/** Validates untrusted options before allocating. Failure is a typed SchemaError. */
export const generateWorkload = (input: unknown) =>
  Schema.decodeUnknownEffect(Options)(input).pipe(Effect.map(build));
