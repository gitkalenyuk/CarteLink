
'use strict'
const fs = require('node:fs')
const {join,resolve} = require('node:path')
const {pathToFileURL} = require('node:url')
const root = resolve(__dirname,'../..')
const output = join(root,'docs','assets','site')
const deps = require('node:module').createRequire(join(root,'target','preview-test','package.json'))
const {chromium} = deps('playwright-core')
const browserPath = process.env.PREVIEW_BROWSER || [
  join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
  join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe')
].find(file => fs.existsSync(file))
async function render(){
  const browser = await chromium.launch({executablePath:browserPath,headless:true})
  try {
    for(const mode of ['light','dark']){
      const page = await browser.newPage({viewport:{width:1280,height:640},colorScheme:mode})
      await page.goto(pathToFileURL(join(root,'blood','packaging','cover.html')).href)
      await page.evaluate(()=>document.fonts.ready)
      await page.evaluate(()=>Promise.all(Array.from(document.images).map(i=>i.decode())))
      await page.screenshot({path:join(output,mode==='light'?'cover.png':'cover-dark.png')})
      await page.close()
    }
  }finally{await browser.close()}
}
render().catch(e=>{console.error(e);process.exitCode=1})
