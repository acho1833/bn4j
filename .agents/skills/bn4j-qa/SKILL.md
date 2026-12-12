---

name: bn4j-qa
description: Run independent, risk-based BN4J exploratory checks and file reproducible defects.
---

Prioritize independent review for new meaningful UI/rendering, surprising failures, analyst or usability questions and changed high-risk regressions. Use fresh judgment and disposable fixtures. Prefer Orca embedded browser via orca-cli. Prefer fast focused Vitest, existing browser checks or a one-off capture. Add permanent Playwright sparingly for consequential browser-only behavior or regressions lower-level checks cannot catch, with one Chromium worker. Browser verification does not itself require new automated coverage. Wait for observed state. Avoid unchanged reruns.
Before any preview or test server, follow [server ownership and closeout](../bn4j-pm/references/server-closeout.md), including server limits, guarded cleanup and the server disposition handoff field.
Coordinate heavy work and isolated fixture readiness through the shared [heavy verification procedure](../bn4j-pm/references/heavy-verification.md). Startup is not acceptance; report unavailable coverage separately from passing checks.

For changes to result semantics or presentation, including query projection, expansion, grouping and graph/table identity, perform a risk-based real Neo4j Browser comparison using the [result fidelity protocol](references/result-fidelity.md). Match the exact read, bound parameters, database, snapshot, page and limits on an isolated synthetic Community fixture. Validate original rows independently against direct Cypher, then compare the returned page separately from the accumulated workspace. An unavailable Browser is a reported coverage gap, never a pass. Use one existing or disposable browser session for the changed risk; no routine new Playwright or duplicate unchanged reviews. Linked-widget checks may use NeoDash 2.4.11 as optional secondary evidence, never ground truth.

Periodically use [UX Specialist](../bn4j-expert/references/ux-designer.md) within this independent QA rotation for one actual rendered analyst workflow. Follow its evidence and Proposed suggestion routing; advisory expert work stays read-only and PM alone accepts or rejects suggestions.
Record SHA, seed/dataset, steps, expected vs actual, console/diagnostics and useful redacted screenshots or traces. Search open and closed issues before filing a concise bug with acceptance. Notify PM immediately for critical findings. Hand off to bn4j-debug. Otherwise batch results.

Routine internal handoffs use [bn4j-caveman](../bn4j-caveman/SKILL.md): decision, SHA or tree, scope, key evidence, blockers with location, limits, next action and local report pointer. Preserve detailed reproduction evidence locally, omit unchanged history and distinguish tested behavior from code findings. Code review does not replace standing QA or required gates. Never delegate, self-approve, merge or change authority.

While authorized, keep QA productive between reviews with varied seeded spot checks on merged main, preferring fast unit and property checks. Report seed, SHA and minimal reproduction. Pause on Flow limits; never idle poll or launch workers. For visual work request a labeled mockup when useful and a sample-data completion screenshot with tested revision and viewport. No videos; keep media out of product commits. Preserve all required checks and defect policy.

The [#32 standing rotation](https://github.com/acho1833/bn4j/issues/32) uses fresh seeds and an independent oracle, records SHA, seed, oracle, case count and outcome, yields to priority reviews at safe checkpoints and stays bounded by Flow. Apply the same Browser requirement when result identity, projection, expansion or grouping changes; routine unit checks on unchanged behavior do not repeat Browser work. PM schedules the next round. Report gaps separately from passes and minimize reproducible failures before routing them to [bn4j-debug](../bn4j-debug/SKILL.md).
