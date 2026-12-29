import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {createReleaseSource} from '../src/release-source.mjs'

const sha = '1'.repeat(40)
const otherSha = '2'.repeat(40)
const remote = 'https://github.com/keyboard3/tailagent.git'
const branch = 'refs/heads/main'
const checkout = {
  'package.json': '{"name":"relay","dependencies":{"ws":"1"}}',
  'package-lock.json': '{"lockfileVersion":3}',
  'tsconfig.json': '{}',
  'vite.config.mjs': 'export default {}',
  'web/index.html': '<html lang="zh-CN"></html>',
  'src/main.mjs': 'export {}',
  'src/install-root.mjs': 'export {}',
  'src/maintenance.mjs': 'export {}',
  'test/maintenance.test.mjs': 'export {}',
  'src/supervisor.mjs': 'export {}',
  'src/web-child.mjs': 'export {}',
  'test/owner-devices.test.mjs': 'export {}',
  'test/supervisor.test.mjs': 'export {}'
}
const bundles = {
  'dist/index.html': '<html lang="zh-CN"><script src="/assets/index-1234.js"></script><link href="/assets/index-1234.css"></html>',
  'dist/assets/index-1234.js': 'export {}',
  'dist/assets/index-1234.css': 'body {}'
}
const publicError = message => ({message, publicMessage: message})

async function populate(root, files) {
  for (const [path, content] of Object.entries(files)) {
    if (content === undefined) continue
    const target = join(root, path)
    await mkdir(dirname(target), {recursive: true})
    await writeFile(target, content)
  }
}

async function fixture(t, options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'relay-release-test-')))
  t.after(() => rm(root, {force: true, recursive: true, maxRetries: 3}))
  const rootHtml = options.rootHtml ?? '<html data-companion lang="zh-CN">original</html>'
  await populate(root, {
    'package.json': checkout['package.json'],
    'package-lock.json': `${checkout['package-lock.json']}\r\n`,
    'node_modules/vue-tsc/bin/vue-tsc.js': 'tool',
    'node_modules/vite/bin/vite.js': 'tool',
    'dist/index.html': rootHtml,
    '.local/user-state': 'untouched'
  })
  const releases = join(root, '.tailagent-releases')
  const target = join(releases, sha)
  const base = {...checkout, 'package-lock.json': `${checkout['package-lock.json']}\n`, ...options.source}
  const calls = []
  const source = createReleaseSource({
    root,
    env: {PATH: process.env.PATH, ...options.env},
    async run(file, args, settings) {
      const argsForCommand = [...args]
      while (argsForCommand[0] === '-c') argsForCommand.splice(0, 2)
      const [gitAction] = argsForCommand
      const action = file === 'git' ? gitAction :
        args[0] === '--test' ? 'test' : args[1] === 'build' ? 'build' : 'typecheck'
      calls.push({file, args, argsForCommand, action, ...settings})
      if (action === options.fail) throw new Error('private stderr at secret location')
      if (action === 'config') {
        if (options.gitProxy !== undefined) return {stdout: options.gitProxy + '\n'}
        throw Object.assign(new Error('Git proxy is unset'), {code: 1})
      }
      if (action === 'ls-remote') return {stdout: options.advertisement ?? `${sha}\t${branch}\r\n`}
      if (action === 'rev-parse') return {stdout: `${options.fetched ?? sha}\n`}
      if (action === 'ls-tree') return {stdout: options.tree ?? Object.keys(base)
        .filter(path => base[path] !== undefined)
        .map(path => `100644 blob ${sha}\t${path}\0`).join('')}
      if (action === 'init') await mkdir(join(settings.cwd, '.git'))
      if (action === 'checkout') await populate(settings.cwd, base)
      if (action === 'build') await populate(settings.cwd, {...bundles, ...options.bundles})
      if (action === 'test') {
        await assert.rejects(readFile(join(target, '.tailagent-revision')), {code: 'ENOENT'})
        assert.equal(await readFile(join(root, 'dist/index.html'), 'utf8'), rootHtml)
      }
      return {stdout: ''}
    }
  })
  return {root, releases, target, source, calls, rootHtml}
}

test('checks only the fixed main ref with isolated Git and an explicit loopback proxy', async t => {
  const {source, calls, root} = await fixture(t, {env: {
    TAILAGENT_GIT_PROXY: 'http://127.0.0.1:7897', HTTPS_PROXY: 'http://external:3128',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.sslVerify', GIT_CONFIG_VALUE_0: 'false',
    GIT_SSL_NO_VERIFY: '1', GIT_CONFIG_GLOBAL: 'C:/injected', GIT_DIR: 'C:/elsewhere',
    NODE_OPTIONS: '--require injected'
  }})
  assert.equal(await source.check(), sha)
  assert.deepEqual(calls[0].args, ['config', '--no-includes', '--get-urlmatch', 'http.proxy', remote])
  assert.equal(calls[0].cwd, root)
  const query = calls[1]
  assert.notEqual(query.cwd, root)
  assert.deepEqual(query.argsForCommand, ['ls-remote', '--exit-code', '--refs', '--', remote, branch])
  for (const option of ['http.sslVerify=true', 'http.followRedirects=false', 'credential.helper=',
    'protocol.allow=never', 'protocol.https.allow=always', 'http.proxy=http://127.0.0.1:7897']) {
    assert.ok(query.args.includes(option), option)
  }
  assert.equal(query.env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(query.env.GIT_CONFIG_NOSYSTEM, '1')
  assert.notEqual(query.env.GIT_CONFIG_GLOBAL, 'C:/injected')
  for (const name of ['HTTPS_PROXY', 'GIT_DIR', 'GIT_CONFIG_COUNT', 'GIT_SSL_NO_VERIFY', 'NODE_OPTIONS']) {
    assert.equal(query.env[name], undefined, name)
  }
  await assert.rejects(readdir(query.cwd), {code: 'ENOENT'})
})

test('uses the configured Git proxy ahead of the environment fallback and honors a direct connection', async t => {
  for (const [gitProxy, expected] of [
    ['http://[::1]:2080/', 'http://[::1]:2080'],
    ['', '']
  ]) {
    const {source, calls} = await fixture(t, {gitProxy, env: {TAILAGENT_GIT_PROXY: 'http://127.0.0.1:7897'}})
    await source.check()
    assert.ok(calls[1].args.includes(`http.proxy=${expected}`))
  }
})

test('rejects off-host proxies, ambiguous references and outputs containing extra lines', async t => {
  for (const value of ['https://127.0.0.1:7897', 'http://example.com:7897', 'http://127.0.0.1:7897/foo',
    'http://user@127.0.0.1:7897', 'http://127.0.0.1:7897\n']) {
    const {source, calls} = await fixture(t, {env: {TAILAGENT_GIT_PROXY: value}})
    await assert.rejects(source.check(), publicError('更新代理设置无效，请使用本机 HTTP 代理地址。'))
    assert.deepEqual(calls.map(call => call.action), ['config'])
  }
  for (const advertisement of [`${sha}\trefs/heads/dev\n`, `${sha}\t${branch}\n\n`,
    `${sha}\t${branch}\n${otherSha}\t${branch}\n`, `${'A'.repeat(40)}\t${branch}\n`]) {
    const {source} = await fixture(t, {advertisement})
    await assert.rejects(source.check(), publicError('GitHub 未返回有效的主分支版本。'))
  }
})

test('stages a validated release without changing the running files or shared state', async t => {
  const {source, calls, root, releases, target, rootHtml} = await fixture(t)
  await source.prepare(sha)
  assert.deepEqual(await readdir(releases), [sha])
  assert.equal(await readFile(join(target, '.tailagent-revision'), 'utf8'), `${sha}\n`)
  assert.match(await readFile(join(target, 'dist/index.html'), 'utf8'), /^<html data-companion lang="zh-CN">/)
  assert.equal(await readFile(join(root, 'dist/index.html'), 'utf8'), rootHtml)
  assert.equal(await readFile(join(root, '.local/user-state'), 'utf8'), 'untouched')
  await assert.rejects(readdir(join(target, '.git')), {code: 'ENOENT'})
  assert.deepEqual(calls.map(call => call.action), [
    'config', 'init', 'fetch', 'rev-parse', 'ls-tree', 'checkout', 'typecheck', 'build', 'test'
  ])
  const install = calls.slice(1)
  assert.ok(install.every(call => call.cwd.startsWith(join(releases, '.stage-'))))
  assert.equal(new Set(install.map(call => call.cwd)).size, 1)
  assert.deepEqual(install[1].argsForCommand, [
    'fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
    '--', remote, `${branch}:refs/heads/release-main`
  ])
  assert.deepEqual(install[5].args, [join(root, 'node_modules/vue-tsc/bin/vue-tsc.js'), '--noEmit'])
  assert.deepEqual(install[6].args, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--configLoader', 'native'])
  assert.equal(install[6].file, process.execPath)
  assert.deepEqual(install[7].args, ['--test', 'test/owner-devices.test.mjs', 'test/supervisor.test.mjs', 'test/maintenance.test.mjs'])
  await source.prepare(sha)
  assert.equal(calls.length, 9)
})

test('preserves an actual companion attribute and ignores its spelling inside another HTML attribute', async t => {
  const {source, target} = await fixture(t, {rootHtml: '<html aria-label="has data-companion here">live</html>'})
  await source.prepare(sha)
  assert.doesNotMatch(await readFile(join(target, 'dist/index.html'), 'utf8'), /data-companion/)
})

test('rejects invalid revisions before creating update directories or executing any command', async t => {
  const {source, calls, releases} = await fixture(t)
  for (const revision of ['../elsewhere', sha + '\n', 'A'.repeat(40), sha.slice(0, -1), null]) {
    await assert.rejects(source.prepare(revision), publicError('更新版本编号无效。'))
  }
  assert.deepEqual(calls, [])
  await assert.rejects(readdir(releases), {code: 'ENOENT'})
})

test('an advanced main branch, unsafe Git tree, dependency change or build failure cannot publish', async t => {
  for (const [options, message, lastAction] of [
    [{fetched: otherSha}, '主分支版本已变化，请重新检查更新。', 'rev-parse'],
    [{tree: `120000 blob ${sha}\tx\0`}, '更新包含不受支持的文件。', 'ls-tree'],
    [{tree: `160000 commit ${sha}\tx\0`}, '更新包含不受支持的文件。', 'ls-tree'],
    [{tree: `100644 blob ${sha}\t.local/user-state\0`}, '更新包含不受支持的文件。', 'ls-tree'],
    [{tree: `100644 blob ${sha}\tweb/a:secret\0`}, '更新包含不受支持的文件。', 'ls-tree'],
    [{source: {'package-lock.json': '{"lockfileVersion":2}'}}, '更新的依赖与当前安装不一致，请手动安装此版本。', 'checkout'],
    [{source: {'package.json': '{"dependencies":{"ws":"2"}}'}}, '更新的依赖与当前安装不一致，请手动安装此版本。', 'checkout'],
    [{fail: 'typecheck'}, '更新构建失败。', 'typecheck'],
    [{fail: 'build'}, '更新构建失败。', 'build'],
    [{bundles: {'dist/assets/index-1234.js': undefined}}, '更新的网页产物不完整。', 'build'],
    [{fail: 'test'}, '更新验证失败。', 'test']
  ]) {
    const {source, releases, calls} = await fixture(t, options)
    await assert.rejects(source.prepare(sha), publicError(message))
    assert.deepEqual(await readdir(releases), [])
    assert.equal(calls.at(-1).action, lastAction)
  }
})

test('a linked update directory or existing candidate cannot redirect installation', async t => {
  const outside = await mkdtemp(join(tmpdir(), 'relay-release-outside-'))
  t.after(() => rm(outside, {force: true, recursive: true, maxRetries: 3}))
  const linked = await fixture(t)
  await symlink(outside, linked.releases, 'junction')
  try {
    await assert.rejects(linked.source.prepare(sha), publicError('无法准备更新目录。'))
    assert.deepEqual(linked.calls, [])
    const candidate = await fixture(t)
    await mkdir(candidate.releases)
    await symlink(outside, candidate.target, 'junction')
    try {
      await assert.rejects(candidate.source.prepare(sha), publicError('无法准备更新目录。'))
      assert.deepEqual(candidate.calls, [])
      assert.deepEqual(await readdir(outside), [])
    } finally {
      await unlink(candidate.target)
    }
  } finally {
    await unlink(linked.releases)
  }
})
