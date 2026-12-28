import { homedir } from 'node:os';
import { join } from 'node:path';
import { inspectDesktop } from './desktop.mjs';
import { probeDaemon } from './probe.mjs';
import { windowsDoctor } from './windows-connection.mjs';
import { runCheck } from './lifecycle.mjs';

const socket = join(homedir(), '.codex', 'app-server-control', 'app-server-control.sock');
const [command, ...args] = process.argv.slice(2);
const messages = {
  'daemon-unavailable': '共享服务不可用，请检查官方 daemon 状态。不会自动启动服务。',
  'not-running': '未检测到 Desktop。请正常打开 Desktop。',
  'unknown': '无法确认当前连接，请检查 Desktop 启动方式和系统权限。',
  'independent': 'Desktop 使用独立服务。可逐会话检查写入条件。',
  'shared': 'Desktop 已连接共享服务。可逐会话检查共享控制权限。'
};

if (command !== 'doctor' || args.some(a => a !== '--json')) {
  console.error('Usage: node src/cli.mjs doctor [--json]');
  process.exitCode = 2;
} else if (process.platform === 'win32') {
  const result = await windowsDoctor();
  if (args.includes('--json')) console.log(JSON.stringify(result));
  else {
    console.log(result.message);
    if (result.state === 'connected') {
      console.log(result.source, result.desktopVersion, '· App Server', result.version, '·', result.transport);
      console.log('本次仅检查连接和读取。能否发送取决于各会话的写入条件。');
    }
  }
  if (result.state !== 'connected') process.exitCode = 1;
} else {
  let result;
  try {
    if (process.platform !== 'darwin') throw new Error('unsupported');
    result = await runCheck({socket, probe: probeDaemon, inspect: inspectDesktop});
  } catch {
    result = {state: 'unknown', reason: 'macOS inspection failed'};
  }
  if (args.includes('--json')) console.log(JSON.stringify(result));
  else {
    console.log(messages[result.state]);
    if (result.daemon?.ok) console.log('App Server', result.daemon.version, '· 已加载会话', result.daemon.loadedCount);
    const reason = result.desktop?.reason ?? result.daemon?.reason ?? result.reason;
    if (reason) console.log(reason);
  }
  if (result.state !== 'independent' && !(result.state === 'shared' && result.desktop.serverPid)) process.exitCode = 1;
}
