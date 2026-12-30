import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { orderProjects, orderProjectsFromDesktopState } from '../src/desktop-project-order.mjs';

const owner = 'a'.repeat(64);
const codexHome = '/users/example/.codex';
const project = (id, name = '同名项目') => [id, { id, name }];
const catalog = new Map([
  project('server-a'), project('server-b'), project('server-c'), project('server-d')
]);

function settings(mapping = { 'legacy-a': 'server-a', 'legacy-b': 'server-b' }) {
  return {
    'app-server-project-id-by-legacy-project-id-by-host': { ['local:' + codexHome]: mapping },
    'pinned-project-ids': ['legacy-b'],
    'project-order': ['legacy-a', 'server-c']
  };
}

test('orders by pinned, unified sidebar, then global order and preserves equal-name project identity', () => {
  const ordered = orderProjects(catalog, settings(), codexHome, ['legacy-a', 'legacy-b', 'server-d']);
  assert.deepEqual([...ordered.values()].map(value => value.id), ['server-b', 'server-a', 'server-d', 'server-c']);
  assert.equal(ordered.get('server-a').name, ordered.get('server-b').name);
});

test('leaves missing and unmapped projects at the end in their original order', () => {
  const value = settings({ 'legacy-a': 'server-a' });
  value['pinned-project-ids'] = ['missing'];
  value['project-order'] = ['legacy-a', 'unknown'];
  const ordered = orderProjects(catalog, value, codexHome);
  assert.deepEqual([...ordered.keys()], ['server-a', 'server-b', 'server-c', 'server-d']);
});

async function databaseFixture(t) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'desktop-order-'));
  const dbPath = join(home, '.codex-global-state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE settings (scope TEXT, key TEXT, value TEXT)');
  const insert = db.prepare('INSERT INTO settings VALUES (?, ?, ?)');
  const put = (scope, key, value) => insert.run(scope, key, JSON.stringify(value));
  t.after(() => {
    db.close();
    return rm(home, { recursive: true, force: true });
  });
  return { home, put };
}

test('reads only global settings and the exact electron owner order scope', async t => {
  const { home, put } = await databaseFixture(t);
  put('global', 'app-server-project-id-by-legacy-project-id-by-host', {
    ['local:' + home]: { oldB: 'server-b', oldA: 'server-a' }
  });
  put('global', 'pinned-project-ids', ['oldB']);
  put('global', 'project-order', ['oldA']);
  put('global', 'electron-renderer-content-owner', owner);
  put('electron-owner-atoms:' + owner, 'unified-sidebar-project-order-v1', [
    'hermes:project:ignored', 'codex:project:oldA', 'codex:project:server-d'
  ]);
  put('electron-owner-atoms:' + 'b'.repeat(64), 'unified-sidebar-project-order-v1', ['codex:project:server-c']);
  const rows = new Map([project('server-a'), project('server-b'), project('server-c'), project('server-d')]);
  const ordered = await orderProjectsFromDesktopState(rows, home);
  assert.deepEqual([...ordered.keys()], ['server-b', 'server-a', 'server-d', 'server-c']);
});

test('falls back unchanged when the database or settings are unavailable', async t => {
  const { home } = await databaseFixture(t);
  const rows = new Map([project('server-c'), project('server-a')]);
  assert.deepEqual([...await orderProjectsFromDesktopState(rows, home)], [...rows]);
  assert.equal(await orderProjectsFromDesktopState(rows, join(home, 'missing')), rows);
});
