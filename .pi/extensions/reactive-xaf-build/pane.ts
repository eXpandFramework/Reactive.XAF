/**
 * reactive-xaf-build/pane — psmux pane machinery for the build step.
 *
 * The brx build runs in a NEW psmux pane split to the right of the invoking
 * window, and its output streams there live — the invoking pane keeps the
 * keyboard, because reading the build must never cost the user their cursor.
 * This module owns the pane and the machine it exposes: open a pane, send a
 * command to it, capture its tail, close it, and probe what the pane's process
 * is doing (liveness, pid, CPU). Everything about the RUN itself — its id, temp
 * dir, supervisor script, exit marker, TTL cleanup and the background watch —
 * lives in `run.ts`.
 *
 * All seams are injectable (tests pass fakes via registerBuildCommand) — the
 * real psmux CLI is never touched by the test suite.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { lazyLog } from "./report.js";

/** The orphan sweep's own line in the debug log. A sweep whose misses went
 *  unrecorded would leave a survivor search with nowhere to look, so every sweep
 *  says how many it killed, or that it could not run at all. */
const orphanLog = lazyLog();

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** The deadline fired and the child never reported its death: `code` is -1 and
   *  what arrived before the kill is all there is. A caller must say SO —
   *  reading `code` alone would report a timeout as an exit code that never
   *  happened. */
  timedOut?: boolean;
  /** Only meaningful on a timed-out result: the kill was VERIFIED, meaning the
   *  child reported its own exit. `false` says the process may still be alive,
   *  which is the leak to name rather than swallow. */
  reaped?: boolean;
}

export interface RunOpts {
  cwd?: string;
  timeoutMs?: number;
  /** Extra variables for the spawned process, merged over the inherited
   *  environment. The build hands the profile's `buildEnv` here, so a no-pane
   *  run starts with what a pane run starts with. */
  env?: Record<string, string>;
  /** Run pwsh without the user profile and without a prompt. The VM probe sets
   *  it: what the profile loads must never decide whether a probe answers (a
   *  profile stall is what killed the probe in the incident). */
  noProfile?: boolean;
  /** How a child past its deadline is taken down. Production leaves it unset
   *  (`taskkill /T /F`); a test swaps in a no-op to prove the call still answers
   *  at the deadline when the kill never lands. */
  kill?: KillFn;
}

export type PaneOpener = (repo: string) => Promise<string | null>;
export type PaneRunner = (pane: string, cmd: string) => Promise<void>;
export type PaneCapturer = (pane: string) => Promise<string>;
export type PaneCloser = (pane: string) => Promise<void>;
export type PaneProber = (pane: string) => Promise<PaneState>;
export type CpuSampler = (pid: number) => Promise<number | null>;

/** Liveness of a pane and, while it still answers, its shell pid. */
export interface PaneState {
  alive: boolean;
  pid: number | null;
}

const BUILD_PANE_KEY = Symbol.for("reactive-xaf-build.build-pane");

export function getBuildPane(): string | null {
  return (globalThis as any)[BUILD_PANE_KEY] ?? null;
}

export function setBuildPane(pane: string | null): void {
  if (pane === null) delete (globalThis as any)[BUILD_PANE_KEY];
  else (globalThis as any)[BUILD_PANE_KEY] = pane;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Keep the LAST `cap` characters: a chatty command's tail is the part that says
 *  what happened. */
function bound(text: string, cap: number): string {
  return text.length > cap ? text.slice(-cap) : text;
}

/** Spawn an argv array and capture stdout/stderr (bounded, timeout-killed). */
export async function runArgv(argv: string[], timeoutMs: number, cwd?: string, env?: Record<string, string>, kill: KillFn = treeKill): Promise<RunResult> {
  const child = spawn(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...env }, windowsHide: true });
  const out = { stdout: "", stderr: "" };
  child.stdout.on("data", (d: Buffer) => {
    out.stdout = bound(out.stdout + d.toString(), 100000);
  });
  child.stderr.on("data", (d: Buffer) => {
    out.stderr = bound(out.stderr + d.toString(), 50000);
  });
  return await settleChild(child, out, timeoutMs, kill);
}

/** How the deadline takes a child down. A seam, because the one thing worth
 *  measuring is that the call settles when the kill does NOT land. */
export type KillFn = (child: ChildProcess) => void;

/** How long the tree sweep is given before the wait for the child's own death is
 *  ended by taking the child down directly. `taskkill` is a spawned PROGRAM, so on
 *  a loaded box its own startup outlasts the budget the death is confirmed against:
 *  measured at 2.1 s on this machine while the reap had one second, which made a
 *  child that really did die answer `reaped: false` and then be found alive a
 *  moment later. The grace is spent INSIDE the reap budget, never beside it: the
 *  direct kill lands at 400 ms of the 1000 ms, so the answer still arrives inside
 *  `REAP_MS` and P4's elapsed bound stays true.
 *
 *  It belongs to `treeKill` alone. A caller that passes `RunOpts.kill` gets exactly
 *  what it passed and no fallback, which is what `pane-tests` P3 measures by
 *  handing in a no-op. */
const DIRECT_KILL_GRACE_MS = 400;

/** Take down what is left of a tree whose parent has just died. The tree sweep is
 *  only able to ENUMERATE descendants while their parent is alive, so ending the
 *  parent early is what would orphan them — and an orphan holds the pipe, which is
 *  the hang the tree kill exists to prevent. This walks the process table by parent
 *  id from the dead pid downward and kills each survivor, level by level.
 *
 *  It runs AFTER the answer is decided, so taking a slow machine's word for the
 *  tree never delays the call — which also means its outcome is NOT part of
 *  `reaped`. The count it reports goes to the debug log, one line per sweep, so a
 *  survivor search has a place to look instead of a silent no-op: `orphan sweep
 *  after pid N: M killed`, or a line saying the sweep could not run at all. */
function sweepOrphans(rootPid: number): void {
  const script = `$root=${rootPid};$q=@($root);$n=0;while($q.Count -gt 0){$next=@();foreach($p in $q){foreach($k in @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$p" -ErrorAction SilentlyContinue)){$next+=$k.ProcessId;Stop-Process -Id $k.ProcessId -Force -ErrorAction SilentlyContinue;$n++}};$q=$next};Write-Output $n`;
  const sweep = spawn("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  let said = "";
  sweep.stdout?.on("data", (d: Buffer) => {
    said += d.toString();
  });
  sweep.once("close", () => {
    orphanLog(`orphan sweep after pid ${rootPid}: ${said.trim() || "0"} killed`);
  });
  sweep.once("error", (err: Error) => {
    orphanLog(`orphan sweep after pid ${rootPid} could not run: ${err.message}`);
  });
}

/** The production kill: the whole tree, because a child killed alone can leave a
 *  shell holding the pipe open, and that is what a missed kill looks like. The
 *  sweep is issued first — while the parent is still alive, so it can see the
 *  descendants — and the child itself is terminated if the sweep has not landed
 *  within `DIRECT_KILL_GRACE_MS`. Confirming a death must not depend on how fast a
 *  spawned program starts, and the descendants must not be lost to the shortcut:
 *  the grace path starts `sweepOrphans` so a preempted sweep still empties the
 *  tree. */
const treeKill: KillFn = (child) => {
  const pid = child.pid;
  if (pid === undefined) return;
  spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  const direct = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    sweepOrphans(pid);
  }, DIRECT_KILL_GRACE_MS);
  direct.unref();
  child.once("exit", () => clearTimeout(direct));
};

/** How long the reap waits for a killed child to report its own death. A
 *  VERIFICATION budget, not a wait the answer depends on: `taskkill /T /F` reports
 *  back in tens of milliseconds on an idle box, so a second is generous.
 *  Exported because the tests pin that it STAYS a second — a reap that grew back
 *  would be the hang this module exists to prevent. */
export const REAP_MS = 1000;

/** Take the child down and VERIFY it, then close its pipes. The earlier shape
 *  killed and assumed, and this box carried 300+ leftover `pwsh` as the evidence
 *  that assuming is not enough: a kill that misses leaves a process behind, and a
 *  pipe held by it makes the next wait look like a hang. `exit` is the death
 *  report — and when it does not arrive the call still answers, because the
 *  deadline owns the answer, not the child. */
async function killAndReap(child: ChildProcess, kill: KillFn): Promise<boolean> {
  kill(child);
  let reaped = child.exitCode !== null || child.signalCode !== null;
  if (!reaped) {
    try {
      await once(child, "exit", { signal: AbortSignal.timeout(REAP_MS) });
      reaped = true;
    } catch (err) {
      // Deliberate, and narrow: the ONLY rejection expected here is the reap's own
      // deadline, so anything else is rethrown instead of hidden. A kill that never
      // lands still lets the answer through — it is RETURNED as `reaped: false`.
      const name = (err as { name?: string } | null)?.name;
      if (name !== "TimeoutError" && name !== "AbortError") throw err;
      reaped = false;
    }
  }
  child.stdout?.destroy();
  child.stderr?.destroy();
  return reaped;
}

/** How long the pipes get to close on their own once the child has exited.
 *  Node fires `close` only when every holder of the pipes has let go, and a
 *  daemon the child started (the putty key agent) inherits them and outlives
 *  it: a command that had already answered then waited out its whole deadline
 *  (2026-12-22, a publish that had pushed and queued). Past this grace the
 *  pipes are released, and the same close wait settles with the code the child
 *  really returned. */
const PIPE_RELEASE_GRACE_MS = 500;

/** Release pipes a still-running descendant holds after the child exited.
 *  Armed on `exit`, cleared on `close`: the ordinary case never reaches the
 *  timer, and the timer is unref'd so it can never hold the process open. */
function releaseHeldPipes(child: ChildProcess): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onExit = () => {
    timer = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, PIPE_RELEASE_GRACE_MS);
    timer.unref();
  };
  const onClose = () => clearTimeout(timer);
  child.once("exit", onExit);
  child.once("close", onClose);
  return () => {
    clearTimeout(timer);
    child.removeListener("exit", onExit);
    child.removeListener("close", onClose);
  };
}

/** The wait: ONE awaited close, bounded by a timeout signal (the same shape
 *  vanguard's scout spawner uses). A child that outlives its budget is killed
 *  and answered `timedOut`, so a kill that misses cannot turn the call into a
 *  hang, which is exactly what the publish did for minutes on screen. A child
 *  that EXITED while a descendant still holds its pipes is answered with its
 *  own code: `releaseHeldPipes` frees the pipes after the grace, so the same
 *  close wait settles. A spawn failure still rejects, as it always did. */
async function settleChild(child: ChildProcess, out: { stdout: string; stderr: string }, timeoutMs: number, kill: KillFn): Promise<RunResult> {
  let spawnError: Error | undefined;
  child.once("error", (err: Error) => {
    spawnError = err;
  });
  const disarm = releaseHeldPipes(child);
  try {
    const [code] = await once(child, "close", { signal: AbortSignal.timeout(timeoutMs) });
    return { code: (code as number | null) ?? -1, stdout: out.stdout, stderr: out.stderr };
  } catch {
    if (spawnError) throw spawnError;
    const reaped = await killAndReap(child, kill);
    return { code: -1, stdout: out.stdout, stderr: out.stderr, timedOut: true, reaped };
  } finally {
    disarm();
  }
}

/** Run a command through pwsh (the default command runner seam). The shell is not
 *  a caller's choice: the Hyper-V layer was once moved to `powershell.exe` on the
 *  theory that pwsh 7 could not answer `Get-VM`, and a re-measurement on the same
 *  box had pwsh at 1.3-2.3 s against 2.5 s for 5.1 — no margin, and one extra
 *  environment to reason about. The deadline is what saves a probe, not the shell. */
export async function runProcess(cmd: string, opts: RunOpts = {}): Promise<RunResult> {
  const argv = opts.noProfile
    ? ["pwsh", "-NoProfile", "-NonInteractive", "-Command", cmd]
    : ["pwsh", "-Command", cmd];
  return runArgv(argv, opts.timeoutMs ?? 60000, opts.cwd, opts.env, opts.kill);
}

/** Apply the socket-isolation seam (tests / parallel servers) to a psmux argv.
 *  `-L <socket>` goes directly AFTER the binary and never in front of it: the
 *  caller spawns argv[0], so a leading `-L` is not an executable
 *  (`spawn -L ENOENT`) and the seam only ever worked while the socket was
 *  unset. Everything after the binary is untouched. */
export function psmuxArgs(argv: string[]): string[] {
  const sock = process.env.PSMUX_SOCKET;
  if (!sock || argv.length === 0) return argv;
  const [binary, ...rest] = argv;
  return [binary, "-L", sock, ...rest];
}

/** Split a pane to the RIGHT of the caller and hand back its id. `-d` is the
 *  whole point: a plain split makes the NEW pane active, so the user's next
 *  keystroke would land in the build's output pane instead of their prompt. */
export async function defaultOpenBuildPane(repo: string): Promise<string | null> {
  const self = process.env.TMUX_PANE;
  const target = self ? ["-t", self] : [];
  const argv = ["psmux", "split-window", "-d", "-h", ...target, "-P", "-F", "#{pane_id}", "-c", repo.replace(/\\/g, "/")];
  const res = await runArgv(psmuxArgs(argv), 15000);
  const id = res.stdout.trim().split("\n").pop() ?? "";
  return res.code === 0 && id ? id : null;
}

export async function defaultRunInPane(pane: string, cmd: string): Promise<void> {
  await runArgv(psmuxArgs(["psmux", "send-keys", "-t", pane, cmd, "Enter"]), 15000);
}

export async function defaultCapturePane(pane: string): Promise<string> {
  const res = await runArgv(psmuxArgs(["psmux", "capture-pane", "-t", pane, "-p", "-S", "-40"]), 15000);
  return res.stdout;
}

export async function defaultClosePane(pane: string): Promise<void> {
  await runArgv(psmuxArgs(["psmux", "kill-pane", "-t", pane]), 15000);
}

/** Is the pane still there, and what is its shell pid? A `pane_dead` pane
 *  (shell gone, remain-on-exit) answers, but is dead all the same. */
export async function defaultProbePane(pane: string): Promise<PaneState> {
  const res = await runArgv(psmuxArgs(["psmux", "display-message", "-t", pane, "-p", "#{pane_dead} #{pane_pid}"]), 10000);
  if (res.code !== 0) return { alive: false, pid: null };
  const [dead, pid] = res.stdout.trim().split(/\s+/);
  const parsed = Number(pid);
  return { alive: dead !== "1", pid: Number.isFinite(parsed) ? parsed : null };
}

/** CPU seconds burned by the pane's shell and its descendants. A hung wait
 *  burns none, a slow compile keeps burning: the stall signal that does not
 *  depend on the build printing anything. */
export async function defaultSampleCpu(pid: number): Promise<number | null> {
  const script = `$r=${pid};$all=@($r)+@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$r" -ErrorAction SilentlyContinue|Select-Object -ExpandProperty ProcessId);$s=0.0;foreach($p in $all){$x=Get-Process -Id $p -ErrorAction SilentlyContinue;if($x){$s+=$x.CPU}};("{0:F1}" -f $s)`;
  const res = await runArgv(["pwsh", "-NoProfile", "-Command", script], 10000);
  const value = Number(res.stdout.trim());
  return res.code === 0 && Number.isFinite(value) ? value : null;
}
