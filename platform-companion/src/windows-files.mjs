import { spawn } from 'node:child_process';
import { win32 as path } from 'node:path';
import { createInterface } from 'node:readline';

// Validate before any path normalization. Never pass devices, UNC paths,
// alternate streams, or drive-relative names to the Windows filesystem.
export function windowsPath(value, relative = false) {
  if (typeof value !== 'string' || !value || !value.isWellFormed() || value.length > 4096) {
    throw new Error();
  }
  value = value.replaceAll('/', '\\');
  const absolute = /^[A-Za-z]:\\/.test(value);
  if (!absolute && !relative) throw new Error();
  const parts = (absolute ? value.slice(3) : value).split('\\');
  if (parts.some(part => part !== '.' && (
    !part || part.length > 255 || /[<>:"|?*\x00-\x1f\x7f]|[ .]$/.test(part) ||
    /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(part)
  ))) throw new Error();
  return path.normalize(value);
}

// The helper locks each component without following reparse points. All
// file I/O and deletion use the checked handle, including during cleanup.
const native = String.raw`
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

public static class RelayFiles {
    [StructLayout(LayoutKind.Sequential)]
    struct Info {
        public uint attributes, birthLow, birthHigh, accessLow, accessHigh;
        public uint writeLow, writeHigh, volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
    }

    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder name, uint size, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int kind, out uint value, uint size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle handle, int kind, ref byte remove, uint size);

    static readonly SecurityIdentifier user = WindowsIdentity.GetCurrent().User;
    static readonly SecurityIdentifier system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
    static readonly SecurityIdentifier admins = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);

    [StructLayout(LayoutKind.Sequential)]
    struct Security {
        public int size;
        public IntPtr descriptor;
        public int inherit;
    }

    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern bool CreateDirectoryW(string name, IntPtr security);

    static IntPtr SecurityFor(bool directory) {
        FileSystemSecurity acl = directory ? (FileSystemSecurity)new DirectorySecurity() : new FileSecurity();
        acl.SetOwner(user);
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl,
            directory ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit : InheritanceFlags.None,
            PropagationFlags.None, AccessControlType.Allow));
        var bytes = acl.GetSecurityDescriptorBinaryForm();
        int size = Marshal.SizeOf(typeof(Security));
        var memory = Marshal.AllocHGlobal(size + bytes.Length);
        var descriptor = IntPtr.Add(memory, size);
        Marshal.Copy(bytes, 0, descriptor, bytes.Length);
        Marshal.StructureToPtr(new Security { size = size, descriptor = descriptor }, memory, false);
        return memory;
    }

    static void CheckAcl(string name, bool directory, bool restricted, bool root) {
        const AccessControlSections sections = AccessControlSections.Access | AccessControlSections.Owner;
        FileSystemSecurity acl = directory ? (FileSystemSecurity)Directory.GetAccessControl(name, sections)
            : File.GetAccessControl(name, sections);
        var owner = (SecurityIdentifier)acl.GetOwner(typeof(SecurityIdentifier));
        if (!owner.Equals(user) && (restricted || (!owner.Equals(system) && !owner.Equals(admins) &&
            owner.Value != "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464")))
            throw new IOException();
        if (root && !acl.AreAccessRulesProtected) throw new IOException();
        var descriptor = new RawSecurityDescriptor(acl.GetSecurityDescriptorBinaryForm(), 0);
        if (descriptor.DiscretionaryAcl == null) throw new IOException();
        bool full = false;
        foreach (GenericAce entry in descriptor.DiscretionaryAcl) {
            var rule = entry as CommonAce;
            if (rule != null && rule.AceType == AceType.AccessDenied && !restricted) continue;
            if (rule == null || rule.AceType != AceType.AccessAllowed) throw new IOException();
            if (rule.SecurityIdentifier.Equals(user)) {
                var inherited = AceFlags.ContainerInherit | AceFlags.ObjectInherit;
                if (rule.AccessMask == (int)FileSystemRights.FullControl &&
                    (rule.AceFlags & AceFlags.InheritOnly) == 0 &&
                    (!directory || (rule.AceFlags & inherited) == inherited)) full = true;
            } else if (restricted) {
                throw new IOException();
            } else if ((rule.AceFlags & AceFlags.InheritOnly) == 0 &&
                       !rule.SecurityIdentifier.Equals(system) && !rule.SecurityIdentifier.Equals(admins)) {
                const FileSystemRights dangerous = FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles |
                    FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership | FileSystemRights.WriteAttributes;
                if ((rule.AccessMask & ((int)dangerous | 0x50000000)) != 0) throw new IOException();
            }
        }
        if (restricted && !full) throw new IOException();
    }

    static Info Inspect(SafeFileHandle handle, string name, bool directory) {
        Info info;
        var final = new StringBuilder(4096);
        if (!GetFileInformationByHandle(handle, out info) ||
            (info.attributes & 0x400) != 0 || ((info.attributes & 16) != 0) != directory ||
            (!directory && info.links != 1) ||
            GetFinalPathNameByHandleW(handle, final, 4096, 0) == 0 ||
            !String.Equals(final.ToString(), @"\\?\" + name, StringComparison.OrdinalIgnoreCase))
            throw new IOException();
        uint flags;
        if (directory && (!GetFileInformationByHandleEx(handle, 23, out flags, 4) || flags != 0))
            throw new IOException();
        return info;
    }

    static SafeFileHandle Open(string name, bool directory, bool create, bool remove) {
        uint access = directory ? 0x81u : create ? 0xC0000000u : 0x80000000u;
        if (remove || create) access |= 0x10000;
        uint share = directory && !remove ? 3u : 1u;
        var security = create ? SecurityFor(false) : IntPtr.Zero;
        SafeFileHandle handle;
        int code;
        try {
            handle = CreateFileW(name, access, share, security, create ? 1u : 3u,
                0x00200000u | (directory ? 0x02000000u : 0u), IntPtr.Zero);
            code = Marshal.GetLastWin32Error();
        } finally {
            if (create) Marshal.FreeHGlobal(security);
        }
        if (handle.IsInvalid) {
            handle.Dispose();
            if (code == 2 || code == 3) throw new FileNotFoundException();
            throw new IOException();
        }
        return handle;
    }

    static string Identity(Info info) {
        return String.Join("/", info.volume, info.indexHigh, info.indexLow, info.birthHigh, info.birthLow);
    }

    static void Delete(SafeFileHandle handle, bool directory = false) {
        byte remove = 1;
        if (!SetFileInformationByHandle(handle, 4, ref remove, 1)) {
            if (directory && Marshal.GetLastWin32Error() == 145) return;
            throw new IOException();
        }
    }

    public static string Run(string operation, string name, string root, string expected, string data) {
        bool directory = operation == "ensure" || operation == "mkdir" ||
                         operation == "directory" || operation == "rmdir";
        bool remove = operation == "remove" || operation == "rmdir";
        bool create = operation == "write";
        string volume = Path.GetPathRoot(name);
        var drive = new DriveInfo(volume);
        if (drive.DriveType != DriveType.Fixed || drive.DriveFormat != "NTFS") throw new IOException();
        var handles = new List<SafeFileHandle>();
        var components = name.Substring(volume.Length).Split('\\');
        string current = volume;
        bool restricted = false;
        bool created = false;
        string chain = "";
        try {
            for (int i = -1; i < components.Length; i++) {
                if (i >= 0) current = Path.Combine(current, components[i]);
                bool last = i == components.Length - 1;
                bool isDir = !last || directory;
                bool isRoot = String.Equals(current, root, StringComparison.OrdinalIgnoreCase);
                restricted |= isRoot;
                if (last && root.Length > 0 && !restricted) throw new IOException();
                bool creating = last && (create || operation == "mkdir");
                if (creating && chain != expected + ";") throw new IOException();
                SafeFileHandle handle;
                try {
                    handle = Open(current, isDir, last && create, last && remove);
                } catch (FileNotFoundException) {
                    if (!(last && (operation == "ensure" || operation == "mkdir")) &&
                        !(operation == "ensure" && i == components.Length - 2 && components[i] == ".local"))
                        throw;
                    var security = SecurityFor(true);
                    try {
                        if (!CreateDirectoryW(current, security)) throw new IOException();
                    } finally {
                        Marshal.FreeHGlobal(security);
                    }
                    handle = Open(current, true, false, false);
                    if (last) created = true;
                }
                handles.Add(handle);
                Info info = Inspect(handle, current, isDir);
                if (root.Length > 0) CheckAcl(current, isDir, restricted, isRoot);
                string identity = chain + Identity(info);
                if (!last) {
                    chain = identity + ";";
                    continue;
                }
                if (!creating && expected.Length > 0 && identity != expected) throw new IOException();
                if (remove) {
                    Delete(handle, directory);
                    return "ok";
                }
                if (directory) return (created ? "new:" : "old:") + identity;
                if (operation == "stat") return identity + ":" + (((long)info.sizeHigh << 32) | info.sizeLow);
                if (create) {
                    using (var stream = new FileStream(handle, FileAccess.Write)) {
                        try {
                            byte[] bytes = Convert.FromBase64String(data);
                            stream.Write(bytes, 0, bytes.Length);
                            stream.Flush(true);
                            Info after = Inspect(handle, current, false);
                            if (Identity(after) != Identity(info) || after.sizeHigh != 0 || after.sizeLow != bytes.Length)
                                throw new IOException();
                        } catch {
                            Delete(handle);
                            throw;
                        }
                    }
                    return identity;
                }
                if (operation != "read" || info.sizeHigh != 0 || info.sizeLow > 12 * 1024 * 1024)
                    throw new IOException();
                using (var stream = new FileStream(handle, FileAccess.Read)) {
                    byte[] bytes = new byte[info.sizeLow];
                    int offset = 0;
                    while (offset < bytes.Length) {
                        int n = stream.Read(bytes, offset, bytes.Length - offset);
                        if (n == 0) throw new IOException();
                        offset += n;
                    }
                    Info after = Inspect(handle, current, false);
                    if (Identity(after) != Identity(info) || after.sizeHigh != 0 || after.sizeLow != info.sizeLow ||
                        after.writeHigh != info.writeHigh || after.writeLow != info.writeLow) throw new IOException();
                    return identity + ":" + Convert.ToBase64String(bytes);
                }
            }
            throw new IOException();
        } finally {
            foreach (var handle in handles) handle.Dispose();
        }
    }
}`;

const script = String.raw`
$ErrorActionPreference = 'Stop'
$utf = [Text.UTF8Encoding]::new($false, $true)
[Console]::InputEncoding = $utf
[Console]::OutputEncoding = $utf
Add-Type -TypeDefinition ($utf.GetString([Convert]::FromBase64String([Console]::ReadLine())))
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $fields = $line.Split('|')
    $name = $utf.GetString([Convert]::FromBase64String($fields[1]))
    $root = $utf.GetString([Convert]::FromBase64String($fields[2]))
    $result = [RelayFiles]::Run($fields[0], $name, $root, $fields[3], $fields[4])
    [Console]::WriteLine($result)
  } catch {
    [Console]::WriteLine('denied')
  }
}
`;

// Reuse one compiler process for a burst of history images. Only the fixed
// script runs as code. Paths and bytes travel as base64 on a private pipe.
let worker;
function startWorker() {
  const system = path.join(process.env.SystemRoot, 'System32');
  const shell = path.join(system, 'WindowsPowerShell', 'v1.0');
  const child = spawn(path.join(shell, 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, cwd: system, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
        PSModulePath: path.join(shell, 'Modules') }
    });
  const pending = [];
  let timer;
  function stop() {
    clearTimeout(timer);
    if (worker === send) worker = undefined;
    for (const request of pending.splice(0)) request.reject(new Error());
    child.stdin.destroy();
    child.kill();
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(stop, pending.length ? 15000 : 12000);
  }
  child.on('error', stop);
  child.on('exit', stop);
  child.stdin.on('error', stop);
  child.stdout.on('error', stop);
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
    const request = pending.shift();
    if (!request) return stop();
    schedule();
    if (line === 'denied') request.reject(new Error());
    else request.resolve(line);
  });
  child.stdin.write(Buffer.from(native).toString('base64') + '\n');
  schedule();
  function send(command) {
    if (pending.length >= 128) throw new Error();
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
      if (pending.length === 1) schedule();
      child.stdin.write(command + '\n');
    });
  }
  return send;
}

export function warmWindowsFiles() {
  if (process.platform==='win32') worker??=startWorker();
}

export async function windowsFile(operation, name, root = '', expected = '', bytes) {
  if (process.platform !== 'win32') throw new Error();
  const encode = value => Buffer.from(value).toString('base64');
  const command = [operation, encode(windowsPath(name)), root && encode(windowsPath(root)),
    expected, bytes?.toString('base64')].join('|');
  worker ??= startWorker();
  return worker(command);
}

// A live upload must still be the file created for this request.
const uploads = new Map();

export function rememberWindowsUpload(name, identity) {
  const key = name.toLowerCase();
  if (identity) {
    uploads.set(key, identity);
    if (uploads.size > 10000) uploads.delete(uploads.keys().next().value);
  } else uploads.delete(key);
}

export async function readWindowsFile(name, root, image) {
  const expected = root ? uploads.get(name.toLowerCase()) : undefined;
  const response = await windowsFile(image ? 'read' : 'stat', name, root, expected);
  const [identity, value] = response.split(':');
  if (!value) throw new Error();
  return image ? { identity, bytes: Buffer.from(value, 'base64') } : Number(value);
}

export async function ensureWindowsPrivateRoot(root) {
  root = windowsPath(root.replace(/[\\/]$/, ''));
  if (root === path.dirname(root)) throw new Error();
  await windowsFile('ensure', root, root);
}
