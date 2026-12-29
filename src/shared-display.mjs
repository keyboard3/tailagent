import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, normalize } from 'node:path';

function compact(value, limit) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (text.length <= limit) return text;
  // Do not split emoji or combining sequences at the UTF-16 limit.
  let end = 0;
  for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    if (index + segment.length >= limit) break;
    end = index + segment.length;
  }
  return text.slice(0, end).trimEnd() + '…';
}

function xmlField(text, tag) {
  const start = text.indexOf('<' + tag + '>');
  if (start < 0) return '';
  const offset = start + tag.length + 2;
  const end = text.indexOf('</' + tag + '>', offset);
  if (end < 0) return '';
  const entities = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  return text.slice(offset, end).replace(/&(lt|gt|amp|quot|apos);/g, (_, key) => entities[key]).trim();
}

function previewText(value) {
  if (typeof value !== 'string') return '';
  let text = value.trim().replace(/\r\n?/g, '\n').replace(/^\[from: [^\]\n]+\](?:\n|$)/, '');
  // Keep sender details, delegated IDs and attachment paths out of list titles.
  if (text.startsWith('<codex_multi_user_message>')) text = xmlField(text, 'body');
  if (text.startsWith('<codex_delegation>')) text = xmlField(text, 'input');
  if (text.startsWith('<codex_delegation_content')) text = xmlField(text, 'task');
  const hasFiles = /^# Files (mentioned|pasted) by the user:/.test(text);
  const attachment = hasFiles && /^Image attachment: true$/m.test(text) ? '图片消息' : '文件附件';
  const request = text.split(/^## My request(?: for Codex)?:/m);
  if (request.length > 1) text = request.at(-1).trim();
  if (hasFiles && (request.length === 1 || !text)) return attachment;
  if (/^# (Context from my IDE setup|Response annotations|Selected text):/.test(text) ||
      /^<(?:page-comment-context|send_user_message_question_reply)>/.test(text)) return '';
  const [body, files] = text.split('[Codex Mobile 文件附件]', 2);
  return files !== undefined && !body.trim() ? '文件附件' : body;
}

export function sharedTitle(name, preview) {
  return compact(name, 240) || compact(previewText(preview), 60) || '未命名会话';
}

// 允许在锁屏和推送中出现的短标题。绝不回退到首条消息、路径或项目名。
export function notificationTitle(name) {
  if (typeof name !== 'string' || /[\/\\]|\bfile:|\b[\w.-]+@[\w.-]+\./iu.test(name)) return '';
  const title = compact(name.replace(/[\u202a-\u202e\u2066-\u2069]/gu, ''), 40);
  return title === '未命名会话' ? '' : title;
}

export function temporaryDirectory(cwd) {
  if (typeof cwd !== 'string' || !cwd) return false;
  const path = normalize(cwd);
  return path === normalize('/tmp') || path === normalize('/private/tmp') ||
    (['TailAgent Chats', 'MobiDesk Chats'].some(name => dirname(path) === join(homedir(), name)) && /^[\w-]{43}$/.test(basename(path)));
}

export function hashProjectKey(identity) {
  return createHash('sha256').update(identity).digest('base64url').slice(0, 22);
}
