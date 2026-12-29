import {checkWorker} from './windows-check-worker.mjs';
import {win32 as path} from 'node:path';
// Use the IPv4 owner table to match both halves of a single live loopback connection.
const setup = String.raw`
$verified = @{}
Add-Type -TypeDefinition @'
using System;
using System.Net;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using System.Text;
public sealed class TailAgentProcess : IDisposable {
  [DllImport("kernel32.dll")]
  static extern SafeProcessHandle OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")]
  static extern bool GetProcessTimes(SafeProcessHandle handle, out long start, out long exit, out long kernel, out long user);
  [DllImport("psapi.dll", CharSet=CharSet.Unicode)]
  static extern uint GetModuleFileNameEx(SafeProcessHandle handle, IntPtr module, StringBuilder path, int length);
  [DllImport("psapi.dll")]
  static extern bool EnumProcessModules(SafeProcessHandle handle, out IntPtr first, int bytes, out int needed);
  [DllImport("kernel32.dll")]
  static extern bool ProcessIdToSessionId(uint pid, out uint session);
  [DllImport("kernel32.dll")]
  static extern uint WaitForSingleObject(SafeProcessHandle handle, uint timeout);
  readonly SafeProcessHandle handle;
  public readonly long Started;
  public readonly string Executable;
  public readonly uint Session;
  public bool Alive { get { return WaitForSingleObject(handle, 0) == 258; } }
  public void Dispose() { handle.Dispose(); }
  // Avoid .NET Framework process table walks for GetProcessById and SessionId.
  public TailAgentProcess(uint pid) {
    handle = OpenProcess(0x100410, false, pid); // SYNCHRONIZE | QUERY_INFORMATION | VM_READ
    try {
      long exit, kernel, user;
      var path = new StringBuilder(32768);
      // Match MainModule and CIM even when Node was launched through an NVM junction.
      IntPtr first;
      int needed;
      if (handle.IsInvalid || !EnumProcessModules(handle, out first, IntPtr.Size, out needed) ||
          needed < IntPtr.Size || first == IntPtr.Zero) throw new InvalidOperationException();
      var length = GetModuleFileNameEx(handle, first, path, path.Capacity);
      if (length == 0 || length >= path.Capacity ||
          !GetProcessTimes(handle, out Started, out exit, out kernel, out user) ||
          !ProcessIdToSessionId(pid, out Session) || !Alive) throw new InvalidOperationException();
      Executable = path.ToString();
    } catch { Dispose(); throw; }
  }
}
public static class TailAgentEndpoints {
  [DllImport("iphlpapi.dll")]
  private static extern uint GetExtendedTcpTable(IntPtr table, ref int bytes, bool sort, int family, int kind, uint reserved);
  static int Port(IntPtr row, int offset) {
    return (ushort)IPAddress.NetworkToHostOrder(Marshal.ReadInt16(row, offset));
  }
  public static int Peer(int local, int remote, int self) {
    int bytes = 0;
    if (GetExtendedTcpTable(IntPtr.Zero, ref bytes, false, 2, 5, 0) != 122 || bytes < 4 || bytes > 16777216) return 0;
    IntPtr table = Marshal.AllocHGlobal(bytes);
    try {
      if (GetExtendedTcpTable(table, ref bytes, false, 2, 5, 0) != 0) return 0;
      int count = Marshal.ReadInt32(table), own = 0, other = 0;
      if (count < 0 || count > (bytes - 4) / 24) return 0;
      for (int i = 0; i < count; ++i) {
        IntPtr row = IntPtr.Add(table, 4 + 24*i);
        if (Marshal.ReadInt32(row) != 5 || Marshal.ReadInt32(row,4) != 0x0100007f ||
            Marshal.ReadInt32(row,12) != 0x0100007f) continue;
        int a = Port(row,8), b = Port(row,16), pid = Marshal.ReadInt32(row,20);
        if (a == local && b == remote) { if (own != 0) return 0; own = pid; }
        if (a == remote && b == local) { if (other != 0) return 0; other = pid; }
      }
      return own == self && other > 0 ? other : 0;
    } finally { Marshal.FreeHGlobal(table); }
  }
}
'@
$workerSession = [Diagnostics.Process]::GetCurrentProcess().SessionId
`;
const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$request = $data
function Get-Target {
  if (!$request.local) { return [uint32]$request.pid }
  $peer = [TailAgentEndpoints]::Peer($request.local, $request.remote, $request.pid)
  if (!$peer) { throw 'endpoint' }
  return $peer
}
$target = Get-Target
$process = [TailAgentProcess]::new($target)
try {
  # Hold the process handle across both endpoint checks and the CIM lookup.
  $started = [string]$process.Started
  $exe = $process.Executable
  $session = $process.Session
  if (!$exe -or $session -ne $workerSession) { throw 'session' }
  # Cache only the SID check for the same process lifetime. The live socket,
  # creation time, session and image path are sampled on every connection.
  $key = "$target/$started/$session/$exe"
  if (!$verified.ContainsKey($key)) {
    $rows = @(Get-CimInstance Win32_Process -Filter "ProcessId=$target")
    if ($rows.Count -ne 1) { throw 'process' }
    $row = $rows[0]
    $owner = Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if ($owner.ReturnValue -ne 0 -or !$sid -or $owner.Sid -ne $sid -or
        $row.SessionId -ne $session -or $row.ExecutablePath -ne $exe -or !$row.CreationDate) { throw 'identity' }
    $delta = $process.Started - $row.CreationDate.ToUniversalTime().ToFileTimeUtc()
    if ($delta -lt 0 -or $delta -ge 10) { throw 'generation' }
    if ($verified.Count -ge 32) { $verified.Clear() }
    $verified[$key] = $true
  }
  if ((Get-Target) -ne $target -or !$process.Alive) { throw 'changed' }
  [pscustomobject]@{
    pid = $target
    started = $started
    executable = $exe
    session = $session
  } | ConvertTo-Json -Compress
} finally { $process.Dispose() }
`;

// Keep one interpreter for the native table reader.
const sample = checkWorker(setup,script);
async function inspect(query) {
  try {
    const identity = await sample(query);
    if (Number.isInteger(identity.pid) && identity.pid > 0 &&
        typeof identity.started === 'string' && /^\d+$/.test(identity.started) &&
        typeof identity.executable === 'string' && path.isAbsolute(identity.executable) &&
        Number.isInteger(identity.session) && identity.session >= 0) return identity;
  } catch {
    // Avoid including PowerShell arguments or diagnostic output in the error.
  }
  throw new Error('Windows process identity verification failed');
}

export async function inspectLocalProcess(pid) {
  if (!Number.isInteger(pid) || pid < 1 || pid > 0xffffffff) throw new Error('Invalid process ID');
  return inspect({pid});
}

export async function inspectLoopbackPeer(socket) {
  const local = socket.localPort;
  const remote = socket.remotePort;
  const connected = () => socket.readyState === 'open' && !socket.destroyed &&
    socket.localAddress === '127.0.0.1' && socket.remoteAddress === '127.0.0.1' &&
    socket.localPort === local && socket.remotePort === remote;
  if (!connected() || ![local, remote].every(port => Number.isInteger(port) && port > 0 && port <= 65535)) {
    throw new Error('Expected a connected IPv4 loopback socket');
  }
  const identity = await inspect({pid: process.pid, local, remote});
  if (!connected()) throw new Error('Loopback socket changed during verification');
  return identity;
}
