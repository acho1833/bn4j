# Server ownership and worktree closeout

Apply this procedure to development, QA, verification-only work and PM retirement. It supplements [policy](../../../../flow/POLICY.md); it never authorizes a launch, shutdown or deletion during a hold. Use explicit Windows Git Bash (`C:\Program Files\Git\bin\bash.exe`), change to the assigned checkout and `source flow/env.sh`. Run `pnpm bn4j status` (or `node flow/cli.ts status` if pnpm attempts an install), and checkpoint material progress. No install is needed for documentation-only verification.

## Before a server starts

1. Check exclusive worktree ownership and current Flow controls. At 2% or less capacity, pause or stop, preserve progress. Hold new work at 90% CPU or memory until both are below 85%; recovery never overrides a manual pause or stop.
2. Inventory existing BN4J servers across assignments, including idle leftovers and the local preview. Count server instances, not launcher processes or individual listening sockets. Maximum three total, of which at most two may be temporary QA servers. Unknown ownership or an incomplete inventory means hold, not an available slot. Coordinate reservations with PM so simultaneous workers cannot both consume the last slot.
3. Reuse an existing matching preview when its owner permits, revision, checkout, configuration and fixture match, and the test will not alter shared state. Record the match and owner. Reuse grants no ownership or shutdown permission. Never change or stop a shared preview.
4. Before launching an owned server, record assignment, absolute worktree, revision, purpose, owner, intended ports and a sanitized command identity (executable, entry point and safe arguments). Immediately after launch, record the launcher PID and start time, actual Windows listener/child PIDs, creation times, parent chain and ports. A Bash `$!` can identify a wrapper rather than the Windows listener; it is insufficient alone. Never save credentials, full environment dumps or unredacted command lines.

Use read-only Windows observations from Git Bash. For example, this census shows TCP listeners and established connections without command-line secrets:

```bash
powershell.exe -NoProfile -Command 'Get-NetTCPConnection -ErrorAction Stop | Where-Object { $_.State -in @("Listen", "Established") } | Select-Object LocalAddress,LocalPort,RemoteAddress,RemotePort,State,OwningProcess | ConvertTo-Json'
powershell.exe -NoProfile -Command 'Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,CreationDate,ExecutablePath | ConvertTo-Json'
```

Map observations to known launch records and verified worktrees; a PID, executable path or port alone does not prove ownership. Inspect command identity locally when necessary, redact before preserving evidence. Capture observation time. Access errors, inaccessible process details or missing ancestry are uncertainty, never proof of absence. Include IPv4 and IPv6, all actual listener ports and descendants, not only the expected Next.js port.

## Worker cleanup on every exit

Before starting clients or server, arrange one cleanup path: a test harness `try/finally`, or a Git Bash `trap` for `EXIT`, `INT` and `TERM`. Keep the original test outcome; report cleanup failures separately. Do not add repository hooks or lifecycle machinery. Cleanup must run after success, thrown test failure and catchable interruption. A hard termination cannot guarantee a trap ran: checkpoint the inventory early and report cleanup unverified on recovery.

The cleanup path must perform these steps in order:

1. Close only this assignment's test clients, browser contexts and driver connections. Do not close a user browser or another assignment's sessions. Check established connections and known client/session ownership again. Any remaining connected client, including an uncertain connection, blocks server shutdown; report to PM rather than disconnecting it.
2. Re-read the saved launcher and listener identities immediately before each action. Require matching PID **and creation time**, command identity, worktree and owned ancestry. Stop only positively identified owned processes, using their controlled terminal's normal shutdown first. Never kill by process name or port; never use an indiscriminate tree kill. If an owned child survives its launcher, verify that child's saved identity separately before shutting it down. PID reuse or changed ancestry means leave the replacement alone and escalate.
3. Observe completion of both launcher and every owned child/listener. Requery recorded PIDs and all recorded ports. A closed port alone does not prove process exit; a launcher exit alone does not prove child exit. If a port now belongs to a different process, do not stop it: record the new identity, the original process's verified exit and the remaining occupancy.
4. Preserve commands, timestamps, before/after identities, client disposition, process exit observations, port results and exceptions outside the checkout. Report failure or unavailable evidence honestly; do not silently retry, suppress cleanup errors or claim a released port without observation. If no server was started, say so and still account for owned test clients. A reused preview remains running with its owner recorded.

Do not improvise a shutdown command when ownership is incomplete. Report exact blocker and saved inventory to PM. Pause, interruption or uncertain exit preserves the worktree; cleanup evidence never grants retirement permission.

## PM retirement gate

Worker completion mail is evidence to inspect, not proof of process exit. Before retiring one exact completed workspace:

1. Preserve the report, logs and necessary reproduction artifacts in Git's common directory or another verified location outside the retiring tree. In Git Bash, obtain an absolute location with `git rev-parse --path-format=absolute --git-common-dir`. Verify saved files are readable and complete. Do not copy credentials or commit runtime evidence.
2. Recheck controls and ownership. Inspect `orca orchestration worker-show --dispatch "$dispatch_id" --json` for the exact assignment and confirm actual worker exit, not just a completion message or an idle prompt. Reconcile with Flow and Orca worktree/session/terminal records. An active client, terminal or connected agent session means hold; never stop one just to permit removal. No new retirement during pause, stop or interruption.
3. Independently reobserve the recorded processes and ports using the worker procedure. Require verified owned exit or an explicit, still-owned reused preview outside the retiring tree. A shared preview depending on the retiring tree blocks removal. Unknown listeners, reused identities, missing evidence or unresolved occupied ports require a recorded deferral.
4. Confirm exact absolute path, branch and HEAD using Orca and `git worktree list --porcelain`. Inspect `git status --porcelain=v1 --untracked-files=all` and `git ls-files --others --ignored --exclude-standard` in that checkout. Dirty files, untracked files or unknown ignored contents mean hold. Account for every known ignored artifact, preserving needed evidence first; do not blindly delete ignored directories. Verify all local commits are integrated against the current authoritative target; unmerged or uncertain commits mean hold. For a squash merge, verify PR merge state and the resulting content rather than assuming ancestry.
5. Only after all gates pass, run `orca worktree rm --worktree "path:$completed_absolute_path" --json` from a surviving workspace. Resolve and verify the exact selector first. Never use `current`, `active`, `--force`, `--delete-branch`, hook overrides or raw filesystem deletion. A refusal is a blocker, not a reason to escalate removal flags.
6. Verify the exact entry is absent from both `orca worktree list --json` and `git worktree list --porcelain`, and that the expected checkout path is absent. Confirm preserved evidence remains readable and branch was retained. Record result or discrepancy; do not retry an uncertain removal without inspecting its actual outcome.

## Short handoff field

Use on pass, failure, interruption and verification-only reports:

`Servers: none | reused <owner/tree/ports> | owned stopped <PID+start/ports> | deferred <identity/reason>; clients: <closed/remaining/none>; evidence: <absolute external report path>; blocker: <none or exact next action/owner>.`

The report carries the full identity and before/after observations. PM appends `Retirement: removed <exact path + verification> | deferred <reason/next owner>` after its independent gate. Synthetic walkthroughs verify guidance only; they never prove a real server stopped or a real worktree is safe to remove.
