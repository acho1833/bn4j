# Synthetic supplier finance workload

`finance-v1` extends the benchmark family independently of `mixed-v1`. From the
checkout root with Node 24 and the existing frozen dependencies available:

```bash
source flow/env.sh
node benchmarks/fixtures/finance/cli.ts 42
node benchmarks/fixtures/finance/cli.ts 42 --json
```

The default prints metadata only; `--json` prints the entire workload to stdout.
Neither mode writes files or contacts a service. Metrics go to stderr: elapsed
generation/validation/checksum milliseconds, heap before/after/delta and RSS
before/after. These exclude output serialization and are not peak memory.
Do not commit generated datasets. No import or application startup is included.

`generateFinanceWorkload({ seed })` returns an Effect with typed SchemaError
failure. Seeds are uint32 including zero; unknown fields are rejected. It uses
private Mulberry32 state and linear time/space, including SHA-256 of the UTF-8
`JSON.stringify(graph)` bytes in generation order. Metadata is excluded from the
checksum. Version and seed identify the algorithm; no clock or global RNG enters
the output. The graph directly implements the workspace `Graph` contract:
`nodes`, `relationships`, opaque `id`, labels, properties, directed source/target
and type. `properties.key` preserves each fixture identity across external import;
database element IDs are separate identities. Captions are display text only.

There are 10,000 Supplier, 4,000 Account and 6,000 Payment nodes. Keys use S-, A-
and P- prefixes with at least three decimal digits. Every node has a synthetic
marker, key and caption. Payments have synthetic integer USD cents (100–1,000,000)
and dates in 2024; these are workload data with no real financial meaning.
Relationships have distinct sequential R- keys and four exact directed types:

| Type | Count | Direction |
| --- | ---: | --- |
| USES_ACCOUNT | 20,000 | Supplier → Account |
| MAKES_PAYMENT | 12,000 | Supplier → Payment |
| PAID_TO | 7,997 | Payment → Account |
| RELATED_TO | 3 | Supplier → Supplier |

S-001 and S-002 have equal captions but distinct keys. The entire reserved
neighborhood is fixed: R-001 and R-002 are S-001 → A-007, R-003 is S-001 → A-008,
and R-004 is S-002 → A-007, all USES_ACCOUNT. No other relationships touch any
of these four nodes. Their unique outgoing account sets are {A-007, A-008} and
{A-007}; their shared set is {A-007}, union size 2 and Jaccard score 1/2.
Relationship counts are 3 and 1. Incoming account sets for the suppliers are
empty. A-007 has three incoming records from two distinct suppliers.

S-10000 is isolated. S-003 has 500 fixed distinct account neighbors A-009 through
A-508, plus possible seeded background neighbors. S-004/S-005 form a reciprocal
RELATED_TO pair; S-006 has a RELATED_TO self-loop. Remaining USES_ACCOUNT edges
sample allowed suppliers/accounts uniformly with replacement. Each payment has
two incoming MAKES_PAYMENT records and at least one outgoing PAID_TO record;
the first 1,997 payments have a second. Parallel background records are allowed.
Background endpoints and synthetic payment properties vary by seed, while the
reserved neighborhood and structural witnesses stay fixed. No connectivity or
realistic business inference is promised beyond this documented distribution.

`generate.test.ts` independently scans raw records for the known answers and
checks workspace decoding, projection and comparison against those answers.
It does not derive its oracle from the generator's constants or metadata.
`compare.cypher` is a read-only database comparison for a separately authorized
import that retains unique node keys and relationship keys. With parameters
`supplierA: 'S-001', supplierB: 'S-002'`, expect exactly two rows:

| supplierA | supplierB | accountKey | relationshipA | relationshipB |
| --- | --- | --- | --- | --- |
| S-001 | S-002 | A-007 | R-001 | R-004 |
| S-001 | S-002 | A-007 | R-002 | R-004 |

The query matches keys and outgoing types, never captions, and returns both
fixture relationship keys and database element IDs without DISTINCT collapsing
parallel records. Database IDs vary by import. Direct database comparison,
independent import, Browser benchmarks and rendered fidelity are separate gates;
static fixture tests do not establish them.
