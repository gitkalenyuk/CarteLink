// Compare canonical paths only. This module has no security tool or file
// access, so the complete isolation policy can be tested on Windows too.
import { posix as path } from 'node:path'

function paths(output) {
  return output.trim().split(/\r?\n/).map(line => {
    const quoted = line.trim()
    const value = /^"([^"]+)"$/.exec(quoted)?.[1] ?? quoted
    if (!value.startsWith('/') || value.includes('"') || value !== path.normalize(value)) {
      throw new Error('Unrecognised security utility output')
    }
    return value
  })
}

export function checkDisposableKeychain({ temp, profile, clients, expected, active, search }) {
  if (!temp.startsWith('/') || temp === '/' || path.normalize(temp) !== temp ||
      !/^cartelink-keychain\.[A-Za-z0-9]{8}\/test-profile$/.test(path.relative(temp, profile)) ||
      profile !== path.resolve(profile) || clients !== path.join(path.dirname(profile), 'test-clients') ||
      expected !== path.join(path.dirname(profile), 'test.keychain-db')) {
    throw new Error('Expected the disposable CarteLink CI profile and client home')
  }
  for (const list of [paths(active), paths(search)]) {
    if (list.length !== 1 || list[0] !== expected) {
      throw new Error('Only the disposable Keychain created by ci.sh may be selected')
    }
  }
}
