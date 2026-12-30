// CI-only entry point. The production executable is never launched here.
import '../isolated.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyScreens } from './png.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const mac = dirname(here)
const root = resolve(mac, '../..')
const out = join(root, 'target', 'macos')
const env = process.env
const universal = process.argv[4] === '--universal'
if (process.arch !== 'arm64' || process.argv.length !== (universal ? 5 : 4) || process.argv[2] !== '--cli') {
  throw new Error('Use node blood/macos/desktop/render.mjs --cli "$cli" [--universal] from blood/macos/ci.sh')
}
const cli = realpathSync(process.argv[3])
const location = /^(work\.[a-zA-Z0-9]{8})\/expanded\/CarteLink\.app\/Contents\/MacOS\/CarteLink$/.exec(relative(out, cli))
if (!location) throw new Error('Expected the verified app extracted by blood/macos/build.sh')
const built = join(out, location[1])
const contents = dirname(dirname(cli))
const compiler = join(built, 'sdk', 'blood')
const capture = (tool, args) => execFileSync(tool, args, { encoding: 'utf8', timeout: 15000 }).trim()

// isolated.mjs checked both the active Keychain and the complete search
// list. The CPU journey below has its own profile per client.

process.umask(0o077)
const scratch = mkdtempSync(join(out, 'render.'))
const src = join(scratch, 'src')
const probe = join(scratch, 'probe')
const frames = join(scratch, 'frames')
const result = join(out, 'screens')
if (existsSync(result)) throw new Error('Use a clean checkout for native screenshot verification')
const app = join(scratch, 'Screens.app')
const info = join(app, 'Contents', 'Info.plist')
const binary = join(app, 'Contents', 'MacOS', 'CarteLink')
const assets = join(app, 'Contents', 'Resources', 'assets')
const device = join(scratch, 'metalprobe')
const home = join(scratch, 'home')
const tmp = join(scratch, 'tmp')
for (const dir of [probe, frames, dirname(binary), assets, home, tmp]) mkdirSync(dir, { recursive: true })
const runtime = {
  HOME: home, TMPDIR: tmp + '/', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8',
  CARTELINK_HOME: join(home, 'profile'), CARTELINK_CLIENT_HOME: join(home, 'clients'),
  BLOOD_UI_HEADLESS_SCRIPT: '0'
}
const cache = env.BLOOD_CACHE || join(env.HOME, 'Library/Caches/CarteLink/blood-0.0.26')
const buildEnv = {
  ...env, BLOOD_HOME: env.BLOOD_HOME || join(env.HOME, 'Library/Caches/CarteLink/build-home'),
  BLOOD_CPU: 'generic', BLOOD_JOBS: env.BLOOD_JOBS || '2', BLOOD_CACHE: cache,
  BLOOD_CACHE_DIR: cache, BLOOD_PKG_CACHE: join(cache, 'packages'),
  GIT_TERMINAL_PROMPT: '0', MACOSX_DEPLOYMENT_TARGET: '15.0',
  BLOOD_CC: capture('/usr/bin/xcrun', ['--sdk', 'macosx', '--find', 'clang']),
  SDKROOT: capture('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'])
}

function run(tool, args, cwd = scratch, settings = buildEnv) {
  const child = spawnSync(tool, args, {
    cwd, env: settings, stdio: 'inherit', timeout: tool === compiler ? 600000 : 180000, killSignal: 'SIGKILL'
  })
  if (child.error) throw child.error
  if (tool === device && child.status === 77) return 77
  if (child.signal || child.status !== 0) throw new Error(`${tool} failed (${child.signal || child.status})`)
  return 0
}

function build(folder, target, intel = false) {
  const name = intel ? 'macos-x64' : 'macos-arm64'
  run(compiler, ['build', '--offline', '--frozen', '--dev', '--target', name, '-o', target], folder)
  const arch = capture('/usr/bin/lipo', ['-archs', target])
  if (arch !== (intel ? 'x86_64' : 'arm64')) throw new Error('Unexpected architecture for ' + name)
}

function report(text) {
  console.log(`::notice title=CarteLink macOS headless UI::${text}`)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `\n**macOS headless UI** — ${text}\n`)
}

// Run the entire native click path regardless of Metal availability. This
// is a separate QA executable with its own --engine / --test-model workers.
function buildFlow(dest, intel) {
  const flow = join(dest, 'journey')
  const source = join(scratch, intel ? 'wizard-intel' : 'wizard')
  run(process.execPath, [join(mac, 'stage.mjs'), source, ...(intel ? ['--intel'] : [])])
  copyFileSync(join(mac, '../desktop/test/journey.blood'), join(source, 'main.blood'))
  copyFileSync(join(mac, '../desktop/test/journey_controls.blood'), join(source, 'journey_controls.blood'))
  copyFileSync(join(here, 'test/journey_macos.blood'), join(source, 'journey_macos.blood'))
  build(source, flow, intel)
  run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', '--identifier', 'ua.cartelink.blood.journey', flow])
  run('/usr/bin/codesign', ['--verify', '--strict', flow])
  return flow
}
const flow = buildFlow(scratch, false)
run(process.execPath, [join(mac, '../desktop/test/journey.mjs'), flow, '--outline'])
report('PASS. CPU layout, worker, account, connection, diagnostics, model and exact undo for Codex and OpenCode.')
if (universal) {
  const folder = join(out, 'qa-intel')
  mkdirSync(folder, { mode: 0o700 })
  buildFlow(folder, true)
}

// Build the real native scenes even if this runner cannot present offscreen.
// Only this temporary package uses the fixture main. The four images must
// load through CFBundle, with no executable-adjacent fallback assets.
run(process.execPath, [join(mac, 'stage.mjs'), src])
copyFileSync(join(mac, '../desktop/test/screens.blood'), join(src, 'main.blood'))
for (const file of ['package.blood', 'device.blood']) copyFileSync(join(here, 'test', file), join(probe, file))
copyFileSync(join(contents, 'Info.plist'), info)
copyFileSync(join(contents, 'Resources', 'CarteLink.icns'), join(app, 'Contents', 'Resources', 'CarteLink.icns'))
run('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', 'ua.cartelink.blood.screens', info])
run('/usr/bin/plutil', ['-insert', 'LSBackgroundOnly', '-bool', 'YES', info])
for (const name of ['portal.png', 'account.png', 'backup.png', 'ready.png']) {
  copyFileSync(join(contents, 'Resources', 'assets', name), join(assets, name))
}
build(src, binary)
build(probe, device)
for (const target of [app, device]) {
  run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', target])
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', target])
}
if (run(device, [], scratch, runtime) === 77) {
  report('SKIPPED. Metal returned zero devices and no default MTLDevice. Native screenshots were not tested.')
} else {
  // The SDK flag also prevents activation if a future fixture changes its
  // window configuration. No Finder, LaunchServices, keyboard or live shell.
  run(binary, ['--headless-daemon'], frames, runtime)
  const count = verifyScreens(frames)
  renameSync(frames, result)
  report(`PASS. Verified ${count} distinct 1120×700 Metal PNGs in light and dark themes. Files in target/macos/screens/.`)
}
