"""Narrow, local adapter to the installed Hermes desktop gateway. Hermes manages native image uploads and storage."""
from collections import OrderedDict
import asyncio
import base64
import hashlib
import json
import os
import re
import sys
import time
import uuid
from pathlib import Path

MAX_IMAGE = 8 * 1024 * 1024
MAX_BATCH = 20 * 1024 * 1024


def validate_images(images):
    if not isinstance(images, list) or not 1 <= len(images) <= 6:
        raise ValueError()
    remaining = MAX_BATCH
    for image in images:
        if not isinstance(image, dict) or set(image) != {'data', 'mime'}:
            raise ValueError()
        encoded = image['data']
        limit = min(MAX_IMAGE, remaining)
        if not isinstance(encoded, str) or len(encoded) > 4 * ((limit + 2) // 3):
            raise ValueError()
        data = base64.b64decode(encoded, validate=True)
        if not 0 < len(data) <= limit or base64.b64encode(data).decode('ascii') != encoded:
            raise ValueError()
        remaining -= len(data)
        signatures = {
            'image/png': data.startswith(b'\x89PNG\r\n\x1a\n'),
            'image/jpeg': data.startswith(b'\xff\xd8\xff'),
            'image/gif': data.startswith((b'GIF87a', b'GIF89a')),
            'image/webp': data.startswith(b'RIFF') and data[8:12] == b'WEBP',
        }
        if not isinstance(image['mime'], str) or not signatures.get(image['mime']):
            raise ValueError()


async def supports_native_images(g):
    # On the canonical gateway runtime.describe opts this connection into explicit
    # attachments. Without it, an upload could silently join the next text prompt.
    description = await g.rpc('runtime.describe')
    capabilities = description.get('capabilities') if isinstance(description, dict) else None
    if not isinstance(capabilities, list) or not all(isinstance(c, str) and c.strip() for c in capabilities):
        raise RuntimeError('invalid runtime capabilities')
    required = {'durable-admission-v1', 'session-transcript-v1', 'slash-exec-attachments-v1'}
    return required.issubset(capabilities)


async def stage_images(g, sid, images):
    validate_images(images)
    if not await supports_native_images(g):
        raise ValueError()
    attachments = []
    for image in images:
        result = await g.rpc('image.attach_bytes', session_id=sid, content_base64=image['data'])
        path = result.get('path')
        if (result.get('attached') is not True or result.get('mime') != image['mime']
                or not isinstance(path, str) or not Path(path).is_absolute() or '\x00' in path):
            raise ValueError()
        attachments.append(dict(path=path, mime=image['mime']))
    return attachments


def emit(data):
    sys.stdout.buffer.write(json.dumps(data, ensure_ascii=True, separators=(',', ':')).encode() + b'\n')
    sys.stdout.buffer.flush()

def category(name):
    value = str(name or '').lower()
    for label, words in (
        ('运行命令', ('terminal', 'shell', 'execute', 'command')),
        ('搜索网页', ('web_search', 'web_extract', 'browse')),
        ('读取文件', ('read_file', 'view_file')),
        ('编辑文件', ('write_file', 'patch', 'edit_file')),
        ('搜索文件', ('search', 'grep', 'find_file')),
        ('委派任务', ('delegate', 'subagent')),
        ('查看图片', ('image', 'vision')),
    ):
        if any(word in value for word in words):
            return label
    return '调用工具'

def tool_summary(row):
    label = category(row.get('name') or row.get('tool_name'))
    # Most Hermes tool rows omit the result. Never render names, args, context or output.
    result = row.get('content')
    if isinstance(result, str):
        try:
            result = json.loads(result)
        except (ValueError, RecursionError):
            result = None
    success = False
    for fields in (row, row.get('display_metadata'), result):
        if not isinstance(fields, dict):
            continue
        code = fields.get('exit_code')
        status = fields.get('status')
        if (fields.get('is_error') or fields.get('error') or fields.get('success') is False
                or status in ('failed', 'error') or (type(code) is int and code != 0)):
            return label + '失败'
        if fields.get('success') is True or status in ('success', 'succeeded') or (type(code) is int and code == 0):
            success = True
    return label + '成功' if success else label

def project(rows, answers=None):
    messages = []
    for row in rows:
        if row.get('row_kind') != 'message' or row.get('display_kind') == 'hidden':
            continue
        role = row.get('role')
        if role == 'tool':
            messages.append(dict(role='tool', text=tool_summary(row)))
        elif role in ('user', 'assistant'):
            text = row.get('display_content', row.get('text'))
            if isinstance(text, str) and text.strip():
                messages.append(dict(role='user' if role == 'user' else 'answer', text=text))
                if answers is not None and role == 'assistant' and type(row.get('row_id')) is int:
                    answers.add(row['row_id'])
    return messages

async def transcript_page(g, sid, cursor=None):
    # Hermes returns each latest-first page in chronological order. Re-read from
    # the same edge when necessary: slicing a page would skip rows at next_cursor.
    limit = 400
    args = {'cursor': cursor} if cursor else {}
    while True:
        page = await g.rpc('session.transcript', session_id=sid, order='latest', limit=limit, **args)
        if cursor and page.get('reset'):
            return None
        rows = page['rows']
        answers = set()
        messages = project(rows, answers)
        size = sum(len(message['text']) for message in messages)
        if size <= 700000 or limit == 1:
            break
        limit //= 2
    partial = any(row.get('truncated') for row in rows)
    if size > 700000:
        # A single very large row has no intermediate gateway cursor.
        messages[0]['text'] = messages[0]['text'][-700000:]
        partial = True
    edge = page.get('next_cursor')
    first = rows[0] if rows else {}
    boundary = (edge, first.get('row_id'), first.get('row_kind'))
    return messages, partial, boundary, answers

class Submission:
    """Bind a successful admission to the final assistant row, even if the event wins the RPC race."""
    def __init__(self, input_id, replay):
        self.input_id = input_id
        self.replay = replay
        self.admission = None
        self.finished = False
        self.row = None
        self.visible = False
        self.no_answer = False

    def finish(self, admission, payload, event=False):
        if self.admission and self.admission != admission:
            return
        if self.no_answer:
            return
        self.admission = admission
        self.finished = True
        if payload.get('outcome') != 'completed' or (event and payload.get('status') != 'complete'):
            self.no_answer = bool(payload.get('outcome') or event)
            self.row = None
            self.visible = False
            self.replay = None
            return
        if event:
            self.replay = None
            persisted = payload.get('persisted_turn') or {}
            row = persisted.get('final_assistant_row_id')
            self.no_answer = bool(payload.get('failure_reason') or payload.get('unsaved')
                                  or (not row and payload.get('text') == ''))
            if (persisted.get('submission_id') == self.input_id and type(row) is int and row > 0
                    and not payload.get('failure_reason') and not payload.get('unsaved')):
                self.row = row

    async def recover(self, g, sid):
        # A receipt has no row address. Only a matching completion in the same replay epoch can supply it.
        if not self.finished or not self.replay:
            return
        epoch, sequence = self.replay
        self.replay = None
        try:
            replay = await g.rpc('session.events.since', session_id=sid, replay_epoch=epoch,
                                 last_sequence=sequence)
        except Exception:
            return
        if replay.get('snapshot_required') or replay.get('replay_epoch') != epoch:
            return
        for event in replay.get('events', []):
            payload = event.get('payload') or {}
            if event.get('type') == 'message.complete' and payload.get('admission_id') == self.admission:
                self.finish(self.admission, payload, event=True)
                break


def project_fields(cwd):
    return dict(project=Path(cwd).name[:80] or 'Hermes',
                projectKey=hashlib.sha256(cwd.encode()).hexdigest() if cwd else '')


def session_info(data, previous=None):
    info = dict(previous or {})
    if not isinstance(data, dict):
        return info
    usage = data.get('usage')
    if not isinstance(usage, dict):
        usage = {}
    if 'model' in data or 'model' in usage:
        info.pop('model', None)
    model = data.get('model') or usage.get('model')
    if (isinstance(model, str) and re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_./:-]{0,159}', model)
            and all(part not in ('', '.', '..') for part in model.split('/'))):
        info['model'] = model
    if 'provider' in data:
        info.pop('provider', None)
    provider = data.get('provider')
    if isinstance(provider, str) and re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}', provider):
        info['provider'] = provider
    if 'total' in usage or 'total_tokens' in data:
        info.pop('totalTokens', None)
        total = usage.get('total', data.get('total_tokens'))
        if type(total) is int and 0 <= total < 2**53:
            info['totalTokens'] = total
    if 'context_used' in usage or 'context_max' in usage:
        used, size = usage.get('context_used'), usage.get('context_max')
    elif 'context_tokens' in data or 'context_length' in data:
        used, size = data.get('context_tokens'), data.get('context_length')
    else:
        return info
    info.pop('contextUsed', None)
    info.pop('contextSize', None)
    if type(used) is int and type(size) is int and 0 <= used <= size < 2**53 and size > 0:
        info.update(contextUsed=used, contextSize=size)
    return info


EFFORTS = ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent')
WARNINGS = {
    'cost': '此模型可能产生较高费用。',
    'data_policy': '服务商可能使用会话数据训练模型。',
    'context_cache': '切换模型可能使长上下文缓存失效，增加费用和等待时间。',
}


def picker_inventory(data):
    # Keep only public route identifiers and capability flags. Provider rows
    # can also contain endpoint, credential and account information.
    routes = {}
    for row in data['providers']:
        slug = session_info({'provider': row.get('slug')}).get('provider')
        if not slug or row.get('authenticated') is False:
            continue
        unavailable = set(row.get('unavailable_models') or [])
        for name in row['models']:
            if not session_info({'model': name}) or name in unavailable:
                continue
            caps = (row.get('capabilities') or {}).get(name) or {}
            levels = []
            if caps.get('reasoning') is True:
                declared = caps.get('reasoning_efforts')
                if caps.get('can_disable_reasoning') is True:
                    levels.append('none')
                levels.extend(level for level in EFFORTS[1:-1] if declared is None or level in declared)
                if caps.get('persistent_reasoning') is True:
                    levels.append('persistent')
            routes[slug + '/' + name] = levels
    return routes


class View:
    def __init__(self, snapshot):
        self.sid = snapshot['session_id']
        self.info = session_info(snapshot.get('info'))
        self.effort = (snapshot.get('info') or {}).get('reasoning_effort')
        self.routes = {}
        self.controls = all(type(snapshot.get(k)) is int for k in ('revision', 'execution_generation'))
        self.confirmation = None
        self.refresh_settings = False
        self.sub = snapshot['subscription_id']
        self.running = bool(snapshot['running'] or snapshot.get('pending'))
        self.pending = {row.get('admission_id') for row in snapshot.get('pending') or []}
        self.waiting = bool(snapshot.get('prompts'))
        self.messages = []
        self.partial = False
        self.boundary = None
        self.cursors = {}
        self.rev = 1
        self.mine = None
        self.unconfirmed = None
        self.tools = {}
        self.delta = ''
        self.dirty = True
        self.gap = False
        self.stop = ''
        self.last_check = time.monotonic()
        self.ended = set()
        self.settled = set()
        self.admission = None
        self.turn = None
        self.submitting = None
        self.replay = None
        if snapshot.get('replay_epoch') and type(snapshot.get('last_sequence')) is int:
            self.replay = snapshot['replay_epoch'], snapshot['last_sequence']

    def route(self):
        return self.info.get('provider', '') + '/' + self.info.get('model', '')

    def picker(self):
        if not self.routes:
            return {}
        current = self.route()
        levels = self.routes.get(current, [])
        return dict(modelOptions=[dict(value=value, group=value.split('/', 1)[0], label=value.split('/', 1)[1])
                                  for value in self.routes],
                    modelValue=current if current in self.routes else '',
                    effortOptions=[dict(value=e, label=e) for e in levels],
                    effortValue=self.effort if self.effort in EFFORTS else '')

    async def load_picker(self, g):
        try:
            routes = picker_inventory(await asyncio.wait_for(
                g.rpc('model.options', session_id=self.sid), 6))
        except Exception:
            # An older owner or an offline provider must not prevent chat.
            routes = {}
        if routes != self.routes:
            self.routes = routes
            self.rev += 1

    async def mutate(self, g, method, p):
        value = p.get('value')
        revision = p.get('revision')
        if (not isinstance(value, str) or type(revision) is not int or revision != self.rev
                or self.running or self.pending or self.mine or self.waiting or self.unconfirmed or self.gap
                or value not in (self.routes if method == 'model' else self.routes.get(self.route(), []))):
            return {'conflict': True}
        pending, self.confirmation = self.confirmation, None
        if p.get('confirm') is True:
            if method != 'model' or not pending or pending[:2] != (revision, value):
                return {'conflict': True}
            params = pending[2]
        else:
            # The local UI revision is not the authority's CAS tuple. Read
            # both native preconditions together, as Hermes PreparedMutations does.
            snap = await g.rpc('session.resume', session_id=self.sid, omit_messages=True)
            if (snap['session_id'] != self.sid or self.rev != revision or snap['running']
                    or snap.get('pending') or snap.get('prompts')):
                return {'conflict': True}
            self.sub = snap['subscription_id']
            self.event(dict(type='session.info', payload=snap['info']))
            if self.rev != revision:
                return {'conflict': True}
            if method == 'model':
                provider, model = value.split('/', 1)
                payload = dict(provider=provider, model=model)
            else:
                payload = dict(effort=value)
            params = dict(session_id=self.sid, request_id=uuid.uuid4().hex,
                          operation='model' if method == 'model' else 'reasoning', payload=payload,
                          expected_revision=snap['revision'], expected_generation=snap['execution_generation'])
        try:
            receipt = await g.rpc('session.mutate', **params)
        except Exception as exc:
            if str(exc) in ('revision_conflict', 'stale_generation', 'session_busy'):
                return {'conflict': True}
            if str(exc) in ('model_resolution_failed', 'provider_reauth_required'):
                # Never forward raw provider diagnostics (account or endpoint details).
                return {'refusal': str(exc)}
            raise
        if receipt.get('status') == 'confirmation_required':
            if method != 'model' or 'confirm' in params['payload'] or self.rev != revision:
                return {'conflict': True}
            warnings = [WARNINGS[w['kind']] for w in receipt['warnings']]
            if not warnings or not receipt.get('confirm'):
                raise RuntimeError('unknown guard')
            params['payload'] = dict(params['payload'], confirm=receipt['confirm'])
            self.confirmation = revision, value, params
            return {'confirmationRequired': ''.join(warnings) + '确认切换模型？'}
        self.refresh_settings = True
        actual = await self.read_settings(g)
        if actual is None:
            return {'conflict': True}
        if (receipt.get('session_id') != self.sid or receipt.get('operation') != params['operation']
                or type(receipt.get('revision')) is not int
                or (method == 'model' and (actual.get('provider'), actual.get('model')) != tuple(value.split('/', 1)))
                or (method == 'effort' and actual.get('reasoning_effort') != value)):
            return {'conflict': True}
        if self.rev == revision:
            self.rev += 1
        return dict(sessionId=p['sid'], **self.result(p['sid']))

    async def read_settings(self, g):
        # A local or external mutation publishes session.updated. Never let
        # a slower info reply replace a newer event from another viewer.
        for _ in range(2):
            before = self.rev
            actual = await g.rpc('session.info', session_id=self.sid)
            if before == self.rev:
                self.event(dict(type='session.info', payload=actual))
                self.refresh_settings = False
                return actual
        return None

    def clear_active_tools(self):
        self.tools = {key: value for key, value in self.tools.items() if value[1] != 'running'}

    def settle_receipt(self, admission, receipt):
        # The live list can be stale or capped at 200. The terminal receipt settles
        # only this admission, leaving any other observed execution untouched.
        if self.turn and self.turn.admission == admission:
            self.turn.finish(admission, receipt)
        if admission not in self.ended:
            self.settled.add(admission)
        self.pending.discard(admission)
        if self.mine == admission:
            self.mine = None
        if self.admission in (None, admission) or self.admission in self.ended:
            self.waiting = False
            self.running = bool(self.pending)
            self.delta = ''
            self.clear_active_tools()
            self.stop = 'cancelled' if receipt.get('outcome') in ('cancelled','interrupted') else ''
        self.dirty = True
        self.rev += 1

    def event(self, event):
        k, p = event.get('type'), event.get('payload') or {}
        if k == 'session.updated' and p.get('operation') in ('model', 'reasoning'):
            self.refresh_settings = True
            self.rev += 1
            return
        if k in ('session.info', 'session.usage'):
            fields = session_info(p, self.info)
            effort = p.get('reasoning_effort', self.effort)
            if fields != self.info or effort != self.effort:
                self.effort = effort
                self.info = fields
                self.rev += 1
        a = event.get('admission_id') or p.get('admission_id')
        if event.get('replay_epoch') and type(event.get('seq')) is int:
            self.replay = event['replay_epoch'], event['seq']
        if k == 'message.complete' and a and a not in self.ended:
            if self.turn and self.turn.admission == a:
                self.turn.finish(a, p, event=True)
            elif self.submitting and (p.get('persisted_turn') or {}).get('submission_id') == self.submitting.input_id:
                self.submitting.finish(a, p, event=True)
        if k == 'session.replay_gap':
            self.gap = True
        elif k in ('tool.start', 'tool.complete', 'message.start', 'message.delta', 'message.complete'):
            if a and a in self.ended:
                return
            if a in self.settled:
                # A receipt can precede the row address. Only reconcile the answer.
                if k == 'message.complete':
                    self.settled.discard(a)
                    self.ended.add(a)
                    if self.turn and self.turn.admission == a:
                        self.dirty = True
                        self.rev += 1
                return
            if (k == 'message.complete' and self.admission not in (None, a)
                    and self.admission not in self.ended and self.admission not in self.settled):
                return
            if a and self.admission != a:
                self.admission = a
                self.tools = {}
                self.delta = ''
                self.dirty = True
            self.running = True
            if k.startswith('tool.'):
                key = p.get('tool_call_id')
                if key and (key in self.tools or len(self.tools) < 4096):
                    old = self.tools.get(key)
                    if not old or old[1] == 'running':
                        status = 'running' if k == 'tool.start' else ('failed' if p.get('is_error') or p.get('error') or p.get('success') is False else 'done')
                        self.tools[key] = (old[0] if old else category(p.get('tool_name')), status)
                # Tool boundaries need not end a Markdown block. Keep the public
                # stream together until the authoritative transcript arrives.
            elif k == 'message.delta':
                text = p.get('text') or p.get('delta') or p.get('content')
                if isinstance(text, str):
                    self.delta = (self.delta + text)[-200000:]
            elif k == 'message.complete':
                if a:
                    self.info = session_info(p, self.info)
                    self.ended.add(a)
                    self.pending.discard(a)
                if self.mine == a:
                    self.mine = None
                self.stop = 'cancelled' if p.get('status') in ('interrupted','cancelled') or p.get('outcome')=='cancelled' else ''
                self.running = bool(self.mine or self.pending)
                self.clear_active_tools()
                self.delta = ''
                self.dirty = True
                self.waiting = False
                self.last_check = 0
        elif k in ('approval.request','clarify.request','approval.settled','clarify.settled'):
            self.waiting = k.endswith('.request')
        elif k == 'session.info' and 'pending' in p:
            pending = {row.get('admission_id') for row in p['pending'] or []}
            if self.turn and self.turn.finished:
                pending.discard(self.turn.admission)
            running = bool(pending or self.mine or self.waiting or p.get('running'))
            if self.pending == pending and (self.running == running or 'running' not in p):
                return
            self.pending = pending
            if running != self.running:
                self.running = running
                self.dirty = True
                if not running:
                    self.clear_active_tools()
                    self.delta = ''
            self.last_check = 0
        else:
            return
        self.rev += 1

    async def read(self, g):
        if self.gap:
            raise RuntimeError('reconnect')
        if self.refresh_settings:
            await self.read_settings(g)
        if time.monotonic() - self.last_check > (2 if self.running else 6):
            self.last_check = time.monotonic()
            revision = self.rev
            active = await g.rpc('session.list', scope='live', limit=200)
            rows = active['sessions']
            row = next((r for r in rows if r['session_id'] == self.sid), None)
            if self.mine:
                admission = self.mine
                receipt = await g.rpc('prompt.receipt', session_id=self.sid, admission_id=admission)
                if self.mine == admission and receipt['status'] == 'terminal':
                    self.settle_receipt(admission, receipt)
                elif self.mine == admission and receipt['status'] == 'unknown':
                    self.gap = True
                    raise RuntimeError('unknown')
            if self.rev == revision and (row is not None or len(rows) < 200):
                running = bool((row or {}).get('running') or self.mine or self.waiting or self.pending)
                if self.running != running:
                    self.running = running
                    self.dirty = True
                    self.rev += 1
                    if not running:
                        self.clear_active_tools()
            if not self.running and self.delta:
                self.dirty = True
                self.delta = ''
        if self.turn and self.turn.finished:
            had_no_answer = self.turn.no_answer
            await self.turn.recover(g, self.sid)
            if self.turn.no_answer != had_no_answer:
                self.rev += 1
            if self.turn.row and not self.turn.visible:
                self.dirty = True
        if self.dirty:
            before = self.rev
            await self.refresh_history(g)
            self.dirty = self.rev != before
        return self

    async def refresh_history(self, g):
        messages, partial, boundary, answers = await transcript_page(g, self.sid)
        if self.turn:
            visible = self.turn.row in answers
            if self.turn.visible != visible:
                self.turn.visible = visible
                self.rev += 1
        if boundary != self.boundary:
            self.cursors.clear()
        if (messages, partial, boundary) != (self.messages, self.partial, self.boundary):
            self.messages, self.partial, self.boundary = messages, partial, boundary
            self.rev += 1

    def history_cursor(self, sid, edge):
        if not edge:
            return {}
        key = (sid, edge)
        if key not in self.cursors:
            self.cursors[key] = uuid.uuid4().hex
        return {'historyCursor': self.cursors[key]}

    async def older(self, g, sid, token):
        edge = next((edge for (owner, edge), value in self.cursors.items()
                     if owner == sid and value == token), None)
        if not edge or self.gap or self.unconfirmed:
            return {'conflict': True}
        # Another client may have changed the latest page since this view was read.
        # Check without replacing a freshly submitted message that is not yet stored.
        _, _, latest, _ = await transcript_page(g, self.sid)
        if latest != self.boundary:
            return self.history_conflict()
        page = await transcript_page(g, self.sid, edge)
        if self.gap or page is None or page[2][0] == edge:
            return self.history_conflict()
        messages, partial, boundary, _ = page
        return dict(sessionId=sid, messages=messages, partial=partial,
                    **self.history_cursor(sid, boundary[0]))

    def history_conflict(self):
        self.cursors.clear()
        self.boundary = None
        self.dirty = True
        self.rev += 1
        return {'conflict': True}

    def progress(self):
        active = next((name for name, state in reversed(self.tools.values()) if state == 'running'), None)
        phase = ('等待在 Hermes 中确认' if self.waiting else '正在'+active if active else
                 '正在回答' if self.delta else '正在处理')
        return dict(running=self.running, waiting=self.waiting, phase=phase if self.running else '', tools=len(self.tools))

    def result(self, sid=None):
        activity = [{'name':v[0],'state':v[1]} for v in self.tools.values()]
        messages = self.messages
        if self.delta:
            messages = messages + [dict(role='answer', text=self.delta)]
        cursor = self.history_cursor(sid or self.sid, self.boundary[0]) if self.boundary else {}
        completed = self.turn.admission if self.turn and self.turn.visible else None
        terminal = self.turn.admission if self.turn and (completed or self.turn.no_answer) else None
        return dict(canonicalSessionId=self.sid, messages=messages, partial=self.partial,
                    **self.picker(),
                    **({'info': self.info.copy()} if self.info else {}),
                    revision=self.rev, **cursor, **self.progress(),
                    completedAdmission=completed, terminalAdmission=terminal,
                    activity=activity[-12:],
                    stop=self.stop, owned=bool(self.mine), admission=self.mine, unconfirmed=bool(self.unconfirmed))

# Only recognized human-facing channels. Never expose tool, cron or subagent sessions.
CHANNELS = {
    'feishu': '飞书', 'lark': 'Lark', 'weixin': '微信', 'wecom': '企业微信',
    'dingtalk': '钉钉', 'qqbot': 'QQ', 'telegram': 'Telegram', 'discord': 'Discord',
    'slack': 'Slack', 'whatsapp': 'WhatsApp', 'whatsapp_cloud': 'WhatsApp',
    'signal': 'Signal', 'matrix': 'Matrix', 'mattermost': 'Mattermost',
    'teams': 'Teams', 'google_chat': 'Google Chat', 'line': 'LINE',
    'email': '邮件', 'sms': '短信', 'irc': 'IRC', 'bluebubbles': 'iMessage',
}

class Gateway:
    def __init__(self, client):
        self.g = client
        self.rows = {}
        self.models = {}
        self.views = {}
        self.channels = {}
        self.channel_views = OrderedDict()
        self.failed = False

    async def pump(self):
        while True:
            frame = await self.g.events.get()
            if isinstance(frame, Exception):
                self.failed = True
                return
            event = frame.get('params', {})
            v = next((v for v in self.views.values() if v.sid == event.get('session_id')),None)
            if v:
                previous = v.progress()
                v.event(event)
                progress = v.progress()
                if progress != previous:
                    for sid, view in self.views.items():
                        if view is v:
                            emit(dict(method='session/activity',
                                      params=dict(sessionId=sid, revision=v.rev, **progress)))

    def remember_channels(self, sessions):
        # A live row may describe a stored channel as local. Never downgrade
        # a known external session for the lifetime of this gateway connection.
        for item in sessions:
            sid, source = item.get('session_id'), item.get('source')
            if isinstance(sid, str) and sid and isinstance(source, str) and source in CHANNELS:
                self.channels.setdefault(sid, CHANNELS[source])

    async def activity(self):
        # Keep the stored pages and their cursor intact. A full live page is
        # incomplete, so absence there cannot settle a previously running row.
        revisions = {sid: view.rev for sid, view in self.views.items()}
        live = (await self.g.rpc('session.list', scope='live', limit=200))['sessions']
        self.remember_channels(live)
        states = {row['session_id']: row['running'] for row in live if type(row.get('running')) is bool}
        rows = []
        for sid in self.rows:
            view = self.views.get(sid)
            owner = view.sid if view else sid
            if view and (view.rev != revisions[sid] or view.mine or view.pending or view.waiting):
                running = view.running
            elif owner in states:
                running = states[owner]
            elif len(live) < 200:
                running = False
            elif view and (view.running or view.admission in view.ended or (view.turn and view.turn.finished)):
                running = view.running
            else:
                continue
            item = dict(sessionId=sid, running=running)
            if sid in self.channels:
                item['channel'] = self.channels[sid]
                self.rows[sid].update(item)
            rows.append(item)
        return dict(rows=rows)

    async def listing(self, cursor=None):
        args = dict(picker=True, limit=200)
        live, stored = await asyncio.gather(self.g.rpc('session.list', scope='live', **args),
            self.g.rpc('session.list', scope='stored', **args, **({'cursor':cursor} if cursor else {})))
        rows = self.rows.copy() if cursor else {}
        models = self.models.copy() if cursor else {}
        sessions = stored['sessions'] + live['sessions']
        self.remember_channels(sessions)
        for r in sessions:
            sid = r.get('session_id')
            source = r.get('source')
            channel = self.channels.get(sid)
            if not sid or (not channel and source not in ('local','gui','desktop','cli','tui','acp')):
                continue
            if channel and not r.get('message_count'):
                continue
            if not r.get('message_count') and not r.get('running') and sid not in self.views:
                continue
            title = str(r.get('title') or r.get('preview') or 'Hermes 会话').strip().splitlines()
            cwd = r.get('cwd') or ''
            model = session_info(r).get('model')
            if model:
                models[sid] = model
            rows[sid] = dict(sessionId=sid, title=(title or ['Hermes 会话'])[0][:110],
                **project_fields(cwd), running=bool(r.get('running')),
                pinned=bool(r.get('pinned')), ts=r.get('last_active_at') or r.get('started_at') or 0)
            if channel:
                rows[sid]['channel'] = channel
        self.rows = rows
        self.models = models
        return dict(rows=sorted(rows.values(), key=lambda r:(not r['running'],not r['pinned'],-r['ts'])),
                    cursor=stored.get('next_cursor'))

    async def handle(self, method, p):
        if self.failed:
            raise RuntimeError('disconnected')
        g = self.g
        if method == 'initialize':
            return {'protocolVersion':1}
        if method == 'imageCapability':
            return {'native': await supports_native_images(g)}
        if method == 'activity':
            return await self.activity()
        if method == 'catalog':
            return await self.listing(p.get('cursor'))
        sid = p.get('sid')
        row = self.rows.get(sid, {})
        if sid in self.channels:
            # Only list membership permits a read. Cached metadata never grants access.
            if not row or method not in ('open', 'read', 'older'):
                raise ValueError('read-only channel')
            view = self.channel_views.get(sid)
            if method == 'older':
                if not view:
                    return {'conflict': True}
                page = await view.older(g, sid, p.get('cursor'))
                if not page.get('conflict'):
                    self.channel_views.move_to_end(sid)
                return page
            cached = view is not None
            if not cached:
                view = View(dict(session_id=sid, subscription_id=None, running=row['running']))
            await view.refresh_history(g)
            if view.running != row['running']:
                view.running = row['running']
                view.rev += 1
            self.channel_views[sid] = view
            self.channel_views.move_to_end(sid)
            if len(self.channel_views) > 20:
                self.channel_views.popitem(last=False)
            if cached and method == 'read' and view.rev == p.get('revision'):
                return {'unchanged': True}
            return dict(sessionId=sid, channel=self.channels[sid], **view.result(sid))
        if method == 'older':
            view = self.views.get(sid)
            if not view:
                return {'conflict': True}
            return await view.older(g, sid, p.get('cursor'))
        if method == 'new':
            if len(self.views)>=20:
                raise RuntimeError('limit')
            args = dict(request_id=uuid.uuid4().hex, source='acp',
                        editor={'mcp_servers':[], 'edit_approval_policy':'ask'})
            if 'cwd' in p:
                cwd = p['cwd']
                if not isinstance(cwd, str) or '\0' in cwd or not Path(cwd).is_absolute():
                    raise ValueError('cwd')
                create = (await g.rpc('runtime.describe')).get('session_create') or {}
                sources, parameters = create.get('sources'), create.get('parameters')
                if (not isinstance(sources, list) or 'acp' not in sources
                        or not isinstance(parameters, list) or not {'cwd', 'cwd_explicit'} <= set(parameters)):
                    raise RuntimeError('unsupported workspace')
                args.update(cwd=cwd, cwd_explicit=True)
            snap = await g.rpc('session.create', **args)
            info = snap.get('info') or {}
            cwd = info.get('cwd')
            if 'cwd' in args and (cwd != args['cwd'] or info.get('terminal_backend') != 'local'):
                raise RuntimeError('unconfirmed workspace')
            project = project_fields(cwd if isinstance(cwd, str) and Path(cwd).is_absolute() else '')
            sid = snap['session_id']
            self.rows[sid] = dict(sessionId=sid, title='新会话', **project, running=False, ts=time.time())
            self.views[sid] = View(snap)
            self.views[sid].dirty = False
        if sid not in self.rows and sid not in self.views:
            raise ValueError()
        if method == 'open' and (sid not in self.views or self.views[sid].gap or self.views[sid].unconfirmed):
            if len(self.views) >= 20 and sid not in self.views:
                raise RuntimeError('limit')
            snap = await g.rpc('session.resume', session_id=sid, omit_messages=True)
            if not snap.get('session_id'):
                raise ValueError()
            # Resume can map a compressed segment to its canonical owner.
            previous = next((w for w in self.views.values() if w.sid == snap['session_id']),None)
            active = View(snap)
            if 'model' not in active.info and active.sid in self.models:
                active.info['model'] = self.models[active.sid]
            if previous:
                active.ended = previous.ended.copy()
                active.settled = previous.settled.copy()
                active.turn = previous.turn
                active.submitting = previous.submitting
                active.mine = previous.mine
                active.unconfirmed = previous.unconfirmed
                if previous.unconfirmed:
                    match = next((r for r in snap.get('pending',[]) if r.get('input_id') == previous.unconfirmed), None)
                    if match and match.get('status') in ('queued','started') and match.get('admission_id'):
                        active.mine = match['admission_id']
                        if active.submitting:
                            active.turn = active.submitting
                            active.turn.admission = active.mine
                            active.submitting = None
                        active.unconfirmed = None
                active.running = active.running or bool(active.mine)
                active.rev = previous.rev + 1
                for alias, old in self.views.items():
                    if old is previous:
                        self.views[alias] = active
            self.views[sid] = active
        elif method == 'open':
            self.views[sid].dirty = True
            self.views[sid].last_check = 0
        v = self.views[sid]
        if method in ('send', 'cancel', 'model', 'effort') and v.sid in self.channels:
            raise ValueError('read-only channel')
        if method in ('model', 'effort'):
            return await v.mutate(g, method, p)
        if method in ('open', 'new') and v.controls and v.sid not in self.channels:
            await v.load_picker(g)
        if method == 'send':
            try:
                await v.read(g)
            except Exception:
                return {'refusal':'not_sent'}
            if v.rev != p['revision'] or v.running or v.pending or v.waiting or v.mine or v.unconfirmed or not p['text'].strip():
                return {'conflict':True}
            # The admission layer rejects an empty attachment array. Text-only
            # requests must omit this optional field, as the Hermes CLI does.
            args = dict(session_id=v.sid, input_id=uuid.uuid4().hex, text=p['text'])
            if 'images' in p:
                try:
                    args['attachments'] = await stage_images(g, v.sid, p['images'])
                except ValueError:
                    return {'refusal': 'invalid_params'}
                except Exception:
                    return {'refusal': 'not_sent'}
                if v.rev != p['revision'] or v.gap:
                    return {'conflict': True}
            v.unconfirmed = args['input_id']
            v.submitting = Submission(v.unconfirmed, v.replay)
            try:
                receipt = await g.rpc('prompt.submit', **args)
            except Exception as exc:
                from hermes_cli.gateway_client import GatewayRPCError, NOT_SENT
                if isinstance(exc, GatewayRPCError) and str(exc) in ('invalid_params','permission_denied','session_busy','not_found','runtime_draining'):
                    v.unconfirmed = None
                    v.submitting = None
                    return {'refusal':str(exc)}
                if str(exc)==NOT_SENT:
                    v.unconfirmed = None
                    v.submitting = None
                    return {'refusal':'not_sent'}
                raise
            if receipt.get('voice_stopped'):
                v.unconfirmed = None
                v.submitting = None
                return {'refusal':'voice_stopped'}
            a = receipt['admission_id']
            if not a or receipt.get('status') not in ('queued','started','terminal'):
                raise RuntimeError('unknown')
            v.unconfirmed = None
            v.turn, v.submitting = v.submitting, None
            if v.turn.admission and v.turn.admission != a:
                v.turn = Submission(args['input_id'], v.replay)
            v.turn.admission = a
            if receipt['status'] == 'terminal':
                v.settle_receipt(a, receipt)
            if a not in v.ended and receipt.get('status')!='terminal':
                v.running = True
                v.mine = a
                if v.admission != a:
                    v.admission = a
                    v.tools = {}
                    v.delta = ''
                v.dirty = False
                v.messages.append(dict(role='user',text=p['text']))
            else:
                v.dirty = True
            if receipt.get('outcome') in ('cancelled', 'interrupted'):
                v.stop = 'cancelled'
            elif a not in v.ended:
                v.stop = ''
            v.rev += 1
            # A subsequent history read must never turn a confirmed submit into
            # an ambiguous failure. The next poll reconciles the transcript.
            return dict(sessionId=sid, submittedAdmission=a, **v.result(sid))
        elif method == 'cancel':
            if not v.mine or p.get('expected') != v.mine:
                return {'conflict':True}
            from hermes_cli.gateway_client import GatewayRPCError, NOT_SENT
            a = v.mine
            try:
                try:
                    receipt = await g.rpc('prompt.cancel', session_id=v.sid, admission_id=a)
                except GatewayRPCError as exc:
                    if str(exc) != 'stale_generation':
                        raise
                    receipt = await g.rpc('prompt.receipt', session_id=v.sid, admission_id=a)
                    if receipt.get('status') != 'started' or v.mine != a:
                        return {'conflict': True}
                    await g.rpc('session.interrupt', session_id=v.sid,
                                execution_generation=receipt['execution_generation'])
            except GatewayRPCError as exc:
                return {'refusal': str(exc)}
            except Exception as exc:
                if str(exc) == NOT_SENT:
                    return {'refusal': 'not_sent'}
                raise
            if receipt.get('admission_id') != a or receipt.get('status') not in ('started', 'terminal'):
                raise RuntimeError('unknown')
            if v.mine == a and receipt['status'] == 'terminal':
                v.settle_receipt(a, receipt)
            v.last_check = 0
        elif method not in ('open','new','read'):
            raise ValueError()
        await v.read(g)
        if method=='read' and v.rev==p.get('revision'):
            return {'unchanged':True}
        if method == 'cancel' and v.mine == a:
            return dict(sessionId=sid, cancelAccepted=True, **v.result(sid))
        return dict(sessionId=sid, **(project if method == 'new' else {}), **v.result(sid))

def select_environment():
    if sys.platform == 'win32':
        root = Path(os.environ['ProgramFiles']) / 'WindowsApps'
        packages = list(root.glob('NousResearch.HermesBundled_*_x64__e60prshbsznhj'))
        if len(packages) != 1:
            raise RuntimeError('package')
        payload = packages[0] / 'app' / 'resources' / 'agent-payload'
        sys.path[:0] = [str(payload / 'hermes-agent'), str(payload / 'venv' / 'Lib' / 'site-packages')]
        return
    payload = Path('/Applications/Hermes Agent.app/Contents/Resources/agent-payload')
    if sys.platform == 'darwin' and Path(sys.executable) == payload / 'venv/bin/python':
        sys.path.insert(0, str(payload / 'hermes-agent'))
        return
    # Use the install's selected dependency generation without invoking the
    # updater, creating a venv, or accepting a path from the web workspace.
    root = Path.home() / '.hermes' / 'hermes-agent'
    sys.path.insert(0, str(root))
    from pm.environments import project_python
    selected = project_python(root)
    if Path(sys.executable) != selected:
        if len(sys.argv) > 1:
            raise RuntimeError('environment changed')
        os.execv(str(selected), [str(selected), '-I', '-B', '-X', 'utf8', __file__, 'selected'])

async def main():
    select_environment()
    from hermes_cli.gateway_runtime import discover_gateway_endpoint
    from hermes_cli.gateway_client import connect_gateway
    d = discover_gateway_endpoint(os.environ['HERMES_HOME'])
    if d.state!='ready' or d.endpoint is None:
        raise RuntimeError('not ready')
    async with connect_gateway(endpoint=d.endpoint) as client:
        api = Gateway(client)
        task = asyncio.create_task(api.pump())
        try:
            while line := await asyncio.to_thread(sys.stdin.buffer.readline):
                req = json.loads(line)
                try:
                    if task.done():
                        return
                    body = await asyncio.wait_for(api.handle(req['method'], req['params']), 22)
                    emit({'id':req['id'], 'result':body})
                except Exception:
                    emit({'id':req['id'],'error':{'code':-32000,'message':'Hermes unavailable'}})
        finally:
            task.cancel()

if __name__ == '__main__':
    asyncio.run(main())
