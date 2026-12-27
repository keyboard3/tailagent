"""Offline Hermes transport with the installed package's text-admission validator."""
import sys, os, json, asyncio
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from hermes_gateway import Gateway, emit
ha = Path(os.environ['HA'])
sys.path.extend([str(ha),str(ha.parent/'venv'/'Lib'/'site-packages')])
from gateway.session_ingress_media import admit_attachments
from hermes_cli.gateway_client import GatewayRPCError

class Offline:
    def __init__(self):
        self.rows={'existing': [dict(role='assistant',row_kind='message',text='原会话内容')]}
        self.events = asyncio.Queue()
        self.sent = set()
    async def rpc(self, method, **p):
        if method=='session.list':
            return dict(sessions=[dict(session_id='existing',title='已存会话',source='local',running=False,message_count=1)])
        if method=='session.create':
            assert 'cwd' not in p
            self.rows['fresh']=[]
            return dict(session_id='fresh',subscription_id='new',running=False)
        sid=p['session_id']
        if method=='session.resume':
            return dict(session_id=sid,subscription_id='old',running=False)
        if method=='session.transcript':
            return dict(rows=self.rows[sid])
        if method=='prompt.submit':
            assert not admit_attachments(p.get('attachments'))
            text=p['text']
            if text=='reject':
                raise GatewayRPCError('invalid_params')
            assert text not in self.sent
            self.sent.add(text)
            self.rows[sid].append(dict(role='user',row_kind='message',text=text))
            a='receipt-'+text
            asyncio.create_task(self.finish(sid,a,text))
            return dict(admission_id=a,status='started')
        if method=='prompt.receipt':
            return dict(status='started')
        raise ValueError(method)
    async def finish(self,sid,a,text):
        def signal(k,**p):
            self.events.put_nowait(dict(params=dict(type=k,admission_id=a,payload=p,session_id=sid)))
        await asyncio.sleep(.15)
        signal('message.delta',text='## 回答\n\n**开始')
        signal('tool.start',tool_call_id='1',tool_name='web_search')
        await asyncio.sleep(.45)
        signal('tool.complete',tool_call_id='1',is_error=True)
        signal('message.delta',text='结束**')
        await asyncio.sleep(.55)
        self.rows[sid].append(dict(role='assistant',row_kind='message',text='## 回答\n\n**开始结束**\n\n已处理 '+text))
        signal('message.complete',status='completed')
async def main():
    try:
        admit_attachments([])
    except Exception as e:
        assert getattr(e,'reason',None)=='invalid_params'
    else:
        raise AssertionError('unexpected admission')
    api=Gateway(Offline())
    pump=asyncio.create_task(api.pump())
    while line := await asyncio.to_thread(sys.stdin.buffer.readline):
        req=json.loads(line)
        result=await api.handle(req['method'],req['params'])
        emit(dict(id=req['id'],result=result))
    pump.cancel()
asyncio.run(main())
