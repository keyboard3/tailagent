import {execFile} from 'node:child_process';
import {isAbsolute, join} from 'node:path';

const version = 'dpapi-v1:';
const plainLimit = 8 * 1024 ** 2;
const protectedLimit = plainLimit + 64 * 1024;
const base64Limit = bytes => Math.ceil(bytes / 3) * 4;
const failure = () => new Error('Windows Web Push state protection failed');

function decode(text, limit) {
  if (text.length > base64Limit(limit)) throw failure();
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length > limit || bytes.toString('base64') !== text) throw failure();
  return bytes;
}

function run(operation, input, outputLimit) {
  const root = process.env.SystemRoot;
  if (process.platform !== 'win32' || !root || !isAbsolute(root)) throw failure();
  const system = join(root, 'System32');
  const shell = join(system, 'WindowsPowerShell', 'v1.0');
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Security
$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$result = [Security.Cryptography.ProtectedData]::${operation}(
  $data, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($result))
`;
  return new Promise((resolve, reject) => {
    const child = execFile(join(shell, 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
        cwd: system, windowsHide: true, timeout: 15_000, maxBuffer: base64Limit(outputLimit),
        env: {SystemRoot: root, PSModulePath: join(shell, 'Modules')}
      }, (error, stdout, stderr) => {
        if (error || stderr) reject(failure());
        else resolve(stdout);
      });
    child.stdin.on('error', () => reject(failure()));
    child.stdin.end(input, 'ascii');
  });
}

export async function protectPushState(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > plainLimit) throw failure();
  const encrypted = await run('Protect', Buffer.from(text).toString('base64'), protectedLimit);
  if (!decode(encrypted, protectedLimit).length) throw failure();
  return version + encrypted;
}

export async function unprotectPushState(text) {
  if (typeof text !== 'string' || !text.startsWith(version) ||
      text.length > version.length + base64Limit(protectedLimit)) throw failure();
  const encrypted = text.slice(version.length);
  if (!decode(encrypted, protectedLimit).length) throw failure();
  const plaintext = await run('Unprotect', encrypted, plainLimit);
  return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(decode(plaintext, plainLimit));
}
