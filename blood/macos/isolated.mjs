// Profile tests create Keychain entries. Only exercise the temporary CI keychain.
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { checkDisposableKeychain } from './keychain-check.mjs'

const intel = process.env.CARTELINK_TEST_INTEL === '1'
if (process.platform !== 'darwin' || process.arch !== (intel ? 'x64' : 'arm64') ||
    process.env.RUNNER_ARCH !== (intel ? 'X64' : 'ARM64') ||
    process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    process.env.RUNNER_OS !== 'macOS' || process.env.CARTELINK_TEST_KEYCHAIN !== '1' ||
    !path.isAbsolute(process.env.RUNNER_TEMP ?? '')) {
  throw new Error('Use blood/macos/ci.sh on a temporary GitHub-hosted Mac with a disposable Keychain')
}

// CI environment flags alone do not prove which Keychain a native API uses.
// Check the actual default and the full search list before any credential I/O.
const temp = realpathSync(process.env.RUNNER_TEMP)
const profile = realpathSync(process.env.CARTELINK_HOME)
const clients = realpathSync(process.env.CARTELINK_CLIENT_HOME)
const folder = path.dirname(profile)
const expected = path.join(folder, 'test.keychain-db')
for (const dir of [folder, profile, clients]) {
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) {
    throw new Error('The CI profile and working folders must be private')
  }
}
const keychain = lstatSync(expected)
if (!keychain.isFile() || keychain.nlink !== 1 || keychain.uid !== process.getuid() ||
    process.env.CARTELINK_HOME !== profile || process.env.CARTELINK_CLIENT_HOME !== clients) {
  throw new Error('Invalid temporary Keychain or profile path')
}
function security(action) {
  return execFileSync('/usr/bin/security', [action, '-d', 'user'], { encoding: 'utf8', timeout: 15000 })
}
checkDisposableKeychain({ temp, profile, clients, expected,
  active: security('default-keychain'), search: security('list-keychains') })
