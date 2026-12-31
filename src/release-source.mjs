import {execFile} from 'node:child_process'
import {
  lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile
} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {promisify} from 'node:util'

const execute = promisify(execFile)
const remote = 'https://github.com/keyboard3/tailagent.git'
const branch = 'refs/heads/main'
const fetchedBranch = 'refs/heads/release-main'
const revisionFile = '.tailagent-revision'
const smokeTests = ['test/owner-devices.test.mjs', 'test/supervisor.test.mjs', 'test/maintenance.test.mjs']
const requiredFiles = [
  'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.mjs', 'web/index.html',
  'src/main.mjs', 'src/web-child.mjs', 'src/supervisor.mjs', 'src/install-root.mjs', 'src/maintenance.mjs', ...smokeTests
]
const reservedRootEntries = new Set(['.tailagent-releases', '.mobidesk-releases', '.mobidesk-revision', revisionFile, '.local', 'dist', 'node_modules'])
const dependencyFields = [
  'dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta',
  'overrides', 'workspaces', 'bundleDependencies', 'bundledDependencies'
]
const operatingSystemVariables = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PROGRAMFILES',
  'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PROGRAMDATA', 'ALLUSERSPROFILE', 'LOCALAPPDATA',
  'APPDATA', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'USERPROFILE', 'XDG_CONFIG_HOME', 'TMP', 'TEMP', 'TMPDIR'
])
const messages = {
  revision: '更新版本编号无效。',
  proxy: '更新代理设置无效，请使用本机 HTTP 代理地址。',
  check: '无法检查更新，请检查 GitHub 连接后重试。',
  remote: 'GitHub 未返回有效的主分支版本。',
  fetch: '无法下载更新，请检查 GitHub 连接后重试。',
  changed: '主分支版本已变化，请重新检查更新。',
  files: '更新包含不受支持的文件。',
  dependencies: '更新的依赖与当前安装不一致，请手动安装此版本。',
  build: '更新构建失败。',
  tests: '更新验证失败。',
  assets: '更新的网页产物不完整。',
  install: '无法准备更新目录。'
}

class ReleaseError extends Error {
  constructor(message, cause) {
    super(message, {cause})
    this.publicMessage = message
  }
}

function isRevision(value) {
  return typeof value === 'string' && value.length === 40 && /^[a-f0-9]+$/.test(value)
}

function removeLineEnding(value) {
  return String(value ?? '').replace(/\r?\n$/, '')
}

function commandEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => operatingSystemVariables.has(name.toUpperCase())))
}

function privateEnvironment(env, directory) {
  const profileKeys = new Set([
    'APPDATA', 'LOCALAPPDATA', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'USERPROFILE',
    'XDG_CONFIG_HOME', 'TMP', 'TEMP', 'TMPDIR'
  ])
  const system = Object.fromEntries(Object.entries(env).filter(([name]) => !profileKeys.has(name.toUpperCase())))
  return {
    ...system, APPDATA: directory, LOCALAPPDATA: directory, HOME: directory, USERPROFILE: directory,
    XDG_CONFIG_HOME: directory, TMP: directory, TEMP: directory, TMPDIR: directory
  }
}

function loopbackProxy(value) {
  if (!value) return ''
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):([0-9]{1,5})\/?$/.exec(value)
  const port = Number(match?.[2])
  if (!match || match[0] !== value || port < 1 || port > 65535) throw new ReleaseError(messages.proxy)
  const hostname = match[1] === 'localhost' ? '127.0.0.1' : match[1]
  return `http://${hostname}:${port}`
}

async function fileStat(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

async function regularFile(path, message) {
  const stat = await fileStat(path)
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size === 0) throw new ReleaseError(message)
  return stat
}

function validateGitTree(stdout) {
  const entries = String(stdout ?? '').split('\0')
  if (entries.pop() !== '' || entries.length === 0) throw new ReleaseError(messages.files)
  for (const entry of entries) {
    const match = /^(?:100644|100755) blob [a-f0-9]{40}\t([^\0]+)$/.exec(entry)
    if (!match || match[0] !== entry) throw new ReleaseError(messages.files)
    const parts = match[1].split('/')
    if (reservedRootEntries.has(parts[0].toLowerCase()) || parts.some(part =>
      part === '' || part.toLowerCase() === '.git' || /[\\:\x00-\x1f<>|?*"]|[. ]$/.test(part) ||
      /^(?:aux|nul|con|prn|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )) throw new ReleaseError(messages.files)
  }
}

async function validateFiles(directory) {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      await validateFiles(path)
    } else if (!entry.isFile() || (await lstat(path)).nlink !== 1) {
      throw new ReleaseError(messages.files)
    }
  }
}

function openingHtml(html) {
  return /<html(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/i.exec(html)?.[0]
}

function companionAttribute(tag) {
  const attributes = (tag ?? '').slice(5).matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g)
  return [...attributes].some(attribute => attribute[1].toLowerCase() === 'data-companion')
}

async function existingCompanion(root) {
  const dist = join(root, 'dist')
  const stat = await fileStat(dist)
  if (!stat) return false
  if (!stat.isDirectory()) throw new ReleaseError(messages.assets)
  const index = join(dist, 'index.html')
  if (!await fileStat(index)) return false
  await regularFile(index, messages.assets)
  return companionAttribute(openingHtml(await readFile(index, 'utf8')))
}

async function validateAssets(directory, preserveCompanion = false) {
  const dist = join(directory, 'dist')
  if (!(await fileStat(dist))?.isDirectory()) throw new ReleaseError(messages.assets)
  const index = join(dist, 'index.html')
  await regularFile(index, messages.assets)
  const html = await readFile(index, 'utf8')
  const tag = openingHtml(html)
  if (!tag || !(await fileStat(join(dist, 'assets')))?.isDirectory()) throw new ReleaseError(messages.assets)
  const references = [...html.matchAll(/(?:src|href)=["'](\/assets\/index-[\w-]+\.(js|css))["']/g)]
  for (const extension of ['js', 'css']) {
    const asset = references.find(([, , actual]) => actual === extension)
    if (!asset) throw new ReleaseError(messages.assets)
    const stat = await regularFile(join(dist, asset[1].slice(1)), messages.assets)
    if (stat.size > 16 * 1024 ** 2) throw new ReleaseError(messages.assets)
  }
  if (preserveCompanion && !companionAttribute(tag)) {
    await writeFile(index, html.replace(tag, tag.replace(/<html/i, '$& data-companion')))
  }
}

async function validateSources(directory) {
  for (const name of ['.local', '.tailagent-releases', '.mobidesk-releases', 'node_modules']) {
    if (await fileStat(join(directory, name))) throw new ReleaseError(messages.files)
  }
  await validateFiles(directory)
  for (const file of requiredFiles) await regularFile(join(directory, file), messages.files)
}

async function matchingDependencies(root, directory) {
  const [currentLock, newLock, currentPackage, newPackage] = await Promise.all(
    [join(root, 'package-lock.json'), join(directory, 'package-lock.json'),
      join(root, 'package.json'), join(directory, 'package.json')].map(path => readFile(path, 'utf8'))
  )
  const before = JSON.parse(currentPackage)
  const after = JSON.parse(newPackage)
  if (currentLock.replaceAll('\r\n', '\n') !== newLock.replaceAll('\r\n', '\n') ||
      dependencyFields.some(field => JSON.stringify(before[field]) !== JSON.stringify(after[field]))) {
    throw new ReleaseError(messages.dependencies)
  }
}

async function preparedRelease(directory, sha) {
  const stat = await fileStat(directory)
  if (!stat) return false
  if (!stat.isDirectory()) throw new ReleaseError(messages.install)
  const marker = join(directory, revisionFile)
  await regularFile(marker, messages.install)
  if (await readFile(marker, 'utf8') !== `${sha}\n`) throw new ReleaseError(messages.install)
  await validateSources(directory)
  await validateAssets(directory)
  return true
}

export function createReleaseSource({root, run = execute, env = process.env}) {
  const installation = resolve(root)
  const systemEnv = commandEnvironment(env)

  function command(file, args, cwd, commandEnv, timeout) {
    return run(file, args, {
      cwd, env: commandEnv, timeout, maxBuffer: 16 * 1024 ** 2, windowsHide: true
    })
  }

  async function configuredProxy() {
    // Import just the Git proxy setting. Transport commands use their own configuration.
    try {
      const {stdout} = await command('git', [
        'config', '--no-includes', '--get-urlmatch', 'http.proxy', remote
      ], installation, {...systemEnv, GIT_TERMINAL_PROMPT: '0'}, 10_000)
      return loopbackProxy(removeLineEnding(stdout))
    } catch (error) {
      if (error.code !== 1) throw error
      return loopbackProxy(env.TAILAGENT_GIT_PROXY ?? env.MOBIDESK_GIT_PROXY)
    }
  }

  async function isolatedGit(directory, proxy) {
    const config = join(directory, 'empty-git-config')
    const hooks = join(directory, 'empty-git-hooks')
    await writeFile(config, '', {flag: 'wx'})
    await mkdir(hooks)
    const gitEnv = {
      ...privateEnvironment(systemEnv, directory), LC_ALL: 'C', GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1',
      GCM_INTERACTIVE: 'Never'
    }
    return (args, cwd, timeout) => command('git', [
      '-c', 'credential.helper=', '-c', 'http.sslVerify=true', '-c', 'http.followRedirects=false',
      ...(process.platform === 'win32' ? ['-c', 'http.sslBackend=schannel'] : []),
      '-c', `http.proxy=${proxy}`, '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
      '-c', `core.hooksPath=${hooks}`, '-c', 'core.autocrlf=false', '-c', 'core.protectNTFS=true',
      '-c', 'core.protectHFS=true', '-c', 'fetch.fsckObjects=true', ...args
    ], cwd, {...gitEnv, GIT_CEILING_DIRECTORIES: dirname(cwd)}, timeout)
  }

  async function check() {
    let directory
    try {
      const proxy = await configuredProxy()
      directory = await mkdtemp(join(tmpdir(), 'tailagent-release-check-'))
      const work = join(directory, 'query')
      await mkdir(work)
      const git = await isolatedGit(directory, proxy)
      const {stdout} = await git(['ls-remote', '--exit-code', '--refs', '--', remote, branch], work, 45_000)
      const [sha, ref, ...extra] = removeLineEnding(stdout).split('\t')
      if (!isRevision(sha) || ref !== branch || extra.length) throw new ReleaseError(messages.remote)
      return sha
    } catch (error) {
      if (error instanceof ReleaseError) throw error
      throw new ReleaseError(messages.check, error)
    } finally {
      if (directory) await rm(directory, {force: true, recursive: true, maxRetries: 3}).catch(() => {})
    }
  }

  async function prepare(sha) {
    if (!isRevision(sha)) throw new ReleaseError(messages.revision)
    let staging
    try {
      const rootPath = await realpath(installation)
      const releases = join(rootPath, '.tailagent-releases')
      await mkdir(releases, {recursive: true})
      if (!(await fileStat(releases))?.isDirectory()) throw new ReleaseError(messages.install)
      if (await fileStat(join(releases, 'node_modules'))) throw new ReleaseError(messages.install)
      const target = join(releases, sha)
      if (await preparedRelease(target, sha)) return

      const proxy = await configuredProxy()
      staging = await mkdtemp(join(releases, '.stage-'))
      const source = join(staging, 'source')
      await mkdir(source)
      const git = await isolatedGit(staging, proxy)
      try {
        await git(['init', '--quiet', '--template=', '--object-format=sha1', '.'], source, 15_000)
        await git([
          'fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
          '--', remote, `${branch}:${fetchedBranch}`
        ], source, 180_000)
        const revision = await git(['rev-parse', '--verify', `${fetchedBranch}^{commit}`], source, 15_000)
        if (removeLineEnding(revision.stdout) !== sha) throw new ReleaseError(messages.changed)
        const files = await git(['ls-tree', '-r', '-z', '--full-tree', sha], source, 15_000)
        validateGitTree(files.stdout)
        await git(['checkout', '--quiet', '--detach', '--no-recurse-submodules', sha], source, 60_000)
      } catch (error) {
        if (error instanceof ReleaseError) throw error
        throw new ReleaseError(messages.fetch, error)
      }
      await rm(join(source, '.git'), {force: true, recursive: true, maxRetries: 3})
      await validateSources(source)
      await matchingDependencies(rootPath, source)
      const preserveCompanion = await existingCompanion(rootPath)
      const privateEnv = privateEnvironment(systemEnv, staging)
      const vue = join(rootPath, 'node_modules', 'vue-tsc', 'bin', 'vue-tsc.js')
      const vite = join(rootPath, 'node_modules', 'vite', 'bin', 'vite.js')
      await regularFile(vue, messages.dependencies)
      await regularFile(vite, messages.dependencies)
      try {
        await command(process.execPath, [vue, '--noEmit'], source, privateEnv, 180_000)
        // The default Vite loader may write its bundled config to the running installation's node_modules.
        await command(process.execPath, [vite, 'build', '--configLoader', 'native'], source, {...privateEnv,TAILAGENT_BUILD_REVISION:sha}, 180_000)
      } catch (error) {
        throw new ReleaseError(messages.build, error)
      }
      await validateSources(source)
      await validateAssets(source, preserveCompanion)
      try {
        await command(process.execPath, ['--test', ...smokeTests], source, privateEnv, 120_000)
      } catch (error) {
        throw new ReleaseError(messages.tests, error)
      }
      await validateSources(source)
      await validateAssets(source, preserveCompanion)
      await writeFile(join(source, revisionFile), `${sha}\n`, {flag: 'wx'})
      try {
        await rename(source, target)
      } catch (error) {
        if (!await preparedRelease(target, sha)) throw error
      }
    } catch (error) {
      if (error instanceof ReleaseError) throw error
      throw new ReleaseError(messages.install, error)
    } finally {
      if (staging) await rm(staging, {force: true, recursive: true, maxRetries: 3}).catch(() => {})
    }
  }

  return {check, prepare}
}
