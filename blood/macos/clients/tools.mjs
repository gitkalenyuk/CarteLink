// Only verification of already downloaded tarballs is available outside
// the ephemeral Mac runner. No package manager, install hooks or wildcards.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, readdir, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// Keep in step with blood/test/client-tools.ps1. Archive digests are the
// integrity values published for these exact platform packages on npm.
const releases = [
  {
    id: 'codex', version: '0.180.0', arch: 'arm64',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-arm64.tgz',
    archiveSize: 147801584,
    integrity: '19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA==',
    entry: 'package/vendor/aarch64-apple-darwin/bin/codex',
    size: 302923248,
    sha256: '80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c'
  },
  {
    id: 'opencode', version: '2.7.0', arch: 'arm64',
    url: 'https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.7.0.tgz',
    archiveSize: 115116388,
    integrity: 'KWjOvFcJLWEhCtnfD4IqbV2R7KuQiIw+4PY+MTz3itHddj9PuSQfuQpOLKbhCPf7N7IJnqr76wDFbjKC62B5kQ==',
    entry: 'package/bin/opencode',
    size: 238128544,
    sha256: '78c50eaf4820dfbd04fb4124aef1102abc80e794a6534ee14fec4a29e1f0c830'
  },
  {
    id: 'codex', version: '0.180.0', arch: 'x64',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-x64.tgz',
    archiveSize: 159255419,
    integrity: 'ActayWiZ1sOVQCZkZEMFzRB5eEYi8Baiesav+QLZSkwjH8ZTPMRVVM/9mRkHRXv0LYdsjYrEr8okKSPNiqmHCA==',
    entry: 'package/vendor/x86_64-apple-darwin/bin/codex',
    size: 323827360,
    sha256: '7ce6b3eb5897d4606b5640a6ebafd35ff8dc991108843feff05ce29abb081eaa'
  },
  {
    id: 'opencode', version: '2.7.0', arch: 'x64',
    url: 'https://registry.npmjs.org/@opencode/cli-darwin-x64/-/cli-darwin-x64-2.7.0.tgz',
    archiveSize: 115373516,
    integrity: 'Ueypqt2MwhgSEs3rgK8WEsTOqIHbGL/d38UpWhXnvDfTKZPkS2hGvHWLSfChYca8HGRDGt4Gz+6NZkz3aMCK0g==',
    entry: 'package/bin/opencode',
    size: 241294304,
    sha256: '7e155f26d0e3878dd5e8c6936db25e50c433758b8ee04d090d310babfd75c5bb'
  },
  {
    id: 'opencode', version: '2.7.0', arch: 'x64', baseline: true,
    url: 'https://registry.npmjs.org/@opencode/cli-darwin-x64-baseline/-/cli-darwin-x64-baseline-2.7.0.tgz',
    archiveSize: 115373454,
    integrity: 'udWTQ3VZFkDcw/ge+duzGooqn4IN1IvqRfBWM3+Rp1zOlrFEefGP3EvImOliodC5NVrOPJe3kjmiGQr7HwsDnA==',
    entry: 'package/bin/opencode',
    size: 241294304,
    sha256: '4bf0dea7cb9e349004e3feabefb554d15c8ea624822ad8f22c3d24877186e1fa'
  }
]

// Match the exact CPU subtype of the pinned executables. OpenCode's Intel
// builds set CPU_SUBTYPE_LIB64 in addition to CPU_SUBTYPE_X86_64_ALL.
function matchesMachO(header, entry) {
  const arm = entry.arch === 'arm64'
  const subtype = arm ? 0 : entry.id === 'codex' ? 3 : 0x80000003
  return header.length === 16 && header.readUInt32LE(0) === 0xfeedfacf &&
    header.readUInt32LE(4) === (arm ? 0x0100000c : 0x01000007) &&
    header.readUInt32LE(8) === subtype && header.readUInt32LE(12) === 2
}

function variant(entry) {
  return entry.arch + (entry.baseline ? '-baseline' : '')
}

// Use the same Intel selection as @opencode/cli 2.7.0 postinstall.mjs.
// The runner may expose fewer CPU features than the underlying Mac.
function nativePair() {
  assert(process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch))
  let baseline = false
  if (process.arch === 'x64') {
    assert(process.env.CARTELINK_TEST_INTEL === '1' && process.env.RUNNER_ARCH === 'X64')
    const avx2 = spawnSync('/usr/sbin/sysctl', ['-n', 'hw.optional.avx2_0'], {
      encoding: 'utf8', env: { LC_ALL: 'C' }, timeout: 5000
    })
    baseline = avx2.status !== 0 || avx2.stdout.trim() !== '1'
  }
  const pair = releases.filter(entry => entry.arch === process.arch &&
    (entry.id === 'codex' || Boolean(entry.baseline) === baseline))
  assert.deepEqual(pair.map(entry => entry.id), ['codex', 'opencode'])
  return pair
}

async function digest(file, size, algorithm, encoding) {
  const stat = await lstat(file)
  assert(stat.isFile() && stat.nlink === 1 && stat.size === size, 'Unexpected package file or size')
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}

function bounded(size, executable = null) {
  let count = 0
  let header = Buffer.alloc(0)
  return new Transform({
    transform(chunk, _encoding, done) {
      count += chunk.length
      if (count > size) return done(new Error('Package exceeds its pinned size'))
      if (executable) {
        executable.hash.update(chunk)
        if (header.length < 16) header = Buffer.concat([header, chunk.subarray(0, 16 - header.length)])
      }
      done(null, chunk)
    },
    flush(done) {
      if (count !== size) return done(new Error('Incomplete package'))
      if (executable && !matchesMachO(header, executable.entry)) {
        return done(new Error('Expected a ' + executable.entry.arch + ' Mach-O executable'))
      }
      done()
    }
  })
}

async function verify(entry, archive, output) {
  assert.equal(await digest(archive, entry.archiveSize, 'sha512', 'base64'), entry.integrity, entry.id + ' archive SHA-512')
  const win = process.platform === 'win32'
  const tar = win ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar'
  const env = win ? { SystemRoot: process.env.SystemRoot } : { PATH: '/usr/bin:/bin', LC_ALL: 'C' }
  // Only stream one exact member to stdout. Never restore archive paths,
  // permissions, symlinks, helpers or install scripts to the filesystem.
  assert(/^package\/[A-Za-z0-9_/-]+$/.test(entry.entry) && path.posix.basename(entry.entry) === entry.id)
  const child = spawn(tar, ['-xOzf', archive, entry.entry], {
    cwd: path.dirname(archive), env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 180000
  })
  const done = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  const hash = createHash('sha256')
  const sink = output ? createWriteStream(output, { flags: 'wx', mode: 0o600 })
    : new Writable({ write(_chunk, _encoding, callback) { callback() } })
  try {
    const [exit] = await Promise.all([done, pipeline(child.stdout, bounded(entry.size, { hash, entry }), sink)])
    assert.equal(exit, 0, 'Cannot read pinned archive member')
    assert.equal(hash.digest('hex'), entry.sha256, entry.id + ' executable SHA-256')
    if (output) {
      assert.equal(await digest(output, entry.size, 'sha256', 'hex'), entry.sha256)
      await chmod(output, 0o700)
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await done.catch(() => {})
  }
}

export async function installClients(session) {
  await import('../isolated.mjs')
  const dir = await realpath(session)
  const root = await realpath(process.env.RUNNER_TEMP)
  assert(dir === session && path.dirname(dir) === root && /^clm-[a-zA-Z0-9]{6}$/.test(path.basename(dir)))
  const stat = await lstat(dir)
  assert(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o700)
  const bin = path.join(session, 'bin')
  await mkdir(bin, { mode: 0o700 })
  const clients = {}
  for (const entry of nativePair()) {
    const archive = path.join(session, path.basename(entry.url))
    const file = path.join(bin, entry.id)
    const reply = await fetch(entry.url, {
      headers: { 'accept-encoding': 'identity' },
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(360000)
    })
    assert(reply.status === 200 && reply.body, 'Cannot download pinned ' + entry.id)
    await pipeline(Readable.fromWeb(reply.body), bounded(entry.archiveSize),
      createWriteStream(archive, { flags: 'wx', mode: 0o600 }))
    await verify(entry, archive, file)
    await unlink(archive)
    clients[entry.id] = { file, version: entry.version, arch: entry.arch, variant: variant(entry) }
    console.log('Verified macOS ' + variant(entry) + ' ' + entry.id + ' ' + entry.version + ' · SHA-512 and SHA-256')
  }
  return clients
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { verify: { type: 'string' }, arch: { type: 'string' } } })
  assert(values.verify, 'Pass --verify <directory containing the pinned archives> [--arch arm64|x64]')
  assert(values.arch === undefined || ['arm64', 'x64'].includes(values.arch), 'Expected --arch arm64 or x64')
  const root = await realpath(values.verify)
  // Select by archive names, never the verifier's host CPU. A directory can
  // hold both architectures and either or both OpenCode Intel builds.
  const names = new Set(await readdir(root))
  const present = releases.filter(entry => names.has(path.posix.basename(entry.url)))
  const arches = new Set(values.arch ? [values.arch] : present.map(entry => entry.arch))
  assert(arches.size, 'No pinned macOS archives found')
  for (const arch of arches) {
    const found = present.filter(entry => entry.arch === arch)
    assert(found.some(entry => entry.id === 'codex') && found.some(entry => entry.id === 'opencode'),
      'Expected both Codex and OpenCode archives for ' + arch)
    for (const entry of found) {
      await verify(entry, path.join(root, path.posix.basename(entry.url)))
      console.log('Verified ' + entry.id + ' ' + entry.version + ' · ' + variant(entry) + ' Mach-O, SHA-512, SHA-256')
    }
  }
}
