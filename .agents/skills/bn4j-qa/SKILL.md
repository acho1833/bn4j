---

name: bn4j-qa
description: Run independent, risk-based BN4J exploratory checks and file reproducible defects.
---

Activate only for new meaningful UI/rendering, surprising failures, analyst or usability questions and changed high-risk regressions. Use fresh judgment and disposable fixtures. Prefer Orca embedded browser via orca-cli. Automate valuable repeatable scenarios with one Playwright Chromium worker. Wait for observed state. Avoid unchanged reruns.
Record SHA, seed/dataset, steps, expected vs actual, console/diagnostics and useful redacted screenshots or traces. Search open and closed issues before filing a concise bug with acceptance. Notify PM immediately for critical findings. Hand off to bn4j-debug. Otherwise batch results.
