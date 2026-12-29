import { basename } from 'node:path';
import { safePath } from './change-preview.mjs';

function fileName(path) {
  const name = basename(safePath(path));
  return name && name !== '..' && name !== '.' && name.length <= 120 &&
    !/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name) ? name : undefined;
}

const safeTitle = value => typeof value === 'string' && value.isWellFormed() &&
  value.length <= 80 && !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value) &&
  value.trim() ? value.trim() : undefined;

export function cuaToolInfo(item) {
  if (item?.type !== 'mcpToolCall' || item.server !== 'cua_repl' || item.tool !== 'js') return;
  const title = safeTitle(item.arguments?.title);
  if (!title) return;
  const surface = item.result?._meta?.['codex/toolSurface'];
  let icon = 'computer';
  if (surface?.kind === 'browserUse') icon = 'browser';
  else if (surface?.kind === 'computerUse' &&
      (surface.app?.kind === 'appId' && surface.app.appId === 'com.apple.calculator' ||
       surface.app?.kind === 'displayName' && ['Calculator', '计算器'].includes(surface.app.displayName))) icon = 'calculator';
  return { title, icon };
}

function action(item) {
  if (item.type === 'contextCompaction') return {kind:'compact'};
  if (item.type === 'subAgentActivity' && ['started','completed'].includes(item.kind)) {
    const name = /^\/root\/([a-z][a-z0-9_]{0,39})$/.exec(item.agentPath)?.[1];
    return {kind:'agent', agent:name && name[0].toUpperCase() + name.slice(1)};
  }
  if (item.type === 'fileChange') {
    const changes = item.changes;
    return { kind: 'edit', file: Array.isArray(changes) && changes.length === 1 ? fileName(changes[0]?.path) : undefined };
  }
  if (item.type === 'webSearch') return {kind:'web'};
  if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall')
    return {kind:'tool', ...cuaToolInfo(item)};
  if (item.type === 'collabAgentToolCall') return {kind:'agent'};
}

function actions(item) {
  if (item.type !== 'commandExecution') return [action(item)];
  const commands = item.commandActions;
  // Only the whole command has a status. Never mark all subcommands running or failed.
  if (!Array.isArray(commands) || !commands.length || (commands.length > 1 && item.status !== 'completed'))
    return [{kind:'command'}];
  return commands.map(cmd => {
    if (cmd?.type === 'read') return {kind:'read', file:fileName(cmd.path || cmd.name)};
    if (cmd?.type === 'search') return {kind:'search'};
    if (cmd?.type === 'listFiles') return {kind:'list'};
    return {kind:'command'};
  });
}

// Preserve event order relative to public messages without exposing command text or results.
export function sharedSteps(turn, visible) {
  if (turn.hidden || turn.restricted) return [];
  const anchors = new Set(visible.map(item => item.id));
  const steps = [];
  let after = null;
  for (const item of turn.items) {
    if (anchors.has(item?.id)) { after = item.id; continue; }
    if (!item?.id || item.hidden || item.restricted ||
        (item.moderation?.display ? item.moderation.display.mode !== 'show' : item.moderation?.moderated)) continue;
    const state = item.type === 'subAgentActivity' ? (item.kind === 'completed' ? 'done' : 'started')
      : item.type === 'contextCompaction' && item.completedAtMs != null ? 'done'
      : (item.status === 'inProgress' || item.type === 'contextCompaction' && !item.status) && turn.status === 'inProgress' ? 'running'
      : item.status === 'completed' ? 'done'
      : ['failed','cancelled','canceled','declined','interrupted'].includes(item.status) ? 'failed' : 'unknown';
    for (const info of actions(item)) {
      if (!info) continue;
      const last = steps.at(-1);
      if (!info.title && last && !last.title && last.after === after && last.kind === info.kind && last.file === info.file &&
          last.agent === info.agent && last.state === state)
        last.count++;
      else steps.push({after, ...info, state, count:1});
    }
  }
  return steps;
}
