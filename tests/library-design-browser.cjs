const {selectFile}=require('./explorer-browser-helpers.cjs');
const {chromium}=require('../tooling/browser-qa/node_modules/playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
(async()=>{
 const {libraryFixture}=await import('./library-fixture.mjs');let cleanup,browser,page;
 const f=await libraryFixture({after:fn=>cleanup=fn},{courses:true,quota:64*1024**2});
 const output='qa-results/library-design';await fs.mkdir(output,{recursive:true});
 try{
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'});await context.addCookies([{name:'csquest_session',value:f.token,url:f.base}]);
  page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(f.base+'/#library');await page.locator('[data-lib-action=refresh]:enabled').waitFor({state:'attached'});
  // Real MP4s in both aspect ratios. Record concurrently for enough seekable time.
  const media=await page.evaluate(async()=>Promise.all([[160,90],[90,160]].map(async([width,height])=>{
   const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;const ctx=canvas.getContext('2d'),stream=canvas.captureStream(10),parts=[];
   const type=['video/mp4;codecs=avc1.42001E','video/mp4'].find(t=>MediaRecorder.isTypeSupported(t));if(!type)throw Error('MP4 recording is required for this integration check');
   const recorder=new MediaRecorder(stream,{mimeType:type});recorder.ondataavailable=e=>parts.push(e.data);const stopped=new Promise(r=>recorder.onstop=r);recorder.start();
   for(let i=0;i<24;i++){ctx.fillStyle=i%2?'#447744':'#99bbaa';ctx.fillRect(0,0,width,height);ctx.fillStyle='#ffffff';ctx.font='20px sans-serif';ctx.fillText(String(i),10,30);await new Promise(r=>setTimeout(r,100));}
   recorder.stop();await stopped;stream.getTracks().forEach(t=>t.stop());const data=new Uint8Array(await new Blob(parts).arrayBuffer());let binary='';for(const byte of data)binary+=String.fromCharCode(byte);return {width,height,type,data:btoa(binary)};
  })));
  const uploaded={};const json=async response=>{assert.equal(response.status(),200,await response.text());return response.json();};
  for(const video of [...media,{name:'unplayable.mp4',data:Buffer.from('Invalid video for playback error QA').toString('base64')}]){
   const name=video.name||(video.width>video.height?'landscape.mp4':'portrait.mp4'),buffer=Buffer.from(video.data,'base64'),u=await json(await context.request.post(f.base+'/api/library/upload',{headers:{'X-CSQuest-Request':'1'},data:{drive:'boot',name,size:buffer.length}}));
   await json(await context.request.put(f.base+`/api/library/chunk?id=${u.id}&offset=0`,{headers:{'X-CSQuest-Request':'1','Content-Type':'application/octet-stream'},data:buffer}));await json(await context.request.post(f.base+'/api/library/complete',{headers:{'X-CSQuest-Request':'1'},data:{id:u.id}}));uploaded[name]=u;
  }
  await page.getByRole('button',{name:'Open boot storage',exact:true}).click();
  await page.locator('.library-file-duration').filter({hasText:/00:0/}).first().waitFor({timeout:20000});
  const ids=Object.values(uploaded).map(u=>u.id);
  for(const name of Object.keys(uploaded))await selectFile(page,name);
  await page.locator('[data-video-total-action]').click();await page.locator('[data-video-total-output]').filter({hasText:'unavailable (excluded)'}).waitFor({timeout:20000});
  assert.match(await page.locator('[data-video-total-output]').innerText(),/2\/3 videos/);
  await page.locator('[data-explorer-menu=files]').click();assert.equal(await page.getByRole('button',{name:'Share selected item',exact:true}).locator('svg circle').count(),3);await page.keyboard.press('Escape');
  for(const theme of ['light','dark'])for(const width of [320,390,768,1440]){
   await page.setViewportSize({width,height:900});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
   await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,theme+' '+width+' page overflow');
   const row=page.locator('.library-file').filter({hasText:'landscape.mp4'});assert.ok(await row.locator('.library-file-duration').isVisible());
   if(width<=650){assert.ok(await page.locator('.library-mobile-menu').evaluate(e=>e.getBoundingClientRect().height>=48));assert.ok(await row.locator('[data-file-menu]').evaluate(e=>e.getBoundingClientRect().height>=44));assert.equal(await page.locator('[data-lib-entry] input[type=checkbox]').count(),0);}
   await page.screenshot({path:`${output}/${theme}-${width}.png`});
  }
  await page.locator('[data-lib-search]').fill('landscape');await page.waitForTimeout(100);assert.equal(await page.locator('.library-file').count(),1);
  await page.locator('.library-file-duration').filter({hasText:/00:0/}).waitFor();
  const link=await f.ok(await f.req('public-links',{drive:'boot',days:1})),guest=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),pub=await guest.newPage();pub.on('pageerror',e=>errors.push(e.message));await pub.goto(f.base+'/library-share.html#'+link.token);await pub.locator('[data-public-drive]').click();await pub.locator(`[data-lib-entry="${uploaded['landscape.mp4'].id}"] .library-file-duration`).filter({hasText:/00:0/}).waitFor();await pub.locator(`[data-lib-entry="${uploaded['landscape.mp4'].id}"] [data-file-menu]`).click();await pub.getByRole('menuitem',{name:'Select file',exact:true}).click();await pub.locator('[data-video-total-action]').click();await pub.locator('[data-video-total-output]').filter({hasText:'1/1 videos'}).waitFor();assert.equal(await pub.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await pub.screenshot({path:`${output}/public-390.png`});
  await pub.locator('[data-explorer-menu=files]').click();await pub.getByRole('menuitem',{name:'Clear selection',exact:true}).click();assert.equal(await pub.locator('[data-lib-entry].is-selected').count(),0);assert.equal(await pub.locator('.library-video-selection').isVisible(),false);
  assert.deepEqual(errors,[]);console.log('Library design passed: real MP4 metadata, selected 2/3 duration with unavailable exclusion, share icon, desktop/mobile light/dark, touch targets, bounded layouts, search and public unselect.');
 }finally{await browser?.close();await cleanup?.();}
})().catch(error=>{console.error(error);process.exitCode=1;});
