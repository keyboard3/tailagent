import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { markdownSources } from '../src/images.mjs'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../scripts/export-preview.mjs', import.meta.url))

test('preview export is thread-scoped, repeatable and preserves earlier screenshots', async t => {
  const root = await mkdtemp(join(tmpdir(), 'preview-export-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.local'))
  const thread = randomUUID()
  const folder = join(root, '.local', 'previews', thread)
  const file = join(root, '示例 #1.png')
  const source = file.split(sep).join('/')
  const png = await readFile(new URL('../web/public/icon-180.png', import.meta.url))
  const invoke = async (id = thread) => {
    const { stdout } = await run(process.execPath, [script, '--root', root, file], {
      env: { ...process.env, CODEX_THREAD_ID: id },
    })
    return markdownSources(stdout, { preserveSource: true })[0].decoded
  }
  await writeFile(file, png)
  await assert.rejects(invoke('../invalid'), /CODEX_THREAD_ID/)
  assert.equal(await invoke(thread.toUpperCase()), source)
  assert.equal(await invoke(), source)
  const name = createHash('sha256').update(source).digest('hex') + '.png'
  assert.deepEqual(await readdir(folder), [name])
  const changed = Buffer.concat([png, Buffer.from('updated')])
  await writeFile(file, changed)
  const next = await invoke()
  assert.ok(next.startsWith(folder.split(sep).join('/') + '/'))
  assert.deepEqual(await readFile(next), changed)
  assert.deepEqual(await readFile(join(folder, name)), png)
  await writeFile(file, 'not an image')
  await assert.rejects(invoke(), /图片格式/)
  assert.equal((await readdir(folder)).length, 2)
})
