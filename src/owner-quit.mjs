const windowsInstance = /^S-1-[0-9]+(?:-[0-9]+)+:[1-9][0-9]*:[1-9][0-9]*:[1-9][0-9]*$/;
const macInstance = /^[0-9]+:[1-9][0-9]*:[1-9][0-9]*(?:\.[0-9]+)?$/;

export const validWindowsInstance = value => typeof value === 'string' && windowsInstance.test(value);
export const validMacInstance = value => typeof value === 'string' && macInstance.test(value);
export const macBundleIdentifiers = Object.freeze(['com.openai.codex', 'com.openai.chat']);

// Both operations use the same process selection. A same-user app left over
// from an update, another session, or a helper by itself blocks takeover.
export const windowsDesktopProbe = String.raw`
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$currentSession = [Diagnostics.Process]::GetCurrentProcess().SessionId
if (!$sid) { throw 'Unverified Windows identity' }
$packageRoot = [regex]::Escape((Split-Path $package.InstallLocation -Parent))
$oldDesktop = '^' + $packageRoot + '\\OpenAI\.Codex_[^\\]+_2p2nqsd0c76g0\\app\\ChatGPT\.exe$'
$running = $false
$ambiguous = !$currentSession -or ![Environment]::UserInteractive
$mains = @()
$helpers = @()
function Test-DesktopOwner($row) {
  # Match the live process to the CIM sample before using its account.
  # Only a positive SID match can skip GetOwnerSid. Quit always uses CIM.
  if ($inspectOnly -and $row.CreationDate) {
    $proc = $null
    try {
      $proc = Get-Process -Id $row.ProcessId -IncludeUserName -ErrorAction Stop
      $delta = $proc.StartTime.ToUniversalTime().Ticks - $row.CreationDate.ToUniversalTime().Ticks
      if ($delta -lt 0 -or $delta -ge 10 -or $proc.SessionId -ne $row.SessionId -or $proc.HasExited) {
        throw 'Desktop changed during inspection'
      }
      $account = [Security.Principal.NTAccount]::new($proc.UserName)
      if ($account.Translate([Security.Principal.SecurityIdentifier]).Value -eq $sid) { return $true }
    } catch {
      if ($null -ne $proc) { throw }
      # IncludeUserName is unavailable without elevation.
    } finally { if ($null -ne $proc) { $proc.Dispose() } }
  }
  $owner = Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid
  if ($owner.ReturnValue -ne 0 -or !$owner.Sid) { throw 'Unverified process owner' }
  return $owner.Sid -eq $sid
}
foreach ($row in @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'")) {
  if ($row.ExecutablePath -and $row.ExecutablePath -ne $desktop -and $row.ExecutablePath -notmatch $oldDesktop) {
    continue
  }
  # A known worker in this package and session cannot be a quit target.
  if ($row.ExecutablePath -eq $desktop -and $row.SessionId -eq $currentSession -and
      $row.CommandLine -match '(?:^|\s)--type=(?:renderer|utility|gpu-process|crashpad-handler)(?:\s|$)') {
    $helpers += $row
    continue
  }
  if (!(Test-DesktopOwner $row)) { continue }
  $running = $true
  if ($row.ExecutablePath -ne $desktop -or $row.SessionId -ne $currentSession -or !$row.CommandLine) {
    $ambiguous = $true
    continue
  }
  if ($row.CommandLine -match '(?:^|\s)"?--type(?:[=\s"]|$)') {
    $ambiguous = $true
    continue
  }
  $mains += $row
}
if (!$running) {
  foreach ($helper in $helpers) {
    if (Test-DesktopOwner $helper) { $running = $true; break }
  }
}
function Get-VerifiedDesktopInstance($row, $app) {
  # Retain the process handle throughout the request so its PID cannot be reused.
  if ($app.Handle -eq [IntPtr]::Zero -or $app.HasExited -or $app.SessionId -ne $currentSession -or
      $app.MainModule.FileName -ne $desktop -or !$row.CreationDate) {
    throw 'Unverified desktop instance'
  }
  $started = $app.StartTime.ToUniversalTime()
  if ([Math]::Abs($started.Ticks - $row.CreationDate.ToUniversalTime().Ticks) -ge 10) {
    throw 'Unverified desktop creation time'
  }
  return "$($sid):$($currentSession):$($app.Id):$($started.ToFileTimeUtc())"
}
`;

export const windowsInspection = '$inspectOnly = $true\n' + windowsDesktopProbe + String.raw`
$instance = $null
if (!$ambiguous -and $mains.Count -eq 1) {
  $app = [Diagnostics.Process]::GetProcessById($mains[0].ProcessId)
  try { $instance = Get-VerifiedDesktopInstance $mains[0] $app }
  finally { $app.Dispose() }
}
@{running=$running; executable=$executable; instance=$instance} | ConvertTo-Json -Compress
`;

export function windowsQuitScript(info, trayQuit = '') {
  const encode = value => Buffer.from(value, 'utf8').toString('base64');
  const stamps=(info.witnesses??[]).map(w=>({path:w.path,size:w.size,
    filetime:String(BigInt(w.modified)/100n+116444736000000000n)}));
  return '$inspectOnly = $false\n' + windowsDesktopProbe + `
$stamps = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(JSON.stringify(stamps))}')) | ConvertFrom-Json
function Test-RelayActivityUnchanged {
  foreach($stamp in $stamps){
    $entry = Get-Item -LiteralPath $stamp.path -Force -ErrorAction Stop
    if ($entry.LastWriteTimeUtc.ToFileTimeUtc() -ne [long]$stamp.filetime -or
      ($null -ne $stamp.size -and $entry.Length -ne [long]$stamp.size)) {return $false}
  }
  return $true
}
$expectedExecutable = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(info.executable)}'))
$expectedInstance = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(info.instance)}'))
if ($ambiguous -or $mains.Count -ne 1 -or $executable -cne $expectedExecutable) { return 'unverified' }
$app = [Diagnostics.Process]::GetProcessById($mains[0].ProcessId)
try {
  $instance = Get-VerifiedDesktopInstance $mains[0] $app
  if ($instance -cne $expectedInstance -or $app.HasExited) { return 'unverified' }
  ${trayQuit}
  if ($app.HasExited -or !(Test-RelayActivityUnchanged)) { return 'changed' }
  if ($app.CloseMainWindow()) { return 'window-close-requested' }
  return 'no-window'
} finally { $app.Dispose() }
`;
}

// AppKit selects an application in this GUI login session. The retained
// NSRunningApplication object receives a normal quit request without
// activating, launching, or force-terminating any process.
const macAppQuery = String.raw`
ObjC.import('AppKit');
function run(argv) {
  const [operation, user, pid, bundlePath, executablePath, expected] = argv;
  const guiUid = $.NSFileManager.defaultManager.attributesOfItemAtPathError('/dev/console', null)
    .objectForKey($.NSFileOwnerAccountID).integerValue;
  if (String(guiUid) !== user) return 'unverified';
  const apps = $.NSWorkspace.sharedWorkspace.runningApplications;
  let target = null;
  for (let index = 0; index < apps.count; index++) {
    const app = apps.objectAtIndex(index);
    if (!${JSON.stringify(macBundleIdentifiers)}.includes(ObjC.unwrap(app.bundleIdentifier))) continue;
    if (target || String(app.processIdentifier) !== pid || app.terminated ||
        ObjC.unwrap(app.bundleURL.path) !== bundlePath ||
        ObjC.unwrap(app.executableURL.path) !== executablePath) return 'unverified';
    target = app;
  }
  if (!target) return 'unverified';
  const launch = Number(target.launchDate.timeIntervalSince1970);
  if (!Number.isFinite(launch) || launch <= 0) return 'unverified';
  const instance = user + ':' + pid + ':' + launch;
  if (operation === 'inspect') return instance;
  if (operation !== 'quit' || expected !== instance || target.terminated) return 'unverified';
  return target.terminate ? 'quit-requested' : 'unverified';
}
`;

async function macDesktopCommand(command, operation, uid, pid, bundlePath, executablePath, expected = '') {
  if ((await command('/bin/launchctl', ['managername'])).trim() !== 'Aqua') return 'unverified';
  return (await command('/usr/bin/osascript', [
    '-l', 'JavaScript', '-e', macAppQuery, operation, String(uid), String(pid), bundlePath, executablePath, expected
  ])).trim();
}

export async function inspectMacInstance(command, uid, pid, bundlePath, executablePath) {
  const result = await macDesktopCommand(command, 'inspect', uid, pid, bundlePath, executablePath);
  return validMacInstance(result) && result.startsWith(uid + ':' + pid + ':') ? result : null;
}

export async function requestMacQuit(command, instance, uid, bundlePath, executablePath) {
  const pid = instance.split(':')[1];
  return await macDesktopCommand(command, 'quit', uid, pid, bundlePath, executablePath, instance) === 'quit-requested';
}
