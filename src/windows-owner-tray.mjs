
// Used only inside the verified instance check in windowsQuitScript. No global
// mouse or keyboard input. A matching tooltip alone never authorizes an action.
export const trayLibraries=String.raw`
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Reflection;
public class RelayUI : ITypeLibImporterNotifySink {
 [DllImport("oleaut32.dll",CharSet=CharSet.Unicode,PreserveSig=false)] static extern void LoadTypeLibEx(string file,int kind,[MarshalAs(UnmanagedType.Interface)]out object result);
 public void ReportEvent(ImporterEventKind k,int n,string s){}
 public Assembly ResolveRef(object lib){throw new InvalidOperationException();}
 public static Assembly Types(){
   object lib;LoadTypeLibEx(System.IO.Path.Combine(Environment.SystemDirectory,"UIAutomationCore.dll"),2,out lib);
   return new TypeLibConverter().ConvertTypeLibToAssembly(lib,"RelayUIA.dll",TypeLibImporterFlags.None,new RelayUI(),null,null,"ServeUI",null);
 }

 // Managed UIA lacks ShowContextMenu. Resolve the identical, already checked
 // tray element by runtime ID using Windows' own COM type library.
 public static bool Show(Assembly types,IntPtr hwnd,int[] id) {
   var api=types.GetType("ServeUI.IUIAutomation");
   var element=types.GetType("ServeUI.IUIAutomationElement");
   var array=types.GetType("ServeUI.IUIAutomationElementArray");
   var ui=Activator.CreateInstance(types.GetType("ServeUI.CUIAutomation8Class"));
   var parent=api.GetMethod("ElementFromHandle").Invoke(ui,new object[]{hwnd});
   var all=api.GetMethod("CreateTrueCondition").Invoke(ui,null);
   var scope=Enum.ToObject(types.GetType("ServeUI.TreeScope"),4);
   var items=element.GetMethod("FindAll").Invoke(parent,new object[]{scope,all});
   int count=(int)array.GetMethod("get_Length").Invoke(items,null);
   for(int i=0;i<count;i++){
     var item=array.GetMethod("GetElement").Invoke(items,new object[]{i});
     var actual=(int[])element.GetMethod("GetRuntimeId").Invoke(item,null);
     if(actual==null || actual.Length!=id.Length) continue;
     if(!System.Linq.Enumerable.SequenceEqual(actual,id))continue;
     var show=types.GetType("ServeUI.IUIAutomationElement3").GetMethod("ShowContextMenu");
     System.Threading.Tasks.Task.Run(delegate {try{show.Invoke(item,null);}catch{}});
     return true;
   }
   return false;
 }
}
'@
`
export const trayFunctions=String.raw`
function Get-RelayTrayHosts {
  foreach ($node in $rootUI.FindAll([Windows.Automation.TreeScope]::Children,$anyUI)) {
    $curr=$node.Current
    if ($curr.ClassName -notin @('Shell_TrayWnd','NotifyIconOverflowWindow','TopLevelWindowForOverflowXamlIsland')) { continue }
    if ($curr.NativeWindowHandle -eq 0 -or $curr.IsOffscreen) { continue }
    $shell=[Diagnostics.Process]::GetProcessById($curr.ProcessId)
    try {
      if ($shell.SessionId -eq $currentSession -and $shell.MainModule.FileName -eq (Join-Path $env:SystemRoot 'explorer.exe')) { $node }
    } finally { $shell.Dispose() }
  }
}
function Get-RelayTrayItems {
  foreach($tray in Get-RelayTrayHosts){
    $button=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button)
    foreach($item in $tray.FindAll([Windows.Automation.TreeScope]::Descendants,$button)){
      $curr=$item.Current
      if($curr.IsOffscreen -or !$curr.IsEnabled -or $curr.ProcessId -ne $tray.Current.ProcessId){ continue }
      if($curr.ClassName -notmatch '^SystemTray\.' -and $tray.Current.ClassName -eq 'Shell_TrayWnd' -and $curr.AutomationId -ne 'SystemTrayIcon'){continue}
      if($curr.Name.Trim() -match '^(Codex|ChatGPT|OpenAI Codex)(\s*[-·–]\s*(Codex|ChatGPT))?$'){
        [pscustomobject]@{Tray=$tray; Icon=$item; Kind='app'}
      }elseif($curr.Name -in @('Show hidden icons','显示隐藏的图标','显示隐藏图标','顯示隱藏的圖示') -and $tray.Current.ClassName -eq 'Shell_TrayWnd'){
        [pscustomobject]@{Tray=$tray; Icon=$item; Kind='overflow'}
      }
    }
  }
}
function Get-RelayAppMenu {
  $pidFilter=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,[int]$app.Id)
  foreach($window in $rootUI.FindAll([Windows.Automation.TreeScope]::Children,$pidFilter)){
    $curr=$window.Current
    if($curr.IsOffscreen){ continue }
    if($curr.ControlType -eq [Windows.Automation.ControlType]::Menu -or $curr.ClassName -eq '#32768'){ $window;continue }
    # Electron exposes tray popups as a top-level pane with nested menu items.
    if($curr.ControlType -ne [Windows.Automation.ControlType]::Pane -or $curr.ClassName -ne 'Chrome_WidgetWin_1'){continue}
    $items=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::MenuItem)
    if($window.FindFirst([Windows.Automation.TreeScope]::Descendants,$items)){$window}
  }
}
function Invoke-RelayTrayQuit {
  $rootUI=[Windows.Automation.AutomationElement]::RootElement
  $anyUI=[Windows.Automation.Condition]::TrueCondition
  if(@(Get-RelayAppMenu).Count -ne 0){return $false}
  $items=@(Get-RelayTrayItems)
  $icons=@($items|Where-Object Kind -eq 'app')
  if(!$icons.Count){
    $expand=@($items|Where-Object Kind -eq 'overflow')
    if($expand.Count -ne 1){return $false}
    $toggle=$expand[0].Icon.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
    $toggle.Invoke()
    for($tries=0;$tries -lt 5;$tries++){
      Start-Sleep -Milliseconds 250
      $icons=@(Get-RelayTrayItems|Where-Object Kind -eq 'app')
      if($icons.Count){break}
    }
  }
  if($icons.Count -ne 1 -or $app.HasExited){return $false}
  $types=[RelayUI]::Types()
  if(![RelayUI]::Show($types,[IntPtr]$icons[0].Tray.Current.NativeWindowHandle,$icons[0].Icon.GetRuntimeId())){return $false}
  for($attempt=0;$attempt -lt 20;$attempt++){
    Start-Sleep -Milliseconds 110
    $menus=@(Get-RelayAppMenu)
    if($menus.Count){break}
  }
  if($menus.Count -ne 1){return $false}
  $menuFilter=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::MenuItem)
  $choices=@($menus[0].FindAll([Windows.Automation.TreeScope]::Descendants,$menuFilter)|Where-Object {
    $item=$_.Current
    $item.ProcessId -eq $app.Id -and $item.IsEnabled -and !$item.IsOffscreen -and $item.Name.Trim() -match '^(Quit|Exit|退出|結束)( (ChatGPT|Codex))?(\(&?Q\))?$'
  })
  if($choices.Count -ne 1 -or $app.HasExited){return $false}
  $quit=$choices[0].GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
  if($choices[0].Current.ProcessId -ne $app.Id -or $app.HasExited){return $false}
  if(!(Test-RelayActivityUnchanged)){return $false}
  $script:relayInvoking=$true
  $quit.Invoke()
  return $true
}
`
export const windowsTrayQuitScript = `
$script:relayInvoking=$false
try {
  ${trayLibraries}
  ${trayFunctions}
  if(Invoke-RelayTrayQuit){return 'quit-requested'}
} catch {
  if($script:relayInvoking){throw 'Unable to confirm tray quit'}
}
`
