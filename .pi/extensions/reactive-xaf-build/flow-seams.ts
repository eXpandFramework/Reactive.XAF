/**
 * reactive-xaf-build/flow-seams — the flow's ports: what a run is handed, how it
 * is written down, and the one decision the flow still asks itself.
 *
 * Split out of `build.ts` at the 400-line cap, and cohesive on purpose: these
 * are the pieces that connect the flow to a RUN (`run.ts`, `run-record.ts`)
 * rather than the flow's own phases.
 */

import type { BuildSeams, StartedBuild } from "./build.js";
import { recordStart, runRecorder } from "./run-record.js";
import type { BuildRunHandle, BuildRunSeams } from "./run.js";

/** The watch's seams, taken from the flow's seam bag. `record` is how a settled
 *  run reaches the store; `tool.ts` adopts a recorded run through this same
 *  function, so a watch built here and a watch built after a reload cannot
 *  disagree about what they are handed. */
export function runSeamsOf(seams: BuildSeams): BuildRunSeams {
  return {
    probe: seams.probePane,
    capture: seams.capturePane,
    close: seams.closePane,
    sampleCpu: seams.sampleCpu,
    cadence: seams.runCadence,
    record: runRecorder(seams),
  };
}

/** Write the run down BEFORE it has a command, so a window that reloads during
 *  the build still knows what was running. The reason a store refused is
 *  RETURNED on the started build, not announced on its own: it belongs in the
 *  started notice beside the DX notes, so a store that cannot be written is one
 *  line the user reads once, never a second warning on top of the flow's report. */
export async function recordedRun(
  seams: BuildSeams, started: StartedBuild, pane: string | null,
): Promise<BuildRunHandle> {
  const handle: BuildRunHandle = { runId: started.runId, pane, marker: started.marker, startedAt: Date.now() };
  const notRecorded = await recordStart(seams, handle);
  if (notRecorded) started.notRecorded = notRecorded;
  return handle;
}

/** The shape every question port has: `(ctx, title)` in, the picked answer or
 *  nothing out. `build.ts` builds its seam bag on this one type, so the three
 *  questions cannot drift apart. */
export type AskPort = (ctx: any, title: string) => Promise<string | undefined>;

/** The answers the DX pin question takes, in the order they render. */
export const DX_ANSWERS = ["Update", "Skip", "Abort"];

/** The DX pin decision, through pi-dev's searchable picker. Loaded on FIRST USE:
 *  this project extension imports no `@pi/` module at load time, because a
 *  missing alias there would take the whole extension down. A suite supplies
 *  `seams.askDx` instead — it answers through its own picker, which is the only
 *  one that exists in a headless run. */
export async function askDxUpdate(ctx: any, title: string): Promise<string | undefined> {
  const { searchableSelect } = await import("@pi/pi-dev/llm-utils.js");
  return (await searchableSelect(ctx, title, DX_ANSWERS, "")) ?? undefined;
}

/** The answers the Publish question takes, in the order they render. */
export const PUBLISH_ANSWERS = ["Publish", "Abort"];

/** The Publish question, through pi-dev's searchable picker, loaded on FIRST USE
 *  like the DX question. A suite supplies `seams.askPublish` instead. */
export async function askPublish(ctx: any, title: string): Promise<string | undefined> {
  const { searchableSelect } = await import("@pi/pi-dev/llm-utils.js");
  return (await searchableSelect(ctx, title, PUBLISH_ANSWERS, "")) ?? undefined;
}

/** The answers the Xpand pin question takes. The same three the DX question
 *  offers, and the same picker: the pin prompt is one question, not a menu. */
export const PINS_ANSWERS = DX_ANSWERS;

/** The Xpand pin question, through pi-dev's searchable picker, loaded on FIRST
 *  USE like the other two. A suite supplies `seams.askPins` instead. */
export async function askPinsUpdate(ctx: any, title: string): Promise<string | undefined> {
  const { searchableSelect } = await import("@pi/pi-dev/llm-utils.js");
  return (await searchableSelect(ctx, title, PINS_ANSWERS, "")) ?? undefined;
}
