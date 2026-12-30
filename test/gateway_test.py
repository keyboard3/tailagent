import asyncio
import base64
import sys
from types import SimpleNamespace
from pathlib import Path
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from hermes_gateway import Gateway

class Client:
    def __init__(self):
        self.sent = []
        self.events = asyncio.Queue()
    async def rpc(self, name, **kw):
        if name == 'session.list':
            return {'sessions':[dict(session_id='d',source='local',running=kw['scope']=='live',message_count=1,
                                     cwd='/private/work/project',last_active_at=123.5),
                                dict(session_id='cron',source='cron',message_count=1)]}
        if name == 'session.resume':
            return dict(session_id='d',subscription_id='sub',running=True)
        if name == 'session.transcript':
            return dict(rows=[dict(role='user',text='请求',row_kind='message'),dict(role='tool',text='private',row_kind='message'),
                              dict(role='assistant',text='公开',reasoning='private',row_kind='message')])
        if name == 'prompt.submit':
            self.sent.append(kw['text'])
            return dict(admission_id='m',status='started')
        raise AssertionError(name)

class WorkspaceClient(Client):
    def __init__(self):
        super().__init__()
        self.calls = []
        self.cwd = str(Path(__file__).resolve().parent / 'private' / 'project')
        self.capabilities = dict(sources=['acp'], parameters=['cwd', 'cwd_explicit'])
        self.info = dict(cwd=self.cwd, terminal_backend='local', model='vendor/model:v2',
                         provider='provider-1', credential_hint='private',
                         usage=dict(total=9, context_used=0, context_max=1024, extra='private'))

    async def rpc(self, name, **kw):
        self.calls.append((name, kw))
        if name == 'runtime.describe':
            return dict(session_create=self.capabilities)
        if name in ('session.create', 'session.resume'):
            return dict(session_id='d', subscription_id='sub', running=False, info=self.info)
        if name == 'session.list':
            return dict(sessions=[dict(session_id='d', source='local', running=False,
                                       message_count=1, cwd=self.cwd)])
        return await super().rpc(name, **kw)


class PickerClient(WorkspaceClient):
    def __init__(self):
        super().__init__()
        self.info['reasoning_effort'] = 'low'
        self.applied = []
        self.busy = False
        self.ignore = False

    async def rpc(self, name, **kw):
        if name in ('session.create', 'session.resume'):
            return dict(session_id='d', subscription_id='sub', running=self.busy, info=self.info.copy(),
                        revision=81, execution_generation=5)
        if name == 'model.options':
            return dict(providers=[dict(slug='provider-1', api_url='private', models=[
                'vendor/model:v2', 'vendor/next', 'unavailable', '../invalid'],
                unavailable_models=['unavailable'], capabilities={
                    'vendor/model:v2': dict(reasoning=True, reasoning_efforts=['low', 'high']),
                    'vendor/next': dict(reasoning=False)})])
        if name == 'session.mutate':
            self.applied.append(kw.copy())
            payload = kw['payload']
            if kw['operation'] == 'model' and not payload.get('confirm'):
                return dict(status='confirmation_required', confirm='private', confirm_message='private',
                            warnings=[dict(kind='data_policy')])
            if not self.ignore:
                if kw['operation'] == 'model':
                    self.info.update(model=payload['model'], provider=payload['provider'])
                else:
                    self.info.update(reasoning_effort=payload['effort'])
            return dict(session_id='d', operation=kw['operation'], revision=82)
        if name == 'session.info':
            return self.info.copy()
        return await super().rpc(name, **kw)


class TestPicker(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = PickerClient()
        self.gateway = Gateway(self.client)
        self.view = await self.gateway.handle('new', {})
        self.params = dict(sid='d', revision=self.view['revision'], value='provider-1/vendor/next')

    async def test_guard_uses_original_request_and_keeps_token_private(self):
        self.assertEqual(len(self.view['modelOptions']), 2)
        self.assertEqual(self.view['modelValue'], 'provider-1/vendor/model:v2')
        self.assertNotIn('private', str(self.view))
        warning = await self.gateway.handle('model', self.params)
        self.assertIn('训练', warning['confirmationRequired'])
        self.assertNotIn('private', str(warning))
        result = await self.gateway.handle('model', dict(self.params, confirm=True))
        first, second = self.client.applied
        self.assertEqual(first['expected_revision'], 81)
        self.assertEqual(first['expected_generation'], 5)
        self.assertEqual(first['payload'], dict(provider='provider-1', model='vendor/next'))
        self.assertEqual(second, dict(first, payload=dict(first['payload'], confirm='private')))
        self.assertEqual(result['modelValue'], self.params['value'])
        self.assertEqual(result['effortOptions'], [])
        self.assertNotIn('private', str(result))

    async def test_reasoning_and_stale_revision(self):
        self.assertEqual([o['value'] for o in self.view['effortOptions']], ['low', 'high'])
        params = dict(self.params, value='high')
        result = await self.gateway.handle('effort', params)
        self.assertEqual(result['effortValue'], 'high')
        self.assertEqual(self.client.applied[0]['operation'], 'reasoning')
        self.assertEqual(self.client.applied[0]['payload'], {'effort': 'high'})
        self.assertEqual(await self.gateway.handle('model', self.params), {'conflict': True})
        self.assertEqual(len(self.client.applied), 1)

    async def test_external_switch_invalidates_confirmation_and_refreshes(self):
        await self.gateway.handle('model', self.params)
        self.client.info.update(model='vendor/next')
        self.gateway.views['d'].event(dict(type='session.updated', payload=dict(operation='model')))
        result = await self.gateway.handle('read', self.params)
        self.assertEqual(result['modelValue'], self.params['value'])
        self.assertEqual(result['effortOptions'], [])
        self.assertEqual(await self.gateway.handle('model', dict(self.params, confirm=True)), {'conflict': True})
        self.assertEqual(len(self.client.applied), 1)

    async def test_busy_forgery_and_mismatched_readback(self):
        for method, params in [('model', dict(self.params, confirm=True)),
                               ('model', dict(self.params, value='provider-1/unavailable')),
                               ('effort', dict(self.params, value='ultra'))]:
            self.assertEqual(await self.gateway.handle(method, params), {'conflict': True})
        self.client.busy = True
        self.assertEqual(await self.gateway.handle('model', self.params), {'conflict': True})
        self.assertEqual(self.client.applied, [])
        self.client.busy = False
        self.client.ignore = True
        self.assertEqual(await self.gateway.handle('effort', dict(self.params, value='high')), {'conflict': True})


class TestWorkspace(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = WorkspaceClient()
        self.gateway = Gateway(self.client)

    async def test_explicit_workspace_and_metadata(self):
        result = await self.gateway.handle('new', {'cwd': self.client.cwd})
        self.assertEqual([name for name, _ in self.client.calls], ['runtime.describe', 'session.create'])
        args = self.client.calls[-1][1]
        self.assertEqual(args['cwd'], self.client.cwd)
        self.assertIs(args['cwd_explicit'], True)
        self.assertEqual(args['source'], 'acp')
        self.assertEqual(args['editor']['edit_approval_policy'], 'ask')
        self.assertEqual(result['project'], 'project')
        self.assertNotIn('private', str(result))
        info = dict(model='vendor/model:v2', provider='provider-1', totalTokens=9,
                    contextUsed=0, contextSize=1024)
        self.assertEqual(result['info'], info)
        row = (await self.gateway.handle('catalog', {}))['rows'][0]
        self.assertEqual(row['projectKey'], result['projectKey'])
        opened = await self.gateway.handle('open', {'sid': 'd'})
        self.assertEqual(opened['info'], info)
        sent = await self.gateway.handle('send', dict(sid='d', revision=opened['revision'], text='go'))
        self.assertEqual(sent['info'], info)
        self.gateway.views['d'].event(dict(type='session.usage', payload=dict(total_tokens=18,
                                           context_tokens=4, context_length=1024)))
        read = await self.gateway.handle('read', dict(sid='d', revision=sent['revision']))
        self.assertEqual(read['info'], dict(info, totalTokens=18, contextUsed=4))

    async def test_context_pairs_are_atomic_and_clear_invalid_updates(self):
        await self.gateway.handle('new', {})
        view = self.gateway.views['d']
        for payload in (dict(context_used=11, context_max=10), dict(context_used=0, context_max=0),
                        dict(context_used=True, context_max=10), dict(context_used=1),
                        dict(context_max=2**53, context_used=1), dict(context_used=-1, context_max=2)):
            view.event(dict(type='session.usage', payload=dict(context_tokens=2, context_length=2)))
            self.assertEqual((view.info['contextUsed'], view.info['contextSize']), (2, 2))
            revision = view.rev
            view.event(dict(type='session.usage', payload=dict(usage=payload, context_length=8)))
            self.assertNotIn('contextUsed', view.info)
            self.assertNotIn('contextSize', view.info)
            self.assertEqual(view.info['totalTokens'], 9)
            self.assertGreater(view.rev, revision)
        view.event(dict(type='session.usage', payload=dict(usage=dict(context_used=0, context_max=3))))
        view.event(dict(type='session.info', payload=dict(model='changed')))
        self.assertEqual((view.info['contextUsed'], view.info['contextSize']), (0, 3))
        view.event(dict(type='session.usage', payload=dict(total_tokens=-1, context_tokens=3, context_length=2)))
        self.assertEqual(view.info, dict(model='changed', provider='provider-1'))

    async def test_default_uses_no_workspace_override(self):
        self.client.info = {}
        result = await self.gateway.handle('new', {})
        self.assertEqual([name for name, _ in self.client.calls], ['session.create'])
        self.assertNotIn('cwd', self.client.calls[0][1])
        self.assertNotIn('cwd_explicit', self.client.calls[0][1])
        self.assertNotIn('info', result)
        self.assertEqual(result['project'], 'Hermes')

    async def test_invalid_and_unsupported_workspace_never_creates(self):
        for cwd in ('relative', '', None, self.client.cwd + '\0'):
            with self.assertRaises(ValueError):
                await self.gateway.handle('new', {'cwd': cwd})
        self.assertEqual(self.client.calls, [])
        self.client.capabilities['parameters'] = ['cwd']
        with self.assertRaises(RuntimeError):
            await self.gateway.handle('new', {'cwd': self.client.cwd})
        self.assertEqual([name for name, _ in self.client.calls], ['runtime.describe'])

    async def test_mismatched_or_unconfirmed_workspace_is_not_published(self):
        for fields in (dict(cwd=None), dict(cwd=self.client.cwd + '2'),
                       dict(terminal_backend=None), dict(terminal_backend='ssh')):
            self.client.info = dict(cwd=self.client.cwd, terminal_backend='local')
            self.client.info.update(fields)
            self.client.calls.clear()
            with self.assertRaises(RuntimeError):
                await self.gateway.handle('new', {'cwd': self.client.cwd})
            self.assertEqual([name for name, _ in self.client.calls], ['runtime.describe', 'session.create'])
            self.assertFalse(self.gateway.rows)
            self.assertFalse(self.gateway.views)

    async def test_resume_filters_untrusted_info(self):
        await self.gateway.handle('catalog', {})
        self.client.info = dict(model='https://private/path', provider='x' * 65,
                                usage=dict(total=True, context_used=-1, context_max=2**53))
        result = await self.gateway.handle('open', {'sid': 'd'})
        self.assertNotIn('info', result)
        self.gateway.views['d'].event(dict(type='session.info', payload=dict(
            model='x' * 161, provider='private\n', usage=dict(total=2**53-1, context_used=1.5))))
        read = await self.gateway.handle('read', dict(sid='d', revision=result['revision']))
        self.assertEqual(read['info'], dict(totalTokens=2**53-1))

    async def test_resume_uses_only_its_own_listed_model_when_missing(self):
        client = SubmitClient()
        client.live[0]['model'] = 'vendor/model'
        client.live.append(dict(session_id='other', source='local', message_count=1, model='other-model'))
        gateway = Gateway(client)
        rows = (await gateway.handle('catalog', {}))['rows']
        self.assertNotIn('model', rows[0])
        result = await gateway.handle('open', dict(sid='d'))
        self.assertEqual(result['info'], dict(model='vendor/model'))


class TestGateway(unittest.IsolatedAsyncioTestCase):
    async def test_channel_stays_read_only_across_live_and_stored_conflicts(self):
        class MixedClient(Client):
            local_only = False
            async def rpc(self, name, **kw):
                if name == 'session.list':
                    source = 'local' if self.local_only or kw['scope']=='live' else 'feishu'
                    return {'sessions': [dict(session_id='same', source=source, message_count=1)]}
                if name != 'session.transcript':
                    raise AssertionError(name)
                return await super().rpc(name, **kw)
        client = MixedClient()
        api = Gateway(client)
        for local_only in (False, True):
            client.local_only = local_only
            self.assertEqual((await api.listing())['rows'][0]['channel'], '飞书')
            self.assertEqual((await api.handle('open', {'sid':'same'}))['channel'], '飞书')
            with self.assertRaises(ValueError):
                await api.handle('send', {'sid':'same'})

    async def test_channel_cache_only_counts_successes_and_evicts_least_recent(self):
        class History(Client):
            async def rpc(self, name, **kw):
                if name == 'session.list':
                    return {'sessions': [dict(session_id=str(i), source='feishu', message_count=1)
                                         for i in range(41)]}
                if int(kw['session_id']) < 20:
                    raise TimeoutError()
                return await super().rpc(name, **kw)
        api = Gateway(History())
        await api.listing()
        for i in range(20):
            with self.assertRaises(TimeoutError):
                await api.handle('open', {'sid':str(i)})
        self.assertFalse(api.channel_views)
        for i in range(20,40):
            await api.handle('open', {'sid':str(i)})
        await api.handle('read', {'sid':'20'})
        await api.handle('open', {'sid':'40'})
        self.assertEqual(len(api.channel_views),20)
        self.assertIn('20', api.channel_views)
        self.assertNotIn('21', api.channel_views)
        self.assertEqual(await api.handle('older', {'sid':'21'}), {'conflict':True})
        self.assertIn('messages', await api.handle('read', {'sid':'21','revision':2}))
        self.assertFalse(api.views)

    async def test_channel_history_never_resumes_or_writes(self):
        class ChannelClient(Client):
            async def rpc(self, name, **kw):
                if name == 'session.list':
                    return {'sessions': [dict(session_id=source, source=source, message_count=count)
                        for source, count in [('feishu', 2), ('telegram', 1), ('gui', 0),
                                              ('tool', 9), ('cron', 5), ('subagent', 8), ('unknown', 1)]]}
                if name != 'session.transcript':
                    raise AssertionError(name)
                return await super().rpc(name, **kw)
        api = Gateway(ChannelClient())
        rows = (await api.handle('catalog', {}))['rows']
        self.assertEqual([row['channel'] for row in rows], ['飞书', 'Telegram'])
        view = await api.handle('open', {'sid': 'feishu'})
        self.assertTrue(view['messages'])
        self.assertFalse(view['owned'])
        params = {'sid': 'feishu', 'revision': view['revision']}
        self.assertEqual(await api.handle('read', params), {'unchanged': True})
        for method in ('send', 'cancel'):
            with self.assertRaises(ValueError):
                await api.handle(method, params)

    async def test_waiting_activity_without_prompt_content(self):
        c = Client()
        g = Gateway(c)
        await g.handle('catalog', {})
        await g.handle('open', {'sid':'d'})
        for kind in ('approval.request', 'approval.settled', 'clarify.request', 'clarify.settled'):
            c.events.put_nowait(dict(params=dict(session_id='d', type=kind, payload=dict(text='private'))))
        c.events.put_nowait(RuntimeError('disconnected'))
        notifications = []
        with patch('hermes_gateway.emit', notifications.append):
            await g.pump()
        self.assertEqual([n['params']['waiting'] for n in notifications], [True, False, True, False])
        self.assertNotIn('private', str(notifications))

    async def test_activity_notification_without_gateway_requests(self):
        c = HistoryClient()
        g = Gateway(c)
        await g.handle('catalog', {})
        await g.handle('open', {'sid':'d'})
        g.views['alias'] = g.views['d']
        c.calls.clear()
        for kind in ('message.delta', 'message.delta', 'message.complete'):
            c.events.put_nowait(dict(params=dict(session_id='d', type=kind,
                admission_id='private-admission', payload=dict(text='private message'))))
        c.events.put_nowait(RuntimeError('disconnected'))
        notifications = []
        with patch('hermes_gateway.emit', notifications.append):
            await g.pump()
        self.assertEqual(c.calls, [])
        self.assertEqual([n['method'] for n in notifications], ['session/activity'] * 4)
        self.assertEqual([(n['params']['sessionId'], n['params']['running'], n['params']['phase']) for n in notifications],
                         [('d', True, '正在回答'), ('alias', True, '正在回答'), ('d', False, ''), ('alias', False, '')])
        self.assertNotIn('private', str(notifications))

    async def test_desktop(self):
        c=Client()
        g=Gateway(c)
        rows=(await g.handle('catalog',{}))['rows']
        self.assertEqual(len(rows),1)
        self.assertTrue(rows[0]['running'])
        self.assertEqual(rows[0]['project'], 'project')
        self.assertEqual(rows[0]['ts'], 123.5)
        self.assertRegex(rows[0]['projectKey'], r'^[a-f0-9]{64}$')
        self.assertNotIn('private', str(rows))
        result=await g.handle('open',dict(sid='d'))
        self.assertEqual([r['text'] for r in result['messages']],['请求','调用工具','公开'])
        self.assertFalse(result['owned'])
        self.assertTrue((await g.handle('send',dict(sid='d',text='bad',revision=result['revision'])))['conflict'])
        self.assertTrue((await g.handle('cancel',dict(sid='d')))['conflict'])
        v=g.views['d']
        emit=lambda k,**p:v.event(dict(type=k,payload=p,admission_id='desktop'))
        emit('tool.start',tool_call_id='a',tool_name='terminal',args='private')
        emit('tool.start',tool_call_id='a',tool_name='terminal')
        self.assertEqual(v.result()['tools'],1)
        self.assertEqual(v.result()['phase'],'正在运行命令')
        emit('tool.complete',tool_call_id='a')
        emit('message.delta',text='公开增量')
        self.assertNotIn('private',str(v.result()))
        self.assertEqual(v.result()['messages'][-1]['text'],'公开增量')
        self.assertEqual(v.result()['activity'][0]['state'],'done')
        emit('message.complete')
        self.assertFalse(v.running)
        self.assertEqual(c.sent,[])
        v.last_check=float('inf')
        await v.read(c)
        a=dict(sid='d',text='go',revision=v.rev)
        self.assertTrue((await g.handle('send',a))['owned'])
        self.assertTrue((await g.handle('send',a))['conflict'])
        self.assertEqual(c.sent,['go'])
        g.views['alias'] = v
        previous = v.result()['admission']
        v.mine = 'next-admission'
        self.assertTrue((await g.handle('cancel',dict(sid='alias',expected=previous)))['conflict'])
        self.assertEqual(v.mine, 'next-admission')

class HistoryClient(Client):
    def __init__(self):
        super().__init__()
        self.calls = []
        self.pages = {
            None: dict(rows=[dict(row_kind='message', role='assistant', row_id=6, text='最新')],
                       next_cursor='private-edge', reset=True),
            'private-edge': dict(rows=[
                dict(row_kind='message', role='user', text='提问'),
                dict(row_kind='message', role='tool', name='terminal', context='private',
                     args={'command':'private'}, display_metadata={'is_error':True}),
                dict(row_kind='message', role='tool', name='write_file', content='{"success":true,"output":"private"}'),
                dict(row_kind='message', role='tool', name='private', text='private'),
                dict(row_kind='message', role='assistant', text='回答', reasoning='private'),
                dict(row_kind='message', role='assistant', text='', reasoning='private'),
                dict(row_kind='message', role='assistant', text='private', display_kind='hidden'),
                dict(row_kind='compaction', role='system', text='private'),
            ], next_cursor='private-first', reset=False),
            'private-first': dict(rows=[dict(row_kind='message', role='user', text='最早')], reset=False),
        }

    async def rpc(self, name, **kw):
        self.calls.append(name)
        if name == 'session.transcript':
            assert kw['order'] == 'latest'
            page = self.pages[kw.get('cursor')]
            return dict(page, rows=page['rows'][-kw['limit']:])
        return await super().rpc(name, **kw)

class TestHistory(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = HistoryClient()
        self.gateway = Gateway(self.client)
        await self.gateway.handle('catalog', {})
        self.latest = await self.gateway.handle('open', {'sid':'d'})
        self.request = dict(sid='d', cursor=self.latest['historyCursor'])

    async def test_pages_and_retry(self):
        self.assertFalse(self.latest['partial'])
        self.assertNotIn('private', str(self.latest))
        page = await self.gateway.handle('older', self.request)
        self.assertEqual(page['messages'], [
            dict(role='user', text='提问'), dict(role='tool', text='运行命令失败'),
            dict(role='tool', text='编辑文件成功'), dict(role='tool', text='调用工具'),
            dict(role='answer', text='回答')])
        self.assertNotIn('private', str(page))
        self.assertFalse(page['partial'])
        self.assertEqual(page, await self.gateway.handle('older', self.request))
        oldest = await self.gateway.handle('older', dict(sid='d', cursor=page['historyCursor']))
        self.assertEqual(oldest, dict(sessionId='d', messages=[dict(role='user', text='最早')], partial=False))
        again = await self.gateway.handle('open', {'sid':'d'})
        self.assertEqual(again['historyCursor'], self.request['cursor'])
        self.assertEqual(self.client.calls.count('session.resume'), 1)

    async def test_reject_other_view_and_changed_boundary(self):
        self.gateway.views['alias'] = self.gateway.views['d']
        for sid in ('missing', 'alias'):
            self.assertEqual(await self.gateway.handle('older', dict(self.request, sid=sid)), {'conflict':True})
        self.client.pages[None]['next_cursor'] = 'changed'
        self.assertEqual(await self.gateway.handle('older', self.request), {'conflict':True})
        changed = await self.gateway.handle('read', dict(sid='d', revision=self.latest['revision']))
        self.assertNotEqual(changed['historyCursor'], self.request['cursor'])
        self.assertEqual(self.client.calls.count('session.resume'), 1)

    async def test_truncated_row_is_partial_without_cursor(self):
        self.client.pages['private-edge'] = dict(rows=[
            dict(row_kind='message', role='assistant', text='片段', truncated=True)])
        page = await self.gateway.handle('older', self.request)
        self.assertTrue(page['partial'])
        self.assertNotIn('historyCursor', page)

    async def test_older_keeps_pending_submission(self):
        view = self.gateway.views['d']
        view.messages.append(dict(role='user', text='待写入'))
        await self.gateway.handle('older', self.request)
        self.assertEqual(view.messages[-1]['text'], '待写入')

    async def test_reset_invalidates_token(self):
        self.client.pages['private-edge']['reset'] = True
        self.assertEqual(await self.gateway.handle('older', self.request), {'conflict':True})
        self.assertEqual(await self.gateway.handle('older', self.request), {'conflict':True})
        refreshed = await self.gateway.handle('read', dict(sid='d', revision=self.latest['revision']))
        self.assertNotEqual(refreshed['historyCursor'], self.request['cursor'])

    async def test_over_budget_repages_from_same_edge(self):
        class LargePage(HistoryClient):
            async def rpc(self, name, **kw):
                if name != 'session.transcript':
                    return await super().rpc(name, **kw)
                end = int(kw.get('cursor', 3))
                start = max(0, end - kw['limit'])
                return dict(rows=[dict(row_kind='message', role='user', text=str(i)*360000)
                                  for i in range(start, end)], next_cursor=str(start) if start else None)
        self.gateway.g = LargePage()
        page = await self.gateway.handle('open', dict(sid='d'))
        for digit in '210':
            self.assertEqual([msg['text'] for msg in page['messages']], [digit*360000])
            if digit != '0':
                page = await self.gateway.handle('older', dict(sid='d', cursor=page['historyCursor']))
        self.assertFalse(page['partial'])


CAPABILITIES = ['durable-admission-v1', 'session-transcript-v1', 'slash-exec-attachments-v1']


class SubmitClient(Client):
    def __init__(self):
        super().__init__()
        self.rows = [dict(row_kind='message', role='assistant', text='same', row_id=1)]
        self.reply = dict(admission_id='m', status='started')
        self.replay = []
        self.on_submit = None
        self.cancel_error = None
        self.capabilities = CAPABILITIES
        self.uploads = []
        self.bad_upload = False
        self.live = [dict(session_id='d', source='local', running=False, message_count=1)]

    async def rpc(self, name, **kw):
        if name == 'session.resume':
            return dict(session_id='d', subscription_id='sub', running=False,
                        replay_epoch='epoch', last_sequence=12)
        if name == 'session.list':
            return {'sessions': self.live}
        if name == 'runtime.describe':
            return {'capabilities': self.capabilities}
        if name == 'image.attach_bytes':
            self.uploads.append(kw)
            if self.bad_upload and len(self.uploads) == 2:
                return {'attached': False}
            return dict(attached=True, mime='image/png', path=str(Path.cwd() / f'{len(self.uploads)}.png'))
        if name == 'prompt.cancel':
            if self.cancel_error:
                raise self.cancel_error
            return self.reply
        if name == 'session.transcript':
            return dict(rows=list(self.rows))
        if name == 'prompt.submit':
            self.sent.append(kw)
            if self.on_submit:
                self.on_submit(kw)
            return self.reply
        if name == 'prompt.receipt':
            return self.reply
        if name == 'session.events.since':
            assert kw == dict(session_id='d', replay_epoch='epoch', last_sequence=12)
            return dict(replay_epoch='epoch', events=self.replay)
        raise AssertionError(name)


class TestSubmission(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = SubmitClient()
        self.gateway = Gateway(self.client)
        await self.gateway.handle('catalog', {})
        result = await self.gateway.handle('open', dict(sid='d'))
        self.view = self.gateway.views['d']
        self.request = dict(sid='d', text='go', revision=result['revision'])

    async def send(self, **params):
        return await self.gateway.handle('send', dict(self.request, **params))

    async def read(self):
        return await self.gateway.handle('read', dict(sid='d'))

    def completion(self, **fields):
        receipt = dict(submission_id=self.client.sent[-1]['input_id'], final_assistant_row_id=2)
        payload = dict(admission_id='m', status='complete', outcome='completed', text='same',
                       persisted_turn=receipt)
        return dict(type='message.complete', payload=dict(payload, **fields))

    async def test_visible_row_only(self):
        result = await self.send()
        self.assertNotIn('attachments', self.client.sent[0])
        self.assertEqual(result['admission'], 'm')
        self.assertEqual(result['submittedAdmission'], 'm')
        for expected in ('wrong', None):
            self.assertEqual(await self.gateway.handle('cancel', dict(sid='d', expected=expected)),
                             {'conflict': True})
        self.view.event(self.completion())
        self.assertIsNone((await self.read())['completedAdmission'])
        old = self.client.rows[0]
        self.client.rows.append(dict(old, row_id=2, display_kind='hidden'))
        self.assertIsNone((await self.read())['completedAdmission'])
        self.client.rows[-1] = dict(old, row_id=2, text='  ')
        self.assertIsNone((await self.read())['completedAdmission'])
        self.client.rows[-1] = dict(old, row_id=2)
        result = await self.read()
        self.assertEqual(result['completedAdmission'], 'm')
        self.assertIsNone(result['admission'])
        self.assertNotIn('submittedAdmission', result)
        self.assertEqual((await self.read())['completedAdmission'], 'm')
        self.client.rows.pop()
        self.view.dirty = True
        self.assertIsNone((await self.read())['completedAdmission'])

    async def test_early_event_and_next_turn(self):
        self.client.on_submit = lambda _: self.view.event(self.completion())
        result = await self.send()
        self.client.rows.append(dict(self.client.rows[0], row_id=2))
        self.assertIsNone(result['admission'])
        self.assertEqual(result['submittedAdmission'], 'm')
        result = await self.read()
        self.assertEqual(result['completedAdmission'], 'm')
        self.client.on_submit = None
        self.client.reply = dict(admission_id='n', status='started')
        result = await self.send(revision=result['revision'])
        self.assertIsNone(result['completedAdmission'])
        self.assertEqual(result['admission'], 'n')

    async def test_late_completion_does_not_restore_old_session_info(self):
        await self.send()
        event = self.completion(model='old', usage=dict(total=4, context_used=2, context_max=10))
        self.view.event(event)
        self.assertEqual(self.view.info, dict(model='old', totalTokens=4, contextUsed=2, contextSize=10))
        self.view.event(dict(type='session.info', payload=dict(model='new')))
        self.view.event(dict(type='session.usage', payload=dict(total_tokens=9, context_tokens=4, context_length=12)))
        revision = self.view.rev
        self.view.event(event)
        self.assertEqual(self.view.rev, revision)
        self.assertEqual(self.view.info, dict(model='new', totalTokens=9, contextUsed=4, contextSize=12))

    async def test_late_completion_after_receipt_and_new_turn_keeps_current_state(self):
        self.client.reply.update(status='terminal', outcome='completed')
        result = await self.send()
        event = self.completion(model='old', usage=dict(total=2))
        self.client.reply = dict(admission_id='n', status='started')
        await self.send(revision=result['revision'])
        self.view.event(dict(type='session.info', payload=dict(model='new', total_tokens=7)))
        self.view.event(event)
        self.assertEqual(self.view.info, dict(model='new', totalTokens=7))
        self.assertEqual(self.view.mine, 'n')
        self.assertTrue(self.view.running)

    async def test_terminal_receipt_and_replay(self):
        self.client.reply.update(status='terminal', outcome='completed')
        result = await self.send()
        self.assertIsNone(result['admission'])
        self.assertEqual(result['submittedAdmission'], 'm')
        self.client.replay = [self.completion(admission_id='wrong'), self.completion()]
        self.client.rows.append(dict(self.client.rows[0], row_id=2))
        self.assertEqual((await self.read())['completedAdmission'], 'm')

    async def test_receipt_alone_cannot_bind_answer(self):
        await self.send()
        self.client.reply.update(status='terminal', outcome='completed')
        self.client.rows.append(dict(self.client.rows[0], row_id=2))
        self.view.last_check = 0
        result = await self.read()
        self.assertIsNone(result['completedAdmission'])
        self.assertIsNone(result['admission'])

    async def test_failed_turn(self):
        await self.send()
        self.client.rows.append(dict(self.client.rows[0], row_id=2))
        self.view.event(self.completion(status='error', outcome='failed'))
        result = await self.read()
        self.assertIsNone(result['completedAdmission'])
        self.assertEqual(result['terminalAdmission'], 'm')

    async def test_cancelled_and_empty(self):
        await self.send()
        self.view.event(self.completion(status='interrupted', outcome='cancelled'))
        result = await self.read()
        self.assertEqual(result['stop'], 'cancelled')
        self.assertEqual(result['terminalAdmission'], 'm')
        self.assertIsNone(result['completedAdmission'])
        self.client.reply.update(admission_id='n')
        await self.send(revision=result['revision'])
        self.view.event(self.completion(admission_id='n', text='', persisted_turn={}))
        result = await self.read()
        self.assertEqual(result['terminalAdmission'], 'n')
        self.assertIsNone(result['completedAdmission'])

    async def test_wrong_submission(self):
        await self.send()
        self.client.rows.append(dict(self.client.rows[0], row_id=2))
        self.view.event(self.completion(persisted_turn=dict(submission_id='other', final_assistant_row_id=2)))
        self.assertIsNone((await self.read())['completedAdmission'])

    async def test_image_capability(self):
        for capabilities, native in ((CAPABILITIES, True), (CAPABILITIES[:-1], False), ([], False)):
            self.client.capabilities = capabilities
            self.assertEqual(await self.gateway.handle('imageCapability', {}), {'native': native})
        self.assertFalse(self.client.uploads)
        self.assertFalse(self.client.sent)

    async def test_image_capability_errors(self):
        with patch.object(self.client, 'rpc') as rpc:
            for result in (None, {}, {'capabilities': 'invalid'}, {'capabilities': [None]}):
                rpc.return_value = result
                with self.assertRaises(RuntimeError):
                    await self.gateway.handle('imageCapability', {})
            rpc.side_effect = TimeoutError()
            with self.assertRaises(TimeoutError):
                await self.gateway.handle('imageCapability', {})

    async def test_images(self):
        data = base64.b64encode(b'\x89PNG\r\n\x1a\nmock').decode()
        image = dict(data=data, mime='image/png')
        self.assertEqual((await self.send(images=[image, image]))['submittedAdmission'], 'm')
        self.assertEqual(self.client.uploads, [dict(session_id='d', content_base64=data)] * 2)
        self.assertEqual(len(self.client.sent), 1)
        self.assertEqual(self.client.sent[0]['attachments'], [
            dict(path=str(Path.cwd() / '1.png'), mime='image/png'),
            dict(path=str(Path.cwd() / '2.png'), mime='image/png')])

    async def test_rejected_staging(self):
        data = base64.b64encode(b'\x89PNG\r\n\x1a\nmock').decode()
        image = dict(data=data, mime='image/png')
        for invalid in ([], [image] * 7, [image, dict(image, mime='image/gif')],
                        [dict(image, data='invalid')], [dict(image, path='client')]):
            self.assertEqual(await self.send(images=invalid), {'refusal': 'invalid_params'})
        self.assertFalse(self.client.uploads)
        self.client.capabilities = []
        self.assertEqual(await self.send(images=[image]), {'refusal': 'invalid_params'})
        self.client.capabilities = None
        self.assertEqual(await self.send(images=[image]), {'refusal': 'not_sent'})
        self.assertFalse(self.client.uploads)
        self.client.capabilities = CAPABILITIES
        self.client.bad_upload = True
        self.assertEqual(await self.send(images=[image, image]), {'refusal': 'invalid_params'})
        self.assertFalse(self.client.sent)
        self.assertFalse(self.view.unconfirmed)
        await self.send()
        self.assertNotIn('attachments', self.client.sent[0])

    async def test_uncertain_submit(self):
        image = dict(data=base64.b64encode(b'\x89PNG\r\n\x1a\nmock').decode(), mime='image/png')

        def fail(kw):
            raise TimeoutError()

        self.client.on_submit = fail
        with patch.dict(sys.modules, {'hermes_cli.gateway_client':
                        SimpleNamespace(GatewayRPCError=ValueError, NOT_SENT='not_sent')}):
            with self.assertRaises(TimeoutError):
                await self.send(images=[image])
        self.assertTrue(self.view.unconfirmed)
        self.assertEqual(len(self.client.sent), 1)

    async def test_terminal_receipt_outside_live_page(self):
        await self.send()
        self.view.event(dict(type='session.info', payload=dict(pending=[dict(admission_id='m')])))
        self.view.event(dict(type='tool.start', admission_id='m', payload=dict(tool_call_id='tool')))
        self.client.live = [dict(session_id=str(n), running=True) for n in range(200)]
        self.view.last_check = 0
        self.assertTrue((await self.read())['running'])
        self.client.reply.update(status='terminal', outcome='completed')
        self.view.last_check = 0
        result = await self.read()
        self.assertFalse(result['running'])
        self.assertFalse(result['activity'])
        self.assertIsNone(result['admission'])
        self.client.rows.append(dict(self.client.rows[0], row_id=2))
        self.view.event(dict(type='tool.start', admission_id='external', payload=dict(tool_call_id='other')))
        self.view.event(dict(type='session.info', payload=dict(model='new', total_tokens=7)))
        self.view.event(self.completion(model='old', usage=dict(total=2)))
        result = await self.read()
        self.assertEqual(result['info'], dict(model='new', totalTokens=7))
        self.assertEqual(result['completedAdmission'], 'm')
        self.assertTrue(result['running'])
        self.assertEqual(result['activity'][0]['state'], 'running')

    async def test_terminal_event_clears_active_tools(self):
        await self.send()
        self.view.event(dict(type='tool.start', admission_id='m', payload=dict(tool_call_id='tool')))
        self.view.event(self.completion(status='error', outcome='failed'))
        result = await self.read()
        self.assertFalse(result['running'])
        self.assertFalse(result['activity'])

    async def test_activity_and_alias(self):
        self.gateway.rows['alias'] = dict(sessionId='alias', running=True)
        self.gateway.rows['other'] = dict(sessionId='other', running=True)
        self.assertEqual((await self.gateway.handle('open', dict(sid='alias')))['canonicalSessionId'], 'd')
        self.assertIs(self.gateway.views['alias'], self.gateway.views['d'])
        rows = self.gateway.rows.copy()
        self.client.live = [dict(session_id=str(n), running=True) for n in range(200)]
        self.assertEqual(await self.gateway.handle('activity', {}), {'rows': []})
        self.client.live = [dict(session_id='d', running=True)]
        self.assertEqual((await self.gateway.handle('activity', {}))['rows'], [
            dict(sessionId='d', running=True), dict(sessionId='alias', running=True),
            dict(sessionId='other', running=False)])
        self.assertEqual(self.gateway.rows, rows)

    async def test_cancel_result(self):
        await self.send()
        with patch.dict(sys.modules, {'hermes_cli.gateway_client':
                        SimpleNamespace(GatewayRPCError=ValueError, NOT_SENT='not_sent')}):
            self.client.cancel_error = ValueError('permission_denied')
            args = dict(sid='d', expected='m')
            self.assertEqual(await self.gateway.handle('cancel', args), {'refusal': 'permission_denied'})
            self.client.cancel_error = None
            self.assertTrue((await self.gateway.handle('cancel', args))['cancelAccepted'])
            self.client.reply.update(status='terminal', outcome='completed')
            result = await self.gateway.handle('cancel', args)
            self.assertFalse(result['running'])
            self.assertNotIn('cancelAccepted', result)

if __name__=='__main__':unittest.main()
