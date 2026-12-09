/**
 * build-script-tests — the two defects that turned the Release pipeline red.
 *
 * Shape: this file is its own driver. Without arguments it spawns node on
 * itself with `--drive`; the child runs every case against the REAL scripts
 * with a profile-free pwsh and prints one `CASE <id> <ok|fail> <detail>` line
 * per case; the parent asserts on what that driver printed. A child process per
 * run also keeps the cases isolated — a Set-Location or an environment variable
 * set by one case cannot reach the next.
 *
 * Profile-free is the whole point, not a detail: an Azure DevOps agent starts no
 * profile, and the DXFeed variable the old lookup read exists only because a
 * developer's profile sets it. Build 36381 died 30 s into Compile for exactly
 * that reason, so every pwsh here is started the way the agent starts one.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(self), "..");
const NUGET = "https://api.nuget.org/v3/index.json";

/** One profile-free pwsh run, exactly as an agent starts one. */
function pwsh(command, cwd = root) {
  const res = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", command], {
    cwd,
    encoding: "utf8",
    timeout: 240_000,
    windowsHide: true,
  });
  return { code: res.status ?? -1, text: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

/** One line, bounded: a CASE line never carries a newline into the parent. */
function flat(text, limit = 300) {
  return text.replace(/\s+/g, " ").trim().slice(0, limit);
}

function caseLine(id, ok, detail) {
  console.log(`CASE ${id} ${ok ? "ok" : "fail"} ${flat(detail)}`);
}

/**
 * Every build script that still asks the module function with no argument. The
 * arguments are what made the call read an environment variable the agent does
 * not have, so the count has to be zero — this is the witness that the retired
 * call shape is gone from the tree, not just from the two files edited here.
 */
function argumentlessLookups() {
  const hits = [];
  for (const name of readdirSync(path.join(root, "Build"))) {
    if (!name.endsWith(".ps1") && !name.endsWith(".yml")) continue;
    const text = readFileSync(path.join(root, "Build", name), "utf8");
    for (const line of text.split(/\r?\n/)) {
      if (/\)\s*$/.test(line) && /\bGet-DevExpressVersion\s*\)/.test(line)) hits.push(`${name}: ${flat(line, 120)}`);
    }
  }
  return hits;
}

function drive() {
  // Section: T1 — the newest DevExpress is answered where no profile exists
  const helper = pwsh("Import-Module XpandPwsh; . ./Build/LatestDevExpressVersion.ps1; Get-LatestDevExpressVersion");
  const newest = pwsh(`Import-Module XpandPwsh; "$(Get-XAFLatestMinors -Source "${NUGET}" | Sort-Object | Select-Object -Last 1)"`);
  const answered = helper.text.trim();
  caseLine(
    "T1",
    helper.code === 0 && /^\d+\.\d+\.\d+/.test(answered) && answered === newest.text.trim(),
    `exit=${helper.code} helper=${flat(answered, 40)} newest=${flat(newest.text, 40)}`,
  );

  // Section: T2 — a feed with no answer throws, and the throw names the feed
  const empty = mkdtempSync(path.join(tmpdir(), "dxfeed-"));
  try {
    const quoted = empty.replace(/'/g, "''");
    const res = pwsh(`Import-Module XpandPwsh; . ./Build/LatestDevExpressVersion.ps1; Get-LatestDevExpressVersion -Source '${quoted}' | Out-String`);
    caseLine(
      "T2",
      res.code !== 0 && res.text.includes(empty) && !/^\d+\.\d+/.test(res.text.trim()),
      `exit=${res.code} said=${flat(res.text)}`,
    );
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }

  // Section: T3 — a failing task list makes the entry script exit nonzero
  const red = pwsh("Import-Module psake; & ./go.ps1 -taskList NoSuchTask | Out-String");
  caseLine("T3", red.code !== 0 && /NoSuchTask|FAILED|failed/i.test(red.text), `exit=${red.code} said=${flat(red.text)}`);

  // Section: T4 — a passing task list still exits zero, and the guard stays quiet
  const green = pwsh("Import-Module psake; & ./go.ps1 -taskList CheckVersions | Out-String");
  caseLine("T4", green.code === 0 && !/psake reported/i.test(green.text), `exit=${green.code} said=${flat(green.text)}`);

  // Section: T5 — no build script still calls the argument-less lookup
  const hits = argumentlessLookups();
  caseLine("T5", hits.length === 0, hits.length ? hits.join(" | ") : "no argument-less call in Build/");
}

/** Ask the driver and hand back its case lines, keyed by id. */
function runDriver() {
  const res = spawnSync(process.execPath, [self, "--drive"], { encoding: "utf8", timeout: 900_000, windowsHide: true });
  const text = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  const cases = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^CASE (\w+) (ok|fail) (.*)$/.exec(line);
    if (m) cases.set(m[1], { ok: m[2] === "ok", detail: m[3] });
  }
  return { code: res.status ?? -1, cases, text };
}

function report(name, condition, detail) {
  if (condition) {
    ok++;
    console.log(`PASS ${name}`);
    return;
  }
  fail++;
  console.log(`FAIL ${name} — ${detail}`);
}

let ok = 0;
let fail = 0;

if (process.argv.includes("--drive")) {
  // Section: driver mode — run the cases and print one line each
  drive();
} else {
  const run = runDriver();
  const t1 = run.cases.get("T1");
  const t2 = run.cases.get("T2");
  const t3 = run.cases.get("T3");
  const t4 = run.cases.get("T4");
  const t5 = run.cases.get("T5");

  // Section: the driver itself ran every case
  report("driver ran all five cases", run.cases.size === 5, `got ${run.cases.size}, driver said: ${flat(run.text, 400)}`);
  report("T1: the newest DevExpress is answered with no profile", t1?.ok === true, t1?.detail ?? "missing");
  report("T2: an empty feed throws and names the feed", t2?.ok === true, t2?.detail ?? "missing");
  report("T3: a failing build exits nonzero instead of green", t3?.ok === true, t3?.detail ?? "missing");
  report("T4: a green build still exits zero", t4?.ok === true, t4?.detail ?? "missing");
  report("T5: no build script keeps the argument-less lookup", t5?.ok === true, t5?.detail ?? "missing");

  console.log(`\n${ok} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}
