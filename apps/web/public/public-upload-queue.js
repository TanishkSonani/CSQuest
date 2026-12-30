import {createTransferQueue,terminalTransferStates} from './transfer-queue.js';
import {chunkChecksum} from './transfer-view.js';
import {mountTransferPanel} from './transfer-panel.js';

export function publicUploadQueue({token,request,refresh,message}){
 let panel,disposed=false,completionRefresh=null,preparationController=null;
 const queue=createTransferQueue({
  key:'csquest:public-uploads:'+token,
  request:(action,body,options)=>request('public-'+action,body,options),
  sendChunk:async(job,blob,{offset,signal,onProgress})=>{
   const checksum=await chunkChecksum(blob);
   if(signal.aborted)throw new DOMException('Upload interrupted.','AbortError');
   return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest(),cleanup=()=>signal.removeEventListener('abort',abort),abort=()=>xhr.abort();
    xhr.open('PUT','/api/library/public-chunk?'+new URLSearchParams({token,id:job.id,offset}));xhr.timeout=600000;
    xhr.setRequestHeader('X-CSQuest-Request','1');xhr.setRequestHeader('X-CSQuest-Chunk-SHA256',checksum);xhr.setRequestHeader('Content-Type','application/octet-stream');
    signal.addEventListener('abort',abort,{once:true});xhr.upload.onprogress=e=>onProgress(e.loaded);
    xhr.onload=()=>{cleanup();try{const value=JSON.parse(xhr.responseText);if(xhr.status>=200&&xhr.status<300)resolve(value);else reject(Object.assign(Error(value.error||'Upload failed.'),{status:xhr.status}));}catch(error){reject(error);}};
    xhr.onerror=xhr.ontimeout=()=>{cleanup();reject(Object.assign(Error('Connection interrupted.'),{retryable:true}));};
    xhr.onabort=()=>{cleanup();reject(new DOMException('Upload interrupted.','AbortError'));};
    if(signal.aborted){cleanup();reject(new DOMException('Upload interrupted.','AbortError'));return;}xhr.send(blob);
   });
  },
  onChange:()=>panel?.render(),
  onComplete:()=>{if(!disposed&&!completionRefresh)completionRefresh=setTimeout(()=>{completionRefresh=null;if(!disposed)refresh();},250);}
 });
 panel=mountTransferPanel({queue,key:'public',label:'Transfers'});
 let adding=false;
 async function add(files,parent){
  if(disposed||!files.length)return false;
  if(adding){message('The previous selection is still being checked. Please wait.');return false;}
  if(files.length>100){message('Select up to 100 files per batch.');return false;}
  adding=true;preparationController=new AbortController();
  try{
   await queue.reconcile();
   if(disposed)return false;
   const fresh=[];
   for(const file of files){
    const saved=queue.jobs.find(job=>!terminalTransferStates.has(job.state)&&!job.cancelRequested&&job.state!=='cancelling'&&(job.originalName||job.name)===file.name&&job.size===file.size&&(job.lastModified==null||job.lastModified===file.lastModified)&&(job.parent||null)===(parent||null));
    if(saved){await queue.resume(saved.id,file);if(disposed)return false;if(saved.state==='failed')throw Error(saved.error);}
    else fresh.push(file);
   }
   if(fresh.length){
    const result=await request('public-prepare',{parent,conflict:'keep',files:fresh.map(file=>({name:file.name,size:file.size,path:file.webkitRelativePath||undefined}))},{signal:preparationController.signal});
    if(disposed)return false;
    queue.add(fresh.map((file,i)=>({...result.uploads[i],file,size:file.size,parent:result.uploads[i].parent??parent??null,originalName:file.name,lastModified:file.lastModified,uploaded:result.uploads[i].uploaded||0,state:result.uploads[i].skipped?'skipped':'queued'})));
   }
   message('');panel.render();refresh();return true;
  }catch(error){if(!disposed)message(error.message);return false;}finally{adding=false;preparationController=null;}
 }
 return {add,queue,dispose(){disposed=true;preparationController?.abort();clearTimeout(completionRefresh);queue.dispose();panel.dispose();}};
}
