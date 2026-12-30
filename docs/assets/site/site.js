
'use strict'
const get = selector => document.querySelector(selector)
const all = selector => Array.from(document.querySelectorAll(selector))

function installNavigation() {
  const button = get('.menu')
  const nav = get('#nav')
  const showMenu = open => {
    nav.dataset.open = String(open)
    button.setAttribute('aria-expanded', String(open))
    button.setAttribute('aria-label', open ? 'Закрити меню' : 'Відкрити меню')
  }
  button.addEventListener('click', () => showMenu(nav.dataset.open !== 'true'))
  nav.addEventListener('click', () => showMenu(false))
  document.addEventListener('click', event => {
    if (!button.contains(event.target) && !nav.contains(event.target)) showMenu(false)
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && nav.dataset.open === 'true') {
      showMenu(false)
      button.focus()
    }
  })
  const programs = get('#other-programs').closest('details')
  const revealPrograms = () => {
    programs.open = true
    programs.querySelector('summary').focus({ preventScroll: true })
  }
  get('.partners a').addEventListener('click', revealPrograms)
  if (location.hash === '#other-programs') revealPrograms()
  const copy = get('.copy')
  copy.addEventListener('click', async () => {
    const command = get('.command code')
    try {
      await navigator.clipboard.writeText(command.textContent)
      get('.copied').textContent = 'Команду скопійовано.'
    } catch {
      const selection = getSelection()
      selection.selectAllChildren(command)
      const shortcut = /mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? '⌘C' : 'Ctrl+C'
      get('.copied').textContent = 'Команду виділено. Натисніть ' + shortcut + '.'
    }
  })
  // Only an explicitly packaged Windows preview can link to the local ZIP.
  if (location.protocol === 'file:' && document.documentElement.hasAttribute('data-bundle')) {
    all('[data-download]').forEach(link => {
      link.setAttribute('href','./CarteLink-Windows-x64.zip')
      link.setAttribute('download','CarteLink-Windows-x64.zip')
      link.querySelector('span').textContent = 'Завантажити для Windows'
    })
    get('#distribution').textContent = 'Локальна збірка 4.0.0-alpha.10 · ZIP · x64'
  }
}

function installPlatforms() {
  const os = get('.platforms')
  const buttons = all('[data-system]')
  const guide = get('#build')
  const macFile = get('[data-mac-download]')
  const universal = macFile?.dataset.arch === 'Universal'
  const windowsFile = get('#for-windows [data-download]')
  const hero = get('.hero-actions [data-download]')
  const fields = ['#first-step','#first-hint','#build-hint','#build-path','.command code']
  const windows = fields.map(key => get(key).textContent)
  const mac = [
    'Відкрийте CarteLink.app',
    'Розпакуйте ZIP, перенесіть CarteLink до «Програм» і відкрийте звідти.',
    'На Mac з Apple Silicon відкрийте Термінал у теці з кодом версії 4. Потрібні інструменти Xcode з Apple SDK, Git і Node.js 24. Скрипт завантажить і перевірить Blood.',
    universal ? 'target/macos/Universal' : 'target/macos/Release',
    'bash blood/macos/build.sh --test' + (universal ? ' --universal' : '')
  ]
  function choose(system) {
    const apple = system === 'macos'
    for (const button of buttons) {
      const current = button.dataset.system === system
      button.setAttribute('aria-pressed', String(current))
      document.getElementById(button.getAttribute('aria-controls')).hidden = !current
    }
    const values = apple ? mac : windows
    fields.forEach((key, index) => { get(key).textContent = values[index] })
    get('.copied').textContent = ''
    if (macFile) {
      const link = apple ? macFile : windowsFile
      hero.setAttribute('href', link.getAttribute('href'))
      hero.querySelector('span').textContent = apple && !universal ? 'Для Mac · Apple Silicon' : link.querySelector('span').textContent
      get('#mac-note').hidden = !apple
      if (apple) hero.setAttribute('aria-describedby', 'mac-note')
      else hero.removeAttribute('aria-describedby')
    }
  }
  for (const button of buttons) button.addEventListener('click', () => choose(button.dataset.system))
  get('[data-for-mac]').addEventListener('click', () => choose('macos'))
  hero.addEventListener('click', () => {
    if (hero.getAttribute('href') === '#install') choose('windows')
  })
  get('#mac-build')?.addEventListener('click', () => {
    guide.open = true
    guide.querySelector('summary').focus({preventScroll:true})
    guide.scrollIntoView({block:'center'})
  })
  os.hidden = false
  // A published Mac ZIP is also reachable when scripts are disabled.
  // Only fold the second download into the platform picker after startup.
  if (macFile) choose(/mac/i.test(navigator.userAgentData?.platform || navigator.platform) && !navigator.maxTouchPoints ? 'macos' : 'windows')
}

// The list remains readable if scripts are disabled. The guide never asks for account data.
function installProgramGuides() {
  const panel = get('#app-guide')
  const title = get('#guide-title')
  const modes = all('[data-guide-mode]')
  const screen = get('#guide-screen')
  const accounts = {
    codex: [
      'Назвіть профіль і ввійдіть через ChatGPT у вікні Codex. Ключ OpenAI API для цього не потрібен.',
      'У «Моїх профілях» виберіть цей акаунт і теку проєкту. Підтвердьте запуск Codex CLI.'
    ],
    opencode: [
      'Натисніть «Вхід у ChatGPT» або «Інший сервіс…». Виберіть провайдера й завершіть вхід в OpenCode.',
      'Для Claude спершу перевірте вхід у профілі Claude Code. Натисніть «Відкрити в OpenCode». Потрібен OpenCode 2 з Claude Agent.'
    ],
    claude: [
      'Назвіть профіль та ввійдіть у свій акаунт Anthropic за підпискою Claude. Завершіть вхід у браузері.',
      'У CarteLink натисніть «Перевірити вхід». Виберіть теку проєкту й підтвердьте запуск Claude Code.'
    ],
    gemini: [
      'Для робочого акаунта вкажіть ID проєкту Google Cloud і ввійдіть у Google через Gemini CLI.',
      'Після входу завершіть сеанс командою /quit. Відкрийте проєкт зі збереженого профілю.'
    ],
    antigravity: [
      'Для особистого плану Google AI увійдіть через agy. Якщо вже користуєтеся програмою, виберіть «Я вже ввійшов».',
      'Натисніть «Перевірити вхід». Виберіть теку проєкту й підтвердьте запуск Antigravity CLI.'
    ],
    copilot: [
      'Виконайте вказівки GitHub Copilot CLI. Підтвердьте код пристрою на сторінці GitHub у браузері.',
      'Поверніться в CarteLink і відкрийте проєкт. Щоб додати акаунт GitHub, у Copilot CLI виконайте /login.'
    ],
    kimi: [
      'Для Windows установіть Kimi Code CLI 2 і Git Bash. Назвіть профіль, запустіть вхід і підтвердьте код у браузері.',
      'Відкрийте «Мої профілі», виберіть потрібний вхід Kimi й теку проєкту. Підтвердьте запуск.'
    ]
  }
  const notes = {
    gemini: 'Якщо у вас особистий Google AI Pro або Ultra, виберіть Antigravity CLI.',
    antigravity: 'Програма використовує один поточний вхід. Для зміни акаунта виконайте /logout в agy.',
    copilot: 'Команда /user list покаже акаунти GitHub, а /user switch дасть вибрати інший.'
  }
  const names = {copilot:'GitHub Copilot CLI',kimi:'Kimi Code CLI'}
  let selected
  function draw(mode) {
    const id = selected.dataset.guide
    const name = names[id] || selected.textContent.trim()
    const subscription = mode === 'subscription'
    const temporary = id === 'antigravity'
    title.textContent = name
    get('.guide-modes').hidden = !accounts[id]
    modes.forEach(b => b.setAttribute('aria-pressed',String(b.dataset.guideMode === mode)))
    let steps, note, slide
    if (subscription) {
      steps = ['У CarteLink натисніть «Увійти за підпискою». Якщо вже маєте профілі, відкрийте «Підписки → + Додати». Виберіть ' + name + '.', ...accounts[id]]
      note = notes[id] || 'Для другого акаунта натисніть «+ Додати» в «Моїх профілях». Профіль підписки вибираєте ви.'
      slide = 'subscriptions'
    } else if (temporary) {
      steps = [
        'Виберіть «Antigravity CLI · API» у списку програм. Додайте акаунт API, якщо ще не маєте жодного.',
        'Виберіть акаунт або чергу та вкажіть теку проєкту. Перевірте, які моделі отримають запити.',
        'Натисніть «Відкрити термінал». Щоб завершити роботу, закрийте agy або відкличте доступ у «Сеансах».'
      ]
      note = 'Це окремий сеанс. Налаштування входу в Google зберігаються.'
      slide = 'first'
    } else {
      const after = id === 'copilot' ? ' У разі запуску поза CarteLink виберіть модель через /model.' : ''
      steps = [
        'На старті або в «Ще → Програми» виберіть ' + name + (id === 'kimi' ? ' 2. У Windows потрібен Git Bash.' : '.'),
        'Додайте акаунт із доступом до API або виберіть чергу. Натисніть «Переглянути файли й акаунти».',
        'Звірте зміни та підтвердьте підключення. Натисніть «Відкрити проєкт…», виберіть теку та підтвердьте запуск.' + after
      ]
      note = (id === 'qwen' ? 'Для Qwen Code доступне підключення через API. ' : '') +
        'CarteLink збереже копію файлів. Щоб повернути їх, відкрийте картку програми й натисніть «Скасувати зміни».'
      slide = id === 'codex' ? 'project' : 'preview'
    }
    get('#app-guide ol').replaceChildren(...steps.map(step => {
      const item = document.createElement('li')
      item.textContent = step
      return item
    }))
    get('.guide-foot p').textContent = note
    screen.dataset.slide = slide
    screen.querySelector('span').textContent = {subscriptions:'Показати підписки',preview:'Показати зміни',project:'Показати запуск',first:'Показати стартовий екран'}[slide]
  }
  function close() {
    panel.hidden = true
    selected.setAttribute('aria-expanded','false')
    selected.focus()
    selected = null
  }
  for (const row of all('.partners [data-guide]')) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'program-link'
    b.dataset.guide = row.dataset.guide
    delete row.dataset.guide
    b.setAttribute('aria-expanded','false')
    b.setAttribute('aria-controls',panel.id)
    b.append(...row.childNodes)
    row.append(b)
    b.addEventListener('click', () => {
      if (selected === b) return close()
      if (selected) selected.setAttribute('aria-expanded','false')
      selected = b
      b.setAttribute('aria-expanded','true')
      draw(accounts[b.dataset.guide] ? 'subscription' : 'api')
      panel.hidden = false
      title.focus({preventScroll:true})
      panel.scrollIntoView({block:panel.offsetHeight > innerHeight - 36 ? 'start' : 'nearest'})
    })
  }
  modes.forEach(b => b.addEventListener('click', () => draw(b.dataset.guideMode)))
  get('.guide-close').addEventListener('click',close)
  for (const area of [panel,get('.partners')]) {
    area.addEventListener('keydown', e => {
      if (selected && e.key === 'Escape') close()
    })
  }
  screen.addEventListener('click', () => get('[data-screen="' + screen.dataset.slide + '"]').click())
}

function installShowcase() {
  const system = matchMedia('(prefers-color-scheme: dark)')
  let preference = 'system'
  try { preference = localStorage.getItem('cartelink-tone') || 'system' } catch {}
  if (!['light', 'dark', 'system'].includes(preference)) preference = 'system'
  const screens = {
    first: 'Маєте підписку? Виберіть «Увійти за підпискою». Якщо у вас є ключ API, виберіть програму в нижньому списку.',
    subscriptions: 'Для Claude виберіть Claude Code, для ChatGPT — Codex CLI або OpenCode, для особистого плану Google — Antigravity CLI. Вхід відбудеться в самій програмі.',
    profiles: 'Усі збережені профілі в одному списку. Виберіть потрібний, відкрийте теку проєкту й підтвердьте запуск.',
    login: 'Додайте ключ API або виберіть «Інші способи». Якщо вже маєте акаунти API, можна використати готову чергу.',
    preview: 'Перевірте, які файли зміняться і до яких акаунтів підуть запити. Підтвердьте підключення.',
    project: 'У картці програми натисніть «Відкрити проєкт…» для запуску з API. Через «Підписка · ChatGPT» можна окремо відкрити профілі Codex.',
    home: 'Перевірте стан локального зв’язку. Кнопка «Змінити» відкриває вибір моделі.',
    accounts: 'Після першого підключення виберіть «Додати ще один акаунт». Згодом відкрийте «Ще → Акаунти».',
    policy: 'Виберіть, коли переходити на інший акаунт. Для окремої програми можна закріпити один акаунт.',
    quick: 'У «Ще → Перемикання» виберіть «Перемикач 1 ↔ 2» і збережіть дві моделі спільної черги. Щоб друга працювала після першої відповіді, натисніть «Разово 1 → 2».',
    pool: 'Виберіть акаунти й порядок для однієї програми. Пауза цієї черги не зупинить інші черги.',
    activity: 'Дізнайтеся, який акаунт буде наступним. За бажанням увімкніть локальний журнал останніх 30 спроб.',
    usage: 'Задайте власний денний ліміт спроб і подивіться, скільки токенів нарахував провайдер.',
    stats: 'Увімкніть статистику й порівнюйте спроби за 7 або 30 днів. Виберіть день, щоб побачити деталі.',
    migration: 'Виберіть власний архів CarteLink 3. Сумісні ключі з’являться вимкненими. Власні назви моделей переносяться за вашим вибором.',
    doctor: 'Відкрийте «Допомога → Діагностика», щоб перевірити підключення без платного запиту до моделі.'
  }
  const screen = get('#screen')
  const viewer = get('#viewer')
  const enlarged = get('#enlarged')
  const pan = get('#viewer .pan')
  const zoom = get('#viewer .zoom')
  const theme = get('.theme')
  let current = 'first'
  const buttons = all('[data-screen]')
  function draw() {
    const tone = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference
    document.documentElement.dataset.tone = tone
    get('meta[name=theme-color]').setAttribute('content', tone === 'dark' ? '#191918' : '#faf9f6')
    const next = {system:'light',light:'dark',dark:'system'}[preference]
    const label = {system:'системну тему',light:'світлу тему',dark:'темну тему'}[next]
    theme.title = 'Увімкнути ' + label
    theme.setAttribute('aria-label',theme.title)
    theme.querySelector('use').setAttribute('href',{system:'#theme',light:'#sun',dark:'#moon'}[preference])
    buttons.forEach(b => b.setAttribute('aria-pressed',String(b.dataset.screen === current)))
    screen.src = `assets/screens/${tone}-${current}.png`
    get('#quick-example').src = `assets/site/${tone}-panel.png`
    screen.alt = `CarteLink. ${buttons.find(b => b.dataset.screen === current).textContent}. ${screens[current]}`
    const index = Object.keys(screens).indexOf(current)+1
    get('#step-index').textContent = String(index).padStart(2,'0') + ' / ' + String(buttons.length).padStart(2,'0')
    if (viewer.open) showScreen()
    get('#step-info').textContent = screens[current]
  }
  get('#open-subscriptions').addEventListener('click', () => {
    current = 'subscriptions'
    draw()
  })
  get('#show-quick').addEventListener('click', () => { current = 'quick'; draw() })
  buttons.forEach(b => b.addEventListener('click',() => {
    current = b.dataset.screen
    draw()
  }))
  theme.addEventListener('click', () => {
    preference = {system:'light',light:'dark',dark:'system'}[preference]
    try { localStorage.setItem('cartelink-tone',preference) } catch {}
    draw()
  })
  function alignImage() {
    // At 100% start beside the sidebar on settings screens.
    const inset = ['usage','stats','accounts','policy','project','quick','activity','doctor'].includes(current) ? 294 : 32
    pan.scrollTo(viewer.dataset.zoom === 'true' ? inset : 0,0)
  }
  const showScreen = () => {
    const label = buttons.find(button => button.dataset.screen === current).textContent
    get('#viewer-title').textContent = label
    get('#viewer-caption').textContent = screens[current]
    enlarged.src = screen.src
    enlarged.alt = screen.alt
    alignImage()
  }
  function resize(full) {
    viewer.dataset.zoom = String(full)
    zoom.textContent = full ? 'Умістити' : '100%'
    zoom.setAttribute('aria-label',full ? 'Умістити весь знімок' : '100% — переглянути в повному розмірі')
    alignImage()
  }
  function step(delta) {
    const list = Object.keys(screens)
    current = list[(list.indexOf(current) + delta + list.length) % list.length]
    draw()
  }
  function toggle() { resize(viewer.dataset.zoom !== 'true') }
  get('.screen-stage').addEventListener('click',() => {
    if (!viewer.showModal) { location.href = screen.src; return }
    showScreen()
    resize(window.innerWidth < 740)
    viewer.showModal()
    alignImage()
  })
  get('#viewer .dismiss').addEventListener('click',() => viewer.close())
  get('#viewer .prev').addEventListener('click',() => step(-1))
  get('#viewer .next').addEventListener('click',() => step(1))
  zoom.addEventListener('click',toggle)
  enlarged.addEventListener('click',toggle)
  viewer.addEventListener('keydown',event => {
    // When the image is at full size the arrows scroll its viewport.
    if (event.target === pan && viewer.dataset.zoom === 'true') return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      step(event.key === 'ArrowRight' ? 1 : -1)
    }
  })
  viewer.addEventListener('click',event => {
    if (event.target !== viewer) return
    const box=viewer.getBoundingClientRect()
    if (event.clientX<box.left || event.clientX>box.right || event.clientY<box.top || event.clientY>box.bottom) viewer.close()
  })
  system.addEventListener('change',draw)
  draw()
}

function installSwitchboard() {
  const names = ['Особистий','Робочий','Резервний']
  const choices = all('[data-mode]')
  const send = get('.send')
  const weights = all('[data-weight]')
  let mode = 'drain', left, selected, sent, factor = 1, order, turn
  const onceActions = get('.once-actions')
  const interrupt = get('#interrupt')
  const finished = () => mode === 'once' ? left[selected] === 0 : !left.some(Boolean)
  // The same midpoint ordering as the native queue, for three demo accounts.
  function roundOrder() {
    return [factor,1,1]
      .flatMap((weight,i) => Array.from({length:weight},(_,k) => ({i,at:(2*k+1)/weight})))
      .sort((a,b) => a.at-b.at || a.i-b.i)
      .map(slot => slot.i)
  }
  const meters = names.map((name, i) => {
    const meter = document.createElement('button')
    meter.type = 'button'
    meter.className = 'meter'
    // All values below are static fixtures. No credentials enter this demo.
    meter.innerHTML = `<span class="monogram" aria-hidden="true">${name[0]}</span><span>${name}</span><span class="ticks" aria-hidden="true">${'<i></i>'.repeat(5)}</span><span class="quota"></span>`
    meter.addEventListener('click', () => {
      if (mode === 'manual' && left[i] > 0) {
        selected = i
        paint(`Запити отримуватиме акаунт «${name}».`)
      }
    })
    get('#meters').append(meter)
    return meter
  })
  function paint(message) {
    meters.forEach((meter, i) => {
      meter.hidden = mode === 'once' && i === 2
      const active = selected === i && left[i] > 0
      meter.setAttribute('aria-pressed', String(active))
      meter.setAttribute('aria-description', `Залишилося ${left[i]} з 5 запитів.${active ? ' Вибрано.' : ''}`)
      meter.disabled = mode !== 'manual' || left[i] === 0
      meter.dataset.empty = String(!left[i])
      meter.querySelector('.quota').textContent = `${left[i]}/5`
      meter.querySelectorAll('.ticks i').forEach((tick,k) => tick.classList.toggle('full',k < left[i]))
    })
    get('#counter').textContent = `Надіслано ${sent}`
    get('#result').textContent = message
    onceActions.hidden = mode !== 'once'
    interrupt.disabled = finished()
    send.disabled = !left[selected] && !finished()
    send.querySelector('span').textContent = finished() ? 'Спробувати ще раз' : 'Надіслати запит'
  }
  function reset() {
    get('#weights').hidden = mode !== 'round'
    weights.forEach(button => button.setAttribute('aria-pressed',String(Number(button.dataset.weight) === factor)))
    order = roundOrder()
    turn = 0
    left = mode === 'once' ? [5,5,0] : mode === 'round' ? [5,5,5] : [2,5,4]
    sent = 0
    selected = 0
    choices.forEach(button => {
      const current = button.dataset.mode === mode
      button.setAttribute('aria-pressed', String(current))
      if (current) get('#mode-name').textContent = button.querySelector('strong').textContent
    })
    const start = factor === 1 ? 'Усі три акаунти отримують запити по черзі.' :
      `Поки доступні всі три, «Особистий» отримає ${factor} з ${factor+2} запитів.`
    if (mode === 'once') return paint('Перший запит піде до «Особистого». Без відповіді акаунт не зміниться.')
    paint(mode === 'round' ? start : mode === 'manual' ? 'Натисніть на акаунт, щоб закріпити його.' : 'Першим відповість особистий акаунт.')
  }
  interrupt.addEventListener('click',() => {
    if (mode !== 'once' || finished()) return
    sent++
    left[selected]--
    paint(finished() ? 'Ліміт вибраного акаунта вичерпано. Переходу не було.' :
      'Відповідь перервалась. Залишається «' + names[selected] + '».')
  })
  send.addEventListener('click', () => {
    if (finished()) return reset()
    if (left[selected] === 0) return
    const used = selected
    left[used]--
    sent++
    if (mode === 'once') selected = 1
    else if (mode === 'round') {
      for (let i=0; i<order.length; i++) {
        turn = (turn+1)%order.length
        if (left[order[turn]]) { selected = order[turn]; break }
      }
    } else if (mode === 'drain' && !left[used]) {
      for (let i=1; i<=left.length; i++) {
        const candidate = (used+i)%left.length
        if (left[candidate]) { selected = candidate; break }
      }
    }
    const meter = meters[used]
    meter.classList.remove('hit')
    void meter.offsetWidth
    meter.classList.add('hit')
    if (mode === 'once') {
      if (used === 0) return paint('«Особистий» відповів. Наступні запити підуть до «Робочого».')
      return paint(finished() ? 'Ліміт «Робочого» вичерпано. Автоматичного повернення немає.' :
        '«Робочий» відповів і залишається вибраним. Перехід уже відбувся.')
    }
    const message = !left.some(Boolean) ? 'Запити закінчилися на всіх трьох акаунтах.' :
      !left[used] && mode === 'manual' ? 'Ліміт вичерпано. Виберіть інший акаунт вручну.' :
      !left[used] ? `«${names[used]}» досяг ліміту. Далі працює «${names[selected]}».` :
      mode === 'round' && selected === used ? `Відповів «${names[used]}». Наступний запит також піде сюди.` :
      mode === 'round' ? `Відповів «${names[used]}». Наступний — «${names[selected]}».` :
      `Запит №${sent} обробив акаунт «${names[used]}».`
    paint(message)
  })
  get('.reset').addEventListener('click',reset)
  choices.forEach(button => button.addEventListener('click',() => {
    mode = button.dataset.mode
    factor = 1
    reset()
  }))
  weights.forEach(button => button.addEventListener('click',() => {
    if (mode !== 'round' || factor === Number(button.dataset.weight)) return
    factor = Number(button.dataset.weight)
    reset()
  }))
  reset()
}

installNavigation()
installPlatforms()
installShowcase()
installSwitchboard()
installProgramGuides()
