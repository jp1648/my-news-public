import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from '../src/sources.ts';

const root = resolve(import.meta.dirname, '..');
function setup(t: any) { mkdirSync(join(root, '.tmp'), { recursive: true }); const dir = mkdtempSync(join(root, '.tmp/library-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return { dir, db: join(dir, 'library.sqlite') }; }
const refresh = (db: string) => run(['refresh', 'currents', '--fixture', 'test/fixtures/currents.json', '--limit', '1', '--db', db], { env: {} });
test('library persists, upserts, limits and hides raw except explicit show', async t => {
  const { db } = setup(t);
  assert.deepEqual(await refresh(db), { source: 'currents', stored: 1 });
  await refresh(db);
  const result: any = await run(['list', '--limit', '1', '--db', db]);
  assert.equal(result.items.length, 1); assert.equal(result.items[0].id, 'synthetic-1'); assert.equal('raw' in result.items[0], false);
  const shown: any = await run(['show', 'currents', 'synthetic-1', '--raw', '--db', db]);
  assert.equal(shown.raw.id, 'synthetic-1'); assert.ok(shown.fetchedAt);
  assert.equal(await run(['show', 'currents', 'missing', '--db', db]), null);
});
test('library rejects escaped lexical and symlink paths before creating files', async t => {
  const { dir } = setup(t);
  symlinkSync('/tmp', join(dir, 'escape'));
  symlinkSync('/etc/hosts', join(dir, 'outside.sqlite'));
  for (const db of ['../outside.sqlite', '/tmp/outside.sqlite', join(dir, 'outside.sqlite'), join(dir, 'escape', 'news-test-must-not-exist', 'x.sqlite')]) {
    await assert.rejects(run(['list', '--db', db]), /inside.*repository/i);
  }
  assert.equal(existsSync('/tmp/news-test-must-not-exist'), false);
});
test('failed fetch creates no database; corrupt database preserved and errors sanitized', async t => {
  const { db } = setup(t);
  await assert.rejects(run(['refresh', 'currents', '--fixture', 'test/fixtures/invalid.json', '--db', db]), /fixture/i);
  assert.equal(existsSync(db), false);
  writeFileSync(db, 'private corrupt content');
  await assert.rejects(run(['list', '--db', db]), e => /database/i.test(String(e)) && !String(e).includes('private') && !String(e).includes(db));
  assert.equal(readFileSync(db, 'utf8'), 'private corrupt content');
});
test('store rolls back whole batch and cleans raw at 7 days/content at 30 days', async t => {
  const { db } = setup(t);
  const { storeItems, listItems, showItem } = await import('../src/library.ts');
  const { DatabaseSync } = await import('node:sqlite');
  const now = Date.parse('2026-11-04T12:00:00Z');
  const item: any = { source: 'currents', id: 'a', title: 'old', text: '', links: [], media: [], publishedAt: null, fetchedAt: new Date(now).toISOString(), raw: { original: true } };
  storeItems(db, [item], now);
  const sql = new DatabaseSync(db);
  sql.exec("CREATE TRIGGER reject_bad BEFORE INSERT ON items WHEN NEW.id = 'bad' BEGIN SELECT RAISE(ABORT, 'private failure'); END"); sql.close();
  assert.throws(() => storeItems(db, [{ ...item, title: 'changed' }, { ...item, id: 'bad' }], now), /database/i);
  assert.equal(showItem(db, 'currents', 'a', false, now)?.title, 'old');
  storeItems(db, [{ ...item, title: 'new', raw: { newest: true } }], now);
  assert.equal(listItems(db, 20, now).length, 1);
  assert.equal(showItem(db, 'currents', 'a', false, now)?.title, 'new');
  assert.deepEqual(showItem(db, 'currents', 'a', true, now)?.raw, { newest: true });
  assert.deepEqual(showItem(db, 'currents', 'a', true, now + 7 * 86400000 - 1)?.raw, { newest: true });
  assert.equal(showItem(db, 'currents', 'a', true, now + 7 * 86400000)?.raw, null);
  assert.equal(listItems(db, 20, now + 30 * 86400000).length, 0);
});

test('library rejects unknown, duplicate, missing and invalid numeric options without writes', async t => {
  const { db } = setup(t);
  for (const args of [ ['list', '--limit', '0'], ['list', '--limit', '21'], ['list', '--limit', '2x'], ['list', '--db'], ['list', '--raw'], ['list', '--limit', '1', '--limit', '2'], ['show'], ['show', 'currents', 'a', '--raw', '--raw'], ['refresh', 'wrong'] ]) {
    await assert.rejects(run([...args, '--db', db]), /usage|option|limit/i);
  }
  assert.equal(existsSync(db), false);
});
test('dangling database symlink is rejected without opening its target', async t => {
  const { dir } = setup(t);
  const { databasePath } = await import('../src/library.ts');
  const path = join(dir, 'dangling.sqlite');
  symlinkSync('/tmp/news-test-dangling-must-not-exist.sqlite', path);
  assert.throws(() => databasePath(path), /inside.*repository/i);
});
