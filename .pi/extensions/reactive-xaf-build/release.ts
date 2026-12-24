/**
 * reactive-xaf-build/release — the build.ps1 version derivation.
 *
 * dxBaseVersion maps a DX version to the eXpand base (26.1.4 → 26.1.400.0);
 * releaseVersionTarget picks the version the flow writes: Lab keeps the DX
 * base, Release consults the feeds and takes the next release after the last
 * published version on the same DX minor.
 *
 * rxVersionBase maps a DX version to the Reactive.XAF base instead: 4, then the
 * DX major and minor as one number (26.2.3 -> 4.262.0.0). alignVersionFile writes
 * it into the profile's version file when the tree has no build.ps1 to carry it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { profileOf, getLatestPackage, nextReleaseVersion } from "./profile.js";
import { trackedWrite } from "./run-script.js";
import type { BuildSeams } from "./build.js";

/** The eXpand base version for a DX version: 26.1.4 → 26.1.400.0 (minor × 100). */
export function dxBaseVersion(dxVersion: string): string | null {
  const m = dxVersion.match(/^(\d+)\.(\d+)\.(\d+)$/);
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) * 100}.0` : null;
}

/** Next build.ps1 version. Lab keeps the DX-derived base; Release consults the feeds
 *  (profile.nugetId on the Xpand server and nuget.org) and takes the next release
 *  after the last published version on the same DX minor (build + 1, revision 0).
 *  A failed consultation aborts — silently falling back to the DX base would ship
 *  a colliding release version. */
export async function releaseVersionTarget(seams: BuildSeams, dxVersion: string, choice: string): Promise<string | null> {
  const base = dxBaseVersion(dxVersion);
  if (!base) return null;
  if (choice !== "Release") return base;
  const p = profileOf(seams);
  const published: string[] = [];
  for (const feed of ["xpand-server", "nuget.org"] as const) {
    try {
      published.push(await getLatestPackage(seams.fetchFeed, p.nugetId, feed));
    } catch (err) {
      throw new Error(`could not consult the last published ${p.nugetId} on ${feed} (${err instanceof Error ? err.message : String(err)}) — release version not computed`);
    }
  }
  return nextReleaseVersion(base, published);
}

/** The Reactive.XAF base version for a DX version: 4, the DX major and the DX
 *  minor as one number, build and revision 0 (26.2.3 -> 4.262.0.0). */
export function rxVersionBase(dxVersion: string): string | null {
  const m = dxVersion.match(/^(\d+)\.(\d+)\.(\d+)$/);
  return m ? `4.${m[1]}${m[2]}.0.0` : null;
}

/** The version the file should carry: the base when its 4.<dxmajor><dxminor>
 *  prefix differs, or the current version when it already agrees, so a rerun
 *  never creeps the build and revision the pipeline wrote. */
export function rxVersionTarget(dxVersion: string, current: string): string | null {
  const base = rxVersionBase(dxVersion);
  if (!base) return null;
  const prefix = base.slice(0, base.indexOf(".", 2));
  return current.startsWith(prefix + ".") ? current : base;
}

const VERSION_RE = /Version\s*=\s*"([^"]+)"/;

/** Rewrite the version constant, leaving the file's own layout alone. */
export function rewriteVersionFile(text: string, version: string): string {
  return text.replace(/(Version\s*=\s*")[^"]*(")/, `$1${version}$2`);
}

/** Write the profile's version file so it follows the DX version when the tree
 *  carries no build.ps1. A missing or unreadable file is left alone: the flow
 *  never fails a build over this. */
export function alignVersionFile(repoRoot: string, dxVersion: string, notes: string[], seams: BuildSeams): boolean {
  const versionFile = profileOf(seams).versionFile;
  const file = path.join(repoRoot, versionFile);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch {
    return false;
  }
  const current = text.match(VERSION_RE)?.[1];
  if (!current) return false;
  const target = rxVersionTarget(dxVersion, current);
  if (!target || target === current) return false;
  trackedWrite(file, rewriteVersionFile(text, target));
  notes.push(`bumped ${versionFile} version to ${target}`);
  return true;
}
