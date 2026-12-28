import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const desktopExecutable = '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
const aperitifExecutable = /^\/Applications\/ChatGPT\.app\/Contents\/Frameworks\/Codex Framework\.framework\/Versions\/[^/]+\/Helpers\/Codex \(Aperitif\)\.app\/Contents\/MacOS\/Codex \(Aperitif\)$/;
const bundledCodex = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

async function runCommand(file, args) {
  return (await exec(file, args, { encoding: 'utf8', timeout: 3_000, maxBuffer: 4 * 1024 * 1024 })).stdout;
}

function parseProcesses(output, writer) {
  const format = writer
    ? /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(.+)$/
    : /^\s*(\d+)\s+(\d+)\s+(.+)$/;
  return new Map(output.trim().split('\n').map((line) => {
    const match = line.match(format);
    if (!match) throw new Error('Unrecognized ps output');
    const [, pid, parent] = match;
    const process = { pid, parent, executable: match.at(-1) };
    if (writer) Object.assign(process, { uid: Number(match[3]), start: match[4] });
    return [pid, process];
  }));
}

function address(value) {
  return value.toLowerCase().replace(/^0+(?=.)/, '');
}

function parseSockets(output) {
  if (!/^\s*Address\s+Type\b.*\bConn\b.*\bprocess:pid\b.*\bAddr\s*$/m.test(output)) {
    throw new Error('Unrecognized netstat output');
  }
  const sockets = new Map();
  for (const line of output.split('\n')) {
    // The owner can contain spaces or colons. The address is the rest of the line.
    const match = line.match(/^\s*([0-9a-f]+)\s+stream(?:\s+\S+){3}\s+([0-9a-f]+)(?:\s+\S+){6}\s+(.*):(\d+)\s+[0-9a-f]+\s+([0-9a-f]+)(?:\s+\S+){6}(?:\s+(.+))?$/i);
    if (!match) continue;
    const [, id, peer, , pid, options, path] = match;
    const key = address(id);
    if (key === '0') continue;
    sockets.set(key, sockets.has(key) ? null : {
      id: key,
      peer: address(peer),
      pid,
      listening: Boolean(Number.parseInt(options, 16) & 2),
      path
    });
  }
  return sockets;
}

function connectedPeer(socket, sockets) {
  if (!socket || socket.listening || socket.peer === socket.id) return undefined;
  const peer = sockets.get(socket.peer);
  if (peer && !peer.listening && peer.peer === socket.id) return peer;
}

function parseStdioPeers(output, pid) {
  const lines = output.trim().split('\n');
  if (lines.shift() !== 'p' + pid || lines.some((line) => line.startsWith('p'))) return [];
  const descriptors = lines.join('\n').match(/^f[01]\ntunix\nn->0x[0-9a-f]+$/gim) ?? [];
  if (descriptors.length !== 2 || descriptors[0][1] === descriptors[1][1]) return [];
  return descriptors.map((record) => address(record.split('0x')[1]));
}

async function canonicalize(path, resolvePath) {
  try {
    return await resolvePath(path);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    return undefined;
  }
}

export async function inspectDesktop(socketPath, {
  platform = process.platform,
  run = runCommand,
  resolvePath = realpath,
  writerDesktopPid
} = {}) {
  if (platform !== 'darwin') {
    return { mode: 'unknown', reason: '当前系统不支持 macOS Desktop 连接诊断。' };
  }
  try {
    const writerCheck = writerDesktopPid !== undefined;
    const columns = writerCheck ? 'pid=,ppid=,uid=,lstart=,comm=' : 'pid=,ppid=,comm=';
    const processes = parseProcesses(await run('/bin/ps', ['-ww', '-axo', columns]), writerCheck);
    const desktop = [...processes.values()].filter(({ executable }) => executable === desktopExecutable);
    if (desktop.length === 0) return { mode: 'not-running', reason: '未发现官方 ChatGPT Desktop 进程。' };
    if (desktop.length !== 1) return { mode: 'unknown', reason: '发现多个 Desktop 主进程，无法确认当前连接。' };
    if (writerCheck && desktop[0].pid !== String(writerDesktopPid)) {
      return { mode: 'unknown', reason: 'Desktop 主进程已变化。' };
    }

    const sockets = parseSockets(await run('/usr/sbin/netstat', ['-anv', '-f', 'unix']));
    const helpers = new Set([...processes.values()]
      .filter(({ parent, executable }) => parent === desktop[0].pid && aperitifExecutable.test(executable))
      .map(({ pid }) => pid));

    // An accepted socket and its listener must belong to the same app-server.
    const target = await canonicalize(socketPath, resolvePath);
    const canonicalPaths = new Map();
    const matchesTarget = async (path) => {
      if (!target || !path || !isAbsolute(path)) return false;
      if (!canonicalPaths.has(path)) canonicalPaths.set(path, await canonicalize(path, resolvePath));
      return canonicalPaths.get(path) === target;
    };
    const appServerArgs = async (pid) => {
      const output = (await run('/bin/ps', ['-ww', '-p', pid, '-o', 'command='])).trim();
      return output.match(/(?:^|\s)app-server(?:\s|$)(.*)$/)?.[1];
    };
    const listeners = [];
    for (const socket of sockets.values()) {
      if (!socket?.listening) continue;
      if (basename(processes.get(socket.pid)?.executable ?? '') !== 'codex' &&
          !(writerCheck && (socket.path === socketPath || socket.path === target))) continue;
      if (await matchesTarget(socket.path)) listeners.push(socket);
    }

    let shared = false;
    let daemonListener;
    if (listeners.length === 1) {
      const listener = listeners[0];
      const daemon = processes.get(listener.pid);
      if (daemon && isAbsolute(daemon.executable) && basename(daemon.executable) === 'codex') {
        if (writerCheck && (listener.path === socketPath || listener.path === target)) {
          daemonListener = { ...daemon, socket: listener.id, path: target };
        }
        for (const socket of sockets.values()) {
          if (socket?.pid !== daemon.pid) continue;
          const peer = connectedPeer(socket, sockets);
          if (peer && helpers.has(peer.pid)) daemonListener = undefined;
          if (peer && helpers.has(peer.pid) &&
              (await matchesTarget(socket.path) || await matchesTarget(peer.path)) &&
              await appServerArgs(daemon.pid) !== undefined) {
            shared = true;
            break;
          }
        }
      }
    }

    let serverPid;
    let writer;
    for (const server of processes.values()) {
      if (server.executable !== bundledCodex || !helpers.has(server.parent)) continue;
      const args = await appServerArgs(server.pid);
      if (args === undefined) continue;
      const listeners = [...args.matchAll(/(?:^|\s)--listen(?:=|\s+)(\S+)/g)];
      if (listeners.some(([, endpoint]) => endpoint !== 'stdio://')) continue;
      const descriptors = await run('/usr/sbin/lsof', ['-nP', '-a', '-p', server.pid, '-d', '0,1', '-Fpfnt']);
      const peers = parseStdioPeers(descriptors, server.pid);
      if (peers.length === 2 && peers.every((id) => {
        const helperSocket = sockets.get(id);
        return helperSocket?.pid === server.parent && connectedPeer(helperSocket, sockets)?.pid === server.pid;
      })) {
        if (serverPid !== undefined) {
          return { mode: 'unknown', reason: '发现多个独立 app-server，无法确认 Desktop 当前使用哪条连接。' };
        }
        serverPid = Number(server.pid);
        if (writerCheck) {
          writer = {
            desktop: desktop[0],
            helper: processes.get(server.parent),
            server,
            peers,
            daemon: daemonListener
          };
        }
      }
    }

    if (shared && serverPid !== undefined) {
      return { mode: 'unknown', reason: '同时发现共享连接和独立 app-server，无法确认 Desktop 当前使用哪条连接。' };
    }
    if (shared) return { mode: 'shared',
      ...(processes.get(listeners[0].pid)?.executable === bundledCodex ? { serverPid: Number(listeners[0].pid) } : {}), reason: '官方 Desktop 的 Aperitif 已连接到配置的共享 app-server。' };
    if (serverPid !== undefined) {
      return { mode: 'independent', reason: '官方 Desktop 的 Aperitif 通过标准输入输出连接到内嵌 app-server。', serverPid,
        ...(writer && { writer }) };
    }
    return { mode: 'unknown', reason: '未获得足够的 Desktop app-server 连接证据。' };
  } catch {
    return { mode: 'unknown', reason: '无法读取或核对 macOS 进程及套接字状态。' };
  }
}

export async function verifyManagedListener(socketPath, pid, { run = runCommand, resolvePath = realpath } = {}) {
  const target = await resolvePath(socketPath);
  const sockets = parseSockets(await run('/usr/sbin/netstat', ['-anv', '-f', 'unix']));
  const listeners = [];
  for (const socket of sockets.values()) {
    // netstat exposes the bound address. Do not resolve unrelated system sockets.
    if (socket?.listening && (socket.path === target || socket.path === socketPath)) listeners.push(socket);
  }
  if (listeners.length !== 1 || listeners[0].pid !== String(pid)) return false;
  const processes = parseProcesses(await run('/bin/ps', ['-ww', '-axo', 'pid=,ppid=,comm=']));
  const server = processes.get(String(pid));
  if (server?.executable !== bundledCodex || server.parent !== '1') return false;
  const command = await run('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command=']);
  return command.trim() === bundledCodex + ' app-server --listen unix://' + socketPath;
}
