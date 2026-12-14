import type { NormalizedItem } from './sources.ts';
export class WebError extends Error { status: number; constructor(status:number,message:string){super(message);this.status=status;} }
const reject=(message='Invalid request.')=>{throw new WebError(400,message)};
export type Config={source?:string;query?:string;limit:number};
export type Content=Omit<NormalizedItem,'raw'>;
const active=(items:Content[],now:number)=>items.filter(i=>Date.parse(i.fetchedAt)>now-30*86400000);
export function updateLibrary(current:Content[],batch:NormalizedItem[],now:number):Content[]{
 if(!Array.isArray(batch)||batch.length>20)throw new WebError(502,'Provider batch exceeds size limits.');
 const next=new Map(active(current,now).map(i=>[JSON.stringify([i.source,i.id]),i]));
 for(const item of batch){
  const {raw,...content}=item;
  if(!['currents','youtube'].includes(item.source)||typeof item.id!=='string'||!item.id.trim()||item.id.length>512||!Number.isFinite(Date.parse(item.fetchedAt))||typeof item.title!=='string'||typeof item.text!=='string'||(item.publishedAt!==null&&!Number.isFinite(Date.parse(item.publishedAt)))||!Array.isArray(item.links)||!Array.isArray(item.media)||Buffer.byteLength(JSON.stringify(content))>3000||Buffer.byteLength(JSON.stringify(raw??null))>32000)throw new WebError(502,'Provider record exceeds size limits.');
  if(Date.parse(item.fetchedAt)>now-30*86400000)next.set(JSON.stringify([item.source,item.id]),content);
 }
 if(next.size>200)throw new WebError(409,'Library limit of 200 active items reached; wait for expiry before refreshing.');
 return [...next.values()];
}
const fold=(s:string)=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
export function selectFeed(items:Content[],config:Config,now:number){
 return active(items,now).filter(i=>(!config.source||i.source===config.source)&&(!config.query||[i.title,i.text].some(t=>fold(t).includes(fold(config.query!))))).sort((a,b)=>{const ap=a.publishedAt??'',bp=b.publishedAt??'';return ap===bp?(a.source===b.source?(a.id<b.id?-1:a.id>b.id?1:0):a.source<b.source?-1:1):ap>bp?-1:1}).slice(0,config.limit);
}
export function reserveRefresh(previous:{day:string;count:number;last:number}|undefined,now:number){
 const day=new Date(now).toISOString().slice(0,10);
 if(previous&&now-previous.last<30000)throw new WebError(429,'Wait 30 seconds between refresh attempts.');
 const count=previous?.day===day?previous.count:0;
 if(count>=20)throw new WebError(429,'Daily limit of 20 refresh attempts reached.');
 return {day,count:count+1,last:now};
}
function text(v:any,max:number,required=false){if(v===undefined&&!required)return undefined;if(typeof v!=='string'||!v.trim()||v.length>max||/[\x00-\x1f\x7f]/.test(v))reject();return v as string;}
function nameText(v:any,max:number){const result=text(v,max,true)!;if(result.startsWith('--')||result.trim()!==result)reject();return result;}
function idText(v:any){const result=text(v,512,true)!;if(result.startsWith('--'))reject();return result;}
function source(v:any,required=false){if(v===undefined&&!required)return undefined;if(!['currents','youtube'].includes(v))reject('source must be currents or youtube.');return v as string;}
function config(v:any):Config{const limit=v.limit===undefined?20:Number(v.limit);if(!/^\d+$/.test(String(v.limit??20))||!Number.isInteger(limit)||limit<1||limit>20)reject('limit must be 1..20.');return {...(v.source===undefined?{}:{source:source(v.source)}),...(v.query===undefined?{}:{query:text(v.query,200)}),limit};}
function keys(v:any,allowed:string[]){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!allowed.includes(k)))reject();}
export function createHandler({store,verifyToken,fetchSource,allowedEmail,origins=[]}:{store:any;verifyToken:(token:string)=>Promise<any>;fetchSource:(options:any)=>Promise<any>;allowedEmail:string;origins?:string[]}){
 return async(request:Request):Promise<Response>=>{
  const origin=request.headers.get('origin');const headers:Record<string,string>={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff',Vary:'Origin'};
  if(origin&&origins.includes(origin))headers['Access-Control-Allow-Origin']=origin;
  const respond=(status:number,data:any)=>new Response(JSON.stringify(data),{status,headers});
  try{
   if(origin&&!origins.includes(origin))throw new WebError(403,'Origin not allowed.');
   if(request.method==='OPTIONS'){headers['Access-Control-Allow-Headers']='Authorization, Content-Type';headers['Access-Control-Allow-Methods']='GET, POST, OPTIONS';return respond(200,{});}
   const bearer=request.headers.get('authorization');if(!bearer||!/^Bearer [^\s]{1,8192}$/.test(bearer))throw new WebError(401,'Authentication required.');
   let user:any;try{user=await verifyToken(bearer.slice(7));}catch{throw new WebError(401,'Authentication required.');}
   if(!allowedEmail?.trim()||!user?.uid||user.email!==allowedEmail||user.email_verified!==true||user.firebase?.sign_in_provider!=='google.com')throw new WebError(403,'Owner access required.');
   const uid=user.uid;const url=new URL(request.url);if(url.href.length>4096)reject();
   if(!['GET','POST'].includes(request.method))throw new WebError(405,'Method not allowed.');
   const query:any={};for(const [k,v]of url.searchParams){if(k in query)reject();query[k]=v;}
   let body:any={};if(request.method==='POST'){
    if(request.headers.get('content-type')?.split(';')[0]!=='application/json')throw new WebError(415,'Use application/json.');
    let bytes=0;const chunks:Uint8Array[]=[];const reader=request.body?.getReader();if(reader)try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>8192){await reader.cancel();throw new WebError(413,'Request body too large.');}chunks.push(value);}}finally{reader.releaseLock();}
    try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{reject('Invalid JSON.');}
    keys(query,[]);
   }
   const get=request.method==='GET';const path=url.pathname;
   if(path==='/api/feed'&&get){keys(query,['source','query','limit','collection']);if(query.collection!==undefined){if(Object.keys(query).length!==1)reject();return respond(200,{items:await store.feed(uid,await store.collection(uid,nameText(query.collection,100))) });}return respond(200,{items:await store.feed(uid,config(query))});}
   if(path==='/api/refresh'&&!get){keys(body,['source','query','limit']);const options={...config(body),source:source(body.source,true),query:text(body.query,200,true)};await store.reserve(uid);let result:any;try{result=await fetchSource(options);}catch{throw new WebError(502,'Source refresh failed; attempt counted. Try again later.');}await store.storeItems(uid,result.items);return respond(200,{source:options.source,stored:result.items.length});}
   if(path==='/api/collections'){if(get){keys(query,[]);return respond(200,{collections:await store.collections(uid)});}keys(body,['name','source','query','limit']);const name=nameText(body.name,100);if(name.trim()!==name)reject();return respond(200,await store.putCollection(uid,name,config(body)));}
   if(path.startsWith('/api/collections/')&&get){keys(query,[]);let name;try{name=decodeURIComponent(path.slice(17));}catch{reject();}return respond(200,await store.collection(uid,nameText(name,100)));}
   if(path==='/api/feedback'){if(get){keys(query,['source','id','limit']);return respond(200,{events:await store.feedback(uid,{...config({source:query.source,limit:query.limit}),...(query.id===undefined?{}:{id:idText(query.id)})})});}keys(body,['source','id','action']);source(body.source,true);idText(body.id);if(!['save','dismiss','like','dislike','clear'].includes(body.action))reject();return respond(200,await store.appendFeedback(uid,body.source,body.id,body.action));}
   if(path==='/api/capabilities'&&get){keys(query,[]);return respond(200,{currents:{content:'Article titles, description previews and public links; no full article scraping.'},youtube:{content:'Public video metadata and watch links; no playback or downloads.'},sleeper:{content:'Public NFL roster context only; not exposed by web.'}});}
   throw new WebError(404,'Not found.');
  }catch(error){return respond(error instanceof WebError?error.status:500,{error:error instanceof WebError?error.message:'Request failed. Try again later.'});}
 };
}
