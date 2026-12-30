async function selectFile(page,name,details=false){
 const open=page.getByRole('button',{name:'Open '+name,exact:true}),row=open.locator('xpath=ancestor::*[@data-lib-entry]');
 if(!await row.evaluate(e=>e.classList.contains('is-selected'))){if(await row.evaluate(e=>!!e.closest('.is-selecting-files')))await open.click();else{await row.locator('[data-file-menu]').click();await page.getByRole('menuitem',{name:'Select file',exact:true}).click();}}
 if(details&&await page.locator('.library-browser-layout').evaluate(e=>e.classList.contains('is-details-hidden'))){await page.locator('[data-explorer-menu=view]').click();await page.locator('[data-lib-command=details]').click();}
}
async function fileAction(page,action,name){const layout=page.locator('.library-browser-layout');if(page.viewportSize().width<=1250&&await layout.count()&&!await layout.evaluate(e=>e.classList.contains('is-details-hidden')))await page.locator('[data-lib-action=details-close]').click();await selectFile(page,name);await page.locator('[data-explorer-menu='+(action==='details'?'view':'files')+']').click();await page.locator('[data-lib-command='+action+']').click();}
module.exports={selectFile,fileAction};
