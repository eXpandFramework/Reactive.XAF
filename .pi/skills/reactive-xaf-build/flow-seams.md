---
name: reactive-xaf-build/flow-seams
description: Use when changing what the /devexpress flow hands a build run, where a run is written down, how a start decides a build is already compiling, or how the DX pin question is answered — the wiring that connects the flow engine to a run, kept outside the engine so the engine stays within its line cap.
---

# flow-seams.ts — the flow's port to a run

Companion of `.pi/extensions/reactive-xaf-build/flow-seams.ts`. It sits between
the flow engine and a build run: it takes the flow's own seam bag and answers
what a run needs. The engine (`build.md`), the watch and its record
(`run.md`, `run-record.md`) and the tool (`tool.md`) all meet here.

It was split out of the engine when the engine reached its 400-line cap. It
holds one run's wiring — finding it, writing it down, and where its seams come
from — and the three question ports (the DX pins, the publish confirm, and the
Xpand pins), because a port is both the seam a suite
overrides and the way production reaches the real picker without a load-time
import. A second prompt
of its own anywhere else would lose that rule.

## What it carries

- **`runSeamsOf(seams)`** — the watch's seam bag: the pane probe and capture,
  the pane closer, the CPU sampler, the poll cadence, and the write port for a
  settled run. `tool.ts` adopts a run through this same function, so a watch
  built by the flow and a watch rebuilt after a reload cannot disagree about
  what they are handed.
- **`recordedRun(seams, started, pane)`** — writes the run down BEFORE the pane
  gets its command, and answers the handle the watch will use. When the store
  refuses, the reason comes back on the started build and rides the started
  notice: at that moment there is a notice to ride, and that is where a user has
  to learn the run was never written down.
- **`runningBuildRow(seams)`** — the record lookup a start guard CAN use: it
  answers a recorded run that is still compiling, so a caller can refuse instead
  of colliding. It filters on the PROFILE key first (one profile's row only), then
  `status = running`, then a marker that exists: a row whose marker has already
  landed is FINISHED — the watch has simply not reported it yet — so it blocks
  nothing. Ownership is NOT filtered: a running row owned by another live process
  is returned like any other, because that build still owns obj/, bin/ and the
  nuspec files, and a start that ignored it is the cross-window collision this
  page warns about. The caller decides how to word the refusal; `status` is the
  caller that adopts instead, and there the owner decides.

  This is the lookup, not the enforcement: the flow's start refusal today
  consults the watch in memory (`isBuildRunActive()`), so a second start from a
  RELOADED window is not yet blocked by the record. Anything that changes the
  start path has to keep that in-memory check until the guard is moved onto this
  lookup, or two builds will collide on the build directory.
- **`askDxUpdate(ctx, title)`** — the DX pin question's default answerer: pi-dev's
  searchable picker over Update, Skip and Abort, reached by a LAZY first-use
  import. `DX_ANSWERS` is the option list it renders.
- **`askPublish(ctx, title)`** — the publish question's default answerer: the same
  picker over Publish and Abort. `PUBLISH_ANSWERS` is the option list it renders.
- **`askPinsUpdate(ctx, title)`** — the Xpand pin question's default answerer,
  reached the same lazy way. `PINS_ANSWERS` is the same Update, Skip and Abort
  list the DX question offers; a suite supplies `seams.askPins` instead.
- **`AskPort`** — the one type all three question ports share:
  `(ctx, title) => Promise<string | undefined>`.

## The two rules a change here must keep

**Nothing `@pi/` at load.** The import is dynamic and first-use on purpose: a
static specifier would take the whole extension down wherever that name floor is
absent, which is why the same rule is stated on the flow page.

**An answer is `string`, not "maybe".** The port is typed
`(ctx, title) => Promise<string | undefined>` only because the picker can return
nothing, and what nothing MEANS belongs to each question, not to the type. The
DX port treats nothing as a refusal and stops before the pin phase, so a missing
answer can never become a silent rewrite of the DevExpress pins; the shipped
prompt throws when no UI can show it — the other way of refusing. The publish
port reads the same: nothing but Publish goes on to the queue. The Xpand pin
port is the one that does NOT stop: Skip, or nothing at all, keeps the pins,
writes no file, reports them kept, and the flow carries on.

## What a test drives

Both suites reach these through the real runtime, not through a fake:

- the flow writes a run down before the pane command, and the recorded row is
  what `status` reads after the watch is gone;
- a run recorded as still compiling is not adopted twice, and an aborted run is
  written down as stopped so it is not adopted at all;
- a start refused because a run is being watched in memory names that run; the
  record lookup above is where that refusal moves next;
- the pin question's shipped picker port IS driven: T73 omits `seams.askPins`
  and runs the real command in print mode, where the port notifies `Selector
  requires TUI mode.` and the pins stay. The DX and publish ports are not yet
  driven that way: every other flow case supplies its own answerer through the
  flow's seam bag, so a wrong `@pi/pi-dev` specifier in those defaults would not
  redden one of them.
