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

Verification: start `pnpm dev --port 3111`, then run
`pnpm exec playwright test e2e/inspector.spec.ts`. This uses installed Chrome
and `localhost` to match Next's development origin. Screenshots for both
themes are saved under ignored `test-results/`.
