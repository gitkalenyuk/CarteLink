// Run only under ci.sh on the isolated Intel runner after verifying the app.
import '../isolated.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFile, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifiedIntelJourney } from '../universal.mjs'

assert.equal(process.arch, 'x64')
assert.equal(process.env.CARTELINK_TEST_INTEL, '1')
assert.equal(process.argv.length, 2)
const out = fileURLToPath(new URL('../../../target/macos/', import.meta.url))
const input = await verifiedIntelJourney(join(out, 'qa-intel'), process.env.CARTELINK_EXPECTED_JOURNEY)
process.umask(0o077)
const scratch = await mkdtemp(join(out, 'render.'))
const file = join(scratch, 'journey')
await writeFile(file, input, { flag: 'wx', mode: 0o700 })
const tools = { cwd: scratch, timeout: 15000, encoding: 'utf8' }
assert.equal(execFileSync('/usr/bin/lipo', ['-archs', file], tools).trim(), 'x86_64')
execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R=identifier "ua.cartelink.blood.journey"', file], tools)
const runner = fileURLToPath(new URL('../../desktop/test/journey.mjs', import.meta.url))
execFileSync(process.execPath, [runner, file, '--outline'], {
  cwd: scratch, timeout: 180000, killSignal: 'SIGKILL', stdio: 'inherit'
})
const result = 'PASS. CPU layout on Intel, local connection, diagnostics, model and exact undo for Codex and OpenCode.'
console.log('::notice title=CarteLink macOS headless UI::' + result)
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,
  '\n**macOS headless UI** — ' + result + '\n')
