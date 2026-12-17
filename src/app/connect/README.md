# Isolated connection panel

`ConnectionPanel` accepts an injected `connect(request, signal)` and a separate
`onOpenSynthetic` action. It is deliberately not mounted in the app, and imports
no driver, storage, server client or network transport. Only synthetic test
doubles are admitted in this increment. Live credential handling needs separate
security review before a host wires this boundary.

Import the local component in a separately admitted isolated preview, supply
`recentEndpoints={["neo4j+s://graph.example:7687"]}`, and use a deferred synthetic
function returning `{ status: "authentication" }`, `{ status: "unavailable" }`,
or `{ status: "connected" }`. Success is an announced result only; it does not
open a workspace or pretend to authenticate the product. The focused tests
demonstrate this isolated composition without a server or real credentials.

Supported authorities use `bolt`, `neo4j`, `+s` or `+ssc`, a host (including
bracketed IPv6) and an optional port 1–65535. An optional trailing slash is
accepted. Paths, query text, fragments and user information are rejected.
Recent endpoints pass the same boundary before display. Scheme changes retain
the authority, explicit port and TLS choice.

Keep the injected function stable while mounted. It must honor cancellation
and must never retain, log, serialize or echo credentials. Password lives only
in the uncontrolled input until submission; submission clears the field before
invoking the function. The request necessarily passes the ephemeral password to
the injected function. JavaScript strings cannot be securely erased; late host
work may retain its own argument until settlement. Controller state and errors
never contain it. Unmount aborts the current request and invalidates late results.

Native form submission handles Enter and click through one synchronous guard.
All inputs remain in normal keyboard order; the reveal button is named and
pressed-state aware. Terminal states restore focus and announce safe recovery.
The CSS uses existing theme tokens with matching dark fallbacks and contains no
motion. Desktop and 390 px rendered proof, independent accessibility review and
independent privacy review remain separate admission gates; pure and static
render tests do not prove browser layout or assistive technology behavior.
