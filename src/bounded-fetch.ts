export function boundedFetch(fetch:typeof globalThis.fetch=globalThis.fetch):typeof globalThis.fetch {
 return async(input,init)=>{
  const response=await fetch(input,init);const chunks:Uint8Array[]=[];let size=0;
  if(response.body){const reader=response.body.getReader();try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>1048576){await reader.cancel();throw Error('Provider response size exceeded.');}chunks.push(value);}}finally{reader.releaseLock();}}
  return new Response(Buffer.concat(chunks),{status:response.status,headers:response.headers});
 };
}
