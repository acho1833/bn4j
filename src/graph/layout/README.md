# Incremental graph layout

`layoutGraph(visibleGraph, options)` accepts the merged `Graph` model and returns
sorted `PositionedNode[]`, actual connected components, retained `LayoutState`,
explicit unresolved constraints and bounded collision-work counters. No UI,
renderer, persistence or new runtime dependency is involved.

```ts
const next = layoutGraph(visibleGraph, {
  previous: lastResult?.state,
  radii, // ReadonlyMap<string, number>; absent radii default to 32 world units
  anchors: activeDrags, // exact while present, then remove to release
  pins, // exact, including conflicting pins; overrides an anchor for the same ID
  shouldInterrupt: () => cancelled,
});
// Render next.nodes and surface next.unresolved. Retain next.state across filters.
```

Use a fresh state for a new graph workspace. `prior` optionally supplies free seed
coordinates without a previous topology. Retained state copies positions,
including hidden IDs, and records prior neighborhood/size/clearance signatures
and active controls. The caller supplies the current pins and active drags on each
call; retained state does not silently continue controls the caller released.
State is a pure in-memory value, not a persistence format. Maps and arrays are
read-only in the interface; consumers must not mutate them.

Placement counts unique undirected neighbors, ignores loops and parallel records
for geometry, uses UTF-16 ID ordering, then visits each component hub-first. New
shared nodes start at the average of positioned neighbors. Single-neighbor nodes
use a deterministic disk around their own neighbor. Disconnected components get
separate regions, then all visible nodes participate in collision checks.
Every visible node ID survives incomplete placement or interruption.

Existing positions dominate the changed visible barycenter, avoiding filter
flips. Unchanged nodes remain exact. Changed neighborhoods/sizes/clearance,
released controls and neighbors of moved controls become eligible for local
collision repair. New nodes yield to retained nodes. Unrelated components stay
exact, even if a manual drag conflicts with one; that conflict is reported.
Hidden coordinates return when their IDs reappear, with local repair only if
needed for readability. No global recentering or simulation occurs.

Defaults: clearance 12, edge length 160, zero relaxation passes, at most 128 local
candidate samples per movable node, 250,000 total candidates and 1,000,000 pair
comparisons. Optional barycenter relaxation is capped at eight passes and only
moves fresh nodes. Budget exhaustion or interruption retains a finite coordinate
for every ID, reports affected IDs and sets `work.complete = false`. A complete
scan can still report fixed conflicts; inspect `unresolved`, not just `complete`.
Invalid topology, IDs or numeric layout parameters throw `LayoutInputError`.
The model boundary remains `mergeGraph`; layout does not interpret graph properties.

Preparation costs O(V log V + E log V) time and O(V + E + H) storage, where H is
retained hidden history. Collision search uses spatial buckets, with explicit
pair budgets even for dense buckets. Coordinate/radius input limits protect
arithmetic. Large radius disparities, many coincident pins, dense general graphs,
or cramped bridges can exhaust search; this is not a global optimum or a packing
guarantee. Collision-free large stars require area and long leaf edges. Topology
preparation and deterministic seeding are synchronous; interruption is cooperative
during relaxation and collision work. Run in a worker for responsive UI and use
worker termination if pre-processing itself must be immediately interruptible.
The caller can discard state to bound hidden history. Measurements below are
single-machine evidence, not latency guarantees or peak-memory measurements.

## Reproduce and verify

From Git Bash after `source flow/env.sh` and frozen dependency installation:

```bash
pnpm exec vitest run src/graph/layout/index.test.ts
BN4J_LAYOUT_COMPARE=1 pnpm exec vitest run src/graph/layout/comparison.test.ts --pool=forks --execArgv=--expose-gc --disableConsoleIntercept
pnpm exec biome check src/graph/layout
pnpm typecheck
```

The comparison runs one warmup and three samples per variant on identical
synthetic inputs, reporting median wall time, retained heap delta after explicit
GC, edge lengths, bridge midpoint distance, independent overlap counts and
filter/restore displacement. GC deltas can be negative due to VM noise; they are
not peak allocations. The baseline reproduces `initialPositions` from
`838f5d9:src/graph/view/scene.ts`, including its fallback and clearance 180.
It cannot accept anchors or prior state. This limitation is part of the
comparison: its analyst hubs have different positions, so shorter analyst edges
alone do not imply better bridge placement. Other variants use the same anchored
analyst case and clearance 12. The independent sweep overlap check uses clearance
12 for every variant. No timing assertion makes CI depend on machine load.

Measured on Windows x64, Node 24.21.0, pnpm 12.29.0, Vitest 5.1.2:

| Graph         | Variant   | Median ms | Retained KiB | Mean / max edge | Overlaps |
| ------------- | --------- | --------: | -----------: | --------------: | -------: |
| 100 leaves    | #48       |     14.49 |           12 |     1489 / 4415 |        3 |
| 100 leaves    | hub-first |      1.65 |           33 |       438 / 646 |        0 |
| 100 leaves    | relax 2   |      1.16 |           30 |       438 / 644 |        0 |
| 100 leaves    | pivot 4   |      4.85 |           30 |       415 / 685 |        0 |
| 1,000 leaves  | #48       |     14.23 |          102 |   40609 / 85410 |        3 |
| 1,000 leaves  | hub-first |     12.99 |          274 |     1363 / 2043 |        0 |
| 1,000 leaves  | relax 2   |     10.96 |          274 |     1363 / 2042 |        0 |
| 1,000 leaves  | pivot 4   |     60.41 |          420 |     1286 / 2047 |        0 |
| 10,000 leaves | #48       |     16.99 |          911 | 445470 / 895410 |        3 |
| 10,000 leaves | hub-first |    120.76 |         3049 |     4307 / 6460 |        0 |
| 10,000 leaves | relax 2   |    119.61 |         5018 |     4307 / 6460 |        0 |
| 10,000 leaves | pivot 4   |    355.92 |         3050 |     4201 / 6489 |        0 |

Hub-first and relax-2 placed analyst bridges at mean distance 38 from the hubs'
midpoint, with no collisions or filter/restore displacement. #48 bridge distance
was 366 and maximum filter displacement 253.2; restoration returned to its
initial arrangement. Pivot-4 bridge distance was 76, filter displacement 124.3
and restoration displacement 240.7. The pivot experiment selects four
deterministic high-degree representatives, stores four BFS distance maps, performs
four bounded stress gradient steps and repairs collisions. It uses O(4V)
distance storage, not an all-pairs matrix. It is original test-only code, not a
reimplementation of the cited sparse-stress algorithm. Its small edge-distance
gain does not justify its cost and instability here. Zero relaxation passes is
the simplest measured winner; optional bounded relaxation remains available.

Focused tests include anchored Ada/Grace with shared Lin/Sam and local leaves,
filter/restore, expansion, disconnected/isolated IDs, opaque IDs, loops/parallel
records, reversed input, cycle/chain, mixed radii, drag/pin conflicts, release,
interruption, budgets and 100/1,000/10,000 leaves. A first run reproduced a drag
release defect: unchanged-neighborhood protection prevented separation of a
released overlapping drag. Prior-control tracking is the cause-level correction;
the regression fails before it and passes after it. Related protection sites
(size changes and neighbors of moved controls) have focused coverage.

## Design references

- [Frishman and Tal, Online Dynamic Graph Drawing](https://www.ee.technion.ac.il/~ayellet/Ps/tvcg08_FrishmanTal.pdf): prior-position reuse and positioned-neighbor barycenters motivate the incremental seeds.
- [Ortmann et al., A Sparse Stress Model](https://jgaa.info/index.php/jgaa/article/view/paper440): representative stress motivated the bounded comparison experiment.
- [Gansner and Hu, Efficient, Proximity-Preserving Node Overlap Removal](https://www.graphviz.org/documentation/GH10.pdf): size-aware overlap removal and preservation of shape inform the local repair objective.

All implementation code is original. No reference algorithm code was copied.
