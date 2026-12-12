# Loaded snapshot traversal

Construct `new TraversalIndex(graph)` once from the validated merged model
(`decodeGraph` or `mergeGraph`). Rebuild when topology changes. The index copies
only opaque IDs, types and endpoints; it never reads positions or selection.
All loaded nodes participate, so the caller must supply a people projection when
asking a people-specific question. These APIs make no database-wide claim.

`shortestPath(index, source, target, options)` returns a self connection, one
unweighted shortest connection, or disconnection within the loaded snapshot and
selected direction/types. `twoHopNeighbors(index, source, mode, options)` defaults
to `exactly-two`: shortest distance two, excluding source and direct neighbors.
`within-two` returns both distances one and two, still excluding source.

Options select `outgoing` (default), `incoming`, or `either`, and an optional list
of exact relationship types. An empty type list admits no edges. Supporting paths
contain original node and relationship IDs in traversal order. For incoming or
either traversal, inspect the original relationship endpoints to determine the
stored direction. Adjacencies sort by UTF-16 neighbor ID then relationship ID;
FIFO discovery selects a deterministic supporting path, independent of input
order. Result neighbors sort by UTF-16 ID. Node and relationship namespaces never
overlap in index keys. Parallel edges preserve provenance without adding people
or intermediary counts.

Each result includes `scope: "loaded-snapshot"`, `visitedNodes` and
`inspectedEdges`. Only `status: "complete"` carries a value. Other statuses are
`missing-input`, `invalid-options`, `cancelled`, `node-limit`, `edge-limit`, and
`depth-limit`. Incomplete searches carry no partial list or disconnection claim.
Defaults bound discovery at 100,000 nodes, 1,000,000 inspected adjacency records
and depth 10,000. Options accept finite nonnegative safe integers; the source
counts toward the node budget. Every scanned adjacency record consumes edge
budget, even when filtered or parallel. Either-direction queries scan both
orientations, with each self-loop indexed once. A depth limit reports incomplete
only when an admissible edge could lead to an undiscovered node. Neighborhood
queries stop naturally at depth two; smaller requested depth limits are explicit.

`isCancelled` is an injected synchronous, nonthrowing predicate checked before
search and between adjacency records. It supports pre-cancellation and cooperative
checks; synchronous traversal does not yield to an event loop. Interrupt a running
query via a predicate backed by state available synchronously, or run analysis in
a worker. No timers, I/O or UI state are owned by this module.

Index storage is O(V + E); sorting costs O(sum(degree * log(degree))). BFS retains
one predecessor per discovered vertex and a FIFO array, without recursion or path
copies per queued vertex. Query work is O(visited vertices + inspected adjacency
records), plus result sorting and supporting path materialization. Exactly-two
counts distinct intermediaries while expanding each first-hop vertex once, using
a temporary target set per intermediary rather than enumerating paths. Index
construction itself is synchronous and assumes a validated, merged input.

Tests use seeds 21021 (small reference multigraphs) and 21022 (10,000 nodes,
30,000 edges, 100 repeated neighborhood queries). Index and query timings are
measured separately, with no environment-sensitive timing threshold.

## Similarity for one selected node

`rankSimilarNeighbors(index, sourceId, candidateIds, options)` compares one source
against an explicit pool of loaded node IDs. Pass `graph.nodes.map(n => n.id)` to
rank every other loaded node. A smaller pool deliberately narrows the question;
`complete` means that pool was fully evaluated, not that unloaded or omitted nodes
were checked. This reuses the unchanged `TraversalIndex` contract. No GDS install,
database access, node labels, properties or UI state participate in scoring.

`direction` is required (`outgoing`, `incoming`, `either`). Optional exact
`relationshipTypes` apply to both source and candidate; `[]` admits no edges.
The result echoes both filters. Distinct neighbors form sets A and B. Score is
`intersectionCount / unionCount`, where the denominator is `|A ∪ B|`. Two shared
neighbors across three distinct neighbors score 2/3. Parallel edges do not add
neighbors; loops include the endpoint itself once. Source is excluded from the
candidate pool, and duplicate candidates are evaluated once. Zero intersection
scores zero; two empty sets also score zero by this API's explicit
`zeroUnionScore: 0` convention, rather than claiming identical isolates are a
structural match. Labels such as Person/Employee cannot inflate similarity.

Each match includes both counts, candidate degree and `sharedNeighbors` with exact
opaque node IDs and all admissible original relationship IDs on both sides.
Resolve IDs against the same loaded graph to display names and inspect endpoints,
types and stored direction; incoming/either evidence may traverse edges backwards.
A shared neighbor does not prove a direct connection between source and candidate.
No inferred edge is written to the graph.

Matches rank by descending score, then UTF-16 candidate ID. `topK` defaults to 10
and accepts integers 1–1,000. Zero-score candidates remain eligible so an empty
pool (`evaluatedCandidates: 0`) differs from no overlap
(`zeroOverlapCandidates > 0`). `omittedCandidates` and `truncated` disclose rows
removed by top K; complete top K is exact for the supplied pool.

Default budgets are 100,000 raw candidate entries and 1,000,000 inspected
adjacency records. Override with finite nonnegative safe integer `maxCandidates`
and `maxEdges`. Raw entries include duplicates and source. Every scanned edge
counts, even filtered/parallel edges. `candidate-limit`, `edge-limit` and
`cancelled` return counters and no partial ranking. `missing-input` identifies the
first missing/non-string source or candidate instead of treating absence as zero
overlap. `invalid-options` rejects malformed options. All results disclose
`scope: "loaded-snapshot"`. Cancellation has the same synchronous, nonthrowing
predicate contract as traversal; it does not yield to browser events.

The source neighborhood is read once. Each distinct candidate adjacency is read
once and probed against the source map, avoiding repeated scans of source degree
and any candidate-to-candidate comparisons. For C raw candidates, E inspected
records and K returned rows, work is O(C + E + C*K), including bounded-array row
insertion. Query memory is O(C + E + K): only one candidate map at a time, source
map and at most K result rows. Source provenance arrays are shared among rows;
retained candidate evidence is bounded by inspected records. No all-pairs matrix
or full candidate score list is allocated. Caller-owned index storage is separate.

The score follows the unweighted Jaccard concept in
[Neo4j Node Similarity](https://neo4j.com/docs/graph-data-science/current/algorithms/node-similarity/).
This local single-source API deliberately defines its own zero-union convention,
candidate pool and failure/budget contract; it is not a GDS execution wrapper.
Tests use seed 22022 for 60 small multigraphs across all three directions and
varying type filters, plus synthetic 10,000-node sparse and hub workloads. Reported
heap samples are observed process heap usage, not peak allocation or a memory
guarantee; timings have no environment-sensitive pass threshold.
