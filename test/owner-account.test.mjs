import assert from 'node:assert/strict';
import test from 'node:test';
import { ownerAccount } from '../src/owner-account.mjs';

const account = { userId: 'test-user', accountId: 'test-workspace', sessionId: 'test-session' };
const session = {
  userId: account.userId,
  selectedWorkspaceAccountId: account.accountId,
  sessionId: account.sessionId,
  isActive: true,
  displayName: 'Test name',
  email: 'tester@example.test',
  workspaces: [{ accountId: account.accountId, name: 'Test workspace' }],
};

function withClient(responses = {}, authorize = () => {}) {
  const calls = [];
  const client = {
    request: (method, params) => {
      calls.push([method, params]);
      if (!Object.hasOwn(responses, method)) throw new Error('Mock read unavailable');
      return responses[method];
    },
  };
  return { calls, read: () => ownerAccount({ client, account, authorize }) };
}

test('reads official account metadata and all windows, exposing only projected fields', async () => {
  let authorizations = 0;
  const { calls, read } = withClient({
    'account/read': {
      account: { type: 'chatgpt', email: 'tester@example.test', planType: 'plus', ignored: 'ignored' },
      workspaceRouting: { chatgptAccountId: account.accountId },
    },
    'accountSession/list': { activeSessionId: session.sessionId, sessions: [{ ...session, isActive: false, sessionId: 'other' }, session] },
    'account/rateLimits/read': {
      accountId: account.accountId,
      rateLimits: { primary: { usedPercent: 10 } },
      rateLimitsByLimitId: {
        codex: {
          limitName: 'Codex',
          primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: 1800000000 },
          secondary: { usedPercent: 2, windowDurationMins: 10080 },
          credits: { balance: 'private' },
        },
        other: { primary: { usedPercent: 100 } },
      },
    },
  }, () => { authorizations++; });
  assert.deepEqual(await read(), {
    name: 'Test name', email: session.email, plan: 'plus', workspace: 'Test workspace',
    limits: [
      { name: 'Codex', windows: [
        { kind: 'primary', durationMins: 300, remainingPercent: 72, resetsAt: 1800000000 },
        { kind: 'secondary', durationMins: 10080, remainingPercent: 98, resetsAt: null },
      ] },
      { name: null, windows: [{ kind: 'primary', durationMins: null, remainingPercent: 0, resetsAt: null }] },
    ],
  });
  assert.deepEqual(calls, [
    ['account/read', { refreshToken: false }],
    ['account/rateLimits/read', { excludeResetCreditDetails: true }],
    ['accountSession/list', { refreshWorkspaceMetadata: false }],
  ]);
  assert.equal(authorizations, 2);
});

test('uses the legacy usage snapshot when needed and preserves unknown fields', async () => {
  const { read } = withClient({
    'account/read': { account: { type: 'chatgpt', planType: 'unknown', workspaceName: 'Official workspace' } },
    'account/rateLimits/read': {
      rateLimitsByLimitId: {},
      rateLimits: { primary: { usedPercent: null, resetsAt: -1 }, secondary: { usedPercent: 0 } },
    },
  });
  assert.deepEqual(await read(), {
    name: null, email: null, plan: null, workspace: 'Official workspace',
    limits: [{ name: null, windows: [
      { kind: 'primary', durationMins: null, remainingPercent: null, resetsAt: null },
      { kind: 'secondary', durationMins: null, remainingPercent: 100, resetsAt: null },
    ] }],
  });
});

test('handles RPC failures without disclosing backend messages', async () => {
  const { read } = withClient();
  assert.deepEqual(await read(), { name: null, email: null, plan: null, workspace: null, limits: [] });
});

test('denies unauthorized reads before invoking any RPC', async () => {
  const { calls, read } = withClient({}, () => false);
  await assert.rejects(read, { statusCode: 403 });
  assert.deepEqual(calls, []);
});

test('checks authorization again before publishing any reads', async () => {
  let authorized = true;
  const { read } = withClient({}, () => {
    if (!authorized) throw new Error('Session was closed');
    authorized = false;
  });
  await assert.rejects(read, /Session was closed/);
});

test('rejects conflicting account, workspace or active session information', async () => {
  for (const responses of [
    { 'account/read': { workspaceRouting: { chatgptAccountId: 'other' } } },
    { 'account/rateLimits/read': { accountId: 'other', rateLimits: { primary: { usedPercent: 10 } } } },
    { 'accountSession/list': { activeSessionId: session.sessionId, sessions: [{ ...session, userId: 'other' }] } },
  ]) {
    const { read } = withClient(responses);
    await assert.rejects(read, { statusCode: 403 });
  }
});

test('full email requires a verified active session and is limited to login',async()=>{
  const summary={'account/read':{account:{type:'chatgpt',email:'other@example.test'},workspaceRouting:{chatgptAccountId:account.accountId}}}
  assert.equal((await withClient(summary).read()).email,null)
  const read=(changes,other=summary)=>withClient({...other,'accountSession/list':{activeSessionId:session.sessionId,sessions:[{...session,...changes}]}}).read()
  const value=await read({displayName:session.email,email:'a+mobile@example.test'})
  assert.equal(value.email,'a+mobile@example.test')
  assert.equal(value.name,'t•••@e•••')
  assert.equal((await read({email:null})).email,'other@example.test')
  assert.equal((await read({email:null},{'account/read':{account:summary['account/read'].account}})).email,null)
  for(const email of ['invalid','x@y@host.test','x@host.test\r\n','a\u202eb@host.test','x y@example.test','<a@example.test>'])
    assert.equal((await read({email})).email,null)
})
