# Run from a trusted TailAgent checkout, using the account that owns the login task.
[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][string]$InstallRoot)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $InstallRoot).Path
$source = Join-Path $root 'src\release-source.mjs'
$dir = Join-Path $root '.local\supervisor'
$runner = Join-Path $PSScriptRoot 'restart-windows-manager.ps1'
$old = "const remote = 'https://github.com/keyboard3/mobidesk-relay.git'"
$new = "const remote = 'https://github.com/keyboard3/tailagent.git'"
$taskName = 'MobiDesk Relay - ' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$task = Get-ScheduledTask -TaskPath '\' -TaskName $taskName
if ($task.Actions.Count -ne 1 -or $task.Actions.WorkingDirectory -ne $root) { throw 'Wrong login task' }
foreach ($path in $root,(Split-Path $source),$source,(Split-Path $dir),$dir) {
  if ((Get-Item -Force -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'Linked installation path. Check the installation manually.'
  }
}
$original = [IO.File]::ReadAllText($source)
if ($original.Contains($new) -and !$original.Contains($old)) {
  Write-Output 'TailAgent source already configured on disk. Check the running manager before updating.'
  return
}
if ([regex]::Matches($original,[regex]::Escape($old)).Count -ne 1 -or
    !$original.Contains('http.followRedirects=false') -or !$original.Contains('http.sslVerify=true')) {
  throw 'Unrecognized update source. Nothing changed.'
}
$hash = (Get-FileHash -LiteralPath $source).Hash
if (!$PSCmdlet.ShouldProcess($root,'Switch the fixed update URL to keyboard3/tailagent and restart the registered manager')) { return }

function Confirm-Running {
  & powershell.exe -NoProfile -NonInteractive -File $runner -InstallRoot $root -EnsureRunning
  if ($LASTEXITCODE) { throw 'Cannot verify the registered task. Check the supervisor logs.' }
}
function Get-ManagerState {
  Get-Content -LiteralPath (Join-Path $dir 'state.json') -Raw | ConvertFrom-Json
}
Confirm-Running
$headers = @{'X-Mobile-Request'='1'}
$api = 'http://127.0.0.1:4327/api/owner'
$state = Get-ManagerState
$status = Invoke-RestMethod "$api/status" -Headers $headers -TimeoutSec 5 -MaximumRedirection 0
if ($state.phase -ne 'listening' -or $state.intent -or $status.changing -or $status.activeCount -ne 0) {
  throw 'Busy. No migration requested.'
}
$headers['X-Owner-Generation'] = $status.generation
foreach ($platform in 'hermes','deepseek') {
  $list = Invoke-RestMethod "$api/platforms/$platform" -Headers $headers -TimeoutSec 10 -MaximumRedirection 0
  if (@($list.rows | Where-Object running).Count) { throw 'Platform task active. No migration requested.' }
}
$node = $task.Actions.Execute
$backup = Join-Path $dir ('source-before-tailagent-' + [guid]::NewGuid() + '.bak')
$temp = $backup + '.mjs'
[IO.File]::WriteAllText($temp,$original.Replace($old,$new),[Text.UTF8Encoding]::new($false))
& $node --check $temp
if ($LASTEXITCODE) { throw 'Invalid update source' }
Push-Location -LiteralPath $root
try {
  if ((Get-ManagerState).instance -ne $state.instance -or (Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Installation changed' }
  & $node scripts/supervisor.mjs stop
  if ($LASTEXITCODE) { throw 'Stop request unconfirmed. Check status before retrying.' }
  $cancelling = $false
  for ($i=0; $i -lt 120; $i++) {
    Start-Sleep -Seconds 1
    $s = Get-ManagerState
    if ($s.instance -ne $state.instance) { throw 'Manager changed. Check status.' }
    if ($s.phase -eq 'waiting' -and $s.intent -eq 'stop' -and !$cancelling) {
      & $node scripts/supervisor.mjs cancel
      $cancelling = $LASTEXITCODE -eq 0
    }
    # A submitted cancellation can lose a race with a successful drain.
    if ($cancelling -and $s.phase -eq 'listening' -and !$s.intent) {
      throw 'Busy. Stop cancelled. Original installation retained.'
    }
    if ($s.phase -eq 'stopped' -and (Get-ScheduledTask -TaskPath '\' -TaskName $taskName).State -eq 'Ready') { break }
  }
  if ($i -ge 120) {
    Confirm-Running
    throw 'Stop unconfirmed. Verify the task before continuing.'
  }
  try {
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Source changed' }
    [IO.File]::Replace($temp,$source,$backup)
    Write-Output "TailAgent source selected. Backup: $backup"
  } finally {
    Confirm-Running
  }
} finally {
  Pop-Location
}
