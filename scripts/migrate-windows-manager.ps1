# One-time migration of a console-based Windows Relay. Run in a dedicated
# PowerShell process. A normal launch is read-only unless -WhenIdle is supplied.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$LegacyPid,
  [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$ServePid,
  [switch]$WhenIdle
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$dir=Join-Path $root '.local\supervisor'
$stateFile=Join-Path $dir 'state.json'
$marker=Join-Path $root '.tailagent-revision'
if(!(Test-Path -LiteralPath $marker)){$marker=Join-Path $root '.mobidesk-revision'}
$revision=(Get-Content -LiteralPath $marker -Raw).Trim()
if($revision -notmatch '^[0-9a-f]{40}$'){throw 'Missing installed revision'}
$origin='http://127.0.0.1:4327'
$headers=@{'X-Mobile-Request'='1'}
function Get-RelayStatus {
  $s=Invoke-RestMethod -Uri "$origin/api/owner/status" -UseBasicParsing -Headers $headers -MaximumRedirection 0 -TimeoutSec 6
  if($s.local -ne $true -or $s.host -ne 'Windows' -or $s.mode -notin @('phone','desktop') -or
      !$s.generation -or $null -eq $s.activeCount -or $s.changing -ne $false){throw 'Unverified or transitioning owner'}
  return $s
}
function Get-ManagerState {
  Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
}
function Write-ProgressState([string]$phase) {
  if($WhenIdle){Add-Content -LiteralPath (Join-Path $dir 'migration.log') -Encoding UTF8 -Value ((Get-Date -Format o)+' '+$phase)}
  Write-Output $phase
}
$initial=Get-ManagerState
$node=(Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
$exe=Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
$legacy=Get-Process -Id $LegacyPid
$route=Get-Process -Id $ServePid
$manager=Get-Process -Id $initial.supervisor
# Retain native handles so a recycled PID cannot satisfy subsequent checks.
foreach($p in $legacy,$route,$manager){
  if(!$p.Handle -or $p.SessionId -ne (Get-Process -Id $PID).SessionId){throw 'Wrong logon session'}
}
function Confirm-RelayInstance {
  $s=Get-ManagerState
  if($s.phase -ne 'standby' -or $s.instance -ne $initial.instance -or $s.supervisor -ne $manager.Id -or
    $manager.HasExited -or $legacy.HasExited -or $route.HasExited){throw 'Standby manager or original process changed'}
  $listeners=@(Get-NetTCPConnection -State Listen -LocalPort 4327)
  if($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1' -or $listeners[0].OwningProcess -ne $LegacyPid){throw 'Unexpected listener'}
  $a=Get-CimInstance Win32_Process -Filter "ProcessId=$LegacyPid"
  $b=Get-CimInstance Win32_Process -Filter "ProcessId=$ServePid"
  $c=Get-CimInstance Win32_Process -Filter "ProcessId=$($manager.Id)"
  if($a.ExecutablePath -ne $node -or $a.CommandLine.TrimEnd() -ne ('"'+$node+'" src/main.mjs --tailscale') -or
     $b.ParentProcessId -ne $LegacyPid -or $b.ExecutablePath -ne $exe -or
     $b.CommandLine.TrimEnd() -ne ('"'+$exe+'" serve --https=10443 http://127.0.0.1:4327') -or
     $c.ExecutablePath -ne $node -or $c.CommandLine.TrimEnd() -ne ('"'+$node+'" scripts/supervisor.mjs start --standby --tailscale')){
    throw 'Unexpected Relay, Serve or manager command'
  }
  if((Get-Content -LiteralPath $marker -Raw).Trim() -ne $revision){throw 'Deployment changed'}
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TailAgentConsole {
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint id);
  [DllImport("kernel32.dll")] static extern uint GetConsoleProcessList([Out] uint[] ids, uint size);
  [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
  [DllImport("kernel32.dll")] static extern bool GenerateConsoleCtrlEvent(uint kind, uint group);
  public static void Check(uint relay, uint serve, uint self, bool signal) {
    FreeConsole();
    if(!AttachConsole(relay)) throw new Exception("No private console");
    try {
      var ids=new uint[3];
      if(GetConsoleProcessList(ids,3)!=3 || Array.IndexOf(ids,relay)<0 ||
         Array.IndexOf(ids,serve)<0 || Array.IndexOf(ids,self)<0) throw new Exception("Shared console");
      if(signal) {
        if(!SetConsoleCtrlHandler(IntPtr.Zero,true) || !GenerateConsoleCtrlEvent(0,0))
          throw new Exception("Could not request normal shutdown");
        System.Threading.Thread.Sleep(500);
      }
    } finally { FreeConsole(); }
  }
}
'@
function Confirm-IdleState($expected) {
  $s=Get-RelayStatus
  if($s.generation -ne $expected.generation -or $s.mode -ne $expected.mode -or $s.activeCount -ne 0){throw 'Owner changed or busy'}
}
try {
  Confirm-RelayInstance
  [TailAgentConsole]::Check($LegacyPid,$ServePid,$PID,$false)
  $start=Get-RelayStatus
  if(!$WhenIdle){Write-Output "Ready for migration check: mode=$($start.mode) active=$($start.activeCount)";return}
  Write-ProgressState 'waiting'
  $end=[DateTime]::UtcNow.AddMinutes(30)
  $idle=0
  while($idle -lt 5){
    Start-Sleep -Seconds 3
    if([DateTime]::UtcNow -ge $end){throw 'Idle deadline exceeded'}
    $status=Get-RelayStatus
    if($status.generation -ne $start.generation -or $status.mode -ne $start.mode){throw 'Owner changed'}
    if($status.activeCount -eq 0){$idle++}else{$idle=0}
  }
  Confirm-RelayInstance
  [TailAgentConsole]::Check($LegacyPid,$ServePid,$PID,$false)
  Confirm-IdleState $start
  if($start.mode -eq 'phone'){
    Write-ProgressState 'requesting-handoff'
    $body=@{generation=$start.generation;reopen=$true}|ConvertTo-Json -Compress
    $released=Invoke-RestMethod -Method Post -Uri "$origin/api/owner/release" -UseBasicParsing -ContentType 'application/json' -Body $body -TimeoutSec 65 -MaximumRedirection 0 -Headers @{'X-Mobile-Request'='1';Origin=$origin}
    if($released.mode -ne 'desktop'){throw 'Handoff rejected'}
  }
  $desktop=Get-RelayStatus
  if($desktop.mode -ne 'desktop' -or ($start.mode -eq 'phone' -and $desktop.generation -eq $start.generation) -or
     ($start.mode -eq 'desktop' -and $desktop.generation -ne $start.generation)){throw 'Unexpected control state'}
  Confirm-RelayInstance
  Confirm-IdleState $desktop
  Write-ProgressState 'requesting-normal-exit'
  [TailAgentConsole]::Check($LegacyPid,$ServePid,$PID,$true)
  if(!$legacy.WaitForExit(30000) -or !$route.WaitForExit(15000)){throw 'Old instance has not exited'}
  Write-ProgressState 'waiting-for-manager'
  for($i=0;$i -lt 45;$i++){
    Start-Sleep -Seconds 2
    $s=Get-ManagerState
    if($s.instance -ne $initial.instance -or $manager.HasExited){throw 'Manager changed'}
    if($s.phase -ne 'listening'){continue}
    if((Get-NetTCPConnection -State Listen -LocalPort 4327).OwningProcess -ne $s.pid){throw 'Unexpected replacement listener'}
    $info=Invoke-RestMethod -Uri "$origin/api/owner/maintenance" -UseBasicParsing -Headers $headers -MaximumRedirection 0 -TimeoutSec 10
    if(!$info.managed -or $info.version -ne $revision){throw 'Managed version mismatch'}
    $tail=(& $exe status --json |ConvertFrom-Json).Self
    $dns=$tail.DNSName.TrimEnd('.')
    if($dns -notmatch '^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$'){throw 'Invalid private host'}
    try {
      $devices=Invoke-RestMethod -Uri ("https://"+$dns+":10443/api/owner/devices") -UseBasicParsing -Headers $headers -MaximumRedirection 0 -TimeoutSec 7
      if($devices.primary -and $devices.directConnect){Write-ProgressState "verified $revision";return}
    }catch{continue}
  }
  throw 'Private manager verification incomplete'
} catch {
  Write-ProgressState 'stopped-without-verification'
  throw
}
