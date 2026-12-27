import { lstat, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

const second = 1_000_000_000n;
const uuid7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export class MacBusy extends Error {}
export class UnknownWriter extends Error {}
const guardian = '{"subagent":{"other":"guardian"}}';

function verify(condition) {
  if (!condition) throw new Error('Incomplete Mac writer evidence');
}

export async function stamp(path, directory = false) {
  const st = await lstat(path, {bigint:true});
  verify(st.ino > 0n && (directory ? st.isDirectory() : st.isFile() && st.nlink === 1n));
  verify(await realpath(path) === path);
  return {path, directory, dev:String(st.dev), ino:String(st.ino), born:String(st.birthtimeNs),
    modified:String(st.mtimeNs), changed:String(st.ctimeNs), size:String(st.size)};
}

// A timestamp by itself is never sufficient. Only pair a newly minted UUID
// with a single, immediately preceding, independently verified child writer.
export function pairLocks(stamps, missing, now = Date.now()) {
  const paired = new Set();
  const pairs = new Map();
  for (const id of missing) {
    const entry = stamps.get(id);
    verify(uuid7.test(id) && entry.size === '0' && entry.born === entry.modified);
    const born = BigInt(entry.born);
    const uuidMs = BigInt('0x' + id.replaceAll('-', '').slice(0,12));
    verify(born >= uuidMs * 1_000_000n && born - uuidMs * 1_000_000n < second);
    verify(BigInt(now) * 1_000_000n - born >= 60n * second);
    const candidates = [...stamps].filter(([other, value]) =>
      other !== id && BigInt(value.born) >= born - second && BigInt(value.born) <= born);
    verify(candidates.length === 1);
    const [child, prev] = candidates[0];
    verify(BigInt(prev.born) < born && !missing.has(child) && !paired.has(child));
    paired.add(child);
    pairs.set(id, child);
  }
  return pairs;
}

// Inspect filenames only. A rollout that has appeared ahead of its index,
// including archived and compressed variants, rules out the exception.
async function checkNames(root, missing, witnesses) {
  const pattern = /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/ig;
  const dirs = [[join(root,'sessions'),3], [join(root,'archived_sessions'),0]];
  let count = 0;
  while (dirs.length) {
    const [path,depth] = dirs.pop();
    verify(++count <= 2048);
    const before = await stamp(path,true);
    for (const file of await readdir(path, {withFileTypes:true})) {
      verify(!file.isSymbolicLink());
      if (file.isDirectory()) {
        verify(depth > 0);
        dirs.push([join(path,file.name),depth-1]);
      } else {
        verify(file.isFile());
        for (const id of file.name.match(pattern) ?? []) verify(!missing.has(id.toLowerCase()));
      }
    }
    witnesses.push(before);
  }
}

function historyReader(history) {
  const latest = history.prepare('SELECT turn_id, status, completed_at FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1');
  const evidence = ['thread_items','thread_realtime_items','thread_history_projection_state'].map(table =>
    history.prepare('SELECT 1 FROM '+table+' WHERE thread_id=? LIMIT 1'));
  return (id, allowProjection = false) => {
    const turn = latest.get(id);
    if (turn) return turn;
    for (const query of evidence.slice(0, allowProjection ? 2 : 3)) verify(!query.get(id));
    return null;
  };
}

export async function classifyMacWriters({root, scope, held, state, goals, history, account}) {
  const {serverPid,daemonPid} = scope;
  verify(Number.isSafeInteger(serverPid) && serverPid > 0);
  verify(daemonPid === null || (Number.isSafeInteger(daemonPid) && daemonPid > 0 && daemonPid !== serverPid));
  const desktop = new Map(), missing = new Set(), stamps = new Map(), facts = new Map();
  const witnesses = [];
  const lookup = state.prepare('SELECT source,archived,creator_user_id,creator_account_id FROM threads WHERE id=?');
  const goal = goals.prepare('SELECT 1 FROM thread_goals WHERE thread_id=?');
  const latest = historyReader(history);
  let separate = 0, active = 0;
  for (const [id,owners] of held) {
    if (owners.length !== 1) throw new UnknownWriter();
    if (owners[0] === daemonPid) { separate++; continue; }
    if (owners[0] !== serverPid) throw new UnknownWriter();
    const entry = await stamp(join(root,'thread-writer-locks',id+'.lock'));
    stamps.set(id,entry);
    witnesses.push(entry);
    const row = lookup.get(id);
    if (!row) {
      verify(!goal.get(id) && !latest(id));
      missing.add(id);
      continue;
    }
    desktop.set(id,owners);
    const turn = latest(id,true);
    if (turn && !['completed','interrupted','failed'].includes(turn.status)) active++;
    if (row.source === guardian && !turn) {
      verify(!goal.get(id) && row.archived === 0);
      facts.set(id,{guardian:true});
    }
  }
  if (missing.size) {
    const pairs = pairLocks(stamps,missing);
    const edge = state.prepare('SELECT parent_thread_id,status FROM thread_spawn_edges WHERE child_thread_id=?');
    for (const [id,child] of pairs) {
      const row = lookup.get(child);
      const spawn = JSON.parse(row.source)?.subagent?.thread_spawn;
      verify(spawn?.parent_thread_id && row.archived === 0 && !goal.get(child));
      const edges = edge.all(child);
      verify(edges.length === 1 && edges[0].parent_thread_id === spawn.parent_thread_id && edges[0].status === 'open');
      const parent = lookup.get(spawn.parent_thread_id);
      verify(parent?.creator_user_id === account.userId && parent.creator_account_id === account.accountId);
      const turn = latest(child);
      if (turn?.status === 'inProgress') throw new MacBusy();
      verify(turn?.status === 'completed' && turn.completed_at && turn.turn_id);
      facts.set(child,{parent:spawn.parent_thread_id,turn:turn.turn_id,companion:id});
    }
    await checkNames(root, missing, witnesses);
  }
  return {desktop,facts,witnesses,counts:{desktop:desktop.size,separate,active,paired:missing.size,
    guardian:[...facts.values()].filter(f=>f.guardian).length}};
}

// The Guardian initialization shape is deliberately exact; arbitrary compaction or
// metadata after an actual turn cannot become a substitute for completion.
export function checkGuardianInit(buffer, bounded, id, history) {
  const text = new TextDecoder('utf-8',{fatal:true}).decode(buffer);
  verify(!bounded && text.endsWith('\n'));
  const lines = text.slice(0,-1).split('\n');
  verify(lines.length === 3);
  const [meta,initial,settings] = lines.map(line=>JSON.parse(line));
  verify(meta.type === 'session_meta' && meta.payload.id === id &&
    JSON.stringify(meta.payload.source) === guardian &&
    initial.type === 'response_item' && initial.payload.type === 'compaction' &&
    settings.type === 'event_msg' && settings.payload.type === 'thread_settings_applied' &&
    settings.payload.thread_id === id);
  // A compaction is opaque. Check the source turn through metadata only.
  const item = initial.payload;
  const link = item.internal_chat_message_metadata_passthrough;
  const shape = (value,keys) => value && Object.keys(value).sort().join(',') === keys;
  verify(shape(item,'encrypted_content,id,internal_chat_message_metadata_passthrough,type') &&
    typeof item.id === 'string' && item.id.startsWith('cmp_') &&
    typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0 &&
    shape(link,'turn_id') && typeof link.turn_id === 'string' && uuid7.test(link.turn_id) &&
    shape(settings.payload,'thread_id,thread_settings,type') &&
    shape(settings.payload.thread_settings,'approval_policy,approvals_reviewer,collaboration_mode,cwd,disabled_plugin_ids,guardian_retention,model,model_provider_id,permission_profile,personality,reasoning_effort,reasoning_summary,requested_approvals_reviewer,runtime_workspace_roots,service_tier'));
  const matches = history.prepare('SELECT thread_id,status,completed_at FROM thread_turns WHERE turn_id=? LIMIT 2').all(link.turn_id);
  verify(matches.length === 1 && matches[0].thread_id !== id &&
    matches[0].status === 'completed' && matches[0].completed_at);
}
