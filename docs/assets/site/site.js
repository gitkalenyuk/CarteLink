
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
    get('#distribution').textContent = 'Локальна збірка 4.0.0-alpha.6 · ZIP · x64'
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
  if (macFile && /mac/i.test(navigator.userAgentData?.platform || navigator.platform) && !navigator.maxTouchPoints) {
    choose('macos')
  }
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
    home: 'Перевірте стан локального зв’язку. Кнопка «Змінити» відкриває вибір моделі.',
    accounts: 'Після першого підключення виберіть «Додати ще один акаунт». Згодом відкрийте «Ще → Акаунти».',
    policy: 'Виберіть, коли переходити на інший акаунт. Для окремої програми можна закріпити один акаунт.',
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
    const inset = ['usage','stats','accounts','policy','activity','doctor'].includes(current) ? 294 : 32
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
    send.disabled = !left[selected] && left.some(Boolean)
    send.querySelector('span').textContent = left.some(Boolean) ? 'Надіслати запит' : 'Спробувати ще раз'
  }
  function reset() {
    get('#weights').hidden = mode !== 'round'
    weights.forEach(button => button.setAttribute('aria-pressed',String(Number(button.dataset.weight) === factor)))
    order = roundOrder()
    turn = 0
    left = mode === 'round' ? [5,5,5] : [2,5,4]
    sent = 0
    selected = 0
    choices.forEach(button => {
      const current = button.dataset.mode === mode
      button.setAttribute('aria-pressed', String(current))
      if (current) get('#mode-name').textContent = button.querySelector('strong').textContent
    })
    const start = factor === 1 ? 'Усі три акаунти отримують запити по черзі.' :
      `Поки доступні всі три, «Особистий» отримає ${factor} з ${factor+2} запитів.`
    paint(mode === 'round' ? start : mode === 'manual' ? 'Натисніть на акаунт, щоб закріпити його.' : 'Першим відповість особистий акаунт.')
  }
  send.addEventListener('click', () => {
    if (!left.some(Boolean)) return reset()
    if (left[selected] === 0) return
    const used = selected
    left[used]--
    sent++
    if (mode === 'round') {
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
