import { strict as assert } from 'node:assert'
import { readFile, readdir, mkdtemp, writeFile, link, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { assets, distribution, verifiedAsset, filename, macFilename, universalFilename, sourceFilename, version, tag, releases, publicFile } from '../packaging/pages.mjs'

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
const publicMac = `${releases}/download/${tag}/${macFilename}`
const universalMac = `${releases}/download/${tag}/${universalFilename}`
const sourceZip = `${releases}/download/${tag}/${sourceFilename}`
const repo = 'https://github.com/gitkalenyuk/CarteLink'
const fallback = `${repo}/archive/refs/tags/${tag}.zip`
const old = `${repo}/releases/download/v3.0.0-mac`
function archives(html, source) {
  const expected = new Map([
    ['windows', `${old}/CarteLink-3.0.0-windows.exe`], ['universal', `${old}/CarteLink-3.0.0.dmg`],
    ['arm64', `${old}/CarteLink-3.0.0-apple-silicon.dmg`], ['intel', `${old}/CarteLink-3.0.0-intel.dmg`],
    ['tag', `${repo}/archive/refs/tags/v3.0.0-mac.zip`], ['snapshot', `${old}/CarteLink-v3-7e51465-git.zip`]
  ])
  const links = [...html.matchAll(/data-previous="([^"]+)" href="([^"]+)"/g)]
  assert.equal(links.length, expected.size)
  assert.deepEqual(new Map(links.map(([,kind,href]) => [kind, href])), expected)
  assert(html.includes(`href="${repo}/releases/tag/v3.0.0-mac"`))
  assert(html.includes(`data-v4-source href="${source}"`))
  assert.equal(html.match(/ data-v4-source /g)?.length, 1)
  assert.match(html,/CarteLink 4\.0 · Альфа/)
}
assert.equal(sourceFilename, `CarteLink-Blood-source-${tag}.zip`)
archives(original, sourceZip)
if (manifest.sourceZipSha256 !== null) {
  assert.equal(manifest.tag, tag)
  assert.match(manifest.sourceZipSha256, /^[0-9a-f]{64}$/)
}
archives(delivered, manifest.tag && !manifest.sourceZipSha256 ? fallback : sourceZip)
if (manifest.macZipSha256 === null) {
  assert.equal(manifest.macZipName,null)
  assert(delivered.includes('id="mac-build"') && !delivered.includes(publicMac) && !delivered.includes(universalMac))
} else {
  assert.equal(manifest.tag, tag)
  assert.match(manifest.macZipSha256, /^[0-9a-f]{64}$/)
  assert([macFilename,universalFilename].includes(manifest.macZipName))
  assert(delivered.includes(manifest.macZipSha256))
  assert.equal(delivered.includes(publicMac),manifest.macZipName===macFilename)
  assert.equal(delivered.includes(universalMac),manifest.macZipName===universalFilename)
}
if (manifest.zipSha256) assert(delivered.includes(manifest.zipSha256))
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
archives(released, fallback)
assert(released.includes(tag) && released.includes('12,0 МБ'))
assert.equal(released.split(publicZip).length, 3)
assert(released.includes('id="mac-build"') && !released.includes(publicMac))
assert(released.includes(asset.digest.slice(7)))
const mac = {name:macFilename, state:'uploaded', size:9 * 1048576,
  digest:'sha256:' + 'b'.repeat(64), browser_download_url:publicMac}
const both = distribution(original, verifiedAsset({...release, assets:[mac, asset]}))
assert(both.includes('9,0 МБ') && both.includes(mac.digest.slice(7)))
assert(both.includes('Завантажити для Mac') && !both.includes('Публічної збірки') && !both.includes('mac-build'))
assert.equal(both.split(publicZip).length, 3)
assert.equal(both.split(publicMac).length, 2)
const universal = {name:universalFilename, state:'uploaded', size:18 * 1048576,
  digest:'sha256:' + 'c'.repeat(64), browser_download_url:universalMac}
const code = {...asset, name:sourceFilename,digest:'sha256:'+'a'.repeat(64), browser_download_url:sourceZip}
for(const batch of [[asset,universal],[asset,mac,universal,code]]) {
  const full = distribution(original,verifiedAsset({...release,assets:batch}))
  archives(full,batch.includes(code) ? sourceZip : fallback)
  assert(full.includes('aria-describedby="mac-signing"') && full.includes('не має підпису розробника (Developer ID)'))
  assert(full.includes('<div id="for-macos">'), 'The published Mac ZIP is also available without JavaScript')
  assert.equal(full.split(universalMac).length,2)
  assert(!full.includes(publicMac) && !full.includes(mac.digest.slice(7)))
  assert(full.includes('Apple Silicon або Intel') && full.includes('18,0 МБ') && full.includes(universal.digest.slice(7)))
}
const changed = [
  { draft: true }, { published_at: null }, { tag_name: 'v3.0.0' }, { html_url: 'https://example.invalid' },
  { assets: [] }, { assets: [asset, asset] }, { assets: [asset, mac, mac] }, { assets: [mac] },
  { assets:[asset,universal,universal] },
  { assets:[asset,code,code] },
  ...[{state:'starter'}, {size:0}, {digest:undefined}, {digest:asset.digest}, {browser_download_url:publicZip},
    {browser_download_url:`${old}/CarteLink-v3-7e51465-git.zip`}]
    .map(p => ({assets:[asset,{...code,...p}]})),
  ...[{state:'starter'}, {size:0}, {digest:undefined}, {digest:mac.digest}, {browser_download_url:publicMac}]
    .map(p => ({assets:[asset,mac,{...universal,...p}]})),
  ...[{state:'starter'}, {size:0}, {digest:undefined}, {digest:asset.digest}, {browser_download_url:publicZip},
    {browser_download_url:'https://example.invalid/' + macFilename}].map(p => ({assets:[asset,{...mac,...p}]})),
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
