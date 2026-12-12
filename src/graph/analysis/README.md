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
