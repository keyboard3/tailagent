import { isUtf8 } from 'node:buffer';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import MarkdownIt from 'markdown-it';
import { windowsLinks } from './markdown-windows.mjs';
import { windowsPath } from './windows-files.mjs';
import { readPreviewFile } from './local-image.mjs';
import { imageType } from './images.mjs';

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(windowsLinks);
markdown.validateLink = () => true;
const windows = process.platform === 'win32';
const types = {
  markdown: 'md markdown mdown',
  text: 'txt log csv tsv',
  json: 'json jsonl',
  code: 'js jsx ts tsx mjs cjs vue css html xml py rb go rs java kt swift c cpp h hpp cs sh bash zsh sql yaml yml toml diff patch',
  image: 'png jpeg jpg gif webp',
  pdf: 'pdf'
};

function normalizePath(value, cwd) {
  if (typeof value !== 'string' || !value || value.length > 4096 || !value.isWellFormed() ||
      /[\x00-\x1f\x7f]/.test(value) || /^[\\/]{2}/.test(value)) throw new Error();
  value = value.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/i, '');
  if (value.startsWith('~/')) value = resolve(homedir(), value.slice(2));
  if (windows) {
    if (/^[\\/]/.test(value)) throw new Error();
    value = windowsPath(value, true);
  }
  else if (value.includes('\\') || value.includes(':')) throw new Error();
  if (!isAbsolute(value) && !isAbsolute(cwd ?? '')) throw new Error();
  const file = resolve(cwd ?? '', value);
  return windows ? windowsPath(file) : file;
}

function linked(answers, file, cwd) {
  return answers.some(text => typeof text === 'string' && markdown.parse(text, {}).some(token =>
    token.children?.some(child => {
      if (child.type !== 'link_open' || child.markup === 'linkify') return false;
      try {
        return normalizePath(decodeURIComponent(child.attrGet('href')), cwd) === file;
      } catch {
        return false;
      }
    })
  ));
}

export async function filePreview({ path, confirmed, cwd, access, answers }) {
  const file = normalizePath(path, cwd);
  if (!linked(answers, file, cwd)) throw new Error();
  return readLinkedFile(file, { path, confirmed, cwd, access });
}

async function readLinkedFile(file, { path, confirmed, cwd, access }) {
  if (confirmed !== undefined && typeof confirmed !== 'boolean') throw new Error();
  if (confirmed && path !== file) throw new Error();
  const extension = extname(file).slice(1).toLowerCase();
  const kind = Object.keys(types).find(key => types[key].split(' ').includes(extension));
  if (!kind) throw new Error();

  const inside = isAbsolute(cwd ?? '') && relative(cwd, file);
  const workspace = inside && !isAbsolute(inside) && inside !== '..' && !inside.startsWith('..' + sep);
  if (!confirmed && access !== 'danger-full-access' && !(access === 'workspace-write' && workspace)) {
    return { confirm: true, path: file };
  }

  const bytes = await readPreviewFile(file);
  let mime = 'text/plain; charset=utf-8';
  if (bytes.length > 8 * 1024 * 1024) throw new Error();
  if (kind === 'image') {
    mime = imageType(bytes);
    if (!mime || mime !== 'image/' + (extension === 'jpg' ? 'jpeg' : extension)) throw new Error();
  } else if (kind === 'pdf') {
    if (bytes.toString('ascii', 0, 5) !== '%PDF-') throw new Error();
    mime = 'application/pdf';
  } else if (bytes.length > 2 * 1024 * 1024 || !isUtf8(bytes) || bytes.includes(0)) {
    throw new Error();
  }
  return { name: basename(file), kind, mime, data: bytes.toString('base64') };
}

export async function codexPreview(data, thread, page, access) {
  if (!thread || thread.id !== data.threadId || thread.ephemeral || thread.attachedToThreadId != null) throw new Error();
  const file = normalizePath(data.path, thread.cwd);
  let cursor;
  for (let i = 0; i < 40; i++) {
    const result = await page(cursor);
    const answers = result.data.flatMap(turn => turn.items.filter(item => item.type === 'agentMessage').map(item => item.text));
    if (linked(answers, file, thread.cwd)) {
      return readLinkedFile(file, { path: data.path, confirmed: data.confirmed, cwd: thread.cwd, access });
    }
    if (!result.nextCursor || cursor === result.nextCursor) break;
    cursor = result.nextCursor;
  }
  throw new Error();
}
