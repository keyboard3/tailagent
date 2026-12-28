import { win32 as path } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { validWindowsInstance } from './owner-quit.mjs';
import { discoverWindowsDesktop } from './windows-desktop.mjs';

const apps = new Set(['Alma', 'Cursor', 'Visual Studio Code', 'Windsurf', 'Antigravity', 'Windows Terminal']);
let pendingDiscovery;

// The lock adapter already verified the file and removed its own PID. Query
// only those owners and their ancestors, never export paths or command lines.
const inspect = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$local = [Environment]::GetFolderPath('LocalApplicationData')
$programs = [Environment]::GetFolderPath('ProgramFiles')
$names = @{
  'Alma\Alma.exe' = 'Alma'
  'cursor\Cursor.exe' = 'Cursor'
  'Microsoft VS Code\Code.exe' = 'Visual Studio Code'
  'Windsurf\Windsurf.exe' = 'Windsurf'
  'Antigravity\Antigravity.exe' = 'Antigravity'
}
$paths = @{}
foreach ($base in @((Join-Path $local 'Programs'), $programs)) {
  foreach ($name in $names.Keys) { $paths[(Join-Path $base $name)] = $names[$name] }
}
$terminal = '^' + [regex]::Escape($programs) + '\\WindowsApps\\Microsoft\.WindowsTerminal_[^\\]+_8wekyb3d8bbwe\\WindowsTerminal\.exe$'
$rows = @{}
function Read-Process([int]$id) {
  if ($rows.ContainsKey($id)) { return $rows[$id] }
  if ($rows.Count -ge 128) { return }
  $rows[$id] = $null
  try {
    $row = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
    if (!$row -or !$row.CreationDate -or !$row.ExecutablePath) { return }
    $owner = Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid
    if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { return }
    $rows[$id] = $row
    return $row
  } catch { return }
}
function Read-Writer([int]$id) {
  $row = Read-Process $id
  if (!$row) { return }
  $result = @{ pid = $id }
  for ($depth = 0; $depth -lt 12; $depth++) {
    if ($paths.ContainsKey($row.ExecutablePath)) {
      $result.app = $paths[$row.ExecutablePath]
      break
    }
    if ($row.ExecutablePath -match $terminal) {
      $result.app = 'Windows Terminal'
      break
    }
    if (!$row.ParentProcessId) { break }
    $parent = Read-Process $row.ParentProcessId
    if (!$parent -or $parent.SessionId -ne $row.SessionId -or $parent.CreationDate -gt $row.CreationDate) { break }
    if ($depth -eq 0 -and $row.Name -eq 'codex.exe' -and $parent.Name -eq 'ChatGPT.exe' -and
        $session -and $session -eq $parent.SessionId) {
      $app = $null
      try {
        $app = [Diagnostics.Process]::GetProcessById($parent.ProcessId)
        $started = $app.StartTime.ToUniversalTime()
        if (!$app.HasExited -and [Math]::Abs($started.Ticks - $parent.CreationDate.ToUniversalTime().Ticks) -lt 10) {
          $result.instance = "$($sid):$($session):$($parent.ProcessId):$($started.ToFileTimeUtc())"
          $result.generation = "$($parent.ProcessId)/$id/$($row.CreationDate.Ticks)"
        }
      } catch {} finally { if ($app) { $app.Dispose() } }
      break
    }
    $row = $parent
  }
  return $result
}
`;

export async function windowsWriters(pids, instance, run, {
  discover = discoverWindowsDesktop, platform = process.platform, systemRoot = process.env.SystemRoot
} = {}) {
  if (platform !== 'win32' || !/^[a-z]:\\[^\\]/i.test(systemRoot)) {
    throw new Error('Windows process snapshot unavailable');
  }
  if (pids.length > 32 || pids.some(pid => !Number.isSafeInteger(pid) || pid < 1 || pid > 0x7fffffff)) {
    throw new Error('Invalid process list');
  }
  const system = path.join(systemRoot, 'System32');
  const shell = path.join(system, 'WindowsPowerShell', 'v1.0');
  const script = inspect + '\n$writers = @(foreach ($id in @(' + pids.join(',') +
    ')) { Read-Writer $id })\nConvertTo-Json -InputObject $writers -Compress';
  const { stdout, stderr } = await run(path.join(shell, 'powershell.exe'), [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script
  ], {
    windowsHide: true, cwd: system, timeout: 4500, maxBuffer: 32768,
    env: { SystemRoot: systemRoot, PSModulePath: path.join(shell, 'Modules') }
  });
  if (stderr) throw new Error('Windows process snapshot unavailable');
  const rows = JSON.parse(stdout);
  if (!Array.isArray(rows) || rows.length > pids.length) throw new Error('Invalid process snapshot');
  const writers = new Map();
  let generation;
  if (!pendingDiscovery && validWindowsInstance(instance) && rows.some(row => row.instance === instance)) {
    // Reuse the existing package, child identity and cache hash checks.
    // A slower background check must neither delay the retry loop nor queue
    // additional probes. Never reuse an old result for a later snapshot.
    pendingDiscovery = discover().catch(() => null).finally(() => { pendingDiscovery = undefined; });
    const desktop = await Promise.race([pendingDiscovery, delay(2000, null, { ref: false })]);
    if (desktop?.session === 'interactive') generation = desktop.generation.split('/').slice(0, 3).join('/');
  }
  for (const row of rows) {
    if (!pids.includes(row.pid) || writers.has(row.pid)) throw new Error('Invalid process snapshot');
    const confirmed = generation && row.generation === generation && row.instance === instance &&
      generation.split('/')[1] === String(row.pid);
    writers.set(row.pid, confirmed ? { desktop: true } : apps.has(row.app) ? { app: row.app } : {});
  }
  return writers;
}
