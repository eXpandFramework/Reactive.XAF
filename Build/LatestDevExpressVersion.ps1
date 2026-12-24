<#
.SYNOPSIS
Answers the newest stable DevExpress version, whatever profile the caller started with.

.DESCRIPTION
The build used to ask this by calling Get-DevExpressVersion with no argument. That
function reads its feed from the DXFeed environment variable, which only a developer's
profile sets: on an Azure DevOps agent the variable is empty, the module throws
"Parameter Source cannot be empty", and the build job dies seconds after Compile begins
(build 36381, 30 s in).

This file owns the question once, so no caller has to remember where the answer lives.
It reads nuget.org and answers the NEWEST minor, which is what the pipeline's own version
line already asks for. The oldest row is a different answer and a silently wrong one: it
made the master-build Release switch compare 25.1.16.0 against the version being built,
so every master build compiled Debug.

A feed that cannot be read, or that publishes no DevExpress.ExpressApp at all, THROWS
with the feed named in the message. An empty answer must never travel on as an empty
version, because every caller would then build against nothing.
#>

function Get-LatestDevExpressVersion {
    [CmdletBinding()]
    param(
        [string]$Source = "https://api.nuget.org/v3/index.json"
    )

    $rows = @()
    try {
        # Every minor line, not the newest handful: the module stops at three by
        # default, so once a fourth line exists the newest one is missing and
        # the build takes an older DevExpress for the newest.
        $rows = @(Get-XAFLatestMinors -Source $Source -Top ([int]::MaxValue) | Sort-Object)
    }
    catch {
        throw "the newest DevExpress version could not be read from '$Source': $($_.Exception.Message)"
    }

    if ($rows.Count -eq 0) {
        throw "no DevExpress.ExpressApp version was published on '$Source'"
    }

    # A string, not the Version object the module hands back: every caller compares
    # this with -eq against a version string, and a Version object renders as a
    # table the moment anything prints it.
    "$($rows[-1])"
}
