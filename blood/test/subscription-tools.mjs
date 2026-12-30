// Real CLI and real encrypted profile, inert files instead of third-party programs.
// No shell, real client settings, subscriptions, provider calls or model requests.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const target = resolve(dirname(fileURLToPath(import.meta.url)), '../../target')
const exe = resolve(process.argv[2] || join(target, 'blood/Release/CarteLink-CLI.exe'))
const root = await mkdtemp(join(target, 'subscription-tools-'))
const tools = join(root, 'Мої програми & (2026) %15')
const bin = join(root, 'Auto')
const env = { CARTELINK_HOME: join(root, 'Data'), CARTELINK_CLIENT_HOME: root, USERPROFILE: root,
  HOME: root, LOCALAPPDATA: root, APPDATA: root, TEMP: root, TMP: root, PATH: bin, PATHEXT: '.EXE;.CMD' }
for (const name of ['SystemRoot', 'windir', 'COMSPEC', 'SYSTEMDRIVE']) {
  if (process.env[name]) env[name] = process.env[name]
}
const preview = 'subscription-tool-preview'
const set = 'subscription-tool-set'
const intent = (kind, path, item) => [kind, path, item.binding]
const confirm = (kind, item, review) => [kind, review.detail, item.binding, review.revision]
const card = (view, kind) => view.subscription_apps.find(a => a.kind === kind)
const found = async path => access(path).then(() => true, () => false)
let checks = 0
function run(ok, ...args) {
  checks++
  const child = spawnSync(exe, args, { cwd: root, env, windowsHide: true, timeout: 15000, encoding: 'utf8' })
  assert.ifError(child.error)
  assert(child.stdout && [0, 1, 2].includes(child.status), args[0] + ' no CLI response')
  assert(!/fake-hidden|sk-testprivate/.test(child.stdout + child.stderr), 'private text escaped')
  const result = JSON.parse(child.stdout)
  assert.equal(result.ok, child.status === 0)
  assert.equal(result.ok, ok, args[0] + ' ' + args[1] + ' ' + result.message)
  return result
}
const yes = (...args) => run(true, ...args)
const no = (...args) => run(false, ...args)
const state = () => yes('state').snapshot
const file = async (path, value = (basename(path) === 'claude.exe' ? 'MZ inert test header' : 'inert fixture file')) => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, value)
  return path
}
try {
  const started = state()
  const names = { kiro: 'kiro-cli', antigravity: 'agy', opencode: 'opencode2', commandcode: 'command-code', cursoragent: 'cursor-agent' }
  assert.equal(started.subscription_apps.length, 14)
  assert(started.subscription_apps.every(a => !a.found && !a.custom && a.binding && !a.location))
  for (const app of started.subscription_apps) {
    const { kind } = app
    const path = await file(join(tools, (names[kind] || kind) + '.exe'))
    const check = yes(preview, ...intent(kind, path.replaceAll('\\', '/'), app))
    assert.equal(check.detail, path)
    assert(check.revision && !card(check.snapshot, kind).found)
    if (kind === 'gemini') {
      no(set, ...intent(kind, path, app), 'stale')
      no(set, ...intent(kind, path.replaceAll('\\', '/'), app), check.revision)
    }
    const picked = card(yes(set, ...confirm(kind, app, check)).snapshot, kind)
    assert(picked.custom && picked.found && picked.revision && picked.binding !== app.binding)
    assert.equal(picked.location, path)
    assert.equal(picked.binding, card(state(), kind).binding)
    if (kind === 'claude') no(set, ...confirm(kind, app, check))
  }

  const before = state()
  const claude = card(before, 'claude')
  const entry = yes('subscription-add', 'claude', 'Особистий', claude.revision)
  const diagnostic = await file(join(root, 'Text', 'claude.exe'), 'echo installation incomplete')
  no(preview, ...intent('claude', diagnostic, claude))
  const alternative = await file(join(root, 'New', 'claude.exe'))
  const check = yes(preview, ...intent('claude', alternative, claude))
  await file(alternative, 'MZ different copy, changed after preview')
  no(set, ...confirm('claude', claude, check))
  no(set, ...intent('claude', claude.location, claude), check.revision)
  assert.equal(card(state(), 'claude').binding, claude.binding)
  await file(join(bin, 'claude.exe'))
  await rm(claude.location)
  const orphan = card(state(), 'claude')
  assert(orphan.custom && !orphan.found && orphan.location === claude.location)
  no('subscription-preflight', entry.detail, entry.revision, root)
  const auto = yes(preview, ...intent('claude', '', orphan))
  const restored = card(yes(set, ...confirm('claude', orphan, auto)).snapshot, 'claude')
  assert(restored.found && !restored.custom && restored.location === join(bin, 'claude.exe'))
  no(set, ...confirm('claude', orphan, auto))
  no(preview, ...intent('claude', '', restored))
  no(preview, ...intent('claude', alternative, claude))
  no('subscription-preflight', entry.detail, entry.revision, root)

  const codex = card(before, 'codex')
  await file(codex.location, 'an updated binary longer than before')
  const changed = card(state(), 'codex')
  assert(changed.custom && !changed.found)
  const updated = yes(preview, ...intent('codex', changed.location, changed))
  const newer = card(yes(set, ...confirm('codex', changed, updated)).snapshot, 'codex')
  assert(newer.found && newer.revision !== codex.revision)
  const unpin = yes(preview, ...intent('codex', '', newer))
  const empty = card(yes(set, ...confirm('codex', newer, unpin)).snapshot, 'codex')
  assert(!empty.found && !empty.custom && empty.binding !== card(started, 'codex').binding)
  // Match Meta's native installer layout. Neither bootstrap script may execute.
  const muse = card(before, 'muse')
  const museDir = join(root, 'Programs', 'muse')
  const museCmd = await file(join(museDir, 'muse.cmd'), '@echo fake-hidden > unwanted.txt')
  const museTag = await file(join(museDir, '.muse-version'), '1.2.3-R4.5\r\n')
  const museBin = await file(join(museDir, 'muse-bin-1.2.3-R4.5.exe'))
  no(preview, ...intent('muse', museCmd, muse))
  await file(join(museDir, '.muse-launcher.ps1'), "'fake-hidden' > unwanted.txt")
  for (const tag of ['../other', '1.2.3-R4.5' + ' '.repeat(130), '1.2.3-R4.5.exe', '1.2.3-R4.5\nbad']) {
    await file(museTag, tag)
    no(preview, ...intent('muse', museCmd, muse))
  }
  await file(museTag, '\ufeff1.2.3-R4.5\r\n')
  const selectMuse = yes(preview, ...intent('muse', museCmd, muse))
  const approvedMuse = card(yes(set, ...confirm('muse', muse, selectMuse)).snapshot, 'muse')
  assert(approvedMuse.custom && approvedMuse.found && approvedMuse.location === museCmd)
  await file(museTag, '1.2.4-R6')
  const updatedMuse = await file(join(museDir, 'muse-bin-1.2.4-R6.exe'))
  const staleMuse = card(state(), 'muse')
  assert(staleMuse.custom && !staleMuse.found)
  const autoMuse = yes(preview, ...intent('muse', '', staleMuse))
  const nativeMuse = card(yes(set, ...confirm('muse', staleMuse, autoMuse)).snapshot, 'muse')
  assert(nativeMuse.found && !nativeMuse.custom && nativeMuse.location === updatedMuse)
  assert(await found(museBin))
  for (const [kind, relative] of [
    ['cursoragent', 'cursor-agent/cursor-agent.exe'], ['codebuddy', 'codebuddy/bin/codebuddy.exe']
  ]) {
    const current = card(before, kind)
    const binary = await file(join(root, relative))
    const reset = yes(preview, ...intent(kind, '', current))
    const detected = card(yes(set, ...confirm(kind, current, reset)).snapshot, kind)
    assert(detected.found && !detected.custom && detected.location === binary)
    await rm(binary)
    if (kind === 'cursoragent') {
      await file(join(root, 'cursor-agent', 'cursor.exe'))
      await file(join(bin, 'agent.exe'))
      assert(!card(state(), kind).found)
    }
    no(preview, ...intent(kind, current.location, detected))
  }
  const local = join(tools, 'npm', 'node_modules')
  const shim = await file(join(local, '.bin', 'codex.cmd'), '@echo fake-hidden > unwanted.txt')
  const vendor = await file(join(local, '@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'))
  const pinned = yes(preview, ...intent('codex', shim, empty))
  const localCodex = card(yes(set, ...confirm('codex', empty, pinned)).snapshot, 'codex')
  assert(localCodex.found && localCodex.custom && localCodex.location === shim)
  await rm(vendor)
  assert(!card(state(), 'codex').found)

  const gemini = card(before, 'gemini')
  const marker = await file(join(local, '.bin', 'gemini.cmd'), '@echo fake-hidden > unwanted.txt')
  await file(join(local, '.bin', 'gemini.exe'))
  no(preview, ...intent('gemini', marker, gemini))
  const js = await file(join(local, '@google/gemini-cli/bundle/gemini.js'), 'throw Error("fake-hidden")')
  no(preview, ...intent('gemini', marker, gemini))
  await file(join(bin, 'node.exe'))
  for (const [kind, alias, entry] of [
    ['commandcode', 'cmdc.cmd', 'command-code/dist/index.mjs'],
    ['codebuddy', 'codebuddy.cmd', '@tencent-ai/codebuddy-code/bin/codebuddy']
  ]) {
    const current = card(state(), kind)
    const launcher = await file(join(local, '.bin', alias), '@echo fake-hidden > unwanted.txt')
    no(preview, ...intent(kind, launcher, current))
    const script = await file(join(local, entry), 'throw Error("fake-hidden")')
    const plan = yes(preview, ...intent(kind, launcher, current))
    const applied = card(yes(set, ...confirm(kind, current, plan)).snapshot, kind)
    assert(applied.custom && applied.found && applied.location === launcher)
    await rm(script)
    assert(!card(state(), kind).found)
  }
  no(preview, ...intent('commandcode', await file(join(local, '.bin', 'cmd.exe')), card(state(), 'commandcode')))
  const staged = yes(preview, ...intent('gemini', marker, gemini))
  await file(js, 'another fake-hidden script after the preview')
  no(set, ...confirm('gemini', gemini, staged))
  const fresh = yes(preview, ...intent('gemini', marker, gemini))
  const selected = card(yes(set, ...confirm('gemini', gemini, fresh)).snapshot, 'gemini')
  assert(selected.found && selected.custom && selected.location === marker)
  await rm(js)
  assert(!card(state(), 'gemini').found)
  for (const bad of [shim, 'gemini.cmd', join(tools, 'gemini.bat'), js, 'C:\\Users\\..\\gemini.exe',
    '\\\\host\\share\\gemini.exe', 'C:\\sk-testprivate0123456789abcdef\\gemini.exe', ' ']) {
    no(preview, ...intent('gemini', bad, card(state(), 'gemini')))
  }
  no(preview, 'invalid', alternative, restored.binding)
  assert.equal(await found(join(root, 'unwanted.txt')), false)
  const sealed = await readFile(join(env.CARTELINK_HOME, 'profile.dat'))
  assert(!sealed.includes(Buffer.from(tools)) && !sealed.includes(Buffer.from(tools, 'utf16le')))
  assert.equal(state().subscriptions.length, 1)
  console.log('PASS subscription tool choices • ' + checks + ' checks • 14 client names • 0 client launches')
} finally {
  if (dirname(root) === target && root.startsWith(join(target, 'subscription-tools-'))) {
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}
