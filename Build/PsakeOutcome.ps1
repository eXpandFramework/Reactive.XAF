<#
.SYNOPSIS
Fails the run when psake's own outcome says the build failed.

.DESCRIPTION
psake catches a failed task, prints the error, records it in the $psake variable and
returns WITHOUT throwing. go.ps1 called Invoke-Psake and stopped there, so a failed build
exited zero: the Azure DevOps Build step reported success, the pipeline went on to start
twenty-one test jobs against an empty bin, and every one of them failed downloading an
artifact. That artifact message is what surfaced; the real error stayed in the Build log.

Reading the recorded outcome is the whole contract, and it is strict on purpose:
  build_success is $true           -> quiet, the caller carries on
  build_success is anything else   -> throw, carrying psake's own error text
  no recorded outcome at all       -> throw, because an unconfirmed build is not a pass

The last arm is not decoration: it is what catches a psake that never ran, never loaded
its build file, or was replaced by something that does not record a result.
#>

function Assert-PsakeSucceeded {
    [CmdletBinding()]
    param(
        [string]$What = "the build"
    )

    $recorded = Get-Variable -Name psake -ErrorAction SilentlyContinue
    if (-not $recorded) {
        throw "$What ran psake but no outcome was recorded, so a passing build cannot be confirmed"
    }

    if ($recorded.Value.build_success -ne $true) {
        throw "psake reported $What as FAILED: $($recorded.Value.error_message)"
    }
}
