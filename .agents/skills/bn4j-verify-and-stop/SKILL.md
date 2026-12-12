---

name: bn4j-verify-and-stop
description: Use for BN4J verification-only assignments after defining required evidence.
---

<!-- Modified for BN4J from JuliusBrussee/caveman, see flow/licenses/caveman. -->

Translate acceptance conditions into smallest sufficient proof set.
Include [server ownership and closeout](../bn4j-pm/references/server-closeout.md) evidence even for verification-only work: report no server, reused preview or owned cleanup, exceptions and the server disposition field before stopping.

- Reuse still-current results with matching repository state.
- Run focused checks before wider gates.
- Distinguish pass, fail, unavailable, and blocked exactly.
- Do not edit product code unless verification request includes fixes.
- Do not add polish, cleanup, or unrelated tests after criteria pass.

Stop immediately when acceptance proof is complete. Report commands, results, and unresolved risk only.

Honor flow/POLICY.md. Reuse evidence only for unchanged inputs, code, dependencies and environment. Run all required checks. Include uncovered criteria.
