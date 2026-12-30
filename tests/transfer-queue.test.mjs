import test from 'node:test';
import assert from 'node:assert/strict';
import {createTransferQueue} from '../apps/web/public/transfer-queue.js';
import {chunkChecksum,readTransfers,saveTransfers} from '../apps/web/public/transfer-view.js';

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const storage=()=>{const data=new Map();return {getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)};};
const wait=async predicate=>{const end=Date.now()+3000;while(!predicate()){if(Date.now()>end)throw Error('Transfer condition did not settle.');await new Promise(r=>setTimeout(r,3));}};
const failure=(status,message='Server rejected request')=>Object.assign(Error(message),{status});
function fixture(){
 const states=new Map(),calls=[],disk=new Map();let active=0,peak=0,sendOverride=null,requestOverride=null;
 function prepare(id,text='abcdef'){const file=new File([text],id+'.txt',{lastModified:1000});states.set(id,{id,name:file.name,size:file.size,status:'uploading',uploaded:0,chunkBytes:3,chunks:[],resumeChecks:[]});return {id,name:file.name,originalName:file.name,file,size:file.size,lastModified:1000,drive:'boot',parent:null,state:'queued'};}
 async function request(action,body,options={}){
  calls.push({action,body});if(requestOverride){const result=await requestOverride(action,body,options);if(result!==undefined)return result;}
  const id=body?.id||new URLSearchParams(action.split('?')[1]).get('id'),state=states.get(id);if(!state)throw failure(404);
  if(action.startsWith('upload?'))return structuredClone(state);
  if(action==='complete'){if(state.uploaded!==state.size)throw failure(409);state.status='ready';state.verified=true;disk.set(id,true);return structuredClone(state);}
  if(action==='cancel'){if(state.status==='ready')throw failure(409);states.delete(id);return {ok:true};}
  throw Error('Unexpected request '+action);
 }
 async function sendChunk(job,blob,options){active++;peak=Math.max(peak,active);try{
  if(sendOverride)return await sendOverride(job,blob,options);
  await new Promise(r=>setTimeout(r,2));if(options.signal.aborted)throw new DOMException('Aborted','AbortError');
  const state=states.get(job.id);if(!state)throw failure(404);assert.equal(options.offset,state.uploaded);options.onProgress(blob.size);state.chunks.push({offset:state.uploaded,length:blob.size,sha256:await chunkChecksum(blob)});state.uploaded+=blob.size;return {uploaded:state.uploaded};
 }finally{active--;}}
 const local=storage();
 function queue(options={}){return createTransferQueue({key:'queue',storage:local,request,sendChunk,locks:null,events:null,...options});}
 return {prepare,states,calls,disk,local,request,sendChunk,queue,get peak(){return peak;},set send(value){sendOverride=value;},set intercept(value){requestOverride=value;}};
}

test('restored stale paused uploads reconcile exact server IDs as complete before asking for files',async t=>{
 const f=fixture(),job=f.prepare('ready');f.states.get(job.id).status='ready';f.states.get(job.id).uploaded=job.size;f.states.get(job.id).verified=true;
 f.local.setItem('queue',JSON.stringify([{...job,file:undefined,state:'paused',uploaded:0}]));
 const q=f.queue();t.after(()=>q.dispose());await q.reconcile();assert.equal(q.jobs[0].state,'done');assert.equal(q.jobs[0].uploaded,job.size);assert.equal(q.jobs[0].verified,true);assert.equal(f.calls.filter(c=>c.action==='complete').length,0);
 q.dismiss(job.id);assert.equal(q.jobs.length,0);assert.equal(f.states.get(job.id).status,'ready');
 const restored=f.queue();t.after(()=>restored.dispose());await restored.reconcile();assert.equal(restored.jobs.length,0);assert.equal(readTransfers('queue',f.local)[0].dismissed,true);
});

test('missing or expired sessions never silently create a replacement and can be dismissed',async t=>{
 const f=fixture(),job=f.prepare('expired');f.states.delete(job.id);f.local.setItem('queue',JSON.stringify([{...job,file:undefined,state:'uploading'}]));
 const q=f.queue();t.after(()=>q.dispose());await q.reconcile();assert.equal(q.jobs[0].state,'expired');assert.ok(q.dismiss(job.id));assert.equal(q.jobs.length,0);assert.ok(f.calls.every(c=>c.action.startsWith('upload?')));
});

test('normal and zero-byte uploads complete only after server finalization, and receipts survive reload',async t=>{
 const f=fixture(),q=f.queue();t.after(()=>q.dispose());q.add([f.prepare('normal'),f.prepare('empty','')]);await wait(()=>q.jobs.every(j=>j.state==='done'));
 assert.equal(f.calls.filter(c=>c.action==='complete').length,2);assert.equal(f.peak<=4,true);assert.equal(f.disk.size,2);
 const saved=JSON.parse(f.local.getItem('queue'));assert.equal(saved.every(j=>j.state==='done'),true);assert.equal(saved.every(j=>!('file'in j)&&!('controller'in j)&&!('inFlight'in j)),true);
 const again=f.queue();t.after(()=>again.dispose());await again.reconcile();assert.equal(again.jobs.every(j=>j.state==='done'),true);again.clear();assert.equal(again.jobs.length,0);assert.equal(f.disk.size,2);
});

test('pause and rapid resume wait for the old worker; accepted bytes are not re-uploaded',async t=>{
 const f=fixture(),job=f.prepare('rapid'),q=f.queue();t.after(()=>q.dispose());let sent=0;
 f.send=async(j,blob,{signal,offset})=>{
  sent++;if(sent===1){f.states.get(j.id).uploaded=blob.size;return {uploaded:blob.size};}
  if(sent===2)return new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(new DOMException('Paused','AbortError')),{once:true});});
  assert.equal(offset,3);f.states.get(j.id).uploaded=6;return {uploaded:6};
 };
 q.add([job]);await wait(()=>sent===2);assert.ok(q.pause(job.id));const a=q.resume(job.id),b=q.resume(job.id);await Promise.all([a,b]);await wait(()=>q.jobs[0].state==='done');assert.equal(sent,3);assert.equal(f.peak,1);
});

test('cancelling active work aborts it, persists cancellation and never restarts it on reload',async t=>{
 const f=fixture(),job=f.prepare('cancel'),q=f.queue();t.after(()=>q.dispose());let entered=false;
 f.send=async(j,blob,{signal})=>new Promise((resolve,reject)=>{entered=true;signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true});});
 q.add([job]);await wait(()=>entered);await q.cancel(job.id);assert.equal(q.jobs[0].state,'canceled');assert.equal(q.activeCount,0);assert.equal(f.states.has(job.id),false);
 const restored=f.queue();t.after(()=>restored.dispose());await restored.reconcile();assert.equal(restored.jobs[0].state,'canceled');assert.equal(restored.activeCount,0);restored.clear();assert.equal(restored.jobs.length,0);
});

test('lost completion response is reconciled as complete from the authoritative session',async t=>{
 const f=fixture(),job=f.prepare('lost'),q=f.queue();t.after(()=>q.dispose());f.intercept=(action,body)=>{if(action==='complete'){const state=f.states.get(body.id);state.status='ready';state.verified=true;f.disk.set(body.id,true);throw new TypeError('Response lost');}};
 q.add([job]);await wait(()=>q.jobs[0].state==='done');assert.equal(q.jobs[0].verified,true);assert.equal(f.calls.filter(c=>c.action==='complete').length,1);
});

test('cancellation during finalization preserves a destination finalized by the server',async t=>{
 const f=fixture(),job=f.prepare('race'),gate=deferred(),q=f.queue();t.after(()=>q.dispose());let finalizing=false;
 f.intercept=async(action,body)=>{if(action==='complete'){finalizing=true;await gate.promise;const state=f.states.get(body.id);state.status='ready';state.verified=true;f.disk.set(body.id,true);return structuredClone(state);}};
 q.add([job]);await wait(()=>finalizing);const cancel=q.cancel(job.id);assert.equal(q.jobs[0].state,'cancelling');gate.resolve();await cancel;assert.equal(q.jobs[0].state,'done');assert.equal(f.disk.has(job.id),true);assert.equal(f.states.get(job.id).status,'ready');
});

test('waiting-file is separate from paused; wrong file is rejected before chunks resume',async t=>{
 const f=fixture(),job=f.prepare('reselect');f.local.setItem('queue',JSON.stringify([{...job,file:undefined,state:'paused'}]));const q=f.queue();t.after(()=>q.dispose());await q.reconcile();assert.equal(q.jobs[0].state,'waiting-file');
 await q.resume(job.id,new File(['abcdef'],job.name,{lastModified:999}));assert.equal(q.jobs[0].state,'failed');assert.match(q.jobs[0].error,/same original/);await q.resume(job.id,job.file);await wait(()=>q.jobs[0].state==='done');
});

test('bounded scheduler processes eight independent sessions with no duplicate workers',async t=>{
 const f=fixture(),q=f.queue();t.after(()=>q.dispose());q.add(Array.from({length:8},(_,i)=>f.prepare('parallel'+i)));await wait(()=>q.jobs.length===8&&q.jobs.every(j=>j.state==='done'));assert.equal(f.peak,4);assert.equal(f.calls.filter(c=>c.action==='complete').length,8);
});

test('retry backoff is cancelled by pause; reconnect only retries eligible jobs',async t=>{
 const f=fixture(),job=f.prepare('retry'),timers=new Map(),events=new EventTarget();let nextTimer=0,connected=true;
 const q=f.queue({events,online:()=>connected,setTimer:fn=>{timers.set(++nextTimer,fn);return nextTimer;},clearTimer:id=>timers.delete(id)});t.after(()=>q.dispose());f.send=async()=>{throw new TypeError('Disconnected');};q.add([job]);await wait(()=>q.jobs[0].state==='waiting');assert.equal(timers.size,1);q.pause(job.id);assert.equal(timers.size,0);events.dispatchEvent(new Event('online'));await new Promise(r=>setTimeout(r,8));assert.equal(q.jobs[0].state,'paused');
 connected=false;await q.resume(job.id);assert.equal(q.jobs[0].state,'queued');assert.equal(q.activeCount,0);f.send=null;connected=true;events.dispatchEvent(new Event('online'));await wait(()=>q.jobs[0].state==='done');
});

test('Web Locks prevent two tabs from working the same session concurrently',async t=>{
 const f=fixture(),job=f.prepare('locked'),held=new Set(),gate=deferred();let first=true;
 const locks={async request(name,options,run){if(held.has(name))return run(null);held.add(name);try{return await run({name});}finally{held.delete(name);}}};
 f.send=async(j,blob,{signal,offset})=>{if(first){first=false;await Promise.race([gate.promise,new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Paused','AbortError')),{once:true}))]);}const state=f.states.get(j.id);state.uploaded=offset+blob.size;return {uploaded:state.uploaded};};
 const a=f.queue({locks});t.after(()=>a.dispose());a.add([job]);await wait(()=>held.size===1);const b=f.queue({locks});t.after(()=>b.dispose());await b.reconcile();await b.resume(job.id,job.file);await wait(()=>b.jobs[0].state==='elsewhere');assert.equal(f.peak,1);a.pause(job.id);await wait(()=>held.size===0);await b.resume(job.id,job.file);await wait(()=>b.jobs[0].state==='done');assert.equal(f.peak,1);
});

test('duplicate persisted IDs collapse to one authoritative completion receipt',async t=>{
 const f=fixture(),job=f.prepare('duplicate');f.states.get(job.id).status='ready';
 f.local.setItem('queue',JSON.stringify([{...job,file:undefined,state:'paused'},{...job,file:undefined,state:'done',verified:true}]));
 const q=f.queue();t.after(()=>q.dispose());assert.equal(q.jobs.length,1);assert.equal(q.jobs[0].state,'done');
});

test('interrupted cancellation intent survives restart and cannot accidentally resume',async t=>{
 const f=fixture(),job=f.prepare('cancel-intent');f.local.setItem('queue',JSON.stringify([{...job,file:undefined,state:'cancelling',cancelRequested:true}]));
 const q=f.queue();t.after(()=>q.dispose());await q.reconcile();assert.equal(q.jobs[0].state,'cancel-failed');await q.resume(job.id,job.file);assert.equal(q.jobs[0].state,'cancel-failed');assert.equal(q.activeCount,0);await q.cancel(job.id);assert.equal(q.jobs[0].state,'canceled');
});

test('cancellation failure is explicit and retrying it never deletes a ready destination',async t=>{
 const f=fixture(),job=f.prepare('cancel-failure');f.local.setItem('queue',JSON.stringify([{...job,file:undefined,state:'paused'}]));const q=f.queue();t.after(()=>q.dispose());await q.reconcile();let broken=true;
 f.intercept=action=>{if(action==='cancel'&&broken)throw failure(503,'Storage offline');};await q.cancel(job.id);assert.equal(q.jobs[0].state,'cancel-failed');assert.match(q.jobs[0].error,/could not be confirmed/);broken=false;f.states.get(job.id).status='ready';f.states.get(job.id).verified=true;f.disk.set(job.id,true);await q.cancel(job.id);assert.equal(q.jobs[0].state,'done');assert.equal(f.disk.has(job.id),true);
});

test('inconsistent server byte counts fail safely rather than showing impossible progress',async t=>{
 const f=fixture(),job=f.prepare('bad-progress'),q=f.queue();t.after(()=>q.dispose());f.send=async()=>({uploaded:999});q.add([job]);await wait(()=>q.jobs[0].state==='failed');assert.equal(q.jobs[0].uploaded,0);assert.match(q.jobs[0].error,/inconsistent upload progress/);assert.equal(f.disk.has(job.id),false);
});

test('a newer cross-tab cancellation tombstone wins over an older local paused entry',async t=>{
 const f=fixture(),job=f.prepare('sync');f.local.setItem('queue',JSON.stringify([{...job,file:undefined,state:'paused',updatedAt:1}]));const events=new EventTarget(),q=f.queue({events});t.after(()=>q.dispose());await q.reconcile();const receipt={...job,file:undefined,state:'canceled',dismissed:true,updatedAt:Date.now()+10000};f.local.setItem('queue',JSON.stringify([receipt]));const event=new Event('storage');Object.defineProperty(event,'key',{value:'queue'});events.dispatchEvent(event);assert.equal(q.jobs.length,0);assert.equal(q.records[0].state,'canceled');
});

test('a concurrent stale persistence write cannot overwrite a newer dismissal receipt',()=>{
 const local=storage(),old={id:'concurrent',name:'x',size:4,state:'paused',updatedAt:1};saveTransfers('queue',[old],local);saveTransfers('queue',[{...old,state:'canceled',dismissed:true,updatedAt:20}],local);saveTransfers('queue',[{...old,state:'uploading',updatedAt:2}],local);assert.equal(readTransfers('queue',local)[0].dismissed,true);assert.equal(readTransfers('queue',local)[0].state,'canceled');
});

test('completion can be dismissed during its notification before worker cleanup runs',async()=>{
 const f=fixture(),job=f.prepare('immediate-dismiss');let dismissed=false,observedActive=false;
 const q=f.queue({onChange:queue=>{if(queue.jobs[0]?.state==='done'){observedActive=queue.activeCount>0;dismissed=queue.dismiss(job.id);queue.dispose();}}});q.add([job]);await wait(()=>dismissed);assert.ok(observedActive);assert.equal(readTransfers('queue',f.local)[0].dismissed,true);assert.equal(readTransfers('queue',f.local)[0].state,'done');
});

test('disposing during a completion notification preserves its verified terminal receipt',async()=>{
 const f=fixture(),job=f.prepare('immediate-dispose');let disposed=false;
 const q=f.queue({onChange:queue=>{if(queue.jobs[0]?.state==='done'){queue.dispose();disposed=true;}}});q.add([job]);await wait(()=>disposed);assert.equal(readTransfers('queue',f.local)[0].state,'done');assert.equal(readTransfers('queue',f.local)[0].verified,true);
});

test('backend ISO update timestamps normalize before reconciliation and dismissal persistence',async t=>{
 const f=fixture(),job=f.prepare('iso-time');f.states.get(job.id).status='ready';f.states.get(job.id).verified=true;f.local.setItem('queue',JSON.stringify([{...job,file:undefined,state:'paused',updatedAt:new Date().toISOString()}]));const q=f.queue();t.after(()=>q.dispose());await q.reconcile();assert.equal(q.jobs[0].state,'done');assert.ok(Number.isFinite(q.jobs[0].updatedAt));q.dismiss(job.id);assert.equal(readTransfers('queue',f.local)[0].dismissed,true);assert.equal(readTransfers('queue',f.local)[0].state,'done');
});

test('legacy ready files complete normally without claiming cryptographic verification',async t=>{
 const f=fixture(),job=f.prepare('legacy-ready');f.states.get(job.id).status='ready';f.states.get(job.id).verified=false;f.local.setItem('queue',JSON.stringify([{...job,file:undefined,state:'paused',verified:true}]));const q=f.queue();t.after(()=>q.dispose());await q.reconcile();assert.equal(q.jobs[0].state,'done');assert.equal(q.jobs[0].verified,false);
});
