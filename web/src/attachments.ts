const mib = 1024 * 1024
const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif']
const fileExtensions = [
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'markdown', 'rst', 'tex',
  'csv', 'tsv', 'log', 'json', 'jsonl', 'yaml', 'yml', 'xml', 'toml', 'ini', 'cfg', 'conf',
  'properties', 'html', 'css', 'scss', 'sass', 'less', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx',
  'mts', 'cts', 'vue', 'svelte', 'astro', 'py', 'pyi', 'go', 'rs', 'java', 'kt', 'kts', 'c',
  'h', 'cc', 'cpp', 'cxx', 'hpp', 'cs', 'swift', 'rb', 'php', 'lua', 'pl', 'scala', 'dart',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'graphql', 'gql', 'proto', 'diff', 'patch', 'zip',
]
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const heifTypes = new Set(['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'])
const filenamePattern = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N} ._()-]*$/u
const ignoredCharacters = /\p{Default_Ignorable_Code_Point}/gu
const filenameBytes = 180
const encoder = new TextEncoder()
export const attachmentLimit = 6
export const attachmentsMaxBytes = 20 * mib
export const filePickerAccept = [...imageExtensions, ...fileExtensions].map(ext => '.' + ext).join(',')

function extension(file: File) {
  const name = file.name.replace(ignoredCharacters, '').trim()
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function isClipboardImage(file: File) {
  return file.type.startsWith('image/') || imageExtensions.includes(extension(file))
}

function withSupportedName(file: File) {
  const { name } = file
  const visible = name.replace(ignoredCharacters, '').trim()
  if (name === visible && filenamePattern.test(name) && encoder.encode(name).length <= filenameBytes) {
    return file
  }
  const dot = visible.lastIndexOf('.')
  const suffix = visible.slice(dot)
  let stem = visible.slice(0, dot).replace(/[^\p{L}\p{M}\p{N} ._()-]+/gu, '_').trim()
  if (!/^[\p{L}\p{N}_]/u.test(stem)) stem = '附件' + stem
  let bytes = encoder.encode(suffix).length
  let allowedStem = ''
  for (const character of stem) {
    bytes += encoder.encode(character).length
    if (bytes > filenameBytes) break
    allowedStem += character
  }
  return new File([file], allowedStem + suffix, { type: file.type, lastModified: file.lastModified })
}

async function heifToJpeg(file: File) {
  let image: ImageBitmap | undefined
  try {
    image = await createImageBitmap(file)
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error()
    context.drawImage(image, 0, 0)
    const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .9))
    if (jpeg?.type !== 'image/jpeg') throw new Error()
    return new File([jpeg], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: jpeg.type })
  } catch {
    throw new Error('此浏览器无法转换 HEIC/HEIF，请改选 JPEG 或 PNG。')
  } finally {
    image?.close()
  }
}

export async function prepareAttachment(file: File, imagesOnly: boolean) {
  const ext = extension(file)
  const heif = ext === 'heic' || ext === 'heif' || heifTypes.has(file.type)
  const image = heif || (imageExtensions.includes(ext) && (!file.type || file.type === 'application/octet-stream' || imageTypes.has(file.type)))
  if (!image && (imagesOnly || !fileExtensions.includes(ext))) {
    throw new Error(imagesOnly ? '请选择 PNG、JPEG、GIF、WebP 或 HEIC/HEIF 图片。' : '此文件格式暂不支持。')
  }
  if (!file.size) throw new Error('附件为空。')
  const limit = image ? 8 : 16
  if (file.size > limit * mib) throw new Error(`单个${image ? '图片' : '文件'}最多 ${limit} MiB。`)
  const prepared = heif ? await heifToJpeg(file) : file
  if (prepared.size > limit * mib) throw new Error(`转换后的图片超过 ${limit} MiB。`)
  if (image && !heif) {
    try {
      const decoded = await createImageBitmap(prepared)
      decoded.close()
    } catch {
      throw new Error('图片无法解码，请另选一张图片。')
    }
  }
  const named = withSupportedName(prepared)
  return { file: named, image, renamed: named.name !== prepared.name }
}
