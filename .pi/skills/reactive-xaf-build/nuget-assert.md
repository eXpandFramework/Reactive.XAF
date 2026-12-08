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

## `publishedVersion(repoRoot, versionFile)`

The ONE version-file reader lives in `profile.ts` now, and this module
RE-EXPORTS it (`export { publishedVersion };`) so its own callers did not move.
It reads the version this checkout published out of the profile's version file,
returns `null` instead of throwing when the repo root is unknown or the file
cannot be read, and `assertNugets` reports that as `no version read from …`.
`watcher.ts` uses the same reader for the GitHub release version and for the
this-run guard on the chain HEAD, and so does `stamp.ts` — one regex, one place.
