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
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

/** A `Directory.Packages.props` body pinning the given DevExpress packages. */
function pinsXml(pins) {
  const rows = pins
    .map(([id, version]) => `    <PackageVersion Include="DevExpress.${id}" Version="${version}" />`)
    .join("\n");
  return `<Project><ItemGroup>\n${rows}\n</ItemGroup></Project>`;
}

/**
 * One run of the build's version step, against the REAL
 * `Build/UpdateLatestProjectVersion.ps1` and the REAL `Build/XafVersion.ps1` in
 * a throwaway git repo. The feed lookup (`Get-XpandPackages`) is the only thing
 * the body supplies: the last published version the build bumps from.
 * Everything else (the pins, the version file, the two tool nuspecs and the
 * build number) is the scripts' own work, read back from the folder.
 */
function versionGate(body) {
  const script = `
$ErrorActionPreference = "stop"
Import-Module XpandPwsh -ErrorAction Stop
$dir = Join-Path $env:TEMP ("rxaf-ver-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory $dir | Out-Null
try {
  foreach ($d in "Build","src\\Common","Tools\\Xpand.VersionConverter","Tools\\Xpand.XAF.ModelEditor\\Build") {
    New-Item -ItemType Directory (Join-Path $dir $d) -Force | Out-Null
  }
  Copy-Item (Join-Path '${root}' 'Build\\UpdateLatestProjectVersion.ps1') (Join-Path $dir 'Build\\UpdateLatestProjectVersion.ps1')
  Copy-Item (Join-Path '${root}' 'Build\\XafVersion.ps1') (Join-Path $dir 'Build\\XafVersion.ps1')
  Set-Content (Join-Path $dir 'Tools\\Xpand.VersionConverter\\Xpand.VersionConverter.nuspec') -Value '<package><metadata><id>Xpand.VersionConverter</id><version>0.0.0</version></metadata></package>'
  Set-Content (Join-Path $dir 'Tools\\Xpand.XAF.ModelEditor\\Build\\Xpand.XAF.ModelEditor.nuspec') -Value '<package><metadata><id>Xpand.XAF.ModelEditor</id><version>0.0.0</version></metadata></package>'
${body}
}
finally {
  Set-Location '${root}'
  Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}`;
  return pwsh(script);
}

/** The version file, the two tool nuspecs and the build number a version run left. */
function versionReads(text) {
  const pick = (re) => text.match(re)?.[1] ?? "";
  return {
    file: pick(/VERSIONFILE=class AssemblyInfoVersion \{.*?Version = "([^"]+)"/),
    nuspecA: pick(/NUSPECA=.*?<version>([^<]+)</),
    nuspecB: pick(/NUSPECB=.*?<version>([^<]+)</),
    vso: pick(/##vso\[build\.updatebuildnumber\](\S+)/),
  };
}

/** A package file in the throwaway folder, named the way the build names it. */
function nupkg(name) {
  return `$file = Join-Path $dir '${name}'; Set-Content -LiteralPath $file -Value 'x'`;
}

/** The two scripts the publish pipeline loads, in the order it loads them. */
const PUBLISH_SCRIPTS = ["Build/PublishNugets.ps1", "Build/PushPackages.ps1"];

/**
 * Every byte outside ASCII in a script, as `<file>:<line>:<codepoint>`. Windows
 * PowerShell reads a BOM-less UTF-8 script as ANSI: a typographic dash's trailing
 * byte decodes into a curly quote, PowerShell treats that as a string delimiter,
 * and the script dies at parse before it runs a single line. That is how the
 * 2026-12-09 publish fix first shipped, and the suite never saw it because pwsh 7
 * decodes the same bytes correctly.
 */
function nonAsciiHits(files) {
  const hits = [];
  for (const name of files) {
    const bytes = readFileSync(path.join(root, name));
    const text = bytes.toString("utf8");
    let line = 1;
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp > 127) hits.push(`${name}:${line}:U+${cp.toString(16).toUpperCase().padStart(4, "0")}`);
      if (ch === "\n") line++;
    }
    if (Buffer.byteLength(text, "utf8") !== bytes.length) hits.push(`${name}: not valid UTF-8`);
  }
  return hits;
}

/**
 * Parses scripts with WINDOWS POWERSHELL's own parser, the shell the publish
 * pipeline runs. The parser call lives in a temp script rather than an inline
 * command: an inline form would have to survive this file's own quoting, and a
 * case that fails on its own quoting proves nothing about the scripts.
 */
function windowsParse(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "rxaf-parse-"));
  const driver = path.join(dir, "parse.ps1");
  writeFileSync(
    driver,
    [
      "param([string[]]$Files)",
      "$bad = 0",
      "foreach ($f in $Files) {",
      "  $tokens = $null",
      "  $errors = $null",
      "  [void][System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$errors)",
      "  foreach ($e in $errors) { \"PARSEFAIL $f : $($e.Message)\" ; $bad++ }",
      "}",
      "if ($bad -gt 0) { exit 2 }",
    ].join("\r\n"),
  );
  try {
    const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", driver];
    const res = spawnSync("powershell.exe", [...args, ...files.map((f) => path.join(root, f))], {
      cwd: root,
      encoding: "utf8",
      timeout: 240_000,
      windowsHide: true,
    });
    return { code: res.status ?? -1, text: `${res.stdout ?? ""}${res.stderr ?? ""}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
  const newest = pwsh(`Import-Module XpandPwsh; "$(Get-XAFLatestMinors -Source "${NUGET}" -Top ([int]::MaxValue) | Sort-Object | Select-Object -Last 1)"`);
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

  // Section: T12 — the publish scripts carry no byte outside ASCII
  const nonAscii = nonAsciiHits(PUBLISH_SCRIPTS);
  caseLine("T12", nonAscii.length === 0, nonAscii.length ? nonAscii.join(" | ") : "both publish scripts are ASCII");

  // Section: T13 — both publish scripts parse under Windows PowerShell 5.1
  const parsed = windowsParse(PUBLISH_SCRIPTS);
  caseLine("T13", parsed.code === 0 && !parsed.text.includes("PARSEFAIL"), `exit=${parsed.code} said=${flat(parsed.text)}`);

  // Section: T14 — the publish task runs under pwsh 7, not Windows PowerShell
  const pipeline = readFileSync(path.join(root, "Build", "PublishNugetPipeline.yml"), "utf8");
  const azTasks = (pipeline.match(/task:\s*AzurePowerShell@5/g) ?? []).length;
  const pwshOn = /^\s*pwsh:\s*true\s*$/m.test(pipeline);
  caseLine("T14", azTasks === 1 && pwshOn, `AzurePowerShell tasks=${azTasks} pwsh=${pwshOn}`);

  // Section: T15 — the refusal answers ONE integer, with nuget's log kept out of it.
  //
  // The real helper is driven against a stand-in nuget script on PATH that prints
  // two lines and exits 1. Nuget's own output is what used to ride back inside the
  // assignment, so the answer is asserted to be a single Int32 and the message is
  // asserted not to carry those lines.
  const refusedCode = pushGate(`
${nupkg("Xpand.Extensions.4.261.7.nupkg")}
$stub = Join-Path $dir 'nuget-stub.ps1'
Set-Content -LiteralPath $stub -Value @'
Write-Output "Pushing Xpand.Extensions.4.261.7.nupkg to feed..."
Write-Output "Forbidden https://www.nuget.org/api/v2/package/"
exit 1
'@
function Get-NugetPath { return $stub }
$package = [pscustomobject]@{ Id = 'Xpand.Extensions'; Version = '4.261.7'; FullName = $file }
$out = ''
try { $null = Push-PublishPackage -Packages @($package) -Source 'https://feed' -ApiKey 'k'; $out = 'NOFAIL' }
catch { $out = $_.Exception.Message }
$direct = Invoke-NugetPush -Path $file -Source 'https://feed' -ApiKey 'k'
"DIRECT=$($direct.GetType().Name):$direct"
"OUT=$out"
`.trim());
  const directOk = refusedCode.text.includes("DIRECT=Int32:1");
  const said = refusedCode.text.includes("OUT=Publish failed: nuget exited with code 1 while pushing");
  const noSplice = !refusedCode.text.includes("exited with code Pushing");
  caseLine(
    "T15",
    directOk && said && noSplice && refusedCode.text.includes("Xpand.Extensions 4.261.7"),
    `exit=${refusedCode.code} said=${flat(refusedCode.text)}`,
  );

  // Section: T16 — a nuget call that reports no exit code is a refusal, not a zero.
  // A helper that answers nothing used to read as 0, which is success and a green
  // publish that pushed nothing.
  const silent = pushGate(`
${nupkg("Xpand.Extensions.4.261.7.nupkg")}
$package = [pscustomobject]@{ Id = 'Xpand.Extensions'; Version = '4.261.7'; FullName = $file }
$stub = Join-Path $dir 'nuget-stub.ps1'
Set-Content -LiteralPath $stub -Value 'Write-Output "silent"'
function Get-NugetPath { return $stub }
$out = ''
try { $null = Push-PublishPackage -Packages @($package) -Source 'https://feed' -ApiKey 'k'; $out = 'NOFAIL' }
catch { $out = $_.Exception.Message }
"OUT=$out"
`.trim());
  caseLine(
    "T16",
    silent.text.includes("OUT=Publish failed: nuget reported no exit code") && !silent.text.includes("NOFAIL"),
    `exit=${silent.code} said=${flat(silent.text)}`,
  );

  // Section: T17 — the loop stops at the first refusal: the second package is
  // never handed to nuget, so "nothing after it was pushed" is a fact, not a hope.
  const stops = pushGate(`
${nupkg("Xpand.Extensions.4.261.7.nupkg")}
${nupkg("Xpand.Extensions.XAF.4.261.7.nupkg")}
$first = Join-Path $dir 'Xpand.Extensions.4.261.7.nupkg'
$second = Join-Path $dir 'Xpand.Extensions.XAF.4.261.7.nupkg'
$global:asked = @()
function Invoke-NugetPush { param($Path, $Source, $ApiKey) $global:asked += (Split-Path $Path -Leaf); return 1 }
$list = @(
  [pscustomobject]@{ Id = 'Xpand.Extensions'; Version = '4.261.7'; FullName = $first },
  [pscustomobject]@{ Id = 'Xpand.Extensions.XAF'; Version = '4.261.7'; FullName = $second }
)
try { $null = Push-PublishPackage -Packages $list -Source 'https://feed' -ApiKey 'k' } catch { }
"ASKED=$($global:asked -join ',')"
`.trim());
  caseLine(
    "T17",
    stops.text.includes("ASKED=Xpand.Extensions.4.261.7.nupkg") && !stops.text.includes("Xpand.Extensions.XAF.4.261.7.nupkg"),
    `exit=${stops.code} said=${flat(stops.text)}`,
  );

  // Section: T18 — a Release pushes NOTHING to nuget.org, and says why. nuget.org
  // caps a key at 30 days, so a Release that needs a live key is a Release that
  // stops shipping; the GitHub workflow publishes from the release instead.
  const deferred = pushGate(`
$action = Resolve-PublishAction -Branch master
"ACTION=$($action.Action)"
"REASON=$($action.Reason)"
`.trim());
  caseLine(
    "T18",
    deferred.text.includes("ACTION=defer")
      && deferred.text.includes("GitHub workflow publishes")
      && deferred.text.includes("packages.zip"),
    `exit=${deferred.code} said=${flat(deferred.text)}`,
  );

  // Section: T19 — a Lab publish still pushes: the eXpand server has no expiry
  // rule and no identity to present, so that path is untouched.
  const lab = pushGate(`
$action = Resolve-PublishAction -Branch lab
"ACTION=$($action.Action)"
`.trim());
  caseLine("T19", lab.text.includes("ACTION=push"), `exit=${lab.code} said=${flat(lab.text)}`);

  // Section: T20 — the hand-run door: an operator can still ask for the old
  // behavior on one run, and the reason says that is what happened.
  const forced = pushGate(`
$action = Resolve-PublishAction -Branch master -PushToNugetOrg
"ACTION=$($action.Action)"
"REASON=$($action.Reason)"
`.trim());
  caseLine(
    "T20",
    forced.text.includes("ACTION=push") && forced.text.includes("-PushToNugetOrg was asked for"),
    `exit=${forced.code} said=${flat(forced.text)}`,
  );

  // Section: T21 — the GitHub workflow reads NO stored key, asks nuget.org for a
  // one-hour one through the repository's own identity, and refuses a
  // pre-release before pushing anything.
  const workflow = readFileSync(path.join(root, ".github", "workflows", "publish-nuget.yml"), "utf8");
  const usesLogin = /uses:\s*NuGet\/login@v1/.test(workflow);
  const oidc = /id-token:\s*write/.test(workflow);
  const outputKey = workflow.includes("steps.login.outputs.NUGET_API_KEY");
  const noStoredKey = !/NUGET_API_KEY\s*:\s*\$\{\{\s*secrets\./i.test(workflow);
  const refusesPre = workflow.includes("Lab packages belong on the eXpand nuget server");
  const skipsGreen = /publish=false/.test(workflow) && /GITHUB_STEP_SUMMARY/.test(workflow);
  const gated = (workflow.match(/if: steps\.rel\.outputs\.publish == 'true'/g) ?? []).length === 4;
  const skipDup = workflow.includes("--skip-duplicate");
  caseLine(
    "T21",
    usesLogin && oidc && outputKey && noStoredKey && refusesPre && skipsGreen && gated && skipDup,
    `login=${usesLogin} oidc=${oidc} output=${outputKey} noStoredKey=${noStoredKey} pre=${refusesPre} skip=${skipsGreen} gated=${gated} dup=${skipDup}`,
  );

  // Section: T22 — the version step follows the DevExpress minor: a tree pinned
  // to 26.2.3 versions as 4.262.0.0, whatever it was before and whatever the
  // feed last carried.
  const v1 = versionGate(`
  Set-Content (Join-Path $dir 'Directory.Packages.props') -Value '${pinsXml([["ExpressApp", "26.2.3"], ["Xpo", "26.2.3"]])}'
  Set-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Value 'class AssemblyInfoVersion { public const string Version = "4.261.7.1"; }'
  Set-Location $dir
  git init -q
  git config user.email t@t
  git config user.name t
  git add -A
  git commit -q -m base
  (Get-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Raw).Replace('4.261.7.1','4.261.7.2') | Set-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -NoNewline
  function Get-XpandPackages { param($Source,$PackageType) [pscustomobject]@{ Id = 'Xpand.XAF.Core.All'; Version = [version]'4.261.7.1' } }
  $SkipVersioning = $false
  $Branch = 'lab'
  $CustomVersion = '26.2.3.0'
  . (Join-Path $dir 'Build\\UpdateLatestProjectVersion.ps1')
  "VERSIONFILE=" + ((Get-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Raw) -replace "\\s+"," ")
  "NUSPECA=" + ((Get-Content (Join-Path $dir 'Tools\\Xpand.VersionConverter\\Xpand.VersionConverter.nuspec') -Raw) -replace "\\s+"," ")
  "NUSPECB=" + ((Get-Content (Join-Path $dir 'Tools\\Xpand.XAF.ModelEditor\\Build\\Xpand.XAF.ModelEditor.nuspec') -Raw) -replace "\\s+"," ")
  `.trim());
  const r1 = versionReads(v1.text);
  caseLine(
    "T22",
    v1.code === 0 && r1.file === "4.262.0.0" && r1.nuspecA === "4.262.0.0" && r1.nuspecB === "4.262.0.0" && r1.vso === "4.262.0.0-26.2.3.0",
    `exit=${v1.code} reads=${JSON.stringify(r1)} said=${flat(v1.text, 200)}`,
  );

  // Section: T23 — a repeat build on the same minor counts up: Lab bumps the
  // revision, master bumps the build; a version file already higher stays, and
  // a last published version on a newer minor keeps counting rather than
  // going backwards.
  const v2 = versionGate(`
  Set-Content (Join-Path $dir 'Directory.Packages.props') -Value '${pinsXml([["ExpressApp", "26.2.3"]])}'
  Set-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Value 'class AssemblyInfoVersion { public const string Version = "4.262.0.0"; }'
  Set-Location $dir
  git init -q
  git config user.email t@t
  git config user.name t
  git add -A
  git commit -q -m base
  function Get-XpandPackages { param($Source,$PackageType) [pscustomobject]@{ Id = 'Xpand.XAF.Core.All'; Version = [version]'4.262.0.0' } }
  $SkipVersioning = $false
  $CustomVersion = '26.2.3.0'
  $Branch = 'lab'
  . (Join-Path $dir 'Build\\UpdateLatestProjectVersion.ps1')
  "LAB=" + [regex]::Match((Get-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Raw), 'Version = "([^"]+)').Groups[1].Value
  Set-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Value 'class AssemblyInfoVersion { public const string Version = "4.262.0.1"; }'
  function Get-XpandPackages { param($Source,$PackageType) [pscustomobject]@{ Id = 'Xpand.XAF.Core.All'; Version = [version]'4.262.0.1' } }
  $Branch = 'master'
  . (Join-Path $dir 'Build\\UpdateLatestProjectVersion.ps1')
  "MASTER=" + [regex]::Match((Get-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Raw), 'Version = "([^"]+)').Groups[1].Value
  `.trim());
  const v2b = versionGate(`
  Set-Content (Join-Path $dir 'Directory.Packages.props') -Value '${pinsXml([["ExpressApp", "26.2.3"]])}'
  Set-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Value 'class AssemblyInfoVersion { public const string Version = "4.262.5.0"; }'
  Set-Location $dir
  git init -q
  git config user.email t@t
  git config user.name t
  git add -A
  git commit -q -m base
  function Get-XpandPackages { param($Source,$PackageType) [pscustomobject]@{ Id = 'Xpand.XAF.Core.All'; Version = [version]'4.261.7.1' } }
  $SkipVersioning = $false
  $Branch = 'lab'
  $CustomVersion = '26.2.3.0'
  . (Join-Path $dir 'Build\\UpdateLatestProjectVersion.ps1')
  "HIGHER=" + [regex]::Match((Get-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Raw), 'Version = "([^"]+)').Groups[1].Value
  Set-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Value 'class AssemblyInfoVersion { public const string Version = "4.261.7.2"; }'
  function Get-XpandPackages { param($Source,$PackageType) [pscustomobject]@{ Id = 'Xpand.XAF.Core.All'; Version = [version]'4.263.0.0' } }
  . (Join-Path $dir 'Build\\UpdateLatestProjectVersion.ps1')
  "NEWER=" + [regex]::Match((Get-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Raw), 'Version = "([^"]+)').Groups[1].Value
  `.trim());
  caseLine(
    "T23",
    v2.code === 0 && v2.text.includes("LAB=4.262.0.1") && v2.text.includes("MASTER=4.262.1.0")
      && v2b.code === 0 && v2b.text.includes("HIGHER=4.262.5.0") && v2b.text.includes("NEWER=4.263.0.1"),
    `exit=${v2.code}/${v2b.code} said=${flat(v2.text, 160)} | ${flat(v2b.text, 160)}`,
  );

  // Section: T24 — pins that answer no single DevExpress version stop the step,
  // with the pins file named and the version file untouched.
  const v3 = versionGate(`
  Set-Content (Join-Path $dir 'Directory.Packages.props') -Value '${pinsXml([["ExpressApp", "26.2.3"], ["Xpo", "26.1.7"]])}'
  Set-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Value 'class AssemblyInfoVersion { public const string Version = "4.261.7.1"; }'
  Set-Location $dir
  git init -q
  git config user.email t@t
  git config user.name t
  git add -A
  git commit -q -m base
  (Get-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Raw).Replace('4.261.7.1','4.261.7.2') | Set-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -NoNewline
  function Get-XpandPackages { param($Source,$PackageType) [pscustomobject]@{ Id = 'Xpand.XAF.Core.All'; Version = [version]'4.261.7.1' } }
  $SkipVersioning = $false
  $Branch = 'lab'
  $CustomVersion = '26.2.3.0'
  try { . (Join-Path $dir 'Build\\UpdateLatestProjectVersion.ps1'); "MIXED=NO-THROW" } catch { "MIXED=$($_.Exception.Message)" }
  "AFTER=" + [regex]::Match((Get-Content (Join-Path $dir 'src\\Common\\AssemblyInfoVersion.cs') -Raw), 'Version = "([^"]+)').Groups[1].Value
  . (Join-Path $dir 'Build\\XafVersion.ps1')
  try { $null = Get-XafDxVersion (Join-Path $dir 'NoSuch.props'); "MISSING=NO-THROW" } catch { "MISSING=$($_.Exception.Message)" }
  Set-Content (Join-Path $dir 'Empty.props') -Value '<Project><ItemGroup><PackageVersion Include="Xpand.Extensions" Version="1.0.0" /></ItemGroup></Project>'
  try { $null = Get-XafDxVersion (Join-Path $dir 'Empty.props'); "EMPTY=NO-THROW" } catch { "EMPTY=$($_.Exception.Message)" }
  `.trim());
  caseLine(
    "T24",
    v3.code === 0 && /MIXED=.*Directory\.Packages\.props.*pins 2 DevExpress versions/.test(v3.text)
      && v3.text.includes("AFTER=4.261.7.1")
      && /MISSING=.*NoSuch\.props.*does not exist/.test(v3.text)
      && /EMPTY=.*no DevExpress\.\* pin/.test(v3.text),
    `exit=${v3.code} said=${flat(v3.text, 240)}`,
  );

  // Section: T25 — the newest-DevExpress helper answers the true newest minor,
  // read off the flat-container index, not the newest three the module stops at.
  const helperNewest = pwsh("Import-Module XpandPwsh; . ./Build/LatestDevExpressVersion.ps1; Get-LatestDevExpressVersion");
  const oracle = pwsh("$j = Invoke-RestMethod 'https://api.nuget.org/v3-flatcontainer/devexpress.expressapp/index.json' -TimeoutSec 60; ($j.versions | Where-Object { $_ -notmatch '-' } | Sort-Object { [version]$_ } | Select-Object -Last 1)");
  const three = (v) => v.trim().split(".").slice(0, 3).join(".");
  caseLine(
    "T25",
    helperNewest.code === 0 && oracle.code === 0 && three(helperNewest.text) === three(oracle.text)
      && /^26\./.test(oracle.text.trim()),
    `helper=${flat(helperNewest.text, 40)} oracle=${flat(oracle.text, 60)}`,
  );

  // Section: T26 — the two version scripts carry no byte outside ASCII and parse
  // under Windows PowerShell 5.1, the shell an agent may start one with.
  const versionScripts = ["Build/XafVersion.ps1", "Build/UpdateLatestProjectVersion.ps1"];
  const versionNonAscii = nonAsciiHits(versionScripts);
  const versionParsed = windowsParse(versionScripts);
  caseLine(
    "T26",
    versionNonAscii.length === 0 && versionParsed.code === 0 && !versionParsed.text.includes("PARSEFAIL"),
    `nonAscii=${versionNonAscii.join(" | ")} parse=${flat(versionParsed.text, 120)}`,
  );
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
  const t12 = run.cases.get("T12");
  const t13 = run.cases.get("T13");
  const t14 = run.cases.get("T14");
  const t15 = run.cases.get("T15");
  const t16 = run.cases.get("T16");
  const t17 = run.cases.get("T17");
  const t18 = run.cases.get("T18");
  const t19 = run.cases.get("T19");
  const t20 = run.cases.get("T20");
  const t21 = run.cases.get("T21");
  const t22 = run.cases.get("T22");
  const t23 = run.cases.get("T23");
  const t24 = run.cases.get("T24");
  const t25 = run.cases.get("T25");
  const t26 = run.cases.get("T26");

  // Section: the driver itself ran every case
  report("driver ran all twenty-six cases", run.cases.size === 26, `got ${run.cases.size}, driver said: ${flat(run.text, 400)}`);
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
  report("T12: the publish scripts carry no byte outside ASCII", t12?.ok === true, t12?.detail ?? "missing");
  report("T13: both publish scripts parse under Windows PowerShell 5.1", t13?.ok === true, t13?.detail ?? "missing");
  report("T14: the publish task runs under pwsh 7", t14?.ok === true, t14?.detail ?? "missing");
  report("T15: a refused push answers one integer, not nuget's log", t15?.ok === true, t15?.detail ?? "missing");
  report("T16: a nuget call with no exit code is refused", t16?.ok === true, t16?.detail ?? "missing");
  report("T17: the loop stops at the first refusal", t17?.ok === true, t17?.detail ?? "missing");
  report("T18: a Release pushes nothing to nuget.org and says why", t18?.ok === true, t18?.detail ?? "missing");
  report("T19: a Lab publish still pushes to the eXpand server", t19?.ok === true, t19?.detail ?? "missing");
  report("T20: the hand-run door still pushes a Release", t20?.ok === true, t20?.detail ?? "missing");
  report("T21: the workflow asks for a one-hour key and reads no stored one", t21?.ok === true, t21?.detail ?? "missing");
  report("T22: the version step writes 4.262.0.0 for DX 26.2.3", t22?.ok === true, t22?.detail ?? "missing");
  report("T23: a repeat build counts up; a higher version stays", t23?.ok === true, t23?.detail ?? "missing");
  report("T24: mixed pins stop the version step, naming the pins file", t24?.ok === true, t24?.detail ?? "missing");
  report("T25: the newest DevExpress helper answers the true newest minor", t25?.ok === true, t25?.detail ?? "missing");
  report("T26: the version scripts are ASCII and parse under Windows PowerShell", t26?.ok === true, t26?.detail ?? "missing");

  console.log(`\n${ok} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}
