// Offline CLI checks. Use a disposable test Keychain on a macOS runner.
// No inference, sign-in or real upstream endpoints are invoked.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { close, listen } from '../clients/test/client-fixture.mjs'
import { sandboxEnvironment } from '../clients/test/cli-smoke.mjs'

const { values, positionals } = parseArgs({ options: { cli: { type: 'string' } }, allowPositionals: true })
assert(positionals.length + Number(!!values.cli) <= 1, 'Expected one path to CarteLink')
const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../target')
const mac = process.platform === 'darwin'
if (mac) await import('../macos/isolated.mjs')
const exe = await realpath(values.cli ?? positionals[0] ?? path.join(target, 'blood/Release/CarteLink-CLI.exe'))
const scratch = mac ? process.env.RUNNER_TEMP : path.join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const root = await realpath(scratch)
const session = await mkdtemp(path.join(root, 'gitlab-check-'))
const home = path.join(session, 'Тест GitLab')
const profile = path.join(session, 'Профіль')
const env = { ...await sandboxEnvironment(home), CARTELINK_HOME: profile }
env.PATH = mac ? '/usr/bin:/bin' : env.TEMP
env.TMPDIR = env.TEMP
const a = 'glpat-' + randomBytes(22).toString('hex') + '.fixture'
const b = 'glpat-' + randomBytes(23).toString('hex') + '_fixture'
const fields = [a, b, 'oauth_secret', 'oauth_refresh', 'gitlab_headers', 'grant_key', 'grant_id', 'cl-api-']
const check = data => assert(fields.every(value => !data.includes(value)), 'Account material left its protected boundary')
const vault = () => readFile(path.join(profile, 'profile.dat'))
const same = async before => assert((await vault()).equals(before), 'Rejected changes modified the vault')
const rows = reply => reply.snapshot.accounts
const commands = []
async function run(args, input = '', ok = true) {
  const { stdout, stderr, status } = await new Promise(resolve => {
    const child = execFile(exe, args, { env, cwd: session, windowsHide: true, timeout: 15000, maxBuffer: 2 ** 22 },
      (error, stdout, stderr) => resolve({ stdout, stderr, status: error?.code ?? 0 }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
  check(stdout)
  check(stderr)
  assert.equal(status, ok ? 0 : 1, args[0] + ' returned an unexpected exit status')
  let result
  try { result = JSON.parse(stdout) } catch { throw new Error(args[0] + ' returned malformed JSON') }
  assert.equal(result.ok, ok, args[0] + ' returned an unexpected result')
  commands.push(args[0])
  return result
}
let requests = 0
const trap = createServer((_req, reply) => {
  requests++
  reply.writeHead(400).end()
})
try {
  const base = 'http://127.0.0.1:' + await listen(trap) + '/v1'
  const responses = ['gitlab', 'Команда · Codex', 'gpt-5.3-codex', 'responses']
  const messages = ['gitlab', 'Команда · Claude', 'claude-sonnet-5-5', 'messages']
  assert.equal(rows(await run(['state'])).length, 0)
  const empty = await vault()
  for (const token of ['', 'not-a-pat', 'glpat-short', a + '\r\nX-Test: injection', a + '\n' + b, 'glpat-' + 'a'.repeat(513)]) {
    await run(responses, token, false)
  }
  await run(['gitlab', 'Невідомий API', 'model', 'chat'], a, false)
  await run(['gitlab', 'Bad model', 'https://example.invalid/', 'responses'], a, false)
  for (const args of [
    ['add-key', 'Wrong field', base, 'test', 'custom'],
    ['draft-models', base, 'custom']
  ]) {
    const rejected = await run(args, a, false)
    assert(rejected.message.includes('GitLab Duo'), 'The user needs a hint to find GitLab Duo')
  }
  await same(empty)
  const first = rows(await run(responses, a + '\r\n'))
  assert.equal(first.length, 1)
  const api = first[0]
  assert(api.oauth_kind === 'gitlab-duo' && api.enabled && api.active && api.requests === 0)
  assert(api.kind === 'api' && api.preset === 'gitlab-responses' && api.name === responses[1])
  assert.equal(api.base, 'https://cloud.gitlab.com/ai/v1/proxy/openai/v1')
  const original = await vault()
  check(original)
  await run(responses, a, false)
  await run([...messages, api.id], b, false)
  await run(['edit-key', api.id, 'Moved', base, api.model], 'other-fixture', false)
  await run(['draft-models', base, 'custom', api.id], '', false)
  await run(['model-for', api.id, 'https://example.invalid'], '', false)
  const catalog = await run(['discover-for', api.id], '', false)
  assert(catalog.message.includes('GitLab Duo') && catalog.message.includes('модель'))
  await same(original)
  await run(['default-scope', 'pools'])
  const both = rows(await run(messages, a))
  await run(['default-scope', 'shared'])
  assert(both[1].pools_only && !both[1].private_only && !both[0].pools_only)
  assert.equal(both.length, 2)
  const claude = both[1]
  assert(claude.kind === 'anthropic' && claude.preset === 'gitlab-messages' && claude.oauth_kind === 'gitlab-duo')
  assert.equal(claude.base, 'https://cloud.gitlab.com/ai/v1/proxy/anthropic/v1')
  await run(['port', '27015'])
  await run(['grant-create', api.id])
  await run(['scope', api.id, 'private'])
  await run(['toggle', api.id])
  const replacement = ['gitlab', 'Після заміни', 'gpt-5.4', 'responses', api.id]
  const rotated = rows(await run(replacement, b + '\n'))
  assert.equal(rotated.length, 2)
  assert(rotated[0].id === api.id && rotated[0].grant && rotated[0].private_only && !rotated[0].enabled)
  assert(rotated[0].name === replacement[1] && rotated[0].model === replacement[2] && rotated[0].requests === 0)
  assert(claude.id === rotated[1].id && rotated[1].enabled && rotated[1].requests === 0)
  await run(['model-for', api.id, 'gpt-5.3-codex'])
  const saved = rows(await run(['state']))
  assert(saved[0].id === api.id && saved[0].model === responses[2] && saved[0].grant && saved[0].private_only)
  check(await vault())
  await run(['grant-revoke', api.id])
  await run(['delete', api.id])
  await run(['delete', claude.id])
  assert.equal(rows(await run(['state'])).length, 0)
  assert.equal(requests, 0, 'Draft lookup sent a request for a protected token')
  console.log('PASS GitLab Duo · ' + commands.length + ' CLI checks · stdin, protected vault, grants, rotation, no provider calls')
} finally {
  await close(trap)
  if (path.dirname(session) === root && path.basename(session).startsWith('gitlab-check-')) {
    await rm(session, { recursive: true, force: true, maxRetries: 5 })
  }
}
