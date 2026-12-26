---
name: reactive-xaf-build/build
description: Use when changing the /devexpress flow engine — DX check, optional depPins, the background build run (supervisor script in a pane, watched out of band), the publish continuation, the failure and stall reports, the package-check port, and the runners the command surface drives.
drop-names: profile.name build_stamp head_sha clean_src built_at openDb readDb
---

# build.ts — the /devexpress flow engine

Companion of `.pi/extensions/reactive-xaf-build/build.ts`. All side effects go
through injectable `BuildSeams` (tests pass fakes). Repo-specific values come
from `seams.profile ?? rxProfile` (`profile.ts`).

This module is pure ENGINE: it imports no surface module. The command and its
registration live in `menu.ts`, which drives this engine through the runners
built by `createFlowRunners`. The run's lifecycle (`newRunId`, `runPaths`,
`writeRunScript`, `supervisorCommand`, `pruneRunDirs`, `trackedWrite`) belongs
to `run.ts`. The surfaces are two — `menu.ts` for the user, `tool.ts` for an
agent — and both drive this same engine; neither owns a run.

## Phases (`runBuildFlow`)

1. **DX check** — `getLatestDx`: max stable `DevExpress.ExpressApp`. The DX
   pin/feed helpers (`getLatestDx`, `readDxPins`, `rewriteDxVersion`,
   `rewriteBuildVersion`, `DX_FEED_URL`, `DX_PIN_RE`) live in `dxpins.ts`,
   split out of this engine at the 400-line cap; the phases below call them.
2. **Props compare** (`dxPhase`) — DevExpress.* pins: mixed → untouched;
   single shared version ≠ latest → Update | Skip | Abort. `build.ps1 -version`
   is aligned when the pins are at latest (or after an update): Lab → the
   DX-derived base (`dxBaseVersion`, 26.1.4 → 26.1.400.0); Release → the next
   release after the last published `profile.nugetId` on the Xpand server and
   nuget.org (same DX minor, build + 1, revision 0 — 26.1.400 → 26.1.401.0).
   A failed consultation aborts the flow; no silent fallback to the DX base.
   The Reactive.XAF version file is left alone by the flow: the build's own
   version step restores that file and derives its version from the DevExpress
   pins (`Build/XafVersion.ps1`: 26.2.3 → 4.262.0.0), so a flow write before the
   build would be undone — that rule moved out of this engine on 2026-12-24.
3. **depPins** (`depPinsPhase`) — skipped when `profile.depPins` is unset
   (RX). Expand: latest `Xpand.Extensions` from the matching feed, rewrite
   `Xpand.Extensions*` / `Xpand.XAF.*` ask-first.
4. **VM pre-warm** (`prewarmPhase` → `prewarmVms`, publish.ts) — after the DX/pin phase and
   before the pane takes the build. A readable probe starts exactly the agents
   that can start, an unreadable one blind-starts C11-C14 (Hyper-V's "already in
   its current state" answer for the agents that are up is tolerated). Never
   waits for Running, never throws. Returns `{ notes, attention }`: the notes
   ride the started message, `attention` adds a `steerWatch` warning that spends
   no model turn. A flow that aborts earlier (DX prompt, feed consultation)
   leaves the VMs alone.
5. **Build** (`startBuildPhase`) — `profile.buildCmd` plus `profile.buildEnv`
   (RX: `MSBuildWarningsAsMessages=MSB3026`, see `profile.md`) in a right-side
   pane, via the run's supervisor script (`run.ts`): the pane is opened, the
   supervisor line is typed, and the phase returns on a STARTED build, where
   `startBuildRun` takes over. No pane → the same command runs in-process
   through `watchInProcessRun` with the SAME env, handed to the command runner
   (`RunOpts.env`, see `pane.md`), so a fallback run cannot lose what the pane
   run would have had. That fallback is a RUN like any other:
   `startBuildPhase` hands `watchInProcessRun` the same handle the pane path
   registers, so `activeBuildRun()` and `isBuildRunActive()` answer for it and
   the running check refuses a second start. Before that they answered null for
   it, the check passed, and two brx processes collided on `obj/`, `bin/`,
   `Build/nuspec/*` and `src/Common/AssemblyInfoVersion.cs`. Either way the
   command never awaits the build, so the agent stays reachable.
6. **Publish** (`publishPhase`) — runs from the watch when the marker reports
   exit 0: the VM gate (C11–C14 must answer Running, see `publish.md`) → commit
   → optional `git push ${profile.pushRemote} HEAD:master` → `profile.queueCmd`
   → `monitorPhase` (the AzDO watcher and the release watch start, and the
   report returns).

## The watch's half (`buildRunReporter`)

- `done` 0 → `notes.push("build succeeded")`, then `finishPublish`. A throw
  inside the publish is caught and reported as a warning steer (with the notes
  so far), never as a swallowed rejection.
- `done` ≠ 0 → `finishMessage` → `failureResult` with the exit code and the
  bounded pane tail, plus the marker note when the code was unreadable.
- `died` → "the build pane is gone and no exit code was written" plus the tail.
- `stall` / `overrun` → one report each, nothing killed.

The strings and the delivery live in `report.ts`; `warn(pi, ctx, msg)` pairs a
toast with a steer.

## Seams

`CommandRunner` is `(cmd, opts?: RunOpts)`; `RunOpts` (pane.ts) carries `cwd`,
`timeoutMs` and `noProfile` — the VM probe is the one caller that sets
`noProfile`, because what the user profile loads must never decide whether a
probe answers.

`BuildSeams.profile?: RepoProfile` (default `rxProfile`). `ghFetch` for the
watcher's GitHub step, plus `ghToken` / `releaseIntervalMs` /
`releaseDeadlineMs` as the release watch's ports (`github-release.ts`):
production leaves the three unset and takes the environment and the shipped
defaults. `stampPath` overrides the store this extension owns
(default: its own `reactive-xaf-build.db`, see below) — the SAME store and path
carry the green stamp AND the run's row. `log` is
the publish phases' one line per command: `defaultSeams` wires it to
`report.ts` `lazyLog()` (a first-use dynamic import of the shared `Log`, because
a static `@pi/` specifier cannot link under the suite's resolver hook), and a
suite that injects none logs nowhere. The run
watch adds `probePane`, `sampleCpu`, `runPaths`
and `runCadence`; the flow no longer assembles that bag itself — `flow-seams.ts`
`runSeamsOf` does, together with `recordedRun` (the run written down before the
pane gets its command). `delegateWindow` was removed 2026-08-25 and the flow
never consults a window.

`askDx` is the DX pin question's port — `(ctx, title) => Promise<string |
undefined>`, defaulting to `flow-seams.ts` `askDxUpdate`: pi-dev's
`searchableSelect` over Update / Skip / Abort, reached by a LAZY first-use
import because a static `@pi/` specifier would take the extension down where
that name floor is absent. The flow holds a port rather than a picker, so a
suite answers the pin question with its own. Two ways to answer nothing are both
refusals, never a rewrite: the shipped prompt THROWS when no UI can show it, and
an answerer that resolves `undefined` aborts the flow before the pin phase runs.
Either way `dxPhase` is never reached with a missing answer, so it can never
rewrite `Directory.Packages.props` by accident.

`askPublish` is the publish question's port — the same shape, defaulting to
`flow-seams.ts` `askPublish`: the searchable picker over Publish and Abort,
reached by the same lazy first-use import. The publish phase asks through
`seams.askPublish ?? askPublish` with the same title and the same two answers,
so a suite answers the question with its own and production reaches pi-dev's
picker without a load-time import.

`askPins` is the Xpand pin question's port (eXpand only) — the same shape,
defaulting to `flow-seams.ts` `askPinsUpdate`, the searchable picker over Update,
Skip and Abort. The pin phase asks through `seams.askPins ?? askPinsUpdate`; a
suite answers it with its own, and an answer that is neither Update nor Abort —
Skip, or nothing at all — keeps the pins and says so.

`nugetCheck` is the package check's port — `NugetCheck`, the shape
`assertNugets` already has (`seams, profile, repoRoot, choice, retries?,
retryMs?` → `{ ok, detail }`), defaulting to `nuget-assert.ts` `assertNugets` in
`defaultSeams`. `watcher.ts` STARTS it and returns; nothing awaits it, so the
chain can fail and be reported while the check is still asking. The port exists
because that detached call has two arms a suite can reach no other way: a check
held shut by the case (the verdict lands only when the case allows it) and a
check that THROWS (the real one catches every feed failure inside its own
attempt, so a rejection can only come from outside it). Production leaves it
unset and gets the real half-hour window.

`steerFailure` is the sink a refused run-RECORD ENDING steers through. The start
write has a different surface: its reason comes back from `recordedRun` and rides
the started notice, because at that moment there is a notice to ride and the user
must learn there that the run was never written down. `steerFailure` is wired to
the same `steerWatch` the flow already uses, so both are one warning in the
conversation with no toast and no model turn.

## The surface boundary

`createFlowRunners(pi, ctx, merged, cwd)` returns the two entries a surface
calls — **menu.ts** and **tool.ts** both do: `FlowRunner`
(`runFlow(choice, mode?, projectPick?)`, the mode from `menu.ts`'s `FLOW_ROWS`;
`tool.ts` passes `"build"`) and `WatchStarter`
(`startWatch(choice, projectPick?)`). Both resolve the profile
and repo from the project pick (`seamsForPick`); a missing tree answers "not
inside the repo" through `refuse`, which toasts it as a warning and returns it —
the return value alone used to leave the user staring at nothing. A second
start answers with the RUNNING run: its id and whether it lives in a pane or
in-process, so a caller can find it instead of guessing why nothing happened.

## Skip-build variant

The `"publish"` flow mode: phases 1–5 omitted, publish + watcher run unchanged
in the command call itself (nothing to watch). The old `skipBuild = true`
boolean became a mode (`FlowMode`), so a pick can never be mistaken for a flag.

## Flow modes (`FlowMode`)

- `"publish"` — the skip-build variant above.
- `"build"` — the full flow. A green build continues into the publish on its
  own (`buildRunReporter`).
- `"buildIfNeeded"` — `buildNotNeeded` asks `buildNeeded` (below) and puts the
  verdict in the notes: FRESH answers "build not needed — <reason>" and
  publishes like `"publish"`; STALE answers "building — <reason>" and runs the
  full flow, which publishes on green. The order inside `runBuildFlow` matters:
  the running-build refusal comes BEFORE this decision, so a build-capable row
  never starts a second run and never publishes behind a live one.

## Build & Publish — the stamp (`stamp.ts`)

The row exists so a publish does not rebuild a tree a green build already
proved. The stamp — the store, its `(profile, mode)` key, its schema version and
the four freshness conditions — is owned by `stamp.md`; this module only decides
WHEN to ask. `buildIfNeeded` calls `buildNeeded(seams, repo, mode)` through
`buildNotNeeded` and puts the verdict in the notes (`build not needed — …` or
`building — …`), and a green run calls `recordGreen(seams, repo, mode)` in
`buildRunReporter`'s green arm AFTER the publish returns, so the recorded HEAD is
the one the next flow will actually see. `seams.stampPath` points the store at a
temp dir in tests.

A red build records no GREEN STAMP row. The run's own row is a different matter:
the same store, through the same `stampPath`, carries it — written at the start,
before the pane gets its command, and closed with the ending it has: the marker's
code when one lands, `died` when the watch is lost, `stopped` when the user
aborts. No row is left looking in flight. So a failed run does leave a trace, and
that trace is not stamp data to clear; only the green row decides a publish.

Every store failure degrades instead of throwing, with the surface the write
deserves: a read answers STALE with its reason in the started notice, a refused
START write puts its reason in that notice, and a refused ENDING steers once
through `steerFailure`. The single contract and the whole store rule live in
`stamp.md`, and the run's row in `run-record.md`.

## Outcome strings

`summaryResult` / `failureResult` use `profile.label` (RX: "Reactive.XAF
build — <choice>"); the older note in this file said `profile.name`, which
`RepoProfile` never had. User aborts never deliver. Real BUILD failures steer;
a refused start write does not, it rides the started notice. `startedMessage`
names the pane and the run id.
