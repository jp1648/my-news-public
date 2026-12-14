import { DatabaseSync } from 'node:sqlite';
import { lstatSync, realpathSync, mkdirSync } from 'node:fs';
import { resolve, relative, dirname, join, sep } from 'node:path';
import type { NormalizedItem } from './sources.ts';

const root = realpathSync(resolve(import.meta.dirname, '..'));
const inside = (path: string) => { const rel = relative(root, path); return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !rel.startsWith(sep)); };
export function databasePath(path = '.data/library.sqlite'): string {
  const target = resolve(root, path);
  const rejected = () => new Error('Database path must stay inside the repository; check --db.');
  if (!inside(target) || target === root) throw rejected();
  let current = root;
  for (const part of relative(root, target).split(sep)) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw rejected();
      if (!inside(realpathSync(current))) throw rejected();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw rejected();
      break;
    }
  }
  return target;
}

function operate<T>(path: string | undefined, now: number, action: (db: DatabaseSync) => T): T {
  const target = databasePath(path);
  let db: DatabaseSync | undefined;
  try {
    mkdirSync(dirname(target), { recursive: true });
    db = new DatabaseSync(target);
    db.exec(`PRAGMA temp_store = MEMORY; PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS items (
        source TEXT NOT NULL, id TEXT NOT NULL, content TEXT NOT NULL,
        fetchedAt INTEGER NOT NULL, raw TEXT, PRIMARY KEY (source, id)
      );
      CREATE TABLE IF NOT EXISTS collections (name TEXT PRIMARY KEY, config TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS feedback_events (
        eventId INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, id TEXT NOT NULL,
        action TEXT NOT NULL, createdAt INTEGER NOT NULL
      );
      BEGIN IMMEDIATE;`);
    db.prepare('DELETE FROM items WHERE fetchedAt <= ?').run(now - 30 * 86400000);
    db.prepare('UPDATE items SET raw = NULL WHERE fetchedAt <= ?').run(now - 7 * 86400000);
    const result = action(db);
    db.exec('COMMIT');
    return result;
  } catch {
    try { db?.exec('ROLLBACK'); } catch {}
    throw new Error('Cannot use library database; check file permissions, format, and available disk space. Existing data was not reset.');
  } finally { db?.close(); }
}

export function storeItems(path: string | undefined, items: NormalizedItem[], now = Date.now()): void {
  operate(path, now, db => {
    const put = db.prepare('INSERT INTO items (source,id,content,fetchedAt,raw) VALUES (?,?,?,?,?) ON CONFLICT(source,id) DO UPDATE SET content=excluded.content,fetchedAt=excluded.fetchedAt,raw=excluded.raw');
    for (const { raw, ...item } of items) {
      const fetchedAt = Date.parse(item.fetchedAt);
      if (!Number.isFinite(fetchedAt) || !item.source || !item.id?.trim()) throw new Error('Invalid item');
      if (fetchedAt <= now - 30 * 86400000) continue;
      put.run(item.source, item.id, JSON.stringify(item), fetchedAt, fetchedAt <= now - 7 * 86400000 ? null : JSON.stringify(raw));
    }
  });
}
export function listItems(path: string | undefined, limit = 20, now = Date.now()): Omit<NormalizedItem, 'raw'>[] {
  return operate(path, now, db => db.prepare('SELECT content FROM items ORDER BY fetchedAt DESC, source, id LIMIT ?').all(limit).map(row => JSON.parse(row.content as string)));
}
export function showItem(path: string | undefined, source: string, id: string, raw = false, now = Date.now()): (Omit<NormalizedItem, 'raw'> & { raw?: Record<string, unknown> | null }) | null {
  return operate(path, now, db => {
    const row = db.prepare('SELECT content,raw FROM items WHERE source = ? AND id = ?').get(source, id);
    return row ? { ...JSON.parse(row.content as string), ...(raw ? { raw: row.raw === null ? null : JSON.parse(row.raw as string) } : {}) } : null;
  });
}

export type FeedConfig = { source?: 'currents' | 'youtube'; query?: string; limit: number };
export function feedItems(path: string | undefined, config: FeedConfig, now = Date.now()): Omit<NormalizedItem, 'raw'>[] {
  // shortcut: SQLite lower() folds ASCII only; use Unicode folding if multilingual search is needed.
  return operate(path, now, db => db.prepare(`SELECT content FROM items
    WHERE (? IS NULL OR source = ?)
      AND (? IS NULL OR instr(lower(json_extract(content, '$.title')), lower(?)) > 0
        OR instr(lower(json_extract(content, '$.text')), lower(?)) > 0)
    ORDER BY json_extract(content, '$.publishedAt') DESC, source, id LIMIT ?`)
    .all(config.source ?? null, config.source ?? null, config.query ?? null, config.query ?? null, config.query ?? null, config.limit)
    .map(row => JSON.parse(row.content as string)));
}
export function putCollection(path: string | undefined, name: string, config: FeedConfig) {
  const collection = { name, ...config };
  operate(path, Date.now(), db => db.prepare('INSERT INTO collections (name,config) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET config=excluded.config').run(name, JSON.stringify(collection)));
  return collection;
}
export function listCollections(path: string | undefined) {
  return operate(path, Date.now(), db => db.prepare('SELECT config FROM collections ORDER BY name').all().map(row => JSON.parse(row.config as string)));
}
export function showCollection(path: string | undefined, name: string): FeedConfig & { name: string } {
  const collection = operate(path, Date.now(), db => {
    const row = db.prepare('SELECT config FROM collections WHERE name = ?').get(name);
    return row ? JSON.parse(row.config as string) : null;
  });
  if (!collection) throw new Error('Collection not found; use collection put NAME to save it first.');
  return collection;
}

export const feedbackActions = ['save', 'dismiss', 'like', 'dislike', 'clear'] as const;
export type FeedbackAction = typeof feedbackActions[number];
type FeedbackEvent = { eventId: number; source: string; id: string; action: FeedbackAction; createdAt: string };
function feedbackEvent(row: Record<string, unknown>): FeedbackEvent {
  return { eventId: Number(row.eventId), source: row.source as string, id: row.id as string, action: row.action as FeedbackAction, createdAt: new Date(row.createdAt as number).toISOString() };
}
export function appendFeedback(path: string | undefined, source: string, id: string, action: FeedbackAction, now = Date.now()): FeedbackEvent {
  if (source !== 'currents' && source !== 'youtube') throw new Error('source must be currents or youtube.');
  if (!id.trim() || /[\x00-\x1f\x7f]/.test(id) || id.startsWith('--')) throw new Error('ID must be nonblank text without control characters or leading --.');
  if (!feedbackActions.includes(action)) throw new Error('action must be save, dismiss, like, dislike, or clear.');
  const event = operate(path, now, db => {
    if (!db.prepare('SELECT 1 FROM items WHERE source = ? AND id = ?').get(source, id)) return null;
    const row = db.prepare('INSERT INTO feedback_events (source,id,action,createdAt) VALUES (?,?,?,?) RETURNING *').get(source, id, action, now)!;
    return feedbackEvent(row);
  });
  if (!event) throw new Error('Item not found or expired; refresh the source and use list to find a stored SOURCE ID.');
  return event;
}
export function listFeedback(path: string | undefined, { source, id, limit = 20 }: { source?: string; id?: string; limit?: number } = {}, now = Date.now()): FeedbackEvent[] {
  return operate(path, now, db => db.prepare(`SELECT * FROM feedback_events
    WHERE (? IS NULL OR source = ?) AND (? IS NULL OR id = ?)
    ORDER BY createdAt DESC, eventId DESC LIMIT ?`)
    .all(source ?? null, source ?? null, id ?? null, id ?? null, limit).map(feedbackEvent));
}
