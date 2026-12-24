---
name: reactive-xaf-build/release
description: Use when changing the Release version bump — dxBaseVersion (DX → eXpand base), releaseVersionTarget (feed consultation, next release version) and rxVersionBase / alignVersionFile (Reactive.XAF version file from DX).
---

# release.ts — Release version bump

Companion of `.pi/extensions/reactive-xaf-build/release.ts`. Owns the
build.ps1 version derivation for the Release flow.

- `dxBaseVersion(dx)` — the eXpand base for a DX version: 26.1.4 → 26.1.400.0.
- `releaseVersionTarget(seams, dx, choice)` — Lab: the DX base. Release:
  consults the last published `profile.nugetId` on the Xpand server and
  nuget.org and returns the next release (same DX minor, build + 1,
  revision 0 — 26.1.400 → 26.1.401.0). A failed consultation throws; the
  flow aborts instead of silently falling back to a colliding version.
- `rxVersionBase(dx)` — the Reactive.XAF base for a DX version: `4`, the DX major
  and minor as one number, build and revision 0 (26.2.3 → 4.262.0.0).
- `rxVersionTarget(dx, current)` — the base when the current version's
  `4.<dxmajor><dxminor>` prefix differs, the current version when it already
  agrees, so a rerun never creeps the build and revision the pipeline wrote.
- `alignVersionFile(repoRoot, dx, notes, seams)` — writes `profile.versionFile`
  through `trackedWrite` when the tree carries no `build.ps1` (Reactive.XAF); a
  missing or unreadable file is left alone and the flow never fails over it.
  Notes `bumped <versionFile> version to <target>`.

Tests: `release-tests.ts` / `release-tests.md`.
