# 警廣即時路況 relay on this office PC (the source answers only Taiwanese addresses; the server cannot fetch it).
# Steps, in order (each one asks: type yes):
#   pwsh -File D:\Sandbox\fleet-trailer-support\relay\Install-PbsRelay.ps1 -Step key        # make the relay SSH key (no passphrase; it can only run the import on the server)
#   ... then put the public key on the server (README: 警廣即時路況) ...
#   pwsh -File ...\Install-PbsRelay.ps1 -Step test       # fetch + send once, show the server's answer
#   pwsh -File ...\Install-PbsRelay.ps1 -Step schedule   # Task Scheduler: every hour at :07, also after the PC wakes up
#   pwsh -File ...\Install-PbsRelay.ps1 -Step status     # read-only: task state and the last log lines
#   pwsh -File ...\Install-PbsRelay.ps1 -Step remove     # delete the scheduled task (the key stays)
param([ValidateSet('key', 'test', 'schedule', 'status', 'remove')][string]$Step = 'status')
$ErrorActionPreference = 'Stop'
$taskName = 'Fleet PBS Relay'
$keyDir = Join-Path $env:USERPROFILE '.ssh\fleet-pbs-relay'
$key = Join-Path $keyDir 'id_ed25519'
$script = Join-Path $PSScriptRoot 'pbs_relay.py'
$pythonw = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python313\pythonw.exe'
$python = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python313\python.exe'
$log = Join-Path $env:LOCALAPPDATA 'FleetPbsRelay\relay.log'

function Confirm-Step($what) {
    $answer = Read-Host "$what Type yes"
    if ($answer -ne 'yes') { throw 'Cancelled.' }
}

switch ($Step) {
    'key' {
        if (Test-Path $key) { Write-Host "Key already exists: $key"; Get-Content "$key.pub"; break }
        Confirm-Step "Create SSH key $key (no passphrase, used only by the hourly relay)?"
        New-Item -ItemType Directory -Force $keyDir | Out-Null
        & "$env:WINDIR\System32\OpenSSH\ssh-keygen.exe" -q -t ed25519 -N '' -C 'fleet-pbs-relay' -f $key
        if ($LASTEXITCODE -ne 0) { throw 'ssh-keygen failed' }
        # only this Windows account may read the private key (OpenSSH refuses keys others can read)
        icacls $key /inheritance:r /grant:r "$($env:USERNAME):(R)" | Out-Null
        Write-Host 'Public key (goes into the server's pbs-relay authorized_keys):'
        Get-Content "$key.pub"
    }
    'test' {
        if (-not (Test-Path $key)) { throw "No key yet: run -Step key first." }
        Confirm-Step 'Fetch the 警廣 feed now and send it to the production server once?'
        & $python -I $script
        if ($LASTEXITCODE -ne 0) { throw "Relay test failed; see $log" }
    }
    'schedule' {
        if (-not (Test-Path $pythonw)) { throw "pythonw.exe not found at $pythonw" }
        Confirm-Step "Register Task Scheduler task '$taskName' (every hour at :07, runs only while you are signed in)?"
        $action = New-ScheduledTaskAction -Execute $pythonw -Argument "-I `"$script`"" -WorkingDirectory $PSScriptRoot
        $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date -Minute 7 -Second 0).AddHours(1) -RepetitionInterval (New-TimeSpan -Hours 1)
        $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
            -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -MultipleInstances IgnoreNew
        $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
        Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
            -Description 'Fleet Center: fetch 警廣即時路況 hourly and send it to the Fleet server (see relay\pbs_relay.py)' -Force | Out-Null
        Write-Host "Registered '$taskName'."
        Get-ScheduledTask -TaskName $taskName | Get-ScheduledTaskInfo | Format-List LastRunTime, LastTaskResult, NextRunTime
    }
    'status' {
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        if ($task) { $task | Get-ScheduledTaskInfo | Format-List LastRunTime, LastTaskResult, NextRunTime } else { Write-Host "No task '$taskName'." }
        if (Test-Path $log) { Get-Content $log -Tail 10 } else { Write-Host 'No log yet.' }
    }
    'remove' {
        Confirm-Step "Delete the scheduled task '$taskName'?"
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
        Write-Host 'Removed. The key stays in place; delete it and the server account to fully undo.'
    }
}
