import {icon} from './icons.js';
let release=()=>{};
export function mountLibraryDrawer(root){
 release();if(!root?.querySelector('.library-heading'))return;
 const media=matchMedia('(max-width:650px), (max-width:950px) and (max-height:500px)'),moved=[];
 const button=document.createElement('button');button.type='button';button.className='library-mobile-menu';button.setAttribute('aria-label','Open Library menu');button.setAttribute('aria-expanded','false');button.innerHTML=icon('menu');
 const dialog=document.createElement('dialog');dialog.className='library-mobile-drawer';dialog.setAttribute('aria-label','Library locations and tools');
 dialog.innerHTML='<header><h2>Library menu</h2><button type="button" data-drawer-close aria-label="Close Library menu">'+icon('close')+'</button></header><div class="library-mobile-drawer-body"></div>';
 const body=dialog.querySelector('.library-mobile-drawer-body');(root.querySelector('.explorer-navigation')||root.querySelector('.library-heading')).append(button);root.append(dialog);
 function close(){if(dialog.open)dialog.close();button.setAttribute('aria-expanded','false');}
 function open(){if(!media.matches||dialog.open||document.querySelector('dialog[open]'))return;dialog.showModal();button.setAttribute('aria-expanded','true');}
 button.onclick=open;dialog.querySelector('[data-drawer-close]').onclick=close;dialog.addEventListener('close',()=>button.setAttribute('aria-expanded','false'));
 dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
 dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)close();}});
 // Close before delegated file actions open another dialog or navigate.
 body.addEventListener('click',event=>{if(event.target.closest('button,a')&&!event.target.closest('summary'))close();},true);
 function move(node){if(!node||moved.some(item=>item.node.contains(node)))return;const marker=document.createComment('mobile drawer position');node.before(marker);moved.push({node,marker});if(node.classList.contains('library-sidebar')){const locations=document.createElement('details');locations.className='library-mobile-locations';locations.innerHTML='<summary>Drives and folders</summary>';locations.append(node);body.append(locations);}else body.append(node);}
 function sync(){
  close();root.classList.toggle('has-mobile-library-drawer',media.matches);button.hidden=!media.matches;
  if(media.matches){
   if(moved.length)return;
   const candidates=root.classList.contains('is-compact-explorer')?[...root.querySelectorAll('.library-sidebar')]:[...root.querySelectorAll('.library-sidebar'),...root.querySelectorAll('.library-heading>button:not(.library-mobile-menu)'),...root.querySelectorAll('.library-tools-toolbar,.library-status,[data-library-search],.library-storage-details,.library-toolbar,.library-filter,.remote-launchers')];
   candidates.forEach(move);
  }else{for(const {node,marker} of moved){if(marker.isConnected)marker.replaceWith(node);}moved.length=0;body.replaceChildren();}
 }
 let touch=null;
 function cancelTouch(){touch=null;}
 function start(event){
  touch=null;
  if(!media.matches||event.touches.length!==1||document.querySelector('dialog[open]:not(.library-mobile-drawer)'))return;
  if(!root.contains(event.target)&&event.touches[0].clientX>28)return;
  if(event.target.closest('input,textarea,select,video,audio,[contenteditable="true"],[role="slider"]')&&!(event.target.matches('input[type="checkbox"]')&&event.touches[0].clientX<=28))return;
  if(!dialog.open&&event.target.closest('button,a,summary')&&!event.target.closest('[data-lib-open],[data-lib-drive],[data-public-drive]'))return;
  // Leave horizontal tables, breadcrumbs and other native scrolling surfaces alone.
  for(let node=event.target;node&&node!==root;node=node.parentElement){if(node.scrollWidth>node.clientWidth+2&&/auto|scroll/.test(getComputedStyle(node).overflowX))return;}
  const p=event.touches[0];touch={x:p.clientX,y:p.clientY,opened:dialog.open,time:performance.now()};
 }
 function end(event){if(!touch)return;const begin=touch;touch=null;const p=event.changedTouches[0];if(!p||performance.now()-begin.time>900)return;const dx=p.clientX-begin.x,dy=p.clientY-begin.y;if(Math.abs(dx)<64||Math.abs(dx)<Math.abs(dy)*1.5)return;if(begin.opened&&dx<0)close();else if(!begin.opened&&(dx<0||begin.x<=28&&dx>0))open();}
 function moveTouch(event){if(!touch)return;if(event.touches.length!==1){cancelTouch();return;}const p=event.touches[0],dx=p.clientX-touch.x,dy=Math.abs(p.clientY-touch.y);if(dy>16&&dy>Math.abs(dx)){cancelTouch();return;}const intended=dx<0||!touch.opened&&touch.x<=28&&dx>0;if(intended&&Math.abs(dx)>16&&Math.abs(dx)>dy*1.5&&event.cancelable)event.preventDefault();if(Math.abs(dx)>=64)end({changedTouches:event.touches});}
 document.addEventListener('touchstart',start,{passive:true});document.addEventListener('touchmove',moveTouch,{passive:false});document.addEventListener('touchend',end,{passive:true});document.addEventListener('touchcancel',cancelTouch,{passive:true});media.addEventListener('change',sync);
 const lifecycle=new MutationObserver(()=>{if(!button.isConnected)release();});lifecycle.observe(document.body,{childList:true,subtree:true});
 release=()=>{lifecycle.disconnect();close();cancelTouch();media.removeEventListener('change',sync);document.removeEventListener('touchstart',start);document.removeEventListener('touchmove',moveTouch);document.removeEventListener('touchend',end);document.removeEventListener('touchcancel',cancelTouch);for(const {node,marker} of moved){if(marker.isConnected)marker.replaceWith(node);}root.classList.remove('has-mobile-library-drawer');dialog.remove();button.remove();};
 sync();
}
