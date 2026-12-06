/**
 * reactive-xaf-build/tool — the agent's door to the build.
 *
 * `/devexpress` is a menu, and an agent cannot type a slash command. Measured
 * 2026-10-25 in this project: with no door, an agent in this repo ran
 * `pwsh -NoLogo -Command "brx" > /tmp/brx.log 2>&1` through a shell, held the
 * call 227 s, and read a `Build FAILED` out of the log afterwards — while the
 * extension already owned a pane, an exit marker and a watch that would have
 * reported the same failure unprompted.
 *
 * This module is a SURFACE, not a second engine: `run.ts` owns the run
 * lifecycle, `menu.ts` and this tool both drive `runFlow` through
 * `createFlowRunners`. Nothing here builds, watches, or writes run state.
 *
 * No UI is required to start. Worker and headless windows are exactly where a
 * blind shell does the most damage, so the flow runs behind a shim
 * (`uiFreeCtx`): a notice is forwarded when a UI exists and dropped when it
 * does not, and a PROMPT throws instead of answering — see that function for
 * why a non-answer is not safe on two of the flows' paths.
 *
 * Scope limit, stated rather than pretended: the pane and the run live in this
 * process. A build started in another window is invisible here, and `status`
 * says so instead of reporting a quiet repo.
 */

import { activeBuildRun, reattachBuildRun } from "./run.js";
import type { RunReporter } from "./run.js";
import { defaultCapturePane, getBuildPane } from "./pane.js";
import { createFlowRunners, defaultSeams } from "./build.js";
import type { BuildSeams } from "./build.js";
import { runSeamsOf } from "./flow-seams.js";
import { latestRun } from "./run-record.js";
import type { RunRecord } from "./run-record.js";
import { steerWatch, watchMessage } from "./report.js";
import { tail } from "./text.js";
import { expandProfile, rxProfile } from "./profile.js";

const TOOL_NAME = "devexpress_build";
const CHOICES = ["Lab", "Release"];
const PROJECTS = [rxProfile.menuProjectPick, expandProfile.menuProjectPick];

/** A notice is not a decision, a prompt is. The flows read a NON-ANSWER as
 *  consent on two paths — `dxPhase` rewrites Directory.Packages.props on
 *  anything but Skip/Abort (build.ts:151-157) and `pushDirtyPhase` pushes the
 *  tree as-is on anything but Abort/Commit (gitphase.ts:180-184) — so a
 *  missing UI must throw, never answer. The throw reaches the run's own
 *  reporter, which reports it as the build's outcome. */
function uiFreeCtx(ctx: any): any {
  const base = ctx && typeof ctx === "object" ? ctx : {};
  const ui = base.ui;
  const shim = {
    // A notice is best effort: a failing UI must never become an unhandled
    // rejection on the start path this shim exists to keep safe.
    notify: (message: unknown, type?: unknown) => {
      void Promise.resolve(ui?.notify?.(message, type)).catch(() => undefined);
    },
    select: async (title: string) => {
      throw new Error(
        `the build needs a decision ("${title}") and this door never answers one — answer it with /devexpress in an interactive window`,
      );
    },
  };
  const wrapper = Object.create(base);
  Object.defineProperty(wrapper, "ui", { value: shim, enumerable: true, configurable: true });
  return wrapper;
}

/** `Lab`/`Release` from the call, else null. A stated pick is preferred over a
 *  prompt: the tool exists so a caller can start without one. */
function pickChoice(raw: unknown): string | null {
  if (raw === undefined) return "Lab";
  return typeof raw === "string" && CHOICES.includes(raw) ? raw : null;
}

function pickProject(raw: unknown): string | null {
  if (raw === undefined) return rxProfile.menuProjectPick;
  return typeof raw === "string" && PROJECTS.includes(raw) ? raw : null;
}

function elapsed(startedAt: number): string {
  const minutes = Math.max(1, Math.round((Date.now() - startedAt) / 60_000));
  return `${minutes} min`;
}

/** The flow's own message says what it did; this header adds the identity a
 *  caller needs to follow the run with `status`. */
function startedAnswer(message: string): string {
  const run = activeBuildRun();
  if (!run) return message; // refused or aborted: the flow's message IS the answer
  const where = run.pane ? `pane ${run.pane}` : "in-process (no pane could be opened)";
  return `started: run ${run.runId}, ${where}.\n${message}`;
}

function alreadyRunning(run: { runId: string; pane: string | null; startedAt: number }): string {
  const where = run.pane ? `pane ${run.pane}` : "in-process";
  return `not started: run ${run.runId} is already being watched (${where}, ${elapsed(run.startedAt)}).\n` +
    'Look at it with action "status"; stop it with /devexpress → "Abort build". Two builds in this repo collide on' +
    " obj/, bin/, Build/nuspec/* and src/Common/AssemblyInfoVersion.cs, so a second one is never started here.";
}

async function startBuild(pi: any, ctx: any, seams: BuildSeams, params: any): Promise<string> {
  const choice = pickChoice(params?.choice);
  if (!choice) return `${TOOL_NAME}: choice must be Lab or Release (got ${JSON.stringify(params?.choice)}).`;
  const project = pickProject(params?.project);
  if (!project) return `${TOOL_NAME}: project must be ${PROJECTS.join(" or ")} (got ${JSON.stringify(params?.project)}).`;
  const running = activeBuildRun();
  if (running) return alreadyRunning(running);
  const cwd = ctx?.cwd ?? seams.repoRoot ?? process.cwd();
  const runners = createFlowRunners(pi, uiFreeCtx(ctx), seams, cwd);
  return startedAnswer(await runners.runFlow(choice, "build", project));
}

async function buildStatus(pi: any, ctx: any, seams: BuildSeams): Promise<string> {
  const run = activeBuildRun();
  const pane = getBuildPane();
  if (!run) return statusWithoutWatch(pi, ctx, seams, pane);
  const head = `run ${run.runId} is being watched here — started ${elapsed(run.startedAt)} ago, ` +
    `${run.pane ? `pane ${run.pane}` : "in-process (no pane)"}.`;
  if (!pane) return head;
  const capture = await (seams.capturePane ?? defaultCapturePane)(pane);
  return `${head}\n--- ${pane} tail ---\n${capture.trim() || "(no output yet)"}`;
}

/** How a recorded run ended, in the words the flow would have used. */
function runOutcome(rec: RunRecord): string {
  if (rec.status === "done") {
    const verdict = rec.code === 0 ? "green" : "FAILED";
    const code = rec.code === null ? "no code" : `exit ${rec.code}`;
    return `${verdict} (${code})${rec.detail ? ` — ${rec.detail}` : ""}`;
  }
  if (rec.status === "died") return "FAILED — the build pane vanished and no exit code was written";
  return `stopped — ${rec.detail || "no reason recorded"}`;
}

function whereOf(rec: RunRecord): string {
  return rec.pane ? `pane ${rec.pane}` : "in-process (no pane)";
}

/** Why this recorded run cannot be adopted here, or `null` when it can be. Each
 *  answer is the sentence the user reads, so the cases stay readable apart from
 *  the adopting path. */
function notAdoptable(rec: RunRecord): string | null {
  if (ownsElsewhere(rec)) {
    return `run ${rec.runId} is in flight in ANOTHER window (${whereOf(rec)}, started ${elapsed(rec.startedAt)} ago)` +
      " — the record is shared by every window on this checkout, but the watch that reports it lives there, so check that window.";
  }
  if (!rec.marker) {
    return `run ${rec.runId} is recorded as still in flight, but it carries no marker, so nothing here can read how it ended` +
      " — a run with nothing to watch cannot be adopted.";
  }
  return null;
}

/** Does a DIFFERENT, still-running process own this row? A reload keeps the
 *  process, so a reloaded window still owns its own run; another window's pi is
 *  a different pid and is alive, and adopting its run here would report its
 *  ending into the wrong window. A row whose owner is gone is adoptable — that
 *  is a run left behind by a process that died. */
function ownsElsewhere(rec: RunRecord): boolean {
  if (!rec.ownerPid || rec.ownerPid === process.pid) return false;
  try {
    process.kill(rec.ownerPid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The report an ADOPTED watch delivers. It never replays the publish: a green
 *  build's continuation belongs to the window that started it, and a reload is
 *  not an invitation to commit and queue from a run nobody saw finish. */
function adoptedReporter(pi: any, ctx: any, rec: RunRecord): RunReporter {
  return async (event) => {
    const backstop = watchMessage(event, rec.profile);
    if (backstop) {
      steerWatch(pi, backstop);
      return;
    }
    if (event.kind === "stall" || event.kind === "overrun") return;
    const green = event.kind === "done" && event.code === 0;
    const text = green
      ? `run ${rec.runId} finished green (exit 0). The publish continuation is not replayed after a reload — pick Publish to queue it.`
      : event.kind === "died"
        ? `run ${rec.runId} FAILED — the build pane is gone and no exit code was written.\n${tail(event.tail, 4000)}`
        : `run ${rec.runId} FAILED (exit ${event.code}).\n${tail(event.tail, 4000)}`;
    await ctx?.ui?.notify?.(text, green ? "info" : "warning");
    steerWatch(pi, text);
  };
}

/** No run in THIS window's memory: the record is the only thing that knows, so
 *  ask it. A row still saying `running` is ADOPTED — the watch re-attaches to
 *  the run's own exit marker, which is the whole point of writing the run down —
 *  and any other row reports how that run ended. Silence is never the answer. */
async function statusWithoutWatch(pi: any, ctx: any, seams: BuildSeams, pane: string | null): Promise<string> {
  const read = await latestRun(seams);
  const rec = read.record;
  if (!rec) {
    const where = pane
      ? `pane ${pane} is open, but no run is being watched in this window`
      : "nothing is watched in THIS window: no run, no build pane";
    return `${where} — ${read.reason}. A build started in another window is invisible here: its pane, run and exit` +
      " marker live in that process, so check that window instead.";
  }
  if (rec.status !== "running") {
    return `run ${rec.runId} (${whereOf(rec)}) ended ${elapsed(rec.endedAt)} ago: ${runOutcome(rec)}.`;
  }
  const refusal = notAdoptable(rec);
  if (refusal) return refusal;
  const adopted = reattachBuildRun(
    { runId: rec.runId, pane: rec.pane, marker: rec.marker, startedAt: rec.startedAt },
    runSeamsOf(seams),
    adoptedReporter(pi, ctx, rec),
  );
  const head = `run ${rec.runId} is still in flight (${whereOf(rec)}, started ${elapsed(rec.startedAt)} ago) and` +
    " nothing in this window was watching it — the record was written before the window reloaded.";
  if (!adopted) return `${head} Another run is already being watched here, so this one was not adopted.`;
  return `${head} The watch is re-attached: its outcome lands here when it ends.`;
}

const TOOL_DESCRIPTION =
  "Start or inspect the Reactive.XAF / eXpand build in its right-side psmux pane: action \"start\" runs the same" +
  " flow as /devexpress → Build (DX check, pin update, brx, the outcome reported when it ends) and returns as" +
  " soon as the pane has the command; action \"status\" returns the pane tail and the run in flight. Use this" +
  " instead of running brx/bx/prx/px or the build scripts through a shell — that is refused, because a shell call" +
  " is blind and a second build collides on obj/, bin/, Build/nuspec/* and src/Common/AssemblyInfoVersion.cs." +
  " The pane and the run are per process: another window's build cannot be seen from here.";

/** Register the build door on pi's tool surface. */
export function registerBuildTool(pi: any, seams?: Partial<BuildSeams>): void {
  pi.registerTool({
    name: TOOL_NAME,
    label: "DevExpress build",
    description: TOOL_DESCRIPTION,
    promptSnippet: "Start or inspect the Reactive.XAF build in its pane",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["start", "status"],
          description: "start = begin a build and return at once; status = the run in flight and the pane tail",
        },
        choice: { type: "string", enum: CHOICES, description: "Lab (default) or Release" },
        project: {
          type: "string",
          enum: PROJECTS,
          description: `${rxProfile.menuProjectPick} (default) or ${expandProfile.menuProjectPick}`,
        },
      },
      required: ["action"],
    },
    execute: async (_id: unknown, params: any, _signal?: unknown, _onUpdate?: unknown, ctx?: any) => {
      const merged = { ...defaultSeams(), ...seams };
      const action = params?.action;
      if (action !== "start" && action !== "status") {
        throw new Error(`${TOOL_NAME}: unknown action ${JSON.stringify(action)} — use "start" or "status".`);
      }
      const text = action === "start" ? await startBuild(pi, ctx, merged, params) : await buildStatus(pi, ctx, merged);
      return { content: [{ type: "text", text }] };
    },
  });
}
