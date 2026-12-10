const {chromium}=require('../tooling/browser-qa/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs/promises');
(async()=>{
 const {libraryFixture}=await import('./library-fixture.mjs');let cleanup,browser;
 const f=await libraryFixture({after:fn=>cleanup=fn},{courses:true});
 try{
  const folder=await f.ok(await f.req('folder',{drive:'boot',name:'Course resources'}));
  for(let i=0;i<35;i++)await f.ok(await f.req('folder',{drive:'boot',name:'Folder '+String(i).padStart(2,'0')+' with a long readable name'}));
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'});await context.addCookies([{name:'csquest_session',value:f.token,url:f.base}]);const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await fs.mkdir('qa-results/library-mobile-drawer',{recursive:true});await page.goto(f.base+'/#library');await page.getByRole('button',{name:'Open boot storage',exact:true}).click();await page.getByRole('button',{name:'Open Course resources',exact:true}).waitFor();await page.locator('[data-lib-action=refresh]:enabled').waitFor({state:'attached'});
  const menu=page.getByRole('button',{name:'Open Library menu',exact:true}),drawer=page.getByRole('dialog',{name:'Library locations and tools'});
  for(const theme of ['light','dark'])for(const [width,height] of [[320,740],[390,844],[430,932],[844,390]]){
   await page.setViewportSize({width,height});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await menu.waitFor();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.waitForFunction(()=>document.querySelector('[data-lib-files]')?.clientHeight>innerHeight*.55);const content=await page.locator('[data-lib-files]').evaluate(e=>({height:e.clientHeight}));assert.ok(content.height>=height*.55);
   assert.equal(await page.locator('[data-lib-action=refresh]').isVisible(),false);await page.screenshot({path:`qa-results/library-mobile-drawer/${theme}-${width}-closed.png`});
   await menu.click();await drawer.waitFor();assert.equal(await menu.getAttribute('aria-expanded'),'true');assert.ok(await page.locator('[data-lib-action=refresh]').isVisible());assert.ok(await page.locator('.library-mobile-locations summary').isVisible());assert.equal(await drawer.evaluate(e=>e.getBoundingClientRect().left),0);
   await page.keyboard.press('Tab');assert.ok(await page.evaluate(()=>!!document.activeElement.closest('.library-mobile-drawer')));await page.screenshot({path:`qa-results/library-mobile-drawer/${theme}-${width}-open.png`});
   await page.keyboard.press('Escape');await drawer.waitFor({state:'hidden'});assert.equal(await menu.getAttribute('aria-expanded'),'false');
  }
  await page.setViewportSize({width:390,height:844});const cdp=await context.newCDPSession(page);
  async function swipe(x1,y1,x2,y2){await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x1,y:y1}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x2,y:y2}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});}
  await swipe(10,260,180,265);await drawer.waitFor();await swipe(200,280,50,285);await drawer.waitFor({state:'hidden'});
  await menu.click();await page.mouse.click(380,200);await drawer.waitFor({state:'hidden'});
  await menu.click();await page.locator('[data-lib-search]').pressSequentially('Course');assert.ok(await drawer.isVisible());await page.getByRole('button',{name:'Close Library menu',exact:true}).click();assert.equal(await page.locator('.library-file').count(),1);
  await menu.click();await page.locator('[data-lib-search]').fill('');await page.locator('.library-mobile-locations summary').click();await page.locator(`.library-tree [data-lib-folder="${folder.id}"]`).click();await drawer.waitFor({state:'hidden'});await page.locator('.library-breadcrumb').filter({hasText:'Course resources'}).waitFor();
  await page.setViewportSize({width:1440,height:1000});assert.equal(await menu.isVisible(),false);assert.ok(await page.locator('[data-lib-action=refresh]').isVisible());assert.ok(await page.locator('.library-sidebar').isVisible());
  const link=await f.ok(await f.req('public-links',{drive:'boot',days:1})),guest=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true}),pub=await guest.newPage();pub.on('pageerror',e=>errors.push(e.message));await pub.goto(f.base+'/library-share.html#'+link.token);await pub.locator('[data-public-drive]').click();await pub.getByRole('button',{name:'Open Library menu'}).click();await pub.locator('[data-public-search]').fill('Course');await pub.getByRole('button',{name:'Close Library menu'}).click();assert.equal(await pub.locator('.library-file').count(),1);assert.ok(await pub.locator('[data-public-files]').evaluate(e=>e.clientHeight>innerHeight*.55));
  assert.deepEqual(errors,[]);console.log('Mobile drawer passed: 55%+ file viewport, four phone/landscape sizes, both themes, edge swipe, swipe close, Escape, backdrop, focus containment, drawer search, tree navigation, desktop restoration and public page.');
 }finally{await browser?.close();await cleanup?.();}
})().catch(error=>{console.error(error);process.exitCode=1;});
