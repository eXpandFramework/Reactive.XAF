---
name: reactive-xaf-build/run
description: Use when working on the build run — the per-run temp dir and supervisor script, the exit marker, the pane-death and stall/overrun backstops, the cadence seam, abort, and why the watch never kills a build.
---

# run.ts — the build run: lifecycle and watch

Companion of `.pi/extensions/reactive-xaf-build/run.ts`.

The per-run temp artifacts — the dir, `runPaths`, `supervisorScript` with its
exit marker and `RXAF-RUN-DONE` sentinel, `trackedWrite` and the TTL prune —
live in `run-script.ts` (`run-script.md`), split out at the 400-line cap and
re-exported from here. This file owns the run's state and its watch.

`/devexpress` hands the build to a pane and returns; this module owns the run
from there. It is both the run's lifecycle and its watch. Nothing awaits a
build inside the command handler, so the agent stays reachable and the result
arrives as a message instead of a hang.

## Lifecycle

- `newRunId()` — `${Date.now()}-${process.pid}`. Two sessions building in the
  same millisecond must not share a run dir: one would overwrite the other's
  supervisor script and marker.
- `runPaths(runId)` — `%TEMP%/rxaf-build-<runId>/` holding `run.ps1` (the
  supervisor) and `exit.code` (the marker). A fresh dir per run, so a stale
  marker can never report a later build.
- `supervisorScript(cmd, marker, env)` — runs the build in a NESTED `pwsh`, so
  an `exit` (or a crash) inside the build cannot skip the marker write, then
  writes `$LASTEXITCODE` (falling back to `$?`) into the marker with
  `[IO.File]::WriteAllText`, inside a `try/catch`. It then ECHOES
  `marker=<path> code=<n> exists=<True|False> err=<first error|empty>` and
  `RXAF-RUN-DONE code=<n>` into the pane: the marker's own state, visible in the
  window it happened in, and the run's second completion signal. It also
  exports `MSB3026` as a message for the run, see below.
- `writeRunScript(paths, cmd)` — writes the script, creating the run dir,
  through `trackedWrite(file, data)`: every file write rides pi-dev's tracked
  seam from `globalThis`, and a missing seam is a loud error.
- `supervisorCommand(paths)` — the short line typed into the pane:
  `pwsh -NoLogo -File "<script>"`. The logic lives in the file, so a partially
  delivered keystroke cannot lose the exit code.
- `pruneRunDirs(ttlMs = 24 h)` — best-effort TTL cleanup. Age-based on purpose:
  a "newest N" rule deletes a live build's dir, including another session's
  concurrent run whose marker this process never reads.

## The build env, owned by the profile

`supervisorScript(cmd, marker, env)` / `writeRunScript(paths, cmd, env)` write
one `$env:NAME = 'value'` assignment per entry ahead of the build line, so the
nested pwsh inherits it. The env is the CALLER's: `run.ts` owns no build policy,
because the same template serves every profile that shares the pane. A
malformed name throws at write time instead of producing a broken script. Both
branches of a run get it: a pane run through the script, the no-pane fallback
through `RunOpts.env` on the command runner (`pane.ts`), so the two are
interchangeable.

RX declares its own in `profile.ts` (`buildEnv`): `MSBuildWarningsAsMessages =
'MSB3026'`. The shared `bin` folder is written by many projects at once, so the
build's own parallel workers collide on the same DLL now and then; MSBuild's
copy task retries, logs `MSB3026` (a notice), and the copy succeeds. Under
`-WarnAsError` that notice alone failed a Release run on 2026-09-20, and each of
its three attempts reproduced it. A copy that genuinely fails is untouched:
exhausted retries log `Copy.Error`, an error, and still stop the build.

Scope, on purpose: local runs only. The Azure pipeline reaches the same psake
`Compile` task (`Build/BuildPipeline.yml` → `Build/BuildPipeline.ps1`, with
`-WarnAsError`) and keeps failing on that notice by decision, not by oversight:
moving the setting into the shared build entry would change the pipeline too. If
the notice ever fails a pipeline run, that entry is where it belongs. Where the
setting does apply it is an MSBuild property from the environment, so a
project-level definition that does not compose it simply drops the downgrade and
that project fails as before.

## Signals, in the order a tick reads them

1. **Exit marker** — the supervisor's code, consume-on-read. The primary signal.
2. **Sentinel** — the pane's `RXAF-RUN-DONE code=<n>` line, read from the
   capture and trusted only once the pane has held still for
   `SENTINEL_IDLE_POLLS` (2) consecutive polls. This is the signal for a run
   whose marker write died: on 2026-10-25 a build printed `psake succeeded`,
   returned to a prompt and left no `exit.code` at all, and because the marker
   was the only completion signal the chain went silent — no publish, no queue,
   no notification, and no error in the pane. The marker still WINS when both
   arrive: it is the supervisor's own write, and a pane line cannot override it.
3. **Pane death** — the probe answers dead or gone and no marker arrived: the
   build host vanished, reported as a failure with the captured tail.
4. **Stall** — no new pane output AND no CPU progress for `stallMs` while the
   process is alive: reported once.
5. **Overrun** — running longer than `overrunMs`: reported once.

A stall or an overrun never kills the build. The only closer is the user's
abort (`/devexpress` → "Abort build"), which closes the pane.

## A seam that never answers

The watch never waits for a seam. The exit marker is a local file read; the pane
read (probe, then capture) and the CPU sample are FIRED, and their answers land
in the run's state when they arrive — one read in flight at a time, never a
race, never two of them in parallel. A read still in flight past
`readBudgetMs(cadence)` (three ticks' worth, never under a quarter second) is
written off and a later tick asks again, so a pane that stopped answering costs
the pane-death and stall backstops their freshness and nothing else: the marker
is still read on every tick.

Before this, the tick awaited each seam and marked itself busy first, so ONE
promise that never settled stopped every later tick at the guard — the marker sat
unread, the outcome was never reported (no toast, no steer), and the next build
was refused as "already running", which was return-only then and therefore
invisible (it is a warning toast now, see `build.md`).
A missing answer never reads as a dead pane: death is declared only by a real
negative answer. The report chain needs no bound of its own: `finish()` calls
`stopBuildRun()` before it awaits the report, so a hung report leaves a STOPPED
run rather than a wedged one. `build-tests.ts`'s T57 pins the whole thing: with
the sampler, the pane capture and the pane probe all answering long past the
budget, the build's outcome still lands.

## The fallback is a run

`watchInProcessRun` wraps its promise in the same `newRunState` factory the pane
path uses, so `activeBuildRun()` and `isBuildRunActive()` answer for a pane-less
build too. Before that they answered null, `runBuildFlow`'s running check passed,
and a second start launched a concurrent brx — the obj/ bin/ nuspec collision the
guard exists to prevent. The state is released when the build settles, and the
settle path reports only while it still owns the state, so an abort (which
cannot kill an in-process build) stops the watch and reports nothing. `menu.ts`'s
abort text says exactly that instead of claiming a closed pane.

## Cadence (`RUN_CADENCE`)

| Key | Default | Job |
|---|---|---|
| `signalMs` | 2000 | the tick: marker check plus the cadence gate |
| `probeMs` | 10 s | pane liveness plus output capture |
| `cpuMs` | 30 s | CPU sample of the pane's process tree |
| `stallMs` | 10 min | silence AND CPU idleness |
| `overrunMs` | 20 min | runtime report |

10 and 20 minutes are the local-build numbers: a local Lab build skips the test
suite the AzDO pipeline runs, so it is far shorter than the ~39-minute pipeline
figure. Tests inject `runCadence` through `BuildSeams` (10 ms ticks and tuned
windows), so the thresholds stay a seam, not a constant.

## State and API

- `startBuildRun(handle, seams, report)` — one run at a time; a second start
  returns false and the flow refuses with "already running".
- `reattachBuildRun(handle, seams, report)` — the same watch, for a run whose
  row says it is still in flight and that this window is no longer watching
  (`tool.ts` calls it from `status` after a reload). The starting side is
  already behind it; what the watch adds is the ending.
- `activeBuildRun()` — the run in flight, feeding the menu's abort label.
- `isBuildRunActive()`, `stopBuildRun()`, `abortBuildRun(close)`.
- `watchInProcessRun(promise, report, handle, record)` — the no-pane fallback:
  the promise is the signal, the report still never blocks the command, and the
  run is registered like any other. The handle is REQUIRED, not optional: it is
  how `activeBuildRun()` answers for a pane-less build, and an optional
  parameter let a caller create a run nothing could see (see "The fallback is a
  run").  `record` is the run-record port the fallback writes its ending through
  (`run-record.ts` `runRecorder(seams)`, or `runSeamsOf(seams).record`); it is
  OPTIONAL and defaults to `null`, and `null` means "record nothing" — pass it
  whenever the flow has seams. What passing nothing costs is exact: no row is
  written for a start, so a later status has nothing to adopt. What it never
  costs is a row stuck at `running`, because a row with no marker is refused
  rather than adopted (`run-record.md`, "What reads it").
- `readMarker(marker)` — consume-on-read: `undefined` when the file is absent
  or still empty (a mid-write is never read as success), a number, or null
  when the content is not a number (terminal, reported as a failure).

The watch's own state lives on `globalThis` (`Symbol.for("reactive-xaf-build.run")`),
like the AzDO watcher, and a reload therefore drops the WATCH. The RUN outlives
it: the flow writes the run down before the pane gets its command and the watch
writes how it ended (`run-record.ts`, `run-record.md`). `status` reads that row
when no run is in memory, so a reloaded window either adopts the run and
reports its outcome or reports the code the row already holds — never silence.
The record is also written by an abort (`stopped`) and by the in-process
fallback, so those runs are as visible to a later window as a pane run.

The wiring that connects the flow to a run — `runSeamsOf`, `recordedRun` and the
DX pin question's port — lives in `flow-seams.ts`: it is the run's side of the
flow, and it kept `build.ts` inside its 400-line cap.

That port has a contract. `askDx` is
`(ctx, title) => Promise<string | undefined>`, and its default is pi-dev's
`searchableSelect` over `["Update", "Skip", "Abort"]`, reached by a LAZY
`await import("@pi/pi-dev/llm-utils.js")` on first use — never a static import,
which would take the whole extension down wherever the `@pi/` name floor is
absent. A suite overrides it through `seams.askDx` with its own answerer, which
is how the flow suites answer the pin question. With no UI it refuses rather
than guesses: the picker notifies and answers nothing, and the flow treats that
as "no answer", never as Update.
