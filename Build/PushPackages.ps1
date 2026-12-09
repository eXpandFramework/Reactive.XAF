# The publish step's gate: which packages may be pushed, and what a refused push does.
#
# The pipeline used to run nuget and never look at what nuget answered. On
# 2026-12-09 every package was refused: 403, "the API key is invalid, has expired,
# or does not have permission to access the specified package". The job still
# reported success, so the release pipeline that waits on that success was queued
# and published a GitHub release for a version nuget.org does not carry.
#
# THIS FILE IS ASCII ONLY, and `build-script-tests.mjs` fails the suite over any
# byte outside it. The publish task runs Windows PowerShell, which reads a
# BOM-less UTF-8 script as ANSI: a dash's trailing byte decodes into a curly
# quote, PowerShell treats that as a string delimiter, and the script dies at
# parse before it reaches a single nuget call. That is how the 2026-12-09 fix
# first shipped. Write plain words here, not typographic punctuation.
#
# The push loop lives here, not inline in the pipeline script, so the gate can be
# driven by a test that answers a nonzero exit code. `Invoke-NugetPush` is the one
# seam: a test dot-sources this file and redefines it, and every refusal path below
# then runs for real.

# <id>.<version>, the shape every package file is named. The version allows a
# fourth number, because a revisional build publishes one.
$script:NupkgNamePattern = '^(?<id>.+)\.(?<version>\d+\.\d+\.\d+(?:\.\d+)?)$'

<#
Reads one package file's id and version off its NAME, the folder being the only
place the pipeline has that cannot be misread. A file whose name carries neither
is a refusal: pushing it would mean guessing what it is.
#>
function Get-FolderPackage {
    param([Parameter(Mandatory)][System.IO.FileInfo]$File)
    $match = [regex]::Match($File.BaseName, $script:NupkgNamePattern)
    if (-not $match.Success) {
        throw "Publish refused: $($File.Name) is not named <id>.<version>.nupkg, so its id and version cannot be read. Nothing was pushed."
    }
    [pscustomobject]@{
        Id       = $match.Groups['id'].Value
        Version  = $match.Groups['version'].Value
        FullName = $File.FullName
    }
}

<#
The packages this publish may push. The folder is read first and always: an empty
folder is a refusal, because a publish that pushes nothing must not report
success. When a listing is handed in (the pipeline's own read of the folder) it is
cross-checked against the files: every listed entry must resolve to a file, and
the counts must agree. That is what stops a warning line, or a listing that
stopped early, from becoming a push.
#>
function Get-PublishPackage {
    param(
        [Parameter(Mandatory)][string]$Folder,
        [object[]]$Listed = $null
    )
    $files = @(Get-ChildItem -LiteralPath $Folder -Filter *.nupkg -File -ErrorAction SilentlyContinue)
    if ($files.Count -eq 0) {
        throw "Publish refused: no *.nupkg is under $Folder. A publish that pushes nothing must not report success."
    }
    $packages = @(foreach ($file in $files) { Get-FolderPackage -File $file })
    if ($null -eq $Listed) { return $packages }
    $byName = @{}
    foreach ($package in $packages) {
        $byName["$($package.Id).$($package.Version)".ToLowerInvariant()] = $package
    }
    $resolved = @(foreach ($entry in @($Listed)) {
        if ($null -eq $entry) { continue }
        $key = "$($entry.Id).$($entry.Version)".ToLowerInvariant()
        if (-not $byName.ContainsKey($key)) {
            throw "Publish refused: the listing names '$($entry.Id)' '$($entry.Version)' and no such package file is under $Folder. Nothing was pushed."
        }
        $byName[$key]
    })
    if ($resolved.Count -ne $packages.Count) {
        throw "Publish refused: the listing names $($resolved.Count) package(s) but $($packages.Count) package file(s) are under $Folder; the listing and the folder must agree before anything is pushed."
    }
    return $resolved
}

<#
The one nuget call. Answers nuget's OWN exit code, which is the only thing that
says whether the feed took the package: nuget prints its refusal and exits
nonzero, and the publish used to ignore both.

Nuget's output goes where the CALLER's output goes, so the log a pipeline reader
expects stays in the log. Without that, `&` hands nuget's stdout and stderr back
to the assignment in Push-PublishPackage, the returned code joins that array, and
the refusal message prints nuget's whole log where the exit code should be:
"exited with code Pushing Xpand.Extensions.4.261.7.nupkg ... Forbidden ... 810ms 1".

A run that leaves NO exit code is a refusal, not a zero: reading silence as
success is how a publish that never ran reports itself green.
#>
function Invoke-NugetPush {
    param(
        [Parameter(Mandatory)][string]$Path,
        [string]$Source,
        [string]$ApiKey
    )
    & (Get-NugetPath) push $Path -source $Source -ApiKey $ApiKey | Out-Host
    $code = $LASTEXITCODE
    if ($null -eq $code) {
        throw "Publish failed: nuget reported no exit code at all while pushing $Path, so whether the feed took it is unknown. Nothing after it was pushed."
    }
    return [int]$code
}

<#
Pushes the packages in order and stops at the first refusal, naming the package
nuget refused and the version the feed therefore does not carry. Answers how many
were pushed, so the caller can tell a real publish from one that had nothing to
do.
#>
function Push-PublishPackage {
    param(
        [object[]]$Packages,
        [string]$Source,
        [string]$ApiKey
    )
    $pushed = 0
    foreach ($package in @($Packages)) {
        if ($null -eq $package) { continue }
        $code = Invoke-NugetPush -Path $package.FullName -Source $Source -ApiKey $ApiKey
        if ($code -ne 0) {
            throw "Publish failed: nuget exited with code $code while pushing $($package.FullName). Nothing after it was pushed, and the feed does not carry $($package.Id) $($package.Version). Fix the API key, then queue the publish again."
        }
        $pushed++
    }
    return $pushed
}
