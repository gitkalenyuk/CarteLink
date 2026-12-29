
'use strict'
const fs = require('node:fs')
const http = require('node:http')
const {join,resolve,extname,sep} = require('node:path')
const {pathToFileURL} = require('node:url')
const assert = require('node:assert/strict')
const root = resolve(__dirname,'../..')
const output = join(root,'target','site-qa')
const deps = require('node:module').createRequire(join(root,'target','preview-test','package.json'))
const {chromium} = deps('playwright-core')
const browserPath = process.env.PREVIEW_BROWSER || [
  join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
  join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe')
].find(file => fs.existsSync(file))
const dir = resolve(process.argv.slice(2).find(arg=>!arg.startsWith('--')) || join(root,'docs'))
assert.ok(fs.existsSync(join(dir,'index.html')),'expected the directory with CarteLink index.html')
const types = {'.png':'image/png','.webp':'image/webp','.ico':'image/x-icon','.woff2':'font/woff2','.css':'text/css','.js':'application/javascript','.html':'text/html','.svg':'image/svg+xml'}
const server = http.createServer((req,res)=>{
  const path = req.url.split('?')[0]
  const file = resolve(dir,'.'+(path==='/'?'/index.html':path))
  if (!file.startsWith(dir+sep) || !fs.existsSync(file)) {res.writeHead(404).end();return}
  res.writeHead(200,{'Content-Type':types[extname(file)] || 'application/octet-stream'})
  fs.createReadStream(file).pipe(res)
})
const errors=[],issues=[]
async function evaluate(bundle, browser, base, mode, width, height){
  const filename=mode+'-'+width
  const context = await browser.newContext({viewport:{width,height},colorScheme:mode,reducedMotion:'reduce'})
  const page = await context.newPage()
  const external=[]
  await page.route('**/*', route=>{
    const url=route.request().url()
    if(url.startsWith(base)|| url.startsWith('file:///')||url.startsWith('data:'))return route.continue()
    external.push(url)
    return route.abort()
  })
  page.on('pageerror',e=>errors.push(String(e)))
  page.on('console',m=>{ if(m.type()==='error')errors.push(m.text().slice(0,200)) })
  await page.goto(base,{waitUntil:'load'})
  await page.evaluate(()=>document.fonts.ready)
  const metrics = await page.evaluate(()=>({
    body:document.documentElement.scrollWidth,
    titleHeight:Math.round(document.querySelector('h1').getBoundingClientRect().height/parseFloat(getComputedStyle(document.querySelector('h1')).lineHeight)),
    heroBottom:Math.round(document.querySelector('.hero').getBoundingClientRect().bottom),
    art:document.querySelector('.product img').naturalWidth,
    loaded:document.fonts.check('700 18px Manrope','привіт'),
    tone:document.documentElement.dataset.tone
  }))
  if (width>=360) assert.equal(metrics.titleHeight,2,JSON.stringify({width,...metrics}))
  assert.equal(metrics.tone,mode)
  assert.ok(metrics.body<=width,`overflow ${width} rendered ${metrics.body}`)
  assert.ok(metrics.art>0)
  assert.equal(await page.locator('#meters .meter').count(),3)
  const active = () =>page.locator('.meter[aria-pressed=true] span').nth(1).textContent()
  const next=()=>page.locator('.send').click()
  assert.equal(await active(),'Особистий')
  await next()
  assert.equal(await active(),'Особистий')
  await next()
  assert.equal(await active(),'Робочий')
  await page.locator('[data-mode=round]').click()
  for (const name of ['Робочий','Резервний','Особистий']) {
    await next()
    assert.equal(await active(),name)
  }
  await page.locator('[data-mode=manual]').click()
  await page.locator('.meter').nth(2).click()
  for(let i=0;i<4;i++)await next()
  assert.equal(await page.locator('.send').isDisabled(),true)
  await page.locator('.meter').nth(0).click()
  assert.equal(await active(),'Особистий')
  await page.locator('[data-mode=drain]').click()
  for(let i=0;i<11;i++)await next()
  assert.equal((await page.locator('.send').textContent()).trim(),'Спробувати ще раз')
  await next()
  assert.equal(await page.locator('#counter').textContent(),'Надіслано 0')
  for(const screen of ['first','login','preview','home','accounts','policy','activity','usage','doctor','first']) {
    await page.locator(`[data-screen=${screen}]`).click()
    await page.locator('#screen').evaluate(img=>img.decode())
    assert.ok((await page.locator('#screen').getAttribute('src')).endsWith(`${mode}-${screen}.png`))
  }
  const viewer=page.locator('#viewer')
  const openViewer=page.locator('.screen-stage')
  await openViewer.click()
  assert.equal(await viewer.isVisible(),true)
  await page.keyboard.press('ArrowLeft')
  assert.equal(await viewer.locator('strong').textContent(),'Діагностика')
  await page.locator('#enlarged').evaluate(img=>img.decode())
  assert.ok((await page.locator('#enlarged').getAttribute('src')).endsWith(`${mode}-doctor.png`))
  const zoomed=async()=>await viewer.getAttribute('data-zoom')==='true'
  assert.equal(await zoomed(),width<740)
  if (width>=740) await viewer.locator('.zoom').click()
  assert.equal(await page.locator('#enlarged').evaluate(img=>img.offsetWidth),1120)
  assert.ok(await viewer.evaluate(element=>element.scrollWidth<=element.clientWidth),'viewer overflow')
  if(width<740)assert.ok(await viewer.locator('.pan').evaluate(v=>v.scrollWidth>v.clientWidth),'missing pan')
  if(width===390) {
    assert.equal(await viewer.locator('.pan').evaluate(v=>v.scrollLeft),294)
    await page.screenshot({path:join(output,filename+'-viewer-detail.png')})
  }
  await viewer.locator('.zoom').click()
  assert.equal(await zoomed(),false)
  assert.ok(await viewer.locator('.pan').evaluate(v=>v.scrollWidth<=v.clientWidth+1),'fitted image overflow')
  if ([320,390,1440].includes(width)) await page.screenshot({path:join(output,filename+'-viewer.png')})
  if(width===1440||width===390){
    await page.evaluate(fs.readFileSync(deps.resolve('axe-core/axe.min.js'),'utf8'))
    const report=await page.evaluate(async ()=>(await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations.map(v=>[v.id,v.nodes.map(n=>n.target[0]).slice(0,6)]))
    if(report.length)issues.push([filename+'-viewer',report])
  }
  await viewer.locator('.prev').click()
  assert.equal(await viewer.locator('strong').textContent(),'Використання')
  await viewer.locator('.next').click()
  await page.keyboard.press('ArrowRight')
  assert.equal(await viewer.locator('strong').textContent(),'Програма')
  await page.keyboard.press('Escape')
  assert.equal(await viewer.isVisible(),false)
  assert.ok(await openViewer.evaluate(button=>button===document.activeElement),'dialog did not return focus')
  await openViewer.click()
  await viewer.locator('.dismiss').click()
  assert.equal(await viewer.isVisible(),false)
  if(width<950){
    await page.locator('.menu').click()
    assert.equal(await page.locator('#nav').isVisible(),true)
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('#nav').isVisible(),false)
  }
  await page.locator('#diagnostics summary').click()
  assert.equal(await page.locator('#diagnostics p').isVisible(),true)
  await page.locator('#diagnostics summary').click()
  await page.locator('details.build summary').click()
  assert.equal(await page.locator('details.build .command').isVisible(),true)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'open build overflow')
  await page.locator('details.build summary').click()
  await page.locator('.answers summary').first().click()
  await page.locator('.answers summary').first().click()
  await page.evaluate(()=>window.scrollTo(0,0))
  await page.evaluate(()=>Promise.all(Array.from(document.images).map(i=>i.decode())))
  if ([1440,390,1024,768,320].includes(width)) {
    await page.screenshot({path:join(output,filename+'.png')})
    await page.screenshot({path:join(output,filename+'-page.png'),fullPage:true})
  }
  if(width===1440||width===390){
    await page.evaluate(fs.readFileSync(deps.resolve('axe-core/axe.min.js'),'utf8'))
    const scan = await page.evaluate(async () => window.axe ? (await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations.map(v=>[v.id,v.nodes.map(n=>n.target[0]).slice(0,6)]) : null)
    if(!scan || scan.length)issues.push([filename,scan])
  }
  await page.locator('.theme').click()
  await page.locator('.theme').click()
  assert.equal(await page.locator('html').getAttribute('data-tone'),'dark')
  await page.locator('.theme').click()
  assert.equal(await page.locator('html').getAttribute('data-tone'),mode)
  assert.equal(external.length,0)
  await context.close()
  return {width,...metrics}
}
async function checkPortable(browser){
  const folder=join(root,'target','site')
  const page=await browser.newPage({viewport:{width:1366,height:840},reducedMotion:'reduce'})
  const external=[]
  try {
    await page.route('**/*',route=>{
      if(route.request().url().startsWith('file:///'))return route.continue()
      external.push(route.request().url())
      return route.abort()
    })
    await page.goto(pathToFileURL(join(folder,'index.html')).href)
    await page.evaluate(()=>document.fonts.ready)
    assert.equal(await page.locator('html[data-bundle]').count(),1)
    const name='CarteLink-Windows-x64.zip'
    const downloads=page.locator('[data-download]')
    assert.equal(await downloads.count(),2)
    for (const link of await downloads.all()) {
      assert.equal(await link.getAttribute('href'),'./'+name)
      assert.equal(await link.getAttribute('download'),name)
    }
    await page.screenshot({path:join(output,'local.png')})
    const [dl]=await Promise.all([page.waitForEvent('download',{timeout:5000}),downloads.first().click()])
    assert.equal(dl.suggestedFilename(),name)
    assert.ok(fs.readFileSync(await dl.path()).equals(fs.readFileSync(join(root,'target','blood','Release',name))),'offline ZIP differs from Release')
    await dl.delete()
    assert.deepEqual(external,[])
  }finally{
    await page.close()
  }
}

async function run(){
  fs.mkdirSync(output,{recursive:true})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const browser=await chromium.launch({executablePath:browserPath,headless:true})
  const origin=`http://127.0.0.1:${server.address().port}/`
  try {
    const results=[]
    for(const [w,h] of [[1440,940],[390,844],[1024,768],[768,1024],[320,720],[360,780],[740,930],[741,930],[900,790],[950,800],[1280,800],[1920,1080]]){
      for(const mode of w===1440||w===390?['light','dark']:['light']){
        const m=await evaluate(false,browser,origin,mode,w,h)
        results.push(m)
      }
    }
    const local=await evaluate(true,browser,pathToFileURL(join(dir,'index.html')).href,'dark',1366,800)
    const portable=process.argv.includes('--package')
    if(portable)await checkPortable(browser)
    console.log(JSON.stringify({scenarios:results.length+1+Number(portable),portable,local,issues,errors:[...new Set(errors)].slice(0,5)}))
    assert.deepEqual(issues,[])
    assert.deepEqual(errors,[])
  } finally {await browser.close();server.close()}
}
run().catch(e=>{console.error(e);server.close();process.exitCode=1})
