import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { run } from '../src/sources.ts';
import * as library from '../src/library.ts';
const root = resolve(import.meta.dirname, '..');
function setup(t: any) {
  mkdirSync(join(root, '.tmp'), { recursive: true });
  const dir = mkdtempSync(join(root, '.tmp/feedback-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, 'library.sqlite');
  const call = (...args: string[]) => run([...args, '--db', db], { fetch: async () => { throw new Error('Network forbidden'); } });
  return { db, call };
}
const item = (source: 'currents' | 'youtube', now = Date.now()) => ({ source, id: 'same', title: 'NFL', text: '', publishedAt: null, fetchedAt: new Date(now).toISOString(), links: [], media: [], raw: {} });
test('feedback appends repeated and clear events, separates sources, persists across process restart', async t => {
  const { db, call } = setup(t);
  library.storeItems(db, [item('currents'), item('youtube')]);
  for (const action of ['save', 'save', 'clear']) await call('feedback', 'set', 'currents', 'same', action);
  await call('feedback', 'set', 'youtube', 'same', 'dislike');
  const result: any = await call('feedback', 'list');
  assert.equal(result.events.length, 4);
  assert.deepEqual(result.events.map((x: any) => x.action), ['dislike', 'clear', 'save', 'save']);
  assert.equal(new Set(result.events.map((x: any) => x.eventId)).size, 4);
  assert.ok(result.events.every((x: any) => Object.keys(x).sort().join() === 'action,createdAt,eventId,id,source' && Number.isFinite(Date.parse(x.createdAt))));
  const child = spawnSync(process.execPath, ['src/cli.ts', 'feedback', 'list', '--source', 'currents', '--id', 'same', '--limit', '2', '--db', db], { cwd: root, encoding: 'utf8', env: { ...process.env, TMPDIR: join(root, '.tmp'), npm_config_cache: join(root, '.cache/npm') } });
  assert.equal(child.status, 0);
  assert.deepEqual(JSON.parse(child.stdout).events.map((x: any) => x.action), ['clear', 'save']);
});
test('feedback rejects invalid commands before writes and unknown IDs without events', async t => {
  const { db, call } = setup(t);
  for (const args of [ ['feedback'], ['feedback','set'], ['feedback','set','sleeper','same','like'], ['feedback','set','currents','same','wrong'], ['feedback','set','currents',' ','like'], ['feedback','set','currents','same','like','--limit','1'], ['feedback','list','--source','wrong'], ['feedback','list','--id',' '], ['feedback','list','--limit','0'], ['feedback','list','--limit','21'], ['feedback','list','--limit','2x'], ['feedback','list','--limit','1','--limit','2'], ['feedback','list','--unknown','x'], ['feedback','list','--source'] ]) await assert.rejects(call(...args), /usage|source|action|id|option|limit/i);
  assert.equal(existsSync(db), false);
  await assert.rejects(call('feedback','set','currents','missing','like'), /not found|expired/i);
  assert.deepEqual(await call('feedback','list'), { events: [] });
});
test('only explicit feedback appends events and feed chronology is unchanged', async t => {
  const { db, call } = setup(t);
  library.storeItems(db, [item('currents'), item('youtube')]);
  const before = await call('feed');
  await call('feedback','set','currents','same','dismiss');
  await call('feedback','set','youtube','same','like');
  await call('list'); await call('show','currents','same');
  await call('collection','put','NFL'); await call('collection','list'); await call('feed','--collection','NFL');
  await run(['fetch','currents','--fixture','test/fixtures/currents.json']);
  await run(['refresh','currents','--fixture','test/fixtures/currents.json','--db',db]);
  assert.equal((await call('feedback','list') as any).events.length, 2);
  // Refresh adds an item, but the original identities retain the same order.
  assert.deepEqual((await call('feed') as any).items.filter((x: any) => x.id === 'same'), (before as any).items);
});
test('feedback retains minimal history after content expiry, rejects new events for expired items, and orders timestamp ties', async t => {
  const { db } = setup(t);
  const now = Date.now();
  library.storeItems(db, [item('currents', now)], now);
  const append = (library as any).appendFeedback;
  const history = (library as any).listFeedback;
  append(db, 'currents', 'same', 'save', now);
  append(db, 'currents', 'same', 'clear', now);
  assert.deepEqual(history(db, {}, now).map((x: any) => x.action), ['clear','save']);
  const later = now + 30 * 86400000;
  assert.equal(library.listItems(db, 20, later).length, 0);
  assert.throws(() => append(db, 'currents', 'same', 'like', later), /not found|expired/i);
  assert.equal(history(db, {}, later).length, 2);
});
test('feedback defaults to 20 events, filters independently and sanitizes failed writes', async t => {
  const { db, call } = setup(t);
  library.storeItems(db, [item('currents')]);
  for (let i = 0; i < 21; i++) await call('feedback','set','currents','same','like');
  assert.equal((await call('feedback','list') as any).events.length, 20);
  assert.equal((await call('feedback','list','--id','same','--limit','1') as any).events.length, 1);
  assert.deepEqual(await call('feedback','list','--source','youtube'), { events: [] });
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(db);
  sql.exec("CREATE TRIGGER reject_feedback BEFORE INSERT ON feedback_events BEGIN SELECT RAISE(ABORT, 'private credential-bearing failure'); END"); sql.close();
  await assert.rejects(call('feedback','set','currents','same','save'), e => /database/i.test(String(e)) && !String(e).includes('private') && !String(e).includes(db));
  assert.equal((await call('feedback','list') as any).events[0].eventId, 21);
});
