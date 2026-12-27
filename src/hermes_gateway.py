"""Narrow, local adapter to the installed Hermes desktop gateway. No credential or storage access."""
import asyncio
import hashlib
import json
import os
import sys
import time
import uuid
from pathlib import Path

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

def project(rows):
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
        messages = project(rows)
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
    return messages, partial, boundary

class View:
    def __init__(self, snapshot):
        self.sid = snapshot['session_id']
        self.sub = snapshot['subscription_id']
        self.running = bool(snapshot['running'] or snapshot.get('pending'))
        self.pending = bool(snapshot.get('pending'))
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
        self.admission = None

    def event(self, event):
        k, p = event.get('type'), event.get('payload') or {}
        a = event.get('admission_id') or p.get('admission_id')
        if k == 'session.replay_gap':
            self.gap = True
        elif k in ('tool.start', 'tool.complete', 'message.start', 'message.delta', 'message.complete'):
            if a and a in self.ended:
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
                    self.ended.add(a)
                if self.mine == a:
                    self.mine = None
                self.stop = 'cancelled' if p.get('status') in ('interrupted','cancelled') or p.get('outcome')=='cancelled' else ''
                self.running = bool(self.mine)
                self.delta = ''
                self.dirty = True
                self.waiting = False
                self.last_check = 0
        elif k in ('approval.request','clarify.request','approval.settled','clarify.settled'):
            self.waiting = k.endswith('.request')
        elif k == 'session.info' and 'pending' in p:
            if self.pending == bool(p['pending']):
                return
            self.pending = bool(p['pending'])
            if p['pending'] and not self.running:
                self.running = self.dirty = True
            self.last_check = 0
        else:
            return
        self.rev += 1

    async def read(self, g):
        if self.gap:
            raise RuntimeError('reconnect')
        if time.monotonic() - self.last_check > (2 if self.running else 6):
            self.last_check = time.monotonic()
            active = await g.rpc('session.list', scope='live', limit=200)
            row = next((r for r in active['sessions'] if r['session_id'] == self.sid), None)
            if self.mine:
                receipt = await g.rpc('prompt.receipt', session_id=self.sid, admission_id=self.mine)
                if receipt['status'] == 'terminal':
                    self.mine = None
                    self.stop = 'cancelled' if receipt.get('outcome')=='cancelled' else ''
                    self.rev += 1
                    self.dirty = True
                elif receipt['status'] == 'unknown':
                    self.gap = True
                    raise RuntimeError('unknown')
            if row is not None or (not self.mine and self.admission in self.ended):
                running = bool((row or {}).get('running') or self.mine or self.waiting or self.pending)
                if self.running != running:
                    self.running = running
                    self.dirty = True
                    self.rev += 1
            if not self.running and self.delta:
                self.dirty = True
                self.delta = ''
        if self.dirty:
            before = self.rev
            await self.refresh_history(g)
            self.dirty = self.rev != before
        return self

    async def refresh_history(self, g):
        messages, partial, boundary = await transcript_page(g, self.sid)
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
        _, _, latest = await transcript_page(g, self.sid)
        if latest != self.boundary:
            return self.history_conflict()
        page = await transcript_page(g, self.sid, edge)
        if self.gap or page is None or page[2][0] == edge:
            return self.history_conflict()
        messages, partial, boundary = page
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
        return dict(running=self.running, phase=phase if self.running else '', tools=len(self.tools))

    def result(self, sid=None):
        activity = [{'name':v[0],'state':v[1]} for v in self.tools.values()]
        messages = self.messages
        if self.delta:
            messages = messages + [dict(role='answer', text=self.delta)]
        cursor = self.history_cursor(sid or self.sid, self.boundary[0]) if self.boundary else {}
        return dict(messages=messages, partial=self.partial, revision=self.rev, **cursor, **self.progress(),
                    activity=activity[-12:],
                    stop=self.stop, owned=bool(self.mine), admission=self.mine, waiting=self.waiting, unconfirmed=bool(self.unconfirmed))

class Gateway:
    def __init__(self, client):
        self.g = client
        self.rows = {}
        self.views = {}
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

    async def listing(self, cursor=None):
        args = dict(picker=True, limit=200)
        live, stored = await asyncio.gather(self.g.rpc('session.list', scope='live', **args),
            self.g.rpc('session.list', scope='stored', **args, **({'cursor':cursor} if cursor else {})))
        rows = self.rows.copy() if cursor else {}
        for r in stored['sessions'] + live['sessions']:
            sid = r.get('session_id')
            if not sid or r.get('source') not in ('local','gui','desktop','cli','tui','acp'):
                continue
            if not r.get('message_count') and not r.get('running') and sid not in self.views:
                continue
            title = str(r.get('title') or r.get('preview') or 'Hermes 会话').strip().splitlines()
            cwd = r.get('cwd') or ''
            rows[sid] = dict(sessionId=sid, title=(title or ['Hermes 会话'])[0][:110],
                project=Path(cwd).name[:80] or 'Hermes', running=bool(r.get('running')),
                projectKey=hashlib.sha256(cwd.encode()).hexdigest() if cwd else '',
                pinned=bool(r.get('pinned')), ts=r.get('last_active_at') or r.get('started_at') or 0)
        self.rows = rows
        return dict(rows=sorted(rows.values(), key=lambda r:(not r['running'],not r['pinned'],-r['ts'])),
                    cursor=stored.get('next_cursor'))

    async def handle(self, method, p):
        if self.failed:
            raise RuntimeError('disconnected')
        g = self.g
        if method == 'initialize':
            return {'protocolVersion':1}
        if method == 'catalog':
            return await self.listing(p.get('cursor'))
        sid = p.get('sid')
        if method == 'older':
            view = self.views.get(sid)
            if not view:
                return {'conflict': True}
            return await view.older(g, sid, p.get('cursor'))
        if method == 'new':
            if len(self.views)>=20:
                raise RuntimeError('limit')
            # Let Hermes resolve its own default workspace. The packaged gateway
            # need not see the relay's per-process working directory.
            snap = await g.rpc('session.create', request_id=uuid.uuid4().hex, source='acp',
                               editor={'mcp_servers':[], 'edit_approval_policy':'ask'})
            sid = snap['session_id']
            self.rows[sid] = dict(sessionId=sid, title='新会话', project='Hermes', running=False, ts=time.time())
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
            if previous:
                active.mine = previous.mine
                active.unconfirmed = previous.unconfirmed
                if previous.unconfirmed:
                    match = next((r for r in snap.get('pending',[]) if r.get('input_id') == previous.unconfirmed), None)
                    if match and match.get('status') in ('queued','started') and match.get('admission_id'):
                        active.mine = match['admission_id']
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
        if method == 'send':
            try:
                await v.read(g)
            except Exception:
                return {'refusal':'not_sent'}
            if v.rev != p['revision'] or v.running or v.pending or v.waiting or v.mine or v.unconfirmed or not p['text'].strip():
                return {'conflict':True}
            # The admission layer rejects an empty attachment array. Text-only
            # requests must omit this optional field, as the Hermes CLI does.
            v.unconfirmed = uuid.uuid4().hex
            try:
                receipt = await g.rpc('prompt.submit', session_id=v.sid, input_id=v.unconfirmed, text=p['text'])
            except Exception as exc:
                from hermes_cli.gateway_client import GatewayRPCError, NOT_SENT
                if isinstance(exc, GatewayRPCError) and str(exc) in ('invalid_params','permission_denied','session_busy','not_found','runtime_draining'):
                    v.unconfirmed = None
                    return {'refusal':str(exc)}
                if str(exc)==NOT_SENT:
                    v.unconfirmed = None
                    return {'refusal':'not_sent'}
                raise
            if receipt.get('voice_stopped'):
                v.unconfirmed = None
                return {'refusal':'voice_stopped'}
            a = receipt['admission_id']
            if not a or receipt.get('status') not in ('queued','started','terminal'):
                raise RuntimeError('unknown')
            v.unconfirmed = None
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
            v.stop = 'cancelled' if receipt.get('outcome')=='cancelled' else ''
            v.rev += 1
            # A subsequent history read must never turn a confirmed submit into
            # an ambiguous failure. The next poll reconciles the transcript.
            return dict(sessionId=sid, **v.result(sid))
        elif method == 'cancel':
            if not v.mine or p.get('expected') != v.mine:
                return {'conflict':True}
            from hermes_cli.gateway_client import GatewayRPCError
            a = v.mine
            try:
                await g.rpc('prompt.cancel',session_id=v.sid,admission_id=a)
            except GatewayRPCError as e:
                if str(e)!='stale_generation':
                    raise
                r = await g.rpc('prompt.receipt',session_id=v.sid,admission_id=a)
                if r.get('status')!='started' or v.mine!=a:
                    return {'conflict':True}
                await g.rpc('session.interrupt',session_id=v.sid,execution_generation=r['execution_generation'])
            v.last_check = 0
        elif method not in ('open','new','read'):
            raise ValueError()
        await v.read(g)
        if method=='read' and v.rev==p.get('revision'):
            return {'unchanged':True}
        return dict(sessionId=sid, **v.result(sid))

def select_environment():
    if sys.platform == 'win32':
        root = Path(os.environ['ProgramFiles']) / 'WindowsApps'
        packages = list(root.glob('NousResearch.HermesBundled_*_x64__e60prshbsznhj'))
        if len(packages) != 1:
            raise RuntimeError('package')
        payload = packages[0] / 'app' / 'resources' / 'agent-payload'
        sys.path[:0] = [str(payload / 'hermes-agent'), str(payload / 'venv' / 'Lib' / 'site-packages')]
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
