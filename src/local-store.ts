import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { databasePath } from './library.ts';
import { WebError, updateLibrary, selectFeed, reserveRefresh, type Config } from './web.ts';
import type { NormalizedItem } from './sources.ts';

export function createLocalStore(path='.data/local-web/library.sqlite',clock=Date.now){
 const target=databasePath(path);mkdirSync(dirname(target),{recursive:true,mode:0o700});chmodSync(dirname(target),0o700);
 const db=new DatabaseSync(target);chmodSync(target,0o600);db.exec('PRAGMA temp_store=MEMORY; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS feedback (eventId INTEGER PRIMARY KEY, source TEXT, id TEXT, action TEXT, createdAt TEXT);');
 const read=()=>JSON.parse((db.prepare('SELECT data FROM state WHERE id=1').get()?.data as string)??'{}');
 const change=(fn:(state:any)=>any)=>{db.exec('BEGIN IMMEDIATE');try{const state=read();state.items=updateLibrary(state.items??[],[],clock());const result=fn(state);db.prepare('INSERT INTO state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(JSON.stringify(state));db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
 if(!db.prepare('SELECT 1 FROM state WHERE id=1').get())change(state=>{state.items=updateLibrary([], [{source:'currents',id:'local-synthetic-sample',title:'Synthetic sample — local development only',text:'This is fictional demonstration content, not fetched news. Refresh is manual.',links:[],media:[],publishedAt:new Date(clock()).toISOString(),fetchedAt:new Date(clock()).toISOString(),raw:{}}],clock());});
 return {
  close:()=>db.close(),
  feed:(_uid:string,config:Config)=>selectFeed(read().items??[],config,clock()),
  reserve:(_uid:string)=>change(state=>{state.refresh=reserveRefresh(state.refresh,clock());}),
  storeItems:(_uid:string,items:NormalizedItem[])=>change(state=>{state.items=updateLibrary(state.items,items,clock());}),
  collections:(_uid:string)=>(read().collections??[]).sort((a:any,b:any)=>a.name.localeCompare(b.name)),
  collection:(_uid:string,name:string)=>{const found=(read().collections??[]).find((c:any)=>c.name===name);if(!found)throw new WebError(404,'Collection not found.');return found;},
  putCollection:(_uid:string,name:string,config:Config)=>change(state=>{const all=(state.collections??[]).filter((c:any)=>c.name!==name);if(all.length>=100)throw new WebError(409,'Collection limit of 100 reached.');const value={name,...config};state.collections=[...all,value];return value;}),
  appendFeedback:(_uid:string,source:string,id:string,action:string)=>change(state=>{if(!selectFeed(state.items,{source,limit:200},clock()).some(i=>i.id===id))throw new WebError(404,'Item not found or expired.');const event={eventId:(state.eventId??0)+1,source,id,action,createdAt:new Date(clock()).toISOString()};if(!Number.isSafeInteger(event.eventId))throw new WebError(409,'Feedback capacity reached.');state.eventId=event.eventId;db.prepare('INSERT INTO feedback VALUES(?,?,?,?,?)').run(event.eventId,source,id,action,event.createdAt);return event;}),
  feedback:(_uid:string,{source,id,limit=20}:{source?:string;id?:string;limit?:number})=>db.prepare('SELECT * FROM feedback WHERE (? IS NULL OR source=?) AND (? IS NULL OR id=?) ORDER BY createdAt DESC, eventId DESC LIMIT ?').all(source??null,source??null,id??null,id??null,limit),
 };
}
