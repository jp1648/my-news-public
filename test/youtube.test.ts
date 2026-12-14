import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as sources from '../src/sources.ts';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const video = { id: { videoId: 'synthetic-1' }, snippet: { title: 'Video', description: 'Preview', publishedAt: '2026-11-04T10:00:00Z', thumbnails: { default: { url: 'https://example.com/thumb.jpg' } } } };
const fetchYouTube = (options: any) => sources.fetchYouTube(options);
test('YouTube bounded public search maps metadata and keeps raw', async () => {
  let calls = 0;
  const result = await fetchYouTube({ query: 'NFL', limit: 2, key: 'private', fetch: async (url: any, init: any) => {
    calls++;
    const u = new URL(String(url));
    assert.equal(u.origin + u.pathname, 'https://www.googleapis.com/youtube/v3/search');
    assert.deepEqual(Object.fromEntries(u.searchParams), { part: 'snippet', type: 'video', order: 'date', q: 'NFL', maxResults: '2', key: 'private' });
    assert.ok(init.signal);
    return json({ items: [video] });
  }});
  assert.equal(calls, 1);
  assert.deepEqual(result.items[0], { source: 'youtube', id: 'synthetic-1', title: 'Video', text: 'Preview', publishedAt: '2026-11-04T10:00:00.000Z', links: ['https://www.youtube.com/watch?v=synthetic-1'], media: ['https://example.com/thumb.jpg'], fetchedAt: result.items[0].fetchedAt, raw: video });
});
test('YouTube rejects invalid identity and malformed payload, tolerates optional snippet fields', async () => {
  for (const body of [{}, { items: null }, { items: [null] }, ...[undefined, {}, { videoId: '' }, { videoId: ' ' }, { videoId: 4 }].map(id => ({ items: [video, { id }] }))]) {
    await assert.rejects(fetchYouTube({ query: 'x', limit: 1, key: 'x', fetch: async () => json(body) }), /malformed/i);
  }
  for (const snippet of [undefined, {}, { publishedAt: '2026-02-30T10:00:00Z', title: 3, description: {}, thumbnails: { default: { url: 'javascript:bad' } } }, { publishedAt: '2026-11-04T10:00:00', thumbnails: { default: { url: 'https://user:pass@example.com' } } }]) {
    const result = await fetchYouTube({ query: 'x', key: 'x', fetch: async () => json({ items: [{ id: { videoId: 'id &?' }, snippet }] }) });
    assert.equal(result.items[0].publishedAt, null); assert.equal(result.items[0].title, ''); assert.equal(result.items[0].text, ''); assert.deepEqual(result.items[0].media, []);
    assert.equal(new URL(result.items[0].links[0]).searchParams.get('v'), 'id &?');
  }
  assert.deepEqual((await fetchYouTube({ query: 'x', key: 'x', fetch: async () => json({ items: [] }) })).items, []);
});
test('YouTube validates arguments and sanitizes every provider failure including 403 quota', async () => {
  for (const options of [{ query: '' }, { query: 'x' }, ...[0, 21, NaN, 1.2].map(limit => ({ query: 'x', key: 'x', limit }))]) await assert.rejects(fetchYouTube({ ...options, fetch: async () => assert.fail('must not request') }), /query|YOUTUBE_API_KEY|1.*20/);
  for (const [status, expected] of [[401, /credential/i], [403, /credential.*quota|quota.*credential/i], [429, /quota/i], [500, /unavailable/i]] as const) {
    await assert.rejects(fetchYouTube({ query: 'x', key: 'private', fetch: async () => new Response('private https://bad', { status }) }), e => expected.test(String(e)) && !String(e).includes('private') && !String(e).includes('https:'));
  }
  for (const fetch of [async () => { throw Error('private https://bad'); }, async () => new Response('private')]) await assert.rejects(fetchYouTube({ query: 'x', key: 'private', fetch }), e => /network|malformed/i.test(String(e)) && !String(e).includes('private'));
});
test('YouTube CLI credentials, fixtures and capabilities remain offline', async () => {
  for (const [env, key] of [[{ YOUTUBE_API_KEY: 'env' }, 'env'], [{}, 'file']] as const) {
    await sources.run(['fetch', 'youtube', '--query', 'x'], { env, secrets: 'YOUTUBE_API_KEY=file', fetch: async url => { assert.equal(new URL(String(url)).searchParams.get('key'), key); return json({ items: [] }); } });
  }
  await assert.rejects(sources.run(['fetch', 'youtube', '--query', 'x'], { env: { YOUTUBE_API_KEY: '' }, secrets: 'YOUTUBE_API_KEY=file' }), /Missing YOUTUBE_API_KEY/);
  const result: any = await sources.run(['fetch', 'youtube', '--fixture', 'test/fixtures/youtube.json', '--limit', '1'], { env: {}, fetch: async () => assert.fail('no network') });
  assert.equal(result.items.length, 1); assert.equal(result.items[0].id, 'synthetic-1');
  await assert.rejects(sources.run(['fetch', 'youtube', '--fixture', 'test/fixtures/missing.json']), /fixture/i);
  await assert.rejects(sources.run(['fetch', 'youtube', '--query', 'x', '--limit', '1x']), /limit/i);
  const capabilities = JSON.stringify(await sources.run(['capabilities'], { fetch: async () => assert.fail('no network') }));
  assert.match(capabilities, /currents/); assert.match(capabilities, /youtube/); assert.match(capabilities, /sleeper/); assert.match(capabilities, /metadata/);
  await assert.rejects(sources.run(['capabilities', '--bad']), /usage/i);
});
test('YouTube refresh shares persistence but not same-ID Currents identity', async t => {
  mkdirSync(join(process.cwd(), '.tmp'), { recursive: true });
  const dir = mkdtempSync(join(process.cwd(), '.tmp/youtube-')); t.after(() => rmSync(dir, { force: true, recursive: true })); const db = join(dir, 'library.sqlite');
  await assert.rejects(sources.run(['refresh', 'youtube', '--query', 'x', '--db', db], { env: { YOUTUBE_API_KEY: 'private' }, fetch: async () => new Response('private', { status: 403 }) }), /quota/i);
  assert.equal(existsSync(db), false);
  await sources.run(['refresh', 'currents', '--fixture', 'test/fixtures/currents.json', '--limit', '1', '--db', db]);
  assert.deepEqual(await sources.run(['refresh', 'youtube', '--fixture', 'test/fixtures/youtube.json', '--limit', '1', '--db', db]), { source: 'youtube', stored: 1 });
  await sources.run(['refresh', 'youtube', '--fixture', 'test/fixtures/youtube.json', '--limit', '1', '--db', db]);
  const listed: any = await sources.run(['list', '--db', db]); assert.equal(listed.items.length, 2);
  const shown: any = await sources.run(['show', 'youtube', 'synthetic-1', '--raw', '--db', db]); assert.equal(shown.raw.id.videoId, 'synthetic-1');
  const article: any = await sources.run(['show', 'currents', 'synthetic-1', '--db', db]); assert.equal(article.source, 'currents'); assert.equal('raw' in article, false);
});
