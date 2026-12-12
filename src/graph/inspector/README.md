# Inspector integration

`GraphWorkspace` is a client component accepting the existing model `Graph`.
Its caller owns `selection: EntitySelection | null` and updates it through
`onSelectionChange`. The identity is `{ kind: "node" | "relationship", id: string }`;
never parse, coerce or compare IDs across kinds. Pass a renderer as `children`
and give it the same selection and setter. There is no internal graph copy,
renderer dependency or database access. Decode untrusted input with the shared
model before passing it to this presentation boundary.

The entity list supports Tab, Shift+Tab, arrows, Home, End, Enter and Space.
Closing the inspector keeps selection and restores focus to its matching list
button. Escape closes while focus is inside the inspector. The reopen button
retains the current selection; a different controlled selection opens it again.
Clear selection emits `null`. Empty or stale selections show no inspector.
Selecting a row preserves its focus and adds `View selected details` immediately
after that row in the tab order. This explicit action focuses the inspector's
close button and reveals its heading if it is outside the viewport. An already
visible desktop heading does not scroll. Arrow navigation visits only entity
rows; close and clear return to the exact selected kind and ID.
Properties use JSON notation with value types, preserving strings, nested
values, null and exact large integer strings. All data renders as React text.

The App Router entry decodes the shared representative fixture on the server.
Its narrow client shell owns sample/empty result, theme and selection state.
The sample controls affect only this fixture; they do not execute a query.
Dark is the default; light remains available. Every button uses the locally
composed shadcn/ui Button backed by Base UI. Its variants use the workspace
tokens and `cn` helper without a generator changing project configuration.
Relationship rows show endpoint names alongside exact IDs, self-loop markers
and the exact `since` value (or its absence) before opening the inspector.

Verification: start `pnpm dev --port 3125`, then run
`pnpm exec playwright test e2e/inspector.spec.ts`. This uses installed Chrome
and `localhost` to match Next's development origin. Screenshots for both
themes are saved under ignored `test-results/`.

Issue #25 cause: the <=1100px grid puts the inspector on a later row, and the
<=700px grid stacks list, canvas, inspector. Selection previously only updated
state, leaving details below the viewport with no direct keyboard action.
The related-site search for `with-inspector`, `collapsedKey`, and
`scrollIntoView` found this workspace and its responsive styles as the only
selection/reveal implementation; the sample shell only owns controlled state.
The graph's accessible section and renderer children slot remain available.

## Loaded connection questions

`ExplorationPanel` asks about the current loaded snapshot using the unchanged
traversal and neighbor similarity APIs. Native keyboard controls choose exactly
two or within two shortest-distance hops, shortest connection, or Jaccard shared
neighbors, plus stored direction and exact relationship type (including an empty
type). Opaque empty IDs have separate select values from the unchosen sentinel.
All labels participate; the wording never establishes friendship or a direct
relationship from similarity alone.

Analysis runs in a topology-only worker with a Schema/Effect request boundary.
Replacement, cancellation, snapshot changes and unmount invalidate its epoch;
cancellation terminates the worker. Failed or incomplete responses preserve the
previous successful result and evidence. Complete answers replace results,
including legitimate empty answers. Snapshot changes retain the old answer for
reference but disable its evidence and original-selection restoration.

Results page 25 distinct nodes at a time without discarding rows. Similarity
partitions candidates into API chunks of 1,000, preserving zero scores and every
candidate rather than applying a hidden top K. The normal budget counts at most
1,000,000 inspected adjacency records, including repeated source scans per chunk;
the explicit full-budget choice can require much more time and memory. Loaded
graph cloning and index construction still cost memory proportional to input,
and complete similarity evidence is retained. This is not an unbounded-graph
memory guarantee.

Selecting a result highlights original edge geometry and exact supporting IDs.
Stored direction, loaded properties, shared-neighbor counts and Jaccard numerator
and denominator remain inspectable. Detail starts at 20 relationships/neighbor
identities, can be expanded by 20 or reduced, and is disclosed alongside totals.
One deterministic path is shown; equally short alternatives may exist. Restore
returns the camera and selection captured before evidence inspection.

The separate built-in route example contains a diamond, parallel records, a
SHORTCUT, a RETURN edge and an isolate. ROUTE excludes the direct shortcut so D
is exactly two hops from A; all types makes it one hop. The original workspace
stays mounted while hidden, and closing the example returns to it. Example
workspace and scene IDs use a distinct prefix for accessible references.

On the exact PR #20 revision merged over main (local merge `49ae9f2`), the
four-width browser regression failed because the next Tab had no details
action. Red screenshots and traces are in ignored `test-results/red25/`.
The corrected workflow passes at 320, 390, 1024 and 1440px with keyboard and
pointer, focus recovery, and no desktop scroll change. The original analyst,
typed identity, parallel edge, self-loop, empty recovery and theme scenario
also passes. Green screenshots are in ignored `test-results/final25/`.
These are browser regressions because DOM focus, responsive geometry and
scrolling cannot be established by the pure selection unit tests.
