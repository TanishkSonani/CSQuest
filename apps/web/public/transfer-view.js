// Reconcile progress in place: rebuilding innerHTML resets scrollbars and focus.
export function renderTransferView(root,html){
 const scroll=[root,...root.querySelectorAll('[data-tray-body]')].map(node=>[node,node.scrollTop]);
 const template=document.createElement('template');template.innerHTML=html;
 function patch(parent,next){
  for(let i=0;i<next.childNodes.length;i++){
   const source=next.childNodes[i];let target=parent.childNodes[i];
   const key=source.nodeType===1&&source.getAttribute('data-transfer-id');
   if(key&&target?.getAttribute?.('data-transfer-id')!==key){const found=[...parent.children].find(n=>n.getAttribute('data-transfer-id')===key);if(found){parent.insertBefore(found,target||null);target=found;}else if(target){const added=source.cloneNode(true);parent.insertBefore(added,target);target=added;}}
   if(!target){parent.append(source.cloneNode(true));continue;}
   if(target.nodeType!==source.nodeType||target.nodeName!==source.nodeName){target.replaceWith(source.cloneNode(true));continue;}
   if(source.nodeType===3){if(target.nodeValue!==source.nodeValue)target.nodeValue=source.nodeValue;continue;}
   if(source.nodeType!==1)continue;
   for(const attr of [...target.attributes])if(!source.hasAttribute(attr.name))target.removeAttribute(attr.name);
   for(const attr of source.attributes)if(target.getAttribute(attr.name)!==attr.value)target.setAttribute(attr.name,attr.value);
   patch(target,source);
  }
  while(parent.childNodes.length>next.childNodes.length)parent.lastChild.remove();
 }
 patch(root,template.content);
 for(const [node,top] of scroll)if(node.isConnected&&node.scrollTop!==top)node.scrollTop=top;
}
const transferFields=['id','name','originalName','size','lastModified','drive','parent','uploaded','state','error','verified','retryCount','updatedAt','dismissed','cancelRequested'];
export function transferRecord(job){
 const record={};for(const key of transferFields)if(job[key]!==undefined)record[key]=job[key];
 record.uploaded=Math.max(0,Math.min(record.size,Number(record.uploaded)||0));
 const timestamp=Number(record.updatedAt);record.updatedAt=Number.isFinite(timestamp)?timestamp:(Date.parse(record.updatedAt)||0);
 return record;
}
export function readTransfers(key,storage=globalThis.localStorage){
 try{const saved=JSON.parse(storage?.getItem(key)||globalThis.sessionStorage?.getItem(key)||'[]');if(!Array.isArray(saved))return [];const unique=new Map();for(const item of saved.filter(j=>j&&typeof j.id==='string'&&j.id&&Number.isSafeInteger(j.size)&&j.size>=0).slice(-1000)){const job=transferRecord(item),old=unique.get(job.id);if(!old||job.updatedAt>old.updatedAt||job.updatedAt===old.updatedAt&&(job.dismissed||['done','canceled','skipped'].includes(job.state)))unique.set(job.id,job);}return [...unique.values()];}catch{return [];}
}
export function saveTransfers(key,jobs,storage=globalThis.localStorage){
 // Keep completion/cancellation receipts and dismissal tombstones. A stale tab
 // must not resurrect work or turn a verified completion into a paused upload.
 try{const merged=new Map(readTransfers(key,storage).map(job=>[job.id,job]));for(const item of jobs){const job=transferRecord(item),old=merged.get(job.id);if(!old||job.updatedAt>old.updatedAt||job.updatedAt===old.updatedAt&&(!old.dismissed||job.dismissed))merged.set(job.id,job);}storage?.setItem(key,JSON.stringify([...merged.values()].slice(-1000)));globalThis.sessionStorage?.removeItem(key);return true;}catch{return false;}
}
export async function chunkChecksum(blob){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))].map(b=>b.toString(16).padStart(2,'0')).join('');}
export async function manifestChecksum(chunks){return chunkChecksum(new Blob([chunks.map(c=>`${c.offset}:${c.length}:${c.sha256}\n`).join('')]));}
