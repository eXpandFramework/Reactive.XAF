/**
 * reactive-xaf-build/run-record — the run, written down, so a reload cannot
 * lose it.
 *
 * The watch (`run.ts`) lives in the process: its timer, its pane and its state
 * are a scratch object, and a reload empties that object. Everything about the
 * run that has to outlive the window goes through HERE instead — one row per
 * run, in the store this extension already owns, reached through the same door
 * the green stamp and the release row use (`stamp.ts` `withDb`). No second
 * store, no second schema owner.
 *
 * One row IS the run: its identity, its pane and marker, when it started, and
 * how it ended. `status` (`tool.ts`) reads the newest row for this profile when
 * this window holds no watch, which is the state a reload leaves — and then it
 * either re-attaches the watch or reports the code the row holds.
 *
 * The store's error contract is `stamp.ts`'s, unchanged: a write that fails
 * answers a reason and never fails the build, a read that fails answers "no
 * record" WITH the reason. A record serves the reader; no build depends on it.
 */

import { existsSync } from "node:fs";
import { storePath, withDb, type StoreSeams } from "./stamp.js";

/** How a run stands. `running` is the only one a watch may adopt. */
export type RunStatus = "running" | "done" | "died" | "stopped";

/** One run as the store keeps it. */
export interface RunRecord {
  runId: string;
  profile: string;
  pane: string | null;
  marker: string;
  /** The process that started the run. A reload keeps the process, so the row
   *  still names it; a DIFFERENT live process means another window owns it. */
  ownerPid: number;
  startedAt: number;
  endedAt: number;
  status: RunStatus;
  code: number | null;
  detail: string;
}

/** The identity a run is recorded under, before it has an outcome. */
export interface RunStart {
  runId: string;
  pane: string | null;
  marker: string;
  startedAt: number;
}

/** How a run ended, as the watch reports it. */
export interface RunEnd {
  status: RunStatus;
  code: number | null;
  detail: string;
}

export interface RunRecordRead {
  record: RunRecord | null;
  reason: string;
}

/** What the watch is handed so a settled run is written down. Deliberately one
 *  method: a run's START is recorded by the flow before the pane is given its
 *  command (awaited, so a status call cannot miss it), while the END arrives
 *  from a timer that must never wait for a store. */
export interface RunRecorder {
  ended(runId: string, end: RunEnd): Promise<string | null>;
}

/** Rows older than this are dropped on the next write, and only the newest
 *  `KEEP` are ever kept: the record answers "what became of the last build",
 *  it is not a build history. */
const TTL_MS = 7 * 86_400_000;
const KEEP = 20;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Bound the table: age first, then depth. Deliberately UNGUARDED and called
 *  BEFORE the insert — a store that cannot make room cannot record the run
 *  either, so `recordStart`'s own try answers with the truth ("not recorded")
 *  instead of this module swallowing a failure it cannot fix. */
function prune(db: any, profile: string): void {
  db.prepare("DELETE FROM run_state WHERE profile = ? AND ended_at > 0 AND ended_at < ?").run(profile, Date.now() - TTL_MS);
  db.prepare(
    "DELETE FROM run_state WHERE profile = ? AND run_id NOT IN " +
      "(SELECT run_id FROM run_state WHERE profile = ? ORDER BY started_at DESC LIMIT ?)",
  ).run(profile, profile, KEEP);
}

/** Record a run the moment it starts. Null when written, the reason when not:
 *  the flow says so and builds anyway. */
export async function recordStart(seams: StoreSeams, start: RunStart): Promise<string | null> {
  const dbPath = storePath(seams);
  try {
    await withDb(seams, (db, key) => {
      prune(db, key);
      db.prepare(
        "INSERT INTO run_state (run_id, profile, pane, marker, owner_pid, started_at, ended_at, status, code, detail) " +
          "VALUES (?, ?, ?, ?, ?, ?, 0, 'running', NULL, '') " +
          "ON CONFLICT(run_id) DO UPDATE SET profile = excluded.profile, pane = excluded.pane, " +
          "marker = excluded.marker, owner_pid = excluded.owner_pid, started_at = excluded.started_at, " +
          "ended_at = 0, status = 'running', code = NULL, detail = ''",
      ).run(start.runId, key, start.pane ?? "", start.marker, process.pid, start.startedAt);
    });
    return null;
  } catch (err) {
    return `run ${start.runId} not recorded — a reload would lose it: ${message(err)} (store: ${dbPath})`;
  }
}

/** Write how a run ended. Null when written, the reason when not — including
 *  the case where the UPDATE matched no row (its start write failed, or the row
 *  was pruned): claiming "recorded" over an empty table is the wrong answer. */
export async function recordEnd(seams: StoreSeams, runId: string, end: RunEnd): Promise<string | null> {
  const dbPath = storePath(seams);
  try {
    await withDb(seams, (db) => {
      const answer = db
        .prepare("UPDATE run_state SET ended_at = ?, status = ?, code = ?, detail = ? WHERE run_id = ?")
        .run(Date.now(), end.status, end.code, end.detail, runId) as { changes?: number } | undefined;
      if (Number(answer?.changes ?? 0) === 0) throw new Error(`there is no row for run ${runId} to close`);
    });
    return null;
  } catch (err) {
    return `the end of run ${runId} not recorded: ${message(err)} (store: ${dbPath})`;
  }
}

interface RunRow {
  run_id?: string;
  profile?: string;
  pane?: string;
  marker?: string;
  owner_pid?: number;
  started_at?: number;
  ended_at?: number;
  status?: string;
  code?: number | null;
  detail?: string;
}

function asRecord(row: RunRow): RunRecord {
  const pane = String(row.pane ?? "");
  return {
    runId: String(row.run_id ?? ""),
    profile: String(row.profile ?? ""),
    pane: pane === "" ? null : pane,
    marker: String(row.marker ?? ""),
    ownerPid: Number(row.owner_pid ?? 0),
    startedAt: Number(row.started_at ?? 0),
    endedAt: Number(row.ended_at ?? 0),
    status: String(row.status ?? "running") as RunStatus,
    code: row.code === null || row.code === undefined ? null : Number(row.code),
    detail: String(row.detail ?? ""),
  };
}

/** The newest run recorded for THIS profile, plus the reason when there is
 *  none. Another profile's run is not this profile's answer: RX-XAF and eXpand
 *  build different trees, so neither can report what became of the other. The
 *  read opens the store writable, so a store created before this table existed
 *  answers "no run is recorded" instead of "no such table". */
export async function latestRun(seams: StoreSeams): Promise<RunRecordRead> {
  const dbPath = storePath(seams);
  const absent: RunRecordRead = { record: null, reason: "no build run is recorded for this profile yet" };
  if (!existsSync(dbPath)) return absent;
  try {
    const row = await withDb(seams, (db, key) => db
      .prepare(
        "SELECT run_id, profile, pane, marker, owner_pid, started_at, ended_at, status, code, detail " +
          "FROM run_state WHERE profile = ? ORDER BY started_at DESC LIMIT 1",
      )
      .get(key) as RunRow | undefined);
    if (!row) return absent;
    return { record: asRecord(row), reason: "" };
  } catch (err) {
    return { record: null, reason: `the run record could not be read: ${message(err)} (store: ${dbPath})` };
  }
}

/** The watch's write port. The reason comes back to the caller AND is handed to
 *  `onFailure` when one was given, so exactly one layer owns the steer: the
 *  producer of the port. Without a sink the reason is only returned, which is
 *  what a suite wants. Nothing here blocks the report. */
export function runRecorder(seams: StoreSeams, onFailure?: (why: string) => void): RunRecorder {
  return {
    ended: async (runId, end) => {
      const why = await recordEnd(seams, runId, end);
      if (why) onFailure?.(why);
      return why;
    },
  };
}
