import { config } from './config.js';
import { safeLink, feedQuery, sessionBusy } from './helpers.js';

const $ = id => document.getElementById(id);
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
let localTransport;
let generation = 0;
const busy = sessionBusy();
function status(message, error = false) { $('status').textContent = message; $('status').dataset.error = String(error); }
function filters() { return {source: $('source').value || undefined, query: $('query').value.trim() || undefined, limit:Number($('limit').value)}; }
async function request(path, body) {
  const version = generation;
  if (!localTransport?.session.authenticated) throw new Error('Pair this device to read your news.');
  const result = await localTransport.request(path, body);
  if (version !== generation || !localTransport.session.authenticated) throw new Error('Device access changed. Open your library again.');
  return result;
}
async function run(action) {
  const version = generation;
  const token = busy.begin(version);
  if (!token) return;
  document.querySelectorAll('#workspace button').forEach(button => button.disabled = true);
  $('workspace').setAttribute('aria-busy', 'true');
  status('Loading…');
  try { await action(); }
  catch (error) { if (version === generation) status(error.message, true); }
  finally {
    if (busy.finish(token) && version === generation) {
      document.querySelectorAll('#workspace button').forEach(button => button.disabled = false);
      $('workspace').setAttribute('aria-busy', 'false');
    }
  }
}
function renderItems(items) {
  $('feed').replaceChildren();
  if (!items.length) { $('feed').append(node('p', 'No stored news matches. Choose a source and search text, then refresh; or change your filters.')); return; }
  for (const item of items) {
    const article = node('article');
    const date = item.publishedAt && Number.isFinite(Date.parse(item.publishedAt)) ? new Date(item.publishedAt).toLocaleString() : 'Publication date unavailable';
    article.append(node('p', `${item.source === 'youtube' ? 'YouTube' : 'Currents'} / ${date}`, 'meta'), node('h3', item.title || 'Untitled'), node('p', item.text || 'No preview available.'));
    const href = (item.links || []).map(safeLink).find(Boolean);
    if (href) { const link = node('a', 'Open original'); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.referrerPolicy = 'no-referrer'; article.append(link); }
    const feedback = node('div', undefined, 'feedback');
    feedback.setAttribute('role','group'); feedback.setAttribute('aria-label',`Feedback for ${item.title || 'this item'}`);
    for (const action of ['save','dismiss','like','dislike','clear']) {
      const button = node('button', action === 'clear' ? 'Record clear' : action[0].toUpperCase() + action.slice(1));
      button.type = 'button';
      button.onclick = () => run(async () => {
        await request('/api/feedback', {source:item.source, id:item.id, action});
        history.open = true;
        await showHistory();
        status(`Recorded ${action}. This does not change your feed or article retention.`);
      });
      feedback.append(button);
    }
    const history = node('details');
    const summary = node('summary', 'Feedback history');
    const events = node('div');
    async function showHistory() {
      const params = new URLSearchParams({source:item.source,id:item.id,limit:'20'});
      const result = await request(`/api/feedback?${params}`);
      events.replaceChildren();
      if (!result.events.length) events.append(node('p','No feedback recorded.'));
      else { const list = node('ol'); for (const event of result.events) list.append(node('li', `${event.action} / ${new Date(event.createdAt).toLocaleString()}`)); events.append(list); }
    }
    history.append(summary, events);
    history.addEventListener('toggle', () => { if (history.open && !events.childNodes.length) run(async () => {await showHistory(); status('Showing up to 20 recent feedback events.');}); });
    article.append(feedback, history);
    $('feed').append(article);
  }
}
async function loadFeed() {
  const result = await request(`/api/feed?${feedQuery(filters())}`);
  renderItems(result.items);
  status(`${result.items.length} stored ${result.items.length === 1 ? 'item' : 'items'} shown. Reading does not call providers.`);
}
async function loadCollections() {
  const result = await request('/api/collections');
  $('collections').replaceChildren(new Option('Choose a collection',''));
  for (const collection of result.collections) $('collections').append(new Option(collection.name, collection.name));
}
$('filters').onsubmit = event => { event.preventDefault(); run(loadFeed); };
$('refresh').onclick = () => run(async () => {
  const current = filters();
  if (!current.source || !current.query) throw new Error('Choose Currents or YouTube and enter search text before refreshing.');
  const result = await request('/api/refresh', current);
  await loadFeed();
  status(`Refresh complete: ${result.stored} items stored. This used one refresh attempt.`);
});
$('save-collection').onsubmit = event => { event.preventDefault(); run(async () => {
  const name = $('collection-name').value.trim();
  if (!name) throw new Error('Enter a collection name.');
  await request('/api/collections', {name, ...filters()});
  await loadCollections();
  $('collections').value = name;
  status('Current filters saved. A matching name replaces the previous filters.');
}); };
$('load-collection').onsubmit = event => { event.preventDefault(); run(async () => {
  const name = $('collections').value;
  if (!name) throw new Error('Choose a saved collection.');
  const result = await request(`/api/collections/${encodeURIComponent(name)}`);
  $('source').value = result.source || '';
  $('query').value = result.query || '';
  $('collection-name').value = result.name;
  $('limit').value = result.limit;
  await loadFeed();
}); };
async function initialize() {
  if (config.localDevelopment === true) {
    try {
      const {initializeLocal} = await import('/local-auth.js');
      // Restoration may notify before the transport is assigned; load after setup.
      let ready = false;
      const changed = authenticated => {
        generation++;
        $('workspace').hidden = true;
        $('feed').replaceChildren();
        $('collections').replaceChildren();
        if (!authenticated) { status('Local device unpaired. Enter the private pairing code.'); return; }
        if (ready) openLocalLibrary();
      };
      const openLocalLibrary = () => run(async () => {
        await loadFeed();
        await loadCollections();
        $('workspace').hidden = false;
      });
      localTransport = await initializeLocal({config, document, status, changed});
      ready = true;
      if (localTransport.session.authenticated) await openLocalLibrary();
    } catch { status('Local device access could not load. Check the HTTPS origin and reload.', true); }
    return;
  }
  status('Start the local server to pair this device.', true);
}
initialize();
