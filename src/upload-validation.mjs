import {extname} from 'node:path';

const MiB = 1024 ** 2;
const namePattern = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N} ._()-]*$/u;
const ignoredCharacters = /\p{Default_Ignorable_Code_Point}/u;
const documentExtensions = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'markdown', 'rst', 'tex',
  'csv', 'tsv', 'log', 'json', 'jsonl', 'yaml', 'yml', 'xml', 'toml', 'ini', 'cfg', 'conf',
  'properties', 'html', 'css', 'scss', 'sass', 'less', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx',
  'mts', 'cts', 'vue', 'svelte', 'astro', 'py', 'pyi', 'go', 'rs', 'java', 'kt', 'kts', 'c',
  'h', 'cc', 'cpp', 'cxx', 'hpp', 'cs', 'swift', 'rb', 'php', 'lua', 'pl', 'scala', 'dart',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'graphql', 'gql', 'proto', 'diff', 'patch', 'zip'
]);
const imageExtensions = new Map([
  ['png', 'png'], ['jpg', 'jpeg'], ['jpeg', 'jpeg'], ['gif', 'gif'], ['webp', 'webp']
]);
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export class UploadError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function describeFiles(files) {
  if (!Array.isArray(files)) throw new UploadError(400, '附件格式无效。');
  if (files.length > 6) throw new UploadError(413, '每条消息最多可添加 6 个附件。');
  let total = 0;
  return Array.from(files, (file, index) => {
    if (!(file instanceof File) || !Number.isSafeInteger(file.size) || file.size < 0) {
      throw new UploadError(400, '附件格式无效。');
    }
    const { name, size } = file;
    if (name !== name.trim() || Buffer.byteLength(name) > 180 ||
        !namePattern.test(name) || ignoredCharacters.test(name)) {
      throw new UploadError(400, '附件名称含有不支持的字符或过长。');
    }
    const suffix = extname(name);
    const extension = suffix.slice(1).toLowerCase();
    const format = imageExtensions.get(extension);
    if (!format && !documentExtensions.has(extension)) {
      throw new UploadError(415, '不支持此附件类型。');
    }
    if (!size) throw new UploadError(400, '不能发送空附件。');
    if (size > (format ? 8 : 16) * MiB) {
      throw new UploadError(413, format ? '单张图片最多 8 MiB。' : '单个文件最多 16 MiB。');
    }
    total += size;
    if (total > 20 * MiB) throw new UploadError(413, '每条消息的附件合计最多 20 MiB。');
    const stem = name.slice(0, -suffix.length).replace(/[ ()]+/g, '_');
    return { file, name, size, format, filename: `${index + 1}-${stem}.${extension}` };
  });
}

export function validateFiles(files) {
  describeFiles(files);
}

function imageFormat(bytes) {
  if (bytes.subarray(0, 8).equals(pngSignature)) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  const gif = bytes.toString('latin1', 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'gif';
  if (bytes.length >= 16 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
      /^WEBPVP8[ LX]$/.test(bytes.toString('latin1', 8, 16))) return 'webp';
}

export async function fileContents(file, size, format) {
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length !== size) throw new UploadError(400, '附件内容无效。');
  if (imageFormat(bytes) !== format) throw new UploadError(415, '附件内容与图片扩展名不符。');
  return bytes;
}

// Read verified image bytes in memory when the platform accepts native media.
export async function nativeImage(file) {
  const [entry] = describeFiles([file]);
  if (!entry.format) return;
  const bytes = await fileContents(file, entry.size, entry.format);
  return {mime: 'image/' + entry.format, data: bytes.toString('base64')};
}
