function unavailable() {
  const publicMessage = '无法核对当前登录账号，请重新打开 Web 主控。';
  return Object.assign(new Error(publicMessage), { publicMessage, statusCode: 403 });
}

function maskedEmail(value) {
  if (typeof value !== 'string') return null;
  const match = /^([a-z0-9])[^@\s]*@([a-z0-9])[^@\s]*\.[a-z]{2,}$/i.exec(value.trim());
  return match ? match[1] + '•••@' + match[2] + '•••' : null;
}

// Keep the full address confined to the verified login field.
function loginEmail(session, signedIn, routing, account) {
  if (!session) return null;
  const value = session.email || (routing?.chatgptAccountId === account.accountId ? signedIn?.email : null);
  if (typeof value !== 'string') return null;
  const email = value.trim();
  if (email.length > 320 || /[\p{Cc}\p{Cf}\s<>]/u.test(value) || !/^[^@]+@[^@]+\.[^@]+$/.test(email)) return null;
  return email;
}

function label(value) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  if (clean.includes('@')) return maskedEmail(clean);
  return clean.slice(0, 120) || null;
}

const plans = new Set([
  'free', 'go', 'plus', 'pro', 'prolite', 'promax', 'team', 'self_serve_business_prolite',
  'self_serve_business_usage_based', 'business', 'ent26', 'enterprise_cbp_automation',
  'enterprise_cbp_usage_based', 'enterprise', 'edu', 'edu_plus', 'edu_pro', 'sci', 'sci_plus',
]);

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function windowsFor(snapshot) {
  return ['primary', 'secondary'].flatMap(kind => {
    const row = snapshot?.[kind];
    if (!row || typeof row !== 'object') return [];
    const resetsAt = positiveInteger(row.resetsAt);
    return [{
      kind,
      durationMins: positiveInteger(row.windowDurationMins),
      remainingPercent: Number.isSafeInteger(row.usedPercent) && row.usedPercent >= 0
        ? Math.max(0, 100 - row.usedPercent) : null,
      resetsAt: resetsAt !== null && resetsAt <= 8640000000000 ? resetsAt : null,
    }];
  });
}

function limitsFor(response) {
  const grouped = response?.rateLimitsByLimitId;
  const snapshots = grouped && typeof grouped === 'object' && !Array.isArray(grouped)
    ? Object.values(grouped) : [];
  const summarize = snapshot => ({ name: label(snapshot?.limitName), windows: windowsFor(snapshot) });
  const applicable = snapshots.map(summarize).filter(bucket => bucket.windows.length);
  if (applicable.length) return applicable;
  const legacy = summarize(response?.rateLimits);
  return legacy.windows.length ? [legacy] : [];
}

export async function ownerAccount({ client, account, authorize }) {
  if (![account?.userId, account?.accountId, account?.sessionId].every(id => typeof id === 'string' && id.trim())) {
    throw unavailable();
  }
  if (await authorize() === false) throw unavailable();
  const read = async (method, params) => client.request(method, params);
  const results = await Promise.allSettled([
    read('account/read', { refreshToken: false }),
    read('account/rateLimits/read', { excludeResetCreditDetails: true }),
    read('accountSession/list', { refreshWorkspaceMetadata: false }),
  ]);
  if (await authorize() === false) throw unavailable();
  const [summary, usage, sessions] = results.map(result => result.status === 'fulfilled' ? result.value : null);
  if ((summary?.workspaceRouting?.chatgptAccountId != null && summary.workspaceRouting.chatgptAccountId !== account.accountId) ||
      (usage?.accountId != null && usage.accountId !== account.accountId)) throw unavailable();

  let session;
  if (sessions) {
    const active = Array.isArray(sessions.sessions) ? sessions.sessions.filter(row => row?.isActive === true) : [];
    const row = active[0];
    if (active.length !== 1 || sessions.activeSessionId !== account.sessionId || row?.sessionId !== account.sessionId ||
        row.userId !== account.userId || row.selectedWorkspaceAccountId !== account.accountId) throw unavailable();
    session = row;
  }

  const signedIn = summary?.account?.type === 'chatgpt' ? summary.account : null;
  const workspace = Array.isArray(session?.workspaces)
    ? session.workspaces.find(row => row?.accountId === account.accountId)
    : null;
  return {
    name: label(session?.displayName),
    email: loginEmail(session, signedIn, summary?.workspaceRouting, account),
    plan: plans.has(signedIn?.planType) ? signedIn.planType : null,
    workspace: label(signedIn?.workspaceName) ?? label(workspace?.name),
    limits: limitsFor(usage),
  };
}
