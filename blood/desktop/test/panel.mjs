// Launch only the offscreen test executable staged by render.ps1. The
// native fixture refuses to use an existing vault or a different home.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const program = realpathSync(process.argv[2])
const work = realpathSync(process.cwd())
assert.equal(process.platform, 'win32')
assert.match(basename(program), /^(?:screens|Panel-Test)\.exe$/i)
const dir = mkdtempSync(join(work,'fixture-'))
try {
  const panel = join(dir,'Panel-Test.exe')
  const home = join(dir,'WindowTest')
  copyFileSync(program,panel)
  const {SystemRoot, WINDIR, ComSpec} = process.env
  const result = spawnSync(panel,['--fixture'],{
    cwd: work, timeout: 90000, windowsHide: true, encoding: 'utf8',
    env:{
      SystemRoot, WINDIR, ComSpec, PATH: join(SystemRoot,'System32'),
      USERPROFILE:home, LOCALAPPDATA:home, APPDATA:home, HOME:home,
      TEMP:dir, TMP:dir, CARTELINK_HOME:home, CARTELINK_CLIENT_HOME:home
    }
  })
  assert.ifError(result.error)
  assert.equal(result.status,0,'Headless panel failed at step ' + result.status)
  console.log('PASS small panel • one click, review, stale approval, switch once and position • no visible windows')
} finally {
  assert.equal(dirname(resolve(dir)), work)
  assert.match(basename(dir),/^fixture-[a-zA-Z0-9_-]+$/)
  assert.equal(realpathSync(dir),dir)
  rmSync(dir,{recursive:true,force:true,maxRetries:4})
}
