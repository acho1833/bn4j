# Repeatable graph workloads

From the checkout root with Node 24 and frozen dependencies installed:

```bash
source flow/env.sh
node benchmarks/fixtures/cli.ts 1000 42 benchmarks/fixtures/sample.json
```

Sizes: 100, 1000, 10000, 50000, 100000. Seeds: unsigned 32-bit integers,
including zero. Omit the output path for JSON on stdout. Output files must not
already exist. Generated JSON in this directory is ignored; never commit datasets.

`generateWorkload({ nodeCount, seed })` returns an Effect with typed SchemaError
failure for invalid input. Run it with `Effect.runSync` or `Effect.runPromise`.
No application or renderer dependencies are used.

`mixed-v1` allocates 60% of nodes to four sparse connected communities, 20% to
a star around one hub, and the remainder to a directed chain plus one isolated
node. Components never connect to each other. Community edges vary with seed;
IDs, category allocation and topology outside communities remain stable. Each
community has a backbone and one random local outgoing edge per node. Explicit
parallel edges repeat an existing hub edge; two explicit self edges exercise loops.
Random community edges may also repeat an existing edge. The chain points from
earlier to later nodes, except its explicit self edge. Total edges are 1.6N - 3,
bounded by a recorded 2N budget. Generation has linear time and space costs.

Metadata records algorithm version, seed, distribution, node and edge counts,
seven components, edge counts by generation category, and exact UTF-8 bytes of
`JSON.stringify(workload.graph)`. Payload size excludes metadata and metrics.
Edges carry unique IDs, source and target node IDs, and a generation category.
All endpoints resolve. Edge direction and parallel edges must be preserved by
consumers; `kind` describes generation, not a renderer styling requirement.

The CLI writes generation-only elapsed milliseconds, heap usage before/after
and delta, and RSS before/after to stderr. These measurements include validation,
generation and payload sizing; they exclude output serialization, disk I/O and
rendering. Heap delta is not peak allocation; GC and runtime affect observations.
Record rendering measurements independently. For a large smoke check use
`node benchmarks/fixtures/cli.ts 100000 42 > /dev/null`.
