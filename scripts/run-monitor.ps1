$ErrorActionPreference = 'Stop'
$root = 'X:/demo\HR-Work-Monitor'
$watcher = Join-Path $root 'scripts\watch-monitor.ps1'
Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',('"' + $watcher + '"') -WorkingDirectory $root -WindowStyle Hidden
