'use strict';
const fs = require('node:fs');
const {join,resolve} = require('node:path');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const path = resolve(__dirname, '../..');
const output = join(path,'target/preview-test');
const deps = require('node:module').createRequire(join(output,'package.json'));
const {chromium} = deps('playwright-core');
const APP = process.argv[2] ? resolve(process.argv[2]) : join(path,'preview/index.html');
const browserPath = process.env.PREVIEW_BROWSER || [
  join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
  join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe')
].find(file => fs.existsSync(file));
const audits = [], errors = [], external = [], issues = [];
const args = ['--disable-background-networking','--no-default-browser-check'];
async function main() {
  const browser = await chromium.launch({executablePath:browserPath, headless:true, args});
  console.log('Browser',browser.version(),APP);
  fs.mkdirSync(output,{recursive:true});
  const audit = process.env.PREVIEW_AUDIT === '1';
  const context = await browser.newContext({locale:'uk-UA',colorScheme:'light',viewport:{width:1366,height:820}});
  const page = await context.newPage();
  if (audit) await page.addInitScript({path:deps.resolve('axe-core/axe.min.js')});
  page.setDefaultTimeout(4000);
  page.on('pageerror',e=> errors.push(e.message));
  page.on('console',m=>{ if(m.type()==='error') errors.push(m.text().slice(0,200)); });
  page.on('requestfailed',r=>errors.push('Resource '+r.url().slice(0,80)));
  page.on('request',r=>{if(/^https?:/.test(r.url())) external.push(r.url().slice(0,80));});
  page.on('dialog',d=>{errors.push('unexpected prompt');d.dismiss();});
  const sel = (action,value) => `[data-action="${action}"]`+(value===undefined?'':`[data-value="${value}"]`);
  const el = (action,value) => page.locator(sel(action,value)).filter({visible:true}).last();
  const click = async (action,value) => { await el(action,value).click(); };
  const title = async str => {await page.locator('#heading').filter({hasText:str}).waitFor();};
  const dialogTitle = async str => {await page.locator('#modal-heading').filter({hasText:str}).waitFor();};
  const done = () => title('Усе працює');
  const getText = () => page.locator('body').innerText();
  const shot = async name=> {
    if (process.env.PREVIEW_SHOTS === '0') return;
    await page.evaluate(async () => {await Promise.all([...document.images].map(im => im.decode()));});
    await page.screenshot({path:join(output,name+'.png'),fullPage:true});
  };
  async function checkLayout(id) {
    const status = await page.evaluate(() => {
      const bad = [];
      const art = document.querySelector('.art')?.getBoundingClientRect();
      const drawing = document.querySelector('.artwork')?.getBoundingClientRect();
      if (drawing && (drawing.bottom > art.bottom + 2 || drawing.top < art.top - 2)) bad.push('illustration clipped');
      if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('page scroll');
      const nodes = document.querySelectorAll('h1,h2,.steps,.model,.choice,dialog,button,.menu-row,.choice-copy,.twoline,.cta,.plain,#results,.recommend,.guide,header,footer,.link,.intro,.check-list');
      for (const n of nodes) {
        const r = n.getBoundingClientRect();
        if (!r.width) continue;
        if (n.scrollWidth > n.clientWidth + 2 && n.clientWidth > 0) bad.push(n.tagName+'.'+n.className+' overflow '+(n.scrollWidth - n.clientWidth));
        if (r.x < -1 || r.right > innerWidth+1) bad.push(n.tagName+'.'+n.className+' out of viewport');
      }
      if ([...document.querySelectorAll('img')].some(n=>n.complete&&!n.naturalWidth)) bad.push('asset');
      if (document.querySelector('input:not([type=search])')) bad.push('credential field');
      return bad;
    });
    if (status.length) issues.push({id,status});
  }
  async function a11y(id) {
    if (!audit) return;
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map(anim=>anim.finished)));
    const report = await page.evaluate(async () => (await window.axe.run(document,{
      // axe's optional CSS fetch is blocked by the demo's strict offline CSP.
      // Use the CSS and computed styles already present in the page.
      preload:false,
      runOnly:{type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}
    })).violations.map(v => ({id:v.id,impact:v.impact,nodes:v.nodes.map(n => [n.target,n.failureSummary])})));
    if (report.length) audits.push({id,report});
  }
  const scenario = async id => {await click('scenarios'); await click('scenario',id);};
  const size = async(w,h) => page.setViewportSize({width:w,height:h});
  const auth = async()=> { await click('auth');await click('confirm-auth'); };
  try {
    await page.goto(pathToFileURL(APP).href);
    await title('Яку програму');
    const found = await page.evaluate(()=>window.foundClients);
    const catalog = await page.evaluate(()=>window.CLIENTS.map(app=>({id:app.id,uncertain:Boolean(app.uncertain)})));
    const mainId = found.find(id=>['codex-cli','claude-code','opencode','gemini-cli','qwen-code'].includes(id)) || 'codex-cli';
    assert.deepEqual(await page.locator('.choice').evaluateAll(nodes=>nodes.map(n=>n.dataset.value)),found);
    assert.equal(catalog.length,24);
    const pickMain = async () => {
      if(!found.includes(mainId)) await click('catalog');
      await click('choose',mainId);
    };
    console.log('Detected',found.join(', '),'catalog',catalog.length);
    await shot('first'); await checkLayout('pick'); await a11y('pick');
    await click('help'); await dialogTitle('Як працює'); await a11y('help');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'help');
    await click('theme'); await click('set-theme','dark');
    await page.waitForTimeout(170); await shot('first-dark'); await a11y('pick dark');
    await page.emulateMedia({colorScheme:'light'});
    assert.equal(await page.locator('html').getAttribute('data-tone'),'dark');
    await click('theme'); await click('set-theme','system');
    assert.equal(await page.locator('html').getAttribute('data-tone'),'light');
    await pickMain(); await title('Як хочеш увійти');
    await shot('second'); await checkLayout('account'); await a11y('account');
    await click('methods'); await dialogTitle('Як додати');
    await page.waitForTimeout(170); await shot('methods'); await a11y('methods');
    await click('auth','key'); await dialogTitle('Спробуй із демо');
    await page.keyboard.press('Escape');
    await click('auth'); await a11y('auth'); await click('confirm-auth'); await title('Підключити');
    await shot('third'); await checkLayout('review'); await a11y('review');
    await page.emulateMedia({colorScheme:'dark'}); await page.waitForTimeout(170);
    assert.equal(await page.locator('html').getAttribute('data-tone'),'dark');
    await shot('third-dark'); await a11y('review dark');
    await page.locator('details summary').click(); assert.match(await getText(),/\.cartelink\.bak/);
    await page.locator('details summary').click();
    await click('connect'); await title('Перевіряємо');
    await page.waitForTimeout(130); await shot('connecting-1'); await page.waitForTimeout(810); await shot('connecting-2');
    await done(); await page.waitForTimeout(630);
    await shot('home-dark'); await a11y('home dark');
    await page.emulateMedia({colorScheme:'light'});await page.waitForTimeout(170);
    await shot('home'); await checkLayout('home'); await a11y('home');
    const before = await page.locator('#active-model').innerText();
    await click('models'); await dialogTitle('Змінити модель'); await a11y('models');
    await click('set-model','1');
    const after = await page.locator('#active-model').innerText();
    assert.notEqual(before, after);
    await click('more');await dialogTitle('Ще');await page.waitForTimeout(170); await shot('more'); await a11y('more');
    await click('details'); await dialogTitle('Подробиці'); await click('more');
    await click('recheck'); await click('cancel-check'); await done();
    await click('more'); await click('recheck'); await done();
    assert.equal(await page.locator('#active-model').innerText(), after);
    await click('more'); await click('to-pick');
    const otherId = mainId==='opencode'?'codex-cli':'opencode';
    if (!found.includes(otherId)) await click('catalog');
    await click('choose',otherId); await click('methods'); await click('auth','key'); await click('confirm-auth');
    await click('connect'); await done();
    assert.match(await getText(), /OpenRouter/);
    await click('more'); await click('connections'); assert.equal(await page.locator('[data-action="switch-client"]').count(),2);
    await click('switch-client',mainId); assert.equal(await page.locator('#active-model').innerText(),after);
    await click('more'); await click('replace-user'); await click('back-account'); await done();
    await click('more'); await click('undo'); await dialogTitle('Скасувати зміни'); await a11y('undo'); await click('confirm-undo');
    await done(); assert.match(await getText(),/OpenRouter/);
    await click('more'); await click('undo'); await click('confirm-undo'); await title('Яку програму');
    console.log('Passed sign-in, model change, connection recheck, multiple programs, undo');
    await scenario('error'); await click('connect'); await title('Модель не відповіла');
    await page.waitForTimeout(860); await shot('error'); await a11y('error');
    await click('retry'); await done();
    await click('undo'); await click('confirm-undo'); await title('Яку програму');
    await scenario('empty'); assert.equal(await page.locator('.choice').count(),0);
    await shot('empty'); await click('catalog'); await a11y('catalog');
    await page.locator('#query').fill('жжжж'); assert.equal(await page.locator('#results button').count(),0);
    await page.locator('#query').fill('cUrSoR'); await page.keyboard.press('Enter');
    await auth(); await click('manual'); assert.equal(await page.locator('dialog [data-action="connect"]').count(),0);
    await click('to-pick'); await click('catalog'); await click('choose','cline'); await auth();
    await click('manual'); await click('connect'); await done(); await click('more');
    assert.match(await page.locator('dialog').innerText(), /Прибрати з переліку/); await click('undo'); await click('confirm-undo');
    console.log('Passed error, retry, empty state, search and manual setup');
    await scenario('start'); await pickMain(); await auth(); await click('connect');
    await page.keyboard.press('Escape'); await title('Підключити'); await page.waitForTimeout(1800); await title('Підключити');
    await page.keyboard.press('Escape'); await title('Як хочеш');
    await page.keyboard.press('Escape'); await title('Яку програму');
    await page.emulateMedia({reducedMotion:'reduce'});
    await click('catalog'); assert.equal(await page.evaluate(()=>document.querySelector('dialog').getAnimations().length),0);
    await page.keyboard.press('Escape');
    await size(360,780);
    for(const entry of catalog) {
      await click('catalog');
      await click('choose',entry.id); await auth(); await checkLayout('catalog '+entry.id);
      if(await el('manual').count()) {
        await click('manual'); await dialogTitle(/.+/); await checkLayout('manual '+entry.id);
        assert.equal(await page.locator('dialog [data-action="connect"]').count(),Number(!entry.uncertain));
        assert.doesNotMatch(await page.locator('dialog').innerText(),/\{\{/);
        await page.keyboard.press('Escape');
      }
      await click('to-pick');
    }
    console.log('Covered full catalog including unsupported connections');
    const dimensions = [[320,600],[360,780],[390,844],[560,695],[730,768],[744,540],[800,600],[930,650],[1024,768],[1280,720],[1920,1080]];
    for (const [w,h] of dimensions) {
      await size(w,h);
      await scenario('start'); await checkLayout('pick '+w);
      if ([320,390,800,1280,1920].includes(w)) await shot('pick-'+w);
      await pickMain(); await checkLayout('account '+w);
      if (w===390) await shot('account-'+w);
      await auth(); await checkLayout('review '+w);
      if ([390,800,1280].includes(w)) await shot('review-'+w);
      await page.locator('details summary').click(); await checkLayout('file '+w);
      await scenario('ready'); await checkLayout('home '+w);
      if (w===390) await shot('home-'+w);
      await click('more'); await checkLayout('more '+w);
      await page.keyboard.press('Escape');
    }
    console.log('Responsive layout at',dimensions.length,'sizes');
    assert.equal(await page.evaluate(()=>sessionStorage.length+localStorage.length),0);
    assert.equal(external.length,0);
  } finally {
    fs.writeFileSync(join(output,'report.json'),JSON.stringify({errors,issues,external,audits},null,2));
    console.log('Browser errors',errors.length,'external requests',external.length,'layout issues',issues.length,'axe reports',audits.length);
    await browser.close();
  }
  assert.equal(issues.length + errors.length + audits.length,0,'Review target/preview-test/report.json');
}
main().catch(e=>{console.error(e.message,e.stack?.split('\n').slice(-2).join('\n'));process.exitCode=1;});
