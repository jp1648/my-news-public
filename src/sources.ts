import { readFile } from 'node:fs/promises';
import { databasePath, storeItems, listItems, showItem, feedItems, putCollection, listCollections, showCollection, appendFeedback, listFeedback, feedbackActions, type FeedbackAction } from './library.ts';

type Fetch = typeof globalThis.fetch;
type Options = { fetch?: Fetch };
const malformed = () => new Error('Provider returned a malformed payload; try again later.');
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);

export function parseSecrets(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^#\r\n]*))\s*(?:#.*)?$/);
    if (match) values[match[1]] = (match[2] ?? match[3] ?? match[4]).trim();
  }
  return values;
}

async function request(url: URL | string, provider: string, fetch: Fetch, headers?: Record<string, string>): Promise<any> {
  let response: Response;
  try { response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) }); }
  catch { throw new Error(`${provider} network/timeout failure; check connectivity and try again.`); }
  if (!response.ok) {
    if (provider === 'YouTube' && response.status === 403) throw new Error('YouTube credential/access or quota rejected; check the API key, API access and quota before trying again.');
    if (response.status === 401 || response.status === 403) throw new Error(`${provider} credential rejected; check the API key and access.`);
    if (response.status === 429) throw new Error(`${provider} quota/rate limit reached; wait before trying again.`);
    if (response.status === 404) throw new Error(`${provider} user or resource not found; check the identifier.`);
    throw new Error(`${provider} unavailable (HTTP ${response.status}); try again later.`);
  }
  try { return await response.json(); } catch { throw malformed(); }
}

export type NormalizedItem = {
  source: 'currents' | 'youtube';
  id: string;
  publishedAt: string | null;
  title: string;
  text: string;
  links: string[];
  media: string[];
  fetchedAt: string;
  raw: Record<string, unknown>;
};

function safeUrl(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? [url.href] : [];
  } catch { return []; }
}

function publication(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // Currents uses a space-separated timestamp with an explicit numeric timezone.
  const iso = value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/, '$1T$2$3:$4');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(iso)) return null;
  const day = iso.slice(0, 10);
  const calendar = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== day) return null;
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export async function fetchCurrents({ query, limit = 5, key, fixture, fetch = globalThis.fetch }: Options & { query?: string; limit?: number; key?: string; fixture?: string }): Promise<{ source: 'currents'; items: NormalizedItem[] }> {
  if (!fixture && !query?.trim()) throw new Error('A nonempty query is required.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('limit must be an integer from 1 to 20.');
  let body: unknown;
  if (fixture) {
    try { body = JSON.parse(await readFile(fixture, 'utf8')); }
    catch { throw new Error('Cannot read or parse fixture JSON; check the file and format.'); }
  } else {
    if (!key?.trim()) throw new Error('Missing CURRENTS_API_KEY; set it in the environment or repo-root secrets.txt.');
    const url = new URL('https://api.currentsapi.services/v1/search');
    url.search = new URLSearchParams({ keywords: query!, language: 'en', page_size: String(limit) }).toString();
    body = await request(url, 'Currents', fetch, { Authorization: `Bearer ${key}` });
  }
  if (!object(body) || !Array.isArray(body.news) || !body.news.every(record => object(record) && typeof record.id === 'string' && record.id.trim()) || (body.status !== undefined && body.status !== 'ok')) throw malformed();
  const fetchedAt = new Date().toISOString();
  return { source: 'currents', items: body.news.slice(0, limit).map(raw => ({
    source: 'currents', id: raw.id, publishedAt: publication(raw.published),
    title: typeof raw.title === 'string' ? raw.title : '',
    text: typeof raw.description === 'string' ? raw.description : '',
    links: safeUrl(raw.url), media: safeUrl(raw.image), fetchedAt, raw,
  })) };
}

export async function fetchYouTube({ query, limit = 5, key, fixture, fetch = globalThis.fetch }: Options & { query?: string; limit?: number; key?: string; fixture?: string }): Promise<{ source: 'youtube'; items: NormalizedItem[] }> {
  if (!fixture && !query?.trim()) throw new Error('A nonempty query is required.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('limit must be an integer from 1 to 20.');
  let body: unknown;
  if (fixture) {
    try { body = JSON.parse(await readFile(fixture, 'utf8')); }
    catch { throw new Error('Cannot read or parse fixture JSON; check the file and format.'); }
  } else {
    if (!key?.trim()) throw new Error('Missing YOUTUBE_API_KEY; set it in the environment or repo-root secrets.txt.');
    const url = new URL('https://www.googleapis.com/youtube/v3/search');
    url.search = new URLSearchParams({ part: 'snippet', type: 'video', order: 'date', q: query!, maxResults: String(limit), key }).toString();
    body = await request(url, 'YouTube', fetch);
  }
  if (!object(body) || !Array.isArray(body.items) || !body.items.every(record => object(record) && object(record.id) && typeof record.id.videoId === 'string' && record.id.videoId.trim())) throw malformed();
  const fetchedAt = new Date().toISOString();
  return { source: 'youtube', items: body.items.slice(0, limit).map(raw => {
    const snippet = object(raw.snippet) ? raw.snippet : {};
    const watch = new URL('https://www.youtube.com/watch');
    watch.searchParams.set('v', raw.id.videoId);
    return {
      source: 'youtube', id: raw.id.videoId, publishedAt: publication(snippet.publishedAt),
      title: typeof snippet.title === 'string' ? snippet.title : '',
      text: typeof snippet.description === 'string' ? snippet.description : '',
      links: [watch.href], media: safeUrl(snippet.thumbnails?.default?.url), fetchedAt, raw,
    };
  }) };
}

export async function sleeperContext({ user, season, fetch = globalThis.fetch }: Options & { user: string; season?: string }) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(user)) throw new Error('user must be a Sleeper username or ID.');
  if (season !== undefined && !/^\d{4}$/.test(season)) throw new Error('season must be YYYY.');
  const get = (path: string) => request(`https://api.sleeper.app/v1/${path}`, 'Sleeper', fetch);
  const profile = await get(`user/${encodeURIComponent(user)}`);
  if (profile === null) throw new Error('Sleeper user not found; check the username.');
  if (!object(profile) || typeof profile.user_id !== 'string' || !profile.user_id) throw malformed();
  const userId = profile.user_id;
  if (season === undefined) {
    const state = await get('state/nfl');
    if (!object(state) || typeof state.season !== 'string' || !/^\d{4}$/.test(state.season)) throw malformed();
    season = state.season;
  }
  const leagues = await get(`user/${encodeURIComponent(userId)}/leagues/nfl/${season}`);
  if (!Array.isArray(leagues) || !leagues.every(l => object(l) && typeof l.league_id === 'string' && l.league_id)) throw malformed();
  const memberships: { league_id: string; roster_id: number; league_name: string | null }[] = [];
  const players = new Map<string, { league_id: string; roster_id: number }[]>();
  for (const league of leagues) {
    const rosters = await get(`league/${encodeURIComponent(league.league_id)}/rosters`);
    if (!Array.isArray(rosters) || !rosters.every(object)) throw malformed();
    for (const roster of rosters) {
      if (roster.co_owners != null && (!Array.isArray(roster.co_owners) || !roster.co_owners.every((id: unknown) => typeof id === 'string'))) throw malformed();
      if (roster.owner_id !== userId && !roster.co_owners?.includes(userId)) continue;
      if (!Number.isInteger(roster.roster_id)) throw malformed();
      const membership = { league_id: league.league_id as string, roster_id: roster.roster_id as number };
      memberships.push({ ...membership, league_name: typeof league.name === 'string' ? league.name : null });
      const ids = new Set<string>();
      for (const field of ['players', 'reserve', 'taxi']) {
        if (roster[field] == null) continue;
        if (!Array.isArray(roster[field]) || !roster[field].every((id: unknown) => typeof id === 'string' && id)) throw malformed();
        for (const id of roster[field]) ids.add(id);
      }
      for (const id of ids) {
        const existing = players.get(id) ?? [];
        if (!existing.some(m => m.league_id === membership.league_id && m.roster_id === membership.roster_id)) existing.push(membership);
        players.set(id, existing);
      }
    }
  }
  return { source: 'sleeper' as const, user_id: userId, season, memberships, players: [...players].map(([player_id, memberships]) => ({ player_id, memberships })) };
}

export async function run(args: string[], { env = process.env, secrets = '', fetch = globalThis.fetch }: Options & { env?: Record<string, string | undefined>; secrets?: string } = {}) {
  if (args[0] === 'feedback') {
    const command = args[1];
    if (command !== 'set' && command !== 'list') throw new Error('Usage: feedback set SOURCE ID ACTION [--db PATH] | feedback list [--source SOURCE] [--id ID] [--limit 1..20] [--db PATH]');
    const options: Record<string, string> = {};
    const rest = args.slice(command === 'set' ? 5 : 2);
    const allowed = command === 'set' ? ['--db'] : ['--source', '--id', '--limit', '--db'];
    for (let i = 0; i < rest.length; i += 2) {
      const key = rest[i], value = rest[i + 1];
      if (!allowed.includes(key) || key in options || !value || value.startsWith('--')) throw new Error('Invalid, duplicate, or missing option; check feedback usage.');
      options[key] = value;
    }
    const source = command === 'set' ? args[2] : options['--source'];
    const id = command === 'set' ? args[3] : options['--id'];
    if ((command === 'set' || source !== undefined) && source !== 'currents' && source !== 'youtube') throw new Error('source must be currents or youtube.');
    if ((command === 'set' || id !== undefined) && (!id?.trim() || /[\x00-\x1f\x7f]/.test(id) || id.startsWith('--'))) throw new Error('ID must be nonblank text without control characters or leading --.');
    if (command === 'set' && !feedbackActions.includes(args[4] as FeedbackAction)) throw new Error('action must be save, dismiss, like, dislike, or clear.');
    const limit = options['--limit'] === undefined ? 20 : Number(options['--limit']);
    if ((options['--limit'] !== undefined && !/^\d+$/.test(options['--limit'])) || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('limit must be an integer from 1 to 20.');
    const db = databasePath(options['--db']);
    if (command === 'set') return appendFeedback(db, source!, id!, args[4] as FeedbackAction);
    return { events: listFeedback(db, { source, id, limit }) };
  }
  if (args[0] === 'feed' || args[0] === 'collection') {
    const feed = args[0] === 'feed';
    const action = args[1];
    if (!feed && !['put', 'list', 'show'].includes(action)) throw new Error('Usage: collection (put NAME | list | show NAME) [--db PATH]');
    const name = !feed && action !== 'list' ? args[2] : undefined;
    const validName = (value: string | undefined) => typeof value === 'string' && value.trim() === value && value.length >= 1 && value.length <= 100 && !/[\x00-\x1f\x7f]/.test(value) && !value.startsWith('--');
    if (!feed && action !== 'list' && !validName(name)) throw new Error('Collection name must be 1–100 characters, without surrounding whitespace or control characters.');
    const allowed = feed ? ['--source', '--query', '--limit', '--collection', '--db'] : action === 'put' ? ['--source', '--query', '--limit', '--db'] : ['--db'];
    const options: Record<string, string> = {};
    const rest = args.slice(feed ? 1 : action === 'list' ? 2 : 3);
    for (let i = 0; i < rest.length; i += 2) {
      const key = rest[i], value = rest[i + 1];
      if (!allowed.includes(key) || key in options || !value || value.startsWith('--')) throw new Error('Invalid, duplicate, or missing option; check command usage.');
      options[key] = value;
    }
    const source = options['--source'];
    const query = options['--query'];
    const limit = options['--limit'] === undefined ? 20 : Number(options['--limit']);
    if (source !== undefined && source !== 'currents' && source !== 'youtube') throw new Error('source must be currents or youtube.');
    if (query !== undefined && !query.trim()) throw new Error('query must be nonempty text.');
    if ((options['--limit'] !== undefined && !/^\d+$/.test(options['--limit'])) || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('limit must be an integer from 1 to 20.');
    if (options['--collection'] !== undefined && (!validName(options['--collection']) || ['--source', '--query', '--limit'].some(key => key in options))) throw new Error('Use a valid collection name without direct source/query/limit options.');
    const db = databasePath(options['--db']);
    const config = { ...(source === undefined ? {} : { source: source as 'currents' | 'youtube' }), ...(query === undefined ? {} : { query }), limit };
    if (feed) return { items: feedItems(db, options['--collection'] === undefined ? config : showCollection(db, options['--collection'])) };
    if (action === 'put') return putCollection(db, name!, config);
    if (action === 'list') return { collections: listCollections(db) };
    return showCollection(db, name!);
  }
  if (args[0] === 'capabilities') {
    if (args.length !== 1) throw new Error('Usage: capabilities');
    return {
      currents: { content: 'Article titles, description previews and public links; no full article scraping.' },
      youtube: { content: 'Public video metadata, watch links and optional thumbnail URLs; no playback, downloads, private videos or subscriptions.' },
      sleeper: { content: 'Public NFL roster context only; not a news source.' },
    };
  }
  if (['refresh', 'list', 'show'].includes(args[0])) {
    const command = args[0];
    if (command === 'refresh' && !['currents', 'youtube'].includes(args[1])) throw new Error('Usage: refresh (currents|youtube) (--query TEXT | --fixture PATH) [--limit 1..20] [--db PATH]');
    if (command === 'show' && (!args[1] || args[1].startsWith('--') || !args[2] || args[2].startsWith('--'))) throw new Error('Usage: show SOURCE ID [--raw] [--db PATH]');
    const options: Record<string, string> = {};
    let raw = false;
    const rest = args.slice(command === 'list' ? 1 : command === 'show' ? 3 : 2);
    const allowed = command === 'refresh' ? ['--query', '--fixture', '--limit', '--db'] : command === 'list' ? ['--limit', '--db'] : ['--db'];
    for (let i = 0; i < rest.length; i++) {
      const name = rest[i];
      if (command === 'show' && name === '--raw' && !raw) { raw = true; continue; }
      const value = rest[++i];
      if (!allowed.includes(name) || name in options || !value || value.startsWith('--')) throw new Error('Invalid, duplicate, or missing option; check command usage.');
      options[name] = value;
    }
    const limit = options['--limit'] === undefined ? (command === 'refresh' ? 5 : 20) : Number(options['--limit']);
    if ((options['--limit'] !== undefined && !/^\d+$/.test(options['--limit'])) || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('limit must be an integer from 1 to 20.');
    const db = databasePath(options['--db']);
    if (command === 'list') return { items: listItems(db, limit) };
    if (command === 'show') return showItem(db, args[1], args[2], raw);
    const youtube = args[1] === 'youtube';
    const keyName = youtube ? 'YOUTUBE_API_KEY' : 'CURRENTS_API_KEY';
    const result = await (youtube ? fetchYouTube : fetchCurrents)({ fixture: options['--fixture'], query: options['--query'], limit, key: env[keyName] ?? parseSecrets(secrets)[keyName], fetch });
    storeItems(db, result.items);
    return { source: result.source, stored: result.items.length };
  }
  const [command, provider, ...rest] = args;
  const news = command === 'fetch' && ['currents', 'youtube'].includes(provider);
  const sleeper = command === 'context' && provider === 'sleeper';
  if (!news && !sleeper) throw new Error('Usage: fetch (currents|youtube) (--query TEXT | --fixture PATH) [--limit 1..20] | context sleeper --user NAME [--season YYYY]');
  const allowed = news ? ['--query', '--limit', '--fixture'] : ['--user', '--season'];
  const options: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i], value = rest[i + 1];
    if (!allowed.includes(name) || name in options || !value || value.startsWith('--')) throw new Error('Invalid, duplicate, or missing option; check command usage.');
    options[name] = value;
  }
  if (news) {
    if (options['--limit'] !== undefined && !/^\d+$/.test(options['--limit'])) throw new Error('limit must be an integer from 1 to 20.');
    const keyName = provider === 'youtube' ? 'YOUTUBE_API_KEY' : 'CURRENTS_API_KEY';
    return (provider === 'youtube' ? fetchYouTube : fetchCurrents)({ fixture: options['--fixture'], query: options['--query'], limit: options['--limit'] === undefined ? 5 : Number(options['--limit']), key: env[keyName] ?? parseSecrets(secrets)[keyName], fetch });
  }
  if (!options['--user']) throw new Error('Missing --user option.');
  return sleeperContext({ user: options['--user'], season: options['--season'], fetch });
}
