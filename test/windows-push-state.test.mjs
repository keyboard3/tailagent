import assert from 'node:assert/strict';
import test from 'node:test';
import {protectPushState, unprotectPushState} from '../src/windows-push-state.mjs';

test('Windows DPAPI protects Web Push state and rejects ciphertext tampering', {
  skip: process.platform !== 'win32'
}, async () => {
  const original = JSON.stringify({privateKey: '签名密钥', devices: ['通知 📱']});
  const encrypted = await protectPushState(original);
  assert.match(encrypted, /^dpapi-v1:[A-Za-z0-9+/]+=*$/);
  assert.equal(await unprotectPushState(encrypted), original);

  const ciphertext = Buffer.from(encrypted.slice('dpapi-v1:'.length), 'base64');
  ciphertext[Math.floor(ciphertext.length / 2)] ^= 0x01;
  await assert.rejects(unprotectPushState('dpapi-v1:' + ciphertext.toString('base64')),
    /state protection failed/);
});

test('Web Push state protection rejects unsupported encodings and oversized input', async () => {
  await assert.rejects(unprotectPushState('dpapi-v2:AAAA'), /state protection failed/);
  await assert.rejects(unprotectPushState('dpapi-v1: !!! '), /state protection failed/);
  await assert.rejects(protectPushState('x'.repeat(8 * 1024 ** 2 + 1)), /state protection failed/);
});
