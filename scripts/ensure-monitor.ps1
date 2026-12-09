$ErrorActionPreference = 'Stop'
$listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 18766 -State Listen -ErrorAction SilentlyContinue
if (-not $listener) {
  $env:HR_MONITOR_RECOVERY_ONLY = '1'
  Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File','"X:/demo\HR-Work-Monitor\scripts\watch-monitor.ps1"' -WindowStyle Hidden
}
