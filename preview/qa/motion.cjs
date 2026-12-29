
'use strict';
const path = require('node:path');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const root = path.resolve(__dirname,'..');
const deps = require('node:module').createRequire(path.resolve(root,'../target/preview-test/package.json'));
const {chromium} = deps('playwright-core');
const {PNG} = deps('pngjs');

// Chromium can dither the same translucent gradient by up to 2/255 on repaint.
// Compare the actual pixels, including alpha, with no tolerance for displacement.
function sameFrame(a,b) {
  if(a.equals(b)) return true;
  const first = PNG.sync.read(a);
  const second = PNG.sync.read(b);
  if(first.width !== second.width || first.height !== second.height) return false;
  return first.data.every((byte,i)=> Math.abs(byte - second.data[i]) <= 2);
}

async function run() {
  const browser = await chromium.launch({executablePath:process.env.PREVIEW_BROWSER || path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),headless:true});
  try {
    for(const reduced of [false,true]) {
      const page = await browser.newPage({viewport:{width:1140,height:760},reducedMotion:reduced?'reduce':'no-preference'});
      for(const name of ['connecting','error','success']) {
        await page.goto(pathToFileURL(path.join(root,'assets',name+'.svg')).href);
        const times = await page.evaluate(()=>document.getAnimations().map(anim=>anim.effect.getComputedTiming().endTime));
        assert.ok(times.every(time => Number.isFinite(time) && time < 1600));
        assert.equal(times.length===0,reduced);
        await page.evaluate(()=>Promise.allSettled(document.getAnimations().map(anim=>anim.finished)));
        assert.equal(await page.evaluate(()=>document.getAnimations().some(a=>a.playState==='running')),false);
      }
      const file = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root,'index.html');
      await page.goto(pathToFileURL(file).href);
      const click = v => page.locator(`[data-action="${v}"]`).first().click({timeout:3000});
      const photo = () => page.locator('figure.art').screenshot({animations:'allow',timeout:2600});
      await click('scenarios'); await page.locator('[data-action="scenario"][data-value="error"]').click();
      await click('connect');
      const t = Date.now();
      const start = await photo();
      await page.waitForTimeout(Math.max(0,1050-(Date.now()-t)));
      const joined = await photo();
      assert.equal(await page.locator('figure').getAttribute('data-art'),'connecting');
      console.log('Reduced motion',reduced,'change while connecting',!sameFrame(start,joined));
      assert.equal(sameFrame(start,joined),reduced);
      await page.locator('figure[data-art="error"]').waitFor({timeout:3500});
      const problem = await photo();
      await page.waitForTimeout(1100);
      const end = await photo();
      console.log('Reduced motion',reduced,'change on error',!sameFrame(problem,end));
      assert.equal(sameFrame(problem,end),reduced);
      await page.waitForTimeout(330);
      assert.ok(sameFrame(end,await photo()),'No idle motion on the error screen');
      await click('retry');
      await page.locator('figure[data-art="ready"]').waitFor({timeout:3500});
      await page.waitForTimeout(750);
      const resting = await page.screenshot();
      await page.waitForTimeout(430);
      assert.ok(sameFrame(resting,await page.screenshot()),'No idle motion on the connected screen');
      await page.close();
    }
    console.log('Motion checks passed');
  } finally { await browser.close(); }
}
run().catch(e=>{ console.error(e.message,e.stack?.split('\n').slice(-2).join('\n'));process.exitCode=1;});
