// Preload only in a verified npm Kimi test process. Reject attempts to use
// network services, other profiles, external tools or additional workers.
// Node's --permission also disables fsync on private files, which the CLI
// requires for its own session journal. These checks cover accidental I/O by
// this pinned client. They are not a security boundary for arbitrary code.
import assert from 'node:assert/strict'
import processes from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import workers from 'node:worker_threads'

const home = process.env.HOME
const session = path.dirname(home)
const root = fs.realpathSync.native(fileURLToPath(new URL('../../../../target/kimi-client-lab/', import.meta.url)))
const port = Number(process.env.CARTELINK_TEST_PORT)
assert.equal(process.platform, 'win32')
assert(Number.isInteger(port) && port > 1024 && port <= 65535)
assert.equal(path.dirname(session), root)
assert(/^test-[a-zA-Z0-9]{6}$/.test(path.basename(session)))
assert.equal(process.argv[1], path.join(session, 'dist', 'main.mjs'))
assert.equal(process.execArgv[0], '--no-addons')
assert.equal(home, path.join(session, 'home'))
assert.equal(os.homedir(), home)
assert.equal(fs.realpathSync.native(home), home)
assert.equal(process.cwd(), path.join(home, 'work'))
assert.equal(process.env.KIMI_CODE_HOME, path.join(home, '.kimi-code'))

function reject(reason) {
  process.stderr.write('KIMI_BLOCKED_' + reason + '\n')
  throw new Error('Unexpected access from the local CLI fixture')
}

const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const target = typeof first === 'object' ? first : { port: first, host: args[1] }
  if (target?.host !== '127.0.0.1' || Number(target?.port) !== port || target?.path) reject('SOCKET')
  return connect.apply(this, args)
}
net.Server.prototype.listen = function (options) {
  // Kimi supports an unavailable IPC liveness server. Do not list Windows pipes.
  const prefix = '\\\\.\\pipe\\kimi-code-live-' + process.pid + '-'
  if (options?.path?.startsWith(prefix)) throw new Error('No IPC liveness server in the test profile')
  reject('LISTEN')
}
const fetch = globalThis.fetch
globalThis.fetch = function (resource, options) {
  const url = new URL(resource instanceof Request ? resource.url : resource)
  if (url.origin !== 'http://127.0.0.1:' + port) reject('FETCH')
  return fetch(resource, { ...options, redirect: 'error' })
}
tls.connect = () => reject('TLS')
dgram.createSocket = () => reject('DATAGRAM')
for (const api of [dns, dns.promises]) {
  for (const key of Object.keys(api)) if (/^(lookup|resolve|reverse)/.test(key)) api[key] = () => reject('DNS')
}

function local(target, write) {
  if (typeof target === 'number' || typeof target?.fd === 'number') return true
  if (Buffer.isBuffer(target)) target = target.toString()
  if (target instanceof URL) target = fileURLToPath(target)
  if (typeof target !== 'string') return false
  const file = path.resolve(target.replace(/^\\\\\?\\/, ''))
  if (file === home || file.startsWith(home + path.sep)) return true
  // Existence checks for the system policy folder and Git Bash only.
  return !write && [process.argv[1], path.join(session, 'dist', 'package.json'), path.join(session, 'package.json'), 'C:\\Program Files\\Kimi\\Code', process.env.KIMI_SHELL_PATH].includes(file)
}

const reads = ['access', 'exists', 'glob', 'lstat', 'openAsBlob', 'opendir', 'readdir', 'readFile', 'readlink',
  'realpath', 'stat', 'statfs', 'watch', 'watchFile', 'unwatchFile', 'createReadStream']
const writes = ['appendFile', 'chmod', 'chown', 'lchmod', 'lchown', 'lutimes', 'mkdir', 'mkdtemp', 'mkdtempDisposable',
  'rm', 'rmdir', 'truncate', 'unlink', 'utimes', 'writeFile', 'createWriteStream']
function checked(method, original) {
  const key = method.replace(/Sync$/, '')
  function call(...args) {
    const flags = args[1] ?? 'r'
    const write = writes.includes(key) || key === 'rename' || (key === 'open' &&
      (typeof flags === 'string' ? /[wa+x]/.test(flags) : flags !== fs.constants.O_RDONLY))
    if (!local(args[0], write)) reject('FILE_' + key)
    if (['cp', 'rename', 'copyFile'].includes(key) && !local(args[1], true)) reject('DESTINATION')
    return original.apply(this, args)
  }
  if (original.native) call.native = checked(method, original.native)
  const custom = original[promisify.custom]
  if (custom && custom !== original) call[promisify.custom] = checked(method, custom)
  return call
}

for (const api of [fs, fs.promises]) {
  for (const key of [...reads, ...writes, 'cp', 'rename', 'copyFile', 'open']) {
    for (const method of [key, key + 'Sync']) if (typeof api[method] === 'function') api[method] = checked(method, api[method])
  }
  // The only allowed hard link is the client's per-session lock publication.
  for (const key of ['link', 'symlink', 'linkSync', 'symlinkSync']) {
    const original = api[key]
    if (!original) continue
    api[key] = function (src, dest, ...rest) {
      if (key !== 'linkSync' || !local(src, true) || !local(dest, true) ||
          path.dirname(path.resolve(dest)) !== path.join(process.env.KIMI_CODE_HOME, 'locks', 'sessions') ||
          !/^(?:session_[0-9a-f-]{36}|session-index-projection)\.lock$/i.test(path.basename(dest)) ||
          !src.startsWith(dest + '.tmp-' + process.pid + '-')) reject('LINK')
      return original.call(this, src, dest, ...rest)
    }
  }
}

for (const key of ['exec', 'execSync', 'execFile', 'execFileSync', 'fork', 'spawn', 'spawnSync']) {
  processes[key] = () => reject('SUBPROCESS')
}
processes.ChildProcess.prototype.spawn = () => reject('SUBPROCESS')
workers.Worker = class { constructor() { reject('WORKER') } }
os.userInfo = () => ({ username: 'fixture', homedir: home, uid: -1, gid: -1, shell: null })
os.hostname = () => 'fixture-host'
os.networkInterfaces = () => ({})
syncBuiltinESMExports()
