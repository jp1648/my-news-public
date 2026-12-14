import { createServer } from 'node:https';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createHandler } from './web.ts';
import { createLocalStore } from './local-store.ts';
import { databasePath } from './library.ts';
import { parseSecrets, fetchCurrents, fetchYouTube } from './sources.ts';
import { boundedFetch } from './bounded-fetch.ts';

export function localHost(host='127.0.0.1'){
 if(host==='localhost')return host;
 const parts=host.split('.');if(parts.length===4&&parts.every(p=>/^\d{1,3}$/.test(p)&&String(Number(p))===p&&Number(p)<=255)){
  const [a,b]=parts.map(Number);if(a===127||a===10||a===192&&b===168||a===172&&b>=16&&b<=31)return host;
 }throw Error('LOCAL_HOST must be localhost or a private IPv4 address.');
}
const digest=(s:string)=>createHash('sha256').update(s).digest();
const cookieName='__Host-local-session';
export function createLocalHandler({origin,code,store,fetchSource,clock=Date.now,assets={}}:{origin:string;code:string;store:any;fetchSource:(o:any)=>Promise<any>;clock?:()=>number;assets?:Record<string,string>}){
 const parsed=new URL(origin);if(parsed.protocol!=='https:'||parsed.origin!==origin||localHost(parsed.hostname)!==parsed.hostname||!/^\w{48,128}$/.test(code))throw Error('Invalid local handler configuration.');
 const sessions=new Map<string,number>();let attempts=0,window=clock();const capability=randomBytes(32).toString('hex');
 const api=createHandler({store,fetchSource,origins:[origin],allowedEmail:'local@development.invalid',verifyToken:async token=>{if(token!==capability)throw Error();return {uid:'local-development',email:'local@development.invalid',email_verified:true,firebase:{sign_in_provider:'google.com'}};}});
 return async(request:Request)=>{
  const reply=(status:number,data:any,extra:Record<string,string>={})=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff',...extra}});
  try{
   const url=new URL(request.url);if(url.origin!==origin||request.headers.get('host')!==new URL(origin).host||url.href.length>4096||url.search&&!url.pathname.startsWith('/api/')) return reply(403,{error:'Request denied.'});
   const supplied=request.headers.get('origin');if(supplied&&supplied!==origin||request.method==='POST'&&supplied!==origin)return reply(403,{error:'Request denied.'});
   if(!['GET','POST'].includes(request.method))return reply(405,{error:'Request denied.'});
   // API query strings are checked by the shared API handler below.
   for(const [key,expiry]of sessions)if(expiry<=clock())sessions.delete(key);
   const cookies=(request.headers.get('cookie')??'').split(';').map(c=>c.trim());const token=cookies.find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1)??'';const authenticated=sessions.has(token);
   let body:any;
   if(request.method==='POST'){
    if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return reply(415,{error:'Request denied.'});
    let size=0;const chunks:Uint8Array[]=[];const reader=request.body?.getReader();if(reader)try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8192){await reader.cancel();return reply(413,{error:'Request denied.'});}chunks.push(value);}}finally{reader.releaseLock();}
    try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return reply(400,{error:'Request denied.'});}
   }
   if(url.pathname==='/local/session'&&request.method==='GET')return reply(200,{authenticated});
   if(url.pathname==='/local/pair'&&request.method==='POST'){
    if(clock()-window>=60000){attempts=0;window=clock();}if(++attempts>8)return reply(429,{error:'Request denied.'});
    if(!body||Array.isArray(body)||Object.keys(body).join(',')!=='code'||typeof body.code!=='string'||!timingSafeEqual(digest(body.code),digest(code)))return reply(401,{error:'Request denied.'});
    if(sessions.size>=100)return reply(429,{error:'Request denied.'});
    const value=randomBytes(32).toString('hex');sessions.set(value,clock()+8*3600000);return reply(200,{authenticated:true},{'set-cookie':`${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800`});
   }
   if(url.pathname==='/local/logout'&&request.method==='POST'){sessions.delete(token);return reply(200,{authenticated:false},{'set-cookie':`${cookieName}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`});}
   if(url.pathname.startsWith('/api/')){
    if(!authenticated)return reply(401,{error:'Authentication required.'});const headers=new Headers(request.headers);headers.set('authorization',`Bearer ${capability}`);return api(new Request(request.url,{method:request.method,headers,...(request.method==='POST'?{body:JSON.stringify(body)}:{})}));
   }
   if(request.method!=='GET')return reply(404,{error:'Not found.'});
   if(url.pathname==='/config.js')return new Response(`export const config = ${JSON.stringify({localDevelopment:true,apiOrigin:origin})};`,{headers:{'content-type':'text/javascript','cache-control':'no-store'}});
   if(Object.hasOwn(assets,url.pathname))return new Response(assets[url.pathname],{headers:{'content-type':url.pathname.endsWith('.css')?'text/css':url.pathname.endsWith('.js')?'text/javascript':'text/html','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
   return reply(404,{error:'Not found.'});
  }catch{return reply(500,{error:'Request failed.'});}
 };
}

export function startLocalServer(env=process.env){
 process.umask(0o077);const root=resolve(import.meta.dirname,'..');process.env.TMPDIR=databasePath('.tmp');process.env.npm_config_cache=databasePath('.cache/npm');mkdirSync(process.env.TMPDIR,{recursive:true,mode:0o700});
 const host=localHost(env.LOCAL_HOST);const origin=`https://${host}:8443`;const dir=databasePath('.data/local-web');mkdirSync(dir,{recursive:true,mode:0o700});chmodSync(dir,0o700);
 const file=(name:string)=>databasePath(`.data/local-web/${name}`);const openssl=(args:string[])=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore',env:{...process.env,TMPDIR:process.env.TMPDIR}});
 // Fresh server certificate follows LOCAL_HOST changes; the private local CA persists.
 if(!existsSync(file('ca-cert.pem'))||!existsSync(file('ca-key.pem'))){openssl(['req','-x509','-newkey','rsa:2048','-nodes','-keyout',file('ca-key.pem'),'-out',file('ca-cert.pem'),'-days','365','-subj','/CN=My News Local Development CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign']);}
 openssl(['req','-new','-newkey','rsa:2048','-nodes','-keyout',file('server-key.pem'),'-out',file('server.csr'),'-subj','/CN=My News Local Development']);
 writeFileSync(file('server-ext.cnf'),`subjectAltName=DNS:localhost,IP:127.0.0.1${host==='localhost'||host==='127.0.0.1'?'':`,IP:${host}`}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`,{mode:0o600});
 openssl(['x509','-req','-in',file('server.csr'),'-CA',file('ca-cert.pem'),'-CAkey',file('ca-key.pem'),'-set_serial',`0x${randomBytes(16).toString('hex')}`,'-out',file('server-cert.pem'),'-days','30','-extfile',file('server-ext.cnf')]);
 const code=randomBytes(24).toString('hex');
 for(const name of ['ca-key.pem','ca-cert.pem','server-key.pem','server-cert.pem','server.csr','server-ext.cnf'])chmodSync(file(name),0o600);
 const assets:Record<string,string>={};for(const [url,path]of Object.entries({'/':'web/index.html','/index.html':'web/index.html','/app.js':'web/app.js','/helpers.js':'web/helpers.js','/style.css':'web/style.css','/local-auth.js':'local-web/auth.js'}))assets[url]=readFileSync(resolve(root,path),'utf8');
 const store=createLocalStore();const handler=createLocalHandler({origin,code,store,assets,fetchSource:async options=>{let secrets:Record<string,string>={};try{secrets=parseSecrets(readFileSync(databasePath('secrets.txt'),'utf8'));}catch{}const name=options.source==='currents'?'CURRENTS_API_KEY':'YOUTUBE_API_KEY';return (options.source==='currents'?fetchCurrents:fetchYouTube)({...options,key:env[name]??secrets[name],fetch:boundedFetch()});}});
 const server=createServer({key:readFileSync(file('server-key.pem')),cert:readFileSync(file('server-cert.pem')),maxHeaderSize:16384},async(req,res)=>{try{const request=new Request(new URL(req.url??'/',origin),{method:req.method,headers:req.headers as Record<string,string>,...(['GET','HEAD'].includes(req.method??'GET')?{}:{body:Readable.toWeb(req),duplex:'half'})}as RequestInit);const response=await handler(request);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));}catch{res.writeHead(400,{'cache-control':'no-store'});res.end('Request denied.');}});
 server.requestTimeout=15000;server.headersTimeout=10000;server.timeout=20000;server.maxConnections=64;let closed=false;const closeStore=()=>{if(!closed){closed=true;store.close();}};server.on('close',closeStore);server.on('error',()=>{closeStore();process.stderr.write('Local runtime server failed.\n');process.exitCode=1;});server.listen(8443,host,()=>{try{writeFileSync(file('pairing-code.txt'),code+'\n',{mode:0o600});chmodSync(file('pairing-code.txt'),0o600);process.stdout.write(`Local development: ${origin}\nPairing code file: ${file('pairing-code.txt')}\nLocal CA certificate: ${file('ca-cert.pem')}\n`);}catch{server.close();process.stderr.write('Local pairing setup failed.\n');process.exitCode=1;}});return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{startLocalServer();}catch{process.stderr.write('Local runtime startup failed.\n');process.exitCode=1;}}
