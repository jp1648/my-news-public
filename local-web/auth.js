export async function localRequest(origin, path, body, fetcher = fetch) {
  const base = new URL(origin);
  const url = new URL(path, base);
  if (base.protocol !== 'https:' || base.username || base.password || base.origin !== origin ||
      !/^\/(?:api|local)\//.test(path) || path.includes('\\') || url.hash ||
      url.pathname !== path.split('?')[0] || url.origin !== origin) {
    throw new Error('Local development requires the same HTTPS origin.');
  }
  let response;
  try {
    response = await fetcher(url.href, {
      method: body === undefined ? 'GET' : 'POST', credentials:'same-origin', cache:'no-store',
      headers: body === undefined ? {} : {'Content-Type':'application/json'},
      ...(body === undefined ? {} : {body:JSON.stringify(body)}), signal:AbortSignal.timeout(20000)
    });
  } catch { throw new Error('Local connection interrupted. Check Wi-Fi; requests are not retried automatically.'); }
  if (!response.ok) {
    throw new Error(response.status === 401 ? 'Pair this device again to continue.' : response.status === 429 ? 'Request limit reached. Wait before trying again; refresh allows 20 attempts per day.' : response.status === 409 ? 'The local library is full. Wait for older items to expire.' : response.status === 400 ? 'Check your code or request fields and try again.' : 'Local request denied or unavailable.');
  }
  try { return await response.json(); } catch { throw new Error('The local service returned an unreadable response.'); }
}

export function createLocalSession(request, changed) {
  let authenticated = false;
  let generation = 0;
  let pending = Promise.resolve();
  function authenticate(path, body) {
    const version = ++generation;
    pending = request(path, body).then(result => {
      if (version !== generation) return;
      authenticated = result.authenticated === true;
      changed(authenticated);
    });
    return pending;
  }
  return {
    get authenticated() { return authenticated; },
    restore: () => authenticate('/local/session'),
    pair: code => authenticate('/local/pair', {code}),
    async logout() {
      generation++;
      authenticated = false;
      changed(false);
      await pending.catch(() => {});
      await request('/local/logout', {});
    }
  };
}

export async function initializeLocal({config, document, status, changed}) {
  if (config.apiOrigin !== globalThis.location.origin) throw new Error('Local origin mismatch.');
  const panel = document.getElementById('auth-panel');
  const form = document.createElement('form');
  const note = document.createElement('p');
  note.textContent = 'Enter the pairing code from the device running My News. Anyone with this code can access your library. Local data does not sync to the cloud.';
  const label = document.createElement('label');
  label.textContent = 'Device pairing code';
  const input = document.createElement('input');
  input.type = 'password'; input.required = true; input.autocomplete = 'off'; input.maxLength = 128;
  label.append(input);
  const submit = document.createElement('button');
  submit.type = 'submit'; submit.textContent = 'Pair this device';
  form.append(note, label, submit);
  panel.replaceChildren(form);
  const request = (path, body) => localRequest(config.apiOrigin, path, body);
  const session = createLocalSession(request, authenticated => {
    panel.hidden = authenticated;
    document.getElementById('signout').hidden = !authenticated;
    changed(authenticated);
  });
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    const code = input.value;
    input.value = '';
    try { await session.pair(code); }
    catch (error) { status(error.message, true); }
    finally { submit.disabled = false; }
  };
  document.getElementById('signout').onclick = async () => {
    submit.disabled = true;
    try { await session.logout(); }
    catch { status('Local sign-out could not be confirmed. Close this browser and stop the local server to invalidate its sessions.', true); }
    finally { submit.disabled = false; }
  };
  await session.restore();
  return {session, request};
}
