// Only the gateway can establish pending requests. Never infer them from prose.
const notices = new Map([
  ['clarify', '请在 Hermes 中回答问题。'],
  ['approval', '请在 Hermes 中处理审批。'],
  ['mixed', '请在 Hermes 中回答问题并处理审批。'],
  ['unknown', '请在 Hermes 中核对待处理事项。']
])

export function hermesWaitKind(state) {
  if (state?.waiting !== true) return
  return notices.has(state.waitKind) ? state.waitKind : 'unknown'
}

export function hermesNotice(state) {
  return notices.get(hermesWaitKind(state)) ?? ''
}

export async function recoverHermesTarget(platform, target, catalog) {
  const seen = new Set()
  while (!platform.dead && !platform.rows.has(target) && platform.cursor && seen.size < 3) {
    const cursor = platform.cursor
    seen.add(cursor)
    let page
    try {
      page = await platform.client.request('catalog', { cursor })
    } catch {
      // Keep the last successful page and cursor for manual loading.
      return
    }
    if (platform.dead || !Array.isArray(page?.rows) || page.rows.some(row => !row)) return
    catalog(platform, page, true)
    if (seen.has(platform.cursor)) return
  }
}

export function rememberDesktopActivity(platform, id, state) {
  const { revision, running, phase, tools } = state
  if (typeof running !== 'boolean' || !Number.isSafeInteger(revision) ||
      revision < (platform.activity.get(id)?.revision ?? 0)) return
  const waitKind = platform.name === 'hermes' ? hermesWaitKind(state) : undefined
  platform.activity.set(id, { revision, running, phase, tools, waitKind })
}

// Keep only the token and its session binding between detail requests.
export function projectHermesQuestion(platform, id, view, question, direct) {
  const session = platform.sessions.get(id)
  if (!session) return
  const row = platform.rows.get(id)
  const activity = platform.activity.get(id)
  if (!row || row.channel || activity?.waitKind !== 'clarify' ||
      activity.revision !== view.revision || hermesWaitKind(view) !== 'clarify' ||
      typeof question?.id !== 'string' || !question.id.trim() ||
      typeof question.text !== 'string' || !question.text.trim() ||
      !Array.isArray(question.choices) || !question.choices.every(choice => typeof choice === 'string' && choice.trim())) {
    session.question = undefined
    return
  }
  if (!direct) {
    if (session.question?.id !== question.id) session.question = undefined
    return
  }
  session.question = { id: question.id, sid: row.sessionId, revision: view.revision }
  view.question = { id: question.id, text: question.text, choices: [...question.choices] }
}

export function validHermesAnswer(data) {
  return typeof data.epoch === 'string' && typeof data.questionId === 'string' && !!data.questionId.trim() &&
    typeof data.answer === 'string' && !!data.answer.trim() && data.answer.length <= 16384 &&
    data.answer.isWellFormed() && !data.answer.includes('\0') &&
    Object.keys(data).every(key => ['action', 'epoch', 'questionId', 'answer'].includes(key))
}

export async function answerHermesQuestion(slot, id, data, access) {
  const { epoch, questionId, answer } = data
  const platform = slot.p
  const session = platform.sessions.get(id)
  const row = platform.rows.get(id)
  const current = () => {
    const activity = platform.activity.get(id)
    const question = session?.question
    return !platform.dead && !slot.retiring && slot.p === platform && platform.epoch === epoch &&
      platform.sessions.get(id) === session && platform.rows.get(id) === row && row && !row.channel &&
      question?.id === questionId && question.sid === row.sessionId &&
      activity?.waitKind === 'clarify' && activity.revision === question.revision &&
      session.answeredQuestionId !== questionId
  }
  const notSent = () => {
    if (session?.question?.id === questionId && session.answeredQuestionId !== questionId &&
        platform.epoch === epoch && platform.activity.get(id)?.waitKind === 'clarify' && !platform.dead) {
      session.refresh = true
      return { answerStatus: 'busy' }
    }
    return { answerStatus: 'stale' }
  }
  if (!current()) return notSent()
  await access.authorize()
  if (!current()) return notSent()

  // A lost receipt can follow a successful submission. Never replay the same token.
  session.answeredQuestionId = questionId
  session.version = (session.version ?? 0) + 1
  session.refresh = true
  try {
    const result = await platform.client.request('answer', { sid: row.sessionId, questionId, answer })
    if (['resolved', 'already_resolved', 'stale'].includes(result?.answerStatus))
      return { answerStatus: result.answerStatus }
  } catch {
    // Read back the gateway state on the next detail request.
  }
  return { answerStatus: 'unknown' }
}

const validSteerId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)

export function validHermesSteer(data) {
  return typeof data.epoch === 'string' && !!data.epoch &&
    typeof data.runId === 'string' && !!data.runId && validSteerId(data.steerId) &&
    typeof data.text === 'string' && !!data.text.trim() && data.text.length <= 16384 &&
    data.text.isWellFormed() && !data.text.includes('\0') &&
    Object.keys(data).every(key => ['action', 'epoch', 'runId', 'steerId', 'text'].includes(key))
}

function canSteer(platform, id, state) {
  const session = platform.sessions.get(id)
  const row = platform.rows.get(id)
  const activity = platform.activity.get(id)
  return platform.name === 'hermes' && platform.desktop && !platform.dead &&
    row && !row.channel && !state.channel && !state.conflict && !state.refusal && !state.unchanged &&
    state.sessionId === row.sessionId &&
    state.canonicalSessionId === session.canonical &&
    session.run && session.runId && session.admission && state.admission === session.admission &&
    !session.cancelling && !session.unknown && session.uncertainSteer !== session.admission &&
    state.running === true && state.owned === true && state.unconfirmed === false &&
    state.waiting === false && !state.waitKind && !state.stop && !state.question && validSteerId(state.steerId) &&
    Number.isSafeInteger(state.revision) && state.revision >= session.revision &&
    activity?.running && !activity.waitKind && activity.revision <= state.revision
}

// Bind the gateway's single-use ticket to the exact browser view, including aliases.
export function projectHermesSteer(platform, id, view, state, direct) {
  const session = platform.sessions.get(id)
  session.steer = undefined
  if (!direct || !canSteer(platform, id, state) || session.usedSteer === state.steerId) return
  session.steer = { id, sid: state.sessionId, token: state.steerId, runId: session.runId,
    admission: session.admission }
  view.steerId = state.steerId
}

export async function steerHermes(slot, id, data, access) {
  const platform = slot.p
  const session = platform.sessions.get(id)
  const ticket = session?.steer
  const { epoch, runId, steerId, text } = data
  if (platform.epoch !== epoch || !session || session.runId !== runId) return { steerStatus: 'stale' }
  if (session.uncertainSteer && session.uncertainSteer === session.admission)
    return { steerStatus: 'unknown' }
  if (ticket?.id !== id || ticket.runId !== runId || ticket.token !== steerId)
    return { steerStatus: 'stale' }

  const current = () => !platform.dead && !slot.retiring && slot.p === platform &&
    platform.sessions.get(id) === session && session.steer === ticket &&
    !session.refresh && !session.cancelling && session.runId === runId && session.admission === ticket.admission &&
    platform.rows.get(id)?.sessionId === ticket.sid && !platform.rows.get(id).channel
  const stale = () => {
    session.refresh = true
    session.steer = undefined
    return { steerStatus: 'stale' }
  }
  if (!current()) return stale()
  // Invalidate a concurrent background read before checking the latest gateway view.
  session.version = (session.version ?? 0) + 1
  await access.authorize()
  if (!current()) return stale()
  let latest
  try {
    latest = await platform.client.request('read', { sid: ticket.sid })
  } catch {
    return stale()
  }
  if (!current() || latest?.steerId !== steerId || !canSteer(platform, id, latest)) return stale()
  await access.authorize()
  if (!current() || !canSteer(platform, id, latest)) return stale()

  session.refresh = true
  session.steer = undefined
  session.usedSteer = steerId
  slot.steering = steerId
  try {
    const result = await platform.client.request('steer', { sid: ticket.sid, expected: ticket.admission, steerId, text })
    if (['accepted', 'rejected', 'stale', 'busy', 'voice_stopped'].includes(result?.steerStatus))
      return { steerStatus: result.steerStatus }
  } catch (error) {
    if (error?.dispatched === false) return { steerStatus: 'rejected' }
  } finally {
    slot.steering = undefined
  }
  // Only a different admission can clear uncertainty. Keep the original stop and reply tracking.
  session.uncertainSteer = ticket.admission
  return { steerStatus: 'unknown' }
}
