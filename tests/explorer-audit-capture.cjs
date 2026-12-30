const {chromium}=require('../tooling/browser-qa/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs/promises');
const phase=process.argv[2]||'before';
(async()=>{
 const {libraryFixture}=await import('./library-fixture.mjs'),{fakeObjectStore}=await import('./fake-object-store.mjs');let cleanup,browser,page;
 const f=await libraryFixture({after:fn=>cleanup=fn},{courses:true,objectStore:fakeObjectStore()});
 const out='qa-results/explorer-audit';await fs.mkdir(out,{recursive:true});
 try{
  const coa=await f.ok(await f.req('folder',{drive:'block',name:'COA'})),ds=await f.ok(await f.req('folder',{drive:'block',name:'DS'}));
  await f.ok(await f.req('folder',{drive:'block',parent:coa.id,name:'Week 1'}));
  await f.ok(await f.req('folder',{drive:'boot',name:'Resources'}));
  const batch=await f.ok(await f.req('prepare',{drive:'block',parent:coa.id,files:Array.from({length:45},(_,i)=>({name:`Lecture ${String(i+1).padStart(2,'0')} - Computer organization study notes.txt`,size:0}))}));
  for(const u of batch.uploads)await f.ok(await f.req('complete',{id:u.id}));
  const finished=batch.uploads[0],verified=await f.ok(await f.req('upload?id='+finished.id));
  assert.equal(verified.status,'ready');assert.equal(verified.id,finished.id);
  const cancelReady=await f.req('cancel',{id:finished.id});assert.equal(cancelReady.status,409);assert.equal((await f.req('file?id='+finished.id)).status,200);
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const context=await browser.newContext({viewport:{width:1440,height:900},hasTouch:true,reducedMotion:'reduce'});await context.addCookies([{name:'csquest_session',value:f.token,url:f.base}]);
  await context.addInitScript(({key,upload})=>{if(!sessionStorage.getItem('audit-seeded')){localStorage.setItem(key,JSON.stringify([upload]));sessionStorage.setItem('audit-seeded','1');}},{key:'csquest:library-uploads:'+f.ownerId,upload:{...finished,originalName:finished.name,uploaded:0,size:0,state:'paused'}});
  page=await context.newPage();const errors=[],requests=[];page.on('pageerror',e=>{errors.push(e.message);console.error('BROWSER',e.stack);});page.on('console',m=>{if(m.type()==='error')console.error('CONSOLE',m.text());});page.on('request',r=>{if(r.url().includes('/api/library/upload?'))requests.push(r.url());});
  await page.goto(f.base+'/#library');await page.getByRole('button',{name:'Open block storage',exact:true}).waitFor();await page.getByRole('button',{name:'Open block storage',exact:true}).dblclick();await page.getByRole('button',{name:'Open COA',exact:true}).waitFor();await page.getByRole('button',{name:'Open COA',exact:true}).dblclick();await page.locator('[data-lib-entry]').first().waitFor();
  const records=[];
  for(const [width,height] of [[1440,900],[1024,768],[390,844]]){
   await page.setViewportSize({width,height});await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:`${out}/${phase}-explorer-${width}x${height}.png`});
   records.push(await page.evaluate(({width,height})=>{
    const root=document.querySelector('[data-library]'),files=root.querySelector('[data-lib-files]'),rect=files?.getBoundingClientRect(),head=root.querySelector('.library-file-head')?.getBoundingClientRect(),visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.opacity!=='0'&&r.bottom>0&&r.top<innerHeight;},rows=[...root.querySelectorAll('[data-lib-entry]')],tray=document.querySelector('[data-transfer-panel=private],[data-library-tray]')?.getBoundingClientRect();
    return {width,height,fileTop:rect?.top??null,fileContainerHeight:rect?.height??0,fileBrowsingHeight:rect?Math.max(0,Math.min(innerHeight,rect.bottom)-Math.max(0,rect.top)):0,tableHeaderHeight:head?.height??0,fileRowHeight:rows[0]?.getBoundingClientRect().height??0,visibleRows:rows.filter(e=>{const r=e.getBoundingClientRect();return r.top>=Math.max(rect?.top||0,head?.bottom||0)&&r.bottom<=Math.min(rect?.bottom||innerHeight,innerHeight);}).length,permanentlyVisibleControls:[...root.querySelectorAll('button,input,select,summary')].filter(visible).length,horizontalOverflow:document.documentElement.scrollWidth>innerWidth,perFileCheckboxes:root.querySelectorAll('[data-lib-entry] input[type=checkbox]').length,toolbarHeight:rect?.top??null,tree:[...root.querySelectorAll('.library-sidebar button')].map(e=>({text:e.textContent.trim(),parent:e.closest('[data-tree-branch]')?.dataset.treeBranch||null,current:e.classList.contains('is-current')})),tray:tray?{width:tray.width,height:tray.height,top:tray.top}:null};
   },{width,height}));
  }
  await page.setViewportSize({width:1440,height:900});await page.locator('[data-transfer-action=expand],[data-lib-action=tray]').first().click();await page.screenshot({path:`${out}/${phase}-transfers-1440x900.png`});
  const transfer=await page.locator('[data-library-tray]').innerText();const expandedTray=await page.locator('[data-library-tray]').evaluate(e=>({width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}));
  const report={phase,records,expandedTray,staleTransfer:{backend:{id:verified.id,status:verified.status,verified:verified.verified},cancelReadyStatus:cancelReady.status,fileSurvived:true,clientText:transfer,reconciliationRequests:requests.map(u=>new URL(u).pathname+new URL(u).search)},errors};
  await fs.writeFile(`${out}/${phase}-metrics.json`,JSON.stringify(report,null,2));
  console.log(JSON.stringify({phase,records:records.map(({tree,...record})=>record),expandedTray,transfer,errors},null,2));
 }catch(error){if(page){await page.screenshot({path:out+'/'+phase+'-failure.png'});console.error(await page.locator('body').innerText());}throw error;}finally{await browser?.close();await cleanup?.();}
})().catch(error=>{console.error(error);process.exitCode=1;});
