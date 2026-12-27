import asyncio
import sys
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

if __name__=='__main__':unittest.main()
