---
name: reactive-xaf-build/test-watch
description: Use when the failing-test report or its delegation behaves wrong — test-watch.ts owns what the watcher says about a failing AzDO test (one report per name, one unprompted delegation per build) and starts the Test-Runner window itself. Read before changing the delegation, the brief, or the role lookup.
---

# test-watch.ts — a failing test's voice and its one unprompted delegation

Companion of `.pi/extensions/reactive-xaf-build/test-watch.ts`. Split out of
`watcher.ts` and `watcher-notice.ts`, both near the 400-line cap: every other
voice in this extension is one line about a build, while this one owns per-build
state and can open a window.

## What the operator sees

- First failing test → one warning toast PLUS one steer: the build id, the build
  URL and the test names. `urgent` spends the agent's next turn.
- The same test on later polls → nothing.
- A NEW name later → one more steer naming only the new name. Never a second
  delegation.
- NO PROMPT. `reportTestFails` starts the Test-Runner delegation itself, in a
  window of its own, as soon as the steer is out. `asked` guards one delegation
  per build. A person is not asked to keep watching: the whole point is that the
  owner window starts on a real failure while the build is still running.

What counts as a failure is `test-scan.ts`'s rule: only a job whose `Run Tests`
task completed failed, never a retry that may still pass. A retried-away failure
is not reported at all.

## Every poll says what it looked at

`TestWatch.runs` and `TestWatch.failedRuns` record the counts the scan printed
(`TESTRUNS=<runs>;<failedRuns>`), over the build's runs as a whole: `<runs>` is
every run the build has and `<failedRuns>` every run whose statistics count a
failure, whether or not its job's `Run Tests` task is finally failed. A broken
count with no report has five causes, told apart in `test-scan.md`'s `TESTRUNS`
bullet: the job's `Run Tests` task is still retrying (wait for the retries); it
finished green (the failure was retried away and is never reported); the failing
result carried no name; the run named no `jobReference`; or the run sat at or
before the watermark (already reported on an earlier poll). Both stay `null`
until a readable scan answers, and a refused scan leaves them `null` rather than
a fabricated zero — build 36120's silence was once read as a verdict the scan
never made.

## The delegation never holds the chain

`reportTestFails` returns as soon as the steer is out and runs the delegation
detached (`void startDelegate(...)`). Nothing awaits the spawn, so the polling
that still has to deliver the terminal verdict is never held.

## The delegation

`roleLaunch(role, store?)` lives in `delegate.ts` — that module owns the launch —
and reads the model-role store off `globalThis.__pi_model_roles` at call time, so
a role assigned while a build runs is picked up by the next delegation. An entry with
no `provider` or no `modelId` resolves to NOTHING: an invented model would spawn
a window on whatever the caller guessed.

`startDelegate` reports every refusal loudly, in this order:

- the chain already ended → an info line, nothing spawned;
- no such role → a warning plus a steer naming it;
- `spawn` throws, or answers `null` → "no delegate window could be opened" plus
  the line pi-dev's launch builder (`coldLaunchCommand`) composes for the role's
  flags and the brief to hand it; when the builder cannot be loaded the message
  says which role to start by hand instead. A delegation that did not happen is
  never reported as one.

`delegateBrief` names the build, the URL and the failing tests, then the narrowed
run — `dotnet test src\Tests\Tests.sln --settings Build\Tests.runsettings
--filter "FullyQualifiedName~<name>|…"`. It also says that if MSBuild reports
MSB1025 the reader should set `TMP`/`TEMP` to `C:\temp` first, because that
error means an inherited `b:\Temp` that is not there. The whole suite is
never the answer to one failing test (AGENTS.md).

## Wiring

`watcher.ts` `pollTests` hands over PORTS — a shell runner and a window spawner
(`AzDoWatcherOptions.spawnWindow`, defaulting in the watcher to
`defaultDelegateWindow`). `pollTestFails` builds the scan script through
`test-scan.ts`'s `azdoTestFailScript`, parses its wire through
`parseTestLines`/`failedTestNames` and calls `reportTestFails` — so
`test-watch.ts` orchestrates the scan and owns the report and the delegation,
while `test-scan.ts` owns the script, the wire and the parser. It also imports
`azdoBuildUrl` from `azdo.ts`, the steer helpers from `report.ts` and the role
lookup from `delegate.ts`. Options: `watchTests` (default on), `testRole`
(default `DEFAULT_TEST_ROLE` = `Test-Runner`), `spawnWindow`.

## Contracts

`watcher-tests.ts` W40–W58 and W65/W66: reported once, new names only, ONE
unprompted delegation per build (W43 pins that no selection prompt is asked, W49
that a second name starts none), the role launch and brief, the launch following
the PUBLISHED store (W50) and a role entry with no model resolving to nothing
(W52), the command to run by hand, the chain surviving, the watermark, the last
scan a build ending failed gets (W65), a retried-away failure reporting nothing
(W66), and the counts an empty poll leaves behind (W58). Roles are published
through model-role's own `initModelRoles`, never hand-assigned.
`delegate-tests.ts` S4/S5 pin the role lookup out of that store and the quote
doubling the brief relies on.
