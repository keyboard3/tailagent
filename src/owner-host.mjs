import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { posix, win32 } from 'node:path';
import { promisify } from 'node:util';
import { macWriterScope } from './mac-writer-scope.mjs';
import { recheckMacIdle, writersReleased } from './owner-idle.mjs';
import { queryWindowsLock } from './windows-lock.mjs';
import { checkWorker } from './windows-check-worker.mjs';
import {
  inspectMacInstance, macBundleIdentifiers, requestMacQuit, validMacInstance, validWindowsInstance,
  windowsInspection, windowsQuitScript
} from './owner-quit.mjs';
import { windowsTrayQuitScript } from './windows-owner-tray.mjs';

const desktopPresent = checkWorker('', String.raw`
  $apps = [Diagnostics.Process]::GetProcessesByName('ChatGPT')
  try { if ($apps.Length) { return 'true' }; return 'false' }
  finally { foreach ($app in $apps) { $app.Dispose() } }
`);

// Start the interpreters early. Each inspection still samples live state.
export function warmDesktopCheck() {
  if (process.platform !== 'win32') return;
  void desktopPresent({}).catch(() => {});
  void defaultWindowsInspector({ warm: true }).catch(() => {});
}

const exec = promisify(execFile);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const macApp = '/Applications/ChatGPT.app';
const macDesktop = macApp + '/Contents/MacOS/ChatGPT';
const macCodex = macApp + '/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const macHelper = /^\/Applications\/ChatGPT\.app\/Contents\/Frameworks\/Codex Framework\.framework\/Versions\/[^/]+\/Helpers\/Codex \(Aperitif\)\.app\/Contents\/MacOS\/Codex \(Aperitif\)$/;
// codesign -R treats an argument without the leading "=" as a requirements file.
const macSignature = '=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"';
const macAppIdentifiers = macBundleIdentifiers.map(id => `identifier "${id}"`).join(' or ');
const windowsExecutable = /^[a-z]:\\.+\\OpenAI\.Codex_[^\\]+_2p2nqsd0c76g0\\app\\resources\\codex\.exe$/i;

// Get-AppxPackage without -AllUsers uses the current Windows identity. Scope
// process evidence to its SID, including other sessions that share its home.
const windowsPackage = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$packages = @(Get-AppxPackage -Name OpenAI.Codex)
if ($packages.Count -ne 1) { throw 'Unverified package' }
$package = $packages[0]
if ($package.Name -ne 'OpenAI.Codex' -or $package.PackageFamilyName -ne 'OpenAI.Codex_2p2nqsd0c76g0' -or
    $package.SignatureKind -ne 'Store' -or $package.Status -ne 'Ok' -or $package.IsDevelopmentMode -or
    !$package.InstallLocation -or (Split-Path $package.InstallLocation -Leaf) -ne $package.PackageFullName) {
  throw 'Unverified package'
}
$homeDir = [Environment]::GetFolderPath('UserProfile')
if (!$homeDir -or $env:USERPROFILE -ne $homeDir -or $env:CODEX_HOME -or
    [Environment]::GetEnvironmentVariable('CODEX_HOME','User') -or
    [Environment]::GetEnvironmentVariable('CODEX_HOME','Machine')) {
  throw 'Unverified Codex home'
}
$appRelative = 'app\ChatGPT.exe'
$desktop = Join-Path $package.InstallLocation $appRelative
$executable = Join-Path $package.InstallLocation 'app\resources\codex.exe'
if (!(Test-Path -LiteralPath $desktop -PathType Leaf) -or !(Test-Path -LiteralPath $executable -PathType Leaf)) {
  throw 'Missing package executable'
}
`;

function createWindowsInspector(env) {
  return checkWorker('Import-Module -Name Appx,CimCmdlets', `
if ($data.warm -eq $true) { return 'true' }
${windowsPackage}${windowsInspection}`, { desktop: true, env });
}

const defaultWindowsInspector = createWindowsInspector(process.env);

const openWindows = windowsPackage + String.raw`
if (![Diagnostics.Process]::GetCurrentProcess().SessionId) { throw 'Desktop session required' }
$manifest = Get-AppxPackageManifest -Package $package
$apps = @($manifest.Package.Applications.Application | Where-Object {
  $_.Executable -and $_.Executable.Replace('/','\') -eq $appRelative
})
if ($apps.Count -ne 1 -or $apps[0].Id -notmatch '^[a-zA-Z][a-zA-Z0-9.]{0,63}$') {
  throw 'Unverified desktop entry point'
}
$appId = $package.PackageFamilyName + '!' + $apps[0].Id
Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList "shell:AppsFolder\$appId"
'opened'
`;

function runCommand(file, args, { input, ...options } = {}) {
  const result = exec(file, args, { encoding: 'utf8', timeout: 3_000, maxBuffer: 4 * 1024 * 1024, ...options });
  if (input !== undefined) {
    result.child.stdin.on('error', () => {});
    result.child.stdin.end(input, 'utf8');
  }
  return result;
}

async function commandOutput(run, file, args, options) {
  const { stdout, stderr } = await run(file, args, options);
  if (typeof stdout !== 'string' || stderr !== '') throw new Error('无法确认主机命令的结果。');
  return stdout;
}

function windowsOutput(run, env, script) {
  if (!/^[a-z]:\\[^\\]/i.test(env.SystemRoot ?? '')) throw new Error('无法确认 Windows 系统目录。');
  const system = win32.join(env.SystemRoot, 'System32');
  const shell = win32.join(system, 'WindowsPowerShell', 'v1.0');
  const launcher = "[Console]::InputEncoding = [Text.UTF8Encoding]::new($false); & ([ScriptBlock]::Create([Console]::In.ReadToEnd()))";
  const encoded = Buffer.from(launcher, 'utf16le').toString('base64');
  return commandOutput(run, win32.join(shell, 'powershell.exe'), [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded
  ], {
    cwd: system, windowsHide: true, timeout: 15_000, input: script,
    env: { ...env, PSModulePath: win32.join(shell, 'Modules') }
  }).catch(() => { throw new Error('无法核对 Windows 官方应用或当前桌面会话。'); });
}

function windowsOwners(probeResult) {
  if (!validPid(probeResult?.probe)) throw new Error('无法确认 Windows 写锁探测进程。');
  const { owners, probe } = probeResult;
  if (owners === null) return [];
  if (!Array.isArray(owners) || !owners.includes(probe) || owners.some(pid => !validPid(pid))) {
    throw new Error('无法确认 Windows 写锁占用情况。');
  }
  return [...new Set(owners.filter(pid => pid !== probe))];
}

function validPid(pid) {
  return Number.isSafeInteger(pid) && pid > 0;
}

async function macOwners(file, run) {
  let output;
  try {
    output = await commandOutput(run, '/usr/sbin/lsof', ['-nP', '-Fpf', '--', file]);
  } catch (error) {
    if (error.code === 1 && !error.killed && !error.signal && error.stdout === '' && error.stderr === '') return [];
    throw error;
  }
  // A descriptor can hold the lock even if lsof does not report a lock mode.
  if (!/^(?:p[1-9][0-9]*\n(?:f[0-9]+\n)+)+$/.test(output)) throw new Error('无法确认 macOS 写锁占用情况。');
  const owners = [...output.matchAll(/^p([1-9][0-9]*)$/gm)].map(([, pid]) => Number(pid));
  if (owners.some(pid => !validPid(pid))) throw new Error('无法确认 macOS 写锁占用进程。');
  return [...new Set(owners)];
}

async function verifyMacBundle(run, resolvePath, executableAccess) {
  for (const executable of [macDesktop, macCodex]) {
    if (await resolvePath(executable) !== executable) throw new Error('无法确认 macOS 官方应用路径。');
    await executableAccess(executable, constants.X_OK);
  }
  await commandOutput(run, '/usr/bin/codesign', [
    '--verify', '--strict', '-R', `${macSignature} and (${macAppIdentifiers})`, macApp
  ], { timeout: 15_000 });
  await commandOutput(run, '/usr/bin/codesign', [
    '--verify', '--strict', '-R', macSignature, macCodex
  ], { timeout: 15_000 });
}

function macDesktopState(output, uid) {
  if (!output.trim()) throw new Error('无法确认 macOS 进程列表。');
  let running = false;
  const mains = [];
  for (const line of output.trimEnd().split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!row || !validPid(Number(row[2]))) throw new Error('无法确认 macOS 进程列表。');
    const [, user, pid, executable] = row;
    if (Number(user) !== uid) continue;
    if (executable === 'ChatGPT' || executable === 'Codex (Aperitif)') {
      throw new Error('无法确定 macOS Desktop 进程路径。');
    }
    if (executable === macDesktop) mains.push(Number(pid));
    if (executable === macDesktop || macHelper.test(executable)) running = true;
    if (executable !== macDesktop && executable.endsWith('/ChatGPT.app/Contents/MacOS/ChatGPT')) {
      throw new Error('发现其他位置的 ChatGPT.app，无法确认 Desktop 已退出。');
    }
  }
  return { running, pid: mains.length === 1 ? mains[0] : null };
}

async function readPath(file, stat, resolvePath, directory) {
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  if ((directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) ||
      await resolvePath(file) !== file) {
    throw new Error('会话写锁路径异常。');
  }
  return info;
}

export function createOwnerHost({
  platform = process.platform,
  env = process.env,
  run = runCommand,
  getUser = userInfo,
  queryLock = queryWindowsLock,
  stat = lstat,
  resolvePath = realpath,
  executableAccess = access
} = {}) {
  if (platform !== 'win32' && platform !== 'darwin') throw new Error('当前主机不支持手机主控。');
  const command = (file, args, options) => commandOutput(run, file, args, options);
  const useWindowsInspector = platform === 'win32' && process.platform === 'win32' && run === runCommand;
  const windowsInspector = useWindowsInspector && (env === process.env ? defaultWindowsInspector : createWindowsInspector(env));

  function checkedUser() {
    const user = getUser();
    const suppliedHome = platform === 'win32' ? env.USERPROFILE : env.HOME;
    const validHome = platform === 'win32'
      ? typeof user.homedir === 'string' && /^[a-z]:\\[^\\]/i.test(user.homedir) &&
        typeof suppliedHome === 'string' && win32.relative(user.homedir, suppliedHome) === ''
      : typeof user.homedir === 'string' && posix.isAbsolute(user.homedir) &&
        Number.isSafeInteger(user.uid) && user.uid >= 0 &&
        (suppliedHome === undefined || user.homedir === suppliedHome);
    if (!validHome || env.CODEX_HOME) throw new Error('无法确认默认的 Codex 数据目录。');
    return user;
  }

  async function inspect() {
    const user = checkedUser();
    if (platform === 'win32') {
      const { running, executable, instance } = windowsInspector
        ? await windowsInspector({}).catch(() => { throw new Error('无法核对 Windows 官方应用或当前桌面会话。'); })
        : JSON.parse(await windowsOutput(run, env, windowsPackage + windowsInspection));
      if (typeof running !== 'boolean' || typeof executable !== 'string' || !windowsExecutable.test(executable) ||
          win32.normalize(executable) !== executable || (instance !== null && (!running || !validWindowsInstance(instance)))) {
        throw new Error('无法确认 Windows 官方安装和 Desktop 状态。');
      }
      return { running, executable, instance };
    }

    await verifyMacBundle(run, resolvePath, executableAccess);
    const output = await command('/bin/ps', ['-ww', '-axo', 'uid=,pid=,comm=']);
    const { running, pid } = macDesktopState(output, user.uid);
    const instance = pid === null ? null : await inspectMacInstance(command, user.uid, pid, macApp, macDesktop).catch(() => null);
    return { running, executable: macCodex, instance };
  }

  async function owners(threadId) {
    if (typeof threadId !== 'string' || threadId.length !== 36 || !uuid.test(threadId)) {
      throw new Error('会话 ID 无效。');
    }
    const id = threadId.toLowerCase();
    const { homedir: home } = checkedUser();
    if (platform === 'win32') return windowsOwners(await queryLock(home, id));

    const codex = posix.join(home, '.codex');
    const directory = posix.join(codex, 'thread-writer-locks');
    if (await resolvePath(home) !== home) throw new Error('无法确认 macOS 用户目录。');
    if (!await readPath(codex, stat, resolvePath, true) || !await readPath(directory, stat, resolvePath, true)) return [];
    const file = posix.join(directory, id + '.lock');
    const before = await readPath(file, stat, resolvePath, false);
    if (!before) return [];
    const holders = await macOwners(file, run);
    const after = await readPath(file, stat, resolvePath, false);
    if (!after || before.dev !== after.dev || before.ino !== after.ino) {
      throw new Error('检查期间会话写锁发生变化。');
    }
    return holders;
  }

  async function reopen() {
    checkedUser();
    if (platform === 'win32') {
      if ((await windowsOutput(run, env, openWindows)).trim() !== 'opened') throw new Error('无法打开官方 Desktop。');
      return;
    }
    await verifyMacBundle(run, resolvePath, executableAccess);
    await commandOutput(run, '/usr/bin/open', ['-a', macApp]);
  }

  async function requestQuit(info) {
    const manual = {
      requested: false,
      reason: platform === 'win32'
        ? '无法确认官方 Codex Desktop 收到退出请求。请在电脑的系统托盘中退出 Codex。'
        : '无法确认官方 ChatGPT Desktop 收到退出请求。请在 Mac 的应用菜单中退出 ChatGPT。'
    };
    if (info?.running !== true) return manual;
    try {
      const user = checkedUser();
      if (platform === 'win32') {
        if (typeof info.executable !== 'string' || !windowsExecutable.test(info.executable) ||
            win32.normalize(info.executable) !== info.executable || !validWindowsInstance(info.instance)) return manual;
        const result = (await windowsOutput(run, env, windowsPackage + windowsQuitScript(info, windowsTrayQuitScript))).trim();
        if (result === 'changed') return { requested:false, reason:'电脑刚有新的活动，已停止退出。请重新接管。' };
        if (result === 'quit-requested') {
          return { requested: true, reason: '已请求官方 Codex Desktop 退出，正在核对退出状态。' };
        }
        if (result === 'window-close-requested') {
          return { requested: true, reason: '已请求关闭 Codex 窗口。如果电脑端仍在运行，请在系统托盘中退出 Codex。' };
        }
        return manual;
      }
      if (info.executable !== macCodex || !validMacInstance(info.instance) || !info.instance.startsWith(user.uid + ':')) return manual;
      const current = await inspect();
      if (!current.running || current.instance !== info.instance) return manual;
      if (info.macEvidence && !await recheckMacIdle({
        home:user.homedir,instance:info.instance,host:{writerScope:macWriterScope,owners},
        macEvidence:info.macEvidence,witnesses:info.witnesses
      })) return {requested:false,changed:true,reason:'电脑刚有新的活动，已停止退出。请重新接管。'};
      if (!info.macEvidence && info.witnesses) return manual;
      if (await requestMacQuit(command, info.instance, user.uid, macApp, macDesktop)) {
        return { requested: true, reason: '已请求官方 ChatGPT Desktop 退出，正在核对退出状态。' };
      }
    } catch {
      return manual;
    }
    return manual;
  }

  async function running() {
    if (platform === 'win32' && process.platform === 'win32' && await desktopPresent({}) === false) return false;
    return (await inspect()).running;
  }
  return { platform, inspect, running, owners, reopen, requestQuit, writerScope: macWriterScope,
    writersReleased: () => writersReleased(checkedUser().homedir, owners) };
}
