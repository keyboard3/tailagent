const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createWindowsSharedGuard({ snapshot, owners }) {
  return async function guard(id) {
    if (typeof id !== 'string' || id.length !== 36 || !uuidPattern.test(id)) {
      return { ok: false, reason: '会话 ID 无效。' };
    }

    try {
      const { serverPid, generation } = await snapshot() ?? {};
      if (!Number.isSafeInteger(serverPid) || serverPid < 1 ||
          typeof generation !== 'string' || !generation.trim()) {
        return { ok: false, reason: '无法确认共享服务连接。' };
      }

      const holders = await owners(id.toLowerCase());
      if (!Array.isArray(holders)) throw new Error('Invalid lock owners');
      for (const pid of holders) {
        if (pid !== serverPid) {
          return { ok: false, reason: '发现其他进程打开了会话写锁文件。' };
        }
      }

      const current = await snapshot();
      if (current?.serverPid !== serverPid || current.generation !== generation) {
        return { ok: false, reason: '共享服务连接已变化，请刷新后重试。' };
      }
      return {
        ok: true,
        reason: holders.length ? '仅共享服务打开了会话写锁文件。' : '未发现打开会话写锁文件的进程。'
      };
    } catch {
      return { ok: false, reason: '无法核对共享服务或会话写锁状态。' };
    }
  };
}
