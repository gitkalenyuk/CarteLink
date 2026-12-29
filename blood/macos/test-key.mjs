// Ephemeral validation fixture. Nothing is imported from personal Keychain items.
import { generateKeyPairSync, sign } from 'node:crypto'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
writeFileSync(join(process.argv[2], 'fixture.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }),
  { mode: 0o600, flag: 'wx' })
console.log(sign('sha256', Buffer.from('CarteLink service verification'), privateKey).toString('base64url'))
