import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, updateLibrary, selectFeed, reserveRefresh } from '../src/web.ts';
const item = (id:string, publishedAt:string|null='2026-11-05T00:00:00Z', title='News') => ({source:'currents',id,publishedAt,title,text:'Preview',links:[],media:[],fetchedAt:'2026-11-05T00:00:00Z',raw:{}});
const now = Date.parse('2026-11-05T12:00:00Z');
test('library expiry, literal ASCII filtering before limit, chronological ordering and raw exclusion', () => {
 const items=updateLibrary([], [item('z',null),item('b','2026-11-04T00:00:00Z','100% MATCH'),item('a',undefined,'other')],now);
 assert.deepEqual(selectFeed(items,{query:'% match',limit:1},now).map(x=>x.id),['b']);
 assert.deepEqual(selectFeed(items,{limit:20},now).map(x=>x.id),['a','b','z']);
 assert.ok(!('raw' in items[0]));
 assert.equal(selectFeed(items,{limit:20},now+31*86400000).length,0);
});
test('whole batches reject size and active capacity without partial changes',()=>{
 const current=Array.from({length:200},(_,i)=>item(String(i)));
 assert.throws(()=>updateLibrary(current,[item('new')],now),/200/);
 assert.equal(current.length,200);
 assert.throws(()=>updateLibrary([], [{...item('a'),raw:{large:'x'.repeat(33000)}}],now),/size/);
});
test('reservation persists failed attempts, daily cap and cooldown',()=>{
 const first=reserveRefresh(undefined,now);
 assert.equal(first.count,1);
 assert.throws(()=>reserveRefresh(first,now+29999),/30 seconds/);
 assert.throws(()=>reserveRefresh({...first,count:20},now+30000),/20/);
 assert.equal(reserveRefresh({...first,count:20},now+86400000).count,1);
});
const identity={uid:'owner',email:'owner@example.com',email_verified:true,firebase:{sign_in_provider:'google.com'}};
function setup(overrides:any={}) {
 let reads=0, reserves=0, fetches=0;
 const handler=createHandler({allowedEmail:identity.email,origins:['https://private.example'],verifyToken:async()=>identity,store:{feed:async()=>{reads++;return[]},reserve:async()=>{reserves++},storeItems:async()=>{}},fetchSource:async()=>{fetches++;throw Error('secret upstream URL')},...overrides});
 const call=(path='/api/feed',init:any={})=>handler(new Request('https://api.example'+path,{headers:{authorization:'Bearer good',...init.headers},...init}));
 return {call,counts:()=>({reads,reserves,fetches})};
}
test('owner auth fails closed before storage, rejects non-Google and sanitizes verifier errors',async()=>{
 for(const bad of [{...identity,email:'other@example.com'},{...identity,email_verified:false},{...identity,firebase:{sign_in_provider:'password'}},null]){
 const s=setup({verifyToken:async()=>bad});assert.equal((await s.call()).status,403);assert.equal(s.counts().reads,0);
 }
 const s=setup({verifyToken:async()=>{throw Error('secret')}});const r=await s.call();assert.equal(r.status,401);assert.ok(!(await r.text()).includes('secret'));
 assert.equal((await setup({allowedEmail:''}).call()).status,403);
 assert.equal((await setup().call('/api/feed',{headers:{}})).status,401);
});
test('request validation rejects unknown fields, paths, sources, limits and oversized bodies before reserve',async()=>{
 const s=setup();
 for(const path of ['/api/feed?limit=21','/api/feed?source=x','/api/feed?db=secret','/api/feed?limit=1&limit=2','/api/feed?collection=a&query=b'])assert.equal((await s.call(path)).status,400);
 for(const body of [{source:'currents',query:'x',fixture:'file'},{source:'x',query:'x'},{source:'currents',query:'x'.repeat(201)}]) assert.equal((await s.call('/api/refresh',{method:'POST',headers:{authorization:'Bearer good','content-type':'application/json'},body:JSON.stringify(body)})).status,400);
 assert.equal(s.counts().reserves,0);
 assert.equal((await s.call('/api/raw')).status,404);
});
test('refresh reserves once before a failing provider and returns sanitized error; CORS is not auth',async()=>{
 const s=setup(); const r=await s.call('/api/refresh',{method:'POST',headers:{authorization:'Bearer good','content-type':'application/json'},body:JSON.stringify({source:'currents',query:'hello'})});
 assert.equal(r.status,502);assert.deepEqual(s.counts(),{reads:0,reserves:1,fetches:1});assert.ok(!(await r.text()).includes('secret'));assert.equal(r.headers.get('cache-control'),'no-store');
 const denied=await s.call('/api/feed',{headers:{origin:'https://evil.example'}});assert.equal(denied.status,403);
});
test('body byte ceiling and unsupported methods/types are rejected without provider/storage calls',async()=>{
 const s=setup();
 assert.equal((await s.call('/api/refresh',{method:'POST',headers:{authorization:'Bearer good','content-type':'application/json'},body:JSON.stringify({query:'é'.repeat(5000)})})).status,413);
 assert.equal((await s.call('/api/refresh',{method:'POST',body:'{}'})).status,415);
 assert.equal((await s.call('/api/feed',{method:'DELETE'})).status,405);
 assert.deepEqual(s.counts(),{reads:0,reserves:0,fetches:0});
});
test('collection filter config and explicit feedback roundtrip use authorized UID, never client identity',async()=>{
 let saved:any;const events:any[]=[];const handler=createHandler({allowedEmail:identity.email,verifyToken:async()=>identity,fetchSource:async()=>{throw Error('should not fetch')},store:{
 putCollection:async(uid:string,name:string,c:any)=>{assert.equal(uid,'owner');return saved={name,...c};},
 collection:async()=>saved,collections:async()=>[saved],feed:async(uid:string,c:any)=>{assert.equal(uid,'owner');assert.equal(c.query,'literal%');return[];},
 appendFeedback:async(uid:string,source:string,id:string,action:string)=>{assert.equal(uid,'owner');const e={eventId:events.length+1,source,id,action,createdAt:'2026-11-05T00:00:00Z'};events.unshift(e);return e;},feedback:async()=>events
 }});
 const call=(path:string,body?:any)=>handler(new Request('https://api.example'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer good','content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}));
 assert.equal((await call('/api/collections',{name:'A B',query:'literal%',limit:2})).status,200);
 assert.deepEqual(await(await call('/api/collections/A%20B')).json(),{name:'A B',query:'literal%',limit:2});
 assert.equal((await call('/api/feed?collection=A%20B')).status,200);
 for(const action of ['save','save','clear'])assert.equal((await call('/api/feedback',{source:'currents',id:'a',action})).status,200);
 assert.deepEqual((await(await call('/api/feedback')).json()).events.map((e:any)=>e.action),['clear','save','save']);
 assert.equal((await call('/api/feedback',{source:'currents',id:'a',action:'save',uid:'different'})).status,400);
});
test('datastore failures never expose their error bodies',async()=>{
 const s=setup({store:{feed:async()=>{throw Error('secret datastore URL')}}});const r=await s.call();assert.equal(r.status,500);assert.ok(!(await r.text()).includes('secret'));
});
test('collection names and feedback IDs retain CLI rejection of leading option markers',async()=>{
 const s=setup();for(const [path,body]of [['/api/collections',{name:'--bad'}],['/api/feedback',{source:'currents',id:'--bad',action:'save'}]]as any)assert.equal((await s.call(path,{method:'POST',headers:{authorization:'Bearer good','content-type':'application/json'},body:JSON.stringify(body)})).status,400);
 for(const path of ['/api/collections/--bad','/api/feed?collection=--bad','/api/feedback?id=--bad'])assert.equal((await s.call(path)).status,400);
});
test('incoming records older than thirty days never enter active library',()=>{
 assert.equal(updateLibrary([], [{...item('old'),fetchedAt:'2026-10-01T00:00:00Z'}],now).length,0);
});
