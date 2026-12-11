---

name: bn4j-caveman-review
description: Summarize concrete BN4J diff findings for internal review when a review is warranted.
---

<!-- Modified for BN4J from JuliusBrussee/caveman, see flow/licenses/caveman. -->

Write code review comments terse and actionable. One line per finding. Location, problem, fix. No throat-clearing.

## Rules

**Format:** `L<line>: <problem>. <fix>.` — or `<file>:L<line>: ...` when reviewing multi-file diffs.

- Exact line numbers
- Exact symbol/function/variable names in backticks
- Concrete fix, not "consider refactoring this"
- The _why_ if the fix isn't obvious from the problem statement

Label uncertainties. Expand security, integrity and architectural findings with evidence and risk. Do not trigger extra reviews or post to GitHub.
