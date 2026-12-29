import { createPrivateKey, sign } from 'node:crypto';
import { connect } from 'node:http2';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';

const labels = {
  approval: '有任务需要你批准', answer: '有任务需要你回答',
  completed: '任务已完成', failed: '任务失败，请打开会话查看',
  test: '开发环境的远程通知已送达'
};

export function appleMessage({ bundle, token, event, state, badge, now }) {
  const live = !!state;
  const end = live && !state.running && !state.answer && !state.approval;
  const timestamp = Math.floor(now / 1000);
  const payload = live ? {
    aps: {
      timestamp, event: end ? 'end' : 'update', 'content-state': { ...state, pushedAt: timestamp },
      ...(end ? { 'dismissal-date': timestamp + 60 } : { 'stale-date': timestamp + 180 })
    }
  } : {
    aps: { alert: { title: event.title || 'TailAgent', body: labels[event.kind] }, sound: 'default', badge },
    route: event.id
  };
  return {
    headers: {
      ':method': 'POST', ':path': '/3/device/' + token,
      'apns-topic': live ? bundle + '.push-type.liveactivity' : bundle,
      'apns-push-type': live ? 'liveactivity' : 'alert',
      'apns-priority': live && !end ? '5' : '10',
      'apns-expiration': String(timestamp + (live && !end ? 90 : 300)),
      ...(!live && { 'apns-collapse-id': event.id })
    },
    body: JSON.stringify(payload)
  };
}

const encoded = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');

export async function privateFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024 ||
        (process.getuid && (stat.mode & 0o077 || stat.uid !== process.getuid())))
      throw new Error('请检查 iOS 推送文件权限');
    return await file.readFile();
  } finally {
    await file.close();
  }
}

export async function loadAPNs(root) {
  const file = join(root, 'apns.json');
  const keyPath = join(root, 'AuthKey.p8');
  const { bundle, team, keyId, environment } = JSON.parse(await privateFile(file));
  if (!/^[A-Z0-9]{10}$/.test(team) || !/^[A-Z0-9]{10}$/.test(keyId) ||
      !/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(bundle) || environment !== 'sandbox')
    throw new Error('无效的 APNs 开发配置');
  const key = createPrivateKey(await privateFile(keyPath));
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('无效的 APNs 密钥');
  let jwt, issued, connection;

  function bearer(now) {
    const iat = Math.floor(now / 1000);
    if (jwt && iat >= issued && iat - issued < 3000) return jwt;
    const data = encoded({ alg: 'ES256', kid: keyId }) + '.' + encoded({ iss: team, iat });
    const signature = sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' });
    issued = iat;
    return jwt = data + '.' + signature.toString('base64url');
  }

  function send(message) {
    const now = Date.now();
    const { headers, body } = appleMessage({ ...message, bundle, now });
    if (!connection || connection.closed || connection.destroyed) {
      const session = connection = connect('https://api.sandbox.push.apple.com');
      session.on('error', () => session.destroy());
      session.setTimeout(60000, () => session.close());
    }
    return new Promise((resolve, reject) => {
      const req = connection.request({ ...headers, authorization: 'bearer ' + bearer(now) });
      let status, data = '';
      const timer = setTimeout(() => req.destroy(new Error('APNs 超时')), 10000);
      req.on('close', () => { clearTimeout(timer); reject(new Error('APNs 连接中断')); });
      req.on('response', h => { status = h[':status']; });
      req.on('data', chunk => { data += chunk; });
      req.on('error', reject);
      req.on('end', () => {
        if (status === 200) return resolve('ok');
        let reason;
        try { reason = JSON.parse(data).reason; } catch {}
        if (reason === 'ExpiredProviderToken') jwt = undefined;
        if (status === 410 || ['BadDeviceToken','DeviceTokenNotForTopic'].includes(reason)) return resolve('invalid');
        resolve('retry');
      });
      req.end(body);
    });
  }

  return { bundle, send, close() { connection?.destroy(); } };
}
