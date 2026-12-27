import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {checkWorker} from './windows-check-worker.mjs';
import {win32 as path} from 'node:path';

// Hash both binaries afresh with independent streams for each full inspection.
const compare=String.raw`
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Security.Cryptography;
using System.Threading.Tasks;
public static class RelayBinaryCheck {
  private static string Digest(string path) {
    using (var file = File.OpenRead(path))
    using (var hash = new SHA256Cng())
      return BitConverter.ToString(hash.ComputeHash(file)).Replace("-", "");
  }
  public static string Match(string bundle, string current) {
    var a = Task.Run(() => Digest(bundle));
    var b = Task.Run(() => Digest(current));
    Task.WaitAll(a, b);
    return a.Result == b.Result ? a.Result : "";
  }
}
'@
`;

// Static PowerShell only. Keep command lines, SIDs and certificate details out of the report.
const inspect = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Stop-Check($reason) { throw "check-$reason" }
function Test-Owner($row) {
  # IncludeUserName requires elevated PowerShell. Preserve CIM on other hosts.
  try {
    $proc=Get-Process -Id $row.ProcessId -IncludeUserName -ErrorAction Stop
    $delta=$proc.StartTime.Ticks-$row.CreationDate.Ticks
    if ($delta -lt 0 -or $delta -ge 10 -or $proc.SessionId -ne $row.SessionId) { return $false }
    $account=[Security.Principal.NTAccount]::new($proc.UserName)
    return $account.Translate([Security.Principal.SecurityIdentifier]).Value -eq $me
  } catch {
    return (Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid).Sid -eq $me
  } finally { if ($null -ne $proc) { $proc.Dispose() } }
}
$pkg = @(Get-AppxPackage -Name OpenAI.Codex)
if ($pkg.Count -ne 1) { Stop-Check 'package' }
$pkg = $pkg[0]
if ($pkg.PackageFamilyName -ne 'OpenAI.Codex_2p2nqsd0c76g0' -or
    $pkg.SignatureKind -ne 'Store' -or $pkg.Status -ne 'Ok' -or $pkg.IsDevelopmentMode) {
  Stop-Check 'package'
}
$homeDir = [Environment]::GetFolderPath('UserProfile')
$local = [Environment]::GetFolderPath('LocalApplicationData')
if (!$homeDir -or $env:USERPROFILE -ne $homeDir -or $env:LOCALAPPDATA -ne $local -or
    $env:CODEX_HOME -or [Environment]::GetEnvironmentVariable('CODEX_HOME','User') -or
    [Environment]::GetEnvironmentVariable('CODEX_HOME','Machine')) { Stop-Check 'home' }
$desktop = Join-Path $pkg.InstallLocation 'app\ChatGPT.exe'
$bundle = Join-Path $pkg.InstallLocation 'app\resources\codex.exe'
$cache = [regex]::Escape((Join-Path $local 'OpenAI\Codex\bin\'))
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$all = @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='codex.exe'")
$parents = @($all | Where-Object {
  $_.ExecutablePath -eq $desktop -and $_.CommandLine -and $_.CommandLine -notmatch '--type=' -and
  ($session -eq 0 -or $_.SessionId -eq $session)
})
if (!$parents.Count) { Stop-Check 'not-running' }
if ($parents.Count -ne 1) { Stop-Check 'ambiguous' }
$parent = $parents[0]
$children = @($all | Where-Object {
  $_.ParentProcessId -eq $parent.ProcessId -and $_.Name -eq 'codex.exe' -and
  $_.CommandLine -match '(?:^|\s)"?app-server"?(?:\s|$)'
})
if (!$children.Count) { Stop-Check 'not-running' }
if ($children.Count -ne 1) { Stop-Check 'ambiguous' }
$child = $children[0]
if (!$parent.SessionId -or $child.SessionId -ne $parent.SessionId -or
    $child.CreationDate -lt $parent.CreationDate -or
    !(Test-Owner $child) -or !(Test-Owner $parent)) { Stop-Check 'identity' }
if ($child.CommandLine -match '--listen|codex_home|--profile') { Stop-Check 'options' }
if ($child.ExecutablePath -ne $bundle -and $child.ExecutablePath -notmatch ('^'+$cache+'[a-f0-9]{16}\\codex\.exe$')) {
  Stop-Check 'source'
}
$hash = [RelayBinaryCheck]::Match($bundle,$child.ExecutablePath)
if (!$hash) {
  Stop-Check 'source'
}
@{
  desktopVersion = [string]$pkg.Version
  session = $session
  desktopSession = $parent.SessionId
  generation = "$($parent.ProcessId)/$($child.ProcessId)/$($child.CreationDate.Ticks)/$hash"
  executable = $bundle
  home = $homeDir
} | ConvertTo-Json -Compress
`;

export function checkedDesktop(snapshot) {
  if (snapshot?.reason) throw Object.assign(new Error(), {code:snapshot.reason});
  const {home, executable, desktopVersion, session, desktopSession, generation} = snapshot;
  if (!/^\d+(\.\d+){3}$/.test(desktopVersion) || !/^\d+\/\d+\/\d+\/[A-F0-9]{64}$/.test(generation) ||
      !/^[a-z]:\\/i.test(home) || !/^[a-z]:\\.+\\app\\resources\\codex\.exe$/i.test(executable) ||
      !Number.isSafeInteger(desktopSession) || desktopSession <= 0 ||
      (session !== 0 && session !== desktopSession)) {
    throw Object.assign(new Error(), {code:'identity'});
  }
  // Run the byte-identical Store binary, never the writable cache or a PATH shim.
  return {home, executable, desktopVersion, generation, session:session === 0 ? 'session-zero' : 'interactive'};
}

// Keep only the interpreter warm. Reopen both process handles for every check.
// CIM truncates the creation time to microseconds (ten .NET ticks).
const verifyScript=String.raw`
$ErrorActionPreference='Stop'
$session=[Diagnostics.Process]::GetCurrentProcess().SessionId
while ($null -ne ($line=[Console]::ReadLine())) {
  $p=$c=$null
  $answer='changed'
  try {
    if ($line -cmatch '^([0-9]+)/([0-9]+)/([0-9]+)$') {
      $p=[Diagnostics.Process]::GetProcessById([int]$Matches[1])
      $c=[Diagnostics.Process]::GetProcessById([int]$Matches[2])
      $delta=$c.StartTime.Ticks-[long]$Matches[3]
      if ($session -and $p.SessionId -eq $session -and $c.SessionId -eq $session -and
          $p.StartTime -le $c.StartTime -and $delta -ge 0 -and $delta -lt 10) { $answer='ok' }
    }
  } catch { $answer='changed' }
  finally {
    if ($null -ne $p) { $p.Dispose() }
    if ($null -ne $c) { $c.Dispose() }
  }
  [Console]::WriteLine($answer)
}
`;

// A verifier belongs to one serialized connection. Never reuse a response
// after timeout, unexpected output or process exit.
export function createDesktopVerifier() {
  let worker;
  function start() {
    const system=path.join(process.env.SystemRoot,'System32');
    const shell=path.join(system,'WindowsPowerShell','v1.0');
    const child=spawn(path.join(shell,'powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-Command',verifyScript],{
        windowsHide:true,cwd:system,stdio:['pipe','pipe','ignore'],
        env:{SystemRoot:process.env.SystemRoot,PSModulePath:path.join(shell,'Modules')}
      });
    let pending, timer, stopped=false;
    function finish(ok) {
      clearTimeout(timer);
      const resolve=pending;
      pending=undefined;
      resolve?.(ok);
    }
    function stop() {
      if (stopped) return;
      stopped=true;
      if (worker?.stop===stop) worker=undefined;
      finish(false);
      child.stdin.destroy();
      child.kill();
    }
    for (const io of [child,child.stdin,child.stdout]) io.on('error',stop);
    child.once('exit',stop);
    createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
      if (!pending || !['ok','changed'].includes(line)) return stop();
      finish(line==='ok');
    });
    return {stop,verify(line) {
      if (pending || stopped) return false;
      return new Promise(resolve=>{
        pending=resolve;
        timer=setTimeout(stop,5000);
        child.stdin.write(line+'\n');
      });
    }};
  }
  return {
    warm() { if (process.platform==='win32') worker??=start(); },
    async current(desktop) {
      if (process.platform!=='win32' || desktop.session!=='interactive') return false;
      const match=/^(\d+\/\d+\/\d+)\/[A-F0-9]{64}$/.exec(desktop.generation);
      if (!match) return false;
      worker??=start();
      return worker.verify(match[1]);
    },
    close() { worker?.stop(); }
  };
}

export async function sameWindowsDesktop(desktop) {
  const verifier=createDesktopVerifier();
  try { return await verifier.current(desktop); }
  finally { verifier.close(); }
}

const inspectDesktop=checkWorker(compare,`
try {
  ${inspect}
} catch {
  if ($_.Exception.Message -cmatch '^check-([a-z-]+)$') {
    @{reason=$Matches[1]} | ConvertTo-Json -Compress
  } else { throw }
}`,{desktop:true});

export async function discoverWindowsDesktop() {
  if (process.platform !== 'win32') throw new Error('Windows only');
  return checkedDesktop(await inspectDesktop({}));
}
