import { discoverWindowsDesktop } from './windows-desktop.mjs';
import { windowsPath } from './windows-files.mjs';
import { activateWindowsUri, queryWindowsLock } from './windows-lock.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const generation = /^([1-9]\d*)\/([1-9]\d*)\/([1-9]\d*)\/[A-F0-9]{64}$/;
const fields = ['home', 'executable', 'desktopVersion', 'generation', 'session'];

function validPid(pid) {
  return Number.isInteger(pid) && pid > 0 && pid <= 0xffffffff;
}

function classify({probe, owners}, child) {
  if (!validPid(probe) || probe === child) throw new Error();
  if (owners === null) {
    return {ok:true, loaded:false, reason:'未发现会话写锁文件。'};
  }
  if (!Array.isArray(owners) || !owners.every(validPid) || !owners.includes(probe)) {
    throw new Error();
  }
  if (owners.some(pid => pid !== probe && pid !== child)) {
    return {ok:false, reason:'发现其他进程打开了会话写锁文件。'};
  }
  if (owners.includes(child)) {
    return {ok:true, loaded:true, reason:'仅 Desktop 内嵌服务打开了会话写锁文件。'};
  }
  return {ok:true, loaded:false, reason:'未发现其他进程打开会话写锁文件。'};
}

export function createWindowsGuard({
  discover = discoverWindowsDesktop,
  query = queryWindowsLock,
  activate = activateWindowsUri
} = {}) {
  async function verify(id, desktop) {
    if (typeof id !== 'string' || id.length !== 36 || !uuid.test(id) ||
        desktop?.session !== 'interactive' || windowsPath(desktop.home) !== desktop.home) {
      throw new Error();
    }
    const current = await discover();
    if (!fields.every(key => current[key] && desktop[key] === current[key])) throw new Error();
    const [, parent, child, ticks] = generation.exec(current.generation);
    if (!validPid(+parent) || !validPid(+child) || parent === child) throw new Error();
    return {parent:+parent, child:+child, ticks, id:id.toLowerCase(), home:current.home};
  }

  async function windowsGuard(id, desktop) {
    try {
      const target = await verify(id, desktop);
      const result = classify(await query(target.home, target.id), target.child);
      // A restart or PID reuse during the native query invalidates the sample.
      if (result.ok) await verify(id, desktop);
      return result;
    } catch {
      return {ok:false, reason:'无法核对 Desktop 或会话写锁状态。'};
    }
  }

  async function ownsThread(id, desktop, pid) {
    const target = await verify(id, desktop);
    if (!validPid(pid) || pid === target.child || pid === target.parent) return false;
    const state = classify(await query(target.home, target.id), pid);
    if (!state.ok || !state.loaded) return false;
    await verify(id, desktop);
    return true;
  }

  async function openThread(id, desktop) {
    const target = await verify(id, desktop);
    await activate({parent:target.parent,child:target.child,ticks:target.ticks,
      uri:'codex://threads/' + target.id});
  }

  async function wakeWindows(id, desktop) {
    try {
      const target = await verify(id, desktop);
      await activate({
        parent:target.parent, child:target.child, ticks:target.ticks,
        uri:'codex://threads/wake/' + target.id
      });
    } catch {
      throw new Error('无法确认 Desktop 唤醒请求已提交。');
    }
  }

  return {windowsGuard, wakeWindows, ownsThread, openThread};
}

export const {windowsGuard, wakeWindows, ownsThread, openThread} = createWindowsGuard();
