import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const modulePath = '../local-web/auth.js';
test('local transport sends only same-origin secure cookies, never bearer credentials', async () => {
  const {localRequest} = await import(modulePath);
  const calls: any[] = [];
  const fetcher = async (...args: any[]) => { calls.push(args); return {ok:true,json:async()=>({authenticated:true})}; };
  await localRequest('https://phone.test', '/local/pair', {code:'private-code'}, fetcher);
  assert.equal(calls[0][1].credentials, 'same-origin');
  assert.equal(calls[0][1].headers.Authorization, undefined);
  assert.equal(calls[0][0], 'https://phone.test/local/pair');
  for (const path of ['https://evil.test/api/feed','//evil.test/api/feed','/api/../local/pair','/api/feed#token']) {
    await assert.rejects(localRequest('https://phone.test', path, undefined, fetcher));
  }
  await assert.rejects(localRequest('http://phone.test','/api/feed',undefined,fetcher));
  assert.equal(calls.length,1);
});
test('logout waits for pending pairing and stale authentication cannot restore access', async () => {
  const {createLocalSession} = await import(modulePath);
  let complete: any;
  const paths: string[] = [];
  const states: boolean[] = [];
  const session = createLocalSession(async (path: string) => {
    paths.push(path);
    if(path === '/local/pair') await new Promise(resolve => {complete=resolve;});
    return {authenticated:true};
  }, (authenticated: boolean) => states.push(authenticated));
  const pairing = session.pair('private-code');
  const logout = session.logout();
  complete();
  await Promise.all([pairing,logout]);
  assert.deepEqual(paths,['/local/pair','/local/logout']);
  assert.equal(session.authenticated,false);
  assert.ok(!states.includes(true));
});
test('local entry uses device pairing without cloud login', async () => {
  const app = await readFile(new URL('../web/app.js',import.meta.url),'utf8');
  const local = await readFile(new URL('../local-web/auth.js',import.meta.url),'utf8');
  assert.match(app,/config.localDevelopment === true/);
  assert.match(app,/import\('\/local-auth.js'\)/);
  assert.doesNotMatch(app,/firebase|gstatic|Authorization/);
  assert.doesNotMatch(local,/localStorage|sessionStorage|firebasejs|Authorization/);
});
test('local queries and collection names retain their existing encoded forms', async () => {
  const {localRequest} = await import(modulePath);
  let called = '';
  await localRequest('https://phone.test','/api/feed?query=football+news&limit=20',undefined, async (url: string) => {
    called=url; return {ok:true,json:async()=>({items:[]})};
  });
  assert.equal(called,'https://phone.test/api/feed?query=football+news&limit=20');
});
test('restore allows only explicit authenticated responses and failed logout stays locally denied', async () => {
  const {createLocalSession} = await import(modulePath);
  const states: boolean[] = [];
  const session = createLocalSession(async (path: string) => {
    if(path === '/local/logout') throw new Error('offline');
    return {authenticated:path === '/local/session'};
  }, (value: boolean) => states.push(value));
  await session.restore();
  assert.equal(session.authenticated,true);
  await assert.rejects(session.logout());
  assert.equal(session.authenticated,false);
  assert.deepEqual(states,[true,false]);
});
test('pairing UI labels possession access, clears entered code, restores session and signs out', async () => {
  const {initializeLocal} = await import(modulePath);
  class Element {
    children: any[] = []; hidden=false; value=''; textContent=''; disabled=false;
    append(...children: any[]) { this.children.push(...children); }
    replaceChildren(...children: any[]) { this.children=children; }
  }
  const panel = new Element();
  const signout: any = new Element();
  const document = {createElement:()=>new Element(),getElementById:(id: string)=>id==='auth-panel'?panel:signout};
  const oldFetch = globalThis.fetch;
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis,'location');
  const calls: any[] = [];
  globalThis.fetch = (async (url: string, options: any) => {
    calls.push([url,options]);
    return {ok:true,json:async()=>({authenticated:!url.endsWith('/local/session')})};
  }) as any;
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:'https://phone.test'}});
  try {
    const states: boolean[] = [];
    const auth = await initializeLocal({config:{apiOrigin:'https://phone.test'},document,status:()=>{},changed:(value:boolean)=>states.push(value)});
    const form: any = panel.children[0];
    assert.match(form.children[0].textContent,/Anyone with this code/);
    const input=form.children[1].children[0];
    assert.equal(input.type,'password');
    assert.equal(input.autocomplete,'off');
    input.value='private-code';
    const pairing=form.onsubmit({preventDefault(){}});
    assert.equal(input.value,'');
    await pairing;
    assert.equal(panel.hidden,true);
    assert.equal(auth.session.authenticated,true);
    await signout.onclick();
    assert.equal(panel.hidden,false);
    assert.equal(auth.session.authenticated,false);
    assert.deepEqual(states,[false,true,false]);
    assert.equal(calls[1][1].body,JSON.stringify({code:'private-code'}));
  } finally {
    globalThis.fetch=oldFetch;
    if(oldLocation) Object.defineProperty(globalThis,'location',oldLocation); else delete (globalThis as any).location;
  }
});
