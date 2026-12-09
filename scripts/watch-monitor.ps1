$ErrorActionPreference = 'Continue'
$root = 'X:/demo\HR-Work-Monitor'
$node = 'X:/Users/demo\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
$log = Join-Path $root 'data\watchdog.log'
$handoff = Join-Path $root 'data\interactive-handoff.flag'
$recoveryOnly = $env:HR_MONITOR_RECOVERY_ONLY -eq '1'
$mutex = [System.Threading.Mutex]::new($false, 'Local\HRWorkMonitorWatchdog')
$held = $mutex.WaitOne(0)
if (-not $held -and -not $recoveryOnly) {
  try {
    $state = Invoke-RestMethod -Uri 'http://127.0.0.1:18766/api/status' -TimeoutSec 3
    if ($state.runtimeMode -eq 'recovery') {
      Set-Content -LiteralPath $handoff -Value 'interactive' -Encoding ascii
      $held = $mutex.WaitOne(45000)
    }
  } catch { Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) interactive handoff failed: $($_.Exception.Message)" }
}
if (-not $held) { $mutex.Dispose(); exit 0 }
try {
  while ($true) {
    try {
      if ($recoveryOnly -and (Test-Path -LiteralPath $handoff)) {
        $state = Invoke-RestMethod -Uri 'http://127.0.0.1:18766/api/status' -TimeoutSec 3
        $listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 18766 -State Listen -ErrorAction SilentlyContinue
        if ($state.runtimeMode -eq 'recovery' -and $listener) {
          $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
          if ($process.ExecutablePath -eq $node -and $process.CommandLine -match 'server/index\.mjs') { Stop-Process -Id $process.ProcessId }
        }
        Remove-Item -LiteralPath $handoff -Force -ErrorAction SilentlyContinue
        Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) handing off recovery to interactive session"
        break
      }
      $listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 18766 -State Listen -ErrorAction SilentlyContinue
      if (-not $listener) {
        Start-Process -FilePath $node -ArgumentList 'server/index.mjs' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $root 'data\server.out.log') -RedirectStandardError (Join-Path $root 'data\server.err.log')
        Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) started monitor"
      }
    } catch {
      Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) start failed: $($_.Exception.Message)"
    }
    Start-Sleep -Seconds 30
  }
} finally {
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
