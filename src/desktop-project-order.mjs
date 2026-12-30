import { join } from 'node:path';

const settingKeys = [
  'app-server-project-id-by-legacy-project-id-by-host',
  'electron-renderer-content-owner',
  'pinned-project-ids',
  'project-order'
];

function list(value) {
  return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
}

function projectId(value, legacyToServer) {
  return legacyToServer[value] ?? value;
}

export function orderProjects(projects, settings, codexHome, unifiedOrder = []) {
  if (!(projects instanceof Map) || !settings || typeof settings !== 'object') return projects;
  const hostMap = settings['app-server-project-id-by-legacy-project-id-by-host'];
  const legacyToServer = hostMap?.['local:' + codexHome];
  const mapping = legacyToServer && typeof legacyToServer === 'object' && !Array.isArray(legacyToServer)
    ? legacyToServer : {};

  const orderedIds = [
    ...list(settings['pinned-project-ids']),
    ...list(unifiedOrder),
    ...list(settings['project-order'])
  ].map(value => projectId(value, mapping));
  const ranks = new Map();
  for (const id of orderedIds) if (!ranks.has(id)) ranks.set(id, ranks.size);

  return new Map([...projects.entries()].map(([key, project], index) => ({ key, project, index }))
    .sort((a, b) => {
      const aRank = ranks.get(a.project.id);
      const bRank = ranks.get(b.project.id);
      if (aRank === undefined) return bRank === undefined ? a.index - b.index : 1;
      if (bRank === undefined) return -1;
      return aRank - bRank || a.index - b.index;
    })
    .map(({ key, project }) => [key, project]));
}

export async function readDesktopProjectSettings(codexHome) {
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(join(codexHome, '.codex-global-state.sqlite'), { readOnly: true, timeout: 0 });
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    const statement = db.prepare(`SELECT key, value FROM settings
      WHERE scope='global' AND key IN (?, ?, ?, ?)`);
    const settings = {};
    for (const row of statement.iterate(...settingKeys)) {
      if (!settingKeys.includes(row.key) || typeof row.value !== 'string') return undefined;
      settings[row.key] = JSON.parse(row.value);
    }
    const owner = settings['electron-renderer-content-owner'];
    if (typeof owner !== 'string' || !/^[a-f\d]{64}$/i.test(owner)) return settings;
    const unified = db.prepare(`SELECT value FROM settings
      WHERE scope=? AND key='unified-sidebar-project-order-v1'`)
      .get('electron-owner-atoms:' + owner)?.value;
    if (typeof unified !== 'string') return settings;
    const parsed = JSON.parse(unified);
    if (!Array.isArray(parsed)) return settings;
    settings.unifiedOrder = parsed.filter(value => typeof value === 'string' && value.startsWith('codex:project:'))
      .map(value => value.slice('codex:project:'.length));
    return settings;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

export async function orderProjectsFromDesktopState(projects, codexHome) {
  try {
    const settings = await readDesktopProjectSettings(codexHome);
    return orderProjects(projects, settings, codexHome, settings?.unifiedOrder);
  } catch {
    return projects;
  }
}
