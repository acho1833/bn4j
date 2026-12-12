---

name: bn4j-dev
description: Implement or refactor an assigned BN4J issue in its Orca worktree.
---

Confirm owner, scope, time goal, branch and acceptance. Install frozen dependencies locally. Plan only uncertain parts. Use strict TS, Effect for fallible effects, typed errors and dependency injection, Schema at boundaries. Separate pure logic from UI and I/O. App Router server by default, narrow client boundaries. Load the relevant expert note if needed.
Before any preview or test server, follow [server ownership and closeout](../bn4j-pm/references/server-closeout.md). Include its server disposition field in every handoff, including failures and interruptions.
Run pnpm exec biome check on changed supported paths, pnpm exec vitest related --run with source paths or a focused test, and applicable pnpm typecheck. Broaden for shared risk. Review staged diff and untracked files. Commit only verified scope. Report SHA, checks/results and residual risk. Use bn4j-debug for defects.

Routine internal handoffs use [bn4j-caveman](../bn4j-caveman/SKILL.md): decision, SHA or tree, scope, key evidence, blockers with location, limits, next action and local report pointer. Keep detailed logs local and complete evidence available; escalate critical findings immediately. Omit unchanged history. Flag high-risk or disputed diffs to PM for independent Code Reviewer assignment; never delegate, self-approve, merge or change authority.
