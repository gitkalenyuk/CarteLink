import { strict as assert } from 'node:assert'
import { readFile, readdir, mkdtemp, writeFile, link, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { assets, distribution, verifiedAsset, filename, version, tag, releases, publicFile } from '../packaging/pages.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const arg = process.argv[2] || ''
assert.match(arg, /^target\/pages\/build-[a-zA-Z0-9_-]+\/site$/)
const output = path.join(root, arg)
const manifest = JSON.parse(await readFile(path.join(output, '../manifest.json'), 'utf8'))
assert.equal(manifest.version, version)
assert(manifest.tag === null || manifest.tag === tag)
const actual = []
for (const name of await readdir(output, { recursive: true, withFileTypes: true })) {
  assert(!name.isSymbolicLink())
  if (!name.isDirectory()) actual.push(path.relative(output, path.join(name.parentPath, name.name)).split(path.sep).join('/'))
}
assert.deepEqual(actual.sort(), [...assets].sort())
assert.deepEqual(Object.keys(manifest.files).sort(), actual)
for (const file of actual) {
  const bytes = await publicFile(output, file)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files[file])
  assert(!/\.(?:zip|exe|dll|log|env|dat|yaml|bak|pem|map)$/i.test(file))
}
const original = await readFile(path.join(root, 'docs/index.html'), 'utf8')
const delivered = await readFile(path.join(output, 'index.html'), 'utf8')
const publicZip = `${releases}/download/${tag}/${filename}`
if (manifest.tag === null) {
  assert.equal(delivered, original.replace(/\r\n/g, '\n'))
  assert(!delivered.includes(publicZip))
  assert.equal(manifest.zipSha256, null)
} else {
  assert.equal(delivered.split(publicZip).length, 3)
  assert.match(manifest.zipSha256, /^[0-9a-f]{64}$/)
}
const asset = { name: filename, state: 'uploaded', size: 12 * 1048576, digest: 'sha256:' + 'f'.repeat(64), browser_download_url: publicZip }
const release = { tag_name: tag, draft: false, published_at: '2026-01-01', html_url: `${releases}/tag/${tag}`, assets: [asset] }
const released = distribution(original, verifiedAsset(release))
assert(released.includes(tag) && released.includes('12,0 МБ'))
assert.equal(released.split(publicZip).length, 3)
const changed = [
  { draft: true }, { published_at: null }, { tag_name: 'v3.0.0' }, { html_url: 'https://example.invalid' },
  { assets: [] }, { assets: [asset, asset] },
  ...[{ state: 'starter' }, { size: 0 }, { digest: undefined }, { digest: 'sha256:wrong' },
    { browser_download_url: 'https://example.invalid/fixture.zip' }, { name: '../' + filename }]
    .map(properties => ({ assets: [{ ...asset, ...properties }] }))
]
for (const fixture of changed) assert.throws(() => verifiedAsset({ ...release, ...fixture }))
assert.throws(() => distribution('<html data-bundle></html>', asset))
const tmp = await mkdtemp(path.join(root, 'target/pages/hardlink-'))
try {
  await writeFile(path.join(tmp, 'private.dat'), 'untouched fixture')
  await link(path.join(tmp, 'private.dat'), path.join(tmp, 'index.html'))
  await assert.rejects(publicFile(tmp, 'index.html'), /Unexpected site asset/)
} finally {
  await rm(tmp, { recursive: true, force: true })
}
console.log(`PASS ${actual.length} public assets, ${changed.length} invalid releases, preview mode and hardlink isolation`)
