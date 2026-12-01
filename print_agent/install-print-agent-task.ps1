$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TaskName = "Vova Medcenter Print Agent"
$StartScript = Join-Path $ScriptDir "start-print-agent.ps1"
# If vova-print-agent.exe sits next to this script, autostart runs it (no Python needed).
$ExePath = Join-Path $ScriptDir "vova-print-agent.exe"
$UseExe = Test-Path $ExePath
if ($UseExe) {
    $Action = New-ScheduledTaskAction -Execute $ExePath -WorkingDirectory $ScriptDir
    $StartCommand = $ExePath
} else {
    $Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$StartScript`""
    $StartCommand = $StartScript
}
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

try {
    Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Force | Out-Null
    Write-Host "Installed scheduled task: $TaskName"
    Write-Host "Start it now from Task Scheduler or run: $StartCommand"
}
catch {
    $StartupDir = [Environment]::GetFolderPath("Startup")
    if (-not (Test-Path $StartupDir)) {
        New-Item -ItemType Directory -Path $StartupDir -Force | Out-Null
    }

    $ShortcutPath = Join-Path $StartupDir "$TaskName.lnk"
    $Shell = New-Object -ComObject WScript.Shell
    $Shortcut = $Shell.CreateShortcut($ShortcutPath)
    if ($UseExe) {
        $Shortcut.TargetPath = $ExePath
    } else {
        $Shortcut.TargetPath = "powershell.exe"
        $Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$StartScript`""
    }
    $Shortcut.WorkingDirectory = $ScriptDir
    $Shortcut.WindowStyle = 7
    $Shortcut.Save()

    Write-Host "Could not install scheduled task: $($_.Exception.Message)"
    Write-Host "Installed Startup shortcut: $ShortcutPath"
}
