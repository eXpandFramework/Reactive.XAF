---
name: reactive-xaf-build/profile
description: Use when changing RepoProfile — RX default plus expand. Detect, cmds, chain, version file, nuget id, GitHub, optional depPins. Engine never branches on repo id. Menu pick RX-XAF | eXpand uses profileByPick + resolveRepo.
---

# profile.ts — RepoProfile

Companion of `.pi/extensions/reactive-xaf-build/profile.ts`.

`rxProfile` is the default (`profileOf(seams)`). `expandProfile` is the
second object of the same shape. The engine calls profile methods; it
never tests `label === "eXpand"`.

## Fields

- `label` — display name ("Reactive.XAF" / "eXpand"). Not `name` (SelectItem gate).
- `menuProjectPick` — "RX-XAF" / "eXpand". Always shown on Build/Publish.
- `knownRoots` — extra paths `resolveRepo` tries after cwd (`C:/Work/...`, `D:/...`).
- `detect(cwd)` — props + marker dir. RX: `src/Extensions`. Expand:
  `Xpand/Xpand.ExpressApp.Modules`.
- `buildCmd` / `queueCmd` / `queueLabel` / `pushRemote` — RX: `brx`/`prx`,
  push null (`prx` already pushes). Expand: `bx lab`/`bx Release`, `px` /
  `px -Release`, push `lab` or `eXpand` then queue.
- `buildEnv` — env the profile's own local runs start with; the run template
  adds none, so a second profile cannot inherit it. RX:
  `MSBuildWarningsAsMessages=MSB3026`, because the shared `bin` folder makes
  parallel workers collide on the same DLL and only the copy-retry NOTICE
  would fail the `-WarnAsError` build (a genuine failure still errors).
  Expand: unset. Local runs only: the pipeline never executes that script,
  and it reaches the same `Compile` task with `-WarnAsError` on purpose.
- `chain` — the ordered steps, and the ONE place the package check is bound to a
  step: the step carrying `assertNugets` is the one whose success starts it, and
  `watcher.ts` keys off that mark, never off a position described in prose. RX
  23 → 72 → 89, with the mark on **72 for Lab** (def 72 pushes to the eXpand
  server itself) and on **89 for Release** (def 72 pushes nothing; the GitHub
  workflow pushes once the release is public). Expand Lab 94 / Release 39 → 38 →
  37, mark on 38. A new or reordered step therefore carries or omits the mark
  explicitly; leave it off and no check runs, silently. Def 32 is `_Xpand-Lab`,
  a 2023 leftover; `px` queues 94.
- `versionFile` — RX `src/Common/AssemblyInfoVersion.cs`. Expand
  `Xpand/Xpand.Utils/Properties/XpandAssemblyInfo.cs` (build writes it;
  we never edit it).
- `nugetId` — RX `xpand.extensions`. Expand `eXpandSystem`.
- `githubRepo` — where the release is published. RX both choices:
  `eXpandFramework/Reactive.XAF`. Expand Lab: `eXpandFramework/eXpand.lab`.
  Expand Release: `eXpandFramework/eXpand`. There is no per-profile POLICY left:
  every profile publishes its draft (`github-release.ts`), so the only question
  the profile answers is which repo.
- `depPins` — expand only. After DX, rewrite `Xpand.Extensions*` /
  `Xpand.XAF.*` to the latest from the matching feed (lab server / nuget.org).
  Ask-first, same as DX pins. RX leaves this unset.

Helpers: `profileByPick`, `resolveRepo`, `nugetAssertUrl`,
`nugetOrgNuspecUrl`, `githubReleasesUrl`, `githubReleaseUrl`, `githubHtmlUrl`
(the manual-publish URL a warning names), `publishedVersion` (the ONE
version-file reader — `stamp.ts`, the release attempt and `nuget-assert.ts` all
call it), `getLatestPackage`, `nextReleaseVersion` (next release on the DX minor:
max(dxBase.Build, last published build + 1), revision 0), `readPrefixedPins`,
`rewritePrefixedPins`, `compareVersions`, `profileOf`.

## `pipelineEntrypoints` — the one owner of the build vocabulary

`export const pipelineEntrypoints = { scripts, solutions }`: the pipeline's four
scripts (`go.ps1`, `BuildPipeline.ps1`, `BuildDevExpress.XAF.ps1`,
`QuickBuild.ps1`) and the three solutions `BuildDevExpress.XAF.ps1` builds
(`:81`, `:186`, `:194`). `fence.ts` reads it — the command words it refuses come
from `buildCmd`/`queueCmd`, these two lists from here — so a new entrypoint is
added in ONE place and the refusal cannot fall behind what the build runs. Names
are lowercased, because the fence compares them against a lowercased basename.
