import {renderTransferView} from './transfer-view.js';
import {icon} from './icons.js';
import {escapeHtml as h} from '/shared/engine.js';
import {displayBytes} from './explorer-layout.js';

const complete=new Set(['done','canceled','skipped','expired']);
const pausable=new Set(['queued','uploading','waiting']);
const resumable=new Set(['paused','waiting-file','failed','waiting','elsewhere']);
const labels={queued:'Queued',uploading:'Uploading',paused:'Paused','waiting-file':'Waiting for file',waiting:'Reconnecting',checking:'Checking saved progress',verifying:'Finalizing',done:'Complete',failed:'Failed',expired:'Unavailable',canceled:'Cancelled',cancelling:'Cancelling','cancel-failed':'Cancellation failed',skipped:'Skipped',elsewhere:'Active in another tab'};
export function transferSummary(jobs){
 const counts=new Map();for(const job of jobs){const label=labels[job.state]||job.state;counts.set(label,(counts.get(label)||0)+1);}
 return [...counts].map(([label,count])=>`${count} ${label.toLowerCase()}`).join(' · ');
}
export function mountTransferPanel({queue,key='private',label='Transfers'}){
 let expanded=false,dismissed=false,full=null,dead=false;
 const tray=document.createElement('aside');tray.className='library-global-tray transfer-preview';tray.setAttribute('aria-label',label);tray.dataset.transferPanel=key;tray.dataset[key==='private'?'libraryTray':'publicUploadTray']='';
 function button(action,id,title,glyph){return `<button type="button" data-transfer-action="${action}" data-job="${h(id)}" aria-label="${h(title)}" title="${h(title)}">${icon(glyph)}</button>`;}
 function rows(jobs){return jobs.map(job=>{
  const total=Math.max(0,Number(job.size)||0),accepted=Math.max(0,Math.min(total,Number(job.uploaded)||0)),sent=Math.max(accepted,Math.min(total,accepted+(Number(job.inFlight)||0))),done=job.state==='done',percent=done?100:Math.min(99,total?Math.floor(sent/total*100):0);
  const status=job.checking?'Checking saved file':labels[job.state]||job.state;
  const elapsed=(performance.now()-(job.startedAt||performance.now()))/1000,rate=elapsed>1?(sent-(job.startedUploaded||0))/elapsed:0,eta=rate>0?Math.ceil((total-sent)/rate):0;
  const meter=!complete.has(job.state)?`<div class="transfer-meter"><progress max="100" value="${percent}" aria-label="${h(job.name)} upload progress"></progress><span>${percent}%</span></div>`:'';
  return `<article class="library-transfer" data-transfer-id="${h(job.id)}"><div class="transfer-file-icon">${icon(done?'check':job.state==='failed'||job.state==='expired'?'warning':'upload')}</div><div class="transfer-information"><strong title="${h(job.name)}">${h(job.name)}</strong><small>${h(status)} · ${displayBytes(done?total:accepted)}${!done?' / '+displayBytes(total):''}</small>${meter}${job.state==='uploading'&&Number.isFinite(rate)&&rate>0?`<small>${displayBytes(rate)}/s${eta>0?' · '+eta+'s remaining':''}</small>`:''}${job.error&&!['paused','waiting-file','waiting','elsewhere'].includes(job.state)?`<p class="transfer-error">${h(job.error)}</p>`:''}</div><div class="transfer-actions">${pausable.has(job.state)?button('pause',job.id,'Pause '+job.name,'pause'):''}${resumable.has(job.state)?job.file?button('resume',job.id,'Resume '+job.name,'play'):`<button class="transfer-reselect" data-transfer-action="resume" data-job="${h(job.id)}">${job.state==='waiting-file'?'Choose file':'Resume'}</button>`:''}${job.state==='cancel-failed'?button('cancel',job.id,'Retry cancellation of '+job.name,'refresh'):''}${!complete.has(job.state)&&!['cancelling','cancel-failed'].includes(job.state)?button('cancel',job.id,'Cancel '+job.name,'close'):''}${complete.has(job.state)||['failed','cancel-failed'].includes(job.state)?button('dismiss',job.id,'Dismiss '+job.name,'close'):''}</div></article>`;
 }).join('');}
 function markup(jobs,isFull=false){const summary=transferSummary(jobs),canPause=jobs.some(j=>pausable.has(j.state)),canResume=jobs.some(j=>resumable.has(j.state)),canClear=jobs.some(j=>complete.has(j.state));return `${!isFull?`<header class="transfer-preview-heading"><button data-transfer-action="expand" aria-expanded="${expanded}" title="${expanded?'Minimize':'Expand'} transfers">${icon('upload')}<span><strong>Transfers</strong><small role="status" aria-live="polite">${h(summary)}</small></span>${icon(expanded?'chevron-up':'chevron-down')}</button>${jobs.every(j=>complete.has(j.state))?button('hide','','Dismiss transfer preview','close'):''}</header>`:''}<div data-tray-body ${!expanded&&!isFull?'hidden':''}>${jobs.some(j=>j.state==='waiting-file')?'<p class="transfer-recovery-note">After reopening the browser, choose the original file to continue an interrupted upload. Completed uploads never need reselection.</p>':''}<div class="transfer-bulk"><button data-transfer-action="pause-all" ${canPause?'':'disabled'}>Pause all</button><button data-transfer-action="resume-all" ${canResume?'':'disabled'}>Resume all</button><button data-transfer-action="cancel-all" ${jobs.some(j=>!complete.has(j.state)&&j.state!=='cancelling')?'':'disabled'}>Cancel all</button><button data-transfer-action="clear" ${canClear?'':'disabled'}>Clear finished</button></div><div class="transfer-items">${rows(jobs)||'<p class="transfer-empty">No transfers. Upload files from an open drive.</p>'}</div>${!isFull?'<button class="transfer-view-all" data-transfer-action="view-all">View all transfers</button>':''}</div>`;}
 async function action(event){const b=event.target.closest('[data-transfer-action]');if(!b||b.disabled)return;const act=b.dataset.transferAction,id=b.dataset.job,job=queue.jobs.find(j=>j.id===id);try{
  if(act==='expand')expanded=!expanded;
  else if(act==='hide'){dismissed=true;tray.remove();}
  else if(act==='view-all'){openFull();return;}
  else if(act==='pause')queue.pause(id);
  else if(act==='cancel')await queue.cancel(id);
  else if(act==='dismiss')queue.dismiss(id);
  else if(act==='pause-all')queue.pauseAll();
  else if(act==='resume-all')await queue.resumeAll();
  else if(act==='cancel-all'){if(confirm('Cancel unfinished uploads? Completed files will remain in your Library.'))await queue.cancelAll();}
  else if(act==='clear')queue.clear([...complete]);
  else if(act==='resume'&&job){await queue.resume(id);const current=queue.jobs.find(j=>j.id===id);if(current?.state==='waiting-file'){
   const picker=document.createElement('input');picker.type='file';picker.onchange=async()=>{if(picker.files[0]){await queue.resume(id,picker.files[0]);render();}};picker.click();
  }}}catch(error){if(job)job.error=error.message;}
  render();
 }
 tray.addEventListener('click',action);
 function openFull(){if(full?.isConnected){full.focus();return;}dismissed=false;full=document.createElement('dialog');full.className='platform-dialog transfer-manager';full.setAttribute('aria-label','Transfer manager');full.innerHTML=`<header><h2>Transfers</h2><button type="button" class="icon-button" aria-label="Close transfer manager">${icon('close')}</button></header><p class="transfer-manager-summary" role="status"></p><div data-transfer-manager-body></div>`;document.body.append(full);full.querySelector('header button').onclick=()=>full.close();full.addEventListener('close',()=>{full.remove();full=null;});full.querySelector('[data-transfer-manager-body]').addEventListener('click',action);full.showModal();render();}
 function render(){if(dead)return;const jobs=queue.jobs;if(!jobs.length){tray.remove();dismissed=false;}else if(!dismissed){if(!tray.isConnected)document.body.append(tray);renderTransferView(tray,markup(jobs));}if(full?.isConnected){full.querySelector('.transfer-manager-summary').textContent=transferSummary(jobs)||'No transfers';renderTransferView(full.querySelector('[data-transfer-manager-body]'),markup(jobs,true));}}
 return {render,open:openFull,dispose(){dead=true;tray.remove();full?.close();}};
}
