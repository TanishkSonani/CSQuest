import {icon} from './icons.js';
const groups=[['Learning',['subjects','learn','practice','errors','roadmap']],['Your space',['podcasts','library','progress','social','help']]];
export function pageFinder(){
 const existing=document.querySelector('.workspace-finder');if(existing){existing.close();return;}
 if(document.querySelector('dialog[open]'))return;
 const pages=new Map();document.querySelectorAll('.sidebar a.nav-item').forEach(a=>{const href=a.getAttribute('href');if(/^#[a-z-]+$/.test(href)&&!pages.has(href))pages.set(href,{name:a.querySelector('span')?.textContent.trim()||a.textContent.trim(),svg:a.querySelector('svg')?.outerHTML||icon('arrow')});});
 if(!pages.size)return;
 const dialog=document.createElement('dialog');dialog.className='platform-dialog workspace-finder';dialog.setAttribute('aria-label','Find a page');
 dialog.innerHTML='<div class="modal-heading"><h2>Where would you like to go?</h2><button type="button" class="icon-button" aria-label="Close page finder">'+icon('close')+'</button></div><label class="workspace-finder-label">Find a page<input type="search" autocomplete="off" placeholder="Learning, practice, files, settings…"></label><p class="workspace-finder-count" role="status"></p><nav aria-label="Matching pages"></nav><p class="tiny-note">Arrow keys to move · Enter to open · Escape to close</p>';
 const input=dialog.querySelector('input'),list=dialog.querySelector('nav');
 function render(){const query=input.value.toLocaleLowerCase().trim(),items=[...pages].filter(([href,p])=>(p.name+' '+href.slice(1)+(href==='#library'?' files folders storage':'')).toLocaleLowerCase().includes(query));list.replaceChildren();for(const [href,p] of items){const link=document.createElement('a');link.href=href;link.className='workspace-finder-result';link.innerHTML=p.svg;const name=document.createElement('span');name.textContent=p.name;link.append(name);link.onclick=()=>dialog.close();list.append(link);}dialog.querySelector('[role=status]').textContent=items.length?items.length+' pages':'No matching pages. Try another name.';}
 input.oninput=render;dialog.querySelector('button').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());
 dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();}});
 dialog.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();dialog.close();return;}if(!['ArrowDown','ArrowUp'].includes(event.key))return;const links=[...list.querySelectorAll('a')];if(!links.length)return;event.preventDefault();const index=links.indexOf(document.activeElement),next=index<0?(event.key==='ArrowDown'?0:links.length-1):(index+(event.key==='ArrowDown'?1:-1)+links.length)%links.length;links[next].focus();});
 document.body.append(dialog);render();dialog.showModal();input.focus();
}
document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!event.altKey){if(!document.querySelector('.sidebar')||document.body.classList.contains('is-library-workspace'))return;event.preventDefault();pageFinder();}});
window.addEventListener('hashchange',()=>document.querySelector('.workspace-finder')?.close());
export function mountWorkspaceUI(){
 const sidebar=document.querySelector('.sidebar');if(!sidebar||document.body.classList.contains('is-library-workspace'))return;
 const nav=sidebar.querySelector('nav[aria-label="Main navigation"]');
 if(!nav||sidebar.querySelector('.workspace-find-button'))return;
 const section=document.createDocumentFragment();for(const [label,ids] of groups){const links=ids.map(id=>nav.querySelector('a[href="#'+id+'"]')).filter(Boolean);if(links.length){const heading=document.createElement('span');heading.className='workspace-nav-label';heading.textContent=label;section.append(heading,...links);}}nav.prepend(section);
 const find=document.createElement('button');find.type='button';find.className='workspace-find-button';find.setAttribute('aria-label','Find a page');find.innerHTML=icon('search')+'<span>Find a page</span><kbd>Ctrl K</kbd>';find.onclick=pageFinder;nav?.before(find);
}
