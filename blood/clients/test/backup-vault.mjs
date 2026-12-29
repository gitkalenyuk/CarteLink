// Synthetic profiles only. The envelope check supports both system vaults.
// DPAPI-specific scenarios below that check run only in the Windows suite.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { link, lstat, readFile, realpath, truncate, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

const header = 'CarteLink Windows DPAPI v1\n'
export const priorSecret = 'synthetic-old-config-credential'

export async function assertProtectedBackup(config,version = 1) {
  const contents = await readFile(config + '.cartelink.v2.bak', 'utf8')
  const platform = process.platform === 'darwin' ? 'CarteLink macOS Vault v1\n' : header
  assert(version === 1 || version === 2)
  const prefix = platform.replace('v1\n','v'+version+'\n')
  assert(contents.startsWith(prefix), 'Expected a platform-protected journal')
  assert(!contents.includes(priorSecret) && !contents.includes('"original"'), 'Unsealed credentials in backup')
  const body = contents.slice(prefix.length)
  assert(body && Buffer.from(body, 'base64').toString('base64') === body, 'Noncanonical journal encoding')
  return body
}

// Reprotect exactly the same synthetic payload with additional entropy that
// the app does not have. Only ciphertext crosses this process boundary.
const rewrap = String.raw`
$ErrorActionPreference = 'Stop'
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$blob = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$data = [Security.Cryptography.ProtectedData]::Unprotect($blob, $null, $scope)
try {
    $payload = [Text.Encoding]::UTF8.GetString($data) | ConvertFrom-Json
    if ($payload.version -cne 'CarteLink/ClientBackup/DPAPI/1' -or
        $payload.id -cne 'codex' -or $payload.original.text -cnotmatch 'synthetic-old-config-credential') {
        throw 'Unexpected test journal'
    }
    $extra = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
    $foreign = [Security.Cryptography.ProtectedData]::Protect($data, $extra, $scope)
    $valid = [Security.Cryptography.ProtectedData]::Protect($data, $null, $scope)
    [Console]::Out.WriteLine([Convert]::ToBase64String($foreign))
    [Console]::Out.WriteLine([Convert]::ToBase64String($valid))
} finally {
    [Array]::Clear($data, 0, $data.Length)
}
`

export async function exerciseBackupVault({ home, session, env, command }) {
  const config = path.join(home, '.codex/config.toml')
  const backup = config + '.cartelink.v2.bak'
  const root = await realpath(session)
  assert(path.basename(root).startsWith('round-') && path.basename(path.dirname(root)) === 'clients-dev')
  for (const file of [config, backup]) {
    const stat = await lstat(file)
    assert(stat.isFile() && stat.nlink === 1)
    assert.strictEqual(await realpath(file), path.join(root, 'home/.codex', path.basename(file)))
  }
  const current = await readFile(config, 'utf8')
  const token = current.match(/experimental_bearer_token\s*=\s*["']([^"']+)["']/)?.[1]
  assert(token && token.length > 10, 'Expected a temporary local client key')
  const body = await assertProtectedBackup(config)
  assert(!body.includes(token), 'Local token in unsealed backup')
  const child = spawnSync('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', rewrap], {
    cwd: session, env, windowsHide: true, input: body, encoding: 'utf8', timeout: 15000
  })
  assert(child.status === 0, 'Windows DPAPI fixture failed. PowerShell 7.2+ is required.')
  const [foreign, fresh] = child.stdout.trim().split(/\r?\n/)
  assert([foreign, fresh].every(value => value && value !== body && /^[A-Za-z0-9+/]+=*$/.test(value)))
  const tampered = Buffer.from(body, 'base64')
  tampered[tampered.length - 1] ^= 1
  const preview = await command(['preview', 'codex'])
  const checkConfig = async () => assert(await readFile(config, 'utf8') === current, 'Unexpected config mutation')
  const inspect = async (valid, error) => {
    const state = await command(['state'])
    const client = state.snapshot.clients.find(c => c.id === 'codex')
    assert(client && client.connected === valid && client.backup === valid, 'Unexpected backup status')
    assert(Boolean(client.error) === error, 'Unexpected backup diagnostic')
    assert(!JSON.stringify(state).includes(token), 'Local token in backup status')
  }
  const reject = async args => {
    const result = await command(args, { rejection: true })
    const output = JSON.stringify(result)
    assert(!output.includes(token) && !output.includes(priorSecret), 'CLI error included a credential')
    await checkConfig()
  }
  try {
    await inspect(true, false)
    const second = path.join(session, 'second.bak')
    await link(backup, second)
    try {
      await reject(['preview', 'codex'])
      await reject(['undo', 'codex'])
      assert(await readFile(second, 'utf8') === header + body)
    } finally { await unlink(second) }
    await truncate(backup, 22369652)
    await reject(['preview', 'codex'])
    await reject(['undo', 'codex'])
    assert((await lstat(backup)).size === 22369652)
    await unlink(backup)
    await reject(['undo', 'codex'])
    await inspect(false, false)
    assert(!existsSync(backup), 'Undo created a missing backup')
    for (const bad of [header + foreign, header + tampered.toString('base64'), header + '!', '{"version":"CarteLink/2"}']) {
      await writeFile(backup, bad)
      await reject(['preview', 'codex'])
      await reject(['undo', 'codex'])
      await inspect(false, true)
      assert(await readFile(backup, 'utf8') === bad, 'Broken backup was overwritten')
    }
    // A replacement between preview and connect invalidates the revision
    // even if the new DPAPI blob contains exactly the same plaintext.
    await writeFile(backup, header + fresh)
    await command(['preview', 'codex'])
    await reject(['connect', 'codex', preview.revision])
    assert(await readFile(backup, 'utf8') === header + fresh)
  } finally {
    await writeFile(backup, header + body)
  }
  await checkConfig()
  await inspect(true, false)
  console.log(JSON.stringify({ backup: 'DPAPI CurrentUser', missing: 'refused', wrongEntropy: 'refused',
    damaged: 'refused', plaintext: 'refused', hardlink: 'refused', oversize: 'refused',
    replacedAfterPreview: 'refused', configUntouched: true, metadataChecked: true }))
}
