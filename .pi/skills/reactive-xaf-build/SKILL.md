---
name: reactive-xaf-build
description: Use when working on or invoking the /devexpress extension in Reactive.XAF — the Lab/Release build-publish flow (DX check, brx in a pane, commit, queue, AzDO monitor, GitHub release) and its publish-only variant: the menu, the flow engine, RepoProfile and the tests.
drop-names: 93e1a4754 ExtensionRunner repoRoot fetchFeed pollMs let shared-utilities.json ensureBootProof boot.ok b:\Temp dependency-manager -e VmProbeError steerWatch Start-VM Off Saved C11 C11-C14 C11-C14 gitphase.ts
---

# /devexpress (reactive-xaf-build)

Repo-local extension at `.pi/extensions/reactive-xaf-build/` (auto-loads in
Reactive.XAF sessions). One command: `/devexpress` — the Lab/Release build +
publish workflow. Repo-specific values live on `RepoProfile` (`profile.ts`);
RX is the default. Expand is a second profile, picked from the same menu.

Both RX choices run the `Reactive.XAF` pipeline (**def 23**) — Lab queues
branch lab, Release (`prx -Release`) queues branch master — followed by
PublishNugets (**def 72**) and release consumers (**def 89**).

Expand Lab queues **def 94** (`Xpand-Lab`; `px`). Def 32 is `_Xpand-Lab`,
a 2023 leftover. Release is def 39 → 38 → 37.

## Command surface

- `/devexpress` — interactive menu: Build | Publish | Build & Publish |
  Publish GitHub release → **RX-XAF | eXpand** → Lab | Release, plus "Last build
  status", "Cancel AzDO build" and one of "Abort build" (a run is being
  watched) or "Close build pane" (a pane is open, nothing running). Build always
  builds, Publish never does, Build & Publish only when the last green build no
  longer covers the tree (`stamp.ts`).
- No arguments, no flags and no subcommand words: every capability is a menu
  pick (the retired arg words are listed in `menu.md`).

Menu picks run in the INVOKING window. The eXpand pick uses
`resolveRepo` (cwd, then known roots only when cwd is the other repo).

## Agent surface — the door and the fence

An agent cannot type a slash command, so the same engine has a UI-free tool,
`devexpress_build` (`action start|status`, `choice Lab|Release`, `project
RX-XAF|eXpand`); `fence.ts` refuses that pipeline through every shell surface.
Detail: **tool.md**, **fence.md**.

## Flow (Lab | Release)

1. **DX check** — nuget.org flat-container, max stable `DevExpress.ExpressApp`.
2. **Props compare** — `Directory.Packages.props` DevExpress.* pins. `build.ps1`
   version: Lab → DX base; Release → next after the last published version on
   the feeds (Xpand server + nuget.org, e.g. 26.1.401.0 after 26.1.400).
3. **depPins** (expand only) — latest `Xpand.Extensions` from the matching feed.
4. **Build** — `profile.buildCmd` in a right-side pane, driven by a per-run
   supervisor script (`run.ts`) whose exit code lands in a transient marker.
   The command returns on a STARTED build; `run.ts` watches it out of band
   (marker, the `RXAF-RUN-DONE` sentinel, pane death, a silence-plus-CPU stall,
   an overrun) and reports. Nothing in the watch kills a build.
5. **Publish** — `publishPhase`: the VM gate, then the commit, the optional push
   (expand), `profile.queueCmd` and the AzDO watcher (`publish.ts`). A refusal
   stops the QUEUE, never the commit. Detail: **publish.md**.

**A Release's nuget.org push is not here.** nuget.org caps a key at 30 days and
verifies a keyless publish only from an identity it trusts: GitHub Actions or
GitLab, of which this repository uses GitHub Actions. Azure DevOps therefore
cannot push WITHOUT a key — it can still push with one, which is what
`-PushToNugetOrg` is for, one hand-run at a time. So the publish pipeline defers
by default and the GitHub workflow pushes from the release. Detail:
**nuget-assert.md**, **profile.md**, **watcher.md**.

## Module map

| Module | Doc | Purpose |
|---|---|---|
| `index.ts` | — | Boot: registers the command, the tool and the fence (thin). |
| `tool.ts` | `tool.md` | The agent's door: `devexpress_build` (start/status), UI-free. |
| `fence.ts` | `fence.md` | The shell refusal in front of the pipeline. |
| `profile.ts` | `profile.md` | RepoProfile: RX default + expand. `profileByPick`, `resolveRepo`. |
| `pins.ts` | `pins.md` | Expand-only RX package pin rewrite. |
| `publish.ts` | `publish.md` | The VM layer and the phase order: commit, push, queue, watcher start. |
| `gitphase.ts` | `gitphase.md` | The git half: dirty read + summary, both commit prompts, the commit core. |
| `menu.ts` | `menu.md` | Command surface and composition root: owns the command, drives the engine. |
| `build.ts` | `build.md` | Flow engine: DX check, build start, menu wiring. |
| `dxpins.ts` | `dxpins.md` | DevExpress pin questions: latest stable, read/rewrite, build.ps1 `-version`. |
| `stamp.ts` | `stamp.md` | The last green build: SQLite stamp + `buildNeeded`, and the `withDb` door. |
| `release-store.ts` | `release-store.md` | Did the release happen: the `release_state` row flows write, status reads. |
| `run-record.ts` | `run-record.md` | The run written down: `run_state` row, so a reload cannot lose a build. |
| `flow-seams.ts` | `flow-seams.md` | The flow's port to a run: watch seams, start write, in-flight lookup, DX picker. |
| `run-script.ts` | `run-script.md` | A run's temp dir, supervisor script, marker, sentinel and prune. |
| `run.ts` | `run.md` | Background build run: marker, pane death, stall/overrun, abort. |
| `text.ts` | `text.md` | The shared pure helpers: `tail`, `failureText`. |
| `release.ts` | `release.md` | Release version bump (feed consultation). |
| `watcher.ts` | `watcher.md` | Background AzDO chain watcher. |
| `nuget-assert.ts` | `nuget-assert.md` | The publish's nuget check: feed query, version normalization, the half-hour index window. |
| `test-scan.ts` | `test-scan.md` | The AzDO test scan: script, grammar and wire renderer. |
| `test-watch.ts` | `test-watch.md` | A failing test's voice and the one delegation it offers. |
| `azdo-refusal.ts` | `azdo-refusal.md` | The refusal grammar every AzDO query shares. |
| `github-release.ts` | `github-release.md` | The chain's last step: publish the GitHub draft, record the outcome, keep watching. |
| `resolve.mjs` | `resolve.md` | The node hook: `.js`→`.ts` and the `@pi/` floor, before any harness import. |
| `menu-tests.ts` | `menu-tests.md` | Skip-build contract; the route's origin shape, on the same per-suite copy. |
| `tool-tests.ts` | `tool-tests.md` | The door: started answer, second-start refusal, status tail, headless start. |
| `fence-tests.ts` | `fence-tests.md` | The refusal: what is blocked, and what must still pass. |
| `build-tests.ts` | `build-tests.md` | Full flow, on its own copy of the route. |
| `delegate-tests.ts` | `delegate-tests.md` | Dormant delegation helper plus the flow publishing locally. |
| `release-tests.ts` | `release-tests.md` | build.ps1 version bump (Release feed consultation). |
| `watcher-tests.ts` | `watcher-tests.md` | Watcher behavior contract; the failing-test report and its one offer. |
| `profile-tests.ts` | `profile-tests.md` | RepoProfile (RX vs expand). |
| `azdo.ts` / `status.ts` | `azdo.md` | AzDO status/cancel. |
| `delegate.ts` | `delegate.md` | A psmux window running a task, boot-verified; boots as a model role on request. |
| `pane.ts` | `pane.md` | Pane seams: open, send, capture, close, probe, CPU sample. |

## Topics

- **nuget-assert.md** — the nuget check AND who pushes a Release's packages at
  all: nuget.org caps a key at 30 days and verifies a keyless publish only from
  an identity it trusts (GitHub Actions or GitLab; this repo uses GitHub
  Actions), so `Resolve-PublishAction` defers a Release and
  `.github/workflows/publish-nuget.yml` pushes from the release. It also lists
  the two things a human creates (the Trusted Publishing policy, the
  `NUGET_USER` secret).

Run: `npx tsx .pi/extensions/reactive-xaf-build/{menu,build,watcher,azdo,profile,release,delegate,tool,fence}-tests.ts`

## Test harness route

`installRoute()` installs the resolver hook (`./resolve.mjs`), then
`buildRealRunner({ cwd, ui, activate })` builds one pi host per case with the
extension's own ports; a case asserts on `handle.host` (`notices`, `errors`) or
drives `handle.runCommand`. Harness imports are DYNAMIC, after the hook, and the
`__steer` / `__writeFileSync` seams are the real modules' publications, never a
stub. No suite spawns a pi. Detail: `menu-tests.md`, `resolve.md`.
