---
name: reactive-xaf-build/nuget-assert
description: Use when the publish chain has to answer whether a pushed package is readable yet — the feed query, the version normalization, and the half-hour window that separates an index delay from a missing publish.
---

# nuget-assert.ts — did the publish become readable?

Companion of `.pi/extensions/reactive-xaf-build/nuget-assert.ts`, split out of
`watcher.ts` at the 400-line cap. `watcher.ts` starts the assert DETACHED;
`watcher-notice.ts` speaks the verdict — `nugetVerdict`, and `nugetCheckCrashed`
on a throw. This module only asks the feed, and speaks nothing itself.

## `assertNugets(seams, p, repoRoot, choice, retries?, retryMs?)`

Asks `tryAssertNugets` until the published version answers, or the window is
spent. `retries` / `retryMs` default to `NUGET_ASSERT_ATTEMPTS` (30) and
`NUGET_ASSERT_EVERY_MS` (60s) — a half-hour window — and a caller can only
NARROW it (`opts.nugetRetries` / `opts.nugetRetryMs`). Returns `{ ok, detail }`;
the detail is the sentence the toast carries, and it names the feed that was
asked.

**Why half an hour.** nuget.org answers `201 Created` when a push finishes and
commits the batch to its catalog afterwards, so the package stays unreadable for
minutes: 2026-08-26 pushed 17:59Z and read back at 18:03Z, while the
56-package 2026-10-26 Release pushed at 18:49 and carried the last package
(`Xpand.Extensions`) at 19:07 — 18 minutes. The old 10 × 30s budget expired
mid-wait and steered "Nugets NOT confirmed" over a publish that had already
succeeded. Past the window the package really is missing, and the verdict is a
warning plus a steer (`nugetVerdict`, `watcher-notice.ts`) — this module only
answers.

**The window is spent in the BACKGROUND.** `watcher.ts` starts the assert and
advances the chain at once, so nothing in this module may assume a caller is
waiting: the verdict is spoken by whoever started it (`nugetVerdict`, in
`watcher-notice.ts`), and a rejection is spoken by `nugetCheckCrashed` in the
same module rather than surfacing as an unhandled rejection. That last-resort
voice is ITSELF GUARDED: both voices deliver through one boundary that records a
delivery failure on stderr and drops it, so the check that exists to stop a throw
cannot raise one. A half-hour window that the next pipeline's verdict waits
behind is a monitor that misses a failure it already knew about (2026-12-08).

**The verdict and the chain arrive independently.** Because nothing awaits the
check, the chain can report itself complete and `stopAzDoWatcher()` can fire
while the check is still asking; the check then speaks its toast or its
"Nugets NOT confirmed" steer AFTER the watch is gone. That is expected, not a
watch left running: the completion line answers "did the pipelines finish", the
check answers "is the package readable", and they are two different questions.

## The feed

`p.nugetFeed(choice)` decides which one. `nuget.org` gets a nuspec request
(`nugetOrgNuspecUrl`) for `normalizeNugetVersion(version)` — trailing `.0` parts
dropped, so `4.261.6.0` asks for `4.261.6`. The eXpand server gets the flat list
(`nugetAssertUrl`) and matches with `compareVersions`, so `26.1.400.0` matches a
feed `26.1.400`. The URLs and `compareVersions` live in `profile.ts`; nothing
here rebuilds them.

A failed request is `{ ok: false }`, never a throw: as far as the retry loop is
concerned an unreachable feed and a package that is not indexed yet look the
same, and retrying is what tells them apart.

## Who pushes to nuget.org now, and why it is not Azure DevOps

nuget.org capped API keys at 30 days on 2026-08-17 and expired every key created
before that date on 2026-11-01. Its replacement, Trusted Publishing, accepts an
identity from GitHub Actions or GitLab only; Azure DevOps support is an open
request (`NuGet/NuGetGallery#10957`). On 2026-12-10 the publish pipeline got
`403 (The specified API key has expired)` on the first of 58 packages, and the
only remedy left was a human renewing a credential every month.

So the push left Azure DevOps. `Build/PushPackages.ps1` `Resolve-PublishAction`
answers `defer` for anything that is not `lab`: the publish pipeline still reads
the package folder first (an empty folder stays a red job) and then stands down,
printing the reason it stood down. `-PushToNugetOrg` is the hand-run door that
asks for the old behavior once — Azure DevOps cannot push WITHOUT a key, and that
switch is how it pushes WITH one. A Lab publish is untouched: the eXpand server
has no expiry rule and no identity to present.

The workflow that pushes instead, `.github/workflows/publish-nuget.yml`:

- Resolves the tag from the release that fired it, or `-f tag=<tag>` by hand.
- On a **pre-release** it SKIPS, it does not fail. This matters because a Lab
  publish publishes its release into this same repository as a pre-release, so
  every Lab release fires the workflow: the first step writes the reason to the
  run summary and stops, the run stays GREEN, and the remaining steps are gated
  on the `publish` output so nothing is pushed. A red run after each Lab release
  would be noise a reader learns to ignore, and this guard is the one thing
  between lab builds and nuget.org consumers.
- Downloads `packages.zip` from the release and unpacks it. Zero nupkgs is a loud
  failure, because a publish that pushes nothing must not report success.
- `NuGet/login@v1` exchanges GitHub's OIDC token for a key good for one hour.
  Nothing is stored, so nothing expires.
- Pushes every nupkg with `--skip-duplicate`, so a re-run skips versions that
  already landed instead of failing on 409. Any other refusal goes red.

Two things a human creates, and no session can: the nuget.org Trusted Publishing
policy (owner `eXpandFramework`, repository `Reactive.XAF`, workflow file
`publish-nuget.yml` — the name, not the path), and a GitHub repository secret
`NUGET_USER` holding the nuget.org profile name, not the sign-in email. A name
never expires.

Because the push now happens after the release is public, this check moved with
it: `profile.ts` `rxChain` puts `assertNugets` on the release step for a Release,
and `watcher.ts` `handleSucceeded` starts it only once the release is confirmed. A
release that did not happen starts no check at all — nothing is pushing, and the
half-hour window would end in a warning about a publish that never ran.

## `publishedVersion(repoRoot, versionFile)`

The ONE version-file reader lives in `profile.ts` now, and this module
RE-EXPORTS it (`export { publishedVersion };`) so its own callers did not move.
It reads the version this checkout published out of the profile's version file,
returns `null` instead of throwing when the repo root is unknown or the file
cannot be read, and `assertNugets` reports that as `no version read from …`.
`watcher.ts` uses the same reader for the GitHub release version and for the
this-run guard on the chain HEAD, and so does `stamp.ts` — one regex, one place.
