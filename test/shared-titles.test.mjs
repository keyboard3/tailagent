import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fillSharedTitles } from '../src/shared-titles.mjs';

const account = { userId: 'user', accountId: 'account' };
const unnamed = '未命名会话';

async function fixture(t) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'shared-titles-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, '.codex');
  await mkdir(root);
  const path = join(root, 'state_5.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE threads (
    id TEXT, title TEXT, creator_user_id TEXT, creator_account_id TEXT,
    archived INTEGER, attached_thread_parent_id TEXT, source TEXT
  )`);
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)');
  function add(title, { userId = 'user', accountId = 'account', archived = 0, parent = null,
    source = 'vscode', id = randomUUID() } = {}) {
    insert.run(id, title, userId, accountId, archived, parent, source);
    return { id, title: unnamed };
  }
  return { home, root, path, db, add };
}

test('fills only missing visible titles in place and keeps the database unchanged', async t => {
  const { home, db, add } = await fixture(t);
  const rows = [add('  一  '), add('二'), add('三'), add('旧名称'), add('未选中')];
  rows[1].title = '';
  delete rows[2].title;
  rows[3].title = '当前名称';
  const before = db.prepare('SELECT * FROM threads').all();
  await fillSharedTitles(rows.slice(0, 4), account, home);
  assert.deepEqual(rows.map(row => row.title), ['一', '二', '三', '当前名称', unnamed]);
  assert.deepEqual(db.prepare('SELECT * FROM threads').all(), before);
  db.close();
});

test('rejects other accounts, hidden rows, invalid IDs and unsafe titles', async t => {
  const { home, db, add } = await fixture(t);
  const rows = [
    add('other', { userId: 'other' }), add('other', { accountId: 'other' }),
    add('archived', { archived: 1 }), add('child', { parent: randomUUID() }),
    add('hidden', { source: 'subagent' }), add('invalid', { id: 'bad' }),
    add('  '), add('bad\0title'), add(null), { ...add('pin'), sharedPin: true }
  ];
  db.close();
  await fillSharedTitles(rows, account, home);
  assert.ok(rows.every(row => row.title === unnamed));
});

test('leaves summaries intact for ambiguous databases, duplicate IDs and linked stores', async t => {
  const { home, root, path, db, add } = await fixture(t);
  const row = add('one');
  add('two', { id: row.id });
  await fillSharedTitles([row], account, home);
  assert.equal(row.title, unnamed);
  db.prepare('DELETE FROM threads WHERE title=?').run('two');
  db.close();
  const other = join(root, 'state_4.sqlite');
  await writeFile(other, '');
  await fillSharedTitles([row], account, home);
  assert.equal(row.title, unnamed);
  await rm(other);
  const external = join(home, 'external.sqlite');
  await rename(path, external);
  await symlink(external, path);
  await fillSharedTitles([row], account, home);
  assert.equal(row.title, unnamed);
});

test('bounds long native titles and drops desktop attachment headers', async t => {
  const { home, db, add } = await fixture(t);
  const rows = [add('长'.repeat(600)), add('# Files mentioned by the user:\n/private/image.png\n## My request:\n实际需求\n细节')];
  db.close();
  await fillSharedTitles(rows, account, home);
  assert.deepEqual(rows.map(t => t.title), ['长'.repeat(240), '实际需求']);
});
