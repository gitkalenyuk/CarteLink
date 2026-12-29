
'use strict';
// Assemble a single offline file. No dependencies or network access.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname,'..');
const file = name => path.join(root,name);
const read = name => fs.readFileSync(file(name),'utf8').replace(/\r\n/g,'\n').trim();
const digest = value => "'sha256-" + createHash('sha256').update(value,'utf8').digest('base64') + "'";
const data = (name,kind) => 'data:image/'+kind+';base64,'+fs.readFileSync(file(name)).toString('base64');
const media = {};
const brandPath = '../docs/assets/brand/cartelink-128.webp';
const brand = data(brandPath,'webp');
const icons = ['openai','claude','claude-code','opencode-icon','gemini','qwen-icon','cursor','cline','github-copilot','openrouter','google-icon'];
for(const name of icons) {
  const relative = '../docs/assets/icons/'+name+'.svg';
  media[relative] = data(relative,'svg+xml');
}
for (const name of ['account','backup','portal','ready']) {
  const relative = 'assets/'+name+'.png';
  media[relative] = data(relative,'png');
}
const animationStyles = [];
for (const name of ['connecting','error','success']) {
  const relative = 'assets/'+name+'.svg';
  media[relative] = data(relative,'svg+xml');
  animationStyles.push(digest(read(relative).match(/<style>([\s\S]*?)<\/style>/)[1]));
}
const credits = JSON.parse(read('../docs/assets/icons/icons-credits.json')).filter(item=>icons.includes(path.basename(item.file,'.svg')));
const css = read('style.css');
const js = [
  "'use strict';", 'window.sourceCredits = '+ JSON.stringify({license:read('../LICENSE'),credits}) + ';',
  'window.embeddedMedia = ' + JSON.stringify(media) + ';',
  read('clients.js'), read('detected.js'), read('app.js')
].join('\n');
assert.ok(!/<\/script\b/i.test(js));
const rules = `default-src 'none'; script-src ${digest(js)}; style-src ${digest(css)} ${animationStyles.join(' ')}; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'`;
const html = read('index.html')
  .replace(/content="default-src [^"]*"/,`content="${rules}"`)
  .replaceAll(brandPath,brand)
  .replace(/<link rel="stylesheet".*?>/,()=>`<style>${css}</style>`)
  .replace(/^\s*<script defer src=".*?"><\/script>/gm,'')
  .replace('</body>',()=>`<script>${js}</script>\n</body>`);
assert.ok(!html.includes('<script defer'));
const destination = file('CarteLink.html');
fs.writeFileSync(destination,html+'\n');
console.log('Offline HTML',destination, fs.statSync(destination).size+' bytes');
