// Windows / Node.js 22+. Only npm may use the registry, before any gateway
// credentials exist. The SDK worker receives no user profile, keys or CLI paths.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { sandboxEnvironment } from '../../../clients/test/cli-smoke.mjs'

const { values } = parseArgs({ options: {
  cli: { type: 'string' }, offline: { type: 'boolean' }, 'npm-cli': { type: 'string' }
} })
assert(process.platform === 'win32' && Number(process.versions.node.split('.')[0]) >= 22, 'Use Windows and Node.js 22 or newer')
const here = path.dirname(fileURLToPath(import.meta.url))
const target = path.resolve(here, '../../../../target')
const source = await realpath(values.cli || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const npm = await realpath(values['npm-cli'] || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'))
const scratch = path.join(target, 'sdk-dev')
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'sdk-run-'))
const home = path.join(root, 'home')
const deadline = 180000

function run(args, env) {
  const proc = spawnSync(process.execPath, args, {
    cwd: root, env, windowsHide: true, timeout: deadline, encoding: 'utf8', maxBuffer: 1024 * 1024
  })
  if (proc.error) throw proc.error
  if (proc.status !== 0) throw new Error((proc.stderr || 'SDK command failed').trim().slice(0, 1000))
  return proc.stdout
}

try {
  const env = await sandboxEnvironment(home)
  env.CARTELINK_HOME = path.join(root, 'profile')
  env.PATH = path.join(env.SystemRoot, 'System32')
  await mkdir(env.CARTELINK_HOME)
  for (const file of ['package.json', 'package-lock.json']) {
    await copyFile(path.join(here, file), path.join(root, file))
  }
  const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'))
  assert.equal(lock.lockfileVersion, 3)
  for (const [location, spec] of Object.entries(lock.packages)) {
    if (!location) continue
    assert(location.startsWith('node_modules/') && !location.includes('..') && !spec.link)
    assert(/^sha512-[A-Za-z0-9+/]{86}==$/.test(spec.integrity), 'Each SDK dependency needs SHA-512 integrity')
    assert(spec.resolved.startsWith('https://registry.npmjs.org/'), 'Only npm registry tarballs are allowed')
  }
  const npmEnv = {
    ...env, npm_config_cache: path.join(scratch, 'npm-cache'), npm_config_prefix: path.join(root, 'prefix'),
    npm_config_userconfig: path.join(root, '.empty-user-npmrc'), npm_config_globalconfig: path.join(root, '.empty-global-npmrc'),
    npm_config_registry: 'https://registry.npmjs.org/', npm_config_ignore_scripts: 'true'
  }
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY']) delete npmEnv[key]
  run([npm, 'ci', '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund', '--no-update-notifier',
    '--fetch-retries=1', values.offline ? '--offline' : '--prefer-offline'], npmEnv)
  await copyFile(source, path.join(root, 'CarteLink-CLI.exe'))
  const result = run([path.join(here, 'matrix.mjs')], env)
  process.stdout.write(result)
} finally {
  const actual = await realpath(root)
  assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('sdk-run-'))
  await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
}
