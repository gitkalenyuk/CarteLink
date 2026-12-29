// Only verification of already downloaded tarballs is available outside
// the ephemeral Mac runner. No package manager, install hooks or wildcards.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// Keep in step with blood/test/client-tools.ps1. Archive digests are the
// integrity values published for these exact platform packages on npm.
const releases = [
  {
    id: 'codex', version: '0.180.0',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-arm64.tgz',
    archiveSize: 147801584,
    integrity: '19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA==',
    entry: 'package/vendor/aarch64-apple-darwin/bin/codex',
    size: 302923248,
    sha256: '80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c'
  },
  {
    id: 'opencode', version: '2.7.0',
    url: 'https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.7.0.tgz',
    archiveSize: 115116388,
    integrity: 'KWjOvFcJLWEhCtnfD4IqbV2R7KuQiIw+4PY+MTz3itHddj9PuSQfuQpOLKbhCPf7N7IJnqr76wDFbjKC62B5kQ==',
    entry: 'package/bin/opencode',
    size: 238128544,
    sha256: '78c50eaf4820dfbd04fb4124aef1102abc80e794a6534ee14fec4a29e1f0c830'
  }
]

async function digest(file, size, algorithm, encoding) {
  const stat = await lstat(file)
  assert(stat.isFile() && stat.nlink === 1 && stat.size === size, 'Unexpected package file or size')
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}

function bounded(size, hash = null) {
  let count = 0
  let header = Buffer.alloc(0)
  return new Transform({
    transform(chunk, _encoding, done) {
      count += chunk.length
      if (count > size) return done(new Error('Package exceeds its pinned size'))
      if (hash) {
        hash.update(chunk)
        if (header.length < 16) header = Buffer.concat([header, chunk.subarray(0, 16 - header.length)])
      }
      done(null, chunk)
    },
    flush(done) {
      if (count !== size) return done(new Error('Incomplete package'))
      // MH_MAGIC_64, CPU_TYPE_ARM64, CPU_SUBTYPE_ARM64_ALL, MH_EXECUTE.
      if (hash && header.toString('hex') !== 'cffaedfe0c0000010000000002000000') {
        return done(new Error('Expected an ARM64 Mach-O executable'))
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
  assert(/^package\/[A-Za-z0-9/-]+$/.test(entry.entry) && path.posix.basename(entry.entry) === entry.id)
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
    const [exit] = await Promise.all([done, pipeline(child.stdout, bounded(entry.size, hash), sink)])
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
  for (const entry of releases) {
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
    clients[entry.id] = { file, version: entry.version }
    console.log('Verified macOS arm64 ' + entry.id + ' ' + entry.version + ' · SHA-512 and SHA-256')
  }
  return clients
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { verify: { type: 'string' } } })
  assert(values.verify, 'Pass --verify <directory containing the two pinned archives>')
  const root = await realpath(values.verify)
  for (const entry of releases) {
    await verify(entry, path.join(root, path.basename(entry.url)))
    console.log('Verified ' + entry.id + ' ' + entry.version + ' · arm64 Mach-O, SHA-512, SHA-256')
  }
}
