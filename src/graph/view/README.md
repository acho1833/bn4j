# Small sample scene

`WorkspaceScene` receives canonical `Graph`, controlled `EntitySelection | null`,
`onSelectionChange`, and the active theme name. Camera, placement and pins remain
local to the scene, separate from selection. Inspector expansion changes available
width without changing the camera. Fit is explicit after the first measured mount.
Graph updates reconcile only new identities against cached positions. Existing
pins and coordinates survive pages and temporary filtering; the camera never
fits implicitly after its first measured mount. Sample and live scenes remain
separate. Explicit Fit graph and Recover free placements remain available.

Canvas2D draws sampled directed curves with distinct lanes, separated endpoint
arrows, dates and self-loops. Drawing and hit testing share the sampled geometry.
DOM entity buttons remain the complete keyboard and screen-reader alternative,
including exact identities, record properties and direction. The scene uses the
existing Base UI shadcn Button. A compact position disclosure exposes pan and move
buttons; arrows pan, Shift + arrows move a selected free node, P toggles its pin,
F fits, and +/- zoom. Wheel zoom anchors at the cursor. Pins block both dragging
and keyboard/button movement. Overlaps remain visible in status; recovery replaces
free placements only and reports any conflict with retained pins.

The official [Tweakcn Claude preset](https://tweakcn.com/r/themes/claude.json) is
in `src/app/globals.css`, with dark default and optional light. Legacy names map
to official tokens without changing `--accent` or `--muted` semantics. Canvas
reads resolved colors and font from its element. Chart colors retain their exact
tokens; a foreground boundary provides contrast where light chart-2 alone is
below 3:1. Labels use foreground on popover, with a minimum 12px screen size.

Verification: focused scene and controlled-selection Vitest, typecheck, changed
paths Biome, and a one-off single Chrome walkthrough on localhost:3616. Synthetic
fixture only; no database, video or large-graph performance claim. Local evidence
is ignored under `test-results/scene-{dark,light}-{desktop,narrow}.png` and
`test-results/walkthrough-evidence.json`.

Defect evidence: initial self-loop endpoints were 93.0156 units from a 32-unit
node boundary; the endpoint regression failed, then passed after using a cubic
loop attached to the boundary. A coincident drag also reproduced nonfinite edge
points; its regression passed after routing coincident endpoints through finite
loop geometry while retaining an overlap report. First theme capture exposed
legacy Canvas token collisions; corrected canonical mappings were rechecked in
both themes. Measured foreground/popover contrast is 7.26:1 dark and 11.56:1 light;
foreground/canvas boundaries are 9.48:1 dark and 9.53:1 light. Browser checks cover
pin immobility with pointer and keyboard, free dragging, camera retention, zoom,
focus return, empty/reload and injected missing-context failure/retry.

Known limits: bounded small-scene placement and sampled curve hit testing; no
force simulation, label collision solver or large-graph performance guarantee.
Dragging can produce unresolved node and label occlusion; status reports node
pairs and free-placement recovery remains available. Selection and exact data
remain accessible through the list when drawing fails.
