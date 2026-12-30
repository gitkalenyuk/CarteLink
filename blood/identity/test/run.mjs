// Assemble a private, disposable Blood program. No hooks, overrides or
// network switches from this file enter the product or its package.
const assert = (await import('node:assert/strict')).default
const {execFileSync} = await import('node:child_process')
const {createHash, randomBytes} = await import('node:crypto')
const {copyFileSync, mkdtempSync, mkdirSync, readFileSync, realpathSync,
  readdirSync, rmSync, writeFileSync} = await import('node:fs')
const {once} = await import('node:events')
const {createServer} = await import('node:http')
const {join, dirname} = await import('node:path')
const {exercise, service} = await import('./exercise.mjs')
const mac = process.platform === 'darwin'
assert(mac || process.platform === 'win32')
if (mac) await import('../../macos/isolated.mjs')
assert.equal(process.argv.length, 4, 'Pass the staged Blood source directory and the compiler path')
const source = realpathSync(process.argv[2])
const compiler = realpathSync(process.argv[3])
if (mac) process.umask(0o077)
const temporary = mkdtempSync(join(dirname(source), 'qa-identity-'))
const stage = join(temporary, 'src')
const home = join(temporary, 'profile')
const user = join(temporary, 'clients')
const executable = join(temporary, mac ? 'IdentityQA-CLI' : 'IdentityQA-CLI.exe')
const marker = randomBytes(18).toString('hex')
const digest = value => createHash('sha256').update(value).digest('hex')
const server = createServer(service(marker))
const names = new Set()

function replace(file, anchor, replacement) {
  const path = join(stage, file + '.blood')
  const before = readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
  const after = before.replace(anchor, () => replacement)
  assert.notEqual(after, before, `Test fixture no longer matches ${file}`)
  assert(!after.includes('Platform.browse(') && !after.includes('Platform.open_url('))
  writeFileSync(path, after)
}

function prepare(port) {
  for (const dir of [stage, home, user, join(user, '.codex')]) mkdirSync(dir, {mode: 0o700})
  for (const item of readdirSync(source, {withFileTypes: true})) {
    if (!item.name.endsWith('.blood') && item.name !== 'package.lock') continue
    assert(item.isFile() && !names.has(item.name))
    names.add(item.name)
    copyFileSync(join(source, item.name), join(stage, item.name))
  }
  for (const name of ['main.blood', 'package.lock', 'identity_provider.blood', 'transport.blood']) assert(names.has(name))
  const origin = `http://127.0.0.1:${port}/${marker}`
  // The actual browser helper is never present in this executable.
  replace(mac ? 'mac_host' : 'windows_host',
    /priv fn platform_browser\(url: str\) -> bool needs \{ Platform \} \{\n[^]*?\n\}/,
    'priv fn platform_browser(url: str) -> bool needs { Platform } { url.starts_with("https://") }')
  replace('identity_flow', '!identity_browser(url)', `!identity_browser(url) ||
       http_json("POST", "${origin}/login", "Content-Type: text/plain", url).status != 200`)
  // All remote URLs, including token exchanges, model calls and refreshes,
  // are sent to one listener. Real client -> local gateway HTTP is preserved.
  replace('transport', 'let ep = gate_endpoint(call.url)',
    `let ep = if call.url.starts_with("http://127.0.0.1:") { gate_endpoint(call.url) }
             else { gate_endpoint("${origin}/service/\${identity_component(call.url)}") }`)
  // The fake listener uses HTTP on loopback. WinHTTP pools are selected
  // before the transport sees the URL. Match the pool to that same listener.
  replace('dispatch', 'gate_session_for(mut sessions, route, endpoint.secure)',
    'gate_session_for(mut sessions, route, false)')
  const allowed = ['state', 'port', 'policy', 'identity', 'reauthorize', 'cancel-login',
    'vertex-login-preview', 'vertex-region-preview', 'vertex-region-set', 'vertex-preview', 'vertex-add',
    'start', 'stop', 'verify', 'preview', 'connect', 'undo', 'choose', 'delete', 'grant-create',
    'grant-revoke', 'scope', 'default-scope', 'model-for', 'rename', 'add-key', 'edit-key', 'daily-limit', 'balance',
    '--engine', '--identity', '--launch-worker']
  replace('main', 'let args = std.os.args()', `let args = std.os.args()
        if client_hash(app_home()) != "${digest(home)}" || client_hash(app_client_home()) != "${digest(user)}" { return 73 }
        if args.is_empty() || !(${allowed.map(arg => `args[0] == "${arg}"`).join(' || ')}) { return 73 }`)
  execFileSync(compiler, ['build', '--offline', '--frozen', '-o', executable],
    {cwd: stage, stdio: 'inherit', timeout: 600_000, windowsHide: true})
  if (mac) {
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none',
      '--identifier', 'ua.cartelink.blood.identity-qa', executable], {stdio: 'inherit'})
  }
}

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  prepare(server.address().port)
  const env = {
    PATH: user, HOME: user, USERPROFILE: user, LOCALAPPDATA: user, APPDATA: user,
    TEMP: temporary, TMP: temporary, TMPDIR: temporary + '/', LANG: 'en_US.UTF-8',
    CARTELINK_HOME: home, CARTELINK_CLIENT_HOME: user, CODEX_HOME: join(user, '.codex'),
    BLOOD_THREADS: '4'
  }
  for (const key of ['SYSTEMROOT','WINDIR','SYSTEMDRIVE','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  await exercise(executable, env, temporary)
} finally {
  server.close()
  server.closeAllConnections()
  rmSync(temporary, {recursive: true, force: true, maxRetries: 20, retryDelay: 100})
}
