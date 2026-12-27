function problem(statusCode, publicMessage) {
  return Object.assign(new Error(publicMessage), { statusCode, publicMessage });
}

export function normalizeThreadName(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value)) return null;
  const name = value.trim();
  return name && name.length <= 240 ? name : null;
}

export function threadName(value) {
  const name = normalizeThreadName(value);
  if (!name) throw problem(400, '请输入 1 至 240 个字符的会话名称。');
  return name;
}

export async function setThreadName(name, write, read) {
  try {
    await write();
  } catch (error) {
    if (error?.dispatched === false && error.statusCode) throw error;
    if (error?.dispatched === false || error?.rpcCode === -32601)
      throw problem(503, '当前官方服务无法更新会话名称。');
    if ([-32600, -32602].includes(error?.rpcCode))
      throw problem(409, '官方服务拒绝更新会话名称。');
    // A lost acknowledgement is ambiguous. Read back once without replaying the write.
  }
  const actual = await read().catch(() => null);
  return { state: actual === name ? 'confirmed' : 'unknown', name };
}
