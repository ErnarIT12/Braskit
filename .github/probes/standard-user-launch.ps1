$ErrorActionPreference = 'Stop'
$account = 'braskitstdtest'
$task = 'BraskitStandardProbe'
$stage = Join-Path $env:RUNNER_TEMP 'Braskit Desktop'
$scratch = Join-Path $env:RUNNER_TEMP 'braskit-standard-probe'
$workspace = $env:GITHUB_WORKSPACE
$gitBin = Split-Path -Parent (Get-Command git.exe -ErrorAction Stop).Source
$system = Join-Path $env:SystemRoot 'System32'
$hostPath = Join-Path $system 'WindowsPowerShell\v1.0\powershell.exe'
$runner = Join-Path $workspace '.github\probes\standard-user-worker.ps1'
$accountCreated = $false
$taskCreated = $false

try {
    New-Item -ItemType Directory -Path $scratch | Out-Null
    $principal = New-LocalUser -Name $account -NoPassword -Description 'Disposable Braskit CI standard user'
    $accountCreated = $true
    $users = Get-LocalGroup -SID 'S-1-5-32-545'
    if (-not (Get-LocalGroupMember -Group $users | Where-Object { $_.SID -eq $principal.SID })) {
        Add-LocalGroupMember -Group $users -Member $principal
    }
    $sid = $principal.SID.Value

    function Grant-ProbeAccess([string] $path, [string] $permissions) {
        & (Join-Path $system 'icacls.exe') $path /grant ('*{0}:(OI)(CI){1}' -f $sid, $permissions) | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not grant the test identity access to a probe directory.' }
    }

    Grant-ProbeAccess $stage 'RX'
    Grant-ProbeAccess $workspace 'RX'
    Grant-ProbeAccess $scratch 'M'

    $arguments = @(
        '-NoLogo', '-NoProfile', '-NonInteractive', '-File', ('"{0}"' -f $runner),
        '-Stage', ('"{0}"' -f $stage), '-Scratch', ('"{0}"' -f $scratch),
        '-Workspace', ('"{0}"' -f $workspace), '-GitBin', ('"{0}"' -f $gitBin),
        '-ExpectedSid', ('"{0}"' -f $sid)
    ) -join ' '
    $action = New-ScheduledTaskAction -Execute $hostPath -Argument $arguments -WorkingDirectory $scratch
    $runAs = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\$account" -LogonType S4U -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 3)
    Register-ScheduledTask -TaskName $task -Action $action -Principal $runAs -Settings $settings | Out-Null
    $taskCreated = $true
    Start-ScheduledTask -TaskName $task

    $resultFile = Join-Path $scratch 'result.txt'
    $deadline = [DateTime]::UtcNow.AddSeconds(140)
    while (-not (Test-Path -LiteralPath $resultFile) -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Seconds 2
    }

    $identityLog = Join-Path $scratch 'worker.log'
    if (Test-Path -LiteralPath $identityLog) { Get-Content -LiteralPath $identityLog -Tail 20 }
    $testLog = Join-Path $scratch 'test.log'
    if (Test-Path -LiteralPath $testLog) { Get-Content -LiteralPath $testLog -Tail 50 }
    if (-not (Test-Path -LiteralPath $resultFile)) {
        $info = Get-ScheduledTaskInfo -TaskName $task
        throw ('No standard-user worker result; task scheduler status 0x{0:X8}.' -f $info.LastTaskResult)
    }
    if ((Get-Content -LiteralPath $resultFile -Raw).Trim() -ne '0') {
        throw 'The standard-user packaged Electron probe did not pass.'
    }
} finally {
    if ($taskCreated) {
        Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $task -Confirm:$false
    }
    if ($accountCreated) { Remove-LocalUser -Name $account }
}
