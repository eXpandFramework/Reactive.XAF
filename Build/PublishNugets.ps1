param(
    $Branch = "lab",
    $sourcesRoot = "$PSScriptRoot\..",
    $apiKey=$env:NugetApiKey,
    $localPackageSource = "$PSScriptRoot\..\bin\Nupkg",
    $AzApoPowerSHellScriptsSecret=$env:AzApoSecret,
    $AzPowerShellScriptsApplicationId=$env:AzPowerShellScriptsApplicationId,
    $AzApoTenantId=$env:AzApoTenantId,
    $PastBuild,
    $criteria = "Xpand.*",
    [switch]$PushToNugetOrg

)
# Get-ChildItem D:\a\1\s\bin\Nupkg -ErrorAction Continue
& "$sourcesRoot\go.ps1" -InstallModules

# A refused push has to be a failed job. The old script left stop-on-error
# commented out and never read nuget's exit code, so on 2026-12-09 every package
# was refused with a 403 and the publish still reported success; the release
# pipeline waiting on that success then published a GitHub release for a version
# nuget.org does not carry. The gate itself lives in PushPackages.ps1, where a
# test can answer a nonzero exit code.
#
# THIS FILE IS ASCII ONLY: `build-script-tests.mjs` fails over any byte outside
# it. Windows PowerShell reads a BOM-less UTF-8 script as ANSI, so a typographic
# dash decodes into a quote and the script dies at parse. Plain words only.
$ErrorActionPreference = "stop"
. "$PSScriptRoot\PushPackages.ps1"
"localPackageSource=$localPackageSource"

"Build_DefinitionName=$env:Build_DefinitionName"
New-Item $sourcesRoot\build\Nuget -ItemType Directory -ErrorAction SilentlyContinue

# The listing is read off the folder. `nuget list` is deprecated and answers a
# warning instead of a list, which the old parse turned into an empty push: the
# `push: invalid arguments` line this pipeline printed before the 403s.
#
# THIS read is the folder gate. An empty folder throws right here, BEFORE the
# publish decision, so a publish with no packages is red on every branch rather
# than deferring over it. There is no second read: this one listing is what the
# decision was made against and what gets pushed.
$localPackages = Get-PublishPackage -Folder $localPackageSource
Write-HostFormatted "local-packages:" -Section
$localPackages

$pArgs = @{
    PackageSource = "Release"
    Filter=$criteria
}

# Which feed this run may push to, and why. The decision answers the FEED as well
# as the action, so the source a run pushes to comes from the same call that
# decided to push; nothing else in this file tests the branch. A Release defers:
# nuget.org caps a key at 30 days and verifies a keyless publish only from GitHub
# Actions or GitLab, so the GitHub workflow publishes it from the release.
$action = Resolve-PublishAction -Branch $Branch -PushToNugetOrg:$PushToNugetOrg
"publishAction=$($action.Action)"
"publishReason=$($action.Reason)"
if ($action.Action -eq 'defer') {
    "pushed: 0 (no push from this pipeline)"
    return
}

if ($action.Feed -eq 'xpand-server') {
    $pArgs.PackageSource="Lab"
    $remotePackageSource=Get-PackageFeed -Xpand
}
else {
    $remotePackageSource=Get-PackageFeed -Nuget
}

$packages =Find-XpandPackage  @pArgs

Write-HostFormatted "remote-packages:" -Section
$packages|Format-Table -AutoSize

# Only the packages the feed is behind on are pushed; the rest stay in the
# folder for the next run. A refusal in the loop throws, so the job is red and
# the release pipeline is never queued on it.
$toPush=@($localPackages| Where-Object {
    $localPackageName = $_.Id
    $localPackageVersion = $_.Version
    "localPackage=$localPackageName, $localPackageVersion"
    $package = $packages | Where-Object { $_.Id -eq $localPackageName }
    "publishedPackage=$package"
    (!$package -or (([version]$package.Version) -lt ([version]$localPackageVersion)))
})
$toPush| ForEach-Object { "Pushing $($_.FullName)" }
$clearCache=$false
if ($toPush.Count -gt 0) {
    $pushed = Push-PublishPackage -Packages $toPush -Source $remotePackageSource -ApiKey $apikey
    "pushed: $pushed"
    $clearCache=$true
}
else {
    "pushed: 0 - the feed already carries every package in $localPackageSource"
}
if ($clearCache){
    Connect-Az $AzApoPowerSHellScriptsSecret $AzPowerShellScriptsApplicationId $AzApoTenantId
    Get-AzWebApp -Name XpandNugetStats|Restart-AzWebApp
    $c=[System.Net.WebClient]::new()
    $c.DownloadString("https://github.com/eXpandFramework/Reactive.XAF")|Out-Null
}
