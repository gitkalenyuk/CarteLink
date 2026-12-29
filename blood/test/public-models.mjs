// Explicit online test. GET public catalogs only, with an empty isolated
// profile, no account environment variables and no verification requests.
const { default: assert } = await import('node:assert/strict')
const { spawnSync } = await import('node:child_process')
const { existsSync } = await import('node:fs')
const { mkdtemp, rm } = await import('node:fs/promises')
const { basename, dirname, join, resolve } = await import('node:path')
const { fileURLToPath } = await import('node:url')
const { sandboxEnvironment } = await import('../clients/test/cli-smoke.mjs')
const target = fileURLToPath(new URL('../../target', import.meta.url))
const exe = resolve(process.argv[2] || join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
assert(existsSync(exe), 'Build CarteLink-CLI.exe first')
const home = await mkdtemp(join(target, 'public-check-'))
const profile = join(home, 'never-create')
const env = { ...await sandboxEnvironment(home), CARTELINK_HOME: profile }
function query (args, ok = true) {
  const result = spawnSync(exe, ['public-models', ...args], {
    cwd: home, env, windowsHide: true, input: '', encoding: 'utf8', timeout: 50000
  })
  if (result.error) throw result.error
  assert.equal(result.stderr, '', 'Unexpected diagnostics')
  const reply = JSON.parse(result.stdout)
  assert.equal(result.status, ok ? 0 : 1, (args[0] || 'no args') + ' ' + reply.message)
  assert.equal(reply.ok, ok)
  assert.equal(existsSync(profile), false, 'Public lookup must not touch the profile')
  if (!ok) return
  const list = reply.model_options
  assert(list.length > 0 && list.length <= 512 && list.length === new Set(list).size)
  assert(list.every(model => typeof model === 'string' && model.length > 0 && !/\s|:\/\//.test(model)))
  console.log('OK ' + args[0] + ' • ' + list.length + ' models')
  return new Set(list)
}
try {
  for (const bad of [[], ['openai'], ['custom'], ['unlisted'], ['https://example.invalid/'], ['opencode-go', 'more']]) {
    query(bad, false)
  }
  for (const id of ['openrouter', 'commandcode', 'commandcode-chat', 'commandcode-messages']) query([id])
  for (const ids of [
    ['opencode-zen', 'opencode-gpt', 'opencode-claude', 'opencode-gemini'],
    ['opencode-go', 'opencode-go-gpt', 'opencode-go-messages', 'opencode-go-gemini']
  ]) {
    const [chat, responses, messages, google] = ids.map(id => query([id]))
    assert([...google].some(name => name.startsWith('gemini-')))
    assert([...responses].some(name => name.startsWith('gpt-')))
    assert([...messages].some(name => name.startsWith('claude-')))
    for (const list of [chat, responses, messages, google]) {
      assert(![...list].some(name => /-free$|^big-pickle$|embedding|transcrib|realtime/.test(name)))
    }
    assert.notDeepEqual(chat, responses)
  }
  console.log('PASS 12 public catalog selections • no key, prompt or profile')
} finally {
  if (dirname(home) === target && /^public-check-[a-zA-Z0-9]{6}$/.test(basename(home)))
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
}
