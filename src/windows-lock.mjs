import { execFile } from 'node:child_process';
import { win32 as path } from 'node:path';
import { promisify } from 'node:util';
import { checkWorker } from './windows-check-worker.mjs';

// FILE_PROCESS_IDS_USING_FILE_INFORMATION starts with a ULONG count followed
// by pointer-sized process IDs aligned on a pointer boundary.
const native = String.raw`
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class RelayLock {
  [StructLayout(LayoutKind.Sequential)]
  struct FileInfo {
    public uint Attributes;
    public uint CreatedLow, CreatedHigh, ReadLow, ReadHigh, WrittenLow, WrittenHigh;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct IoStatus {
    public int Status;
    public IntPtr Information;
  }

  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string path, uint access, uint share,
      IntPtr security, uint disposition, uint flags, IntPtr template);

  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);

  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int kind, out uint value, uint size);

  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path,
      uint length, uint flags);

  [DllImport("ntdll.dll")]
  static extern int NtQueryInformationFile(SafeFileHandle handle, out IoStatus io,
      IntPtr buffer, int length, int informationClass);

  static SafeFileHandle Open(string path, bool directory, bool optional) {
    // Pin ancestors against renames. The lock itself shares read/write/delete.
    uint flags = 0x00200000u | (directory ? 0x02000000u : 0u);
    var handle = CreateFile(path, directory ? 0x80u : 0x80000000u, directory ? 3u : 7u, IntPtr.Zero, 3, flags, IntPtr.Zero);
    if (handle.IsInvalid) {
      int error = Marshal.GetLastWin32Error();
      handle.Dispose();
      if (optional && error == 2) return null;
      throw new Win32Exception(error);
    }
    try {
      FileInfo info;
      if (!GetFileInformationByHandle(handle, out info) ||
          (info.Attributes & 0x400) != 0 || ((info.Attributes & 0x10) != 0) != directory ||
          (!directory && info.Links != 1)) throw new IOException();
      uint caseFlags;
      if (directory && (!GetFileInformationByHandleEx(handle, 23, out caseFlags, 4) || caseFlags != 0))
        throw new IOException();
      var name = new StringBuilder(32768);
      uint length = GetFinalPathNameByHandle(handle, name, (uint)name.Capacity, 0);
      if (length == 0 || length >= name.Capacity ||
          !string.Equals(name.ToString(), @"\\?\" + path, StringComparison.OrdinalIgnoreCase))
        throw new IOException();
      return handle;
    } catch {
      handle.Dispose();
      throw;
    }
  }

  public static long[] Owners(string home, string id) {
    string root = Path.GetPathRoot(home);
    var drive = new DriveInfo(root);
    if (drive.DriveType != DriveType.Fixed || drive.DriveFormat != "NTFS" || Path.GetFullPath(home) != home)
      throw new IOException();
    var directories = new List<SafeFileHandle>();
    try {
      string directory = root;
      foreach (string part in home.Substring(root.Length).Split('\\')) {
        directory = Path.Combine(directory, part);
        directories.Add(Open(directory, true, false));
      }
      directory = Path.Combine(home, ".codex");
      directories.Add(Open(directory, true, false));
      directory = Path.Combine(directory, "thread-writer-locks");
      var parent = Open(directory, true, true);
      if (parent == null) return null;
      directories.Add(parent);
      using (var file = Open(Path.Combine(directory, id + ".lock"), false, true)) {
        if (file == null) return null;
        // Windows may omit the querying file object. Require a second
        // read-only handle as a positive control in the returned PID set.
        using (var witness = Open(Path.Combine(directory, id + ".lock"), false, false)) {
        const int size = 65536;
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try {
          IoStatus io;
          // FileProcessIdsUsingFileInformation = 47.
          if (NtQueryInformationFile(file, out io, buffer, size, 47) != 0 ||
              io.Status != 0) throw new IOException();
          int count = Marshal.ReadInt32(buffer);
          int width = IntPtr.Size;
          long bytes = io.Information.ToInt64();
          if (count <= 0 || count >= size / width || bytes < (count + 1) * width || bytes > size)
            throw new IOException();
          var owners = new long[count];
          for (int i = 0; i < count; i++)
            owners[i] = Marshal.ReadIntPtr(buffer, (i + 1) * width).ToInt64();
          return owners;
        } finally {
          Marshal.FreeHGlobal(buffer);
        }
        }
      }
    } finally {
      foreach (var handle in directories) handle.Dispose();
    }
  }
}`;

const compile = `
Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(native).toString('base64')}')))
`;
const sample = `
$owners = [RelayLock]::Owners($data.home, $data.id)
@{ probe=$PID; owners=$owners } | ConvertTo-Json -Compress
`;
const query=compile+sample;
const readLock=checkWorker(compile,`
if ($data.warm -eq $true) { return '{"ready":true}' }
${sample}`);

export function warmWindowsLock() {
  if (process.platform==='win32') void readLock({warm:true}).catch(()=>{});
}

const activate = String.raw`
$child = Get-CimInstance Win32_Process -Filter "ProcessId=$($data.child)"
if (!$child -or !$child.SessionId -or
    $child.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId -or
    $child.ParentProcessId -ne $data.parent -or [string]$child.CreationDate.Ticks -ne $data.ticks) {
  throw 'Desktop changed'
}
Start-Process -FilePath $data.uri -ErrorAction Stop
'activated'
`;

async function run(script, data, temporary) {
  if (process.platform !== 'win32') throw new Error('Windows only');
  const system = path.join(process.env.SystemRoot, 'System32');
  const shell = path.join(system, 'WindowsPowerShell', 'v1.0');
  const env = {
    SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP, TMP:process.env.TMP,
    PSModulePath:path.join(shell, 'Modules')
  };
  if (temporary) Object.assign(env, {TEMP:temporary, TMP:temporary});
  if (script === activate) Object.assign(env, process.env, {PSModulePath:env.PSModulePath});
  const encoded = Buffer.from(JSON.stringify(data)).toString('base64');
  const command = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')) | ConvertFrom-Json
${script}`;
  const {stdout, stderr} = await promisify(execFile)(path.join(shell, 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide:true, cwd:system, timeout:15000, maxBuffer:131072, env
    });
  if (stderr) throw new Error('PowerShell failed');
  return stdout.trim();
}

export async function queryWindowsLock(home, id, temporary) {
  if (!temporary && process.platform==='win32') return readLock({home,id});
  return JSON.parse(await run(query, {home, id}, temporary));
}

export async function activateWindowsUri(data) {
  if (await run(activate, data) !== 'activated') throw new Error('Activation failed');
}
