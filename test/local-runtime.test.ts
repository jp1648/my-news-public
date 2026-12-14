import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalHandler, localHost } from '../src/local-runtime.ts';
const origin='https://127.0.0.1:8443';
const request=(path:string,options:any={})=>new Request(origin+path,{...options,headers:{host:'127.0.0.1:8443',...options.headers}});
test('loopback by default; private bind hosts only',()=>{assert.equal(localHost(),'127.0.0.1');for(const h of ['localhost','127.0.0.1','192.168.0.2','10.0.0.2','172.16.0.1'])assert.equal(localHost(h),h);for(const h of ['0.0.0.0','8.8.8.8','192.168.1.999','host.invalid','172.32.0.1'])assert.throws(()=>localHost(h));});
test('pairing, cookie session, strict origin/host, logout, expiry and bounded attempts',async()=>{
 let now=0;const handler=createLocalHandler({origin,code:'a'.repeat(48),store:{feed:()=>[]},fetchSource:async()=>{throw Error()},clock:()=>now,assets:{'/':'ok'}});
 const post=(path:string,body:any,headers:any={})=>handler(request(path,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(body)}));
 assert.equal((await handler(request('/api/feed'))).status,401);
 assert.equal((await post('/local/pair',{code:'a'.repeat(48)},{origin:'https://evil.invalid'})).status,403);
 assert.equal((await handler(request('/',{headers:{host:'evil.invalid'}}))).status,403);
 assert.equal((await handler(request('/secrets.txt'))).status,404);
 assert.equal((await post('/local/pair',{code:'a'.repeat(9000)})).status,413);
 const paired=await post('/local/pair',{code:'a'.repeat(48)});assert.equal(paired.status,200);const cookie=paired.headers.get('set-cookie')!;assert.match(cookie,/Secure; HttpOnly; SameSite=Strict/);
 const headers={cookie:cookie.split(';')[0]};assert.equal((await handler(request('/api/feed?limit=1',{headers}))).status,200);
 const config=await(await handler(request('/config.js'))).text();assert.match(config,/export const config/);assert.match(config,/localDevelopment/);
 assert.deepEqual(await(await handler(request('/local/session',{headers}))).json(),{authenticated:true});
 assert.equal((await post('/local/logout',{},headers)).status,200);assert.equal((await handler(request('/api/feed',{headers}))).status,401);
 for(let i=0;i<8;i++)await post('/local/pair',{code:'wrong'});assert.equal((await post('/local/pair',{code:'a'.repeat(48)})).status,429);
 now+=60001;const again=await post('/local/pair',{code:'a'.repeat(48)});const expired={cookie:again.headers.get('set-cookie')!.split(';')[0]};now+=8*3600000;assert.equal((await handler(request('/api/feed',{headers:expired}))).status,401);
});
test('handler construction refuses plaintext, remote origins and weak pairing codes',()=>{
 const options={store:{},fetchSource:async()=>({}),code:'x'.repeat(48)};
 for(const origin of ['http://127.0.0.1:8443','https://evil.invalid','https://8.8.8.8'])assert.throws(()=>createLocalHandler({...options,origin}));
 assert.throws(()=>createLocalHandler({...options,origin,code:''}));
});
