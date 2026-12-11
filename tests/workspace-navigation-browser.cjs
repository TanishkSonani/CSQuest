const {chromium}=require('../tooling/browser-qa/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs/promises');
(async()=>{
 const {libraryFixture}=await import('./library-fixture.mjs');let cleanup,browser;
 const f=await libraryFixture({after:fn=>cleanup=fn},{courses:true});
 try{
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const context=await browser.newContext({viewport:{width:1440,height:1000},hasTouch:true,reducedMotion:'reduce'});await context.addCookies([{name:'csquest_session',value:f.token,url:f.base}]);const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(f.base+'/#subjects');await page.locator('.workspace-find-button').waitFor();
  assert.deepEqual(await page.locator('.workspace-nav-label').allTextContents(),['Learning','Your space']);
  await page.keyboard.press('Control+k');await page.getByRole('dialog',{name:'Find a page',exact:true}).waitFor();
  await page.getByRole('searchbox',{name:'Find a page'}).fill('storage');assert.equal(await page.locator('.workspace-finder-result').count(),1);
  await page.keyboard.press('Escape');await page.getByRole('button',{name:'Compact sidebar',exact:true}).click();
  await page.getByRole('button',{name:'Find a page',exact:true}).click();await page.getByRole('searchbox',{name:'Find a page'}).fill('no such page');assert.equal(await page.locator('.workspace-finder-result').count(),0);assert.match(await page.locator('.workspace-finder-count').textContent(),/No matching/);
  await page.getByRole('searchbox',{name:'Find a page'}).fill('settings');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await page.waitForURL('**/#settings');assert.equal(await page.locator('dialog[open]').count(),0);
  await page.getByRole('button',{name:'Expand sidebar',exact:true}).click();await page.setViewportSize({width:390,height:844});await page.locator('[data-action=more]').click();await page.locator('[data-action=find-page]').click();await page.getByRole('searchbox',{name:'Find a page'}).fill('practice');await page.keyboard.press('Escape');
  await f.ok(await f.req('folder',{drive:'boot',name:'Touch test folder'}));
  await page.goto(f.base+'/#library');await page.getByRole('button',{name:'Open boot storage',exact:true}).click();await page.locator('[data-lib-files]').waitFor();
  const drawer=page.getByRole('dialog',{name:'Library locations and tools'});
  const cdp=await context.newCDPSession(page),file=await page.locator('[data-lib-open]').first().boundingBox();
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:file.x+file.width-8,y:file.y+file.height/2}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:file.x+20,y:file.y+file.height/2}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await drawer.waitFor();await page.keyboard.press('Escape');assert.equal(await page.locator('[data-lib-entry]').count(),1);
  async function gesture(selector,dx,dy=0,{cancel=false,multi=false}={}){await page.locator(selector).first().evaluate((target,{dx,dy,cancel,multi})=>{
   const touch=(x,y,id=1)=>new Touch({identifier:id,target,clientX:x,clientY:y});const a=touch(240,300),b=touch(240+dx,300+dy),second=touch(250,310,2);
   target.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[a],changedTouches:[a]}));
   target.dispatchEvent(new TouchEvent(cancel?'touchcancel':'touchmove',{bubbles:true,cancelable:true,touches:cancel?[]:multi?[b,second]:[b],changedTouches:[b]}));
   target.dispatchEvent(new TouchEvent('touchend',{bubbles:true,touches:[],changedTouches:[b]}));
  },{dx,dy,cancel,multi});}
  await gesture('[data-lib-files]',-140);await drawer.waitFor();await gesture('.library-mobile-drawer header h2',-140);await drawer.waitFor({state:'hidden'});
  for(const args of [[-10,150,{}],[-140,0,{cancel:true}],[-140,0,{multi:true}]]){await gesture('[data-lib-files]',...args);assert.equal(await drawer.isVisible(),false);}
  await page.getByRole('button',{name:'Open Library menu',exact:true}).click();await gesture('[data-lib-search]',-140);assert.ok(await drawer.isVisible());await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');assert.equal(await page.locator('.workspace-finder').count(),0);
  const link=await f.ok(await f.req('public-links',{drive:'boot',days:1})),guest=await browser.newContext({viewport:{width:390,height:844},hasTouch:true}),pub=await guest.newPage();await pub.goto(f.base+'/library-share.html#'+link.token);await pub.locator('[data-public-drive]').click();
  await pub.locator('[data-public-files]').evaluate(target=>{const a=new Touch({identifier:1,target,clientX:260,clientY:300}),b=new Touch({identifier:1,target,clientX:100,clientY:300});target.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[a]}));target.dispatchEvent(new TouchEvent('touchmove',{bubbles:true,cancelable:true,touches:[b]}));target.dispatchEvent(new TouchEvent('touchend',{bubbles:true,touches:[],changedTouches:[b]}));});await pub.getByRole('dialog',{name:'Library locations and tools'}).waitFor();
  await fs.mkdir('qa-results/workspace-refresh',{recursive:true});await page.goto(f.base+'/#learn');await page.locator('.next-step').waitFor();await page.screenshot({path:'qa-results/workspace-refresh/learn-mobile.png'});await page.setViewportSize({width:1440,height:1000});await page.goto(f.base+'/#subjects');await page.locator('.catalog-progress').first().waitFor();await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.screenshot({path:'qa-results/workspace-refresh/subjects-dark.png'});
  assert.deepEqual(errors,[]);console.log('Workspace navigation passed: grouped navigation, compact sidebar, keyboard search, empty search, mobile finder, Library left swipe, vertical scroll rejection, cancellation, multitouch rejection, input protection and public Library swipe.');
 }finally{await browser?.close();await cleanup?.();}
})().catch(error=>{console.error(error);process.exitCode=1;});
