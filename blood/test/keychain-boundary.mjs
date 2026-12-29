// Static examples only. Do not query or change a developer's login Keychain.
import assert from 'node:assert/strict'
import { checkDisposableKeychain } from '../macos/keychain-check.mjs'

const temp = '/private/var/folders/ci/runner'
const scratch = temp + '/cartelink-keychain.aB9e13dQ'
const expected = scratch + '/test.keychain-db'
const normal = '   "' + expected + '"\n'
const notOurs = '    "/Users/worker/Library/Keychains/login.keychain-db"\n'
const ctx = { temp, profile: scratch + '/test-profile', clients: scratch + '/test-clients',
  expected, active: normal, search: normal }
checkDisposableKeychain(ctx)
checkDisposableKeychain({ ...ctx, active: expected, search: normal.replace('\n', '\r\n') })
const invalid = [
  { active: notOurs }, { search: notOurs }, { search: normal + notOurs }, { search: notOurs + normal },
  { search: normal + normal }, { search: '' }, { active: '' }, { active: normal + normal },
  { temp: '/' }, { temp: '/tmp' }, { clients: scratch + '/other' }, { expected: temp + '/test.keychain-db' },
  { profile: temp + '/cartelink-keychain.bad/test-profile' }, { profile: scratch + '/other/../test-profile' },
  { search: normal.replace('keychain-db', 'keychain-db.extra') }, { active: expected + '/..' },
  { active: 'not an absolute path' }, { search: 'unrecognised prefix' + normal }
]
for (const row of invalid) assert.throws(() => checkDisposableKeychain({ ...ctx, ...row }))
if (process.platform !== 'darwin') {
  await assert.rejects(import('../macos/isolated.mjs'), /temporary GitHub-hosted Mac/)
}
console.log('PASS disposable Keychain boundary, 2 accepted shapes and ' + invalid.length + ' rejected fixtures')
