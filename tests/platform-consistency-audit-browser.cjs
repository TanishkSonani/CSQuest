const {chromium}=require('../tooling/browser-qa/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs/promises');
(async()=>{
 const {libraryFixture}=await import('./library-fixture.mjs');let cleanup,browser;
 const f=await libraryFixture({after:fn=>cleanup=fn},{courses:true});
 const phase=process.argv[2]||'before',out='qa-results/explorer-audit/platform';await fs.mkdir(out,{recursive:true});
 try{
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});await context.addCookies([{name:'csquest_session',value:f.token,url:f.base}]);const page=await context.newPage(),errors=[],records=[];page.on('pageerror',e=>errors.push(e.message));
  const routes=['subjects','learn','practice','errors','roadmap','progress','social','account','settings','help','admin','admin-reports','podcasts'];
  for(const [width,height] of [[1440,900],[390,844]])for(const theme of ['light','dark'])for(const route of routes){
   await page.setViewportSize({width,height});await page.goto(f.base+'/#'+route);await page.locator('main').waitFor();await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await page.evaluate(()=>document.fonts.ready);
   if(route==='social')await page.waitForFunction(()=>document.querySelector('[data-social-root]')?.getAttribute('aria-busy')==='false');
   if(['admin','admin-reports'].includes(route))await page.locator('[data-admin-content]').waitFor();
   records.push(await page.evaluate(({route,width,height,theme})=>{
    const main=document.querySelector('main'),vis=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&r.bottom>0&&r.top<innerHeight;};
    const controls=[...main.querySelectorAll('button,input,select,textarea,summary')].filter(vis),unnamedButtons=controls.filter(e=>e.matches('button')&&!e.getAttribute('aria-label')&&!e.getAttribute('aria-labelledby')&&!e.title&&!e.textContent.trim()).map(e=>({html:e.outerHTML.slice(0,260)}));
    const unlabeledInputs=controls.filter(e=>e.matches('input:not([type=hidden]):not([type=submit]),select,textarea')&&!e.getAttribute('aria-label')&&!e.getAttribute('aria-labelledby')&&!e.labels?.length&&!e.title).map(e=>({name:e.name,type:e.type,html:e.outerHTML.slice(0,260)}));
    return {route,width,height,theme,horizontalOverflow:document.documentElement.scrollWidth>innerWidth,visibleControls:controls.length,unnamedButtons,unlabeledInputs};
   },{route,width,height,theme}));
   if(['subjects','practice','settings','admin','help','podcasts'].includes(route))await page.screenshot({path:`${out}/${phase}-${route}-${theme}-${width}x${height}.png`});
  }
  await fs.writeFile(`${out}/${phase}-results.json`,JSON.stringify({records,errors},null,2));
  assert.deepEqual(errors,[]);console.log(JSON.stringify({pages:routes,states:records.length,issues:records.filter(r=>r.horizontalOverflow||r.unnamedButtons.length||r.unlabeledInputs.length)},null,2));
 }finally{await browser?.close();await cleanup?.();}
})().catch(error=>{console.error(error);process.exitCode=1;});
