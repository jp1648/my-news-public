import test from 'node:test';
import assert from 'node:assert/strict';
import { boundedFetch } from '../src/bounded-fetch.ts';
test('upstream body cap refuses oversized streaming data and preserves normal metadata',async()=>{
 const small=boundedFetch(async()=>new Response('{"ok":true}'));assert.deepEqual(await(await small('https://example.com')).json(),{ok:true});
 const big=boundedFetch(async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(1048577));c.close();}})));await assert.rejects(()=>big('https://example.com'),/size/);
});
