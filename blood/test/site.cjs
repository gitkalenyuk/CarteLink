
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
  if (width === 390 || width === 1440) {
    await page.keyboard.press('Tab')
    assert(await page.locator('.skip').evaluate(el=>document.activeElement===el && el.getBoundingClientRect().y >= 0))
    await page.keyboard.press('Tab')
    assert(await page.locator('.skip').evaluate(el=>getComputedStyle(el).pointerEvents==='none'))
  }
  const partners = page.locator('.partners')
  assert.equal(await partners.locator('li img').count(), 8)
  assert.match(await partners.innerText(), /Antigravity CLI/)
  const bounds = await partners.evaluate(el => {
    const row = el.getBoundingClientRect()
    return Array.from(el.querySelectorAll('li')).every(li => {
      const item = li.getBoundingClientRect()
      return item.left >= row.left - 1 && item.right <= row.right + 1
    })
  })
  assert(bounds, 'Program list overflow at ' + width)
  const steps = page.locator('#app-guide')
  assert(await steps.isHidden())
  assert.equal(await partners.locator('button[data-guide]').count(),8)
  const guides = [
    ['claude', /Anthropic.+перевірити вхід/is], ['codex', /ChatGPT/],
    ['opencode', /Інший сервіс.+Claude Agent/s], ['gemini', /Google Cloud.+\/quit/s],
    ['antigravity', /Я вже ввійшов.+\/logout/s], ['copilot', /\/login.+\/user switch/s],
    ['kimi', /CLI 2.+Git Bash/s], ['qwen', null]
  ]
  const full = bundle || [320,390,1440].includes(width)
  for(const [client,pattern] of full ? guides : guides.slice(0,1)){
    const button = partners.locator('[data-guide="'+client+'"]')
    await button.focus()
    await page.keyboard.press('Enter')
    assert.equal(await button.getAttribute('aria-expanded'),'true')
    assert.equal(await partners.locator('[aria-expanded=true]').count(),1)
    assert(await steps.locator('h2').evaluate(el=>el === document.activeElement))
    assert.ok((await steps.locator('h2').textContent()).includes(await button.textContent()))
    assert.equal(await steps.locator('li').count(),3)
    const api = steps.locator('[data-guide-mode=api]')
    if(pattern){
      assert.match(await steps.innerText(),pattern)
      if(client === 'claude' && [1440,390].includes(width)){
        await steps.screenshot({path:join(output,filename+'-guide.png')})
        await page.evaluate(fs.readFileSync(deps.resolve('axe-core/axe.min.js'),'utf8'))
        const report=await page.evaluate(async ()=>(await window.axe.run(document.querySelector('#app-guide'),
          {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
        if(report.length)issues.push([filename+'-guide',report])
        await steps.locator('a').click()
        assert.equal(await page.locator('[data-screen=subscriptions]').getAttribute('aria-pressed'),'true')
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), 'Subscription guide overflow')
      await api.click()
    } else {
      assert(await api.isHidden())
      assert.match(await steps.innerText(),/Qwen Code доступне підключення через API/)
    }
    assert.equal(await api.getAttribute('aria-pressed'),'true')
    assert.match(await steps.innerText(), client === 'antigravity' ? /відкличте доступ у «Сеансах»/ : /Переглянути файли й акаунти.+Відкрити проєкт.+Скасувати зміни/s)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), 'API guide overflow')
    if(full && ['claude','antigravity','codex'].includes(client)){
      await steps.locator('a').click()
      const wanted = client === 'claude' ? 'preview' : client === 'codex' ? 'project' : 'first'
      assert.equal(await page.locator('[data-screen='+wanted+']').getAttribute('aria-pressed'),'true')
      await steps.locator('.guide-close').click()
    } else await page.keyboard.press('Escape')
    assert(await steps.isHidden())
    assert.equal(await button.getAttribute('aria-expanded'),'false')
    assert(await button.evaluate(el=>el===document.activeElement))
  }
  await partners.locator('[data-guide=opencode]').click()
  await partners.locator('[data-guide=claude]').click()
  assert.equal(await partners.locator('[aria-expanded=true]').count(),1)
  await partners.locator('[data-guide=claude]').click()
  assert(await steps.isHidden())
  await partners.locator('a').click()
  const guide = page.locator('details:has(#other-programs)')
  assert(await guide.evaluate(el => el.open && document.activeElement === el.querySelector('summary')))
  assert.match(await guide.innerText(), /GitHub Copilot CLI та Kimi Code CLI 2/)
  assert.match(await guide.innerText(), /cartelink-main/)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), 'Program guide overflow')
  await page.keyboard.press('Enter')
  assert.equal(await guide.evaluate(el => el.open), false)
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
  assert(await page.locator('#weights').isVisible())
  const weight = n => page.locator('[data-weight="'+n+'"]')
  await weight(2).click()
  assert.equal(await weight(2).getAttribute('aria-pressed'),'true')
  assert.match(await page.locator('#result').textContent(),/2 з 4/)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), 'Weight controls overflow')
  for (const name of ['Особистий','Робочий','Резервний','Особистий','Особистий']) {
    assert.equal(await active(),name)
    await next()
  }
  if ([320,390,1440].includes(width)) {
    await page.locator('.device').screenshot({path:join(output,filename+'-weighted.png')})
  }
  await weight(3).click()
  assert.equal(await page.locator('#counter').textContent(),'Надіслано 0')
  assert.match(await page.locator('#result').textContent(),/3 з 5/)
  for (const name of ['Особистий','Особистий','Робочий','Резервний','Особистий']) {
    assert.equal(await active(),name)
    await next()
  }
  if(width === 390) {
    for(let i=0;i<10;i++) await next()
    assert.equal((await page.locator('.send').textContent()).trim(),'Спробувати ще раз')
    await next()
    assert.equal(await weight(3).getAttribute('aria-pressed'),'true')
  }
  await page.locator('[data-mode=manual]').click()
  assert(await page.locator('#weights').isHidden())
  await page.locator('.meter').nth(2).click()
  for(let i=0;i<4;i++)await next()
  assert.equal(await page.locator('.send').isDisabled(),true)
  await page.locator('.meter').nth(0).click()
  assert.equal(await active(),'Особистий')
  await page.locator('[data-mode=once]').click()
  assert.equal(await page.locator('.meter:visible').count(),2)
  assert.equal(await active(),'Особистий')
  await page.locator('#interrupt').click()
  assert.equal(await active(),'Особистий')
  assert.match(await page.locator('#result').textContent(),/перервалась/)
  await next()
  assert.equal(await active(),'Робочий')
  await next()
  assert.equal(await active(),'Робочий')
  assert.equal(await page.locator('#quick-example').getAttribute('src'),'assets/site/'+mode+'-panel.png')
  if ([320,390,1440].includes(width)) {
    await page.locator('.device').screenshot({path:join(output,filename+'-once.png')})
    for (let i=0;i<4;i++) await next()
    assert.equal(await page.locator('#interrupt').isDisabled(),true)
    await next()
    assert.equal(await active(),'Особистий')
  }
  await page.locator('#show-quick').click()
  assert.equal(await page.locator('[data-screen=quick]').getAttribute('aria-pressed'),'true')
  assert.match(await page.locator('#step-info').textContent(),/Перемикач 1 ↔ 2.+Разово 1 → 2/)
  await page.locator('[data-mode=drain]').click()
  for(let i=0;i<11;i++)await next()
  assert.equal((await page.locator('.send').textContent()).trim(),'Спробувати ще раз')
  await next()
  assert.equal(await page.locator('#counter').textContent(),'Надіслано 0')
  await page.locator('#open-subscriptions').click()
  assert.equal(await page.locator('[data-screen=subscriptions]').getAttribute('aria-pressed'),'true')
  assert.match(await page.locator('#step-info').textContent(),/Claude Code.+Codex CLI.+OpenCode.+Antigravity CLI/)
  for(const screen of ['first','subscriptions','profiles','login','preview','project','home','accounts','policy','quick','pool','activity','usage','stats','migration','doctor','first']) {
    await page.locator(`[data-screen=${screen}]`).click()
    await page.locator('#screen').evaluate(img=>img.decode())
    assert.ok((await page.locator('#screen').getAttribute('src')).endsWith(`${mode}-${screen}.png`))
  }
  assert.equal(await page.locator('#step-index').textContent(),'01 / 16')
  const rows = await page.locator('.screen-options button').evaluateAll(buttons => {
    const groups = new Map()
    for (const button of buttons) groups.set(button.offsetTop,(groups.get(button.offsetTop)||0)+1)
    return [...groups.values()]
  })
  assert.equal(rows.reduce((a,b)=>a+b,0),16)
  assert.ok(Math.min(...rows)>1,'Single screen option stranded on a line at width '+width)
  for (const [id, content] of [
    ['subscription-login', /Підписки.+головного екрана.+Claude Code.+Codex CLI.+OpenCode.+Моїх профілях.+другого акаунта/],
    ['google-cli', /Antigravity CLI .agy.+Gemini CLI/],
    ['other-logins', /Підписках.+Meta.+Muse Code.+\/login.+Cursor Agent.+WorkBuddy Code CLI.+CodeBuddy Code/],
    ['opencode-login', /ChatGPT.+Інший сервіс.+OpenCode.+Claude Code.+Claude Agent/],
    ['client-queues', /До ліміту.+По колу/],
    ['account-weights', /Частка запитів.+×2.+×1.+дві з трьох/],
    ['quick-pair', /Перемикач 1 ↔ 2.+Ctrl\+1.+Мале вікно.+Разово 1 → 2/],
    ['account-access', /Доступ нових акаунтів.+Окремі черги.+Лише окремий ключ/],
    ['daily-totals', /Статистика.+всіх API-акаунтів.+7 або 30 днів.+вимкнено/],
    ['migration-v3', /Імпорт із версії 3.+ZIP.+JSON.+YAML.+вимкненими/],
    ['model-roles', /Моделі для задач.+Haiku.+Sonnet.+Opus.+CarteLink Fast.+CarteLink Max.+Власні назви моделей/],
    ['api-instructions', /Інструкції API.+AGENTS.md.+Перенести з версії 3.+спочатку вимкнені/],
    ['api-blocked', /Вимкнені моделі.+точну назву.+всіх черг і ключів/],
    ['key-rules', /окремий ключ.+60 секунд.+добу UTC.+дозволені моделі/],
    ['provider-balance', /DeepSeek.+Kimi API.+OpenRouter.+бюджет/]
  ]) {
    const faq=page.locator('#'+id)
    await faq.locator('summary').click()
    assert.ok(await faq.locator('p').isVisible())
    assert.match(await faq.locator('p').textContent(), content)
    assert.ok(await faq.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await faq.locator('summary').click()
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
  assert.equal(await viewer.locator('strong').textContent(),'Імпорт із v3')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await viewer.locator('strong').textContent(),'Статистика')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await viewer.locator('strong').textContent(),'Використання')
  await viewer.locator('.next').click()
  assert.equal(await viewer.locator('strong').textContent(),'Статистика')
  await viewer.locator('.next').click()
  assert.equal(await viewer.locator('strong').textContent(),'Імпорт із v3')
  await page.keyboard.press('ArrowRight')
  assert.equal(await viewer.locator('strong').textContent(),'Діагностика')
  await page.keyboard.press('ArrowRight')
  assert.equal(await viewer.locator('strong').textContent(),'Початок')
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
  await checkPlatforms(page,filename,width)
  const addAccount = page.locator('#second-account')
  await addAccount.locator('summary').click()
  assert.equal(await addAccount.locator('p').isVisible(), true)
  assert.match(await addAccount.locator('p').innerText(), /Додати ще один акаунт/)
  assert.match(await addAccount.locator('p').innerText(), /Ще → Акаунти → Додати акаунт/)
  await addAccount.locator('summary').click()
  await page.evaluate(()=>window.scrollTo(0,0))
  await page.evaluate(()=>Promise.all(Array.from(document.images).map(i=>i.decode())))
  if ([1440,390,1024,768,320].includes(width)) {
    await page.screenshot({path:join(output,filename+'.png')})
    await page.screenshot({path:join(output,filename+'-page.png'),fullPage:true})
    await partners.screenshot({path:join(output,filename+'-programs.png')})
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
async function checkArchives(page) {
  const links = page.locator('#previous [data-previous]')
  assert.equal(await links.count(), 6)
  assert(await page.locator('.hero a[href="#previous"]').isVisible())
  assert(await page.locator('#install a[href="#previous"]').isVisible())
  assert(await page.locator('#install [data-v4-source]').isVisible())
  assert.match(await page.locator('#install [data-v4-source]').getAttribute('href'),
    /^https:\/\/github\.com\/gitkalenyuk\/CarteLink\/(?:releases\/download\/v4[^/]+\/CarteLink-Blood-source-v4|archive\/refs\/tags\/v4)[^/]+\.zip$/)
  const visible = await links.evaluateAll(items => items.every(link => {
    const box = link.getBoundingClientRect()
    return box.x >= -1 && box.right <= innerWidth+1 && box.height >= 32 && !link.closest('[hidden],details') &&
      !link.hasAttribute('download') && !link.hasAttribute('data-download') &&
      link.href.startsWith('https://github.com/gitkalenyuk/CarteLink/')
  }))
  assert(visible, 'All six v3 files must remain visible for either platform and outside the v4 ZIP switch')
}
async function checkPlatforms(page, filename, width) {
  const apple = page.locator('[data-system="macos"]')
  const windows = page.locator('[data-system="windows"]')
  const selected = btn => btn.getAttribute('aria-pressed')
  const command = page.locator('details.build .command code')
  await checkArchives(page)
  if ([390,1440].includes(width)) {
    await page.locator('#previous').screenshot({path:join(output,filename+'-previous.png')})
  }
  await windows.click()
  assert.equal(await selected(windows),'true')
  assert.match(await command.textContent(), /^pwsh -File /)
  await apple.focus()
  await page.keyboard.press('Space')
  assert.equal(await selected(apple),'true')
  assert(!await page.locator('#for-windows').isVisible())
  assert(await page.locator('#for-macos').isVisible())
  const universal = (await page.locator('[data-arch="Universal"]').count()) === 1
  assert.equal(await command.textContent(),'bash blood/macos/build.sh --test' + (universal ? ' --universal' : ''))
  assert.match(await page.locator('#first-step').textContent(),/CarteLink\.app/)
  assert.equal(await page.locator('#build-path').textContent(),universal ? 'target/macos/Universal' : 'target/macos/Release')
  if (await page.locator('#mac-build').count()) {
    assert.equal(await page.locator('[data-mac-download]').count(),0)
    await page.locator('#mac-build').click()
    assert(await page.locator('#build summary').evaluate(el => el === document.activeElement))
  } else {
    assert(await page.locator('#mac-signing').isVisible())
    assert(await page.locator('#mac-note').isVisible())
    assert.equal(await page.locator('.hero [data-download]').getAttribute('href'),
      await page.locator('[data-mac-download]').getAttribute('href'))
    await page.locator('#build summary').click()
  }
  assert(await command.isVisible())
  assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
  if([390,1440].includes(width)) {
    await page.locator('#install').screenshot({path:join(output,filename+'-mac.png')})
    const scan = await page.evaluate(async ()=>(await window.axe.run(document.querySelector('#install'),
      {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations.map(v=>v.id))
    if(scan.length) issues.push([filename+'-mac',scan])
  }
  await windows.click()
  assert.equal(await selected(apple),'false')
  assert(!await page.locator('#mac-note').isVisible())
  assert.match(await command.textContent(), /^pwsh -File /)
  assert.match(await page.locator('#first-step').textContent(),/CarteLink\.exe/)
  await page.locator('#build summary').click()
  await page.locator('#mac-status').evaluate(el=>{el.closest('details').open=true})
  await page.locator('[data-for-mac]').click()
  assert.equal(await selected(apple),'true')
  await windows.click()
  await page.locator('#mac-status').evaluate(el=>{el.closest('details').open=false})
}

// In-memory HTML only. No fake distribution is written to the public site
// and no request is ever sent to the simulated release URLs.
async function checkReleased(browser, origin) {
  const {distribution, verifiedAsset, filename, macFilename, universalFilename, sourceFilename, releases, tag} = await import('../packaging/pages.mjs')
  const zip = (name, digit) => ({name, size:9*1048576, digest:'sha256:'+digit.repeat(64), state:'uploaded',
    browser_download_url:`${releases}/download/${tag}/${name}`})
  const win = zip(filename,'1')
  const code = zip(sourceFilename,'4')
  const original = fs.readFileSync(join(root,'docs','index.html'),'utf8')
  for (const mac of [null, zip(macFilename,'2'), zip(universalFilename,'3')]) {
    const dual = !!mac
    const universal = mac?.name === universalFilename
    const html = distribution(original,verifiedAsset({tag_name:tag, draft:false, published_at:'2026-01-01',
      html_url:`${releases}/tag/${tag}`, assets:dual?[win,mac,code]:[win]}))
    const page = await browser.newPage({viewport:{width:320,height:780},reducedMotion:'reduce'})
    const external = []
    page.on('pageerror',e=>errors.push(String(e)))
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'platform',{value:'MacIntel'})
      Object.defineProperty(navigator,'userAgentData',{value:{platform:'macOS'}})
    })
    await page.route('**/*',route=>{
      const url = route.request().url()
      if(url===origin) return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html})
      if(url.startsWith(origin)||url.startsWith('data:')) return route.continue()
      external.push(url)
      return route.abort()
    })
    await page.goto(origin)
    await checkArchives(page)
    if (dual) {
      assert.equal(await page.locator('[data-v4-source]').getAttribute('href'),code.browser_download_url)
      assert.match(await page.locator('#mac-signing').innerText(),/Developer ID.*macOS/)
      assert(await page.locator('#mac-note').isVisible())
    }
    const hero = page.locator('.hero [data-download]')
    assert.equal(await hero.getAttribute('href'), (dual ? mac : win).browser_download_url)
    const visible = dual ? '#for-macos' : '#for-windows'
    assert(await page.locator(visible).isVisible())
    await page.locator(visible+' .artifact summary').click()
    assert.equal(await page.locator(visible+' .artifact code').textContent(),(dual?mac:win).digest.slice(7))
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await page.locator('[data-system="windows"]').click()
    assert.equal(await hero.getAttribute('href'),win.browser_download_url)
    assert(!await page.locator('#mac-note').isVisible())
    assert.equal(await hero.getAttribute('aria-describedby'),null)
    await page.locator('[data-system="macos"]').click()
    assert.equal(await page.locator('#mac-build').isVisible(),!dual)
    assert.equal(await hero.getAttribute('href'),(dual?mac:win).browser_download_url)
    const body = await page.locator('#for-macos .body').textContent()
    assert.equal(body.includes('Intel'),universal)
    assert.equal((await page.locator('.command code').textContent()).includes('--universal'),universal)
    if(dual && !universal) assert((await hero.textContent()).includes('Apple Silicon'))
    if (dual) assert.equal(await hero.getAttribute('aria-describedby'),'mac-note')
    if (universal) {
      const noScript = await browser.newPage({javaScriptEnabled:false,viewport:{width:390,height:844}})
      await noScript.route('**/*',route=>{
        const url=route.request().url()
        if (url===origin) return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html})
        if (url.startsWith(origin)||url.startsWith('data:')) return route.continue()
        external.push(url)
        return route.abort()
      })
      await noScript.goto(origin)
      await checkArchives(noScript)
      for (const selector of ['#for-windows [data-download]','#for-macos [data-mac-download]','#mac-signing']) {
        assert(await noScript.locator(selector).isVisible(), selector+' unavailable without JavaScript')
      }
      await noScript.close()
    }
    assert.equal(external.length,0)
    await page.close()
  }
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
    await checkArchives(page)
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
    for(const [w,h] of [[1440,940],[390,844],[1024,768],[768,1024],[320,720],[360,780],[591,840],[740,930],[741,930],[900,790],[950,800],[1051,780],[1280,800],[1920,1080]]){
      for(const mode of w===1440||w===390?['light','dark']:['light']){
        const m=await evaluate(false,browser,origin,mode,w,h)
        results.push(m)
      }
    }
    const local=await evaluate(true,browser,pathToFileURL(join(dir,'index.html')).href,'dark',1366,800)
    await checkReleased(browser,origin)
    const portable=process.argv.includes('--package')
    if(portable)await checkPortable(browser)
    console.log(JSON.stringify({scenarios:results.length+5+Number(portable),portable,local,releaseFixtures:3,noScript:true,issues,errors:[...new Set(errors)].slice(0,5)}))
    assert.deepEqual(issues,[])
    assert.deepEqual(errors,[])
  } finally {await browser.close();server.close()}
}
run().catch(e=>{console.error(e);server.close();process.exitCode=1})
