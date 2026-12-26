/**
 * reactive-xaf-build/pins — RX package pins in Directory.Packages.props.
 *
 * Expand-only (profile.depPins). After DX, rewrite Xpand.Extensions* /
 * Xpand.XAF.* to the latest from the matching feed, ask-first.
 */

import * as fs from "node:fs";
import { compareVersions, getLatestPackage, readPrefixedPins, rewritePrefixedPins, profileOf } from "./profile.js";
import type { Choice } from "./profile.js";
import type { BuildSeams } from "./build.js";
import { askPinsUpdate } from "./flow-seams.js";

function trackedWrite(file: string, data: string): void {
  const seam = (globalThis as any).__writeFileSync;
  if (typeof seam !== "function") throw new Error("__writeFileSync seam missing — pi-dev not loaded");
  seam(file, data);
}

/** The note that ends the phase without a prompt, or null when the feed is
 *  ahead and the question is worth asking. A feed older than the pins is the
 *  case this exists for: a Release run reads nuget.org, which trails the
 *  internal feed, and the prompt used to offer that downgrade. */
function pinsVerdict(unique: string, latest: string): string | null {
  const order = compareVersions(latest, unique);
  if (order === 0) return `RX already at ${latest}`;
  if (order < 0) return `kept RX ${unique} (feed's newest ${latest} is not newer)`;
  return null;
}

export async function depPinsPhase(
  ctx: any,
  seams: BuildSeams,
  propsPath: string,
  choice: string,
): Promise<{ changed: boolean; notes: string[] }> {
  const p = profileOf(seams);
  if (!p.depPins) return { changed: false, notes: [] };
  const notes: string[] = [];
  const text = fs.readFileSync(propsPath, "utf-8");
  const { count, unique } = readPrefixedPins(text, p.depPins.prefixes);
  if (count === 0) {
    notes.push("no RX pins found");
    return { changed: false, notes };
  }
  const latest = await getLatestPackage(seams.fetchFeed, p.depPins.discoverId, p.nugetFeed(choice as Choice));
  if (unique === null) {
    notes.push(`RX pins mixed (${count} versions) — untouched`);
    return { changed: false, notes };
  }
  const verdict = pinsVerdict(unique, latest);
  if (verdict !== null) {
    notes.push(verdict);
    return { changed: false, notes };
  }
  const pick = await (seams.askPins ?? askPinsUpdate)(
    ctx,
    `RX ${unique} → ${latest}: update Xpand.Extensions* / Xpand.XAF.* pins?`,
  );
  if (pick === "Abort") throw new Error("aborted at the RX pin prompt");
  if (pick !== "Update") {
    notes.push(`kept RX ${unique} (latest on feed: ${latest})`);
    return { changed: false, notes };
  }
  trackedWrite(propsPath, rewritePrefixedPins(text, p.depPins.prefixes, latest));
  notes.push(`updated RX pins ${unique} → ${latest}`);
  return { changed: true, notes };
}
