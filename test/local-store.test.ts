import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createLocalStore } from '../src/local-store.ts';
test('local data and failed-attempt reservations persist, collections bounded, synthetic seed only once',()=>{
 mkdirSync('.tmp',{recursive:true});
 const dir=mkdtempSync('.tmp/local-store-');let now=Date.now();const path=dir+'/library.sqlite';
 try {let store=createLocalStore(path,()=>now);assert.match(store.feed('',{limit:20})[0].title,/synthetic/i);store.reserve('');store.appendFeedback('','currents','local-synthetic-sample','save');store.close();store=createLocalStore(path,()=>now);assert.equal(store.feedback('',{limit:20})[0].action,'save');assert.throws(()=>store.reserve(''),/30 seconds/);for(let i=0;i<19;i++){now+=30000;store.reserve('');}now+=30000;assert.throws(()=>store.reserve(''),/20 refresh/);for(let i=0;i<100;i++)store.putCollection('',String(i),{limit:20});assert.throws(()=>store.putCollection('','overflow',{limit:20}),/100/);store.putCollection('','0',{limit:1});assert.equal(statSync(path).mode&0o777,0o600);store.close();}finally{rmSync(dir,{recursive:true,force:true});}
});
test('feedback ordering uses timestamp first when clock moves backwards',()=>{
 mkdirSync('.tmp',{recursive:true});
 const dir=mkdtempSync('.tmp/local-order-');let now=Date.now();const store=createLocalStore(dir+'/db',()=>now);
 try{const first=store.appendFeedback('','currents','local-synthetic-sample','save');now-=1000;store.appendFeedback('','currents','local-synthetic-sample','like');assert.equal(store.feedback('',{limit:20})[0].eventId,first.eventId);}finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
