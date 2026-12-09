#THIS SCRIPT RUNS THE AzDevOps CI/CD pipeline, consider the QuickBuild.ps1 instead.
param(
    
    [string]$packageSources = "https://xpandnugetserver.azurewebsites.net/nuget;https://api.nuget.org/v3/index.json",
    [string]$msbuild = $null,
    [string]$nugetApiKey = $null,
    [string]$dxVersion = "18.2.11",
    [bool]$build = $true,
    [bool]$cleanBin = $true,
    [string]$branch = "lab",
    [switch]$InstallModules,
    [string[]]$taskList = @("Build"),
    [string]$XpandPwshVersion = "1.252.0.6",
    [switch]$CustomVersion,
    [switch]$OnlyXpwsh
)
$ErrorActionPreference = "Stop"

. "$PSScriptRoot\build\PsakeOutcome.ps1"

$m=@([PSCustomObject]@{
    Name    = "XpandPwsh"
    Version = $XpandPwshVersion
})
if (!$OnlyXpwsh){
    $m+=[PSCustomObject]@{
        Name    = "psake"
        Version = "4.9.0"
    }
}

"XpandPwshVersion=$((Get-Module XpandPwsh -ListAvailable).Version)"
if ($InstallModules) {
    $m| ForEach-Object {
        & "$PSScriptRoot\build\Install-Module.ps1" $_
    }
    return
}

Invoke-Psake  "$PSScriptRoot\build\BuildDevExpress.XAF.ps1" -properties @{
    "cleanBin"       = $cleanBin;
    "msbuild"        = $msbuild;
    "nugetApiKey"    = $nugetApiKey;
    "packageSources" = $packageSources;
    "build"          = $build;
    "dxVersion"      = $dxVersion;
    "branch"         = $branch;
    "CustomVersion"  = $CustomVersion;
    "Root"           = $PSScriptRoot;
} -taskList $taskList

Assert-PsakeSucceeded -What "$PSScriptRoot\build\BuildDevExpress.XAF.ps1"
