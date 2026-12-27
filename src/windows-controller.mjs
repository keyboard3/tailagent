// The only desktop actions exposed to the mobile client. Never accept an RPC
// method, UI selector, path, URL, command or approval response over HTTP.
function reject(statusCode,message) {
  throw Object.assign(new Error(message),{statusCode});
}
function requireState(ok,message='会话状态已变化，请重新打开会话核对。') {
  if (!ok) reject(409,message);
}
const modelName = value => typeof value==='string' && /^[\w./:-]{1,160}$/.test(value);
const effortName = value => typeof value==='string' && /^[\w-]{1,32}$/.test(value);
export function validControl(data) {
  if (!data || typeof data!=='object' || Array.isArray(data)) return false;
  const keys=Object.keys(data);
  if (data.action==='open') return keys.length===1 && keys[0]==='action';
  if (data.action==='cancel') return keys.length===2 && typeof data.key==='string' &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.key);
  return ['settings','defer'].includes(data.action) && keys.length===6 &&
    keys.sort().join(',')==='action,effort,expectedEffort,expectedModel,model,turnId' &&
    modelName(data.model) && effortName(data.effort) &&
    (data.expectedModel===null || modelName(data.expectedModel)) &&
    (data.expectedEffort===null || effortName(data.expectedEffort)) &&
    typeof data.turnId==='string' && /^[\w-]{1,128}$/.test(data.turnId);
}

export async function controlDesktop(input,adapter) {
  if (!validControl(input)) reject(400,'不支持的桌面操作或参数。');
  if (input.action==='cancel') {
    await adapter.authorize();
    adapter.cancel(input.key);
    return {state:'cancelled'};
  }
  if (input.action==='open') {
    await adapter.authorize();
    // A successful URI dispatch is not proof that a window became visible.
    try { await adapter.open(); return {state:'requested'}; }
    catch { return {state:'unknown'}; }
  }
  const {model,effort,expectedModel,expectedEffort,turnId}=input;
  const matches = (thread,m,e) => (thread?.model??null)===m && (thread?.reasoningEffort??null)===e;
  await adapter.preflight(turnId);
  const {models}=await adapter.models();
  requireState(models.some(entry=>entry.id===model && entry.efforts.includes(effort)),
    '当前账号不支持这个模型或思考强度。请重新选择。');
  const previous=await adapter.read();
  requireState(previous.status?.type==='notLoaded' && matches(previous,expectedModel,expectedEffort));
  if (matches(previous,model,effort)) return {state:'confirmed',model,effort};
  const free=await adapter.unowned();
  if (input.action==='defer' && free===false) return {state:'waiting'};
  requireState(free,'桌面端正在使用此会话，请重新打开面板预约更改。');
  // Acquiring the writer is itself sensitive. Recheck account membership,
  // rollout completion and queue after the (possibly slow) model discovery.
  await adapter.preflight(turnId);
  requireState(await adapter.unowned(),'该会话已被占用，请在电脑上更改模型。');
  const resumed=await adapter.resume();
  requireState(resumed?.id===previous.id && resumed.status?.type==='idle' && !resumed.ephemeral &&
    matches(resumed,expectedModel,expectedEffort));
  requireState(await adapter.owns(),'无法确认独占会话，未修改模型。');
  await adapter.checkIdle(turnId);
  const current=await adapter.read();
  requireState(current.status?.type==='idle' && matches(current,expectedModel,expectedEffort));
  requireState(await adapter.owns(),'会话写锁已变更，未修改模型。');
  try {
    await adapter.apply(model,effort);
    // Close the transient writer and re-read through a completely new,
    // authenticated connection. Never retry a possibly applied mutation.
    await adapter.authorize();
    const saved=await adapter.read();
    return matches(saved,model,effort) ? {state:'confirmed',model,effort} : {state:'unknown'};
  } catch (error) {
    if (error.scopeChanged) throw error;
    return {state:'unknown'};
  }
}
