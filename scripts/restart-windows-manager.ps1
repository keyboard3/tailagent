# Run with powershell.exe -NoProfile -File. Exit 0: verified, 1: refused,
# 2: requested but unverified. A pending restart may still finish later.
[CmdletBinding()]
param([switch]$EnsureRunning, [string]$InstallRoot = (Join-Path $PSScriptRoot '..'))

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $InstallRoot).Path
$dir = Join-Path $root '.local\supervisor'
$stateFile = Join-Path $dir 'state.json'
$local = 'http://127.0.0.1:4327'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
$name = "TailAgent - $sid"
if (!(Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue)) { $name = "MobiDesk Relay - $sid" }
$taskArgs = $null
$workerPath = [regex]::Escape($root) + '(?:\\\.(?:tailagent|mobidesk)-releases\\[0-9a-f]{40})?\\src\\main\.mjs'
$managerPath = [regex]::Escape($root) + '\\scripts\\supervisor\.mjs'
$step = 'setup'
$requested = $false
$mutex = $null
$locked = $false

function Get-RelayTask {
  $task = Get-ScheduledTask -TaskPath '\' -TaskName $name
  $p = $task.Principal
  $a = $task.Actions[0]
  $owner = $p.UserId
  if ($owner -ne $sid) {
    $account = [Security.Principal.NTAccount]::new($owner)
    $owner = $account.Translate([Security.Principal.SecurityIdentifier]).Value
  }
  if ($task.TaskPath -ne '\' -or $task.TaskName -ne $name -or
      $owner -ne $sid -or
      $p.LogonType -notin @('Interactive', '3') -or $p.RunLevel -notin @('Limited', '0') -or
      $task.Settings.MultipleInstances -notin @('IgnoreNew', '2') -or
      $task.Actions.Count -ne 1 -or $a.Execute -ne $node -or $a.WorkingDirectory -ne $root -or
      $a.Arguments -cnotin @('scripts/supervisor.mjs start --standby', 'scripts/supervisor.mjs start --standby --tailscale') -or
      ($taskArgs -and $a.Arguments -cne $taskArgs) -or $task.State -notin @('Ready', 'Running')) {
    throw 'Unexpected task'
  }
  return $task
}

function Get-State {
  if (Test-Path -LiteralPath $stateFile) {
    $s = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    if ($s.instance -notmatch '^[a-f0-9-]{36}$' -or $s.supervisor -notmatch '^[1-9][0-9]*$' -or
        ($null -ne $s.pid -and $s.pid -notmatch '^[1-9][0-9]*$')) { throw 'Invalid state' }
    return $s
  }
}

function Get-Listeners {
  Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 4327
}

function Confirm-Vacant($s) {
  $script:step = 'port-4327'
  if (Get-Listeners) { throw 'Port occupied' }
  # Also catch an orphan before it opens its listener or writes state.json.
  $script:step = 'residual-process'
  foreach ($process in Get-CimInstance Win32_Process -Filter "Name='node.exe'") {
    $line = $process.CommandLine -replace '/', '\'
    $knownPid = $process.ProcessId -in @($s.supervisor, $s.pid)
    if (($knownPid -and (!$line -or $line -match '(?:^|\s)"?(?:\.\\)?(?:scripts\\supervisor|src\\main)\.mjs(?:"|\s|$)')) -or
        $line -match ('(?:^|\s)"?(?:' + $workerPath + '|' + $managerPath + ')(?:"|\s|$)')) {
      throw 'Process present'
    }
  }
}

function Confirm-Instance($s) {
  $current = Get-State
  if ((Get-RelayTask).State -ne 'Running' -or $current.instance -ne $s.instance -or
      $current.supervisor -ne $s.supervisor -or $current.pid -ne $s.pid -or
      $current.phase -ne 'listening' -or $current.intent -or
      (Test-Path -LiteralPath (Join-Path $dir ($s.instance + '.request')))) {
    throw 'Instance changed or busy'
  }
  $listeners = @(Get-Listeners)
  if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1' -or
      $listeners[0].OwningProcess -ne $s.pid) { throw 'Unexpected listener' }
  $manager = Get-CimInstance Win32_Process -Filter "ProcessId=$($s.supervisor)"
  $worker = Get-CimInstance Win32_Process -Filter "ProcessId=$($s.pid)"
  foreach ($process in $manager, $worker) {
    if ($process.ExecutablePath -ne $node -or (Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid).Sid -ne $sid) {
      throw 'Unexpected process'
    }
  }
  # The task may be in a different session from the SSH caller.
  if ($manager.CommandLine.TrimEnd() -ne ('"' + $node + '" ' + $taskArgs) -or
      $worker.ParentProcessId -ne $manager.ProcessId -or $worker.SessionId -ne $manager.SessionId -or
      $worker.CommandLine -notmatch ('"?'+ $workerPath + '"? --supervised(?: --tailscale)?$') -or
      $worker.CommandLine.EndsWith(' --tailscale') -ne $remote) { throw 'Unexpected command' }
}

function Get-InstalledHash([string]$version, [string]$entry) {
  $marker = Join-Path $root '.tailagent-revision'
  if (!(Test-Path -LiteralPath $marker)) { $marker = Join-Path $root '.mobidesk-revision' }
  $base = ''
  if (Test-Path -LiteralPath $marker) { $base = (Get-Content -LiteralPath $marker -Raw).Trim() }
  $pointer = Join-Path $dir 'release.json'
  $current = $base
  if (Test-Path -LiteralPath $pointer) {
    $current = (Get-Content -LiteralPath $pointer -Raw | ConvertFrom-Json).version
  }
  if ($version -cne $current -or ($version -and $version -cnotmatch '^[a-f0-9]{40}$')) {
    throw 'Version mismatch'
  }
  $build = $root
  if ($version -cne $base) {
    $build = Join-Path $root ".tailagent-releases\$version"
    if (!(Test-Path -LiteralPath $build)) { $build = Join-Path $root ".mobidesk-releases\$version" }
    $marker = Join-Path $build '.tailagent-revision'
    if (!(Test-Path -LiteralPath $marker)) { $marker = Join-Path $build '.mobidesk-revision' }
    if ((Get-Content -LiteralPath $marker -Raw).Trim() -cne $version) {
      throw 'Release marker mismatch'
    }
  }
  $dist = Join-Path $build 'dist'
  $index = Get-Content -LiteralPath (Join-Path $dist 'index.html') -Raw -Encoding UTF8
  if (!$index.Contains('src="' + $entry + '"')) { throw 'Entry mismatch' }
  return (Get-FileHash -LiteralPath (Join-Path $dist $entry.TrimStart('/')) -Algorithm SHA256).Hash
}

function Get-Health([string]$origin, [bool]$page) {
  $endpoint = if ($origin -eq $local) { 'local' } else { 'tailnet' }
  $params = @{UseBasicParsing=$true; Headers=@{'X-Mobile-Request'='1'}; MaximumRedirection=0; TimeoutSec=7}
  $script:step = "$endpoint-status"
  $status = Invoke-RestMethod @params -Uri "$origin/api/owner/status"
  $script:step = "$endpoint-maintenance"
  $info = Invoke-RestMethod @params -Uri "$origin/api/owner/maintenance"
  if ($status.host -ne 'Windows' -or $status.mode -notin @('desktop', 'phone') -or
      $status.local -ne ($origin -eq $local) -or $status.changing -ne $false -or
      $status.generation -notmatch '^[a-f0-9-]{36}$' -or $null -eq $status.activeCount -or
      $info.managed -ne $true -or $info.intent -or $info.phase -notin @('idle', 'failed', 'rolled-back') -or
      $info.activeCount -ne $status.activeCount) { throw 'Unhealthy or changing' }
  $status | Add-Member -NotePropertyName version -NotePropertyValue $info.version
  if ($page) {
    $script:step = "$endpoint-page"
    $web = Invoke-WebRequest @params -Uri "$origin/"
    if ($web.StatusCode -ne 200 -or $web.Content -notmatch 'src="(/assets/index-[\w-]+\.js)"') {
      throw 'Invalid page'
    }
    $entry = $Matches[1]
    $script:step = "$endpoint-script"
    $asset = Invoke-WebRequest @params -Uri ($origin + $entry)
    $stream = $asset.RawContentStream
    if ($asset.StatusCode -ne 200 -or !$stream.Length) { throw 'Invalid script' }
    $stream.Position = 0
    $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
    $script:step = "$endpoint-script-integrity"
    if ($hash -ne (Get-InstalledHash $info.version $entry)) { throw 'Script mismatch' }
    $status | Add-Member -NotePropertyName entry -NotePropertyValue $entry
    $status | Add-Member -NotePropertyName hash -NotePropertyValue $hash
  }
  return $status
}

function Confirm-Health($s) {
  Confirm-Instance $s
  $status = Get-Health $local $true
  if ($remote) {
    $script:step = 'tailnet-dns'
    $tail = & "$env:ProgramFiles\Tailscale\tailscale.exe" status --json 2>$null | ConvertFrom-Json
    $dns = $tail.Self.DNSName.TrimEnd('.')
    if ($LASTEXITCODE -ne 0 -or $tail.BackendState -ne 'Running' -or !$tail.Self.Online -or
        $dns -notmatch '^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$') { throw 'Invalid tailnet' }
    $private = Get-Health "https://${dns}:10443" $true
    $script:step = 'endpoint-mismatch'
    if ($private.generation -ne $status.generation -or $private.mode -ne $status.mode -or
        $private.version -ne $status.version -or
        $private.entry -ne $status.entry -or $private.hash -ne $status.hash) { throw 'Endpoints differ' }
  }
  $final = Get-Health $local $false
  $script:step = 'control-or-instance-changed'
  if ($final.generation -ne $status.generation -or $final.version -ne $status.version) { throw 'Control changed' }
  Confirm-Instance $s
  return $final
}

try {
  $step = 'concurrent-operation'
  $mutex = [Threading.Mutex]::new($false, "Global\TailAgent-Restart-$sid")
  $locked = $mutex.WaitOne(0)
  if (!$locked) { throw 'Another operator is running' }
  $step = 'installation'
  $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
  foreach ($file in 'scripts\supervisor.mjs', 'src\main.mjs', 'dist\index.html', 'node_modules\vue\package.json') {
    if (!(Test-Path -LiteralPath (Join-Path $root $file) -PathType Leaf)) { throw 'Incomplete installation' }
  }
  $step = 'task'
  $task = Get-RelayTask
  $taskArgs = $task.Actions[0].Arguments
  $remote = $taskArgs.EndsWith(' --tailscale')
  $before = $null
  $baseline = $null
  $starts = 0
  $previousInstance = $null
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $nextStart = 0
  while ($clock.Elapsed.TotalSeconds -lt 120) {
    $task = Get-RelayTask
    $s = Get-State
    if ($task.State -eq 'Ready') {
      if ($clock.Elapsed.TotalSeconds -ge $nextStart) {
        $step = 'task-exited-or-occupied'
        if ($starts -ge 2) { throw 'Start limit reached' }
        Confirm-Vacant $s
        if ((Get-RelayTask).State -ne 'Ready') { continue }
        $step = 'start-task'
        $requested = $true
        $previousInstance = $s.instance
        Start-ScheduledTask -TaskPath '\' -TaskName $name
        $starts++
        $nextStart = $clock.Elapsed.TotalSeconds + 10
      }
    } elseif ($starts -gt 0 -and (!$s -or $s.instance -eq $previousInstance)) {
      # The scheduler reports Running before the new manager publishes its first state.
      $step = 'waiting-for-new-manager'
    } elseif ($s.phase -eq 'listening' -and !$s.intent) {
      if (!$requested -and !$EnsureRunning) {
        $step = 'busy-or-maintenance'
        Confirm-Instance $s
        $baseline = Get-Health $local $false
        $again = Get-Health $local $false
        $step = 'busy-or-control-changed'
        if ($baseline.activeCount -ne 0 -or $again.activeCount -ne 0 -or $again.version -ne $baseline.version -or
            $again.generation -ne $baseline.generation) { throw 'Busy or control changed' }
        Confirm-Instance $s
        $before = $s
        $step = 'restart-request'
        $requested = $true
        Push-Location -LiteralPath $root
        try { & $node scripts/supervisor.mjs restart --instance $before.instance 2>$null | Out-Null }
        finally { Pop-Location }
        if ($LASTEXITCODE -ne 0) {
          $step = "restart-request-exit-$LASTEXITCODE"
          throw 'Request unconfirmed'
        }
      } elseif (!$before -or $s.pid -ne $before.pid) {
        $step = 'health'
        try { $status = Confirm-Health $s }
        catch {
          if (!$requested) { throw }
          Start-Sleep -Seconds 2
          continue
        }
        $step = 'generation-or-version'
        if ($before -and ($status.generation -eq $baseline.generation -or $status.version -ne $baseline.version)) {
          throw 'Unexpected generation or version'
        }
        $result = 'VERIFIED'
        if ($before -and ($before.instance -ne $s.instance -or $before.supervisor -ne $s.supervisor)) {
          $result = 'RECOVERED manager-changed restart-unconfirmed'
        }
        Write-Output "$result instance=$($s.instance) supervisor=$($s.supervisor) worker=$($s.pid) generation=$($status.generation) tailscale=$remote"
        exit 0
      }
    } else {
      $step = 'busy-or-maintenance'
      $booting = $EnsureRunning -and (!$s -or $s.phase -in @('starting', 'tailnet-preflight', 'backoff', 'restarting'))
      if ((!$requested -and !$booting) -or $s.phase -in @('waiting', 'blocked', 'standby') -or $s.intent -eq 'stop') {
        throw 'Supervisor is not idle'
      }
    }
    Start-Sleep -Seconds 1
  }
  throw 'Verification timed out'
} catch {
  $message = "REFUSED $step"
  $code = 1
  if ($requested) {
    $message = "PENDING $step - request may still complete. Check status before retrying."
    $code = 2
  }
  try {
    [IO.Directory]::CreateDirectory($dir) | Out-Null
    Add-Content -LiteralPath (Join-Path $dir 'restart.log') -Encoding ASCII -Value ((Get-Date -Format o) + ' ' + $message)
  } catch { Write-Warning 'Could not write restart.log' }
  Write-Output $message
  exit $code
} finally {
  if ($locked) { $mutex.ReleaseMutex() }
  if ($mutex) { $mutex.Dispose() }
}
