import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { imageType, markdownSources } from '../src/images.mjs'
import { installationRoot } from '../src/install-root.mjs'

function runningRoot() {
  if (process.platform !== 'win32') return
  const query = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $task = Get-ScheduledTask -TaskName ("TailAgent - " + $sid) -ErrorAction SilentlyContinue
    if (!$task) { $task = Get-ScheduledTask -TaskName ("MobiDesk Relay - " + $sid) }
    if ($task.State -eq 'Running') { $task.Actions.WorkingDirectory }
  `
  try {
    return execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', query],
      { encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch { return }
}

async function directory(path, create = false) {
  if (create) {
    try { await mkdir(path, { mode: 0o700 }) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  if (!(await lstat(path)).isDirectory()) throw Error('预览目录无效：' + path)
}

async function exportPreview(file, folder) {
  const source = resolve(file).split(sep).join('/')
  const stat = await lstat(source)
  if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 8 * 1024 * 1024)
    throw Error('需要不超过 8 MiB 的普通图片文件：' + file)
  const bytes = await readFile(source)
  const ext = extname(source).toLowerCase()
  const mime = imageType(bytes)
  if (!mime || mime !== 'image/' + (ext === '.jpg' ? 'jpeg' : ext.slice(1)) || bytes.length !== stat.size)
    throw Error('图片格式与扩展名不符或读取时文件已变化：' + file)
  // Match assistantPictures' lookup for existing Markdown links. Never replace a previous export.
  const digest = value => createHash('sha256').update(value).digest('hex')
  let target = join(folder, digest(source) + ext)
  let reference = source
  for (;;) {
    try { await writeFile(target, bytes, { flag: 'wx', mode: 0o600 }) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    const saved = await lstat(target)
    if (!saved.isFile() || saved.nlink !== 1) throw Error('预览文件无效：' + target)
    if (saved.size === bytes.length && (await readFile(target)).equals(bytes)) break
    if (reference !== source) throw Error('预览副本校验失败：' + target)
    target = join(folder, digest(bytes) + ext)
    reference = target.split(sep).join('/')
  }
  const label = basename(file, ext).replace(/[\[\]\\\r\n]/g, ' ')
  const url = reference.replaceAll('%', '%25').replaceAll('#', '%23').replaceAll('?', '%3F')
  const markdown = '![' + label + '](<' + url + '>)'
  if (markdownSources(markdown, { preserveSource: true })[0]?.decoded !== reference)
    throw Error('无法生成预览链接，请简化图片文件名。')
  return markdown
}

async function main() {
  const { values, positionals } = parseArgs({ options: { root: { type: 'string' } }, allowPositionals: true })
  if (!positionals.length || positionals.length > 8) throw Error('用法：node scripts/export-preview.mjs [--root 安装目录] 图片路径…（1 到 8 张）')
  const thread = process.env.CODEX_THREAD_ID?.toLowerCase()
  if (!thread || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(thread))
    throw Error('缺少有效的当前会话 CODEX_THREAD_ID。')
  const configured = values.root ?? runningRoot()
  if (!configured || !isAbsolute(configured) || /[\r\n]/.test(configured))
    throw Error('未找到唯一的执行主机安装目录，请指定 --root 绝对路径。')
  const root = installationRoot(resolve(configured))
  await directory(root)
  const local = join(root, '.local')
  await directory(local)
  const previews = join(local, 'previews')
  await directory(previews, true)
  const folder = join(previews, thread)
  await directory(folder, true)
  for (const file of positionals) console.log(await exportPreview(file, folder))
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
