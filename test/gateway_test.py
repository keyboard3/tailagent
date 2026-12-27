import asyncio
import sys
from pathlib import Path
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from hermes_gateway import Gateway

class Client:
    def __init__(self):
        self.sent = []
        self.events = asyncio.Queue()
    async def rpc(self, name, **kw):
        if name == 'session.list':
            return {'sessions':[dict(session_id='d',source='local',running=kw['scope']=='live',message_count=1),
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
    async def test_desktop(self):
        c=Client()
        g=Gateway(c)
        rows=(await g.handle('catalog',{}))['rows']
        self.assertEqual(len(rows),1)
        self.assertTrue(rows[0]['running'])
        result=await g.handle('open',dict(sid='d'))
        self.assertEqual([r['text'] for r in result['messages']],['请求','公开'])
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
if __name__=='__main__':unittest.main()
