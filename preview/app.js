'use strict';

// This offline demo deliberately has no network calls, web storage, or credential fields.
const $ = selector => document.querySelector(selector);
const stage = $('#stage');
const dialog = $('#panel');
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const catalog = window.CLIENTS;
const byId = id => catalog.find(c => c.id === id);
const discovered = [...new Set(window.foundClients || [])].map(byId).filter(Boolean);
const names = { 'codex-cli': 'Codex CLI', 'copilot-vscode': 'GitHub Copilot', 'openai-sdk': 'OpenAI SDK', 'anthropic-sdk': 'Anthropic SDK', 'curl': 'curl' };
const nameOf = app => names[app.id] || app.name;
const autoPaths = {
  'codex-cli': '.codex/config.toml', 'claude-code': '.claude/settings.json',
  'gemini-cli': '.gemini/.env', 'qwen-code': '.qwen/settings.json', opencode: '.config/opencode/opencode.json'
};
const icons = {
  'codex-cli': 'openai', opencode: 'opencode-icon', 'claude-code': 'claude-code',
  'gemini-cli': 'gemini', 'qwen-code': 'qwen-icon', cursor: 'cursor', cline: 'cline',
  'copilot-vscode': 'github-copilot', 'openai-sdk': 'openai', 'anthropic-sdk': 'claude'
};
const vendors = { 'codex-cli': 'OpenAI', 'claude-code': 'Anthropic', 'gemini-cli': 'Google',
  'qwen-code': 'Qwen', opencode: 'Anomaly' };
const accounts = {
  chatgpt: { name: 'ChatGPT', icon: 'openai', service: 'OpenAI', models: [
    ['GPT-5.5', 'Для повсякденних завдань'], ['GPT-5.5 mini', 'Для коротких запитів'], ['GPT-5', 'Попередня версія моделі']
  ] },
  claude: { name: 'Claude', icon: 'claude', service: 'Anthropic', models: [
    ['Claude Sonnet 4.6', 'Для повсякденних завдань'], ['Claude Opus 4.6', 'Для складних завдань'], ['Claude Haiku 4.5', 'Для коротких запитів']
  ] },
  google: { name: 'Google', icon: 'google-icon', service: 'Gemini', models: [
    ['Gemini 2.5 Flash', 'Для коротких запитів'], ['Gemini 2.5 Pro', 'Для складних завдань']
  ] },
  key: { name: 'Ключ API', icon: 'openrouter', service: 'OpenRouter', models: [
    ['GPT-5.5', 'OpenAI'], ['Claude Sonnet 4.6', 'Anthropic'], ['Gemini 2.5 Flash', 'Google']
  ] }
};
const recommend = app => app.api === 'anthropic' ? 'claude' :
  app.api === 'gemini' ? 'google' : 'chatgpt';
const glyphs = {
  screen: '<rect x="3" y="4" width="18" height="13" rx="2.7"/><path d="M8 21h8M12 17v4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M19 5l-1.5 1.5M5 19l1.5-1.5M19 19l-1.5-1.5"/>',
  moon: '<path d="M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z"/>',
  help: '<circle cx="12" cy="12" r="9.3"/><path d="M9.3 9a2.8 2.8 0 1 1 4.4 2.2C12.4 12 12 12.5 12 14m0 3h.01"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  next: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  back: '<path d="M19 12H5m6-6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m4.5 12.5 5 5L20 6.5"/>',
  good: '<circle cx="12" cy="12" r="9.4"/><path d="m8 12 3 3 5.2-6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  undo: '<path d="M9 5 3 11l6 6m-6-6h11a6 6 0 0 1 6 6v2"/>',
  link: '<path d="m10 13.8 4-4M7.8 10l-3.1 3.1a4.5 4.5 0 0 0 6.3 6.3l3.2-3.2m2-2.2 3.2-3.2a4.5 4.5 0 1 0-6.3-6.3L10 7.6"/>',
  file: '<rect x="7" y="7" width="13.5" height="14" rx="2.5"/><path d="M16 7V5.5A2.5 2.5 0 0 0 13.5 3h-8A2.5 2.5 0 0 0 3 5.5v8A2.5 2.5 0 0 0 5.5 16H7"/>',
  checkup: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
  person: '<circle cx="12" cy="7" r="4"/><path d="M4.5 20a7.5 6 0 1 1 15 0"/>',
  key: '<circle cx="7.5" cy="16.5" r="4.5"/><path d="m11 13 10-10m-3 3 3 3m-6 0 2 2"/>',
  retry: '<path d="M20 5v6h-6m6 0a8.3 8.3 0 1 0-1.5 6"/>',
  warning: '<circle cx="12" cy="12" r="9.3"/><path d="M12 7v6m0 3.6h.01"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.6"/>',
  book: '<path d="M12 6C8.5 3.8 5 4 2.5 4.5V19c3-.9 6-.6 9.5 1 3.5-1.6 6.5-1.9 9.5-1V4.5C19 4 15.5 3.8 12 6Zm0 0v14"/>',
  sliders: '<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>'
};
const ico = (id, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${glyphs[id]}</svg>`;
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const media = path => window.embeddedMedia?.[path] || path;
const logo = (key, title) => key
  ? `<span class="logo pic"><img src="${media('../docs/assets/icons/'+key+'.svg')}" alt=""></span>`
  : `<span class="logo" aria-hidden="true">${esc(title.split(' ').map(w => w[0]).join('').slice(0,2))}</span>`;
const brandFor = app => logo(icons[app.id], nameOf(app));
const button = (action, label, cls = 'plain', icon = '', value = '', after = '') =>
  `<button type="button" class="${cls}" data-action="${action}" data-value="${esc(value)}">${icon ? ico(icon) : ''}${label}${after ? ico(after) : ''}</button>`;
const row = (action, title, note, mark, value = '', selected = false, extra = '') =>
  `<button type="button" class="menu-row ${selected ? 'current' : ''} ${extra}" data-action="${action}" data-value="${esc(value)}">
    ${mark.startsWith('<') ? mark : ico(mark, 'first')}
    <span class="choice-copy">${esc(title)}${note ? `<small>${esc(note)}</small>` : ''}</span>
    ${selected ? `<span class="sr-only">Вибрано</span>${ico('check','tail')}` : ico('right','tail')}
  </button>`;
const themed = { system:['Як у системі','screen'], light:['Світла','sun'], dark:['Темна','moon'] };
const state = {
  screen:'pick', app:null, account:null, active:null, saved:new Map(),
  empty:false, theme:'system', failNext:false, recheck:false, progress:0, fresh:false
};
let noticeTimer, checkTimer, returnFocus;
const current = () => state.saved.get(state.active);
const visibleApps = () => state.empty ? [] : discovered;
const automatic = () => Boolean(autoPaths[state.app.id]);
const modelName = entry => accounts[entry.account].models[entry.model][0];
const accountLabel = id => id === 'key' ? 'Ключ OpenRouter' : accounts[id].name;
const modes = ['Програма','Акаунт','Перевірка'];

function applyTheme() {
  const root = document.documentElement;
  root.dataset.theme = state.theme;
  root.dataset.tone = state.theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : state.theme;
  const [name, symbol] = themed[state.theme];
  const control = $('[data-action="theme"]');
  control.innerHTML = `${ico(symbol)}<span>${name}</span>${ico('down','tiny')}`;
  control.setAttribute('aria-label',`Оформлення. ${name}`);
}
systemTheme.addEventListener('change', applyTheme);
$('[data-action="help"]').innerHTML = `${ico('help')}<span>Допомога</span>`;
$('#disclaimer').innerHTML = `${ico('lock')}<span>Це демо. Твої акаунти й файли залишаються без змін.</span>`;
$('footer button').insertAdjacentHTML('afterbegin',ico('sliders'));
applyTheme();

function tell(text) {
  clearTimeout(noticeTimer);
  const el = $('#notice');
  el.textContent = text;
  if (text) noticeTimer = setTimeout(() => { el.textContent = ''; }, 3400);
}
function openPanel(heading, html, {wide = false, focus = ''} = {}) {
  tell('');
  if (!dialog.open) returnFocus = document.activeElement;
  dialog.classList.toggle('wide',wide);
  dialog.innerHTML = `<div class="heading"><h2 id="modal-heading" tabindex="-1">${esc(heading)}</h2>
    <button class="utility close" type="button" aria-label="Закрити" data-action="close">${ico('close')}</button></div>${html}`;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  $(focus || '#modal-heading').focus({preventScroll:true});
}
function closePanel() {
  if (!dialog.open) return;
  dialog.close();
  if (returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
}
function steps(index) {
  return `<ol class="steps" aria-label="Кроки налаштування">${modes.map((name,i) => {
    const label = `<span class="num" aria-hidden="true">${i < index ? ico('check') : i + 1}</span><span class="step-name">${name}</span>`;
    return `<li class="${i < index ? 'done':''}" ${index === i ? 'aria-current="step"':''}>${i < index
      ? `<button type="button" data-action="${i ? 'to-account':'to-pick'}" aria-label="Повернутися до кроку ${i+1}. ${name}">${label}</button>`
      : `<span class="step-content">${label}</span>`}</li>`;
  }).join('')}</ol>`;
}
function artUrl(art) {
  const animated = ['connecting','error'].includes(art);
  return media('assets/'+art+(animated ? '.svg' : '.png')) + (animated && reducedMotion.matches ? '#still' : '');
}
reducedMotion.addEventListener('change',() => {
  const art = $('figure.art');
  if (art && ['connecting','error'].includes(art.dataset.art)) $('.artwork').src = artUrl(art.dataset.art);
  if (reducedMotion.matches && $('.title-row img')) $('.title-row img').outerHTML = ico('good');
});
function scene(title, body, art, {step,compact=false, over=''}={}) {
  return `<section class="scene" aria-labelledby="heading"><div class="content">
    ${step === undefined ? '' : steps(step)}${over}
    <h1 tabindex="-1" id="heading" class="${compact ? 'compact':''}">${esc(title)}</h1>${body}
  </div><figure class="art" data-art="${art}" aria-hidden="true">
    <i class="reg"></i><span class="arch"></span><img class="artwork" alt="" src="${artUrl(art)}"><i class="reg"></i>
  </figure></section>`;
}


function appDescription(app) {
  if (state.saved.has(app.id)) return 'Підключено';
  if (app.uncertain) return 'Сумісність не підтверджено';
  return autoPaths[app.id] ? 'Автоматичне налаштування' : 'Покрокова інструкція';
}

function pickView() {
  const local = visibleApps();
  const back = state.saved.size ? button('go-home','На головну','soft-button','back') : '';
  const count = local.length;
  const message = count === 1 ? 'Знайшли одну програму на цьому комп’ютері.' :
    count > 1 ? `Знайшли ${count} ${count < 5 ? 'програми' : 'програм'} на цьому комп’ютері.` :
    'Не вдалося знайти встановлені програми. Вибери потрібну зі списку.';
  return scene('Яку програму підключимо?',`
    <p class="lead">${message}</p>
    ${local.length ? `<div class="choices">${local.map(app => `<button type="button" class="choice" data-action="choose" data-value="${app.id}">
      ${brandFor(app)}<span class="choice-copy">${esc(nameOf(app))}<small>${state.saved.has(app.id) ? 'Підключено' : vendors[app.id] || appDescription(app)}</small></span>
      <span class="tail arrow">${ico('next')}</span>
    </button>`).join('')}</div>` : ''}
    <div class="button-group spread ${count ? 'catalog-buttons':''}">
      ${button('catalog',`Усі програми (${catalog.length})`,count ? 'link' : 'cta','grid')}${back}
    </div>`,'portal',{step:0});
}

function accountView() {
  const app = state.app;
  const id = recommend(app);
  const rec = accounts[id];
  return scene('Як хочеш увійти?',`
    <p class="lead">Для <strong>${esc(nameOf(app))}</strong> підійде акаунт ${rec.name}. Якщо маєш інший акаунт або ключ, вибери «Інші способи».</p>
    <div class="recommend">
      <div class="identity">${logo(rec.icon,rec.name)}<span class="twoline"><strong>${rec.name}</strong><small>Вхід у браузері</small></span>
        <span class="chip">${ico('check')}Радимо</span></div>
      ${button('auth',`Увійти через ${rec.name}`,'cta full','',id,'next')}
    </div>
    <div class="button-group spread">${button('back-account','Назад','soft-button','back')}${button('methods','Інші способи','inline','','','right')}</div>`,'account',{step:1,compact:true});
}
function listItem(icon, text, note='', css='') {
  return `<li class="${css}"><span>${ico(icon)}</span><span class="twoline"><strong>${esc(text)}</strong>${note ? `<small>${esc(note)}</small>` : ''}</span></li>`;
}
function reviewView() {
  const app = state.app;
  const title = nameOf(app);
  const path = autoPaths[app.id];
  const model = accounts[state.account].models[0][0];
  const backs = button('to-account','Назад','soft-button','back');
  if (!path) {
    return scene('Потрібне ручне налаштування',`
      <p class="lead">Для <strong>${esc(title)}</strong> покажемо, де вказати адресу CarteLink і вибрати модель.</p>
      ${app.uncertain ? `<div class="callout warn">${ico('warning')}<span>Сумісність не підтверджено. ${app.id === 'cursor' ? 'Ця програма може не бачити локальну адресу.' : 'Перевір обмеження в інструкції.'}</span></div>` :
        `<div class="callout">${ico('book')}<span>Ти самостійно вносиш зміни. CarteLink не редагує файли цієї програми.</span></div>`}
      <div class="button-group">${button('manual','Відкрити інструкцію','cta','book')}${backs}</div>`,
      'portal',{step:2,compact:true});
  }
  return scene(`Підключити ${title}?`,`
    <p class="lead">Ось що зробить CarteLink після твого підтвердження.</p>
    <ol class="check-list">
      ${listItem('file','Збереже копію налаштувань','Зміни можна буде скасувати.')}
      ${listItem('link',`Підключить ${title}`,`${accountLabel(state.account)} · ${model}`)}
      ${listItem('checkup','Перевірить зв’язок з моделлю','Якщо перевірка не вдасться, поверне попередні налаштування.')}
    </ol>
    <details><summary>Який файл зміниться?</summary>
      <p>У твоїй домашній папці</p><code class="code">${esc(path)}</code>
      <p>Збережемо копію поруч із файлом як <code>${esc(path.split('/').pop())}.cartelink.bak</code>. Якщо файла ще немає, створимо його й зможемо видалити під час відкату. Інші параметри збережемо.</p>
    </details>
    <div class="button-group">${button('connect','Підключити й перевірити','cta','','','next')}${backs}</div>`,
    'backup',{step:2,compact:true});
}
function progressItems() {
  const labels = state.recheck || !automatic() ? ['Зв’язок із програмою','Відповідь моделі'] :
    ['Резервна копія','Налаштування програми','Відповідь моделі'];
  return labels.map((text,i) => listItem(i < state.progress ? 'check' : ['file','link','checkup'][i + 3 - labels.length],
    text, '',i < state.progress ? 'complete' : i > state.progress ? 'waiting' : 'active')).join('');
}
function checkingView() {
  return scene('Перевіряємо зв’язок',`
    <p class="lead">${esc(nameOf(state.app))} · ${accountLabel(state.account)}</p>
    <div class="progress" role="progressbar" aria-label="Перевіряємо зв’язок"></div>
    <ol id="progress-list" class="check-list">${progressItems()}</ol>
    <div class="button-group">${button('cancel-check','Скасувати','plain')}</div>`,
    'connecting',{compact:true});
}
function failureView() {
  return scene('Модель не відповіла',`
    <p class="lead">Перевір інтернет і спробуй ще раз. Якщо помилка повториться, вибери інший акаунт.</p>
    <div class="callout">${ico('undo')}<span>${state.recheck || !automatic() ? 'Налаштування залишилися без змін.' : 'Ми повернули попередні налаштування ' + esc(nameOf(state.app)) + '.'}</span></div>
    <div class="button-group">${button('retry','Спробувати ще раз','cta','retry')}${button('to-account','Змінити акаунт','inline')}</div>
    ${button(state.recheck?'go-home':'to-pick',state.recheck?'На головну':'Вибрати іншу програму','link','back')}`,
    'error',{over:`<div class="title-row error">${ico('warning')}Немає зв’язку</div>`,compact:true});
}
function homeView() {
  const saved = current();
  const acct = accounts[saved.account];
  const app = byId(saved.id);
  if (!saved.online) {
    return scene('Немає зв’язку',`
      <p class="lead">${esc(nameOf(app))} не отримує відповіді від ${esc(modelName(saved))}. Перевір інтернет і повтори перевірку.</p>
      <div class="button-group">${button('recheck','Перевірити знову','cta','retry')}${button('more','Ще','plain','more')}</div>`,
      'error',{compact:true});
  }
  const status = `<div class="title-row">${state.fresh && !reducedMotion.matches ? `<img src="${media('assets/success.svg')}" alt="">` : ico('good')}Підключено</div>`;
  return scene('Усе працює',`
    <p class="lead"><strong>${esc(nameOf(app))}</strong> підключено через ${saved.account === 'key' ? 'ключ OpenRouter' : accountLabel(saved.account)}.</p>
    <div class="model">
      ${logo(acct.icon,acct.name)}<span class="twoline"><small>Активна модель</small><strong id="active-model">${esc(modelName(saved))}</strong></span>
      ${button('models','Змінити','cta')}
    </div>
    <div class="button-group spread">${button('more','Ще','plain','more')}
      ${state.fresh && saved.automatic ? button('undo','Скасувати зміни','inline','undo') : ''}
    </div>`,
    'ready',{over:status});
}
const views = { pick:pickView, account:accountView, review:reviewView, checking:checkingView, error:failureView, home:homeView };
function render(screen, first = false) {
  clearTimeout(checkTimer);
  closePanel();
  tell('');
  state.screen = screen;
  stage.innerHTML = views[screen]();
  const heading = $('#heading');
  document.title = `CarteLink · ${heading.textContent} · Демо`;
  for (const b of document.querySelectorAll('header button, footer button')) b.disabled = screen === 'checking';
  if (!first) {
    window.scrollTo(0,0);
    heading.focus({preventScroll:true});
  }
}


function openCatalog() {
  openPanel('Усі програми',`
    <label class="field">${ico('search')}<input id="query" type="search" autocomplete="off" maxlength="80" placeholder="Знайти програму" aria-label="Знайти програму"></label>
    <div id="count" class="result-note" role="status"></div>
    <div class="catalog menu" id="results"></div>`,{wide:true,focus:'#query'});
  const input = $('#query');
  function filter() {
    const term = input.value.toLocaleLowerCase('uk').trim();
    const matches = catalog.filter(c => [nameOf(c),c.id,c.name,vendors[c.id] || ''].join(' ').toLocaleLowerCase('uk').includes(term));
    $('#count').textContent = `Знайдено ${matches.length} із ${catalog.length}`;
    $('#results').innerHTML = matches.map(app => row('choose',nameOf(app),
      (visibleApps().includes(app) ? 'На комп’ютері · ' : '') + appDescription(app),brandFor(app),app.id)).join('') ||
      '<p class="empty">Спробуй коротшу назву або іншу розкладку клавіатури.</p>';
    $('#results').scrollTop = 0;
  }
  input.addEventListener('input',filter);
  input.addEventListener('keydown',e => {
    if (e.key === 'Enter' && $('#results').childElementCount === 1) $('#results button')?.click();
    if (e.key === 'ArrowDown') { e.preventDefault(); $('#results button')?.focus(); }
  });
  filter();
}
function methods() {
  openPanel('Як додати акаунт?',`<p>Вибери сервіс, яким ти вже користуєшся.</p>
    <div class="menu">${Object.entries(accounts).map(([id,a]) => row('auth',id === 'key' ? 'У мене є ключ API' : a.name,
      (id === recommend(state.app) ? 'Радимо · ' : '') + (id === 'key' ? 'Приклад з OpenRouter' : 'Вхід у браузері'),logo(a.icon,a.name),id)).join('')}</div>
    <div class="callout">${ico('lock')}У демо не потрібні пароль або справжній ключ.</div>`);
}
function authorize(id) {
  const account = accounts[id];
  const key = id === 'key';
  openPanel(key ? 'Спробуй із демо-ключем' : `Вхід через ${account.name}`,`
    <div class="key-mask">${logo(account.icon,account.name)}<span class="twoline"><b>${key ? 'OpenRouter' : account.name}</b>
      <span class="fake-key">${key ? 'DEMO •••• 8317' : 'Демо-акаунт'}</span></span></div>
    <p class="intro">${key ? 'У робочій версії тут можна буде ввести свій ключ. Для прикладу вже підготовлено тестовий.' :
      'У робочій версії відкриється браузер, де ти підтвердиш вхід. Тут використаємо демо-акаунт.'}</p>
    <div class="button-group">${button('confirm-auth',key ? 'Використати демо-ключ' : 'Підтвердити вхід','cta','',id)}${button('methods','Інші способи','plain')}</div>`);
}
function manual() {
  const app = state.app;
  const sample = s => esc(s.replace(/\{\{(\w+)\}\}/g,(_,k) =>
    ({BASE:'http://127.0.0.1:8317',BASE_V1:'http://127.0.0.1:8317/v1',KEY:'ДЕМО_БЕЗ_КЛЮЧА',
      MODEL:'cartelink-main',MODEL_FAST:'cartelink-fast',CTX:'…',CTX_COMPACT:'…'})[k] || '…'));
  const detail = app.steps ? `<ol class="guide">${app.steps.map(s => `<li>${sample(s)}</li>`).join('')}</ol>` :
    app.file ? `<p>${sample(app.file.path)}</p><code class="code">${sample(app.file.content)}</code>` :
    `<code class="code">${app.env.map(pair=>pair.map(sample).join(' = ')).join('\n')}</code>`;
  openPanel(nameOf(app),`
    <p>Це приклад. Залиш свої справжні файли без змін.</p>
    ${app.uncertain ? '<div class="callout warn">Підключення може бути недоступним. Для цього прикладу перевірку вимкнено.</div>' : ''}
    ${app.note ? `<p class="intro">${sample(app.note)}</p>` : ''}${detail}
    <div class="button-group">${app.uncertain ? button('to-pick','Вибрати іншу програму','cta') : button('connect','Показати перевірку','cta','checkup')}${button('close','Закрити','plain')}</div>`,{wide:true});
}
function more() {
  const conn = current();
  openPanel('Ще',`<div class="menu">
    ${row('connections','Підключені програми',`${state.saved.size} · ${nameOf(byId(conn.id))}`,'grid')}
    ${row('to-pick','Підключити програму','Відкрити майстер','plus')}
    ${row('replace-user','Змінити акаунт',accountLabel(conn.account),'person')}
    ${row('recheck','Перевірити зв’язок','Повторити тест підключення','checkup')}
    ${row('details','Подробиці','Адреса, модель і спосіб налаштування','sliders')}
    <hr>
    ${row('undo',conn.automatic ? 'Скасувати зміни' : 'Прибрати з переліку',conn.automatic ? 'Повернути попередні налаштування' : 'Без змін у програмі','undo','',false,'warn')}
  </div>`);
}
function models() {
  const entry = current();
  const account = accounts[entry.account];
  openPanel('Змінити модель',`<p>Чим має відповідати ${esc(nameOf(byId(entry.id)))}? Вибір діятиме для наступних запитів.</p>
    <div class="menu">${account.models.map(([model,note],idx) =>
      row('set-model',model,note,logo(account.icon,account.name),idx,idx === entry.model)).join('')}</div>
    <div class="callout">${ico('help')}Це приклади моделей. У програмі список залежатиме від твого акаунта.</div>`);
}
function connections() {
  openPanel('Підключені програми',`<div class="menu">
    ${[...state.saved.values()].map(item => row('switch-client',nameOf(byId(item.id)),item.online ? modelName(item) : 'Немає зв’язку',
      brandFor(byId(item.id)),item.id,item.id === state.active)).join('')}
    <hr>${row('to-pick','Підключити програму','Додати ще одну','plus')}
  </div>`);
}
function confirmUndo() {
  const conn = current();
  const title = esc(nameOf(byId(conn.id)));
  openPanel(conn.automatic ? 'Скасувати зміни?' : 'Прибрати програму?',`
    <p>${conn.automatic ? `Повернемо налаштування <strong>${title}</strong>, які були до першого підключення. Якщо файл створив CarteLink, його буде видалено.` :
      `<strong>${title}</strong> зникне з переліку. Налаштування в самій програмі потрібно повернути вручну.`}</p>
    <p>У демо це змінює лише поточний екран.</p>
    <div class="button-group">${button('confirm-undo',conn.automatic ? 'Скасувати зміни' : 'Прибрати','cta destructive')}${button('close','Залишити як є','plain')}</div>`);
}
function details() {
  const conn = current();
  openPanel('Подробиці підключення',`
    <p>Так можуть виглядати параметри в робочій версії. Адреса в демо не запускає сервер.</p>
    <ul class="check-list">
      ${listItem('screen',nameOf(byId(conn.id)),conn.automatic ? 'Автоматичне налаштування' : 'Ручне налаштування')}
      ${listItem('person',accountLabel(conn.account),modelName(conn))}
      ${listItem('link','Локальна адреса','http://127.0.0.1:8317')}
      ${conn.automatic ? listItem('file','Файл налаштувань',autoPaths[conn.id]) : ''}
    </ul>
    <div class="button-group">${button('more','Назад','plain','back')}</div>`);
}
function theme() {
  openPanel('Оформлення',`<div class="menu">${Object.entries(themed).map(([id,[label,symbol]]) =>
    row('set-theme',label,id === 'system' ? 'Повторювати налаштування Windows' : '',symbol,id,state.theme === id)).join('')}</div>`);
}
function help() {
  openPanel('Як працює CarteLink?',`
    <p>CarteLink з’єднує твої програми з моделями ШІ. Ти вибираєш програму, акаунт і модель в одному місці.</p>
    <ol class="check-list">
      ${listItem('grid','Спочатку вибери програму','Якщо її немає на головному екрані, натисни «Усі програми».')}
      ${listItem('person','Додай акаунт','Вибери рекомендований спосіб або натисни «Інші способи».')}
      ${listItem('checkup','Перевір підключення','Підтвердь зміни або переглянь інструкцію для твоєї програми.')}
    </ol>
    <p class="callout">Це інтерактивний макет. Список програм збережено під час підготовки демо. Вхід, резервні копії та відповіді моделей імітуються.</p>
    <div class="button-group">${button('close','Зрозуміло','cta')}${button('scenarios','Сценарії демо','plain')}</div>`);
}
function scenarios() {
  openPanel('Сценарії демо',`
    <p>Спробуй різні ситуації. Вибір сценарію перезапустить приклад. Справжні програми не зміняться.</p>
    <div class="menu">
      ${row('scenario','Почати спочатку','Зі списком знайдених програм','retry','start')}
      ${row('scenario','Нічого не знайдено','Вибір із повного каталогу','search','empty')}
      ${row('scenario','Помилка підключення','Підтвердь зміни, щоб побачити помилку й повторити спробу','warning','error')}
      ${row('scenario','Уже підключено','Перейти до зміни моделі та меню «Ще»','good','ready')}
    </div>`);
}


function goHome(id = state.active, fresh = false) {
  if (!id || !state.saved.has(id)) { render('pick'); return; }
  state.active = id;
  state.fresh = fresh;
  state.app = byId(id);
  state.account = current().account;
  state.recheck = false;
  render('home');
}
function toPick() {
  state.app = state.account = null;
  state.recheck = state.failNext = false;
  render('pick');
}
function choose(id) {
  if (state.saved.has(id)) { goHome(id); return; }
  state.app = byId(id);
  state.account = null;
  state.recheck = false;
  render('account');
}
function saveConnection(fresh = true) {
  const id = state.app.id;
  state.saved.set(id,{ id, account:state.account, model:0, automatic:automatic(), online:true });
  goHome(id,fresh);
}
function connect(recheck = false) {
  if (!state.app || !state.account || state.app.uncertain) return;
  state.recheck = recheck;
  state.progress = 0;
  render('checking');
  const stepsCount = (recheck || !automatic()) ? 2 : 3;
  function tick() {
    state.progress++;
    if (state.progress < stepsCount) {
      $('#progress-list').innerHTML = progressItems();
      checkTimer = setTimeout(tick, 1710 / stepsCount);
      return;
    }
    if (state.failNext) {
      state.failNext = false;
      if (recheck) current().online = false;
      render('error');
    } else if (recheck) {
      current().online = true;
      goHome();
      tell('Модель відповіла. Зв’язок є.');
    } else {
      saveConnection();
    }
  }
  checkTimer = setTimeout(tick, 1710 / stepsCount);
}
function scenario(id) {
  state.saved.clear();
  state.active = null;
  state.fresh = state.recheck = false;
  state.failNext = id === 'error';
  state.empty = id === 'empty';
  if (!['ready','error'].includes(id)) { toPick(); return; }
  state.app = discovered.find(app => autoPaths[app.id]) || byId('codex-cli');
  state.account = recommend(state.app);
  if (id === 'ready') {
    saveConnection(false);
  } else {
    render('review');
    tell('Цього разу перевірка покаже помилку.');
  }
}
function undo() {
  const entry = current();
  const who = nameOf(byId(entry.id));
  state.saved.delete(entry.id);
  state.active = [...state.saved.keys()].at(-1) || null;
  if (state.active) goHome();
  else toPick();
  tell(entry.automatic ? `Попередні налаштування ${who} відновлено в демо.` : `${who} прибрано з демо.`);
}
const actions = {
  catalog: openCatalog, choose, methods, auth:authorize, manual, models, more, connections, details, theme, help,
  scenarios, scenario, close:closePanel, undo:confirmUndo, 'confirm-undo':undo,
  'to-pick':toPick, 'go-home':() => goHome(), 'switch-client':id => goHome(id),
  'back-account':() => state.saved.has(state.app.id) ? goHome(state.app.id) : toPick(),
  'to-account':() => { state.recheck = false; render('account'); },
  'replace-user':() => { state.app = byId(state.active); render('account'); },
  'confirm-auth':id => { state.account = id; render('review'); },
  connect:() => connect(), recheck:() => connect(true), retry:() => connect(state.recheck),
  'cancel-check':() => {
    if (state.recheck) goHome(); else render('review');
    tell('Перевірку скасовано. Налаштування не змінилися.');
  },
  'set-model':idx => {
    const changed = current().model !== Number(idx);
    current().model = Number(idx);
    goHome();
    $('[data-action="models"]').focus({preventScroll:true});
    if (changed) tell(`Вибрано ${modelName(current())}.`);
  },
  'set-theme':id => { state.theme = id; applyTheme(); closePanel(); }
};
document.addEventListener('click',e => {
  const btn = e.target.closest('button[data-action]');
  if (btn && !btn.disabled) actions[btn.dataset.action](btn.dataset.value);
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closePanel();
  }
});
dialog.addEventListener('cancel',e => { e.preventDefault(); closePanel(); });
document.addEventListener('keydown',e => {
  if (dialog.open || e.defaultPrevented || e.key !== 'Escape') return;
  if (state.screen === 'checking') actions['cancel-check']();
  else if (state.screen === 'account') actions['back-account']();
  else if (state.screen === 'review') actions['to-account']();
});
render('pick',true);
