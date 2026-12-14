import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from '../src/sources.ts';
import { storeItems } from '../src/library.ts';
const root = resolve(import.meta.dirname, '..');
function setup(t: any) {
  mkdirSync(join(root, '.tmp'), { recursive: true });
  const dir = mkdtempSync(join(root, '.tmp/feed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, 'library.sqlite');
  const call = (...args: string[]) => run([...args, '--db', db], { fetch: async () => { throw new Error('Network forbidden'); } });
  return { db, call };
}
function item(source: 'currents' | 'youtube', id: string, publishedAt: string | null, title = '', text = '') {
  return { source, id, publishedAt, title, text, links: [], media: [], fetchedAt: new Date().toISOString(), raw: {} };
}
test('feed sorts publication descending with stable source/id ties and undated last', async t => {
  const { db, call } = setup(t);
  const date = '2026-11-01T12:00:00.000Z';
  storeItems(db, [item('youtube', 'b', null), item('youtube', 'a', date), item('currents', 'b', date), item('currents', 'a', date), item('currents', 'z', '2026-11-02T12:00:00.000Z'), item('currents', 'undated', null)]);
  const result: any = await call('feed');
  assert.deepEqual(result.items.map((x: any) => [x.source, x.id]), [['currents','z'],['currents','a'],['currents','b'],['youtube','a'],['currents','undated'],['youtube','b']]);
  assert.ok(result.items.every((x: any) => !('raw' in x)));
});
test('feed filters source AND literal ASCII-case-insensitive title/text query before limiting', async t => {
  const { db, call } = setup(t);
  storeItems(db, [item('youtube', 'new', '2026-11-03T00:00:00Z', '100%_NFL'), item('currents', 'other', '2026-11-02T00:00:00Z', '100xxNFL'), item('currents', 'match', null, '', 'News 100%_nfl')]);
  const result: any = await call('feed', '--source', 'currents', '--query', '100%_NFL', '--limit', '1');
  assert.deepEqual(result.items.map((x: any) => x.id), ['match']);
  assert.deepEqual(await call('feed', '--query', "' OR 1=1 --"), { items: [] });
});
test('collections persist, list/show config, replace entire config and run locally', async t => {
  const { db, call } = setup(t);
  storeItems(db, [item('currents', 'a', null, 'NFL'), item('youtube', 'a', null, 'NFL')]);
  const config = { name: 'NFL news', source: 'youtube', query: 'nfl', limit: 1 };
  assert.deepEqual(await call('collection', 'put', 'NFL news', '--source', 'youtube', '--query', 'nfl', '--limit', '1'), config);
  assert.deepEqual(await call('collection', 'show', 'NFL news'), config);
  assert.deepEqual(await call('collection', 'list'), { collections: [config] });
  assert.deepEqual((await call('feed', '--collection', 'NFL news') as any).items.map((x: any) => x.source), ['youtube']);
  assert.deepEqual(await call('collection', 'put', 'NFL news'), { name: 'NFL news', limit: 20 });
  assert.equal((await call('feed', '--collection', 'NFL news') as any).items.length, 2);
  await assert.rejects(call('collection', 'show', 'missing'), /collection.*not found.*collection put/i);
  await assert.rejects(call('feed', '--collection', 'missing'), /collection.*not found.*collection put/i);
});
test('feed and collections reject invalid fields and names before database creation', async t => {
  const { db, call } = setup(t);
  for (const args of [ ['feed','--limit','0'], ['feed','--limit','21'], ['feed','--limit','1.5'], ['feed','--source','sleeper'], ['feed','--query',' '], ['feed','--source','currents','--source','youtube'], ['feed','--collection','x','--limit','1'], ['feed','--raw'], ['collection','put',''], ['collection','put',' '], ['collection','put','bad\nname'], ['collection','put','x'.repeat(101)], ['collection','put','x','--unknown','a'], ['collection','list','--query','x'], ['collection','show'], ['collection','delete','x'] ]) {
    await assert.rejects(call(...args), /option|limit|source|query|name|usage|collection/i);
  }
  assert.equal(existsSync(db), false);
});
