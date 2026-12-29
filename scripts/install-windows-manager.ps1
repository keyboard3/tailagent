[CmdletBinding(SupportsShouldProcess)]
param([switch]$Tailscale)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$node=(Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$name='TailAgent - '+$identity.User.Value
$legacy='MobiDesk Relay - '+$identity.User.Value
if(Get-ScheduledTask -TaskPath '\' -TaskName $legacy -ErrorAction SilentlyContinue){throw 'Existing legacy task. Migrate it before registering TailAgent.'}
foreach($file in "$root\scripts\supervisor.mjs","$root\src\main.mjs","$root\dist\index.html","$root\node_modules\vue\package.json"){
  if(!(Test-Path -LiteralPath $file -PathType Leaf)){throw "Incomplete installation: $file"}
}
$argsText='scripts/supervisor.mjs start --standby'
if($Tailscale){$argsText+=' --tailscale'}
$action=New-ScheduledTaskAction -Execute $node -Argument $argsText -WorkingDirectory $root
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$principal=New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$existing=Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if($existing){
  if($existing.Actions.Count -ne 1 -or $existing.Actions[0].Execute -ne $node -or $existing.Actions[0].Arguments -ne $argsText -or $existing.Actions[0].WorkingDirectory -ne $root){
    throw 'Another task is registered at this name. No changes made.'
  }
  Write-Output "Already registered: $name"
  return
}
if($PSCmdlet.ShouldProcess($name,'Register TailAgent for the current interactive user at next login')){
  Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Start the TailAgent manager at user sign-in. Wait for any previous instance to exit.' |Select-Object TaskName,State
}
