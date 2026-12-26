/**
 * reactive-xaf-build/build — the /devexpress workflow engine.
 *
 * DX check → optional depPins → the build started in a pane and watched out of
 * band (run.ts) → publish when the marker reports green. Menu pick RX-XAF |
 * eXpand switches the profile and finds that tree.
 *
 * This module is pure engine: it imports no surface module. menu.ts drives it
 * through the runners built by `createFlowRunners`, which is what keeps the
 * dependency pointing surface → engine.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  runProcess, getBuildPane, setBuildPane, defaultOpenBuildPane, defaultRunInPane, defaultCapturePane,
  defaultClosePane, defaultProbePane, defaultSampleCpu,
} from "./pane.js";
import type {
  RunResult, RunOpts, PaneOpener, PaneRunner, PaneCapturer, PaneCloser, PaneProber, CpuSampler,
} from "./pane.js";
import {
  startBuildRun, watchInProcessRun, activeBuildRun, newRunId, runPaths, writeRunScript, supervisorCommand,
  pruneRunDirs, trackedWrite,
} from "./run.js";
import type { RunCadence, RunPaths, RunReporter } from "./run.js";
import { askDxUpdate, recordedRun, runSeamsOf } from "./flow-seams.js";
import { finishMessage, lazyLog, steerStarted, steerWarning, steerWatch, summaryResult, warn, watchMessage } from "./report.js";
import { startAzDoWatcher } from "./watcher.js";
import type { AzDoWatcherStarter } from "./watcher.js";
import { assertNugets } from "./nuget-assert.js";
import { defaultGhFetch } from "./azdo.js";
import { rxProfile, profileOf, profileByPick, resolveRepo } from "./profile.js";
import type { RepoProfile, Choice } from "./profile.js";
import { releaseVersionTarget } from "./release.js";
import { depPinsPhase } from "./pins.js";
import { getLatestDx, readDxPins, rewriteBuildVersion, rewriteDxVersion } from "./dxpins.js";
import { prewarmVms, publishPhase } from "./publish.js";
import { buildNeeded, recordGreen, stampDbPath } from "./stamp.js";
import type { StampLoader } from "./stamp.js";

export type { RunResult } from "./pane.js";
export { profileOf };

export type CommandRunner = (cmd: string, opts?: RunOpts) => Promise<RunResult>;
export type FeedFetcher = (url: string) => Promise<string>;

/** The package check the watcher starts after the publish step, as a PORT. The
 *  real one is `assertNugets` (`nuget-assert.ts`); a case injects one that throws
 *  so the crash voice is reached by a test rather than by a comment, because the
 *  real check catches every feed failure inside its own attempt and therefore
 *  cannot reject through the normal path. */
export type NugetCheck = (
  seams: BuildSeams,
  p: RepoProfile,
  repoRoot: string | undefined,
  choice: Choice,
  retries?: number,
  retryMs?: number,
) => Promise<{ ok: boolean; detail: string }>;

export interface BuildSeams {
  run: CommandRunner;
  fetchFeed: FeedFetcher;
  ghFetch?: (url: string, opts?: { method?: string; body?: string }) => Promise<{ ok: boolean; status: number; text: string }>;
  propsPath?: string;
  repoRoot?: string;
  pollMs?: number;
  openBuildPane?: PaneOpener;
  runInPane?: PaneRunner;
  capturePane?: PaneCapturer;
  closePane?: PaneCloser;
  probePane?: PaneProber;
  sampleCpu?: CpuSampler;
  runPaths?: (runId: string) => RunPaths;
  runCadence?: Partial<RunCadence>;
  startAzDoWatcher?: AzDoWatcherStarter;
  /** The package check the watch starts detached. Unset means the real one
   *  (`assertNugets`); a suite injects its own, gated or throwing, to prove what
   *  happens while it is still asking and when it fails outright. */
  nugetCheck?: NugetCheck;
  profile?: RepoProfile;
  /** The green-build stamp store (a SQLite path). Hermetic runs point it at
   *  their own temp dir; the default is this extension's own DB. */
  stampPath?: string;
  /** How the stamp store is reached. A suite points it at a loader it controls
   *  to prove the store's failure path; production leaves it unset. */
  stampLoad?: StampLoader;
  /** The release watch's ports (`github-release.ts`): the token it publishes
   *  with and how long it keeps looking. Unset means the environment's token
   *  and the production cadence. */
  ghToken?: string;
  /** How the DX pin decision is asked. Unset means pi-dev's searchable picker;
   *  a suite answers through its own `ui`, which is the only picker a headless
   *  run has. */
  askDx?: (ctx: any, title: string) => Promise<string | undefined>;
  /** How the publish question is asked. Unset means pi-dev's searchable picker,
   *  the same way the DX question is asked; a suite answers through its own `ui`. */
  askPublish?: (ctx: any, title: string) => Promise<string | undefined>;
  releaseIntervalMs?: number;
  releaseDeadlineMs?: number;
  /** One log line per publish command (`gitphase.ts` `runStep`); a suite that
   *  injects none logs nowhere. */
  log?: (msg: string) => void;
}

/** Which flow a pick runs: `build` always builds, `publish` never does, and
 *  `buildIfNeeded` builds only when the last green build no longer covers the
 *  tree (stamp.ts). Every mode publishes on its own terms. */
export type FlowMode = "build" | "publish" | "buildIfNeeded";

/** What menu.ts calls to run a build or publish flow. */
export type FlowRunner = (choice: string, mode?: FlowMode, projectPick?: string) => Promise<string>;
/** What menu.ts calls for "Start AzDO watcher". */
export type WatchStarter = (choice: string, projectPick?: string) => Promise<string>;

export function defaultSeams(): BuildSeams {
  return {
    run: runProcess,
    fetchFeed: async (url: string) => {
      const res = await globalThis.fetch(url, { headers: { "User-Agent": "rxaf-watcher" } });
      if (!res.ok) throw new Error(`feed query failed: HTTP ${res.status}`);
      return res.text();
    },
    ghFetch: defaultGhFetch,
    openBuildPane: defaultOpenBuildPane,
    runInPane: defaultRunInPane,
    capturePane: defaultCapturePane,
    closePane: defaultClosePane,
    probePane: defaultProbePane,
    sampleCpu: defaultSampleCpu,
    startAzDoWatcher,
    nugetCheck: assertNugets,
    stampPath: stampDbPath(),
    log: lazyLog(),
  };
}

export function repoRootOf(cwd: string, profile: RepoProfile = rxProfile): string | null {
  return resolveRepo(profile, cwd);
}

/** Rewrite build.ps1's -version when it mismatches the target version.
 *  Returns true when the file changed; a correct version is never touched. */
async function bumpBuildPs1(repoRoot: string, dxVersion: string, notes: string[], seams: BuildSeams, choice: string): Promise<boolean> {
  const buildPs1 = path.join(repoRoot, "build.ps1");
  if (!fs.existsSync(buildPs1)) return false;
  const bp = fs.readFileSync(buildPs1, "utf-8");
  const target = await releaseVersionTarget(seams, dxVersion, choice);
  if (!target) return false;
  const bumped = rewriteBuildVersion(bp, target);
  if (bumped === bp) return false;
  trackedWrite(buildPs1, bumped);
  notes.push(`bumped build.ps1 -version to ${target}`);
  return true;
}

async function dxPhase(ctx: any, seams: BuildSeams, propsPath: string, latest: string, choice: string): Promise<{ changed: boolean; notes: string[] }> {
  const text = fs.readFileSync(propsPath, "utf-8");
  const { count, unique } = readDxPins(text);
  const notes: string[] = [];
  if (count === 0) {
    notes.push("no DevExpress.* pins found in Directory.Packages.props");
    return { changed: false, notes };
  }
  if (unique === null) {
    notes.push(`DX pins are mixed (${count} versions) — file left untouched`);
    return { changed: false, notes };
  }
  if (unique === latest) {
    notes.push(`DX already at latest (${latest})`);
    const repaired = await bumpBuildPs1(path.dirname(propsPath), latest, notes, seams, choice);
    return { changed: repaired, notes };
  }
  const pick = await (seams.askDx ?? askDxUpdate)(ctx, `DX ${unique} → ${latest}: update all DevExpress.* pins?`);
  if (pick === "Abort") throw new Error("aborted at the DX update prompt");
  if (pick === "Skip") {
    notes.push(`kept DX ${unique} (latest on feed: ${latest})`);
    return { changed: false, notes };
  }
  trackedWrite(propsPath, rewriteDxVersion(text, latest));
  notes.push(`updated all DevExpress.* pins ${unique} → ${latest}`);
  await bumpBuildPs1(path.dirname(propsPath), latest, notes, seams, choice);
  return { changed: true, notes };
}

/** The started build: its identity plus where the output and the exit code
 *  land. Returned as soon as the pane has the command, never after the build. */
export interface StartedBuild {
  runId: string;
  pane: string | null;
  marker: string;
  command: string;
  /** Why the run could not be written down, when it could not: it rides the
   *  started notice as one more note. */
  notRecorded?: string;
}

/** Write the supervisor script, open the pane, hand it the command, and let
 *  go. The outcome arrives through `report`; nothing here awaits the build. */
async function startBuildPhase(
  ctx: any, seams: BuildSeams, choice: string, repo: string, report: RunReporter,
): Promise<StartedBuild> {
  const profile = profileOf(seams);
  const cmd = profile.buildCmd(choice as Choice);
  const paths = (seams.runPaths ?? runPaths)(newRunId());
  writeRunScript(paths, cmd, profile.buildEnv ?? {});
  pruneRunDirs();
  const started: StartedBuild = { runId: paths.runId, pane: null, marker: paths.marker, command: cmd };
  const pane = await (seams.openBuildPane ?? defaultOpenBuildPane)(repo);
  if (!pane) {
    await ctx.ui.notify("Build pane could not be opened — building in-process.", "warning");
    setBuildPane(null);
    const handle = await recordedRun(seams, started, null);
    watchInProcessRun(
      seams.run(cmd, { cwd: repo, timeoutMs: 3_600_000, env: profile.buildEnv ?? {} }), report,
      handle, runSeamsOf(seams).record ?? null,
    );
    return started;
  }
  started.pane = pane;
  setBuildPane(pane);
  const handle = await recordedRun(seams, started, pane);
  await (seams.runInPane ?? defaultRunInPane)(pane, supervisorCommand(paths));
  startBuildRun(handle, runSeamsOf(seams), report);
  return started;
}

function startedMessage(id: string, choice: string, latest: string, notes: string[], started: StartedBuild): string {
  const dxLine = latest ? `DX latest: ${latest}` : "no DX check";
  const where = started.pane
    ? `Build started in pane ${started.pane} (run ${started.runId})`
    : `Build started in-process (run ${started.runId})`;
  return [`${id} build — ${choice}`, dxLine, ...notes, `${where}. The outcome lands here when it ends.`].join("\n");
}

/** The flow's half of the watch: green continues into publish, everything else
 *  reports through the toast plus steer pair. */
function buildRunReporter(
  pi: any, ctx: any, seams: BuildSeams, choice: string, repo: string,
  notes: string[], dxChanged: boolean, latest: string, id: string,
): RunReporter {
  return async (event) => {
    const backstop = watchMessage(event, id);
    if (backstop) {
      await warn(pi, ctx, backstop);
      return;
    }
    if (event.kind === "done" && event.code === 0) {
      notes.push(`build succeeded (${choice})`);
      try {
        await finishPublish(pi, ctx, seams, choice, repo, notes, dxChanged, latest, id, false);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        await warn(pi, ctx, `${id} publish threw after a green build: ${detail}\n${notes.join("\n")}`);
      }
      // The proof the "Build & Publish" row consults, recorded AFTER the
      // publish: its commit moves HEAD without changing content, so the stamp
      // is written against the HEAD the next flow will actually see. A store
      // that cannot be written is a warning steer, never a failed build.
      const notRecorded = await recordGreen(seams, repo, choice);
      if (notRecorded) steerWatch(pi, `${id} build: ${notRecorded}`);
      return;
    }
    if (event.kind === "done" || event.kind === "died") {
      await warn(pi, ctx, finishMessage(event, id, choice, latest, notes, event.tail));
      return;
    }
    throw new Error(`reactive-xaf-build: unhandled run event ${event.kind}`);
  };
}

/** DX check plus pin rewrites: everything that runs before the build itself. */
async function runLocalBuild(
  ctx: any, seams: BuildSeams, choice: string, repo: string, notes: string[],
): Promise<{ dxChanged: boolean; latest: string }> {
  const latest = await getLatestDx(seams.fetchFeed);
  const propsPath = seams.propsPath ?? path.join(repo, "Directory.Packages.props");
  const dx = await dxPhase(ctx, seams, propsPath, latest, choice);
  notes.push(...dx.notes);
  const pins = await depPinsPhase(ctx, seams, propsPath, choice);
  notes.push(...pins.notes);
  return { dxChanged: dx.changed || pins.changed, latest };
}

async function finishPublish(
  pi: any, ctx: any, seams: BuildSeams, choice: string, repo: string,
  notes: string[], dxChanged: boolean, latest: string, id: string, skipBuild: boolean,
): Promise<string> {
  const pub = await publishPhase(pi, ctx, seams, choice, repo, dxChanged, latest, skipBuild);
  notes.push(...pub.notes);
  const pane = getBuildPane();
  const closeAsk = pane ? `\nThe build pane ${pane} is left open — close it via /devexpress → "Close build pane" when done.` : "";
  const msg = summaryResult(id, choice, latest, notes, pub.ok) + closeAsk;
  await ctx.ui.notify(msg, "info");
  if (!pub.ok && pub.failed) steerWarning(pi, msg);
  return msg;
}

/** Boot the agents while the build runs: the publish gate then finds them
 *  Running instead of meeting a cold start at the queue. A flow that aborts
 *  before this point (DX prompt, feed consultation) leaves the VMs alone. The
 *  pre-warm never fails the build: a VM layer that needs attention steers a
 *  warning that spends no model turn. */
async function prewarmPhase(pi: any, seams: BuildSeams, notes: string[], id: string, choice: string): Promise<void> {
  const pre = await prewarmVms(seams);
  notes.push(...pre.notes);
  if (pre.attention) steerWatch(pi, `${id} build — ${choice}\n${pre.notes.join("\n")}`);
}

/** "buildIfNeeded" answers here: true when the last green build still covers
 *  the tree FOR THIS CONFIGURATION, with the reason the user reads left in the
 *  notes either way. */
async function buildNotNeeded(seams: BuildSeams, repo: string, mode: FlowMode, choice: string, notes: string[]): Promise<boolean> {
  if (mode !== "buildIfNeeded") return false;
  const verdict = await buildNeeded(seams, repo, choice);
  notes.push(verdict.fresh ? `build not needed — ${verdict.reason}` : `building — ${verdict.reason}`);
  return verdict.fresh;
}

async function runBuildFlow(pi: any, ctx: any, seams: BuildSeams, choice: string, repo: string, mode: FlowMode = "build"): Promise<string> {
  const id = profileOf(seams).label;
  try {
    const notes: string[] = [];
    if (mode === "publish") {
      notes.push("build skipped — publish only");
      return finishPublish(pi, ctx, seams, choice, repo, notes, false, "", id, true);
    }
    const running = activeBuildRun();
    if (running) {
      const where = running.pane ? `pane ${running.pane}` : "in-process";
      return refuse(ctx, `${id} build is already running (run ${running.runId}, ${where}) — stop it with /devexpress → "Abort build" first.`);
    }
    if (await buildNotNeeded(seams, repo, mode, choice, notes)) {
      return finishPublish(pi, ctx, seams, choice, repo, notes, false, "", id, true);
    }
    const local = await runLocalBuild(ctx, seams, choice, repo, notes);
    await prewarmPhase(pi, seams, notes, id, choice);
    const report = buildRunReporter(pi, ctx, seams, choice, repo, notes, local.dxChanged, local.latest, id);
    const started = await startBuildPhase(ctx, seams, choice, repo, report);
    if (started.notRecorded) notes.push(started.notRecorded);
    const msg = startedMessage(id, choice, local.latest, notes, started);
    await ctx.ui.notify(msg, "info");
    steerStarted(pi, msg);
    return msg;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const msg = `${id} build aborted: ${detail}`;
    await ctx.ui.notify(msg, "warning");
    if (!detail.includes("aborted")) steerWarning(pi, msg);
    return msg;
  }
}

export function seamsForPick(merged: BuildSeams, projectPick: string | undefined, cwd: string): { seams: BuildSeams; repo: string | null } {
  if (!projectPick) {
    const p = profileOf(merged);
    return { seams: merged, repo: repoRootOf(cwd, p) };
  }
  const p = profileByPick(projectPick);
  return { seams: { ...merged, profile: p }, repo: resolveRepo(p, cwd) };
}

function missingRepo(p: RepoProfile, cwd: string): string {
  return `${p.label} build: not inside the ${p.label} repo (cwd: ${cwd}) — no commands ran.`;
}

/** A pick that cannot run is a warning the user SEES. This refusal and the
 *  running-build one below used to be return-only, so a wrong tree or a second
 *  build produced nothing on screen at all: the message existed and nobody
 *  could read it. */
async function refuse(ctx: any, msg: string): Promise<string> {
  await ctx.ui.notify(msg, "warning");
  return msg;
}

/** Start the AzDO chain watcher for a build (menu item; picked like Build). */
async function watchPhase(pi: any, ctx: any, seams: BuildSeams, repo: string, choice: string): Promise<string> {
  startAzDoWatcher(pi, ctx, seams, { followNugets: true, repoRoot: repo, choice: choice === "Release" ? "Release" : "Lab" });
  await ctx.ui.notify("AzDO watcher started — it follows the build, the nuget publish and the release consumers chain, toasting on every check.", "info");
  return "AzDO watcher started in the background — toasts on every check, nuget assertion on the eXpand server at the nugets step, release consumers watched last.";
}

/** The two entries menu.ts drives: a flow run and the watcher start. */
export function createFlowRunners(
  pi: any, ctx: any, merged: BuildSeams, cwd: string,
): { runFlow: FlowRunner; startWatch: WatchStarter } {
  const runFlow: FlowRunner = (choice: string, mode: FlowMode = "build", projectPick?: string) => {
    const { seams: s, repo } = seamsForPick(merged, projectPick, cwd);
    if (!repo) return refuse(ctx, missingRepo(profileOf(s), cwd));
    return runBuildFlow(pi, ctx, s, choice, repo, mode);
  };
  const startWatch: WatchStarter = (choice: string, projectPick?: string) => {
    const { seams: s, repo } = seamsForPick(merged, projectPick, cwd);
    if (!repo) return refuse(ctx, missingRepo(profileOf(s), cwd));
    return watchPhase(pi, ctx, s, repo, choice);
  };
  return { runFlow, startWatch };
}
