"""Narrow, local adapter to the installed Hermes desktop gateway. Hermes manages native image uploads and storage."""
from collections import Counter, OrderedDict
import asyncio
import base64
import hashlib
import ipaddress
import json
import math
import os
import re
import sys
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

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

def sent_text_digest(text):
    return hashlib.sha256(text.encode('utf-8', 'surrogatepass')).hexdigest()


def image_digests(args, images, profile_id):
    """Predict only exact Hermes image references from the bytes we staged."""
    text = args['text']
    digests = [sent_text_digest(text)]
    if not profile_id or not images:
        return digests
    try:
        from hermes_constants import get_hermes_dir
        from agent.context_references import format_reference_value
        home = Path(profile_id)
        if not home.is_absolute():
            return digests
        staging = get_hermes_dir('cache/images', 'image_cache', home=home)
        root = get_hermes_dir('cache/documents', 'document_cache', home=home) / 'native-inputs'
        refs = []
        for image, entry in zip(images, args['attachments'], strict=True):
            staged = Path(entry['path'])
            if staged.parent != staging or not staged.name.startswith('upload_'):
                return digests
            digest = hashlib.sha256(base64.b64decode(image['data'], validate=True)).hexdigest()
            path = root / digest / staged.name
            refs.append('@image:' + format_reference_value(str(path)))
        # Text-mode vision appends one newline. Native vision renders one blank line.
        suffix = '\n'.join(refs)
        for candidate in (text.rstrip('\n') + '\n' + suffix, text.strip() + '\n\n' + suffix):
            digests.append(sent_text_digest(candidate))
    except Exception:
        # A missing or changed upstream helper must never turn an accepted send into a retry.
        return digests[:1]
    return digests


def local_image_scope(endpoint, runtime):
    """Bind a local ticket's OS owner and the actual directories, across runtime restarts."""
    from gateway.owner_identity import host_owner_subject
    profile = endpoint.profile_id
    if (not isinstance(profile, str) or not profile or runtime.get('profile_id') != profile
            or not isinstance(endpoint.instance_id, str) or not endpoint.instance_id
            or runtime.get('instance_id') != endpoint.instance_id
            or type(endpoint.authority_epoch) is not int
            or type(runtime.get('authority_epoch')) is not int
            or runtime['authority_epoch'] != endpoint.authority_epoch or endpoint.authority_epoch <= 0):
        return None
    principal = host_owner_subject()
    if os.name == 'nt':
        if not re.fullmatch(r'sid:S-\d+(?:-\d+)+', principal):
            return None
    elif principal != f'uid:{os.getuid()}':
        return None
    directories = []
    for name in (profile, endpoint.control_home or profile):
        path = Path(name)
        if not path.is_absolute() or path.resolve(strict=True) != path or not path.is_dir():
            return None
        stat = path.stat()
        if not stat.st_ino or (os.name != 'nt' and stat.st_uid != os.getuid()):
            return None
        directories.append([str(path), stat.st_dev, stat.st_ino])
    return sent_text_digest(json.dumps(['hermes-image-v1', principal, directories]))


# Public names and first key slots from the bundled Hermes provider registry.
# Never expose user-defined labels, endpoints, credential hints or account fields.
PROVIDERS = {
    'openai-api': ('OpenAI API', 'api_key', 'OPENAI_API_KEY'),
    'openrouter': ('OpenRouter', 'api_key', 'OPENROUTER_API_KEY'),
    'anthropic': ('Anthropic', 'api_key', 'ANTHROPIC_API_KEY'),
    'deepseek': ('DeepSeek', 'api_key', 'DEEPSEEK_API_KEY'),
    'zai': ('Z.AI / GLM', 'api_key', 'GLM_API_KEY'),
    'kimi-coding': ('Kimi / Moonshot', 'api_key', 'KIMI_API_KEY'),
    'kimi-coding-cn': ('Kimi / Moonshot (China)', 'api_key', 'KIMI_CN_API_KEY'),
    'minimax': ('MiniMax', 'api_key', 'MINIMAX_API_KEY'),
    'minimax-cn': ('MiniMax (China)', 'api_key', 'MINIMAX_CN_API_KEY'),
    'xai': ('xAI', 'api_key', 'XAI_API_KEY'),
    'nvidia': ('NVIDIA NIM', 'api_key', 'NVIDIA_API_KEY'),
    'nous': ('Nous Portal', 'oauth_device_code', None),
    'openai-codex': ('OpenAI Codex', 'oauth_external', None),
    'xai-oauth': ('xAI OAuth', 'oauth_external', None),
    'qwen-oauth': ('Qwen OAuth', 'oauth_external', None),
    'minimax-oauth': ('MiniMax OAuth', 'oauth_minimax', None),
    'bedrock': ('AWS Bedrock', 'aws_sdk', None),
    'vertex': ('Google Vertex AI', 'vertex', None),
    'llamacpp': ('Local', 'local', None),
}


def provider_target(client, endpoint, runtime):
    # connect_gateway(endpoint=...) uses an interactive ticket. Verify the
    # negotiated socket, authority and profile again before each write.
    if (type(endpoint.runtime_protocol) is not int or endpoint.runtime_protocol != 1
            or 'session-authority-v1' not in endpoint.capabilities
            or client.reply_surface_supported is not True
            or client.websocket.subprotocol != 'hermes-gateway-v1'):
        return None
    origin = urlsplit(endpoint.api_origin)
    peer = client.websocket.remote_address
    if (origin.scheme not in ('http', 'https') or origin.username is not None
            or origin.path or origin.query or origin.fragment or not origin.port
            or not ipaddress.ip_address(origin.hostname).is_loopback
            or ipaddress.ip_address(peer[0]) != ipaddress.ip_address(origin.hostname)
            or peer[1] != origin.port):
        return None
    capabilities = runtime.get('capabilities')
    if (not isinstance(capabilities, list) or not all(isinstance(c, str) for c in capabilities)
            or not {'durable-admission-v1', 'session-client-v1', 'client-identity-v1'} <= set(capabilities)):
        return None
    scope = local_image_scope(endpoint, runtime)
    if not scope:
        return None
    home = Path(endpoint.profile_id)
    profile = home.name if home.parent.name == 'profiles' else 'default'
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}', profile):
        return None
    return sent_text_digest('hermes-provider-v1:' + scope), profile


def provider_inventory(rows, read_only):
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError()
    counts = Counter(row['slug'].lower() for row in rows if isinstance(row.get('slug'), str))
    providers = []
    for row in rows:
        slug = row.get('slug')
        if (not isinstance(slug, str) or slug not in PROVIDERS or counts[slug] != 1
                or row.get('is_user_defined') or row.get('source') in ('user-config', 'model-config')):
            continue
        name, auth, env = PROVIDERS[slug]
        if row.get('auth_type') not in (None, auth) or row.get('key_env') not in (None, '', env):
            continue
        kind = 'key' if auth == 'api_key' else 'login' if auth.startswith('oauth_') else 'external'
        configured = row.get('authenticated')
        if type(configured) is not bool:
            configured = None
        writable = (kind == 'key' and row.get('auth_type') == auth and row.get('key_env') == env
                    and row.get('is_user_defined') is False and not row.get('reauth_required')
                    and configured is not None and not read_only)
        providers.append(dict(id=slug, name=name, kind=kind, configured=configured, writable=writable))
    return providers


def image_receipt_matches(receipt, request, profile_id):
    ref = receipt.get('ref')
    if (not isinstance(ref, dict) or ref.get('session_id') != request['canonical']
            or ref.get('profile_id') != profile_id or receipt.get('admission_id') != request['admission']
            or receipt.get('status') != 'terminal' or receipt.get('outcome') != 'completed'
            or receipt.get('input_id', request['inputId']) != request['inputId']
            or receipt.get('submission_id', request['inputId']) != request['inputId']):
        return False
    result = receipt.get('result')
    turn = result.get('persisted_turn') if isinstance(result, dict) else None
    if not isinstance(turn, dict):
        return False
    row_id = request['rowId']
    rows, users = turn.get('row_ids'), turn.get('user_row_ids')
    return (turn.get('complete') is True and type(turn.get('user_row_id')) is int
            and turn['user_row_id'] == row_id and isinstance(users, list) and len(users) == 1
            and type(users[0]) is int and users[0] == row_id
            and turn.get('submission_id', request['inputId']) == request['inputId']
            and 'submission_ids' not in turn and isinstance(rows, list) and len(rows) >= 2
            and all(type(value) is int and value > 0 for value in rows)
            and len(set(rows)) == len(rows) and rows[0] == row_id
            and type(turn.get('final_assistant_row_id')) is int
            and rows[-1] == turn.get('final_assistant_row_id'))


def image_user_row(row, sid, submission, row_id, counts):
    metadata = row.get('display_metadata')
    text = row.get('text')
    return (row.get('row_kind') == 'message' and row.get('role') == 'user'
            and not row.get('display_kind') and not row.get('truncated')
            and not row.get('archived') and not row.get('archived_truncated')
            and isinstance(metadata, dict) and not metadata.get('model_only')
            and 'submission_ids' not in metadata and 'submission_ids' not in row
            and row.get('session_id', sid) == sid and row.get('submission_id', submission) == submission
            and type(row_id) is int and 0 < row_id < 2**53 and counts[row_id] == 1
            and isinstance(text, str) and text.strip() and row.get('display_content', text) == text)


class AttachmentReceipts:
    """Connection-local display hints for accepted sends, never file access grants."""
    def __init__(self):
        self.sent = OrderedDict()
        self.observed = OrderedDict()

    def remember(self, args, receipt, key, digests=None, profile_id=None):
        if not isinstance(key, str) or not re.fullmatch(
                r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', key):
            return None
        sid, input_id = args['session_id'], args['input_id']
        ref = receipt.get('ref', {'session_id': sid})
        admission = receipt.get('admission_id')
        if (not isinstance(admission, str) or not admission.strip()
                or not isinstance(ref, dict) or ref.get('session_id') != sid
                or (profile_id and ref.get('profile_id') != profile_id)
                or receipt.get('input_id', input_id) != input_id
                or receipt.get('submission_id', input_id) != input_id):
            return None
        collisions = [identity for identity, (previous, _, _) in self.sent.items()
                      if previous == key or identity == (sid, input_id)]
        if collisions:
            for identity in collisions:
                del self.sent[identity]
            return None
        self.sent[sid, input_id] = (key, tuple(digests or [sent_text_digest(args['text'])]), None)
        if len(self.sent) > 128:
            self.sent.popitem(last=False)
        return key

    def revoke(self, identity):
        self.sent.pop(identity, None)
        self.observed[identity] = None

    def match(self, sid, rows, proofs=None, edge=None):
        # A repeated read of the same row is fine. A different row carrying
        # the same submission, or a rewrite of a known row, revokes the hint.
        known = {value[0]: identity for identity, value in self.observed.items()
                 if identity[0] == sid and value is not None}
        counts = Counter(row.get('row_id') for row in rows if type(row.get('row_id')) is int)
        matched = {}
        for row in rows:
            metadata = row.get('display_metadata')
            if not isinstance(metadata, dict):
                metadata = {}
            row_id = row.get('row_id')
            if type(row_id) is not int:
                row_id = None
            submission = metadata.get('submission_id')
            identity = (sid, submission) if isinstance(submission, str) else None
            if row_id in known and known[row_id] != identity:
                self.revoke(known[row_id])
                if identity and re.fullmatch('[0-9a-f]{32}', submission):
                    self.revoke(identity)
            for batch in (metadata.get('submission_ids'), row.get('submission_ids')):
                if isinstance(batch, list):
                    for member in batch:
                        if isinstance(member, str) and re.fullmatch('[0-9a-f]{32}', member):
                            self.revoke((sid, member))
            if identity is None or not re.fullmatch('[0-9a-f]{32}', submission):
                continue
            if not image_user_row(row, sid, submission, row_id, counts):
                self.revoke(identity)
                continue
            digest = sent_text_digest(row['text'])
            current = (row_id, digest)
            if (self.observed.get(identity, current) != current
                    or (identity in self.sent and (digest not in self.sent[identity][1]
                                                 or self.sent[identity][2] not in (None, row_id)))):
                self.revoke(identity)
                continue
            self.observed[identity] = current
            self.observed.move_to_end(identity)
            if identity in self.sent:
                key, digests, _ = self.sent[identity]
                self.sent[identity] = (key, digests, row_id)
            matched[row_id] = identity
        while len(self.observed) > 512:
            self.observed.popitem(last=False)
        if proofs is not None:
            for row_id, identity in matched.items():
                observed = self.observed.get(identity)
                if observed:
                    proofs[row_id] = dict(inputId=identity[1], rowId=row_id, digest=observed[1], edge=edge)
        # The legacy hint still requires exact text. Only the separately
        # verified archive may use a predicted native image reference.
        return {row_id: self.sent[identity][0] for row_id, identity in matched.items()
                if identity in self.sent and identity in self.observed
                and self.observed[identity][1] == self.sent[identity][1][0]}


def project(rows, answers=None, attachment_keys=None, image_proofs=None):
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
                if role == 'user' and image_proofs and type(row.get('row_id')) is int:
                    proof = image_proofs.get(row['row_id'])
                    if proof:
                        messages[-1]['imageProof'] = proof
                if role == 'user' and attachment_keys and type(row.get('row_id')) is int:
                    key = attachment_keys.get(row['row_id'])
                    if key:
                        messages[-1]['attachmentKey'] = key
                if answers is not None and role == 'assistant' and type(row.get('row_id')) is int:
                    answers.add(row['row_id'])
    return messages

async def transcript_page(g, sid, cursor=None, receipts=None):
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
    if receipts and page.get('session_id', sid) == sid:
        proofs = {}
        keys = receipts.match(sid, rows, proofs, cursor)
        if (keys or proofs) and size <= 700000:
            messages = project(rows, attachment_keys=keys, image_proofs=proofs)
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
        self.steer_lock = None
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
    reasons = set()
    providers = data['providers']
    if not isinstance(providers, list):
        raise ValueError('invalid providers')
    for row in providers:
        slug = session_info({'provider': row.get('slug')}).get('provider')
        if row.get('reauth_required') is True:
            reasons.add('reauth_required')
            continue
        if row.get('authenticated') is False:
            reasons.add('unauthenticated')
            continue
        if not slug:
            reasons.add('empty')
            continue
        models = row['models']
        unavailable = row.get('unavailable_models') or []
        if not isinstance(models, list) or not isinstance(unavailable, list):
            raise ValueError('invalid inventory')
        if not models:
            reasons.add('empty')
        for name in models:
            if not session_info({'model': name}):
                reasons.add('empty')
                continue
            if name in unavailable:
                reasons.add('unavailable')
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
    if routes:
        return routes, None
    return routes, reasons.pop() if len(reasons) == 1 else 'empty'


def confirmed_route(data):
    # A catalog fallback or a usage event alone cannot establish the next turn's route.
    if not isinstance(data, dict) or not data.get('model') or not data.get('provider'):
        return ''
    info = session_info(data)
    if 'model' in info and 'provider' in info:
        return info['provider'] + '/' + info['model']
    return ''


# Human-facing reverse requests share a queue with automatic desktop RPCs.
# Only the former indicate that the session is waiting on a person.
PERSON_REQUESTS = ('clarify', 'sudo', 'secret', 'vault.unlock_prompt', 'vault.code', 'vault.save_login')


def single_question(prompt, generation):
    # Only the live, single-answer shape from PendingControls.register_clarify.
    fields = {'kind', 'prompt_id', 'execution_generation', 'question', 'choices', 'multi_select',
              'timeout_s', 'created_at', 'deadline_at', 'remaining_s'}
    key = prompt.get('prompt_id')
    if (prompt.keys() - fields or prompt.get('kind') != 'clarify' or prompt.get('multi_select') is not False
            or type(generation) is not int or generation < 0
            or type(prompt.get('execution_generation')) is not int or prompt['execution_generation'] != generation
            or not isinstance(key, str) or not key.strip() or key != key.strip() or not key.isprintable()):
        return None
    question, choices = prompt.get('question'), prompt.get('choices')
    if not isinstance(choices, list):
        return None
    for value in [question, *choices]:
        if (not isinstance(value, str) or not value.strip() or key in value
                or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]|\*\*\*|redacted|'
                             r'password|passphrase|passcode|secret|credential|api[\s_-]*key|token|'
                             r'private[\s_-]*key|verification code|one.time code|recovery code|'
                             r'\b(?:otp|pin|sudo|cookie|bearer|2fa|mfa)\b|'
                             r'密码|口令|密钥|令牌|验证码|私钥|凭据|助记词|安全码|校验码|动态码|短信码|恢复码|备用码', value, re.I)):
            return None
    deadline = prompt.get('deadline_at')
    if 'deadline_at' in prompt and (type(deadline) not in (int, float) or not 0 < deadline < math.inf):
        return None
    if 'remaining_s' in prompt and (type(prompt['remaining_s']) not in (int, float)
                                    or not 0 < prompt['remaining_s'] < math.inf or deadline is None):
        return None
    return key, question, tuple(choices), deadline


def steer_ack(receipt, generation, epoch, text):
    if isinstance(receipt, dict) and len(receipt) == 1 and receipt.get('voice_stopped') is True:
        return 'voice_stopped'
    # A plain rejection can follow delivery. Only an explicit negative
    # delivery receipt rules it out. Queued says nothing about consumption.
    fields = {'status', 'authority_epoch', 'execution_generation', 'text'}
    if (not isinstance(receipt, dict) or type(receipt.get('authority_epoch')) is not int
            or receipt['authority_epoch'] != epoch or type(receipt.get('execution_generation')) is not int
            or receipt['execution_generation'] != generation or receipt.get('text') != text):
        return 'unknown'
    if receipt.keys() == fields and receipt['status'] == 'queued':
        return 'accepted'
    if receipt.keys() == fields | {'delivered'} and receipt['status'] == 'rejected' and receipt['delivered'] is False:
        return 'rejected'
    return 'unknown'


class View:
    def __init__(self, snapshot, attempted=None, receipts=None):
        self.handoff = None
        self.sid = snapshot['session_id']
        self.receipts = receipts
        self.info = session_info(snapshot.get('info'))
        self.current_route = confirmed_route(snapshot.get('info'))
        self.effort = (snapshot.get('info') or {}).get('reasoning_effort')
        self.routes = {}
        self.controls = all(type(snapshot.get(k)) is int for k in ('revision', 'execution_generation'))
        self.options_state = None if self.controls or snapshot['subscription_id'] is None else 'unsupported'
        self.confirmation = None
        self.refresh_settings = False
        self.sub = snapshot['subscription_id']
        self.running = bool(snapshot['running'] or snapshot.get('pending'))
        self.pending = {row.get('admission_id') for row in snapshot.get('pending') or []}
        generation = snapshot.get('execution_generation')
        self.generation = generation if type(generation) is int else None
        self.prompts = set()
        self.attempted = attempted if attempted is not None else set()
        self.question = None
        self.question_token = None
        self.closed_prompts = set()
        self.ambiguous = set()
        self.terminal_generation = False
        self.has_prompt_snapshot = isinstance(snapshot.get('prompts'), list)
        self.recheck = False
        prompts = snapshot.get('prompts') or []
        if self.generation is None:
            self.generation = max((p['execution_generation'] for p in prompts
                                   if isinstance(p, dict) and type(p.get('execution_generation')) is int), default=None)
        for prompt in prompts:
            if not isinstance(prompt, dict):
                self.update_prompt('unknown', None, True)
                continue
            generation = prompt.get('execution_generation')
            if generation is not None and self.generation is not None and generation != self.generation:
                continue
            self.update_prompt(prompt.get('kind'), prompt.get('prompt_id'), True)
        if (self.has_prompt_snapshot and len(prompts) == 1 and snapshot['running'] is True
                and isinstance(prompts[0], dict)):
            self.question = single_question(prompts[0], snapshot.get('execution_generation'))
        for request in snapshot.get('open_requests') or []:
            if not isinstance(request, dict):
                continue
            params = request.get('params') or {}
            if isinstance(params, dict) and params.get('session_id', self.sid) == self.sid:
                self.update_request(request, True)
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
        self.admission = next((row.get('admission_id') for row in snapshot.get('pending') or []
                               if row.get('status') == 'started' and not row.get('steering')
                               and row.get('execution_generation') == self.generation), None)
        self.turn = None
        self.submitting = None
        self.replay = None
        if snapshot.get('replay_epoch') and type(snapshot.get('last_sequence')) is int:
            self.replay = snapshot['replay_epoch'], snapshot['last_sequence']
        info = snapshot.get('info') or {}
        self.authority_epoch = snapshot.get('authority_epoch')
        self.profile_id = info.get('profile_id')
        self.steer_supported = (info.get('desktop_protocol') == 'hermes-gateway-v1'
                                and info.get('source') in ('local', 'gui', 'desktop', 'cli', 'tui', 'acp')
                                and not info.get('archived') and isinstance(snapshot.get('pending'), list)
                                and isinstance(snapshot.get('replay_epoch'), str)
                                and self.controls and self.has_prompt_snapshot and bool(self.replay)
                                and isinstance(self.sub, str) and bool(self.sub)
                                and type(self.authority_epoch) is int and self.authority_epoch >= 0)
        self.steer_ticket = None
        self.observe_pending(snapshot)

    def observe_pending(self, state):
        # A transfer can also read as started. A shared generation cannot
        # identify an individual target if several admissions are executing.
        rows = state.get('pending')
        self.steer_started = None
        self.steer_ambiguous = True
        if (not self.steer_supported or not isinstance(rows, list)
                or type(state.get('execution_generation')) is not int or state['execution_generation'] != self.generation
                or type(state.get('authority_epoch')) is not int or state['authority_epoch'] != self.authority_epoch
                or any(row.get('status') not in ('queued', 'started') for row in rows)):
            return
        started = [row for row in rows if row['status'] == 'started']
        if len(started) > 1 or (started and started[0].get('steering') is not False):
            return
        if started:
            admission = started[0].get('admission_id')
            if state.get('running') is not True or not self.started_receipt(started[0], admission):
                return
            self.steer_started = admission, self.generation
        self.steer_ambiguous = False

    def started_receipt(self, receipt, admission):
        if not isinstance(receipt, dict) or not isinstance(admission, str) or not admission:
            return False
        ref = receipt.get('ref')
        return (isinstance(ref, dict) and ref.get('session_id') == self.sid
                and (not self.profile_id or ref.get('profile_id') == self.profile_id)
                and receipt.get('admission_id') == admission and receipt.get('status') == 'started'
                and receipt.get('outcome') is None and receipt.get('steering', False) is False
                and type(receipt.get('authority_epoch')) is int and receipt['authority_epoch'] == self.authority_epoch
                and type(receipt.get('execution_generation')) is int and receipt['execution_generation'] == self.generation)

    def steer_target(self):
        if (not self.steer_supported or self.steer_ambiguous or not self.running or self.waiting
                or self.stop or self.gap or self.recheck
                or self.ambiguous or self.terminal_generation or self.unconfirmed or self.submitting
                or not self.mine or self.mine != self.admission or self.mine in self.ended or self.mine in self.settled
                or not self.turn or self.turn.finished or self.turn.admission != self.mine
                or self.steer_started != (self.mine, self.generation)
                or type(self.generation) is not int or self.generation < 0):
            return None
        return self.sid, self.mine, self.generation, self.authority_epoch

    def refresh_steer_ticket(self):
        target = self.steer_target()
        if self.turn and self.turn.steer_lock:
            return None
        if not target:
            self.steer_ticket = None
        elif not self.steer_ticket or self.steer_ticket[1] != target:
            self.steer_ticket = uuid.uuid4().hex, target
        return self.steer_ticket[0] if self.steer_ticket else None

    @property
    def waiting(self):
        return bool(self.prompts)

    def wait_kind(self):
        if self.gap or self.recheck or self.ambiguous or any(key is None for _, key, _ in self.prompts):
            return 'unknown'
        kinds = {kind for kind, _, _ in self.prompts}
        if 'unknown' in kinds:
            return 'unknown'
        return 'mixed' if len(kinds) > 1 else next(iter(kinds))

    def current_question(self):
        if not self.question or self.gap or self.recheck or self.terminal_generation:
            return None
        key, text, choices, deadline = self.question
        item = ('clarify', key, 'prompt')
        if (self.prompts != {item} or item in self.closed_prompts or self.ambiguous
                or (self.sid, self.generation, key) in self.attempted
                or (deadline is not None and time.time() >= deadline)):
            return None
        if not self.question_token:
            self.question_token = uuid.uuid4().hex
        return dict(id=self.question_token, text=text, choices=list(choices))

    def update_request(self, request, requested):
        method = request.get('method')
        if method not in PERSON_REQUESTS:
            return False
        kind = 'clarify' if method == 'clarify' else 'unknown'
        return self.update_prompt(kind, request.get('id'), requested, source='server')

    def update_prompt(self, kind, key, requested, source='prompt'):
        if kind not in ('approval', 'clarify'):
            kind = 'unknown'
        if not isinstance(key, str) or not key:
            key = None
        item = kind, key, source
        if requested:
            if self.terminal_generation or item in self.closed_prompts:
                return False
            if item in self.prompts:
                # A legacy sender cannot distinguish retries from overlapping requests.
                if key is not None or (kind, source) in self.ambiguous:
                    return False
                self.ambiguous.add((kind, source))
            self.question_token = None
            self.prompts.add(item)
            self.running = True
            return True
        if key is not None:
            self.closed_prompts.add(item)
        elif (kind, source) in self.ambiguous:
            self.recheck = True
            return False
        if item not in self.prompts:
            return False
        self.prompts.remove(item)
        self.question_token = None
        if self.question and item == ('clarify', self.question[0], 'prompt'):
            self.question = None
        if not self.waiting:
            self.last_check = 0
        return True

    def clear_prompts(self, terminal):
        self.prompts.clear()
        self.question = None
        self.question_token = None
        self.ambiguous.clear()
        self.closed_prompts.clear()
        self.recheck = False
        self.terminal_generation = terminal and self.generation is not None

    def accept_event(self, event):
        if self.gap or event.get('session_id', self.sid) != self.sid:
            return False
        epoch, seq = event.get('replay_epoch'), event.get('seq')
        if event.get('type') == 'session.replay_gap':
            self.gap = True
        elif epoch and type(seq) is int:
            if self.replay:
                previous_epoch, last = self.replay
                if epoch == previous_epoch and seq <= last:
                    return False
                if epoch != previous_epoch or seq != last + 1:
                    self.gap = True
            if not self.gap:
                self.replay = epoch, seq
        if self.gap:
            self.rev += 1
            return False
        return True

    def route(self):
        displayed = self.info.get('provider', '') + '/' + self.info.get('model', '')
        if self.refresh_settings or self.current_route != displayed:
            return ''
        return self.current_route

    def picker(self):
        if not self.routes:
            return {'modelOptionsState': self.options_state} if self.options_state else {}
        current = self.route()
        levels = self.routes.get(current, [])
        state = {}
        if current not in self.routes:
            state['modelOptionsState'] = 'current_unlisted' if current else 'current_unknown'
        return dict(**state, modelOptions=[dict(value=value, group=value.split('/', 1)[0], label=value.split('/', 1)[1])
                                  for value in self.routes],
                    modelValue=current if current in self.routes else '',
                    effortOptions=[dict(value=e, label=e) for e in levels],
                    effortValue=self.effort if current and self.effort in EFFORTS else '')

    async def load_picker(self, g):
        try:
            routes, state = picker_inventory(await asyncio.wait_for(
                g.rpc('model.options', session_id=self.sid), 6))
        except Exception as exc:
            # An older owner or an offline provider must not prevent chat.
            routes = {}
            state = 'unsupported' if getattr(exc, 'unknown_method', False) is True else 'failed'
        if routes != self.routes or state != self.options_state:
            self.routes = routes
            self.options_state = state
            self.rev += 1

    async def mutate(self, g, method, p):
        value = p.get('value')
        revision = p.get('revision')
        current = self.route()
        if (not isinstance(value, str) or type(revision) is not int or revision != self.rev
                or self.running or self.pending or self.mine or self.waiting or self.unconfirmed or self.gap
                or self.recheck or self.refresh_settings
                or value not in (self.routes if method == 'model' else self.routes.get(current, []))):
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
                    or snap.get('pending') or snap.get('prompts') or snap.get('open_requests') or self.gap):
                self.recheck = True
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
        if isinstance(receipt, dict) and receipt.get('status') == 'confirmation_required':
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
        if self.rev == revision:
            self.rev += 1
        if (actual is None or not isinstance(receipt, dict) or receipt.get('status') is not None
                or receipt.get('session_id') != self.sid or receipt.get('operation') != params['operation']
                or type(receipt.get('revision')) is not int or receipt['revision'] <= params['expected_revision']
                or not self.route()
                or (method == 'model' and self.route() != value)
                or (method == 'effort' and (self.route() != current or self.effort != value))):
            return {'conflict': True}
        return dict(sessionId=p['sid'], **self.result(p['sid']))

    async def read_settings(self, g):
        # A local or external mutation publishes session.updated. Never let
        # a slower info reply replace a newer event from another viewer.
        for _ in range(2):
            before = self.rev
            try:
                actual = await g.rpc('session.info', session_id=self.sid)
            except Exception:
                return None
            if not isinstance(actual, dict):
                return None
            if before == self.rev:
                # An incomplete snapshot must clear stale settings, even when
                # the display of usage counters still merges partial updates.
                fields = dict(model=None, provider=None, reasoning_effort=None)
                fields.update(actual)
                self.event(dict(type='session.info', payload=fields))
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
        generation = receipt.get('execution_generation')
        if (self.admission in (None, admission) or self.admission in self.ended) and (
                generation is None or self.generation is None or generation == self.generation):
            self.clear_prompts(terminal=True)
            self.running = bool(self.pending)
            self.delta = ''
            self.clear_active_tools()
            self.stop = 'cancelled' if receipt.get('outcome') in ('cancelled','interrupted') else ''
        self.dirty = True
        self.rev += 1

    def event(self, event):
        notice = self.apply_event(event)
        if self.steer_ticket and self.steer_ticket[1] != self.steer_target():
            self.steer_ticket = None
            self.rev += 1
        return notice

    def apply_event(self, event):
        if not self.accept_event(event):
            return
        notice = None
        k, p = event.get('type'), event.get('payload') or {}
        a = event.get('admission_id') or p.get('admission_id')
        # Reconcile the owned answer even when its execution is no longer active.
        if k == 'message.complete' and a and a not in self.ended:
            if self.turn and self.turn.admission == a:
                self.turn.finish(a, p, event=True)
            elif self.submitting and (p.get('persisted_turn') or {}).get('submission_id') == self.submitting.input_id:
                self.submitting.finish(a, p, event=True)
        prompt_event = k in ('approval.request','clarify.request','approval.settled','clarify.settled')
        # A settlement can be published under a later execution's envelope.
        generation = event.get('execution_generation', p.get('execution_generation'))
        if prompt_event:
            generation = p.get('execution_generation', generation)
        if type(generation) is int:
            if self.generation is not None and generation < self.generation:
                return
            if generation != self.generation:
                self.steer_started = None
                if self.generation is not None:
                    self.clear_prompts(terminal=False)
                    self.admission = None
                    self.rev += 1
                self.generation = generation
        if k == 'session.updated' and p.get('operation') in ('model', 'reasoning'):
            self.refresh_settings = True
            self.rev += 1
            return
        if k in ('session.info', 'session.usage'):
            fields = session_info(p, self.info)
            effort = p.get('reasoning_effort', self.effort)
            route = self.current_route
            if k == 'session.info' and ('model' in p or 'provider' in p):
                route = confirmed_route(p)
            if fields != self.info or effort != self.effort or route != self.current_route:
                self.current_route = route
                self.effort = effort
                self.info = fields
                self.rev += 1
        if k in ('tool.start', 'tool.complete', 'message.start', 'message.delta', 'message.complete'):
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
            if k == 'message.start':
                self.steer_started = None
                if (self.steer_supported and self.replay and event.get('session_id') == self.sid
                        and (event.get('replay_epoch'), event.get('seq')) == self.replay
                        and type(event.get('seq')) is int and type(event.get('authority_epoch')) is int
                        and event['authority_epoch'] == self.authority_epoch
                        and type(event.get('execution_generation')) is int and event.get('admission_id')):
                    self.steer_started = a, generation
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
                self.clear_prompts(terminal=True)
                self.last_check = 0
                if isinstance(a, str) and a and p.get('admission_id', a) == a:
                    if p.get('status') == 'complete' and p.get('outcome') == 'completed':
                        notice = 'completed'
                    elif p.get('status') == 'error' and p.get('outcome') == 'failed':
                        notice = 'failed'
        elif k in ('server.request', 'request.cancel'):
            if not self.update_request(p, k == 'server.request'):
                return
        elif prompt_event:
            if k.endswith('.request'):
                if a and (a in self.ended or a in self.settled):
                    return
                if a and self.admission not in (None, a) and self.admission not in self.ended:
                    return
            changed = self.update_prompt(k.split('.')[0], p.get('prompt_id'), k.endswith('.request'))
            if k == 'clarify.request':
                candidate = None
                if (self.has_prompt_snapshot and self.replay and event.get('session_id') == self.sid
                        and (event.get('replay_epoch'), event.get('seq')) == self.replay
                        and type(event.get('seq')) is int
                        and event.get('execution_generation', generation) == generation):
                    candidate = single_question(p, self.generation)
                if changed:
                    self.question = candidate
                elif self.question and self.question[0] == p.get('prompt_id') and self.question != candidate:
                    self.question = None
                    self.question_token = None
                    self.rev += 1
            if not changed:
                return
            if k.endswith('.request') and isinstance(p.get('prompt_id'), str) and p['prompt_id']:
                notice = 'waiting'
            if a and k.endswith('.request'):
                self.admission = a
        elif k == 'session.info' and 'pending' in p:
            previous = self.steer_started
            self.observe_pending(p)
            if self.steer_started != previous:
                self.rev += 1
            if self.waiting and p.get('running') is False and not p['pending']:
                self.recheck = True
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
        return notice

    async def read(self, g):
        self.drop_revoked_keys()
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
                elif self.mine == admission and self.steer_supported:
                    started = (admission, self.generation) if self.started_receipt(receipt, admission) else None
                    if started != self.steer_started:
                        self.steer_started = started
                        self.steer_ticket = None
                        self.rev += 1
            if self.rev == revision and (row is not None or len(rows) < 200):
                if self.waiting and (row is None or row.get('running') is False):
                    self.recheck = True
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
        if self.gap:
            raise RuntimeError('reconnect')
        if self.dirty:
            before = self.rev
            await self.refresh_history(g)
            self.dirty = self.rev != before
        if self.gap:
            raise RuntimeError('reconnect')
        return self

    def drop_revoked_keys(self):
        if not self.receipts:
            return
        valid = {key for (sid, _), (key, _, _) in self.receipts.sent.items() if sid == self.sid}
        messages = None
        for index, row in enumerate(self.messages):
            proof = row.get('imageProof')
            revoked = proof and self.receipts.observed.get((self.sid, proof['inputId'])) is None
            if revoked or ('attachmentKey' in row and row['attachmentKey'] not in valid):
                if messages is None:
                    messages = self.messages.copy()
                messages[index] = {k: v for k, v in row.items() if k != 'attachmentKey'}
                if revoked:
                    messages[index].pop('imageProof', None)
        if messages is not None:
            self.messages = messages
            self.rev += 1

    async def refresh_history(self, g):
        messages, partial, boundary, answers = await transcript_page(g, self.sid, receipts=self.receipts)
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
        _, _, latest, _ = await transcript_page(g, self.sid, receipts=self.receipts)
        self.drop_revoked_keys()
        if latest != self.boundary:
            return self.history_conflict()
        page = await transcript_page(g, self.sid, edge, self.receipts)
        self.drop_revoked_keys()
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
        state = dict(running=self.running, waiting=self.waiting, phase=phase if self.running else '', tools=len(self.tools))
        if self.waiting:
            state['waitKind'] = self.wait_kind()
        return state

    def result(self, sid=None):
        activity = [{'name':v[0],'state':v[1]} for v in self.tools.values()]
        messages = self.messages
        if self.delta:
            messages = messages + [dict(role='answer', text=self.delta)]
        cursor = self.history_cursor(sid or self.sid, self.boundary[0]) if self.boundary else {}
        completed = self.turn.admission if self.turn and self.turn.visible else None
        terminal = self.turn.admission if self.turn and (completed or self.turn.no_answer) else None
        question = self.current_question()
        ticket = self.refresh_steer_ticket()
        return dict(canonicalSessionId=self.sid, messages=messages, partial=self.partial,
                    **({'question': question} if question else {}),
                    **({'steerId': ticket} if ticket else {}),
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

def webapp_port(endpoint):
    # Read the serving gateway's private status. Never mint or forward a launch token.
    if sys.platform != 'darwin' or not endpoint:
        return None
    try:
        from hermes_cli.gateway_client import private_control_query
        from hermes_cli.gateway_runtime import discover_gateway_endpoint, control_home_for
        home = Path.home() / '.hermes'
        if (Path(os.environ['HERMES_HOME']) != home or endpoint.profile_id != str(home)
                or control_home_for(home, endpoint) != home):
            return None
        query = b'{"protocol":1,"id":1,"verb":"webapp-status","params":{}}\n'
        status = json.loads(private_control_query(home, query, timeout=1))['result']
        if status['state'] != 'serving' or status['bind_host'] != '127.0.0.1':
            return None
        match = re.fullmatch(r'http://127\.0\.0\.1:([1-9]\d{3,4})/?', status['url'])
        if match and 1024 <= int(match[1]) <= 65535 and discover_gateway_endpoint(str(home)).endpoint == endpoint:
            return int(match[1])
    except Exception:
        return None


USAGE_LABELS = {
    'Session': '会话', 'Weekly': '每周', 'Current session': '当前会话',
    'Current week': '本周', 'Opus week': 'Opus 本周', 'Sonnet week': 'Sonnet 本周',
    'API key quota': 'API Key 额度',
}


def usage_lines(result):
    # Native /usage renders provider-controlled strings. Only reconstruct known
    # numeric gauges, never copy plans, reset details, identities or errors.
    source = result.get('lines')
    if not isinstance(source, list):
        return []
    lines = []
    for raw in source[:64]:
        if not isinstance(raw, str) or len(raw) > 512:
            continue
        line = raw.split(' • ', 1)[0].split('  ·  ', 1)[0]
        amount = re.fullmatch(r'Credits balance: \$([0-9]{1,12}\.[0-9]{2})', line)
        total = re.fullmatch(r'API key usage: \$([0-9]{1,12}\.[0-9]{2}) total', line)
        gauge = re.fullmatch(r'([A-Za-z ]+?) {2,}(?:\[[| ]{1,64}\]  )?(<1|[0-9]{1,3})% used', line)
        quota = re.fullmatch(r'([A-Za-z ]+): ([0-9]{1,3})% remaining \(([0-9]{1,3})% used\)', line)
        if amount:
            # The upstream formatter also returns $0.00 for missing credits.
            if float(amount[1]) > 0:
                lines.append(f'账户余额：${amount[1]}')
        elif total:
            lines.append(f'API Key 累计用量：${total[1]}')
        elif gauge and gauge[1] in USAGE_LABELS and (gauge[2] == '<1' or int(gauge[2]) <= 100):
            lines.append(f'{USAGE_LABELS[gauge[1]]}已用 {gauge[2]}%')
        elif quota and quota[1] in USAGE_LABELS and int(quota[2]) + int(quota[3]) == 100:
            lines.append(f'{USAGE_LABELS[quota[1]]}剩余 {quota[2]}%')
        if len(lines) == 12:
            break
    return lines


def subagent_rows(records):
    rows = []
    for row in records[:32]:
        if not isinstance(row, dict):
            continue
        key, goal, status = row.get('subagent_id'), row.get('goal'), row.get('status')
        if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', key):
            continue
        title = ' '.join(goal[:512].split())[:120].strip() if isinstance(goal, str) else ''
        if status not in ('running', 'completed', 'failed', 'cancelled'):
            status = 'unknown'
        rows.append(dict(id=key, title=title or '子任务', status=status))
    return rows


def live_notice(view, event, kind):
    epoch, seq = event.get('replay_epoch'), event.get('seq')
    if (not kind or not isinstance(epoch, str) or not epoch or type(seq) is not int
            or seq < 1 or view.replay != (epoch, seq) or view.gap):
        return None
    identity = json.dumps([view.sid, epoch, seq]).encode()
    return dict(id=hashlib.sha256(identity).hexdigest()[:32], kind=kind)


class Gateway:
    def __init__(self, client):
        self.g = client
        self.endpoint = None
        self.provider_offer = None
        self.provider_busy = False
        self.provider_restriction = None
        self.rows = {}
        self.models = {}
        self.views = {}
        self.receipts = AttachmentReceipts()
        self.attempted = set()
        self.channels = {}
        self.channel_views = OrderedDict()
        self.failed = False
        self.attaching = None

    async def attach(self, method, **params):
        # The event pump can run between the snapshot watermark and the RPC reply.
        # Keep the overlap until the canonical session ID is known.
        self.attaching = []
        try:
            snapshot = await self.g.rpc(method, **params)
            if len(self.attaching) > 4096:
                raise RuntimeError('snapshot overlap')
            return snapshot, self.attaching
        finally:
            self.attaching = None

    async def pump(self):
        while True:
            frame = await self.g.events.get()
            if isinstance(frame, Exception):
                self.failed = True
                for view in self.views.values():
                    view.gap = True
                return
            event = frame.get('params', {})
            method = frame.get('method')
            if method in PERSON_REQUESTS and 'id' in frame:
                # Reverse requests have no replay sequence. Keep only identity,
                # never the question, locked answers, commands or credentials.
                event = dict(session_id=event.get('session_id'), type='server.request',
                             payload=dict(method=method, id=frame['id']))
            elif method not in (None, 'event'):
                continue
            if self.attaching is not None and len(self.attaching) <= 4096:
                self.attaching.append(event)
            v = next((v for v in self.views.values() if v.sid == event.get('session_id')),None)
            if v:
                previous = v.progress()
                notice = live_notice(v, event, v.event(event))
                progress = v.progress()
                if notice or progress != previous:
                    for sid, view in self.views.items():
                        if view is v:
                            params = dict(sessionId=sid, revision=v.rev, **progress)
                            if notice and sid not in self.channels and v.sid not in self.channels:
                                params['noticeEvent'] = notice
                            elif progress == previous:
                                continue
                            emit(dict(method='session/activity',
                                      params=params))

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

    async def steer(self, p):
        stale = {'steerStatus': 'stale'}
        if (self.failed or not isinstance(p, dict) or set(p) != {'sid', 'expected', 'steerId', 'text'}
                or not isinstance(p['sid'], str) or not isinstance(p['steerId'], str)
                or not 1 <= len(p['steerId']) <= 128):
            return stale
        sid, text = p['sid'], p['text']
        view = self.views.get(sid)
        if not view or sid in self.channels or view.sid in self.channels:
            return stale
        target = view.steer_target()
        if (not target or view.turn.steer_lock or p['expected'] != view.mine
                or view.steer_ticket != (p['steerId'], target)):
            return stale

        # Reserve before yielding. A reopened view shares the same Submission,
        # so a lost acknowledgement also blocks a second attempt after refresh.
        canonical, admission, generation, epoch = target
        turn = view.turn
        reservation = view.steer_ticket
        view.rev += 1
        turn.steer_lock = 'pending'
        status = 'stale'
        try:
            if (not isinstance(text, str) or len(text) > 16384 or not text.strip()
                    or re.search(r'[\x00\ud800-\udfff]', text)):
                return stale
            try:
                receipt = await asyncio.wait_for(
                    self.g.rpc('prompt.receipt', session_id=canonical, admission_id=admission), 6)
            except Exception:
                return stale
            if (self.failed or self.views.get(sid) is not view or sid in self.channels
                    or canonical in self.channels or view.steer_target() != target or view.turn is not turn
                    or view.steer_ticket is not reservation):
                return stale
            if not view.started_receipt(receipt, admission):
                view.steer_started = None
                view.last_check = 0
                return stale

            status = 'unknown'
            try:
                ack = await self.g.rpc('session.steer', session_id=canonical,
                                       execution_generation=generation, text=text)
                if not self.failed:
                    status = steer_ack(ack, generation, epoch, text)
            except Exception as exc:
                # Only typed native refusals prove a frame was rejected before delivery.
                client = sys.modules.get('hermes_cli.gateway_client')
                if not client:
                    return {'steerStatus': status}
                if isinstance(exc, client.GatewayRPCError) and str(exc) == 'stale_generation':
                    status = 'stale'
                    view.steer_started = None
                    view.last_check = 0
                elif ((isinstance(exc, client.GatewayRPCError) and str(exc) in
                       ('invalid_params', 'permission_denied', 'unsupported_control', 'execution_not_ready'))
                      or (type(exc) is client.GatewayClientError and str(exc) == client.NOT_SENT)):
                    status = 'rejected'
            return {'steerStatus': status}
        finally:
            view.steer_ticket = None
            if turn.steer_lock == 'pending':
                turn.steer_lock = 'unknown' if status == 'unknown' else None
            current = self.views.get(sid)
            if current and current.turn is turn:
                current.rev += 1

    async def answer(self, p):
        stale = {'answerStatus': 'stale'}
        if set(p) != {'sid', 'questionId', 'answer'} or not isinstance(p['sid'], str):
            return stale
        view = self.views.get(p['sid'])
        if not view or p['sid'] in self.channels or view.sid in self.channels:
            return stale
        question = view.current_question()
        answer = p['answer']
        if (not question or question['id'] != p['questionId'] or not isinstance(answer, str)
                or len(answer) > 16384 or not answer.strip() or re.search(r'[\x00\ud800-\udfff]', answer)):
            return stale

        # Reserve the native identity before yielding. A lost receipt can leave
        # the same prompt visible in a later snapshot, even under a new epoch.
        key, generation = view.question[0], view.generation
        view.attempted.add((view.sid, generation, key))
        view.rev += 1
        status = 'unknown'
        try:
            receipt = await self.g.rpc('clarify.respond', session_id=view.sid, execution_generation=generation,
                                       prompt_id=key, answer=answer)
            if (not self.failed and isinstance(receipt, dict) and receipt.get('prompt_id') == key
                    and receipt.get('status') in ('resolved', 'already_resolved')):
                status = receipt['status']
        except Exception as exc:
            if str(exc) in ('stale_generation', 'stale_epoch'):
                status = 'stale'
        finally:
            current = self.views.get(p['sid'])
            if (current and current.sid == view.sid and current.generation == generation
                    and ('clarify', key, 'prompt') in current.prompts):
                if status in ('resolved', 'already_resolved'):
                    current.update_prompt('clarify', key, False)
                else:
                    current.recheck = True
                current.rev += 1
        return {'answerStatus': status}

    async def handoff_target(self):
        endpoint = self.endpoint
        if self.failed or not endpoint:
            return {}
        try:
            # Also negotiates explicit attachments: a text submit cannot inherit staged uploads.
            runtime = await self.g.rpc('runtime.describe')
            identity = provider_target(self.g, endpoint, runtime)
            if identity and not self.failed and self.endpoint is endpoint:
                return dict(target=identity[0], profile=identity[1])
        except Exception:
            pass
        return {}

    def empty_handoff(self, snap, sid):
        info = snap.get('info') or {}
        if (self.failed or sid in self.channels or snap.get('session_id') != sid
                or snap.get('stored_session_id') != sid or not snap.get('subscription_id')
                or info.get('profile_id') != self.endpoint.profile_id or info.get('source') != 'acp'
                or info.get('desktop_protocol') != 'hermes-gateway-v1'
                or info.get('edit_approval_policy') != 'ask' or info.get('archived')
                or snap.get('authority_epoch') != self.endpoint.authority_epoch
                or snap.get('running') is not False or snap.get('pending_connection') or snap.get('queue_held')
                or any(snap.get(k) != [] for k in ('messages', 'pending', 'prompts', 'open_requests'))
                or any(type(snap.get(k)) is not int for k in
                       ('authority_epoch', 'revision', 'execution_generation', 'last_sequence', 'message_count'))
                or snap['message_count'] or snap['execution_generation'] or not snap.get('replay_epoch')):
            raise ValueError('unconfirmed fresh session')
        return dict(revision=snap['revision'], epoch=snap['authority_epoch'],
                    replay=(snap['replay_epoch'], snap['last_sequence']),
                    settings={k: info.get(k) for k in ('cwd', 'model', 'provider', 'reasoning_effort')})

    async def provider_list(self):
        unavailable = dict(target='', profile='', providers=[], reason='unsupported')
        if self.failed or not self.endpoint:
            return unavailable
        try:
            endpoint = self.endpoint
            runtime = await self.g.rpc('runtime.describe')
            identity = provider_target(self.g, endpoint, runtime)
            if not identity:
                return unavailable
            target, profile = identity
            inventory = await self.g.rpc('model.options', include_unconfigured=True)
            if self.failed or self.endpoint is not endpoint or provider_target(self.g, endpoint, runtime) != identity:
                return unavailable
            reason = self.provider_restriction
            if runtime.get('managed') is True or inventory.get('managed') is True:
                reason = 'managed'
            providers = provider_inventory(inventory['providers'], bool(reason))
            result = dict(target=target, profile=profile, providers=providers)
            if reason or not providers:
                result['reason'] = reason or 'unsupported'
            return result
        except Exception:
            return unavailable

    async def offer_providers(self, params):
        if params != {} or self.provider_busy:
            return dict(target='', profile='', providers=[], reason='unsupported')
        self.provider_offer = None
        self.provider_busy = True
        try:
            result = await self.provider_list()
            if result['target']:
                writable = {row['id']: row['configured'] for row in result['providers'] if row['writable']}
                self.provider_offer = (result['target'], writable)
            return result
        finally:
            self.provider_busy = False

    async def provider_save(self, params):
        if (not isinstance(params, dict) or set(params) != {'target', 'id', 'secret'}
                or not all(isinstance(params[k], str) for k in params)
                or not re.fullmatch('[0-9a-f]{64}', params['target'])
                or not re.fullmatch(r'[A-Za-z0-9._~+/=:-]{4,2048}', params['secret'])):
            return {'status': 'rejected'}
        target, slug = params['target'], params['id']
        if self.provider_busy or not self.provider_offer or target != self.provider_offer[0]:
            return {'status': 'rejected'}
        if slug not in self.provider_offer[1]:
            return {'status': 'unsupported'}
        configured = self.provider_offer[1][slug]
        self.provider_offer = None
        self.provider_busy = True
        try:
            current = await self.provider_list()
            if current.get('reason') == 'managed':
                return {'status': 'rejected', 'reason': 'managed'}
            if current.get('reason') == 'unsupported':
                return {'status': 'unsupported'}
            if (current['target'] != target or self.failed
                    or not any(row['id'] == slug and row['writable'] and row['configured'] is configured
                               for row in current['providers'])):
                return {'status': 'rejected'}
            return await self.save_provider_key(slug, params['secret'])
        finally:
            self.provider_busy = False

    async def save_provider_key(self, slug, secret):
        # The owner writes before rebuilding inventory. A lost or incomplete
        # reply, including a post-save failure, must never cause a retry.
        try:
            reply = await self.g.rpc('model.save_key', slug=slug, api_key=secret)
            provider = reply.get('provider')
            if (not self.failed and isinstance(provider, dict) and provider.get('slug') == slug
                    and provider.get('authenticated') is True):
                return {'status': 'saved'}
        except Exception as exc:
            try:
                from hermes_cli.gateway_client import GatewayRPCError
            except ImportError:
                return {'status': 'unknown'}
            if isinstance(exc, GatewayRPCError):
                if exc.code in (-32601, 5098) or getattr(exc, 'unknown_method', False) is True:
                    self.provider_restriction = 'unsupported'
                    return {'status': 'unsupported'}
                if exc.code in (4001, 4002, 4003, 4004, 4006):
                    if exc.code == 4006:
                        self.provider_restriction = 'managed'
                        return {'status': 'rejected', 'reason': 'managed'}
                    return {'status': 'rejected'}
        return {'status': 'unknown'}

    async def image_scope(self):
        if self.failed or not self.endpoint:
            return {}
        try:
            runtime = await self.g.rpc('runtime.describe')
            scope = local_image_scope(self.endpoint, runtime)
            return {'scope': scope} if scope and not self.failed else {}
        except Exception:
            return {}

    async def verify_image(self, p):
        if (not isinstance(p, dict)
                or set(p) != {'sid', 'canonical', 'scope', 'admission', 'inputId', 'rowId', 'digest', 'edge'}
                or not all(isinstance(p[k], str) and p[k].strip()
                           for k in ('sid', 'canonical', 'admission', 'scope', 'inputId', 'digest'))
                or not re.fullmatch('[0-9a-f]{32}', p['inputId'])
                or not re.fullmatch('[0-9a-f]{64}', p['digest'])
                or type(p['rowId']) is not int or not 0 < p['rowId'] < 2**53):
            return {}
        sid, canonical, edge = p['sid'], p['canonical'], p['edge']
        view = self.views.get(sid)
        if (not view or not view.sub or view.sid != canonical or view.gap or view.recheck or view.unconfirmed
                or sid in self.channels or canonical in self.channels
                or (edge is not None and (not isinstance(edge, str) or (sid, edge) not in view.cursors))):
            return {}
        revision = view.rev
        try:
            if ((await self.image_scope()).get('scope') != p['scope']
                    or view.profile_id != self.endpoint.profile_id):
                return {}
            receipt = await self.g.rpc('prompt.receipt', session_id=canonical,
                                       admission_id=p['admission'], include_result=True)
            if not image_receipt_matches(receipt, p, view.profile_id):
                return {}
            page = await transcript_page(self.g, canonical, receipts=self.receipts)
            if page is None or page[2] != view.boundary:
                return {}
            if edge is not None:
                page = await transcript_page(self.g, canonical, edge, self.receipts)
            view.drop_revoked_keys()
            if (page is None or (edge is not None and page[2][0] == edge)
                    or self.failed or self.views.get(sid) is not view or view.rev != revision
                    or view.gap or view.recheck or view.unconfirmed
                    or sid in self.channels or canonical in self.channels):
                return {}
            expected = {key: p[key] for key in ('inputId', 'rowId', 'digest', 'edge')}
            if sum(row.get('imageProof') == expected for row in page[0]) == 1:
                return {'verified': True}
        except Exception:
            return {}
        return {}

    async def session_details(self, method, p):
        usage = method == 'accountUsage'
        unavailable = dict(available=False, lines=[]) if usage else dict(available=False, rows=[])
        if not isinstance(p, dict) or set(p) != {'sid'} or not isinstance(p['sid'], str):
            return unavailable
        view = self.views.get(p['sid'])
        if (not view or not view.sub or self.failed or view.gap
                or p['sid'] in self.channels or view.sid in self.channels):
            return unavailable
        try:
            result = await self.g.rpc('session.account_usage' if usage else 'subagent.list', session_id=view.sid)
        except Exception:
            return unavailable
        if (self.failed or view.gap or self.views.get(p['sid']) is not view or not isinstance(result, dict)
                or p['sid'] in self.channels or view.sid in self.channels
                or result.get('session_id', view.sid) != view.sid or 'error' in result):
            return unavailable
        if usage:
            lines = usage_lines(result)
            return dict(available=bool(lines), lines=lines)
        records = result.get('subagents')
        if not isinstance(records, list):
            return unavailable
        rows = subagent_rows(records)
        return dict(available=bool(rows) or not records, rows=rows)

    async def handle(self, method, p):
        if method == 'handoffTarget':
            return await self.handoff_target() if p == {} else {}
        handoff = isinstance(p, dict) and 'handoffTarget' in p
        if handoff:
            if method == 'new':
                if set(p) != {'handoffTarget'}:
                    return {'conflict': True}
            elif method == 'send':
                if (set(p) != {'handoffTarget', 'sid', 'revision', 'text'}
                        or type(p['revision']) is not int or not isinstance(p['text'], str)
                        or not p['text'].strip() or '@' in p['text'] or p['text'].lstrip().startswith(('/', '!'))):
                    return {'refusal': 'invalid_params'}
            else:
                return {'conflict': True}
            if not p['handoffTarget'] or (await self.handoff_target()).get('target') != p['handoffTarget']:
                return {'conflict': True}
        if method in ('accountUsage', 'subagents'):
            return await self.session_details(method, p)
        if method == 'providerList':
            return await self.offer_providers(p)
        if method == 'providerSave':
            return await self.provider_save(p)
        if method == 'imageScope':
            return await self.image_scope() if p == {} else {}
        if method == 'verifyImage':
            return await self.verify_image(p)
        if method == 'steer':
            return await self.steer(p)
        if method == 'answer':
            if self.failed:
                return {'answerStatus': 'unknown'}
            return await self.answer(p)
        if self.failed:
            raise RuntimeError('disconnected')
        g = self.g
        if method == 'initialize':
            return {'protocolVersion':1, 'imageArchive': True}
        if method == 'webapp':
            view = self.views.get(p.get('sid'))
            if not view or not view.waiting or view.gap or view.recheck:
                return {}
            port = await asyncio.to_thread(webapp_port, getattr(self, 'endpoint', None))
            if (not port or self.views.get(p['sid']) is not view or not view.waiting
                    or view.gap or view.recheck or self.failed):
                return {}
            return self.webapp_target(view, port)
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
            if handoff:
                from gateway.owner_identity import host_owner_subject
                from persistence.authority.bindings import local_session_id
                expected = local_session_id(self.endpoint.profile_id, host_owner_subject(), args['request_id'])
                if expected in self.rows or any(w.sid == expected for w in self.views.values()):
                    return {'conflict': True}
            snap, events = await self.attach('session.create', **args)
            if handoff:
                stamp = self.empty_handoff(snap, expected)
            info = snap.get('info') or {}
            cwd = info.get('cwd')
            if 'cwd' in args and (cwd != args['cwd'] or info.get('terminal_backend') != 'local'):
                raise RuntimeError('unconfirmed workspace')
            project = project_fields(cwd if isinstance(cwd, str) and Path(cwd).is_absolute() else '')
            sid = snap['session_id']
            self.rows[sid] = dict(sessionId=sid, title='新会话', **project, running=False, ts=time.time())
            self.views[sid] = View(snap, self.attempted, self.receipts)
            self.views[sid].dirty = False
            if handoff:
                self.views[sid].handoff = p['handoffTarget'], stamp
            for event in events:
                self.views[sid].event(event)
        if sid not in self.rows and sid not in self.views:
            raise ValueError()
        cached = self.views.get(sid)
        refresh = cached and (cached.gap or cached.recheck)
        if method == 'open':
            refresh = not cached or cached.unconfirmed or cached.has_prompt_snapshot or cached.waiting or refresh
        if method in ('open', 'read') and refresh:
            if len(self.views) >= 20 and sid not in self.views:
                raise RuntimeError('limit')
            snap, events = await self.attach('session.resume', session_id=sid, omit_messages=True)
            if not snap.get('session_id') or (cached and cached.sid != snap['session_id']):
                raise ValueError()
            # Resume can map a compressed segment to its canonical owner.
            previous = next((w for w in self.views.values() if w.sid == snap['session_id']),None)
            active = View(snap, self.attempted, self.receipts)
            if 'model' not in active.info and active.sid in self.models:
                active.info['model'] = self.models[active.sid]
            if previous:
                if previous.has_prompt_snapshot and not active.has_prompt_snapshot:
                    raise RuntimeError('missing prompt snapshot')
                if previous.replay and active.replay and previous.replay[0] == active.replay[0]:
                    if (previous.generation is not None and active.generation is not None
                            and previous.generation > active.generation):
                        raise RuntimeError('stale generation')
                    if previous.generation == active.generation:
                        active.closed_prompts.update(previous.closed_prompts)
                        active.terminal_generation = previous.terminal_generation and not active.waiting
                        if active.running and not previous.gap and previous.admission == active.admission:
                            active.delta = previous.delta
                            active.tools = previous.tools.copy()
                if not active.has_prompt_snapshot and previous.waiting and active.running:
                    # An older server can omit the prompt list entirely.
                    active.update_prompt('unknown', None, True)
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
            for event in events:
                active.event(event)
            if previous:
                if (previous.replay and active.replay and previous.replay[0] == active.replay[0]
                        and previous.replay[1] > active.replay[1]):
                    raise RuntimeError('stale snapshot')
                for alias, old in self.views.items():
                    if old is previous:
                        self.views[alias] = active
                if (active.replay and previous.replay and active.replay[0] == previous.replay[0]
                        and active.generation == previous.generation and active.question == previous.question
                        and previous.current_question() and active.current_question()):
                    active.question_token = previous.question_token
            self.views[sid] = active
        elif method == 'open':
            self.views[sid].dirty = True
            self.views[sid].last_check = 0
        v = self.views[sid]
        if self.failed or (v.gap and method in ('send', 'cancel', 'model', 'effort')):
            return {'conflict': True}
        if method in ('send', 'cancel', 'model', 'effort') and v.sid in self.channels:
            raise ValueError('read-only channel')
        if method in ('model', 'effort'):
            v.handoff = None
            return await v.mutate(g, method, p)
        if (not handoff and (method in ('open', 'new') or (method == 'read' and refresh))
                and v.controls and v.sid not in self.channels):
            await v.load_picker(g)
        if method == 'send':
            marker, v.handoff = v.handoff, None
            try:
                if handoff:
                    if not marker or marker[0] != p['handoffTarget'] or sid != v.sid:
                        return {'conflict': True}
                    # The owner has no conditional submit. Recheck immediately before admission.
                    snap, events = await self.attach('session.resume', session_id=sid, omit_messages=True)
                    stamp = marker[1]
                    if (self.empty_handoff(snap, sid) != stamp or v.replay != stamp['replay']
                            or any(e.get('session_id') == sid for e in events)
                            or self.views.get(sid) is not v or v.gap or v.messages or v.dirty or v.turn
                            or v.ended or v.submitting or v.generation != 0):
                        return {'conflict': True}
                    v.sub = snap['subscription_id']
                    v.last_check = time.monotonic()
                await v.read(g)
            except Exception:
                return {'refusal':'not_sent'}
            if (v.rev != p['revision'] or v.recheck or v.refresh_settings or v.running or v.pending or v.waiting
                    or v.mine or v.unconfirmed or not p['text'].strip()):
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
            if handoff and (not isinstance(a, str) or not a.strip()
                            or receipt.get('ref') != dict(profile_id=v.profile_id, session_id=sid)
                            or type(receipt.get('authority_epoch')) is not int
                            or receipt.get('input_id', args['input_id']) != args['input_id']
                            or receipt.get('submission_id', args['input_id']) != args['input_id']
                            or receipt.get('authority_epoch') != v.authority_epoch):
                raise RuntimeError('unknown')
            if not a or receipt.get('status') not in ('queued','started','terminal'):
                raise RuntimeError('unknown')
            v.unconfirmed = None
            v.turn, v.submitting = v.submitting, None
            key = None
            image_result = {}
            if v.turn.admission and v.turn.admission != a:
                v.turn = Submission(args['input_id'], v.replay)
            elif 'attachmentKey' in p and not v.gap and not self.failed and self.views.get(sid) is v:
                digests = image_digests(args, p.get('images'), v.profile_id)
                key = self.receipts.remember(args, receipt, p['attachmentKey'], digests, v.profile_id)
                if key:
                    image_result = dict(imageSubmission=args['input_id'], imageDigests=digests)
                v.drop_revoked_keys()
            v.turn.admission = a
            if receipt['status'] == 'terminal':
                v.settle_receipt(a, receipt)
            if a not in v.ended and receipt.get('status')!='terminal':
                v.running = True
                v.mine = a
                if v.steer_supported and v.started_receipt(receipt, a):
                    v.steer_started = a, v.generation
                if v.admission != a:
                    v.admission = a
                    v.tools = {}
                    v.delta = ''
                v.dirty = False
                message = dict(role='user', text=p['text'])
                if key:
                    message['attachmentKey'] = key
                v.messages.append(message)
            else:
                v.dirty = True
            if receipt.get('outcome') in ('cancelled', 'interrupted'):
                v.stop = 'cancelled'
            elif a not in v.ended:
                v.stop = ''
            v.rev += 1
            # A subsequent history read must never turn a confirmed submit into
            # an ambiguous failure. The next poll reconciles the transcript.
            return dict(sessionId=sid, submittedAdmission=a, **image_result, **v.result(sid))
        elif method == 'cancel':
            if not v.mine or p.get('expected') != v.mine:
                return {'conflict':True}
            from hermes_cli.gateway_client import GatewayRPCError, NOT_SENT
            a = v.mine
            if v.steer_ticket:
                v.steer_ticket = None
                v.rev += 1
            if v.turn:
                v.turn.steer_lock = 'cancel'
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
        if v.question_token and not v.current_question():
            v.question_token = None
            v.rev += 1
        if v.steer_ticket and not v.steer_target():
            v.steer_ticket = None
            v.rev += 1
        if method=='read' and v.rev==p.get('revision'):
            return {'unchanged':True}
        if method == 'cancel' and v.mine == a:
            return dict(sessionId=sid, cancelAccepted=True, **v.result(sid))
        return dict(sessionId=sid, **(project if method == 'new' else {}), **v.result(sid))

    @staticmethod
    def webapp_target(view, port):
        # A change in the pending set invalidates the previous shortcut.
        identity = [view.sid, view.generation, sorted(map(repr, view.prompts))]
        stamp = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
        return dict(port=port, stamp=stamp, canonical=view.sid)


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
        api.endpoint = d.endpoint
        task = asyncio.create_task(api.pump())
        try:
            while line := await asyncio.to_thread(sys.stdin.buffer.readline):
                req = json.loads(line)
                line = None
                try:
                    if task.done():
                        return
                    try:
                        body = await asyncio.wait_for(api.handle(req['method'], req['params']), 22)
                    except asyncio.TimeoutError:
                        if req['method'] == 'steer':
                            body = {'steerStatus': 'unknown'}
                        elif req['method'] == 'providerSave':
                            body = {'status': 'unknown'}
                        elif req['method'] != 'answer':
                            raise
                        else:
                            body = {'answerStatus': 'unknown'}
                    if (req['method'] in ('open','read','send','new') and body.get('waiting')
                            and body.get('sessionId') in api.views):
                        body['webapp'] = await api.handle('webapp', {'sid': body['sessionId']})
                    emit({'id':req['id'], 'result':body})
                except Exception:
                    emit({'id':req['id'],'error':{'code':-32000,'message':'Hermes unavailable'}})
                finally:
                    req = None
        finally:
            task.cancel()

if __name__ == '__main__':
    asyncio.run(main())
