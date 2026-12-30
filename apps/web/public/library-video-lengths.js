// Request metadata only; do not play media or decode thumbnail frames.
const cache=new Map();let dispose=()=>{};
export function videoClock(seconds){if(!Number.isFinite(seconds)||seconds<0)return 'Unavailable';const n=Math.floor(seconds);return (n>=3600?Math.floor(n/3600)+':':'')+String(Math.floor(n/60)%60).padStart(2,'0')+':'+String(n%60).padStart(2,'0');}
export function mountVideoLengths({root,entries,url,selected}){
 dispose();if(!root)return;
 const videos=entries.filter(e=>e.kind==='file'&&/\.(mp4|mkv|webm|mov|ogv)$/i.test(e.name)),byId=new Map(videos.map(e=>[e.id,e]));
 const key=e=>url(e.id)+'|'+e.size+'|'+e.updatedAt;let dead=false,active=0,requested=false;
 const queue=[],queued=new Set(),stops=new Set();
 const bar=document.createElement('div');bar.className='library-video-selection';bar.innerHTML='<button type="button" class="btn secondary" data-video-total-action>Total video length</button><output data-video-total-output aria-live="polite"></output>';
 (root.querySelector('.explorer-statusbar')||root.querySelector('.library-folder-status')||root.querySelector('[data-bulk-bar]')?.parentElement||root).append(bar);
 function chosen(){return selected().filter(id=>byId.has(id));}
 function paint(){
  if(dead)return;
  for(const [id,e] of byId){const value=cache.get(key(e));if(Number.isFinite(value))e.mediaDuration=value;const cell=root.querySelector('[data-video-duration-id="'+id+'"]');if(cell){cell.textContent=value===undefined?'…':value===null?'—':videoClock(value);cell.title=value===null?'Length unavailable in this browser':value===undefined?'Reading video metadata when visible':videoClock(value);}}
  const ids=chosen(),known=ids.map(id=>cache.get(key(byId.get(id)))),ready=known.filter(n=>Number.isFinite(n)),pending=known.filter(n=>n===undefined).length,failed=known.filter(n=>n===null).length;
  bar.hidden=!ids.length;bar.querySelector('button').disabled=!ids.length;
  bar.querySelector('output').textContent=requested?`${videoClock(ready.reduce((a,b)=>a+b,0))} · ${ready.length}/${ids.length} videos${pending?' · Reading lengths…':''}${failed?' · '+failed+' unavailable (excluded)':''}`:`${ids.length} video${ids.length===1?'':'s'} selected`;
 }
 function pump(){while(!dead&&active<2&&queue.length){const e=queue.shift();active++;const media=document.createElement('video');media.preload='metadata';media.muted=true;let done=false,timer;
  const stop=()=>finish(null,false);
  function finish(value,save=true){if(done)return;done=true;clearTimeout(timer);media.onloadedmetadata=media.onerror=null;media.removeAttribute('src');media.load();stops.delete(stop);active--;if(save){if(cache.size>=1000)cache.delete(cache.keys().next().value);cache.set(key(e),value);}paint();pump();}
  stops.add(stop);media.onloadedmetadata=()=>finish(Number.isFinite(media.duration)&&media.duration>=0?media.duration:null);media.onerror=()=>finish(null);timer=setTimeout(()=>finish(null),12000);media.src=url(e.id);
 }}
 function enqueue(id){const e=byId.get(id);if(!e||queued.has(id)||cache.has(key(e)))return;queued.add(id);queue.push(e);pump();}
 bar.querySelector('button').onclick=()=>{requested=true;for(const id of chosen())enqueue(id);paint();};
 const observer=new IntersectionObserver(items=>{for(const item of items)if(item.isIntersecting){enqueue(item.target.dataset.libEntry);observer.unobserve(item.target);}},{root:root.querySelector('[data-lib-files]'),rootMargin:'80px'});
 root.querySelectorAll('[data-lib-entry]').forEach(row=>{if(byId.has(row.dataset.libEntry))observer.observe(row);});
 let signature=chosen().join(',');function selection(){const next=chosen().join(',');if(next!==signature){signature=next;requested=false;}paint();}
 document.addEventListener('library-bulk-selection',selection);root.addEventListener('change',selection);root.addEventListener('click',selection);root.addEventListener('explorer-selection-change',selection);
 const lifecycle=new MutationObserver(()=>{if(!bar.isConnected)dispose();});lifecycle.observe(document.body,{childList:true,subtree:true});
 dispose=()=>{dead=true;queue.length=0;observer.disconnect();lifecycle.disconnect();for(const stop of [...stops])stop();bar.remove();document.removeEventListener('library-bulk-selection',selection);root.removeEventListener('change',selection);root.removeEventListener('click',selection);root.removeEventListener('explorer-selection-change',selection);};
 paint();
}
