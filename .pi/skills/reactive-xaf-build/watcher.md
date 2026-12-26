---
name: reactive-xaf-build/watcher
description: Use when changing the background AzDO chain watcher — polls profile.chain, toasts on every check, retries empty polls, asserts nugets on the matching feed, then publishes the GitHub draft of the built version and records the outcome.
drop-names: compareVersions 26.1.400.0 26.1.400 nugetRetries nugetRetryMs
---

# watcher.ts — background AzDO chain watcher

Companion of `.pi/extensions/reactive-xaf-build/watcher.ts`. Started by
`monitorPhase` after `profile.queueCmd`, or by `/devexpress watch`.

## Behavior

- `startAzDoWatcher(pi, ctx, seams, opts?)` — one per session; a new start
  stops the previous. Chain is `profile.chain(choice)` (RX 23 → 72 → 89;
  expand Lab 94 / Release 39 → 38 → 37). Def 32 is `_Xpand-Lab` (2023).
- Version is read from `profile.versionFile`.
- Nugets step ASSERTS the published package on `profile.nugetFeed(choice)`. The
  assertion itself — the budget, the two feeds, the version match and the whole
  index-lag history — lives in `nuget-assert.ts` (`nuget-assert.md`). This module
  decides WHEN it runs: on the step `profile.chain` marks `assertNugets`, which is
  the publish step for a Lab chain (def 72 pushes to the eXpand server itself) and
  the RELEASE step for a Release chain (the GitHub workflow pushes once the
  release is public, so def 72 has nothing to be asked about). It starts that
  check DETACHED: **the chain never stands on it.** The next pipeline is polled on
  the very next tick, so its verdict is read and reported whatever the check is
  doing — on 2026-12-08 the release pipeline failed 40 seconds after the publish
  step went green and its failure went unread for 30 minutes, because the poll
  awaited the check. The check says its own verdict when it has one —
  `nugetVerdict`, and a check that THROWS is spoken by `nugetCheckCrashed`; BOTH
  live in `watcher-notice.ts`, which owns the lines THIS module speaks. The
  failing-test voice is the one that does not: it lives in `test-watch.ts`, which
  owns the per-build test state and the unprompted delegation, so a change to that line
  opens that module, not this one. Now that nothing
  awaits the check, the chain's completion line no longer waits for its verdict:
  the two arrive independently, and the check still speaks after the watcher has
  stopped (`stopAzDoWatcher` fires on completion), so a "Nugets NOT confirmed"
  steer can land once the chain already reported itself complete.
- AzDO build numbers are NOT plain versions: the chain HEAD reports
  `<version>-<dxVersion>` (`4.261.3.1-26.1.3`), the downstream pipelines
  date numbers (`20260919.1`). The this-run guard therefore compares only
  the HEAD build number's leading version token, and applies to the head
  step alone — steps 1-2 are fenced by the id baseline (`id > minId`).
   A head build of a different version is not this run: the watcher gives up AT
   ONCE on the first one, naming expected vs found and the re-queue. Waiting on
   a deadline for a build nothing queued is exactly the silent two-hour give-up
   of 2026-10-25 (W16). Empty polls have their own grace budget — next bullet.
  (2026-09-19: comparing the raw number hit `Number("1-26")` = NaN, so a
  fully GREEN chain was rejected as "not this run", and the watcher gave up
  29 min after def 89 had succeeded.)
- Failed pipeline steers with `extractFailReason` (the log block, same as
  status) and stops.
- **Empty polls** (`STATUS=0`: nothing is queued for this chain) have their OWN
  grace budget, `emptyGraceMs` (default 3 minutes). Inside it the poll retries
  with the same informational "no build found yet (N min) — waiting…" toast, so
  a queue that is a moment late still lands. Past it `giveUp` runs: a warning
  toast PLUS a steer saying the true thing — no AzDO build was queued for this
  chain, so there is nothing to watch; queue it with Publish or Build &
  Publish. The clock is cleared the moment a build appears, so a later queue is
  never judged by an old one. A chain WITH a build in flight has no wall-clock
  deadline any more — see the last two bullets. Before this the watcher said
  "waiting…" once a minute for two hours and never told the agent (2026-10-25).
- **A build that stops writing is reported, not waited out.** While the build is
  in flight the status script also prints `PROGRESS=` — the record the build is
  inside and when it last produced output (`azdo.md`). A stamp older than
  `stallMs` (default 45 minutes) WARNS once per episode, naming the record and
  the silence, and KEEPS WATCHING: `stalledPoll` when the live task's own log
  supplied the stamp, `frozenPoll` when every log container's watermark is all
  there is (`watcher-notice.md`). It never gives up there: AzDO's own job
  timeout ends a hung build, and that terminal verdict is what the agent needs.
  2026-10-25: `Tests Workflow` wrote nothing from 14:43 and was canceled at its
  90-minute timeout at 16:04, so that silence was the only evidence of the hang.
  2026-10-25, build 36112: the live `Build` task opened no log at all, and the
  frozen watermark — not a missing `PROGRESS=` line — is what named it.
  Four readings are told apart by `reportProgress` in `watcher-notice.ts`: a
  silent task (`stalledPoll`), frozen log streams (`frozenPoll`), a build that is
  still queued — quiet under `queueMs`, `queuedPoll` past it — and a `PROGRESS=0`
  timeline that cannot be read at all (`blindPoll`). This module only hands the
  poll over; every voice and the once-per-silence key live there.
- **No wall-clock deadline by default.** `maxMs` is a backstop a caller asks
  for; without it the watch runs until the chain ends. The old 120-minute
  default ended the watch at 15:34 on 2026-10-25, 30 minutes before the build
  actually failed — which is why nothing was listening when it did.
- **One poll at a time.** The interval keeps firing while a poll awaits. What a
  poll still awaits is its OWN work: the status query and `pollTests`. The nuget
  check is not among them — it is started detached, so it can never hold or skip
  a tick. A second tick on the same step would advance the chain twice —
  `advanceStep` then reads `chain[step + 1]` past the end and throws on its
  `label` (2026-10-26). `pollTick` owns a `busy` flag and the poll's work is
  `oneTick`; a tick that arrives mid-tick is SKIPPED, never queued, and the flag
  is cleared in a `finally` so a give-up path cannot wedge the watch either. A
  test scan or a slow status call can still cause that skip; a package check
  cannot.
- **A failing test is reported while the build is still running.** Every
  in-flight poll also runs the test scan (`test-scan.ts`) through `pollTests`,
  and its verdict is spoken by `test-watch.ts`: the first failure is a warning
  toast plus a steer naming the test and the build URL, later new names are more
  lines, and ONE `Test-Runner` delegation STARTS ITSELF per build, with no
  prompt to answer (the window opens as soon as the steer is out). A failure
  only counts when the build timeline shows the job's `Run Tests` task
  completed failed, so a retry that passes is never reported. A build that ENDS
  failed gets one last test scan before the terminal verdict, so a failure that
  surfaced as the build settled is still named. Options: `watchTests` (default
  on) and `testRole`. `pollTests` is a separate function on purpose `applyPoll`
  keeps one job (what the chain does next), the test voice is its own. The scan
  never stops or fails the chain: a refused scan is one note, and the terminal
  verdict still arrives.
- Final step: `publishGitHubRelease` turns green only when the release is
  actually published. It does NOT wait for the package check: the check starts
  detached, so the GitHub publish and the chain-complete line proceed while it is
  still asking, and its verdict may arrive after both. On a Release chain this
  step is also where that check BEGINS, since the GitHub workflow pushes the
  packages only once the release is public — and it begins only when the release
  is confirmed, so a release that did not happen starts no check at all. It calls
  `publishRelease` for `profile.githubRepo(choice)`
  — every profile publishes its draft now, so there is no per-choice policy left
  — and writes the outcome through `release-store.ts`, which is what `Last build
  status` reads later. Missing GH_TOKEN steers instead of skipping. The attempt
  itself — the token, the draft PATCH and the retry loop — lives in
  `github-release.ts` (`github-release.md`); this module only decides which repo
  and which version.
- **WHERE the package check rides is the profile's statement.** A Lab chain starts
  it on the publish step, because def 72 pushes to the eXpand server itself. A
  Release chain puts `assertNugets` on the RELEASE step instead: the packages are
  pushed by the GitHub workflow once the release is public, so a check on the
  publish step would spend half an hour asking a feed nothing has pushed to. The
  release step starts its check only when the release is CONFIRMED — a release
  that did not happen starts none, since nothing is pushing.

## State

`globalThis[Symbol.for("reactive-xaf-build.azdo-watcher")]`.
`stopAzDoWatcher()` / `isAzDoWatcherActive()`.

## What it says

`giveUp` (warning toast plus an ERROR steer, then stop), the retry lines and the
grace between them live in `watcher-notice.ts` — see `watcher-notice.md`. Every
give-up path in this module calls that one function.

`applyPoll` switches on `parsePoll`'s typed answer, never on prose:

- `build` → the in-flight line, `reportProgress` for the progress verdict,
  `pollTests` for the failing tests, the chain advance (which STARTS the detached
  package check on whichever step `profile.chain` marks `assertNugets` — the
  publish step for Lab, the confirmed release for Release — spoken later by
  `nugetVerdict`), or the terminal message.
  The verdict itself — a silent task, frozen streams, a starved queue, blindness
  — is decided in `watcher-notice.md` (`reportProgress`), and none of those stops
  the watch.
- `empty` → `emptyPoll`, retried inside the grace.
- `error` / `auth` → `refusedPoll`: give up at once, the remedy in the message.
- `error` / `transient` → `transientPoll`: retry inside the same grace.
- `null` (no `STATUS=` line at all — a crashed script) → give up with the
  stderr; nothing can classify it.
