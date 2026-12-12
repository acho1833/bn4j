# Result fidelity against Neo4j Browser

Use for changed result semantics or presentation. Fast focused tests remain the default; this protocol adds one real Browser comparison of the affected behavior, not pixel equality. Reuse unchanged evidence with its exact scope and revisions. Never call an unavailable Browser a pass.

## Isolate and match

Use only a disposable, isolated Neo4j Community fixture with synthetic data, unique local project/ports and no real data, real credentials, cloud access or writes to an existing instance. Fixture setup writes belong only to the new disposable instance. Keep any disposable local authentication outside reports and commits. Freeze the seeded snapshot during comparison.

Record BN4J SHA, Neo4j Community and Browser versions, fixture/seed revision, database, snapshot identifier, exact read text, bound parameter values and types, page/cursor, server row limit, client display limits and Browser graph limits. Use exactly the same read and bindings in BN4J, Browser and an independent direct Cypher read via driver or cypher-shell on that database/snapshot. Do not substitute a convenient query or a newer snapshot. If expansion issues several reads, capture and match each read and its parameters separately.

## Compare three layers

1. Preserve original returned rows before normalization or rendering. Compare them independently to direct Cypher: row multiplicity, column presence and scalar values/types, including lists/maps and missing versus explicit null. Compare order only when the query or product contract specifies it; otherwise compare multisets. A repeated row is not automatically an extra graph entity. `DISTINCT`, aggregation and grouping must be judged against their actual projection.
2. Compare the returned page's distinct node identities and relationship IDs, endpoint identities, direction, type, properties, parallel relationships and loops. Do not equate same endpoints/type with same relationship. Distinguish an absent property key from a present null result column; Neo4j does not store null properties. Verify truncation, continuation and ordering only where specified. Keep row counts separate from graph counts and collapsed group counts.
3. Compare the accumulated workspace separately using its prior state and page/expansion history. Identity-based merging may retain earlier entities and deduplicate repeated IDs without removing duplicate table rows. Label renderer-added links, implicit Browser relationships between displayed nodes, collapsed items and Browser limits explicitly; they are not proof that the read returned those records. Inspect raw rows/IDs before declaring a mismatch. A missing record in the returned page cannot be excused by a workspace entity left over from an earlier page.

## Minimal directional walkthrough

Fixture seed `fidelity-66-v1`: nodes Ada (`A`) and Grace (`G`), both `Person`; three distinct `KNOWS` relationships, `r1: A -> G {since: 2020}`, `r2: A -> G {since: 2022}`, `r3: G -> A {since: 2023}`. These are fixture aliases; record the actual node and relationship element IDs from the same snapshot. Include a self-loop, another relationship type, a missing property and an explicit null result column in additional changed-risk cases as applicable.

Run this read with bound values `name = "Ada"`, `copies = [0, 1]`, `skip = 0`, `limit = 20` (integers for pagination):

```cypher
MATCH (a:Person {name: $name})-[r:KNOWS]-(b)
UNWIND $copies AS copy
RETURN a, r, b, r.since AS since, null AS optional
ORDER BY elementId(r)
SKIP $skip LIMIT $limit
```

Independent expectation: six rows, each relationship twice, scalar multiset `2020, 2020, 2022, 2022, 2023, 2023`, every `optional` column present and null; two distinct nodes and three distinct relationships. Returned relationship metadata preserves two forward links and one reverse even though the match is undirected. Equal-key duplicate rows have no specified relative order.

- Intentional mutation: drop both `r3` rows from BN4J's received page while control direct Cypher and Browser return all six. Four rows and two forward relationships remain: a defect, with the first divergence at receipt/projection, even if the old workspace or renderer still shows `r3`. If rows remain six but the graph drops `r3`, the first divergence is normalization/rendering instead.
- Benign duplicate: keep all six rows but project only two nodes and three relationships by identity. This is expected graph projection; the original table must still preserve six rows unless its declared projection explicitly groups or deduplicates them. A group may collapse the two forward links visually only if its membership retains both IDs and direction. An explicitly outgoing-only read would correctly omit `r3`, but is a different contract and cannot replace this comparison read.
- Pagination control: with the same read and `limit = 2`, compare only that returned page against its direct Cypher/Browser page. Compare workspace totals against the union of actual prior pages separately. Browser display truncation or added connections cannot establish page completeness.

## Evidence and escalation

Record UTC, exact revisions/versions, seed, changed scope, matching read/bindings/database/snapshot/limits, prior workspace state, expected and actual row multisets and graph identities, discrepancies, diagnostics and useful redacted captures. State which layers were tested and which were unavailable; no screenshot alone establishes result parity. NeoDash 2.4.11 may provide optional secondary evidence for linked widgets, never the direct Cypher oracle or Browser replacement.

Minimize and reproduce discrepancies, search open and closed issues, consult `bn4j-recurring-bugs.md` in the git common directory and route confirmed defects through [bn4j-debug](../../bn4j-debug/SKILL.md). Preserve first-divergence and control evidence and follow the defect policy; notify PM immediately for critical findings. Report unavailable Browser access and unresolved discrepancies to PM as gaps, with the exact missing check. Do not duplicate unchanged reviews.
