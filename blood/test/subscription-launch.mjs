// Compile an isolated copy with interactive windows replaced at the final
// system call and all subscription executables pinned to disposable fixtures.
// No conditional test behaviour is linked into the shipping applications.
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const folder = dirname(fileURLToPath(import.meta.url))
const target = resolve(folder, '../../target')
const [source, compiler, fixture] = process.argv.slice(2).map(p => resolve(p))
assert(source && compiler && fixture && process.platform === 'win32')
const work = await mkdtemp(join(target, 'subscription-launch-'))
try {
  const src = join(work, 'source')
  await mkdir(src)
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!entry.isFile() || (!entry.name.endsWith('.blood') && entry.name !== 'package.lock')) continue
    await copyFile(join(source, entry.name), join(src, entry.name))
  }
  const controls = join(folder, '../desktop/test')
  await copyFile(join(controls, 'journey_controls.blood'), join(src, 'journey_controls.blood'))
  await copyFile(join(controls, 'subscription_journey.blood'), join(src, 'main.blood'))
  const launcher = join(src, 'windows_subscriptions.blood')
  const original = await readFile(launcher, 'utf8')
  const one = 'cwd, env, true)'
  assert.equal(original.split(one).length, 2, 'The launch code changed. Review the no-window substitution.')
  const start = 'let app = app_prepare_terminal('
  assert.equal(original.split(start).length, 2)
  const restrict = [
    'let sandbox = platform_env("USERPROFILE")',
    'let marker = std.sys.Fs.read_regular_bounded_nofollow(app_join(sandbox, "fixture.txt"), 12) ?? return app_bad_args()',
    'let expected = subscription_binary_name(subscription_runner(kind, action))',
    'if (marker.to_str() ?? "") != "disposable" || !program.script.is_empty() ||',
    '    program.exe != app_join(app_join(sandbox, "Tools"), "$expected.exe") { return app_bad_args() }',
    start
  ].join('\n    ')
  await writeFile(launcher, original.replace(start, () => restrict).replace(one, 'cwd, env, false)'))
  const codexHost = join(src, 'windows_host.blood')
  const host = await readFile(codexHost, 'utf8')
  const needle = 'app_codex_environment(home), console)'
  assert.equal(host.split(needle).length, 2, 'The Codex test needs a hidden terminal')
  await writeFile(codexHost, host.replace(needle, 'app_codex_environment(home), false)'))
  const exe = join(work, 'subscription-no-console.exe')
  const options = { cwd: src, windowsHide: true, stdio: 'inherit' }
  execFileSync(compiler, ['check', '--frozen', '--offline'], options)
  execFileSync(compiler, ['build', '--dev', '--frozen', '--offline', '-o', exe], options)
  await writeFile(exe + '.guard', 'fixture-only')
  execFileSync(process.execPath, [join(folder, 'subscriptions.mjs'), exe, fixture, '--isolated-launch'], options)
} finally {
  if (dirname(work) === target && basename(work).startsWith('subscription-launch-')) {
    await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
