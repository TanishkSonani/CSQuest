import {readTransfers,saveTransfers,chunkChecksum,manifestChecksum,transferRecord} from './transfer-view.js';

export const terminalTransferStates=new Set(['done','canceled','skipped','expired']);
export const pausableTransferStates=new Set(['uploading','queued','waiting']);
export const resumableTransferStates=new Set(['paused','waiting-file','failed','waiting','elsewhere']);
const abortError=()=>new DOMException('Transfer interrupted.','AbortError');
const missing=error=>[404,410].includes(error?.status);
const retryable=error=>error?.retryable||error instanceof TypeError||error?.name==='TimeoutError'||[408,429,500,502,503,504].includes(error?.status);
const clamp=(number,total)=>Math.max(0,Math.min(total,Number(number)||0));

/** One scheduler for private and public uploads. Transport and UI are injected. */
export function createTransferQueue({key,request,sendChunk,onChange=()=>{},onComplete=()=>{},concurrency=4,storage=globalThis.localStorage,online=()=>globalThis.navigator?.onLine!==false,locks=globalThis.navigator?.locks,events=globalThis.window,now=()=>Date.now(),setTimer=setTimeout,clearTimer=clearTimeout,retryDelay=attempt=>Math.min(30000,1000*2**attempt)}={}){
 if(!key||typeof request!=='function'||typeof sendChunk!=='function')throw Error('A transfer key and upload transport are required.');
 const records=readTransfers(key,storage),workers=new Map(),timers=new Map(),versions=new Map(),lookups=new Set();let disposed=false,reconciling=null,paint=null,changed=false;
 const find=id=>records.find(job=>job.id===id&&!job.dismissed);
 const version=job=>versions.get(job.id)||0;
 const bump=job=>versions.set(job.id,version(job)+1);
 function stopTimer(job){const timer=timers.get(job.id);if(timer!==undefined){clearTimer(timer);timers.delete(job.id);}}
 function notify(persist=true){
  if(disposed)return;
  if(persist)saveTransfers(key,records,storage);
  if(!changed){changed=true;queueMicrotask(()=>{changed=false;if(!disposed)onChange(api);});}
 }
 function stamp(job){job.updatedAt=Math.max(now(),Number(job.updatedAt||0)+1);}
 function change(job,state,extra={}){job.state=state;Object.assign(job,extra);stamp(job);notify();}
 function complete(job,server){
  stopTimer(job);job.file=null;job.inFlight=0;job.checking=false;
  const first=job.state!=='done';change(job,'done',{uploaded:job.size,error:'',verified:server.verified===true});
  if(first)Promise.resolve(onComplete(job)).catch(()=>{});
 }
 function failedLookup(job,error){
  if(missing(error)){change(job,job.cancelRequested?'canceled':'expired',{error:job.cancelRequested?'':'This upload session expired or is no longer available. Dismiss it, or start a new upload.'});return;}
  change(job,'failed',{error:error?.message||'Could not check this transfer. Retry when connected.'});
 }
 function valid(job,token){return !disposed&&!job.dismissed&&version(job)===token&&!workers.get(job.id)?.controller.signal.aborted;}
 async function check(job,{signal}={}){
  const controller=new AbortController();lookups.add(controller);let state;
  try{state=await request('upload?id='+encodeURIComponent(job.id),null,{signal:signal?AbortSignal.any([signal,controller.signal]):controller.signal});}finally{lookups.delete(controller);}
  if(state.id&&state.id!==job.id)throw Error('The server returned a different upload session.');
  if(Number(state.size)!==job.size)throw Error('The saved upload size does not match this session.');
  if(state.status!=='ready'&&state.status!=='uploading')throw Object.assign(Error('This upload is no longer available.'),{status:410});
  if(state.status==='uploading'&&(!Number.isSafeInteger(Number(state.uploaded))||Number(state.uploaded)<0||Number(state.uploaded)>job.size))throw Error('The server returned invalid saved upload progress.');
  return state;
 }
 async function reconcileJob(job){
  if(disposed||job.dismissed||terminalTransferStates.has(job.state)||workers.has(job.id)||job.state==='cancelling')return;
  const token=version(job),previous=job.state;
  try{
   const state=await check(job);
   if(disposed||version(job)!==token||job.dismissed||workers.has(job.id))return;
   if(state.status==='ready'){complete(job,state);return;}
   job.uploaded=clamp(state.uploaded,job.size);job.inFlight=0;job.checking=false;
   if(previous==='cancel-failed'){change(job,'cancel-failed',{error:job.error||'Cancellation needs another attempt.'});return;}
   if(!job.file){change(job,'waiting-file',{error:'Choose the original file to continue. Browsers cannot restore local file access after a reload.'});return;}
   if(['waiting','elsewhere','queued'].includes(previous)&&online())change(job,'queued',{error:''});
   else change(job,'paused',{error:''});
  }catch(error){if(!disposed&&version(job)===token&&!workers.has(job.id))failedLookup(job,error);}
 }
 async function reconcile(){
  if(disposed)return;if(reconciling)return reconciling;
  reconciling=(async()=>{
   const pending=records.filter(job=>!job.dismissed&&!terminalTransferStates.has(job.state));let index=0;
   await Promise.all(Array.from({length:Math.min(concurrency,pending.length)},async()=>{while(index<pending.length){const job=pending[index++];await reconcileJob(job);}}));
  })().finally(()=>{reconciling=null;pump();});
  return reconciling;
 }
 function scheduleRetry(job){
  stopTimer(job);if(!online())return;
  const token=version(job);
  timers.set(job.id,setTimer(()=>{timers.delete(job.id);if(!disposed&&version(job)===token&&job.state==='waiting'){change(job,'queued',{error:''});pump();}},retryDelay(job.retryCount||1)));
 }
 async function run(job,worker){
  const token=worker.token,signal=worker.controller.signal;
  const guard=()=>{if(!valid(job,token))throw abortError();};
  try{
   let state=await check(job,{signal});guard();
   if(state.status==='ready'){complete(job,state);return;}
   job.uploaded=clamp(state.uploaded,job.size);job.inFlight=0;
   if(!job.file){change(job,'waiting-file',{error:'Choose the original file to continue.'});return;}
   job.checking=true;notify(false);
   const checks=[...(state.chunks||[]).map(c=>({start:c.offset,length:c.length,sha256:c.sha256})),...(state.resumeChecks||[])];
   for(const item of checks){guard();const digest=await chunkChecksum(job.file.slice(item.start,item.start+item.length));guard();if(digest!==item.sha256)throw Error('This file does not match the saved transfer. Choose the original file.');}
   guard();job.checking=false;job.startedAt=performance.now();job.startedUploaded=job.uploaded;notify(false);
   const chunkBytes=Number(state.chunkBytes);if(job.uploaded<job.size&&(!Number.isSafeInteger(chunkBytes)||chunkBytes<=0))throw Error('The server returned an invalid upload chunk size.');
   while(job.uploaded<job.size){
    guard();const offset=job.uploaded,blob=job.file.slice(offset,Math.min(job.size,offset+chunkBytes));
    const result=await sendChunk(job,blob,{offset,signal,onProgress:loaded=>{if(!valid(job,token))return;job.inFlight=clamp(loaded,blob.size);if(!paint)paint=setTimer(()=>{paint=null;notify(false);},150);}});
    guard();const accepted=Number(result.uploaded);if(!Number.isSafeInteger(accepted)||accepted!==offset+blob.size||accepted>job.size)throw Error('The server returned inconsistent upload progress. Retry to check the saved position.');
    job.uploaded=accepted;job.inFlight=0;stamp(job);notify();
   }
   guard();change(job,'verifying',{error:''});
   state=await check(job,{signal});guard();
   if(state.status==='ready'){complete(job,state);return;}
   const checksum=await manifestChecksum(state.chunks||[]);guard();
   const result=await request('complete',{id:job.id,checksum},{signal});guard();
   if(result.status!=='ready')throw Error('The server has not confirmed finalization. Retry to check this transfer.');
   complete(job,result);
  }catch(error){
   if(!valid(job,token))return;
   job.inFlight=0;job.checking=false;
   // A timeout after finalization is ambiguous. Only the exact session's ready
   // record can establish success, never a matching filename or a 100% bar.
   if(job.state==='verifying'||error.status===409){try{const state=await check(job,{signal});guard();if(state.status==='ready'){complete(job,state);return;}job.uploaded=clamp(state.uploaded,job.size);}catch(lookup){if(!valid(job,token))return;if(missing(lookup)){failedLookup(job,lookup);return;}}}
   if(missing(error)){failedLookup(job,error);return;}
   if(retryable(error)&&(job.retryCount||0)<5){change(job,'waiting',{retryCount:(job.retryCount||0)+1,error:online()?'Retrying after a connection interruption.':'Waiting for connection.'});scheduleRetry(job);}
   else change(job,'failed',{error:error?.message||'Upload failed. Retry to check its saved progress.'});
  }
 }
 async function start(job,worker){
  if(locks?.request){
   await locks.request('csquest:upload:'+job.id,{ifAvailable:true},async lock=>{
    if(!lock){if(valid(job,worker.token)){change(job,'elsewhere',{error:'Active in another tab. Retry here when that transfer stops.'});}return;}
    if(valid(job,worker.token))await run(job,worker);
   });
  }else await run(job,worker);
 }
 function pump(){
  if(disposed||!online())return;
  for(const job of records){
   if(workers.size>=concurrency)break;
   if(job.dismissed||job.state!=='queued'||workers.has(job.id))continue;
   stopTimer(job);const worker={controller:new AbortController(),token:version(job)};workers.set(job.id,worker);job.controller=worker.controller;change(job,'uploading',{error:'',inFlight:0});
   worker.promise=start(job,worker).catch(error=>{if(valid(job,worker.token)&&error.name!=='AbortError')change(job,'failed',{error:error.message});}).finally(()=>{
    if(workers.get(job.id)===worker){workers.delete(job.id);delete job.controller;job.inFlight=0;job.checking=false;notify();pump();}
   });
  }
 }
 function add(jobs){
  if(disposed)return;
  for(const input of jobs){
   if(!input||typeof input.id!=='string'||!input.id||!Number.isSafeInteger(input.size)||input.size<0)throw Error('Prepare an upload session before adding a transfer.');
   const old=records.find(job=>job.id===input.id);
   if(old){if(!old.dismissed&&!terminalTransferStates.has(old.state)&&!workers.has(old.id)){if(input.file)old.file=input.file;change(old,old.file?'queued':'waiting-file',{error:''});}continue;}
   const job={...transferRecord(input),file:input.file||null,uploaded:clamp(input.uploaded,input.size),state:input.state==='skipped'?'skipped':input.file?'queued':'waiting-file'};stamp(job);records.push(job);
  }notify();pump();
 }
 function pause(id){const job=find(id);if(!job||!pausableTransferStates.has(job.state))return false;bump(job);stopTimer(job);workers.get(id)?.controller.abort();change(job,'paused',{error:'',inFlight:0});return true;}
 async function resume(id,file){
  const job=find(id);if(!job||job.cancelRequested||job.state==='cancelling'||terminalTransferStates.has(job.state))return job;
  bump(job);stopTimer(job);const worker=workers.get(id);worker?.controller.abort();if(worker)await worker.promise;
  const token=version(job);
  try{
   const state=await check(job);if(disposed||version(job)!==token||job.dismissed)return job;
   if(state.status==='ready'){complete(job,state);return job;}
   job.uploaded=clamp(state.uploaded,job.size);
   if(file){if(file.size!==job.size||file.name!==(job.originalName||job.name)||job.lastModified!=null&&job.lastModified!==file.lastModified)throw Error('Choose the same original file (name, size and modification time must match).');job.file=file;}
   change(job,job.file?'queued':'waiting-file',{error:job.file?'':'Choose the original file to continue.',retryCount:0});pump();
  }catch(error){if(!disposed&&version(job)===token)failedLookup(job,error);}return job;
 }
 async function cancel(id){
  const job=find(id);if(!job||terminalTransferStates.has(job.state)||job.state==='cancelling')return job;
  bump(job);const token=version(job);stopTimer(job);const worker=workers.get(id);worker?.controller.abort();change(job,'cancelling',{error:'',inFlight:0,cancelRequested:true});if(worker)await worker.promise;
  try{await request('cancel',{id});if(disposed||version(job)!==token)return job;job.file=null;change(job,'canceled',{error:'',inFlight:0});}
  catch(error){if(disposed||version(job)!==token)return job;if(missing(error)){job.file=null;change(job,'canceled',{error:''});}
   else {try{const state=await check(job);if(disposed||version(job)!==token)return job;if(state.status==='ready'){complete(job,state);return job;}}catch(lookup){if(missing(lookup)){change(job,'canceled',{error:''});return job;}}change(job,'cancel-failed',{error:'Cancellation could not be confirmed. Retry cancellation. '+(error.message||'')});}}
  return job;
 }
 function dismiss(id){const job=find(id);if(!job||workers.has(id)&&!terminalTransferStates.has(job.state)||!['done','canceled','skipped','expired','failed','waiting-file','paused','cancel-failed'].includes(job.state))return false;stopTimer(job);bump(job);job.file=null;job.dismissed=true;stamp(job);notify();return true;}
 function mergeStorage(event){
  if(event.key!==key||disposed)return;
  // Use the event snapshot: another tab may write again before this event runs.
  const incomingStorage=typeof event.newValue==='string'?{getItem:()=>event.newValue}:storage;
  for(const incoming of readTransfers(key,incomingStorage)){
   const job=records.find(j=>j.id===incoming.id);
   if(!job){records.push({...incoming});continue;}
   if(Number(incoming.updatedAt||0)<=Number(job.updatedAt||0))continue;
   if(workers.has(job.id)&&!incoming.dismissed&&!['canceled','done','cancelling'].includes(incoming.state))continue;
   if(workers.has(job.id)){bump(job);workers.get(job.id).controller.abort();}
   Object.assign(job,incoming);if(job.dismissed||terminalTransferStates.has(job.state))job.file=null;
  }notify(false);
 }
 const reconnect=()=>{for(const job of records)if(!job.dismissed&&job.state==='waiting')change(job,job.file?'queued':'waiting-file',{error:''});reconcile();};
 const visibility=()=>{if(globalThis.document?.visibilityState==='visible')reconcile();};
 const api={get jobs(){return records.filter(job=>!job.dismissed);},records,add,pause,resume,cancel,dismiss,reconcile,pump,get activeCount(){return workers.size;},pauseAll(){for(const job of records)pause(job.id);},async resumeAll(){for(const job of [...records])if(resumableTransferStates.has(job.state))await resume(job.id);},async cancelAll(){const eligible=records.filter(job=>!job.dismissed&&!terminalTransferStates.has(job.state));let index=0;await Promise.all(Array.from({length:Math.min(concurrency,eligible.length)},async()=>{while(index<eligible.length)await cancel(eligible[index++].id);}));},clear(states=['done','canceled','skipped','expired']){for(const job of records)if(states.includes(job.state))dismiss(job.id);},dispose(){if(disposed)return;for(const controller of lookups)controller.abort();for(const job of records){stopTimer(job);if(workers.has(job.id)&&!terminalTransferStates.has(job.state)){bump(job);workers.get(job.id).controller.abort();job.state=job.cancelRequested?'cancel-failed':job.file?'paused':'waiting-file';stamp(job);}}if(paint)clearTimer(paint);saveTransfers(key,records,storage);disposed=true;events?.removeEventListener('online',reconnect);events?.removeEventListener('storage',mergeStorage);events?.removeEventListener('visibilitychange',visibility);}};
 for(const job of records){if(!terminalTransferStates.has(job.state)&&!job.dismissed){job.state=job.cancelRequested||job.state==='cancel-failed'?'cancel-failed':'checking';job.error='Checking saved upload session.';}}
 events?.addEventListener('online',reconnect);events?.addEventListener('storage',mergeStorage);events?.addEventListener('visibilitychange',visibility);queueMicrotask(()=>{if(!disposed){notify(false);reconcile();}});
 return api;
}
