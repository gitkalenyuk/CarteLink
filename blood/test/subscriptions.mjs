// Isolated process test. No browser, client installation, login or model.
// The optional launch variant is built from a disposable copy with the one
// interactive Windows spawn pinned to CREATE_NO_WINDOW and our own fixture.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { access, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const target = resolve(dirname(fileURLToPath(import.meta.url)), '../../target')
const exe = resolve(process.argv[2] || join(target, 'blood/Release/CarteLink-CLI.exe'))
const fixture = resolve(process.argv[3] || join(target, 'blood/qa/codex-test-fixture.exe'))
const launch = process.argv[4] === '--isolated-launch'
assert.equal(basename(fixture), 'codex-test-fixture.exe')
if (launch) {
  assert.equal(basename(exe), 'subscription-no-console.exe')
  assert.equal(await readFile(exe + '.guard', 'utf8'), 'fixture-only')
}
await Promise.all([stat(exe), stat(fixture)])
const root = await mkdtemp(join(target, 'subscription-tests-'))
const tools = join(root, 'Tools')
const folder = join(root, 'Мій проєкт & (Studio) 20%')
const caseFile = join(root, 'mode.txt')
const handoff = join(root, 'handoff.txt')
const kinds = ['claude', 'codex', 'antigravity', 'gemini', 'opencode', 'kimi', 'copilot', 'kiro', 'devin', 'grok', 'commandcode', 'codebuddy', 'muse', 'cursoragent']
const scenario = mode => writeFile(caseFile, mode)
const env = { CARTELINK_HOME: root, CARTELINK_CLIENT_HOME: root, USERPROFILE: root, HOME: root,
  LOCALAPPDATA: root, APPDATA: root, TEMP: root, TMP: root, PATH: tools, PATHEXT: '.EXE;.CMD' }
for (const name of ['SystemRoot', 'windir', 'COMSPEC', 'SYSTEMDRIVE']) {
  if (process.env[name]) env[name] = process.env[name]
}
const idName = kind => kind === 'antigravity' ? 'agy' : kind === 'kiro' ? 'kiro-cli' : kind === 'commandcode' ? 'command-code' : kind === 'cursoragent' ? 'cursor-agent' : kind
const binary = kind => join(tools, idName(kind) + '.exe')
for (const key of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY',
  'GEMINI_API_KEY', 'GITHUB_TOKEN', 'NODE_OPTIONS', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_ADC_AUTH',
  'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT_ID',
  'META_API_KEY', 'MUSE_TRANSPORT_TRACE', 'CURSOR_API_KEY', 'CURSOR_AGENT_API_KEY', 'WINDSURF_API_KEY', 'CARTELINK_CODEX_EXE', 'KIMI_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENCODE_CLAUDE_PATH',
  'CLAUDE_CONFIG_DIR', 'OPENCODE_CONFIG_CONTENT', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'COPILOT_HOME', 'KIMI_CODE_HOME']) {
  env[key] = 'test-private-must-not-pass'
}
const count = { checks: 0, terminals: 0 }
async function run(...args) {
  count.checks++
  const child = spawn(exe, args, { cwd: root, env, windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] })
  const out = [], err = []
  child.stdout.on('data', data => out.push(data))
  child.stderr.on('data', data => err.push(data))
  const status = await new Promise((ok, no) => { child.on('error', no); child.on('close', ok) })
  const text = Buffer.concat(out).toString('utf8')
  assert(!/test-private|access_token|refresh_token|claude\.ai|configDirectory|managed_auth/.test(text + Buffer.concat(err)),
    'Raw provider status escaped into replies')
  assert([0, 1, 2].includes(status) && text, 'No CLI response from ' + args[0])
  const result = JSON.parse(text)
  assert.equal(result.ok, status === 0)
  return result
}
async function yes(...args) {
  const result = await run(...args)
  assert.equal(result.ok, true, args[0] + ' ' + result.message)
  return result
}
async function no(...args) { assert.equal((await run(...args)).ok, false, args[0]) }
async function until(f) {
  for (let i = 0; i < 80; i++) {
    const ok = await f()
    if (ok) return ok
    await delay(75)
  }
  throw Error('Timed out waiting for fixture state')
}
const file = path => access(path).then(() => true, () => false)
const state = async () => (await yes('state')).snapshot
const app = (view, kind) => view.subscription_apps.find(a => a.kind === kind)
const card = (view, id) => view.subscriptions.find(a => a.id === id)
const home = id => join(root, 'Subscriptions', id)
const fields = p => [p.id, p.revision]
const add = async (view, kind, name) => {
  const reply = await yes('subscription-add', kind, name, app(view, kind).revision)
  return card(reply.snapshot, reply.detail)
}
// Hold a read-only shared handle, allowing CarteLink to read the profile
// while Windows prevents an atomic replacement. No files outside the
// disposable test directory are opened by the helper.
async function blockReplacement(callback) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$file = [System.IO.File]::Open((Join-Path $env:CARTELINK_HOME "profile.dat"), "Open", "Read", "Read")',
    'try { [Console]::WriteLine("ready"); [Console]::ReadLine() | Out-Null } finally { $file.Dispose() }'
  ].join('\n')
  const child = spawn('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    cwd: root, windowsHide: true, timeout: 30000,
    env: { ...process.env, CARTELINK_HOME: root }, stdio: ['pipe', 'pipe', 'pipe']
  })
  const closed = new Promise((ok, no) => { child.on('error', no); child.on('close', ok) })
  let ready = ''
  child.stdout.on('data', data => { ready += data.toString('utf8') })
  try {
    await until(() => ready.trim() === 'ready')
    await callback()
  } finally {
    child.stdin.end('\n')
    assert.equal(await closed, 0, 'Unable to hold the disposable profile open')
  }
}
async function opened(args, mode, kind, command, folderName, config, expectActive = false, project = '') {
  assert(launch)
  await rm(handoff, { force: true })
  await scenario(mode)
  const reply = await yes(...args)
  const entry = card(reply.snapshot, reply.detail)
  assert(entry && entry.id)
  if (expectActive) {
    assert(entry.active)
    const active = app(reply.snapshot, kind)
    await no('subscription-tool-preview', kind, binary(kind), active.binding)
    await no('subscription-forget', ...fields(entry))
    await no('subscription-login', ...fields(entry))
    await no('subscription-rename', ...fields(entry), 'Changed')
    await no('subscription-status', ...fields(entry))
  }
  await until(() => file(handoff))
  const [name, invocation, working, directory, transmitted] = (await readFile(handoff, 'utf8')).split('\n')
  assert.equal(name, idName(kind) + '.exe')
  assert.equal(invocation, command)
  assert.equal(working, folderName || join(home(entry.id), 'Start'))
  assert.equal(directory, config ? join(home(entry.id), 'Config') : '')
  assert.equal(transmitted, project)
  count.terminals++
  return until(async () => {
    const latest = card(await state(), entry.id)
    return !latest.active && latest
  })
}

try {
  await mkdir(tools)
  await mkdir(folder)
  await writeFile(join(root, 'fixture.txt'), 'disposable')
  await scenario('initial')
  const decoys = ['.claude/settings.json', '.gemini/settings.json', '.codex/config.toml', '.config/opencode/opencode.json']
  for (const path of decoys) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), 'decoy')
  }
  if (!launch) {
    // Metadata only. The wrapper must never be executed or preferred over
    // the package's official entry point in the same PATH directory.
    const pkg = join(tools, 'node_modules/@opencode/cli-windows-x64/bin/opencode.exe')
    const old = join(root, '.opencode/bin/opencode.exe')
    const bun = join(root, '.bun/bin/claude.exe')
    const pnpm = join(root, 'pnpm/bin/gemini.exe')
    for (const path of [pkg, old, bun, pnpm]) {
      await mkdir(dirname(path), { recursive: true })
      await copyFile(fixture, path)
    }
    const fallback = await state()
    assert(app(fallback, 'opencode').found && app(fallback, 'claude').found && app(fallback, 'gemini').found)
    env.CARTELINK_OPENCODE_EXE = pkg
    const expected = app(await state(), 'opencode').revision
    assert(expected && expected !== app(fallback, 'opencode').revision)
    delete env.CARTELINK_OPENCODE_EXE
    for (const shim of ['opencode2.ps1', 'opencode.cmd']) {
      const file = join(tools, shim)
      await writeFile(file, 'invalid placeholder')
      assert.equal(app(await state(), 'opencode').revision, expected, 'npm PATH order ' + shim)
      await rm(file)
    }
  }
  for (const kind of kinds) {
    if (kind === 'codex') continue
    await copyFile(fixture, binary(kind))
    env['CARTELINK_' + kind.toUpperCase() + '_EXE'] = binary(kind)
  }
  const initial = await state()
  const checkable = initial.subscription_apps.filter(t => t.can_check).map(t => t.kind)
  assert.deepEqual(checkable, ['claude', 'antigravity'])
  for (const kind of kinds) {
    assert(app(initial, kind))
    if (kind !== 'codex') assert(app(initial, kind).found)
  }
  const first = await add(initial, 'claude', 'Особистий')
  const second = await add(initial, 'claude', 'Робота')
  assert.notEqual(first.id, second.id)
  const agy = await add(initial, 'antigravity', 'Google')
  await no('subscription-add', 'antigravity', 'Ще', app(initial, 'antigravity').revision)
  await no('subscription-add', 'claude', 'Робота', app(initial, 'claude').revision)
  await no('subscription-add', 'claude', 'Work', 'stale')
  await no('subscription-add', 'codex', 'ChatGPT', 'wrong')
  await no('subscription-logout', ...fields(agy))
  assert.equal(first.checked, 0)
  const inactive = card((await yes('subscription-status', ...fields(first))).snapshot, first.id)
  assert(inactive.checked > 0 && !inactive.verified && !inactive.plan)
  await no('subscription-rename', ...fields(first), 'Outdated')
  await no('subscription-status', ...fields(first))
  await writeFile(join(home(first.id), 'test-state'), 'active')
  const active = card((await yes('subscription-status', ...fields(inactive))).snapshot, first.id)
  assert.equal(active.verified, true)
  assert.equal(active.plan, 'Max')
  await yes('subscription-preflight', ...fields(active), folder)
  await no('subscription-preflight', ...fields(active), 'relative')
  await no('subscription-preflight', ...fields(active), join(root, 'fixture.txt'))
  await scenario('mismatch')
  await no('subscription-logout', ...fields(active))
  assert.equal(await readFile(join(home(first.id), 'test-state'), 'utf8'), 'active')
  const rejected = card(await state(), first.id)
  assert(!rejected.verified && !rejected.checked && !rejected.plan)
  await scenario('bad-json')
  await no('subscription-status', ...fields(rejected))
  const paused = card(await state(), first.id)
  await scenario('hold')
  const held = yes('subscription-status', ...fields(paused))
  await until(() => file(join(home(first.id), 'held')))
  await yes('subscription-forget', ...fields(second))
  await yes('theme', 'dark')
  await writeFile(join(home(first.id), 'release'), '1')
  const refreshed = card((await held).snapshot, first.id)
  assert(refreshed.verified && refreshed.plan === 'Max')
  assert.equal((await state()).theme, 'dark')
  await scenario('normal')
  const loggedOut = card((await yes('subscription-logout', ...fields(refreshed))).snapshot, first.id)
  assert(!loggedOut.verified && loggedOut.checked > 0 && !loggedOut.plan)
  assert.equal(await readFile(join(home(first.id), 'test-state'), 'utf8'), '')
  await scenario('old-agy')
  await no('subscription-status', ...fields(agy))
  assert(!await file(join(root, 'status-called')))
  const untested = card(await state(), agy.id)
  await scenario('agy-in')
  await no('subscription-usage', ...fields(untested))
  await no('subscription-usage', ...fields(loggedOut))
  const signed = card((await yes('subscription-status', ...fields(untested))).snapshot, agy.id)
  assert(signed.verified && !signed.plan)
  const activity = join(root, 'quota-called')
  assert(!await file(activity))
  await scenario('agy-in-legacy')
  await no('subscription-usage', ...fields(signed))
  assert(!await file(activity))
  const legacy = card(await state(), agy.id)
  await scenario('agy-in-error')
  await no('subscription-usage', ...fields(legacy))
  assert(await file(activity))
  await rm(activity)
  const updated = card(await state(), agy.id)
  await scenario('agy-in')
  const quota = await yes('subscription-usage', ...fields(updated))
  const measured = card(quota.snapshot, agy.id)
  assert(measured.verified && measured.revision === quota.revision && quota.detail === measured.id)
  assert.deepEqual(quota.quotas.map(q=>[q.group, q.period, q.remaining, q.below_one]), [
    ['Gemini', '5 год', 75, false], ['Gemini', 'Тиждень', 0, true], ['Група 2', 'Тиждень', 0, false]
  ])
  assert.equal(quota.quotas[0].reset, Date.parse('2027-01-01T04:30:00Z') / 1000)
  assert(!JSON.stringify(await state()).includes('remaining_fraction'))
  assert.deepEqual((await yes('state')).quotas, [])
  assert(await file(activity))
  await rm(activity)
  await no('subscription-usage', ...fields(updated))
  assert(!await file(activity))
  await scenario('agy-out')
  await no('subscription-usage', ...fields(measured))
  assert(!await file(activity))
  const expiredAgy = card(await state(), agy.id)
  assert(!expiredAgy.verified)
  const signedOut = card((await yes('subscription-status', ...fields(expiredAgy))).snapshot, agy.id)
  assert(!signedOut.verified && signedOut.checked > 0)
  const gv = app(initial, 'gemini').revision
  for (const invalid of ['too', 'custom-team-', 'a.b-customer', '12345678', 'foo\nBAR=other', 'project-A']) {
    await no('subscription-add', 'gemini', 'Invalid', gv, invalid)
  }
  await no('subscription-add', 'claude', 'Unexpected', app(initial, 'claude').revision, 'lab-project')
  await no('subscription-gemini-edit', ...fields(loggedOut), 'Other', 'lab-project')
  const workspace = await yes('subscription-add', 'gemini', 'QA', gv, 'lab-one-123')
  const team = card(workspace.snapshot, workspace.detail)
  assert.equal(team.cloud_project, 'lab-one-123')
  const separate = await yes('subscription-add', 'gemini', 'QA 2', gv, 'lab-two-456')
  const otherTeam = card(separate.snapshot, separate.detail)
  assert.notEqual(team.id, otherTeam.id)
  assert.equal(otherTeam.cloud_project, 'lab-two-456')
  let selected = team
  let another = otherTeam
  if (launch) {
    selected = await opened(['subscription-login', ...fields(team)], 'normal', 'gemini', '', '', true, false, 'lab-one-123')
    another = await opened(['subscription-open', ...fields(otherTeam), folder], 'normal', 'gemini', '', folder, true, false, 'lab-two-456')
    selected = await opened(['subscription-open', ...fields(selected), folder], 'normal', 'gemini', '', folder, true, false, 'lab-one-123')
  }
  await no('subscription-gemini-edit', ...fields(selected), 'QA', 'INVALID')
  const edit = await yes('subscription-gemini-edit', ...fields(selected), 'QA cloud', 'lab-zone-123')
  const currentTeam = card(edit.snapshot, team.id)
  assert.equal(currentTeam.name, 'QA cloud')
  assert.equal(currentTeam.cloud_project, 'lab-zone-123')
  assert.equal(card(edit.snapshot, otherTeam.id).cloud_project, 'lab-two-456')
  await no('subscription-preflight', ...fields(selected), folder)
  const removed = await yes('subscription-gemini-edit', ...fields(currentTeam), 'QA', '')
  const blank = card(removed.snapshot, team.id)
  assert.equal(blank.cloud_project, '')
  await yes('subscription-forget', ...fields(blank))
  await yes('subscription-forget', ...fields(another))
  const gemini = await add(initial, 'gemini', 'Workspace')
  await no('subscription-status', ...fields(gemini))
  await no('subscription-logout', ...fields(gemini))
  const original = binary('gemini')
  env.CARTELINK_GEMINI_EXE = binary('kiro')
  await no('subscription-preflight', ...fields(gemini), folder)
  env.CARTELINK_GEMINI_EXE = original
  const renamed = card((await yes('subscription-rename', ...fields(gemini), 'Team')).snapshot, gemini.id)
  await no('subscription-forget', ...fields(gemini))
  await yes('subscription-forget', ...fields(renamed))
  assert(await file(join(home(gemini.id), '.cartelink-subscription')))
  if (launch) {
    // A disk error after CreateProcess must not start an untracked login.
    // Use only the temporary encrypted profile created by this scenario.
    await rm(handoff, { force: true })
    await blockReplacement(async () => {
      const reading = card(await state(), loggedOut.id)
      assert.equal(reading.revision, loggedOut.revision)
      await no('subscription-login', ...fields(loggedOut))
    })
    const blocked = card(await state(), loggedOut.id)
    assert.equal(blocked.revision, loggedOut.revision)
    assert(!blocked.active && !await file(handoff), 'Untracked terminal started despite failed profile save')
    const claude = await opened(['subscription-login', ...fields(loggedOut)], 'window', 'claude', 'auth login', '', true, true)
    const ready = card((await yes('subscription-status', ...fields(claude))).snapshot, claude.id)
    assert(ready.verified)
    const post = await opened(['subscription-open', ...fields(ready), folder], 'normal', 'claude', '', folder, true)
    const link = app(initial, 'opencode').revision
    await no('subscription-connect', ...fields(post))
    await no('subscription-create-connect', 'claude', 'Invalid service', app(initial, 'claude').revision)
    await no('subscription-opencode-login', ...fields(post), 'stale')
    await scenario('old-open')
    await no('subscription-opencode-login', ...fields(post), link)
    await scenario('normal')
    await writeFile(join(home(post.id), 'test-state'), '')
    await no('subscription-opencode-login', ...fields(post), link)
    const expired = card(await state(), post.id)
    assert(!expired.verified && expired.checked > 0 && !expired.plan && expired.revision !== post.revision)
    await writeFile(join(home(post.id), 'test-state'), 'active')
    const renewed = card((await yes('subscription-status', ...fields(expired))).snapshot, expired.id)
    assert(renewed.verified)
    await scenario('bad-json')
    await no('subscription-opencode-open', ...fields(renewed), link, folder)
    const unknown = card(await state(), post.id)
    assert(!unknown.verified && !unknown.checked && !unknown.plan && unknown.revision !== renewed.revision)
    await scenario('normal')
    const restored = card((await yes('subscription-status', ...fields(unknown))).snapshot, unknown.id)
    const connected = await opened(['subscription-opencode-login', ...fields(restored), link], 'normal', 'opencode',
      'auth login claude-agent --standalone', '', true)
    assert(connected.verified)
    await opened(['subscription-opencode-open', ...fields(connected), link, folder], 'normal', 'opencode',
      '--standalone', folder, true)
    await opened(['subscription-login', ...fields(signedOut)], 'normal', 'antigravity', 'login', '', false)
    for (const [kind, cmd, config] of [
      ['gemini', '', true], ['kimi', 'login', true], ['copilot', 'login', true],
      ['commandcode', 'login', false], ['codebuddy', '', false], ['muse', '', false], ['cursoragent', 'login', false],
      ['devin', 'auth login', false], ['kiro', 'login', false], ['grok', 'login', false], ['opencode', 'auth login openai --standalone', false]
    ]) {
      const row = await opened(['subscription-create', kind, 'Profile', app(initial, kind).revision], 'normal', kind, cmd, '', config)
      const end = await opened(['subscription-open', ...fields(row), folder], 'normal', kind,
        kind === 'opencode' ? '--standalone' : '', folder, config)
      if (kind === 'opencode') {
        const general = await opened(['subscription-create-connect', kind, 'Other provider', app(initial, kind).revision],
          'normal', kind, 'auth login --standalone', '', false)
        assert.notEqual(general.id, end.id)
        await no('subscription-connect', general.id, 'stale')
        await no('subscription-connect', ...fields(general), '--server')
        const picker = await opened(['subscription-connect', ...fields(general)], 'old-open', kind, 'auth login', '', false)
        await opened(['subscription-connect', ...fields(picker)], 'normal', kind, 'auth login --standalone', '', false)
        const old = await opened(['subscription-login', ...fields(end)], 'old-open', kind, 'auth login --provider openai', '', false)
        await opened(['subscription-open', ...fields(old), folder], 'old-open', kind, '', folder, false)
      }
    }
  }
  const view = await state()
  assert(!view.accounts.length && !view.pools.length && !view.codex_profiles.length && !view.running)
  for (const path of decoys) assert.equal(await readFile(join(root, path), 'utf8'), 'decoy')
  for (const record of view.subscriptions) await yes('subscription-forget', ...fields(record))
  assert.equal((await state()).subscriptions.length, 0)
  if (launch) {
    env.CARTELINK_CODEX_EXE = join(tools, 'codex-test-fixture.exe')
    await copyFile(fixture, env.CARTELINK_CODEX_EXE)
    await writeFile(join(root, 'scenario.txt'), 'one')
    for (const kind of kinds) {
      await scenario(kind === 'antigravity' ? 'agy-in' : 'normal')
      await rm(handoff, { force: true })
      const step = spawnSync(exe, ['--journey', kind, folder], {
        cwd: root, env, windowsHide: true, timeout: 30000, encoding: 'utf8'
      })
      assert.equal(step.status, 0, 'Subscription journey ' + kind + ' stopped at ' + step.status)
      const [program, , cwd, , project] = (await readFile(handoff, 'utf8')).split('\n')
      assert.equal(program, idName(kind) + '.exe')
      assert.equal(cwd, folder)
      if (kind === 'gemini') assert.equal(project, 'qa-team-2026')
      const after = await state()
      assert(!after.subscriptions.length && !after.codex_profiles.length && !after.accounts.length)
      for (const path of decoys) assert.equal(await readFile(join(root, path), 'utf8'), 'decoy')
      count.terminals += 2
      console.log('PASS headless Blood • ' + kind + ' • catalogue → sign-in → project approval → open → remove')
    }
  }
  console.log('PASS official CLI profiles • ' + count.checks + ' checks • ' + count.terminals +
    ' hidden fixture launches • 0 real accounts • 0 provider calls • 4 original configurations unchanged')
} finally {
  if (dirname(root) === target && basename(root).startsWith('subscription-tests-')) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
