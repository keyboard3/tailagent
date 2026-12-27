import {readFile, writeFile, unlink, lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ensureWindowsPrivateRoot,warmWindowsFiles} from './windows-files.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const unavailable=()=>Object.assign(new Error('无法核对本地提交记录。请检查私有目录。'),{statusCode:503});
const write={flag:'wx',mode:0o600,flush:true};

// One durable per-thread barrier in addition to a permanent client ID tombstone.
// Only an exact history match or a definite pre-dispatch rejection releases it.
export function createWindowsLedger(root=fileURLToPath(new URL('../.local/submissions/',import.meta.url)),
  ensure=ensureWindowsPrivateRoot) {
  const file=id=>join(root,'pending-'+id);
  async function pending(id) {
    try {
      if (!uuid.test(id)) throw unavailable();
      try { await lstat(root); } catch (error) { if (error.code==='ENOENT') return; throw error; }
      await ensure(root);
      try {
        const stat=await lstat(file(id));
        if (!stat.isFile() || stat.nlink!==1 || stat.size!==36) throw unavailable();
        const value=await readFile(file(id),'utf8');
        if (!uuid.test(value)) throw unavailable();
        return value;
      } catch (error) { if (error.code!=='ENOENT') throw error; }
    } catch { throw unavailable(); }
  }
  async function clear(id,clientId) {
    if (await pending(id)===clientId) await unlink(file(id));
  }
  async function known(clientId) {
    if (!uuid.test(clientId)) throw unavailable();
    // Compile during preflight, without reserving or writing anything.
    if (ensure===ensureWindowsPrivateRoot) warmWindowsFiles();
    try {
      await lstat(join(root,clientId));
      await ensure(root);
      return true;
    } catch (error) {
      if (error.code==='ENOENT') return false;
      throw unavailable();
    }
  }
  async function reserve(id,clientId) {
    if (!uuid.test(id) || !uuid.test(clientId)) throw unavailable();
    try {
      await ensure(root);
      await writeFile(join(root,clientId),'',write);
      await writeFile(file(id),clientId,write);
      return true;
    } catch (error) {
      if (error.code==='EEXIST') return false;
      throw unavailable();
    }
  }
  return {pending,reserve,clear,known};
}
