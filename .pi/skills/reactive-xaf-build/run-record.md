---
name: reactive-xaf-build/run-record
description: Use when a build's outcome must survive a window reload — the run_state row written before the pane gets its command and settled when the run ends, why status reads it instead of answering silence, and why a reloaded window re-attaches the watch rather than replaying the publish.
---

# run-record.ts — the run, written down

Companion of `.pi/extensions/reactive-xaf-build/run-record.ts`.

The watch (`run.ts`) lives in the process. Its timer, its pane and its state are
a scratch object, and reloading a window empties that object. On 2026-12-06 that
cost a running Lab build its monitor: the build finished, the publish had already
committed and pushed, and no outcome was ever reported. The next `status` call
said only that no run was watched.

Everything about a run that has to outlive the window goes through this module
instead of the scratch object.

## The row

One row per run in `run_state`, inside the store this extension already owns
(`stamp.ts`), reached through the same `withDb` door the green stamp and the
release row use. No second store, no second schema owner.

| Column | Meaning |
|---|---|
| `run_id` | the run's identity, `run-script.ts`'s `newRunId()` |
| `profile` | which tree it built (`Reactive.XAF` / `eXpand`) |
| `pane` | the pane it was given, or empty for an in-process run |
| `marker` | its exit marker — the file the watch reads |
| `owner_pid` | the process that started the run; a reload keeps the process, so this is how status tells its own run from another window's |
| `started_at` / `ended_at` | epoch ms; `ended_at` is 0 while it runs |
| `status` | `running`, `done`, `died` or `stopped` |
| `code` | the exit code the run reported, when it reported one |
| `detail` | why it ended that way, when there is something to say |

`profile` is part of the read, not decoration: RX-XAF and eXpand build different
trees, so one profile's run cannot report what became of the other's.

The table is bounded on every write: rows older than a week go, and only the
newest 20 are kept. The prune runs BEFORE the insert and is deliberately
unguarded: it answers nothing and swallows nothing, so a store that cannot make
room makes the insert fail with it and `recordStart` reports "not recorded" —
which is true, because there is no row. A prune that returned a quiet "false"
would let a reader believe the bound was enforced when it was not. The record answers "what became of the last build", it is
not a build history.

## When each write happens

- **Start** — `recordStart(seams, handle)`, awaited by the flow **before** the
  pane is handed its command. That ordering is the point: a reload after the
  command has been typed must still find the run, and a store that is still
  being written would leave that window blind.
- **End** — `recordEnd(seams, runId, end)` through `runRecorder(seams)`, which is
  the watch's write port. Fire-and-forget: it is called from the run's own tick
  and a slow or locked store must never delay the report the user is waiting
  for. `run.ts` `finish()` writes it **before** reporting, so a report that
  throws still leaves the ending readable, and `abortBuildRun()` writes
  `stopped` so a later status does not adopt a run nobody is watching.

## What reads it

`status` (`tool.ts`), when this window holds no run in memory — the state a
reload leaves:

- no row → the answer it always gave: nothing is watched here, plus the reason.
- a row saying `running`, owned by THIS process → **adopt it**: `run.ts`
  `reattachBuildRun` installs the same watch on the same handle, so the run's own
  exit marker finishes it and the outcome reports on the normal path. A reload
  keeps the process, so a reloaded window still owns its own run.
- a row saying `running`, owned by a DIFFERENT live process → another window's
  build. The record is shared by every window on this checkout, so status NAMES
  it and says to look in that window, and never adopts it: the watch that would
  report its ending lives in that process, and a second watch here would report
  another window's build into this one.
- a row saying `running` with an EMPTY `marker` → a run nothing can watch. A
  pane run always has one; a row without it was written by a caller that passed
  no marker, and there is no ending to read for it. Status says exactly that
  ("recorded as still in flight, but it carries no marker, so nothing here can
  read how it ended") and does not adopt, because adopting would poll a file
  that does not exist and then report the run as running forever — the silence
  this page exists to end.
- any row with a TERMINAL status (`done`, `died`, `stopped`) → report how that
  run ended, with its code.
- a row saying `running` whose marker and pane are both present and whose owner
  is this process or is gone → adopt it (the bullet above). "Gone" is the honest
  case: a window that died mid-build leaves its run behind, and this one picks it
  up rather than reporting a crash as an ending with a null code.

## Adoption never replays the publish

A green build normally continues into the commit, the queue and the AzDO
watcher. An adopted watch does not: that continuation belongs to the window that
started the run and saw it finish, and a reload is not permission to commit and
queue from a build nobody watched. The adopted report says so in one line and
points at Publish.

## One failure contract

`stamp.ts`'s, unchanged, but the SURFACE differs by which write failed:

- **the start write** fails before anything is running → the reason comes back
  from `recordStart` and the flow puts it in the started notice, on one line
  beside the DX notes. It is never a toast, never a model turn, and never a
  refused build.
- **the end write** fails minutes later, when that notice is long emitted and
  gone. `recordEnd` answers its reason to `RunRecorder.ended`, and the port hands
  that reason to the sink it was built with (`runRecorder(seams, onFailure)`);
  `runSeamsOf` supplies the flow's `steerFailure`, so the reason steers once
  through `steerWatch` (a warning in the conversation, no toast, no model turn)
  and never blocks the report. It is never routed back into the started notice,
  which cannot be re-opened. A port built with no sink only returns the reason,
  which is what a suite wants.

`recordEnd` also answers a reason when its UPDATE matched NO row: a start write
that failed, or a row pruned under it, must not be reported as recorded.

A read that fails answers "no record" with the reason. No build depends on
either write, so no failure here can fail a build that succeeded.

## What the tests pin

`tool-tests.ts` T9-T15, on pi's real runtime: the row exists before the pane has
its command; a dropped watch is named and adopted; the adopted watch reports the
run's own ending and settles the row; a marker that landed while nothing watched
is still reported; an aborted run is recorded as stopped and not adopted again;
another profile's run is never this window's answer; two status calls adopt
once; and a store that refuses the write leaves the build and its report alone.
