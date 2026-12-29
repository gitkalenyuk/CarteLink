// Real CLI and system vault, disposable configurations only. Configuration
// review, confirmation, reconnect and undo must not contact a model.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { assertProtectedBackup } from '../backup-vault.mjs'
import { inSandbox } from './harness.mjs'

const {values} = parseArgs({options:{cli:{type:'string'}}})

async function review({run, configs, trace}, ids) {
  const local = async (...args) => run(args)
  const reject = (...args) => run(args,{rejection:true})
  const get = (snapshot,id) => snapshot.clients.find(item => item.id === id)
  const shared = await local('pool-new','Team','drain',ids[0],ids[1])
  const group = shared.revision
  await local('grant-create',ids[1])
  const steps = []
  for (const kind of ['codex','opencode','opencode-v2']) {
    const codex = kind === 'codex'
    const v2 = kind === 'opencode-v2'
    const id = codex ? kind : 'opencode'
    const {file} = configs[id]
    const backup = file + '.cartelink.v2.bak'
    const read = () => readFile(file,'utf8')
    const original = v2 ? '{"providers":{},"agents":{},"model":"other/model"}\n' : configs[id].text
    const target = codex ? [ids[1]] : v2 ? [] : [group]
    const transient = 'test-extra-' + kind
    const write = async text => {
      assert(await realpath(file) === file && path.isAbsolute(file))
      const stat = await lstat(file)
      assert(stat.isFile() && stat.nlink === 1)
      await writeFile(file,text,{flag:'w',mode:0o600})
    }
    const connect = async (...route) => {
      const p = await local('preview',id,...route)
      const connected = get((await local('connect',id,p.revision,...route)).snapshot,id)
      assert(connected.connected && connected.backup && !connected.edited)
    }
    if (v2) await write(original)
    await connect(...target)
    const issued = await read()
    const old = await assertProtectedBackup(file)
    await reject('review-edits',id)
    const modified = codex
      ? issued + '[projects."test folder"]\r\ntrust_level = "trusted" # ' + transient + '\r\n'
      : issued.replace('{','{\r\n  // ' + transient + '\r\n  "plugin": ["extra"],')
    await write(modified)
    await reject('undo',id)
    await reject('preview',id)
    const check = await local('review-edits',id)
    assert(check.revision && !JSON.stringify(check).includes(transient) && !check.detail.includes('127.0.0.1'))
    assert(check.detail.includes(codex ? 'проєкти' : 'розширення'))
    const before = get(check.snapshot,id)
    assert(before.edited && before.backup && !before.connected)
    assert((await read())===modified && await assertProtectedBackup(file)===old)
    await reject('accept-edits',id)
    await reject('accept-edits',id,'stale')
    await reject('accept-edits',id,check.revision,'too-many')
    await write(modified.replace('cartelink-main','user-selection'))
    await reject('review-edits',id)
    await reject('accept-edits',id,check.revision)
    assert(await assertProtectedBackup(file)===old)
    const newest = modified.replace(transient,transient+'-new')
    await write(newest)
    await reject('accept-edits',id,check.revision)
    const ready = await local('review-edits',id)
    assert(ready.revision !== check.revision)
    assert((await read())===newest && await assertProtectedBackup(file)===old)
    const accepted = await local('accept-edits',id,ready.revision)
    assert(!JSON.stringify(accepted).includes(transient))
    const after = get(accepted.snapshot,id)
    assert(!after.edited && after.connected && after.backup)
    assert.equal(after.pool_id, codex || v2 ? '' : group)
    assert.equal(after.account_id, codex ? ids[1] : '')
    const marked = await assertProtectedBackup(file,2)
    assert(marked!==old && !marked.includes(transient) && (await read())===newest)
    if(process.platform === 'darwin') assert.equal((await lstat(backup)).mode & 0o7777,0o600)
    await reject('accept-edits',id,ready.revision)
    await reject('review-edits',id)
    // The next connection has a different local assignment. It must not
    // replace the first preimage or drop accepted user edits.
    await connect(...(v2 ? [group] : []))
    await assertProtectedBackup(file,2)
    const restored = get((await local('undo',id)).snapshot,id)
    assert(!restored.backup && !restored.connected && !restored.edited && !existsSync(backup))
    const result = await read()
    assert(!/cartelink-main|cl-(?:api-)?[0-9a-f]{64}|127\.0\.0\.1/i.test(result))
    assert(result.includes(transient+'-new'))
    if (codex) assert(result===original+'[projects."test folder"]\r\ntrust_level = "trusted" # '+transient+'-new\r\n')
    else {
      assert(result.includes('"plugin": ["extra"]'))
      assert(result.includes(v2 ? '"other/model"' : '"previous/model"'))
      assert(!result.includes('"cartelink"'))
      if (!v2) assert(result.includes('// Профіль'))
    }
    steps.push(kind)
  }
  assert.equal(trace.length,0)
  return {ok:true, steps, protectedUpdates:true, staleReviewsRefused:true, providerCalls:trace.length}
}
console.log(JSON.stringify(await inSandbox(values.cli,review)))
