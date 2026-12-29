import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { worktreeInfo } from '../src/worktree.mjs';

test('reports the current worktree and branch from a nested session directory', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ta-tree-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  assert.equal(await worktreeInfo(dir), undefined);
  git('init', '-b', 'main', 'repo');
  git('-C', 'repo', '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'init');
  git('-C', 'repo', 'worktree', 'add', '-b', 'feature/test', '../other');
  const nested = join(dir, 'other', 'nested');
  mkdirSync(nested);
  assert.deepEqual(await worktreeInfo(nested), { name: 'other', branch: 'feature/test' });
  git('-C', 'other', 'checkout', '--detach');
  assert.match((await worktreeInfo(nested)).branch, /^HEAD @ [a-f0-9]+$/);
});
