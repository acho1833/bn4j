# Heavy verification and fixture readiness

This reversible scheduling trial supplements [policy](../../../../flow/POLICY.md) and [#81 closeout](server-closeout.md); it adds no service, launcher, permission or weaker gate. Preserve two developer seats plus one QA/flex seat and the PM. Independent light documentation, review and planning remain eligible only while controls permit.

## Preflight without dependency bootstrap

Use explicit Windows Git Bash (`C:\Program Files\Git\bin\bash.exe`), enter the assigned checkout and `source flow/env.sh`. Read Flow status on every wake. When pnpm bootstrap is known in a fresh checkout, use the existing fallback **before invoking pnpm**:

```bash
node flow/cli.ts status
node flow/cli.ts resources
node flow/cli.ts checkpoint NUMBER TREE "progress and next step"
```

Substitute the assigned issue and exact owner tree. These existing commands do not require an install; a status query must not install packages. In #117, `pnpm bn4j status` unexpectedly bootstrapped 17 packages before interruption, exited 1, and direct Node status showed a resource hold. Preserve that checkout and partial ignored artifacts as unverified; do not infer a completed install, repeat bootstrap or restart automatically. Use direct Node immediately on the authorized continuation. This fallback does not replace required `pnpm bn4j dispatch FILE` from main, product dependency checks, frozen installs when actually needed for verification, or owner controls.

Before every workload and handoff, recheck exclusive ownership, Flow mode, capacity and resources. At 2% or less capacity preserve and yield; at 90% CPU or memory hold new work until both are below 85%. Manual pause/stop, unknown state or uncertain ownership remains a hold despite recovery. No paid usage or automatic restart.

## One heavy phase at a time

PM coordinates a measured three-phase trial: (1) prepare/build, including installs and PM Docker builds; (2) isolated fixture startup/readiness; (3) acceptance, including typecheck and rendered runs. These are scheduling phases, not new acceptance gates or permission to skip required tests. Assign one heavy owner at a time across all seats, including PM; serialize heavy steps within a phase. If no database is needed, record phase 2 as not applicable. Keep only the verified fixture needed by phase 3, within all existing limits.

Before admission, record owner/issue/tree/SHA, phase, bounded purpose and deadline, expected resources/ports and matching artifact identity. Obtain PM's explicit handoff; do not race a resource check against another worker's launch. Existing server census and reservations still apply: three total servers, at most two temporary QA servers, including leftovers and preview. Unknown ownership or incomplete inventory blocks admission.

At each transition report outcome, sanitized start/end/elapsed times, resource holds and coverage gaps, plus client/process/container/port release evidence or the exact retained fixture identity and owner. The next owner starts only after PM verifies the prior heavy activity ended and reconciles retained resources and current controls. A completion message or closed port alone is insufficient. Never use a scheduling handoff as product acceptance or worktree retirement permission. PM measures first-attempt time, startup time, active heavy time, hold duration and release time for each phase, then compares outcomes before retaining or reverting this trial.

Reuse an exact built artifact only after verifying tree/revision, image digest, configuration, dependency lock and intended fixture compatibility; record the match. A surviving image after an interrupted build does not prove wrapper success or live acceptance (#107). Never silently rebuild during another owner's phase or treat stale evidence as current verification.

## Bounded isolated Neo4j startup before acceptance

1. Before launch, verify disposable synthetic ownership, exact container/image identity, local-only network/ports, database scope and CPU/memory/heap/page-cache limits. Record sanitized identities, timestamps and a bounded startup observation deadline justified by prior evidence. Never access or write a shared database; ambiguous ownership means stop and ask PM. Arrange client-first cleanup before any connection.
2. Observe logs and actual readiness within that bound, checking controls at meaningful observations. Use bounded readiness observations with explicit connection timeouts and condition-based completion, never arbitrary sleeps or blind retry loops. A running container, open Bolt port or elapsed time alone is not readiness. Before seed, establish authenticated connectivity to the exact owned endpoint/database and complete a harmless known-answer read (for example `RETURN 1 AS ready`, expecting exactly one row with integer 1).
3. Only then begin the separately recorded seed and acceptance work authorized for that synthetic fixture. Record successful seed, snapshot, parameters and independent oracle before claiming acceptance. Startup success never substitutes for product, Browser or rendered checks.

Classify delayed startup as unavailable acceptance while the instance is still progressing without a terminal error. If the deadline expires, stop acceptance and hand off evidence; PM may authorize a separately bounded continuation after controls and exact identity are revalidated. Do not automatically restart or launch a second fixture. Terminal configuration/authentication/image/resource errors require diagnosis and PM routing, not repeated launches. A failed connection before any write is not a successful seed. A write or commit with uncertain acknowledgement is an uncertain outcome: quarantine that attempt, preserve evidence and reconcile by authorized observation only; never retry the write or seed blindly.

On every outcome, including timeout, thrown failure and interruption, follow [#81 client-first cleanup and verified release](server-closeout.md): close owned browser/driver/session clients first, revalidate exact PID plus creation time/ancestry or full container identity, stop only verified owned resources when controls permit, observe all owned exits and ports, and report uncertainty. Connected or uncertain clients, PID reuse, shared previews and unknown ownership block shutdown. Holds do not authorize cleanup overrides. Preserve external evidence and worktree; PM alone verifies retirement. Include the existing server/client disposition field even when nothing launched.

## Worked example and evidence limits

The preserved #94/#107 evidence and PM observations include one fixture ready in 90 seconds and another under the same CPU/memory limits taking 1006 seconds, opening Bolt after the check ended. This proves variable readiness, not a CPU culprit. #94's bounded check ended before readiness without seeding; #107 attempted seed before readiness and never obtained a successful seed/snapshot/oracle. Both leave live acceptance unavailable.

For a late-ready fixture owned by QA, PM queues a competing Docker build rather than starting it during startup. At the observation deadline QA records elapsed time, logs, authenticated-read status and uncovered acceptance, closes clients and reports exact retained identity or verified release. A later Bolt opening alone changes no verdict. After fresh controls and identity checks, PM can authorize bounded readiness continuation on that same owned fixture; seed remains blocked until the authenticated known-answer read passes. Otherwise PM arranges verified disposal and only then admits the build. If the retained instance or connections cannot be attributed, neither shutdown nor competing admission is inferred safe.

#24 adds the interruption case: a rendered navigation timeout leaves its unexecuted narrow recovery check uncovered, even when earlier checks passed; finally cleanup and saved process/port observations remain separate evidence. Preserve first attempts and hold intervals, not just a later successful timing. For all three phases record exact artifact reuse, missing Browser/rendered coverage, deferred release owner and next action without credentials, full environments or private data.
