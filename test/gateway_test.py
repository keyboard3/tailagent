import asyncio
import base64
import sys
from types import SimpleNamespace
from unittest.mock import patch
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

class TestGateway(unittest.IsolatedAsyncioTestCase):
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
        self.view.event(self.completion())
        result = await self.read()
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
