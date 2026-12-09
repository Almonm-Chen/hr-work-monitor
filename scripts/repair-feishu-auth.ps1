param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$cli = Join-Path $env:USERPROFILE '.local\bin\lark-cli.ps1'
$appId = 'cli_demo342d1a9fca40'
function Read-AuthState {
  $lines = & $cli auth status --json --verify
  if ($LASTEXITCODE -ne 0) { throw 'Authorization check failed.' }
  return (($lines -join "`n") | ConvertFrom-Json)
}
Write-Host '[1/5] Checking Feishu credentials...'
$state = Read-AuthState
if ($CheckOnly) {
  [pscustomobject]@{appId=$state.appId;bot=$state.identities.bot.status;user=$state.identities.user.status;token=$state.identities.user.tokenStatus} | Format-List
  exit 0
}
if ($state.identities.bot.status -ne 'ready') {
  Write-Host '[2/5] App credentials need repair.'
  Write-Host "Open Feishu developer console and copy ONLY App Secret for $appId."
  $secure = Read-Host 'App Secret (hidden input)' -AsSecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer).Trim()
    if ($plain -notmatch '^[A-Za-z0-9_-]{16,128}$') { throw 'Invalid secret format: paste only the secret value, without labels or quotes.' }
    $plain | & $cli config init --app-id $appId --app-secret-stdin --brand feishu
    if ($LASTEXITCODE -ne 0) { throw 'App configuration failed.' }
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    Remove-Variable plain,secure -ErrorAction SilentlyContinue
  }
  Write-Host '[3/5] Verifying App Secret with Feishu...'
  $state = Read-AuthState
  if ($state.identities.bot.status -ne 'ready') { throw 'The app secret did not pass Feishu verification. Check the App ID and App Secret belong to the same app.' }
}
if ($state.identities.user.status -ne 'ready' -or $state.identities.user.tokenStatus -ne 'valid') {
  Write-Host '[4/5] Waiting for Feishu browser authorization. Follow the link printed below.'
  & $cli auth login --scope 'im:chat:read im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user im:message:readonly'
  if ($LASTEXITCODE -ne 0) { throw 'User authorization failed.' }
}
$state = Read-AuthState
if ($state.identities.user.status -ne 'ready') { throw 'User identity is still unavailable.' }
$base = 'http://127.0.0.1:18766'
Write-Host '[5/5] Checking the running monitor and starting catch-up...'
$session = Invoke-RestMethod "$base/api/bootstrap" -TimeoutSec 10
$headers = @{'X-Monitor-Token'=$session.token}
$monitor = Invoke-RestMethod "$base/api/diagnostics/lark" -Method Post -Headers $headers -ContentType 'application/json' -Body '{}' -TimeoutSec 40
if ($monitor.userStatus -ne 'ready' -or $monitor.botStatus -ne 'ready') { throw 'Local authorization is valid, but monitor credentials differ. Stop here and report this result.' }
Invoke-RestMethod "$base/api/sync" -Method Post -Headers $headers -ContentType 'application/json' -Body '{}' -TimeoutSec 10 | Out-Null
Write-Host 'Monitor authorization verified. Message catch-up has started.' -ForegroundColor Green
