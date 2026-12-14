import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSecrets, fetchCurrents, sleeperContext, run } from '../src/sources.ts';

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const article = { id: 'a1', title: 'NFL update', url: 'https://example.com/a' };

test('credentials parse comments/quotes as data, environment overrides file', () => {
  assert.deepEqual(parseSecrets('# note\nCURRENTS_API_KEY="file key" # comment\nOTHER=abc=def\n'), { CURRENTS_API_KEY: 'file key', OTHER: 'abc=def' });
});

test('Currents uses bounded v1 search and bearer header, returns normalized records', async () => {
  const result = await fetchCurrents({ query: 'NFL', limit: 3, key: 'private', fetch: async (url, init) => {
    const u = new URL(String(url));
    assert.equal(u.origin + u.pathname, 'https://api.currentsapi.services/v1/search');
    assert.deepEqual(Object.fromEntries(u.searchParams), { keywords: 'NFL', language: 'en', page_size: '3' });
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer private');
    assert.ok(init?.signal);
    return json({ status: 'ok', news: [article] });
  }});
  assert.deepEqual(result.items.map(({ fetchedAt, ...item }) => item), [{ source: 'currents', id: 'a1', publishedAt: null, title: 'NFL update', text: '', links: ['https://example.com/a'], media: [], raw: article }]);
  assert.ok(Number.isFinite(Date.parse(result.items[0].fetchedAt)));
});

test('Currents rejects missing credentials and invalid arguments before network', async () => {
  const fetch = async () => { throw new Error('network must not run'); };
  await assert.rejects(fetchCurrents({ query: 'NFL', fetch }), /CURRENTS_API_KEY/);
  for (const limit of [0, 21, 1.2, NaN]) await assert.rejects(fetchCurrents({ query: 'NFL', limit, key: 'x', fetch }), /1.*20/);
  await assert.rejects(fetchCurrents({ query: ' ', key: 'x', fetch }), /query/);
});

test('provider errors are actionable and never include raw secrets/URLs/bodies', async () => {
  for (const [status, expected] of [[401, /credential/i], [403, /credential/i], [429, /quota/i], [500, /unavailable/i]] as const) {
    await assert.rejects(fetchCurrents({ query: 'NFL', key: 'secret', fetch: async () => new Response('secret https://bad', { status }) }), expected);
  }
  for (const fetch of [async () => { throw new Error('secret https://bad'); }, async () => { throw new DOMException('secret', 'TimeoutError'); }]) {
    await assert.rejects(fetchCurrents({ query: 'NFL', key: 'secret', fetch }), error => !String(error).includes('secret') && /network|timeout/i.test(String(error)));
  }
  for (const payload of [{}, { news: null }, { news: [null] }, { news: ['bad'] }]) {
    await assert.rejects(fetchCurrents({ query: 'NFL', key: 'x', fetch: async () => json(payload) }), /malformed/i);
  }
  await assert.rejects(fetchCurrents({ query: 'NFL', key: 'x', fetch: async () => new Response('not JSON') }), /malformed/i);
});

test('Sleeper combines owned/co-owned players, reserve/taxi, retains memberships', async () => {
  const paths: string[] = [];
  const fixtures: Record<string, unknown> = {
    '/v1/user/demo_reader': { user_id: 'u1' }, '/v1/state/nfl': { season: '2026' },
    '/v1/user/u1/leagues/nfl/2026': [{ league_id: 'l1', name: 'One' }, { league_id: 'l2', name: 'Two' }],
    '/v1/league/l1/rosters': [{ roster_id: 1, owner_id: 'u1', players: ['a', 'b'], reserve: ['c'], taxi: ['a'] }, { roster_id: 2, owner_id: 'other', players: ['ignored'] }],
    '/v1/league/l2/rosters': [{ roster_id: 3, owner_id: 'other', co_owners: ['u1'], players: ['a'], reserve: null, taxi: ['d'] }],
  };
  const result = await sleeperContext({ user: 'demo_reader', fetch: async url => { const path = new URL(String(url)).pathname; paths.push(path); assert.ok(path in fixtures); return json(fixtures[path]); } });
  assert.equal(result.season, '2026');
  assert.deepEqual(result.players, [
    { player_id: 'a', memberships: [{ league_id: 'l1', roster_id: 1 }, { league_id: 'l2', roster_id: 3 }] },
    { player_id: 'b', memberships: [{ league_id: 'l1', roster_id: 1 }] },
    { player_id: 'c', memberships: [{ league_id: 'l1', roster_id: 1 }] },
    { player_id: 'd', memberships: [{ league_id: 'l2', roster_id: 3 }] },
  ]);
  assert.equal(result.memberships.length, 2);
  assert.equal(paths.length, 5);
});

test('Sleeper explicit season skips state, empty leagues honest; malformed data fails safely', async () => {
  let calls = 0;
  const result = await sleeperContext({ user: 'demo_reader', season: '2025', fetch: async () => json(++calls === 1 ? { user_id: 'u' } : []) });
  assert.deepEqual(result.players, []); assert.deepEqual(result.memberships, []); assert.equal(calls, 2);
  for (const payload of [null, {}, { user_id: 5 }]) await assert.rejects(sleeperContext({ user: 'x', fetch: async () => json(payload) }), /malformed|not found/i);
});

test('CLI strict options and environment credentials override file', async () => {
  for (const args of [[], ['fetch', 'x'], ['fetch', 'currents', '--query', 'NFL', '--bad', 'x'], ['fetch', 'currents', '--query', 'NFL', '--limit', '3x'], ['context', 'sleeper', '--user', 'x', '--season', 'abc'], ['context', 'sleeper', '--user', 'x', '--user', 'y']]) {
    await assert.rejects(run(args, { env: {}, secrets: '', fetch: async () => { throw new Error('should not request'); } }), /usage|option|limit|season/i);
  }
  const result = await run(['fetch', 'currents', '--query', 'NFL'], { env: { CURRENTS_API_KEY: 'env' }, secrets: 'CURRENTS_API_KEY=file', fetch: async (_, init) => { assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer env'); return json({ news: [] }); } });
  assert.deepEqual(result, { source: 'currents', items: [] });
});

test('Sleeper rejects malformed state, leagues and owned roster player lists', async () => {
  for (const tail of [[{}], [{ season: '2026' }, {}], [{ season: '2026' }, [{ league_id: 'l' }], [{ owner_id: 'u', roster_id: 1, players: 'bad' }]]]) {
    const responses = [{ user_id: 'u' }, ...tail];
    await assert.rejects(sleeperContext({ user: 'x', fetch: async () => json(responses.shift()) }), /malformed/i);
  }
});

test('Sleeper keeps owned memberships when roster is empty', async () => {
  const responses = [{ user_id: 'u' }, [{ league_id: 'l', name: 'League' }], [{ owner_id: 'u', roster_id: 1, players: null }]];
  const result = await sleeperContext({ user: 'x', season: '2026', fetch: async () => json(responses.shift()) });
  assert.deepEqual(result.memberships, [{ league_id: 'l', roster_id: 1, league_name: 'League' }]);
  assert.deepEqual(result.players, []);
});

test('Currents normalizes dates and optional content, preserves identity and raw fields', async () => {
  const records = [
    { id: 'stable', published: '2026-11-04 10:30:00 +0200', title: 'Title', description: 'Summary', url: 'https://example.com/story', image: 'https://example.com/photo.jpg', extra: { kept: true } },
    { id: 'empty', published: 'not a date', title: 2, description: {}, url: 'javascript:alert(1)', image: 'None' },
    { id: 'missing-date', url: 'https://user:password@example.com', image: 'file:///tmp/a' },
    { id: 'empty-media', published: null, image: '' },
  ];
  const result = await fetchCurrents({ query: 'NFL', key: 'x', fetch: async () => json({ news: records }) });
  assert.deepEqual(result.items[0], { source: 'currents', id: 'stable', publishedAt: '2026-11-04T08:30:00.000Z', title: 'Title', text: 'Summary', links: ['https://example.com/story'], media: ['https://example.com/photo.jpg'], fetchedAt: result.items[0].fetchedAt, raw: records[0] });
  for (const item of result.items.slice(1)) {
    assert.equal(item.publishedAt, null);
    assert.equal(item.title, '');
    assert.equal(item.text, '');
    assert.deepEqual(item.links, []);
    assert.deepEqual(item.media, []);
  }
  assert.equal(new Set(result.items.map(i => i.fetchedAt)).size, 1);
  assert.deepEqual(result.items.map(i => i.id), ['stable', 'empty', 'missing-date', 'empty-media']);
});

test('Currents rejects missing or malformed IDs for the whole returned batch', async () => {
  for (const id of [undefined, null, '', ' ', 3, {}]) {
    await assert.rejects(fetchCurrents({ query: 'NFL', key: 'x', fetch: async () => json({ news: [article, { id }] }) }), /malformed/i);
  }
});

test('offline fixture is provider payload, bounded, credential-free, and never requests', async () => {
  const result = await run(['fetch', 'currents', '--fixture', 'test/fixtures/currents.json', '--limit', '1'], { env: {}, fetch: async () => { assert.fail('fixture must not request'); } });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, 'synthetic-1');
  assert.equal(result.items[0].publishedAt, '2026-11-04T10:00:00.000Z');
  assert.equal(result.items[0].raw.description, 'A synthetic fixture, not reporting.');
});

test('offline unreadable or malformed files fail with sanitized errors', async () => {
  for (const path of ['test/fixtures/missing-secret.json', 'test/fixtures/invalid.json', 'test/fixtures/malformed.json']) {
    await assert.rejects(run(['fetch', 'currents', '--fixture', path], { env: {} }), error => /fixture|malformed/i.test(String(error)) && !String(error).includes(path));
  }
});

test('invalid calendar dates and timezone-free publication values stay null', async () => {
  for (const published of ['2026-02-30T10:00:00Z', '2026-11-04', '2026-11-04T10:00:00', 1793786400]) {
    const result = await fetchCurrents({ query: 'NFL', key: 'x', fetch: async () => json({ news: [{ id: 'a', published }] }) });
    assert.equal(result.items[0].publishedAt, null);
  }
});
