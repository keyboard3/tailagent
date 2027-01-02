import asyncio
import base64
import hashlib
import os
import sys
from types import SimpleNamespace
from pathlib import Path
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from hermes_gateway import AttachmentReceipts, Gateway, View, image_digests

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


class TestProviderSetup(unittest.IsolatedAsyncioTestCase):
    # A deliberately invalid placeholder. All RPCs below are in-memory.
    placeholder = 'fixture-placeholder'

    async def asyncSetUp(self):
        self.profile = str(Path.cwd().resolve())
        self.endpoint = SimpleNamespace(profile_id=self.profile, instance_id='one', authority_epoch=1,
                                        runtime_protocol=1, capabilities={'session-authority-v1'},
                                        control_home=None, api_origin='http://127.0.0.1:8080')
        self.client = SimpleNamespace(reply_surface_supported=True, rpc=self.rpc,
                                      websocket=SimpleNamespace(subprotocol='hermes-gateway-v1',
                                                                remote_address=('127.0.0.1', 8080)))
        self.gateway = Gateway(self.client)
        self.gateway.endpoint = self.endpoint
        self.runtime = dict(profile_id=self.profile, instance_id='one', authority_epoch=1,
                            capabilities=['session-client-v1','client-identity-v1','durable-admission-v1'])
        self.rows = [dict(slug='deepseek', name='private /path', authenticated=False, is_user_defined=False,
                          auth_type='api_key', key_env='DEEPSEEK_API_KEY', api_url='private',
                          warning='private', models=['private']),
                     dict(slug='openai-codex', authenticated=True, auth_type='oauth_external'),
                     dict(slug='bedrock', auth_type='aws_sdk'),
                     dict(slug='custom:private', auth_type='api_key', key_env='PRIVATE_API_KEY')]
        self.calls = []
        self.reply = dict(provider=dict(slug='deepseek', authenticated=True, warning='private'))
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.release.set()
        self.owner = 'sid:S-1-5-1' if os.name == 'nt' else f'uid:{os.getuid()}'
        modules = {'gateway.owner_identity': SimpleNamespace(host_owner_subject=lambda: self.owner),
                   'hermes_cli.gateway_client': SimpleNamespace(GatewayRPCError=ProviderError)}
        scope = patch.dict(sys.modules, modules)
        scope.start()
        self.addCleanup(scope.stop)

    async def rpc(self, method, **params):
        self.calls.append(method)
        if method == 'runtime.describe':
            self.assertEqual(params, {})
            return self.runtime
        if method == 'model.options':
            self.assertEqual(params, {'include_unconfigured': True})
            return dict(providers=self.rows)
        self.assertEqual(method, 'model.save_key')
        self.assertEqual(params, dict(slug='deepseek', api_key=self.placeholder))
        self.entered.set()
        await self.release.wait()
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply

    async def request(self):
        result = await self.gateway.handle('providerList', {})
        return dict(target=result['target'], id='deepseek', secret=self.placeholder)

    async def test_public_fields_and_single_sessionless_write(self):
        result = await self.gateway.handle('providerList', {})
        self.assertRegex(result['target'], '^[0-9a-f]{64}$')
        self.assertNotIn('private', repr(result))
        self.assertEqual(result['providers'], [
            dict(id='deepseek', name='DeepSeek', kind='key', configured=False, writable=True),
            dict(id='openai-codex', name='OpenAI Codex', kind='login', configured=True, writable=False),
            dict(id='bedrock', name='AWS Bedrock', kind='external', configured=None, writable=False)])
        request = dict(target=result['target'], id='deepseek', secret=self.placeholder)
        self.assertEqual(await self.gateway.handle('providerSave', request), {'status':'saved'})
        self.assertEqual(await self.gateway.handle('providerSave', request), {'status':'rejected'})
        self.assertEqual(self.calls, ['runtime.describe', 'model.options', 'runtime.describe',
                                     'model.options', 'model.save_key'])
        self.assertNotIn(self.placeholder, repr(vars(self.gateway)))

    async def test_reject_unsupported_or_malformed_before_write(self):
        request = await self.request()
        for update in (dict(secret=''), dict(secret='line\nbreak'), dict(secret=' text'),
                       dict(target='0'*64), dict(id='openai-codex'), dict(id='custom:private'),
                       dict(profile='other'), dict(id=[]), dict(secret=None)):
            status = await self.gateway.handle('providerSave', dict(request, **update))
            self.assertIn(status['status'], ['unsupported', 'rejected'])
        self.assertNotIn('model.save_key', self.calls)

    async def test_scope_authority_and_peer_are_rechecked(self):
        request = await self.request()
        self.endpoint.profile_id = str(Path.cwd().resolve().parent)
        self.runtime['profile_id'] = self.endpoint.profile_id
        refreshed = await self.request()
        self.assertNotEqual(request['target'], refreshed['target'])
        self.assertEqual(await self.gateway.handle('providerSave', request), {'status':'rejected'})
        self.runtime['profile_id'] = self.profile
        self.assertEqual(await self.gateway.handle('providerSave', refreshed), {'status':'unsupported'})
        self.runtime['profile_id'] = self.endpoint.profile_id
        for item, field, value in ((self.endpoint, 'runtime_protocol', 2),
                                   (self.endpoint, 'authority_epoch', 2),
                                   (self.client, 'reply_surface_supported', False),
                                   (self.client.websocket, 'subprotocol', 'other'),
                                   (self.client.websocket, 'remote_address', ('127.0.0.1', 8081))):
            with patch.object(item, field, value):
                result = await self.gateway.handle('providerList', {})
                self.assertEqual(result, dict(profile='', target='', providers=[], reason='unsupported'))
        self.assertNotIn('model.save_key', self.calls)

    async def test_provider_changed_before_write(self):
        request = await self.request()
        self.rows[0]['authenticated'] = True
        self.assertEqual(await self.gateway.handle('providerSave', request), {'status':'rejected'})
        self.assertNotIn('model.save_key', self.calls)

    async def test_inventory_conflicts_and_missing_metadata_disable_writes(self):
        request = await self.request()
        self.rows.append(dict(self.rows[0]))
        self.assertEqual(await self.gateway.handle('providerSave', request), {'status':'rejected'})
        self.rows.pop()
        self.rows[0].pop('key_env')
        result = await self.gateway.handle('providerList', {})
        self.assertFalse(result['providers'][0]['writable'])
        self.rows[0]['key_env'] = 'OTHER_API_KEY'
        result = await self.gateway.handle('providerList', {})
        self.assertNotIn('deepseek', repr(result))
        self.assertNotIn('model.save_key', self.calls)

    async def test_unknown_outcome_no_retry_or_diagnostics(self):
        for reply in (TimeoutError(self.placeholder), ProviderError(5034), ProviderError(4064), {'provider':None},
                      {'provider':{'slug':'other', 'authenticated':True}}):
            self.reply = reply
            request = await self.request()
            self.assertEqual(await self.gateway.handle('providerSave', request), {'status':'unknown'})
            self.assertEqual(await self.gateway.handle('providerSave', request), {'status':'rejected'})
        self.assertEqual(self.calls.count('model.save_key'), 5)

    async def test_managed_or_old_owner_locks_current_connection(self):
        for code, status, reason in ((4006, 'rejected', 'managed'), (-32601, 'unsupported', 'unsupported')):
            self.gateway = Gateway(self.client)
            self.gateway.endpoint = self.endpoint
            request = await self.request()
            self.reply = ProviderError(code)
            self.assertEqual(await self.gateway.handle('providerSave', request),
                             {'status':status, 'reason':'managed'} if code==4006 else {'status':status})
            result = await self.gateway.handle('providerList', {})
            self.assertEqual(result['reason'], reason)
            self.assertFalse(any(row['writable'] for row in result['providers']))

    async def test_concurrent_submission_is_rejected(self):
        request = await self.request()
        self.release.clear()
        pending = asyncio.create_task(self.gateway.handle('providerSave', request))
        await self.entered.wait()
        self.assertEqual(await self.gateway.handle('providerSave', request), {'status':'rejected'})
        self.assertEqual((await self.gateway.handle('providerList', {}))['reason'], 'unsupported')
        self.release.set()
        self.assertEqual(await pending, {'status':'saved'})
        self.assertEqual(self.calls.count('model.save_key'), 1)


class TestHandoff(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await TestProviderSetup.asyncSetUp(self)
        self.sid = 'local-' + 'a' * 64
        def derive(profile, principal, request):
            self.assertEqual((profile, principal), (self.profile, self.owner))
            self.assertRegex(request, r'^[a-f0-9]{32}$')
            return self.sid
        scope = patch.dict(sys.modules, {'persistence.authority.bindings': SimpleNamespace(local_session_id=derive)})
        scope.start()
        self.addCleanup(scope.stop)
        self.snap = dict(session_id=self.sid, stored_session_id=self.sid, subscription_id='sub',
                         revision=1, execution_generation=0, authority_epoch=1,
                         replay_epoch='epoch', last_sequence=0, running=False, message_count=0,
                         messages=[], pending=[], prompts=[], open_requests=[],
                         info=dict(profile_id=self.profile, desktop_protocol='hermes-gateway-v1',
                                   source='acp', edit_approval_policy='ask'))
        self.receipt = dict(status='queued', admission_id='m', authority_epoch=1,
                            ref=dict(session_id=self.sid, profile_id=self.profile))
        offer = await self.gateway.handle('handoffTarget', {})
        self.assertEqual(set(offer), {'target', 'profile'})
        self.assertRegex(offer['target'], r'^[a-f0-9]{64}$')
        self.assertEqual(self.calls, ['runtime.describe'])
        self.target = dict(handoffTarget=offer['target'])
        self.sent = []

    async def rpc(self, method, **params):
        self.calls.append(method)
        if method == 'runtime.describe':
            return self.runtime
        if method == 'session.create':
            self.assertEqual(set(params), {'request_id', 'source', 'editor'})
            self.assertEqual(params['source'], 'acp')
            self.assertEqual(params['editor'], dict(mcp_servers=[], edit_approval_policy='ask'))
            return self.snap.copy()
        if method == 'session.resume':
            self.assertEqual(params, dict(session_id=self.sid, omit_messages=True))
            return self.snap.copy()
        if method == 'prompt.submit':
            self.sent.append(params)
            return self.receipt
        raise AssertionError(method)

    async def draft(self):
        result = await self.gateway.handle('new', self.target)
        return dict(self.target, sid=result['sessionId'], revision=result['revision'], text='  原文\n第二行')

    async def test_exact_text_and_one_admission(self):
        params = await self.draft()
        result = await self.gateway.handle('send', params)
        self.assertEqual(result['submittedAdmission'], 'm')
        self.assertEqual(await self.gateway.handle('send', params), {'conflict': True})
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(set(self.sent[0]), {'session_id', 'input_id', 'text'})
        self.assertEqual(self.sent[0]['text'], params['text'])
        self.assertNotIn('model.options', self.calls)

    async def test_no_extra_context_or_changed_target(self):
        self.assertTrue((await self.gateway.handle('new', dict(self.target, cwd='/private')))['conflict'])
        params = await self.draft()
        for extra in (dict(images=[]), dict(model='x'), dict(text=' /reset'), dict(text='!shell'),
                      dict(text='正文\n@file:notes')):
            self.assertEqual(await self.gateway.handle('send', dict(params, **extra)), {'refusal': 'invalid_params'})
        self.runtime['instance_id'] = 'other'
        self.assertEqual(await self.gateway.handle('handoffTarget', {}), {})
        self.assertEqual(await self.gateway.handle('send', params), {'conflict': True})
        self.assertFalse(self.sent)

    async def test_reject_existing_and_wrong_owner(self):
        for change in (dict(session_id='other'), dict(stored_session_id='other'), dict(message_count=1),
                       dict(pending=[{}]), dict(running=True), dict(execution_generation=1),
                       dict(info=dict(self.snap['info'], profile_id='other'))):
            with patch.dict(self.snap, change), self.assertRaises(ValueError):
                await self.draft()
        self.assertFalse(self.gateway.views)

    async def test_changed_before_submit(self):
        for change in (dict(message_count=1), dict(pending=[{}]), dict(last_sequence=1), dict(prompts=[{}])):
            params = await self.draft()
            with patch.dict(self.snap, change):
                self.assertNotIn('submittedAdmission', await self.gateway.handle('send', params))
            self.assertTrue((await self.gateway.handle('send', params))['conflict'])
            self.gateway.views.clear()
            self.gateway.rows.clear()
        self.assertFalse(self.sent)

    async def test_mismatched_receipt_never_retried(self):
        params = await self.draft()
        self.receipt['ref']['session_id'] = 'other'
        with self.assertRaisesRegex(RuntimeError, 'unknown'):
            await self.gateway.handle('send', params)
        self.assertTrue((await self.gateway.handle('send', params))['conflict'])
        self.assertEqual(len(self.sent), 1)


class ProviderError(ValueError):
    def __init__(self, code):
        super().__init__('private')
        self.code = code


class TestPicker(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = PickerClient()
        self.gateway = Gateway(self.client)
        self.view = await self.gateway.handle('new', {})
        self.params = dict(sid='d', revision=self.view['revision'], value='provider-1/vendor/next')

    async def test_picker_reloads_once_on_read_recovery(self):
        view = self.gateway.views['d']
        view.event(dict(type='session.replay_gap'))
        with patch.object(self.client, 'rpc', wraps=self.client.rpc) as rpc:
            result = await self.gateway.handle('read', dict(sid='d'))
            self.assertEqual(result['modelOptions'], self.view['modelOptions'])
            self.assertEqual(result['effortOptions'], self.view['effortOptions'])
            await self.gateway.handle('read', dict(sid='d'))
            self.assertEqual([call.args[0] for call in rpc.call_args_list].count('model.options'), 1)
        warning = await self.gateway.handle('model', dict(self.params, revision=result['revision']))
        self.assertIn('confirmationRequired', warning)

    async def test_inventory_reasons_are_bounded_and_recover(self):
        view = self.gateway.views['d']
        provider = dict(slug='provider-1', models=[], warning='private', reauth_email='private')
        expired = dict(provider, authenticated=False, reauth_required=True)
        unsigned = dict(provider, authenticated=False)
        blocked = dict(provider, models=['m'], unavailable_models=['m'])
        for rows, expected in [([], 'empty'), ([expired], 'reauth_required'),
                               ([unsigned], 'unauthenticated'), ([blocked], 'unavailable'),
                               ([expired, unsigned], 'empty'), ([expired, blocked], 'empty'),
                               ([dict(provider, models='private')], 'failed')]:
            with self.subTest(expected=expected):
                previous = view.rev
                changed = view.options_state != expected
                with patch.object(self.client, 'rpc', return_value=dict(providers=rows)):
                    await view.load_picker(self.client)
                self.assertEqual(view.rev, previous + int(changed))
                self.assertEqual(view.picker(), dict(modelOptionsState=expected))
        with patch.object(self.client, 'rpc', side_effect=RuntimeError('private')):
            await view.load_picker(self.client)
        self.assertEqual(view.picker(), dict(modelOptionsState='failed'))
        missing = RuntimeError('private')
        missing.unknown_method = True
        with patch.object(self.client, 'rpc', side_effect=missing):
            await view.load_picker(self.client)
        self.assertEqual(view.picker(), dict(modelOptionsState='unsupported'))
        await view.load_picker(self.client)
        self.assertEqual(view.picker()['modelOptions'], self.view['modelOptions'])
        self.assertNotIn('modelOptionsState', view.picker())

    async def test_unlisted_and_unknown_routes_keep_model_choices(self):
        for info, expected in [(dict(model='other', provider='provider-1'), 'current_unlisted'),
                               (dict(model='vendor/model:v2'), 'current_unknown')]:
            self.client.info = info
            result = await self.gateway.handle('new', {})
            self.assertEqual(result['modelOptionsState'], expected)
            self.assertEqual(result['modelValue'], '')
            self.assertEqual(result['effortOptions'], [])
            self.assertEqual(result['modelOptions'], self.view['modelOptions'])
            warning = await self.gateway.handle('model', dict(self.params, revision=result['revision']))
            self.assertIn('confirmationRequired', warning)

    async def test_incomplete_readback_does_not_reuse_previous_settings(self):
        await self.gateway.handle('model', self.params)
        original = self.client.rpc

        async def rpc(name, **kw):
            if name == 'session.info':
                return dict(model='vendor/next', credential_hint='private')
            return await original(name, **kw)

        with patch.object(self.client, 'rpc', side_effect=rpc):
            result = await self.gateway.handle('model', dict(self.params, confirm=True))
        self.assertEqual(result, {'conflict': True})
        current = self.gateway.views['d'].result()
        self.assertEqual(current['modelOptionsState'], 'current_unknown')
        self.assertEqual(current['modelValue'], '')
        self.assertEqual(current['effortValue'], '')
        self.assertNotIn('provider', current['info'])
        self.assertNotIn('private', str(current))

    async def test_failed_readback_blocks_send_until_recovered(self):
        await self.gateway.handle('model', self.params)
        original = self.client.rpc

        async def rpc(name, **kw):
            if name == 'session.info':
                raise RuntimeError('private')
            return await original(name, **kw)

        with patch.object(self.client, 'rpc', side_effect=rpc):
            result = await self.gateway.handle('model', dict(self.params, confirm=True))
            self.assertEqual(result, {'conflict': True})
            current = self.gateway.views['d'].result()
            self.assertEqual(current['modelOptionsState'], 'current_unknown')
            send = await self.gateway.handle('send', dict(sid='d', revision=current['revision'], text='go'))
            self.assertEqual(send, {'conflict': True})
            self.assertEqual(self.client.sent, [])
        restored = await self.gateway.handle('read', self.params)
        self.assertEqual(restored['modelValue'], self.params['value'])

    async def test_deferred_receipt_is_not_a_successful_switch(self):
        await self.gateway.handle('model', self.params)
        original = self.client.rpc

        async def rpc(name, **kw):
            result = await original(name, **kw)
            if name == 'session.mutate':
                result['status'] = 'deferred'
            return result

        with patch.object(self.client, 'rpc', side_effect=rpc):
            result = await self.gateway.handle('model', dict(self.params, confirm=True))
        self.assertEqual(result, {'conflict': True})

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

    async def test_model_readback_mismatch_keeps_actual_selection(self):
        self.client.ignore = True
        warning = await self.gateway.handle('model', self.params)
        self.assertIn('confirmationRequired', warning)
        self.assertEqual(await self.gateway.handle('model', dict(self.params, confirm=True)), {'conflict': True})
        self.assertEqual(self.gateway.views['d'].picker()['modelValue'], self.view['modelValue'])


class TestWorkspace(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = WorkspaceClient()
        self.gateway = Gateway(self.client)

    async def test_explicit_workspace_and_metadata(self):
        result = await self.gateway.handle('new', {'cwd': self.client.cwd})
        self.assertEqual(result['modelOptionsState'], 'unsupported')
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

    async def test_session_details_project_only_attached_native_results(self):
        c = Client()
        g = Gateway(c)
        view = View(dict(session_id='owner', subscription_id='sub', running=False))
        g.views['alias'] = view
        calls = []
        reply = dict(lines=['Unavailable: private', 'Session   [||    ]  <1% used  ·  private',
                            'API key quota: 0% remaining (100% used) • private',
                            'Credits balance: $12.34', 'API key usage: $4.56 total • private',
                            'Credits balance: $99.99 private'], nous_lines=['private'])

        async def rpc(name, **params):
            calls.append((name, params))
            if reply is None:
                raise RuntimeError('private')
            return reply

        c.rpc = rpc
        args = dict(sid='alias')
        for invalid in [dict(sid='owner'), dict(args, key='x'), {}]:
            self.assertEqual(await g.handle('accountUsage', invalid), dict(available=False, lines=[]))
        self.assertEqual(calls, [])
        self.assertEqual(await g.handle('accountUsage', args), dict(available=True, lines=[
            '会话已用 <1%', 'API Key 额度剩余 0%', '账户余额：$12.34', 'API Key 累计用量：$4.56']))
        reply = dict(subagents=[dict(subagent_id='sa-1', goal='test ' * 100, status='running',
                                    child_session_id='private'), dict(subagent_id='??')])
        result = await g.handle('subagents', args)
        self.assertEqual(result, dict(available=True, rows=[dict(id='sa-1', title=('test ' * 24).strip(), status='running')]))
        self.assertEqual(calls, [('session.account_usage', dict(session_id='owner')),
                                 ('subagent.list', dict(session_id='owner'))])
        reply = dict(subagents=[])
        self.assertEqual(await g.handle('subagents', args), dict(available=True, rows=[]))
        for reply in [dict(lines=['private']), dict(lines=['Credits balance: $0.00']),
                      dict(session_id='other', lines=['Credits balance: $3.00'],
                                                 subagents=[]), None]:
            self.assertEqual(await g.handle('accountUsage', args), dict(available=False, lines=[]))
            self.assertEqual(await g.handle('subagents', args), dict(available=False, rows=[]))
        calls.clear()
        for sid in ('alias', 'owner'):
            g.channels[sid] = 'external'
            await g.handle('accountUsage', args)
            g.channels.clear()
        view.gap = True
        await g.handle('subagents', args)
        self.assertEqual(calls, [])

    async def test_only_live_confirmed_notice_events(self):
        c = Client()
        g = Gateway(c)
        g.views['d'] = View(dict(session_id='d', subscription_id='sub', running=True,
                                  replay_epoch='epoch', last_sequence=2))
        g.views['external'] = g.views['d']
        g.channels['external'] = 'external'
        def send(seq, admission, kind='message.complete', **payload):
            c.events.put_nowait(dict(method='event', params=dict(session_id='d', type=kind,
                replay_epoch='epoch', seq=seq, admission_id=admission, payload=payload)))
        send(2, 'old', status='complete', outcome='completed')
        send(3, 'a', 'approval.request', prompt_id='private')
        send(3, 'a', 'approval.request', prompt_id='private')
        send(4, 'a', status='complete', outcome='completed')
        send(5, 'b', status='error', outcome='failed', error='private')
        send(6, 'c', status='interrupted', outcome='cancelled')
        send(7, 'd', status='complete')
        send(None, 'e', status='complete', outcome='completed')
        send(9, 'f', status='complete', outcome='completed')
        c.events.put_nowait(RuntimeError('disconnect'))
        notifications = []
        with patch('hermes_gateway.emit', notifications.append):
            await g.pump()
        events = [row['params']['noticeEvent'] for row in notifications if 'noticeEvent' in row['params']]
        self.assertEqual([e['kind'] for e in events], ['waiting', 'completed', 'failed'])
        self.assertEqual(len({e['id'] for e in events}), 3)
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


class SteerClient(SubmitClient):
    def __init__(self):
        super().__init__()
        self.snapshot = dict(session_id='d', subscription_id='sub', running=False, revision=1,
                             authority_epoch=3, execution_generation=7, prompts=[], pending=[],
                             replay_epoch='epoch', last_sequence=12,
                             info=dict(source='acp', desktop_protocol='hermes-gateway-v1', profile_id='profile'))
        self.reply.update(ref=dict(session_id='d', profile_id='profile'), sequence=1, outcome=None,
                          authority_epoch=3, execution_generation=7)
        self.ack = dict(status='queued', authority_epoch=3, execution_generation=7, text='补充说明')
        self.calls = []
        self.before_receipt = None
        self.before_ack = None

    async def rpc(self, name, **kw):
        self.calls.append((name, kw))
        if name == 'session.resume':
            return self.snapshot
        if name == 'prompt.receipt' and self.before_receipt:
            await self.before_receipt()
        if name == 'session.steer':
            if self.before_ack:
                await self.before_ack()
            if isinstance(self.ack, Exception):
                raise self.ack
            return self.ack
        return await super().rpc(name, **kw)


class TestSteer(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = SteerClient()
        self.gateway = Gateway(self.client)
        await self.gateway.handle('catalog', {})
        self.opened = await self.gateway.handle('open', dict(sid='d'))
        self.view = self.gateway.views['d']

    async def send(self):
        result = await self.gateway.handle('send', dict(sid='d', text='go', revision=self.opened['revision']))
        self.client.calls.clear()
        return result

    async def steer(self, ticket, **params):
        request = dict(sid='d', expected='m', steerId=ticket, text='补充说明')
        result = await self.gateway.handle('steer', dict(request, **params))
        self.assertEqual(set(result), {'steerStatus'})
        return result['steerStatus']

    def start(self, **changes):
        frame = dict(type='message.start', session_id='d', admission_id='m', authority_epoch=3,
                     execution_generation=7, replay_epoch='epoch', seq=13)
        self.view.event(dict(frame, **changes))

    async def test_one_shot_and_manual_followup_preserve_turn(self):
        result = await self.send()
        ticket = result['steerId']
        self.assertRegex(ticket, r'^[a-f0-9]{32}$')
        self.assertEqual((await self.gateway.handle('read', dict(sid='d')))['steerId'], ticket)
        original = self.view.turn
        self.assertEqual(await self.steer(ticket), 'accepted')
        self.assertEqual(await self.steer(ticket), 'stale')
        self.assertEqual(self.client.calls, [
            ('prompt.receipt', dict(session_id='d', admission_id='m')),
            ('session.steer', dict(session_id='d', execution_generation=7, text='补充说明'))])
        self.assertIs(self.view.turn, original)
        self.assertEqual(self.view.mine, 'm')
        refreshed = await self.gateway.handle('read', dict(sid='d', revision=result['revision']))
        self.assertGreater(refreshed['revision'], result['revision'])
        self.assertNotIn('补充说明', str(refreshed))
        self.assertNotEqual(refreshed['steerId'], ticket)
        self.client.ack['text'] = 'x' * 16384
        self.assertEqual(await self.steer(refreshed['steerId'], text=self.client.ack['text']), 'accepted')
        self.assertEqual(len(self.client.sent), 1)

    async def test_alias_targets_canonical_session(self):
        self.gateway.views['alias'] = self.view
        ticket = (await self.send())['steerId']
        self.assertEqual(await self.steer(ticket, sid='alias'), 'accepted')
        self.assertEqual([params['session_id'] for _, params in self.client.calls], ['d', 'd'])

    async def test_queued_requires_start(self):
        self.client.reply.update(status='queued', execution_generation=None)
        self.assertNotIn('steerId', await self.send())
        self.view.event(dict(type='tool.start', admission_id='m', execution_generation=7))
        self.assertNotIn('steerId', self.view.result())
        self.start()
        self.client.reply.update(status='started', execution_generation=7)
        self.assertEqual(await self.steer(self.view.result()['steerId']), 'accepted')

    async def test_foreign_waiting_and_stale_generation(self):
        self.client.reply.update(status='queued')
        self.assertNotIn('steerId', await self.send())
        self.start(admission_id='other')
        self.assertNotIn('steerId', self.view.result())
        self.start(seq=14)
        ticket = self.view.result()['steerId']
        self.view.event(dict(type='approval.request', admission_id='m', payload=dict(prompt_id='approve')))
        self.assertNotIn('steerId', self.view.result())
        self.view.event(dict(type='approval.settled', admission_id='m', payload=dict(prompt_id='approve')))
        self.assertEqual(await self.steer(ticket), 'stale')
        ticket = self.view.result()['steerId']
        self.start(seq=15, execution_generation=8)
        self.assertEqual(await self.steer(ticket), 'stale')
        self.assertFalse(self.client.calls)

    async def test_old_protocol_and_missing_evidence(self):
        for change in (dict(info={}), dict(prompts=None), dict(authority_epoch=True), dict(replay_epoch=None),
                       dict(subscription_id=None), dict(pending=None), dict(execution_generation=False)):
            self.client.snapshot = dict(SteerClient().snapshot, **change)
            result = await self.gateway.handle('open', dict(sid='d'))
            result = await self.gateway.handle('send', dict(sid='d', text='go', revision=result['revision']))
            self.assertNotIn('steerId', result)
            self.gateway.views.clear()

    async def test_unknown_or_shared_pending_never_issues(self):
        await self.send()
        row = dict(self.client.reply, steering=False, input_id=self.view.turn.input_id)
        self.client.snapshot.update(running=True)
        for rows in ([dict(row, status='unknown')], [dict(row, steering=True)],
                     [row, dict(row, admission_id='second')], [dict(row, status='queued')]):
            self.client.snapshot['pending'] = rows
            result = await self.gateway.handle('open', dict(sid='d'))
            self.assertNotIn('steerId', result)
        self.client.snapshot['pending'] = [row]
        self.assertIn('steerId', await self.gateway.handle('open', dict(sid='d')))

    async def test_invalid_input_and_read_only(self):
        ticket = (await self.send())['steerId']
        params = dict(sid='d', expected='m', steerId=ticket, text='补充说明')
        for change in (dict(sid='unknown'), dict(expected='other'), dict(steerId='x' * 129),
                       dict(images=[]), dict(execution_generation=7)):
            result = await self.gateway.handle('steer', dict(params, **change))
            self.assertEqual(result, {'steerStatus':'stale'})
        self.gateway.channels['d'] = 'Telegram'
        self.assertEqual(await self.steer(ticket), 'stale')
        self.gateway.channels.clear()
        for text in ('', ' \n', '\x00', '\ud800', '\udfff', 'a' * 16385, None):
            params.update(text=text, steerId=self.view.result()['steerId'])
            self.assertEqual(await self.gateway.handle('steer', params), {'steerStatus':'stale'})
        self.assertFalse(self.client.calls)

    async def test_preflight_never_retargets(self):
        ticket = (await self.send())['steerId']
        original = dict(self.client.reply)
        for change in (dict(status='unknown'), dict(status='queued'), dict(status='terminal'),
                       dict(ref=dict(session_id='other')), dict(admission_id='other'),
                       dict(execution_generation=8), dict(authority_epoch=4), dict(steering=True)):
            self.client.reply = dict(original, **change)
            self.assertEqual(await self.steer(ticket), 'stale')
            self.assertNotIn('steerId', self.view.result())
            self.client.reply = original
            self.view.last_check = 0
            ticket = (await self.gateway.handle('read', dict(sid='d')))['steerId']
        self.assertEqual({name for name, _ in self.client.calls}, {'prompt.receipt', 'session.list'})

    async def test_concurrent_and_late_terminal_receipt(self):
        ticket = (await self.send())['steerId']
        entered, release = asyncio.Event(), asyncio.Event()
        async def wait():
            entered.set()
            await release.wait()
        self.client.before_receipt = wait
        task = asyncio.create_task(self.steer(ticket))
        await entered.wait()
        self.assertNotIn('steerId', self.view.result())
        self.assertEqual(await self.steer(ticket), 'stale')
        self.view.event(dict(type='message.complete', admission_id='m', execution_generation=7))
        release.set()
        self.assertEqual(await task, 'stale')
        self.assertEqual([name for name, _ in self.client.calls], ['prompt.receipt'])

    async def test_transient_wait_invalidates_reserved_ticket(self):
        ticket = (await self.send())['steerId']

        async def wait_and_settle():
            for kind in ('approval.request', 'approval.settled'):
                self.view.event(dict(type=kind, admission_id='m', payload=dict(prompt_id='approve')))

        self.client.before_receipt = wait_and_settle
        self.assertEqual(await self.steer(ticket), 'stale')
        self.assertNotEqual(self.view.result()['steerId'], ticket)
        self.assertEqual([name for name, _ in self.client.calls], ['prompt.receipt'])

    async def test_cancelled_dispatch_locks_submission(self):
        ticket = (await self.send())['steerId']
        entered, release = asyncio.Event(), asyncio.Event()

        async def wait():
            entered.set()
            await release.wait()

        self.client.before_ack = wait
        task = asyncio.create_task(self.steer(ticket))
        await entered.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertNotIn('steerId', self.view.result())
        self.assertEqual(await self.steer(ticket), 'stale')
        self.assertEqual([name for name, _ in self.client.calls].count('session.steer'), 1)

    async def test_uncertain_ack_blocks_after_reopen_but_allows_cancel(self):
        ticket = (await self.send())['steerId']
        self.client.ack = TimeoutError('private')
        self.assertEqual(await self.steer(ticket), 'unknown')
        self.assertNotIn('steerId', self.view.result())
        self.client.snapshot.update(running=True, pending=[dict(self.client.reply, steering=False)])
        self.assertNotIn('steerId', await self.gateway.handle('open', dict(sid='d')))
        self.assertEqual(await self.steer(ticket), 'stale')
        with patch.dict(sys.modules, {'hermes_cli.gateway_client':
                        SimpleNamespace(GatewayRPCError=ValueError, NOT_SENT='not_sent')}):
            cancelled = await self.gateway.handle('cancel', dict(sid='d', expected='m'))
        self.assertTrue(cancelled['cancelAccepted'])
        self.assertNotIn('steerId', cancelled)
        self.assertEqual([name for name, _ in self.client.calls].count('session.steer'), 1)

    async def test_voice_stop_keeps_the_original_turn(self):
        ticket = (await self.send())['steerId']
        turn = self.view.turn
        self.client.ack = {'voice_stopped': True}
        self.assertEqual(await self.steer(ticket), 'voice_stopped')
        self.assertIs(self.view.turn, turn)
        self.assertEqual(self.view.mine, 'm')
        self.assertFalse(turn.finished)
        self.assertNotEqual(self.view.result()['steerId'], ticket)
        self.assertEqual(await self.steer(ticket), 'stale')
        self.assertEqual([name for name, _ in self.client.calls].count('session.steer'), 1)

    async def test_receipt_is_strict(self):
        from hermes_gateway import steer_ack
        ack = self.client.ack
        for value in (1, False, 'true', None):
            self.assertEqual(steer_ack(dict(voice_stopped=value), 7, 3, '补充说明'), 'unknown')
        for change in (dict(status='rejected'), dict(status='redirected'), dict(text='different'),
                       dict(execution_generation=8), dict(authority_epoch=4), dict(delivered=False),
                       dict(voice_stopped=True)):
            self.assertEqual(steer_ack(dict(ack, **change), 7, 3, '补充说明'), 'unknown')
        self.assertEqual(steer_ack(dict(ack, status='rejected', delivered=False), 7, 3, '补充说明'), 'rejected')

    async def test_typed_refusal_vs_unknown(self):
        class Refusal(ValueError):
            pass

        client = SimpleNamespace(GatewayClientError=ValueError, GatewayRPCError=Refusal, NOT_SENT='not_sent')
        ticket = (await self.send())['steerId']
        with patch.dict(sys.modules, {'hermes_cli.gateway_client': client}):
            for error in (Refusal('permission_denied'), ValueError('not_sent')):
                self.client.ack = error
                self.assertEqual(await self.steer(ticket), 'rejected')
                ticket = self.view.result()['steerId']
            self.client.ack = RuntimeError('stale_generation')
            self.assertEqual(await self.steer(ticket), 'unknown')
        self.assertNotIn('steerId', self.view.result())


class TestGatewayPrompts(unittest.IsolatedAsyncioTestCase):
    def snapshot(self, *prompts, **params):
        return dict(dict(session_id='d', subscription_id='sub', running=True,
                         execution_generation=7, prompts=list(prompts),
                         replay_epoch='epoch', last_sequence=10), **params)

    def prompt(self, kind, key, generation=7):
        return dict(kind=kind, prompt_id=key, execution_generation=generation,
                    command='secret-command', question='secret-question', choices=['secret-choice'])

    async def test_webapp_follows_pending_set_and_drops_settled_requests(self):
        api = Gateway(Client())
        view = View(self.snapshot(self.prompt('approval', 'secret-a')))
        api.views['d'] = view
        async def destination():
            return await api.handle('webapp', {'sid': 'd'})
        with patch('hermes_gateway.webapp_port', return_value=9120):
            first = await destination()
            self.assertNotIn('secret', str(first))
            self.assertEqual(first['canonical'], 'd')
            view.update_prompt('clarify', 'secret-b', True)
            self.assertNotEqual(first['stamp'], (await destination())['stamp'])
            view.update_prompt('clarify', 'secret-b', False)
            view.update_prompt('approval', 'secret-a', False)
            self.assertEqual(await destination(), {})

    def test_overlap_duplicates_and_private_data(self):
        first = self.prompt('approval', 'secret-a')
        second = self.prompt('approval', 'secret-b')
        view = View(self.snapshot(first, second, self.prompt('clarify', 'secret-old', 6)))
        self.assertEqual(view.result()['waitKind'], 'approval')
        view.event(dict(type='clarify.request', payload=self.prompt('clarify', 'secret-a')))
        self.assertEqual(view.progress()['waitKind'], 'mixed')
        self.assertNotIn('secret', str(view.result()))
        self.assertNotIn('secret', str(view.progress()))
        rev = view.rev
        view.event(dict(type='approval.request', payload=first))
        self.assertEqual(view.rev, rev)
        for _ in range(2):
            view.event(dict(type='approval.settled', payload=first))
        view.event(dict(type='approval.request', payload=first))
        self.assertEqual(view.result()['waitKind'], 'mixed')
        view.event(dict(type='approval.settled', payload=second))
        self.assertEqual(view.result()['waitKind'], 'clarify')
        view.event(dict(type='clarify.settled', payload=first))
        self.assertFalse(view.result()['waiting'])
        self.assertNotIn('waitKind', view.progress())

    def test_scope_and_terminal(self):
        view = View(self.snapshot(self.prompt('approval', 'a')))
        view.event(dict(type='clarify.request', session_id='other', payload=self.prompt('clarify', 'c')))
        self.assertEqual(view.progress()['waitKind'], 'approval')
        view.event(dict(type='clarify.request', admission_id='current', payload=self.prompt('clarify', 'c', 8)))
        self.assertEqual(view.progress()['waitKind'], 'clarify')
        view.event(dict(type='clarify.settled', execution_generation=8, payload=self.prompt('clarify', 'c', 7)))
        view.event(dict(type='approval.request', payload=self.prompt('approval', 'a')))
        view.event(dict(type='message.complete', execution_generation=7, admission_id='old'))
        view.settle_receipt('old', dict(execution_generation=7, status='terminal'))
        self.assertEqual(view.progress()['waitKind'], 'clarify')
        view.event(dict(type='message.complete', execution_generation=8, admission_id='current'))
        view.event(dict(type='clarify.request', payload=self.prompt('clarify', 'c', 8)))
        self.assertFalse(view.waiting)
        self.assertFalse(view.running)

    def test_legacy_settlement_cannot_clear_other_requests(self):
        view = View(self.snapshot(self.prompt('approval', 'a')))
        view.event(dict(type='approval.settled'))
        self.assertEqual(view.progress()['waitKind'], 'approval')
        view.event(dict(type='clarify.request'))
        view.event(dict(type='approval.settled', payload=self.prompt('approval', 'a')))
        self.assertEqual(view.progress()['waitKind'], 'unknown')
        view.event(dict(type='clarify.settled'))
        self.assertFalse(view.waiting)
        view.event(dict(type='clarify.request'))
        view.event(dict(type='clarify.request'))
        view.event(dict(type='clarify.settled'))
        self.assertTrue(view.waiting)

    def test_gap_without_prompts_does_not_invent_waiting(self):
        view = View(self.snapshot(running=False))
        view.event(dict(type='session.info', replay_epoch='new', seq=11))
        view.event(dict(type='approval.request', payload=self.prompt('approval', 'a')))
        self.assertTrue(view.gap)
        self.assertFalse(view.progress()['waiting'])
        self.assertNotIn('waitKind', view.result())

    async def test_recheck_after_gap_and_on_reentry(self):
        class Snapshots(Client):
            async def rpc(self, name, **kw):
                if name == 'session.resume':
                    return self.snapshot
                return await super().rpc(name, **kw)

        client = Snapshots()
        client.snapshot = self.snapshot(self.prompt('approval', 'a'))
        gateway = Gateway(client)
        await gateway.handle('catalog', {})
        params = dict(sid='d')
        opened = await gateway.handle('open', params)
        view = gateway.views['d']
        view.event(dict(type='approval.settled', replay_epoch='epoch', seq=10, payload=self.prompt('approval', 'a')))
        self.assertEqual(view.progress()['waitKind'], 'approval')
        view.event(dict(type='approval.settled', replay_epoch='epoch', seq=12, payload=self.prompt('approval', 'a')))
        self.assertEqual(view.progress()['waitKind'], 'unknown')
        self.assertEqual(await gateway.handle('send', dict(params, revision=opened['revision'], text='go')),
                         {'conflict': True})
        client.snapshot = self.snapshot(self.prompt('clarify', 'c'), last_sequence=12)
        self.assertEqual((await gateway.handle('read', params))['waitKind'], 'clarify')
        view = gateway.views['d']
        view.event(dict(type='session.replay_gap'))
        client.snapshot = self.snapshot(self.prompt('clarify', 'c'), replay_epoch='other')
        self.assertEqual((await gateway.handle('read', params))['waitKind'], 'clarify')
        client.snapshot = self.snapshot(running=False, replay_epoch='other', last_sequence=11)
        self.assertFalse((await gateway.handle('open', params))['waiting'])
        self.assertEqual(client.sent, [])

    async def test_recheck_preserves_owner_without_resubmitting(self):
        class Snapshots(Client):
            async def rpc(self, name, **kw):
                if name == 'session.resume':
                    return self.snapshot
                return await super().rpc(name, **kw)

        client = Snapshots()
        client.snapshot = self.snapshot(running=False)
        gateway = Gateway(client)
        await gateway.handle('catalog', {})
        opened = await gateway.handle('open', dict(sid='d'))
        request = dict(sid='d', revision=opened['revision'], text='go')
        sent = await gateway.handle('send', request)
        self.assertTrue(sent['owned'])
        view = gateway.views['d']
        view.event(dict(type='message.delta', payload=dict(text='partial'), admission_id='m',
                        execution_generation=8, replay_epoch='epoch', seq=11))
        client.snapshot = self.snapshot(execution_generation=8, last_sequence=11,
                                        pending=[dict(admission_id='m', status='started', execution_generation=8)])
        reopened = await gateway.handle('open', dict(sid='d'))
        self.assertEqual(reopened['messages'][-1]['text'], 'partial')
        view = gateway.views['d']
        view.event(dict(type='session.replay_gap'))
        client.snapshot = dict(client.snapshot, prompts=[self.prompt('approval', 'a', 8)])
        result = await gateway.handle('read', dict(sid='d'))
        self.assertEqual(result['admission'], 'm')
        self.assertEqual(result['waitKind'], 'approval')
        self.assertEqual(await gateway.handle('send', request), {'conflict': True})
        self.assertEqual(client.sent, ['go'])

    def test_reverse_request_snapshot_and_exact_cancellation(self):
        batch = dict(id='secret-id', method='clarify', params=dict(
            session_id='d', questions=[dict(question='secret-question')], answers={'q': 'secret-answer'}))
        view = View(self.snapshot(self.prompt('approval', 'a'), open_requests=[
            batch, dict(method='secret', id='other', params=dict(session_id='other'))]))
        self.assertEqual(view.result()['waitKind'], 'mixed')
        self.assertNotIn('secret', str(view.result()))
        view.event(dict(type='approval.settled', payload=self.prompt('approval', 'a')))
        view.event(dict(type='clarify.settled', payload=self.prompt('clarify', 'secret-id')))
        self.assertEqual(view.progress()['waitKind'], 'clarify')
        view.event(dict(type='request.cancel', payload=dict(method='clarify', id='other')))
        self.assertTrue(view.waiting)
        view.event(dict(type='request.cancel', payload=dict(method='clarify', id='secret-id')))
        self.assertFalse(view.waiting)

    async def test_pump_reverse_requests_only_reports_wait_state(self):
        client = Client()
        gateway = Gateway(client)
        await gateway.handle('catalog', {})
        await gateway.handle('open', dict(sid='d'))
        for method, key, sid in [('clarify', 'private-a', 'other'), ('theme.apply', 'private-b', 'd'),
                                 ('clarify', 'private-a', 'd'), ('vault.code', 'private-c', 'd')]:
            client.events.put_nowait(dict(method=method, id=key, params=dict(
                session_id=sid, questions=['private-question'], value='private-value')))
        for method, key in [('vault.code', 'private-c'), ('clarify', 'private-a')]:
            client.events.put_nowait(dict(method='event', params=dict(
                type='request.cancel', session_id='d', payload=dict(method=method, id=key, reason='resolved'))))
        client.events.put_nowait(RuntimeError('disconnected'))
        notifications = []
        with patch('hermes_gateway.emit', notifications.append):
            await gateway.pump()
        self.assertEqual([n['params'].get('waitKind') for n in notifications],
                         ['clarify', 'unknown', 'clarify', None])
        self.assertNotIn('private', str(notifications))
        self.assertEqual(client.sent, [])

    async def test_event_between_snapshot_and_reply(self):
        class Attaching(Client):
            async def rpc(self, name, **kw):
                if name == 'session.resume':
                    for event in self.frames:
                        self.events.put_nowait(dict(params=event))
                    await asyncio.sleep(0)
                    return self.snapshot
                return await super().rpc(name, **kw)

        client = Attaching()
        client.snapshot = self.snapshot(self.prompt('approval', 'a'))
        client.frames = [
            dict(type='approval.settled', session_id='d', replay_epoch='epoch', seq=11,
                 payload=self.prompt('approval', 'a')),
            dict(type='clarify.request', session_id='d', replay_epoch='epoch', seq=12,
                 payload=self.prompt('clarify', 'c')),
        ]
        gateway = Gateway(client)
        await gateway.handle('catalog', {})
        task = asyncio.create_task(gateway.pump())
        try:
            opened = await gateway.handle('open', dict(sid='d'))
            self.assertEqual(opened['waitKind'], 'clarify')
            self.assertNotIn('secret', str(opened))
        finally:
            client.events.put_nowait(RuntimeError('disconnected'))
            await task


class QuestionClient(Client):
    def __init__(self):
        super().__init__()
        self.prompt = dict(kind='clarify', prompt_id='private-id', execution_generation=7,
                           question='选哪个？', choices=['甲', '乙'], multi_select=False)
        self.snapshot = dict(session_id='d', subscription_id='sub', running=True, prompts=[self.prompt],
                             execution_generation=7, replay_epoch='epoch', last_sequence=10)
        self.receipt = dict(status='resolved', prompt_id='private-id')
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.release.set()

    async def rpc(self, name, **kw):
        if name == 'session.resume':
            return self.snapshot
        if name == 'clarify.respond':
            self.sent.append(kw)
            self.entered.set()
            await self.release.wait()
            if isinstance(self.receipt, Exception):
                raise self.receipt
            return self.receipt
        return await super().rpc(name, **kw)


class TestQuestion(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = QuestionClient()
        self.api = Gateway(self.client)
        self.api.rows['d'] = {}
        self.opened = await self.api.handle('open', {'sid': 'd'})
        self.params = dict(sid='d', questionId=self.opened['question']['id'], answer='甲')

    async def answer(self, **updates):
        result = await self.api.handle('answer', dict(self.params, **updates))
        self.assertEqual(set(result), {'answerStatus'})
        return result['answerStatus']

    def event(self, kind, prompt, seq=11):
        self.api.views['d'].event(dict(type=kind, session_id='d', replay_epoch='epoch', seq=seq, payload=prompt))

    async def test_snapshot_answer_and_duplicate(self):
        self.assertEqual(self.opened['question'], dict(id=self.params['questionId'], text='选哪个？', choices=['甲', '乙']))
        self.assertNotIn('private-id', str(self.opened))
        self.assertNotIn('选哪个', str(self.api.views['d'].progress()))
        self.assertEqual(await self.answer(), 'resolved')
        self.assertEqual(await self.answer(), 'stale')
        self.assertEqual(self.client.sent, [dict(session_id='d', execution_generation=7,
                                                prompt_id='private-id', answer='甲')])
        view = self.api.views['d']
        self.assertFalse(view.waiting)
        self.assertTrue(view.running)
        self.assertIsNone(view.result()['completedAdmission'])

    async def test_invalid_answer_and_identity(self):
        for value in (' ', '', None, 1, 'a' * 16385):
            self.assertEqual(await self.answer(answer=value), 'stale')
        for update in (dict(questionId='private-id'), dict(sid='another'), dict(generation=7)):
            self.assertEqual(await self.answer(**update), 'stale')
        self.assertFalse(self.client.sent)
        self.client.receipt['status'] = 'already_resolved'
        self.assertEqual(await self.answer(answer='a' * 16384), 'already_resolved')

    def test_only_single_ordinary_prompt(self):
        prompt = self.client.prompt
        for update in (dict(multi_select=True), dict(multi_select=None), dict(sensitive=True),
                       dict(restored=True), dict(question='输入密码'), dict(choices=['[REDACTED]']),
                       dict(choices=[1]), dict(prompt_id=''), dict(execution_generation=True),
                       dict(deadline_at=1), dict(question='')):
            view = View(dict(self.client.snapshot, prompts=[dict(prompt, **update)]))
            self.assertNotIn('question', view.result())
        for update in (dict(execution_generation=None), dict(running=False), dict(prompts=[prompt, prompt]),
                       dict(open_requests=[dict(method='clarify', id='batch')])):
            self.assertNotIn('question', View(dict(self.client.snapshot, **update)).result())

    async def test_event_settlement_and_generation_fence(self):
        self.event('clarify.settled', self.client.prompt)
        self.assertEqual(await self.answer(), 'stale')
        fresh = dict(self.client.prompt, execution_generation=8, choices=[])
        self.event('clarify.request', fresh, 12)
        next_question = self.api.views['d'].result()['question']
        self.assertEqual(next_question['choices'], [])
        self.assertNotEqual(next_question['id'], self.params['questionId'])
        self.event('clarify.settled', self.client.prompt, 13)
        self.assertEqual(await self.answer(), 'stale')
        self.assertEqual(await self.answer(questionId=next_question['id'], answer='自填'), 'resolved')
        self.assertEqual(self.client.sent[0]['execution_generation'], 8)

    async def test_gap_reconnect_and_expiry(self):
        self.event('clarify.request', self.client.prompt, 12)
        self.assertEqual(await self.answer(), 'stale')
        self.client.snapshot.update(last_sequence=12, replay_epoch='new')
        reopened = await self.api.handle('read', {'sid': 'd'})
        self.assertNotEqual(reopened['question']['id'], self.params['questionId'])
        self.assertEqual(await self.answer(), 'stale')
        with patch('hermes_gateway.time.time', return_value=100):
            self.client.prompt.update(deadline_at=101)
            reopened = await self.api.handle('open', {'sid': 'd'})
        with patch('hermes_gateway.time.time', return_value=101):
            self.assertEqual(await self.answer(questionId=reopened['question']['id']), 'stale')
        self.assertFalse(self.client.sent)

    async def test_concurrent_and_late_receipt(self):
        self.client.release.clear()
        task = asyncio.create_task(self.answer())
        await self.client.entered.wait()
        self.assertEqual(await self.answer(), 'stale')
        self.event('clarify.request', dict(self.client.prompt, execution_generation=8))
        fresh = self.api.views['d'].result()['question']
        self.client.release.set()
        self.assertEqual(await task, 'resolved')
        self.assertEqual(self.api.views['d'].result()['question'], fresh)
        self.assertEqual(len(self.client.sent), 1)

    async def test_uncertain_response_never_retries(self):
        self.client.receipt = TimeoutError()
        self.assertEqual(await self.answer(), 'unknown')
        self.client.snapshot.update(replay_epoch='reconnected')
        reopened = await self.api.handle('open', {'sid': 'd'})
        self.assertTrue(reopened['waiting'])
        self.assertNotIn('question', reopened)
        self.assertEqual(await self.answer(), 'stale')
        self.assertEqual(len(self.client.sent), 1)

    async def test_reentry_keeps_token_until_prompt_changes(self):
        reopened = await self.api.handle('open', {'sid': 'd'})
        self.assertEqual(reopened['question'], self.opened['question'])
        self.client.snapshot.update(prompts=[dict(self.client.prompt, prompt_id='other')])
        reopened = await self.api.handle('open', {'sid': 'd'})
        self.assertNotEqual(reopened['question']['id'], self.params['questionId'])
        self.assertEqual(await self.answer(), 'stale')
        self.assertFalse(self.client.sent)

    async def test_disconnect_and_cancelled_rpc(self):
        self.client.release.clear()
        task = asyncio.create_task(self.answer())
        await self.client.entered.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertTrue(self.api.views['d'].waiting)
        self.assertNotIn('question', self.api.views['d'].result())
        self.assertEqual(await self.answer(), 'stale')
        self.client.events.put_nowait(RuntimeError('disconnected'))
        await self.api.pump()
        self.assertEqual(await self.answer(), 'unknown')
        self.assertEqual(len(self.client.sent), 1)

    async def test_unmatched_receipt(self):
        self.client.receipt['prompt_id'] = 'other'
        self.assertEqual(await self.answer(), 'unknown')
        self.assertTrue(self.api.views['d'].waiting)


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

    attachment_key = '12345678-1234-4123-8123-123456789abc'

    def user_row(self, **changes):
        sent = self.client.sent[-1]
        row = dict(row_kind='message', role='user', row_id=2, text=sent['text'],
                   display_metadata=dict(submission_id=sent['input_id']))
        return dict(row, **changes)

    def image_proof(self, edge=None):
        sent = self.client.sent[-1]
        return dict(inputId=sent['input_id'], rowId=2, edge=edge,
                    digest=hashlib.sha256(sent['text'].encode()).hexdigest())

    async def test_attachment_receipt_is_local_to_the_confirmed_send(self):
        key = self.attachment_key
        text = '请看 /private/work/报告.pdf'
        sent = await self.send(text=text, attachmentKey=key)
        self.assertEqual(set(self.client.sent[0]), {'session_id', 'text', 'input_id'})
        self.assertEqual(sent['imageSubmission'], self.client.sent[0]['input_id'])
        self.assertEqual(sent['imageDigests'], [self.image_proof()['digest']])
        self.assertNotIn(text, repr(self.gateway.receipts.sent))
        expected = dict(role='user', text=text, attachmentKey=key)
        self.assertEqual(sent['messages'][-1], expected)
        row = self.user_row(attachmentKey='untrusted')
        self.client.rows = [dict(row, row_id=1, display_metadata={}), row]
        self.view.dirty = True
        refreshed = await self.read()
        self.assertEqual(refreshed['messages'], [dict(role='user', text=text),
                                                dict(expected, imageProof=self.image_proof())])
        self.assertNotIn('row_id', repr(refreshed))
        self.assertEqual((await self.gateway.handle('open', {'sid':'d'}))['messages'], refreshed['messages'])
        other = Gateway(self.client)
        await other.handle('catalog', {})
        reopened = await other.handle('open', {'sid':'d'})
        self.assertNotIn('attachmentKey', repr(reopened['messages']))
        self.assertEqual(reopened['messages'][-1]['imageProof'], self.image_proof())

    async def test_attachment_receipt_across_pages_and_duplicate_revocation(self):
        await self.send(attachmentKey=self.attachment_key)
        user = self.user_row()
        latest = dict(rows=[self.client.rows[0]], next_cursor='edge')
        older = dict(rows=[user])
        rpc = self.client.rpc

        async def pages(name, **params):
            if name == 'session.transcript':
                return older if params.get('cursor') else latest
            return await rpc(name, **params)

        self.client.rpc = pages
        self.view.dirty = True
        current = await self.read()
        request = dict(sid='d', cursor=current['historyCursor'])
        for _ in range(2):
            page = await self.gateway.handle('older', request)
            self.assertEqual(page['messages'], [dict(role='user', text='go', attachmentKey=self.attachment_key,
                                                    imageProof=self.image_proof('edge'))])
        latest['rows'].append(user)
        self.view.dirty = True
        current = await self.read()
        self.assertEqual(current['messages'][-1]['attachmentKey'], self.attachment_key)
        older['rows'] = [dict(user, row_id=3)]
        page = await self.gateway.handle('older', request)
        self.assertEqual(page['messages'], [dict(role='user', text='go')])
        updated = await self.gateway.handle('read', dict(sid='d', revision=current['revision']))
        self.assertGreater(updated['revision'], current['revision'])
        self.assertNotIn('attachmentKey', repr(updated['messages']))
        self.assertNotIn('imageProof', repr(updated['messages']))

    async def test_attachment_receipt_rejects_mismatched_ack(self):
        self.client.reply.update(ref=dict(session_id='other'))
        result = await self.send(attachmentKey=self.attachment_key)
        self.assertNotIn('attachmentKey', repr(result))
        self.assertNotIn('imageSubmission', result)
        self.assertNotIn('imageDigests', result)
        self.assertFalse(self.gateway.receipts.sent)

    async def test_attachment_receipt_rejects_ambiguous_history(self):
        await self.send(attachmentKey=self.attachment_key)
        row = self.user_row()
        identity = row['display_metadata']['submission_id']
        cases = [
            [dict(row, row_id=None)], [dict(row, row_id=True)], [dict(row, truncated=True)],
            [dict(row, text='go /other')], [dict(row, display_content='rewritten')],
            [dict(row, display_kind='steer')], [dict(row, role='assistant')],
            [dict(row, session_id='other')], [dict(row, submission_id='other')],
            [dict(row, display_metadata=dict(submission_id=identity, submission_ids=[identity]))],
            [dict(row, display_metadata=dict(submission_ids=[identity]))],
            [row, dict(row, row_id=3)], [row, dict(row, display_metadata={})],
        ]
        for rows in cases:
            with self.subTest(rows=rows):
                receipts = AttachmentReceipts()
                receipts.remember(self.client.sent[-1], self.client.reply, self.attachment_key)
                self.assertFalse(receipts.match('other', [row]))
                proofs = {}
                self.assertFalse(receipts.match('d', rows, proofs))
                self.assertFalse(proofs)
                self.assertFalse(receipts.match('d', [row]))

    def test_attachment_receipt_limit_and_key_validation(self):
        receipts = AttachmentReceipts()
        args = dict(session_id='d', input_id='first', text='go')
        for value in (None, 'arbitrary', 1, [], self.attachment_key.upper()):
            self.assertIsNone(receipts.remember(args, self.client.reply, value))
        for index in range(129):
            key = f'12345678-1234-4123-8123-{index:012x}'
            receipts.remember(dict(args, input_id=str(index)), self.client.reply, key)
        self.assertEqual(len(receipts.sent), 128)
        self.assertNotIn(('d', '0'), receipts.sent)

    async def test_attachment_receipt_preserves_native_image_transport(self):
        image = dict(data=base64.b64encode(b'\x89PNG\r\n\x1a\nmock').decode(), mime='image/png')
        result = await self.send(images=[image], attachmentKey=self.attachment_key)
        self.assertEqual(result['messages'][-1]['attachmentKey'], self.attachment_key)
        self.assertEqual(result['imageSubmission'], self.client.sent[-1]['input_id'])
        self.assertEqual(result['imageDigests'], [self.image_proof()['digest']])
        self.assertNotIn('imageProof', result['messages'][-1])
        self.assertEqual(set(self.client.sent[-1]), {'input_id', 'text', 'session_id', 'attachments'})
        self.client.rows = [self.user_row(text='go\n@image:/changed')]
        self.view.dirty = True
        refreshed = await self.read()
        self.assertNotIn('attachmentKey', repr(refreshed['messages']))
        self.assertFalse(self.gateway.receipts.sent)

    async def test_image_scope_tracks_local_owner_and_directory_not_runtime_epoch(self):
        hello = await self.gateway.handle('initialize', {})
        self.assertEqual(hello, dict(protocolVersion=1, imageArchive=True))
        self.assertEqual(await self.gateway.handle('imageScope', {}), {})
        endpoint = SimpleNamespace(profile_id=str(Path.cwd().resolve()), instance_id='one',
                                   authority_epoch=1, control_home=None)
        self.gateway.endpoint = endpoint
        principal = 'sid:S-1-5-1' if os.name == 'nt' else f'uid:{os.getuid()}'
        owner = SimpleNamespace(host_owner_subject=lambda: principal)

        async def describe(name, **params):
            self.assertEqual((name, params), ('runtime.describe', {}))
            return vars(endpoint).copy()

        with patch.dict(sys.modules, {'gateway.owner_identity': owner}), patch.object(self.client, 'rpc', describe):
            first = await self.gateway.handle('imageScope', {})
            self.assertRegex(first['scope'], '^[0-9a-f]{64}$')
            endpoint.instance_id, endpoint.authority_epoch = 'two', 2
            self.assertEqual(await self.gateway.handle('imageScope', {}), first)
            endpoint.profile_id = str(Path.cwd().resolve().parent)
            self.assertNotEqual(await self.gateway.handle('imageScope', {}), first)
            endpoint.profile_id = 'relative'
            self.assertEqual(await self.gateway.handle('imageScope', {}), {})
            self.assertEqual(await self.gateway.handle('imageScope', {'extra':1}), {})

    def test_image_digests_use_only_exact_content_addressed_paths(self):
        data = b'fixture'
        images = [dict(data=base64.b64encode(data).decode(), mime='image/png')]
        profile = Path.cwd()
        staged = profile / 'cache/images/upload_fixture.png'
        args = dict(text='测试', attachments=[dict(path=str(staged), mime='image/png')])
        modules = {'hermes_constants': SimpleNamespace(get_hermes_dir=lambda modern, old, home: home / modern),
                   'agent.context_references': SimpleNamespace(format_reference_value=lambda path: path)}
        with patch.dict(sys.modules, modules):
            digests = image_digests(args, images, str(profile))
            retained = profile / 'cache/documents/native-inputs' / hashlib.sha256(data).hexdigest() / staged.name
            bodies = ['测试', f'测试\n@image:{retained}', f'测试\n\n@image:{retained}']
            self.assertEqual(digests, [hashlib.sha256(body.encode()).hexdigest() for body in bodies])
            args['attachments'][0]['path'] = str(profile / staged.name)
            self.assertEqual(image_digests(args, images, str(profile)), digests[:1])

    async def test_verify_image_requires_current_row_and_complete_authorized_turn(self):
        # Simulate reopening with a fresh connection and no in-memory send receipt.
        self.client.sent.append(dict(input_id='a'*32, text='go'))
        row = self.user_row(imageProof={'forged':True}, attachmentKey='forged')
        answer = dict(row_kind='message', role='assistant', text='done', row_id=3)
        self.client.rows = [row, answer]
        self.gateway = Gateway(self.client)
        await self.gateway.handle('catalog', {})
        current = await self.gateway.handle('open', {'sid':'d'})
        self.assertEqual(current['messages'][0], dict(role='user', text='go', imageProof=self.image_proof()))
        self.view = self.gateway.views['d']
        self.view.profile_id = 'profile'
        self.gateway.endpoint = SimpleNamespace(profile_id='profile')
        request = dict(sid='d', canonical='d', scope='b'*64, admission='m', **self.image_proof())
        turn = dict(complete=True, user_row_id=2, user_row_ids=[2], row_ids=[2,3], final_assistant_row_id=3)
        receipt = dict(admission_id='m', status='terminal', outcome='completed',
                       ref=dict(session_id='d', profile_id='profile'), result=dict(persisted_turn=turn))
        rpc = self.client.rpc

        async def verify_rpc(name, **params):
            if name == 'prompt.receipt':
                self.assertEqual(params, dict(session_id='d', admission_id='m', include_result=True))
                return receipt
            return await rpc(name, **params)

        self.client.rpc = verify_rpc
        with patch.object(self.gateway, 'image_scope', return_value={'scope':'b'*64}):
            self.assertEqual(await self.gateway.handle('verifyImage', request), {'verified':True})
            for change in (dict(scope='c'*64), dict(sid='other'), dict(canonical='other'), dict(rowId=True),
                           dict(rowId=3), dict(inputId='d'*32), dict(digest='e'*64), dict(edge='uncached')):
                self.assertEqual(await self.gateway.handle('verifyImage', dict(request, **change)), {})
            for change in (dict(complete=False), dict(user_row_id=1), dict(user_row_ids=[2,4]),
                           dict(submission_id='other'), dict(row_ids=[2,2,3])):
                receipt['result']['persisted_turn'] = dict(turn, **change)
                self.assertEqual(await self.gateway.handle('verifyImage', request), {})
            receipt['result']['persisted_turn'] = turn
            self.gateway.channels['d'] = 'channel'
            self.assertEqual(await self.gateway.handle('verifyImage', request), {})
            self.gateway.channels.clear()
            self.client.rows[0] = dict(row, text='rewritten')
            self.assertEqual(await self.gateway.handle('verifyImage', request), {})

    async def test_verify_image_rechecks_older_edge_and_rejects_reset(self):
        self.client.sent.append(dict(input_id='a'*32, text='go'))
        older = dict(rows=[self.user_row()], reset=False)
        latest = dict(rows=[dict(row_kind='message', role='assistant', text='done', row_id=3)],
                      next_cursor='edge')
        rpc = self.client.rpc

        async def pages(name, **params):
            if name == 'session.transcript':
                return older if params.get('cursor') else latest
            if name == 'prompt.receipt':
                return dict(admission_id='m', status='terminal', outcome='completed',
                            ref=dict(session_id='d', profile_id='profile'),
                            result=dict(persisted_turn=dict(complete=True, user_row_id=2,
                                                            user_row_ids=[2], row_ids=[2,3],
                                                            final_assistant_row_id=3)))
            return await rpc(name, **params)

        self.client.rpc = pages
        self.view.profile_id = 'profile'
        self.gateway.endpoint = SimpleNamespace(profile_id='profile')
        self.view.dirty = True
        current = await self.read()
        page = await self.gateway.handle('older', dict(sid='d', cursor=current['historyCursor']))
        proof = page['messages'][0]['imageProof']
        self.assertEqual(proof, self.image_proof('edge'))
        request = dict(sid='d', canonical='d', scope='b'*64, admission='m', **proof)
        with patch.object(self.gateway, 'image_scope', return_value={'scope':'b'*64}):
            self.assertEqual(await self.gateway.handle('verifyImage', request), {'verified':True})
            older['reset'] = True
            self.assertEqual(await self.gateway.handle('verifyImage', request), {})
            older['reset'] = False
            latest['rows'].append(self.user_row(row_id=4))
            self.assertEqual(await self.gateway.handle('verifyImage', request), {})

    async def test_visible_row_only(self):
        result = await self.send()
        self.assertNotIn('imageSubmission', result)
        self.assertNotIn('imageDigests', result)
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
                await self.send(images=[image], attachmentKey=self.attachment_key)
        self.assertFalse(self.gateway.receipts.sent)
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
