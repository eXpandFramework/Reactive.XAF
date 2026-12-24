<#
.SYNOPSIS
Answers the Reactive.XAF version for this build from the DevExpress version the tree pins.

.DESCRIPTION
The Reactive.XAF version follows the DevExpress minor the tree compiles against:
4, then the DevExpress major and minor as one number (26.2 -> 4.262). On a
repeat build on the same minor the Lab channel bumps the revision and the
Release channel the build number; a last published version on a newer minor
keeps counting up rather than going backwards. A version file that already
carries a higher version wins, so a hand-set version is never lowered. Pins
that are missing, empty or mixed stop the step with the pins file named.
#>

function Get-XafDxVersion {
    [CmdletBinding()]
    param(
        [parameter(Mandatory)]
        [string]$PropsPath
    )

    if (!(Test-Path -LiteralPath $PropsPath)) {
        throw "the DevExpress version cannot be read: '$PropsPath' does not exist"
    }
    [xml]$props = Get-Content -LiteralPath $PropsPath -Raw
    $versions = @($props.Project.ItemGroup.PackageVersion |
        Where-Object { $_.Include -like "DevExpress.*" } |
        ForEach-Object { $_.Version } |
        Sort-Object -Unique)
    if ($versions.Count -eq 0) {
        throw "no DevExpress.* pin was found in '$PropsPath' to take the Reactive.XAF version from"
    }
    if ($versions.Count -gt 1) {
        throw "'$PropsPath' pins $($versions.Count) DevExpress versions ($($versions -join ', ')): the Reactive.XAF version follows one"
    }
    "$($versions[0])"
}

function Get-NextXafVersion {
    [CmdletBinding()]
    param(
        [parameter(Mandatory)]
        [string]$DxVersion,
        $LastVersion,
        $SrcVersion,
        [string]$Branch = "lab"
    )

    if ($DxVersion -notmatch '^(\d+)\.(\d+)(\.|$)') {
        throw "the DevExpress version '$DxVersion' cannot be followed: the Reactive.XAF version is 4, then its major and minor"
    }
    $prefix = "4.$($Matches[1])$($Matches[2])"
    $newVersion = [version]"$prefix.0.0"

    [version]$last = $null
    if ($LastVersion -and [version]::TryParse("$LastVersion", [ref]$last) -and $last -ge $newVersion) {
        if ($Branch -eq "master") {
            $newVersion = Update-Version $last -Build
        }
        else {
            $newVersion = Update-Version $last -Revision
        }
    }

    [version]$src = $null
    if ($SrcVersion -and [version]::TryParse("$SrcVersion", [ref]$src) -and $src -gt $newVersion) {
        $newVersion = $src
    }
    $newVersion
}
