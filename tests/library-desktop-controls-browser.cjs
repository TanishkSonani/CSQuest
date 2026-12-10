const {chromium}=require('../tooling/browser-qa/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs/promises');
(async()=>{
 const {libraryFixture}=await import('./library-fixture.mjs');let cleanup,browser;
 const f=await libraryFixture({after:fn=>cleanup=fn},{courses:true});
 try{
  await f.ok(await f.req('folder',{drive:'boot',name:'Course resources'}));
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'});await context.addCookies([{name:'csquest_session',value:f.token,url:f.base}]);const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await fs.mkdir('qa-results/library-desktop-controls',{recursive:true});
  await page.goto(f.base+'/#library');await page.locator('.library-storage-details table').waitFor();assert.equal(await page.locator('.library-storage-details').evaluate(e=>e.tagName),'SECTION');assert.ok(await page.locator('.library-storage-details tbody tr').count()>=2);assert.equal(await page.locator('.library-storage-details td').first().evaluate(e=>getComputedStyle(e).textAlign),'right');
  assert.equal(await page.locator('[data-library] input[type=search]').count(),1);assert.ok(await page.getByRole('searchbox',{name:'Search entire Library'}).isVisible());assert.equal(await page.locator('[data-library-tools] button').count(),await page.locator('[data-library-tools] button svg').count());
  for(const theme of ['light','dark']){await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await page.screenshot({path:`qa-results/library-desktop-controls/overview-${theme}.png`});}
  await page.locator('[data-lib-drive=boot]').dblclick();await page.locator('[data-lib-files]').waitFor();assert.equal(await page.locator('[data-library] input[type=search]').count(),1);
  await page.getByRole('searchbox',{name:'Search entire Library'}).fill('Course');await page.locator('[data-library-search] select[name=type]').selectOption('folder');await page.getByRole('button',{name:'SEARCH ALL LOCATIONS',exact:true}).click();await page.locator('[data-search-results]').filter({hasText:'Course resources'}).waitFor();
  await page.locator('[data-select-all]').click();assert.equal(await page.locator('.library-file-selector:checked').count(),1);await page.locator('[data-unselect-all]').click();assert.equal(await page.locator('.library-file-selector:checked').count(),0);assert.ok(await page.locator('[data-lib-command=download]').isDisabled());assert.equal(await page.locator('.library-open-hint').count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:'qa-results/library-desktop-controls/files-dark.png'});assert.deepEqual(errors,[]);console.log('Desktop controls passed: one visible search, adjacent filters and real search results, expanded storage table, aligned numbers, icon navigation, both themes and drive browsing.');
 }finally{await browser?.close();await cleanup?.();}
})().catch(error=>{console.error(error);process.exitCode=1;});
