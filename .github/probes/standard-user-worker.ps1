param(
    [Parameter(Mandatory)] [string] $Stage,
    [Parameter(Mandatory)] [string] $Scratch,
    [Parameter(Mandatory)] [string] $Workspace,
    [Parameter(Mandatory)] [string] $GitBin,
    [Parameter(Mandatory)] [string] $ExpectedSid
)

$ErrorActionPreference = 'Stop'
$workerLog = Join-Path $Scratch 'worker.log'
$result = 1
try {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BraskitProbeToken {
    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool GetTokenInformation(IntPtr token, int informationClass,
      out int value, int size, out int returned);
}
'@
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $admin = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    [int] $elevated = -1
    [int] $returned = 0
    if (-not [BraskitProbeToken]::GetTokenInformation($identity.Token, 20, [ref]$elevated, 4, [ref]$returned)) {
        throw 'Could not verify the actual worker token elevation.'
    }
    if ($elevated -ne 0 -or $returned -ne 4 -or $identity.User.Value -ne $ExpectedSid -or $principal.IsInRole($admin)) {
        throw 'The worker did not run as the expected non-elevated standard identity.'
    }
    'Verified the expected disposable standard user and TokenElevation=0.' | Set-Content $workerLog
    $profileRoot = Join-Path $Scratch 'profile'
    New-Item -ItemType Directory -Path $profileRoot | Out-Null
    $env:USERPROFILE = $profileRoot
    $env:TEMP = $profileRoot
    $env:TMP = $profileRoot
    $env:APPDATA = $profileRoot
    $env:LOCALAPPDATA = $profileRoot
    $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot;$GitBin"
    $env:BRASKIT_STAGED_WINDOWS = $Stage
    $node = Join-Path $Stage 'resources\runtime\node.exe'
    $tests = Join-Path $Workspace 'tests\e2e'
    $cli = Join-Path $tests 'node_modules\@playwright\test\cli.js'
    Set-Location -LiteralPath $tests
    $ErrorActionPreference = 'Continue'
    & $node $cli test packaged-windows.spec.ts --output (Join-Path $Scratch 'test-results') *> (Join-Path $Scratch 'test.log')
    $result = $LASTEXITCODE
} catch {
    $_.Exception.Message | Add-Content -LiteralPath $workerLog
} finally {
    [string]$result | Set-Content -LiteralPath (Join-Path $Scratch 'result.txt')
}
exit $result
