if ($SkipVersioning){
    return
}

Write-HostFormatted "Reset modified assemblyInfo" -Section
"AssemblyInfoVersion.cs", "/.nuspec" | Get-GitDiff | Restore-GitFile
$labPackages = Get-XpandPackages -PackageType XAFAll -Source Lab
$officialPackages = Get-XpandPackages -PackageType XAFAll -Source Release

$lastOfficialVersion = ($officialPackages | Where-Object { $_.id -eq "Xpand.XAF.Core.All" }).Version
$lastVersion = ($labPackages | Where-Object { $_.id -eq "Xpand.XAF.Core.All" }).Version
if ($lastOfficialVersion -gt $lastVersion){
    $lastVersion=$lastOfficialVersion
}

. "$PSScriptRoot\XafVersion.ps1"
$dxVersion = Get-XafDxVersion "$PSScriptRoot\..\Directory.Packages.props"
$srcVersion=[version](Get-AssemblyInfoVersion "$PSScriptRoot\..\src\Common\AssemblyInfoVersion.cs")
$newVersion = Get-NextXafVersion -DxVersion $dxVersion -LastVersion $lastVersion -SrcVersion $srcVersion -Branch $Branch

if (!$sourcePath) {
    $sourcePath = "$PathToScript\..\src"
}
Set-VsoVariable build.updatebuildnumber "$newVersion-$CustomVersion"
Update-AssemblyInfoVersion $newVersion "$PSScriptRoot\..\src\Common\AssemblyInfoVersion.cs"
"$PSScriptRoot\..\Tools\Xpand.VersionConverter\Xpand.VersionConverter.nuspec","$PSScriptRoot\..\Tools\Xpand.XAF.ModelEditor\Build\Xpand.XAF.ModelEditor.nuspec"|ForEach-Object{
    [xml]$Nuspec=Get-XmlContent $_
    $Nuspec.package.metadata.version=$newVersion
    $Nuspec.Save($_)
}

return
