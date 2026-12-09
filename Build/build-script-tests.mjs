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
 * One run of the publish gate, against the REAL `Build/PushPackages.ps1` in a
 * throwaway folder. `Invoke-NugetPush` is redefined here, which is why the loop
 * was moved into that file: the refusal paths run for real and only nuget's
 * answer is the case's own.
 */
function pushGate(body) {
  const script = `
$ErrorActionPreference = "stop"
$dir = Join-Path $env:TEMP ("rxaf-push-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $dir | Out-Null
try {
  . ./Build/PushPackages.ps1
${body}
}
finally {
  Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}`;
  return pwsh(script);
}

/** A package file in the throwaway folder, named the way the build names it. */
function nupkg(name) {
  return `$file = Join-Path $dir '${name}'; Set-Content -LiteralPath $file -Value 'x'`;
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

  // Section: T6 — a refused push fails the publish and names the package
  const refused = pushGate(`
${nupkg("Xpand.Extensions.4.261.7.nupkg")}
$package = [pscustomobject]@{ Id = 'Xpand.Extensions'; Version = '4.261.7'; FullName = $file }
$global:pushes = @()
function Invoke-NugetPush { param($Path, $Source, $ApiKey) $global:pushes += (Split-Path $Path -Leaf); return 1 }
$out = ''
try { $n = Push-PublishPackage -Packages @($package) -Source 'https://feed' -ApiKey 'k'; $out = "NOFAIL pushed=$n" }
catch { $out = "FAIL " + $_.Exception.Message }
"OUT=$out"
"PUSHES=$($global:pushes.Count)"
`.trim());
  caseLine(
    "T6",
    refused.text.includes("OUT=FAIL")
      && refused.text.includes("Xpand.Extensions.4.261.7.nupkg")
      && refused.text.includes("code 1")
      && refused.text.includes("PUSHES=1"),
    `exit=${refused.code} said=${flat(refused.text)}`,
  );

  // Section: T7 — a push nuget accepts does not fail the publish
  const accepted = pushGate(`
${nupkg("Xpand.Extensions.4.261.7.nupkg")}
$package = [pscustomobject]@{ Id = 'Xpand.Extensions'; Version = '4.261.7'; FullName = $file }
$global:pushes = @()
function Invoke-NugetPush { param($Path, $Source, $ApiKey) $global:pushes += (Split-Path $Path -Leaf); return 0 }
$n = Push-PublishPackage -Packages @($package) -Source 'https://feed' -ApiKey 'k'
"OUT=OK pushed=$n pushes=$($global:pushes.Count)"
`.trim());
  caseLine("T7", accepted.code === 0 && accepted.text.includes("OUT=OK pushed=1 pushes=1"), `exit=${accepted.code} said=${flat(accepted.text)}`);

  // Section: T8 — a listing that named nothing never becomes a push
  const warning = pushGate(`
${nupkg("Xpand.Extensions.4.261.7.nupkg")}
${nupkg("Xpand.Extensions.XAF.4.261.7.nupkg")}
$out = ''
try { $null = Get-PublishPackage -Folder $dir -Listed @(); $out = 'NOLIST' }
catch { $out = "FAIL " + $_.Exception.Message }
"OUT=$out"
`.trim());
  caseLine(
    "T8",
    warning.text.includes("OUT=FAIL") && warning.text.includes("the listing and the folder must agree"),
    `exit=${warning.code} said=${flat(warning.text)}`,
  );

  // Section: T9 — a listed package with no file is refused before any push
  const ghost = pushGate(`
${nupkg("Xpand.Extensions.4.261.7.nupkg")}
$listed = @([pscustomobject]@{ Id = 'Xpand.Ghost'; Version = '1.0.0' })
$out = ''
try { $null = Get-PublishPackage -Folder $dir -Listed $listed; $out = 'NOLIST' }
catch { $out = "FAIL " + $_.Exception.Message }
"OUT=$out"
`.trim());
  caseLine(
    "T9",
    ghost.text.includes("OUT=FAIL") && ghost.text.includes("Xpand.Ghost") && ghost.text.includes("no such package file"),
    `exit=${ghost.code} said=${flat(ghost.text)}`,
  );

  // Section: T10 — a folder with no package files is refused
  const emptyFolder = pushGate(`
$out = ''
try { $null = Get-PublishPackage -Folder $dir; $out = 'NOLIST' }
catch { $out = "FAIL " + $_.Exception.Message }
"OUT=$out"
`.trim());
  caseLine(
    "T10",
    emptyFolder.text.includes("OUT=FAIL") && emptyFolder.text.includes("no *.nupkg") && emptyFolder.text.includes("must not report success"),
    `exit=${emptyFolder.code} said=${flat(emptyFolder.text)}`,
  );

  // Section: T11 — nothing to push is not a failure
  const nothing = pushGate(`
function Invoke-NugetPush { param($Path, $Source, $ApiKey) throw 'nuget must not be called' }
$n = Push-PublishPackage -Packages @() -Source 'https://feed' -ApiKey 'k'
"OUT=OK pushed=$n"
`.trim());
  caseLine("T11", nothing.code === 0 && nothing.text.includes("OUT=OK pushed=0"), `exit=${nothing.code} said=${flat(nothing.text)}`);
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
  const t6 = run.cases.get("T6");
  const t7 = run.cases.get("T7");
  const t8 = run.cases.get("T8");
  const t9 = run.cases.get("T9");
  const t10 = run.cases.get("T10");
  const t11 = run.cases.get("T11");

  // Section: the driver itself ran every case
  report("driver ran all eleven cases", run.cases.size === 11, `got ${run.cases.size}, driver said: ${flat(run.text, 400)}`);
  report("T1: the newest DevExpress is answered with no profile", t1?.ok === true, t1?.detail ?? "missing");
  report("T2: an empty feed throws and names the feed", t2?.ok === true, t2?.detail ?? "missing");
  report("T3: a failing build exits nonzero instead of green", t3?.ok === true, t3?.detail ?? "missing");
  report("T4: a green build still exits zero", t4?.ok === true, t4?.detail ?? "missing");
  report("T5: no build script keeps the argument-less lookup", t5?.ok === true, t5?.detail ?? "missing");
  report("T6: a refused push fails the publish and names the package", t6?.ok === true, t6?.detail ?? "missing");
  report("T7: an accepted push does not fail the publish", t7?.ok === true, t7?.detail ?? "missing");
  report("T8: a listing that named nothing never becomes a push", t8?.ok === true, t8?.detail ?? "missing");
  report("T9: a listed package with no file is refused", t9?.ok === true, t9?.detail ?? "missing");
  report("T10: a folder with no package files is refused", t10?.ok === true, t10?.detail ?? "missing");
  report("T11: nothing to push is not a failure", t11?.ok === true, t11?.detail ?? "missing");

  console.log(`\n${ok} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}
