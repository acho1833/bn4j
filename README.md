# BN4J Flow

Private engineering workspace. No application routes or product requirements yet.

## Start a batch

Give **BN4J PM** your requirements in its Orca Home chat. Explicitly authorize start. The Bot checks the policy and runs the following from Git Bash. Its native Orca identity lives in Orca. All BN4J skills and controls live here.

```bash
cd /c/Users/kchoj/workspace/bn4j
source flow/env.sh
pnpm bn4j status
pnpm bn4j start
```

Start binds the unique PM Home chat. The owner can run the following from this repository in Git Bash.

| pnpm bn4j command  | Behavior                                                         |
| ------------------ | ---------------------------------------------------------------- |
| status / resources | Read shared state or refresh machine load                        |
| doctor / backlog   | Check local tools or list open GitHub issues                     |
| pause / resume     | Hold new starts or recheck the subscription and rearm monitoring |
| stop               | Persist a stop and let existing work reach a checkpoint          |
| stop --now         | Additionally request guarded Orca worker stops and check exit    |
| inspect DISPATCH   | Read the exact Orca record                                       |

A stop does not close your PM chat. Workers check status before edits and integration. If pnpm is unavailable, use Node 24 directly with `node flow/cli.ts stop --now`. Keep the PC and Orca running. A local timer observes usage and system load about once per minute during active work. It holds new launches at 90% CPU or memory until both drop below 85%. This is admission control, not an OS cap.

At 2% remaining in any reported Codex window, Flow holds dispatch, requests worker stops, preserves worktrees and waits for the last limiting reset. A fresh reading above 2% allows one PM wake to reconcile and continue. Manual pause or stop cancels the timer. Uncertain shutdown or delivery requires inspection. After a restart, check status and Orca worker records, then pause and resume to rearm a running batch. Never assume silence means exit. If the launch receipt was lost, the PM can use `pnpm bn4j reconcile TREE DISPATCH` after confirming the exact match in Orca.

The local Orca recovery schedule runs `node flow/cli.ts recovery-check HOME_ID` every 15 minutes in the main checkout. It verifies matching local worker completion, exit, terminal release, a clean checkout and a bounded Markdown report in the Git common directory. A verified exit frees execution capacity once and appears under `pendingReview` in status. The PM still checks evidence, settles the assignment, and owns independent review and integration. Uncertain exits stay reserved. The command skips on protected holds. It neither launches workers nor resumes Flow.

Progress and recovery reminders appear under `monitorNotice` and on the PM Home item linked to [issue #43](https://github.com/acho1833/bn4j/issues/43). An unconfirmed notice stays visible for reconciliation. It does not change usage or pause state. PR monitoring runs separately every 15 minutes.

## Delivery

GitHub Issues are authoritative. Use `bash flow/github.sh issue list` or `bash flow/github.sh pr list` for authenticated access. See the PM [batch guide](.agents/skills/bn4j-pm/references/batches.md) and [protected rules](flow/POLICY.md). Execution records live in Git's shared directory in bn4j.sqlite. Do not commit task files, secrets, test output or local databases.

Node 24 is pinned by .nvmrc. Use `source flow/env.sh` in Git Bash to select the installed standalone pnpm. Install with `pnpm install --frozen-lockfile` per checkout. Dependencies and Next output stay local. The pnpm store is shared. Use `pnpm test flow`, `pnpm check` and `pnpm typecheck`. Playwright uses one Chromium worker through the installed Chrome channel. Add App Router routes and selected shadcn/ui components only after product authorization. Schema comes from Effect.

For an isolated Neo4j Community instance, set NEO4J_PASSWORD in ignored .env and use `docker compose up -d` once the engine is running. Defaults bind localhost ports 17474 and 17687 to avoid the existing database. Use a unique Compose project and host ports for parallel databases. Do not modify the existing data.
