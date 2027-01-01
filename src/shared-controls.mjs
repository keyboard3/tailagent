import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { projectManager } from './owner-projects.mjs';
import { hashProjectKey, temporaryDirectory } from './shared-display.mjs';
import { checked, safe } from './project-folders.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('base64url');
function requireState(value, message) {
  if (!value) throw Object.assign(new Error(message), { statusCode: 409 });
}

const policies = new Map([
  ['read-only', { type: 'readOnly', networkAccess: false }],
  ['workspace-write', { type: 'workspaceWrite', writableRoots: [], networkAccess: false,
    excludeTmpdirEnvVar: true, excludeSlashTmp: true }],
  ['danger-full-access', { type: 'dangerFullAccess' }]
]);

export function settingView(s) {
  const sandbox = s.sandboxPolicy ?? s.sandbox;
  const access = [...policies].find(([, value]) => value.type === sandbox?.type)?.[0] ?? 'custom';
  const approval = typeof s.approvalPolicy === 'string' ? s.approvalPolicy : 'custom';
  const model = s.model ?? null, effort = s.effort ?? s.reasoningEffort ?? null;
  return { model, effort, access, approval,
    version: digest([model, effort, sandbox, s.approvalPolicy, s.activePermissionProfile]) };
}

export async function validateOptions(data, models, generation) {
  const { model, effort, access, approval } = data;
  if (model !== undefined || effort !== undefined) {
    const row = (await models(generation)).models.find(r => r.id === model);
    requireState(row && row.efforts.includes(effort), '模型或思考强度已不可用。');
  }
  if (access !== undefined) {
    requireState(policies.has(access), '请选择有效的执行权限。');
    requireState(access !== 'danger-full-access' || data.confirmFull === true, '请确认完全访问权限。');
  }
  if (approval !== undefined) requireState(['untrusted', 'on-request', 'never'].includes(approval), '无效审批策略。');
  return { model, effort, sandboxPolicy: policies.get(access), approvalPolicy: approval };
}

export function sharedControls({ client, identity, available, models, events, guard, recent, prepareInput }) {
  const loading = new Map();
  const replayAfter = new Map();
  let folders;
  async function authorize() {
    requireState(await available(), '共享连接已变化，请重新打开会话。');
  }
  async function catalog(verifySession = async () => {}, registeredOnly = false) {
    await authorize();
    const account = await identity(client);
    const verify = async () => {
      await verifySession();
      await authorize();
      requireState(digest(await identity(client)) === digest(account), '账号已变化，请重新选择项目。');
    };
    const key = digest([account, events.epoch]);
    const manager = projectManager({
      client, account, authorize: verify, alone: verify,
      registry: folders?.key === key ? folders.registry : undefined
    });
    folders = { key, registry: manager.registry };
    const rows = [manager.temporary];
    for (const thread of registeredOnly ? [] : await recent()) {
      const cwd = thread.cwd;
      if (typeof cwd !== 'string' || !isAbsolute(cwd) || !basename(cwd) || manager.isScratch(cwd) || temporaryDirectory(cwd) ||
          thread.attachedToThreadId != null || !await checked(cwd)) continue;
      rows.push({ cwd, name: basename(cwd), parent: basename(dirname(cwd)), projectId: thread.projectId ?? null, source: thread.id });
    }
    if ((process.env.TAILAGENT_PROJECT_ROOTS ?? process.env.MOBIDESK_PROJECT_ROOTS) !== undefined) {
      rows.push(...await manager.catalog());
    } else {
      // Existing Desktop projects only. Keep folder browsing and creation scoped to the configured roots.
      const registered = await manager.registered().catch(() => []);
      for (const row of registered) {
        const path = relative(homedir(), row.cwd);
        const parts = path.split(sep);
        // Codex keeps its own worktrees under a hidden directory. No other hidden paths qualify.
        const worktree = parts.length >= 4 && parts[0] === '.codex' && parts[1] === 'worktrees';
        if (isAbsolute(path) || !parts.slice(worktree ? 2 : 0).every(safe) || temporaryDirectory(row.cwd)) continue;
        if (await checked(row.cwd)) rows.push(row);
      }
    }
    const choices = new Map();
    for (const row of rows) {
      const key = digest([account, row.projectId, row.cwd]);
      if (!choices.has(key)) choices.set(key, row);
      else if (row.primary) choices.get(key).primary = true;
    }
    return { manager, choices, verify };
  }
  async function options(includeModels = true) {
    const { choices, verify } = await catalog();
    const modelOptions = includeModels ? await models() : {};
    await verify();
    return { ...modelOptions, projects: [...choices].map(([key, r]) => ({
      key, name: r.name, parent: r.parent, temporary: !!r.temporary, source: r.source ?? '',
      ...(!r.temporary && { groupKey: hashProjectKey(r.projectId ? 'project:' + r.projectId : 'cwd:' + r.cwd) }),
      ...(r.primary && { primary: true })
    })) };
  }
  async function removeProject(key, confirm, verifySession, onDispatch) {
    const { manager, choices, verify } = await catalog(verifySession, true);
    const id = [...choices.values()].find(row => row.projectId && hashProjectKey('project:' + row.projectId) === key)?.projectId;
    requireState(id, '项目已变化或不在管理范围内。');
    const rows = (await manager.registered(id)).filter(row => hashProjectKey('project:' + row.projectId) === key);
    const project = rows[0];
    requireState(project && rows.every(row => row.projectId === id &&
      [...choices.values()].some(choice => choice.projectId === row.projectId && choice.cwd === row.cwd)),
      '项目已变化或不在管理范围内。');
    const view = { name: project.name, roots: rows.map(row => row.cwd) };
    await verify();
    if (!confirm) return view;
    requireState(digest(view) === digest(confirm), '项目已变化，请重新确认。');
    onDispatch?.();
    await client.request('project/delete', { projectId: project.projectId });
    await verify();
    requireState(!(await manager.registered(id)).some(row => row.projectId === project.projectId),
      '尚未确认移除结果，请刷新列表。');
    return view;
  }
  async function manageProject(data, verifySession) {
    const { manager, verify: check } = await catalog(verifySession);
    await check();
    const result = await manager.manage(data);
    if (result.folders) return result;
    const { choices, verify } = await catalog(verifySession);
    const match = [...choices].find(([, row]) => row.cwd === result.cwd && row.projectId === result.projectId);
    requireState(match, '项目已变化，请刷新列表。');
    await verify();
    const [key, { name, parent, source }] = match;
    return { project: { key, name, parent, source: source ?? '' } };
  }
  async function create(data, verifySession = async () => {}, generation) {
    let project, opts, verify;
    try {
      const catalogView = await catalog(verifySession);
      verify = catalogView.verify;
      project = catalogView.choices.get(data.projectKey);
      requireState(project && typeof data.text === 'string' && (data.text.trim() || data.files?.length) &&
        data.text.length <= 16000, '请确认项目和首条消息。');
      opts = await validateOptions(data, models, generation);
      if (project.temporary) await catalogView.manager.prepareScratch();
      requireState(await checked(project.cwd), '项目目录不可用。');
      await verify();
    } catch (error) {
      error.notDispatched = true;
      throw error;
    }
    const started = await client.request('thread/start', {
      cwd: project.cwd, projectId: project.projectId ?? undefined, ephemeral: false,
      model: opts.model, config: opts.effort ? { model_reasoning_effort: opts.effort } : undefined,
      sandbox: data.access, approvalPolicy: opts.approvalPolicy
    });
    const t = started?.thread;
    requireState(t?.id && !t.ephemeral && !t.parentThreadId && !t.attachedToThreadId &&
      t.status?.type === 'idle' && t.cwd === project.cwd &&
      (!project.projectId || t.projectId === project.projectId), '未能确认新会话的工作目录。');
    const view = settingView(started);
    for (const k of ['model', 'effort', 'access', 'approval']) {
      requireState(data[k] === undefined || view[k] === data[k], '未确认会话设置，首条消息未发送。');
    }
    await verify();
    requireState((await guard(t.id)).ok, '新会话写锁状态已变化。');
    events.settings.set(t.id, view);
    await verify();
    const { input, upload } = await prepareInput(t.id, data);
    try {
      await verifySession();
    } catch (error) {
      await upload?.discard();
      throw error;
    }
    const result = await client.request('turn/start', { threadId: t.id, clientUserMessageId: data.clientId, input });
    requireState(result?.turn?.id, '发送结果待核对，请刷新列表。');
    return t;
  }
  async function readSettings(id) {
    const epoch = events.epoch;
    const previous = events.settings.get(id);
    const result = await client.request('thread/resume', { threadId: id, excludeTurns: true });
    requireState(result?.thread?.id === id && events.epoch === epoch, '未恢复原会话。');
    const view = settingView(result);
    const notified = events.settings.get(id);
    requireState(previous === notified || notified?.version === view.version, '桌面设置已变化，请重新打开设置。');
    events.settings.set(id, view);
    return view;
  }
  async function subscribe(id, fresh = false, approvalTurn) {
    // Settings can outlive a missed approval. Resume replays pending requests
    // asynchronously, so avoid resuming again on every detail poll.
    if (approvalTurn?.status === 'inProgress' && !events.hasApproval(id, approvalTurn.id)) {
      const now = performance.now();
      const key = JSON.stringify([events.epoch, id, approvalTurn.id]);
      if (!(replayAfter.get(key) > now)) {
        replayAfter.set(key, now + 5000);
        if (replayAfter.size > 256) replayAfter.delete(replayAfter.keys().next().value);
        fresh = true;
      }
    }
    if (loading.has(id) && approvalTurn) return loading.get(id);
    if (!fresh && events.settings.has(id)) return events.settings.get(id);
    if (!loading.has(id)) {
      if (approvalTurn) events.trace?.('resume', id, approvalTurn.id);
      const promise = readSettings(id).finally(() => loading.delete(id));
      if (approvalTurn && events.trace) promise.then(
        () => events.trace('resumed', id, approvalTurn.id),
        () => events.trace('resume-failed', id, approvalTurn.id)
      );
      loading.set(id, promise);
    }
    return loading.get(id);
  }
  async function update(id, data, recheck, generation, verify) {
    const opts = await validateOptions(data, models, generation);
    requireState(Object.values(opts).some(v => v !== undefined), '请选择要修改的设置。');
    await recheck();
    const current = await subscribe(id, true);
    requireState(data.version === current.version, '桌面设置已变化，请重新打开设置。');
    await recheck(true);
    requireState(events.settings.get(id)?.version === data.version, '桌面设置已变化，请重新打开设置。');
    await client.request('thread/settings/update', { threadId: id, ...opts });
    await verify?.();
    const view = await readSettings(id);
    for (const k of ['model', 'effort', 'access', 'approval']) {
      requireState(data[k] === undefined || view[k] === data[k], '部分设置未生效，请重新核对。');
    }
    return view;
  }
  return { options, projects: () => options(false), create, subscribe, update, available, manageProject, removeProject };
}
