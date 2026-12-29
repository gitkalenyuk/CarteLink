// File transfer boundary only. The bytes are synthetic and never executed.
const assert = (await import('node:assert/strict')).default
const {createHash} = await import('node:crypto')
const {mkdtemp, mkdir, link, unlink, writeFile, rm} = await import('node:fs/promises')
const {join, dirname} = await import('node:path')
const {fileURLToPath} = await import('node:url')
const {verifiedUniversal, verifiedIntelJourney} = await import('../macos/universal.mjs')
const target = join(dirname(fileURLToPath(import.meta.url)),'../../target')
await mkdir(target,{recursive:true})
const folder = await mkdtemp(join(target,'universal-proof-'))
const name = 'CarteLink-macOS-universal.zip'
const zip = join(folder,name)
const sums = join(folder,'SHA256SUMS.txt')
const original = Buffer.from('PK\x03\x04Archive transfer test')
const digest = data => createHash('sha256').update(data).digest('hex')
const sha = digest(original)
const line = `${sha}  ${name}\n`
let rejected = 0

try {
  function receive(hash) { return verifiedUniversal(folder,hash) }
  async function refuse(hash = sha) {
    await assert.rejects(receive(hash))
    rejected++
  }
  await refuse()
  await writeFile(zip,original)
  await writeFile(sums,line)
  assert(await receive(sha))
  for (const hash of ['',sha.toUpperCase(),sha.slice(2),'e'.repeat(64)]) await refuse(hash)
  for (const file of [line.replace('  ',' '),line.replace('universal','arm64'),line + line,line.replace('CarteLink','../CarteLink')]) {
    await writeFile(sums,file)
    await refuse()
  }
  const fake = Buffer.from('Different content')
  await writeFile(zip,fake)
  await writeFile(sums,line)
  await refuse()
  await writeFile(sums,`${digest(fake)}  ${name}\n`)
  await refuse()
  await refuse(digest(fake))
  await writeFile(zip,original)
  await writeFile(sums,line)
  const extra = join(folder,'unrelated.txt')
  await writeFile(extra,'Extra artifact')
  await refuse()
  await unlink(extra)
  const sibling = folder + '-duplicate'
  await link(zip,sibling)
  try { await refuse() } finally { await unlink(sibling) }
  assert(await receive(sha))

  const tests = join(folder, 'qa-intel')
  const file = join(tests, 'journey')
  const header = Buffer.alloc(32)
  header.writeUInt32LE(0xfeedfacf, 0)
  header.writeUInt32LE(0x01000007, 4)
  header.writeUInt32LE(3, 8)
  header.writeUInt32LE(2, 12)
  const expected = digest(header)
  const deny = async checksum => {
    await assert.rejects(verifiedIntelJourney(tests, checksum))
    rejected++
  }
  await mkdir(tests)
  await refuse()
  await deny(expected)
  await writeFile(file, header)
  assert.deepEqual(await verifiedIntelJourney(tests, expected), header)
  await deny(undefined)
  await deny('0'.repeat(64))
  const lib64 = Buffer.from(header)
  lib64.writeUInt32LE(0x80000003, 8)
  await writeFile(file, lib64)
  assert.deepEqual(await verifiedIntelJourney(tests, digest(lib64)), lib64)
  for (const [offset, value] of [[0, 0xcafebabe], [4, 0x0100000c], [8, 8], [8, 0x01000003], [12, 1]]) {
    const changed = Buffer.from(header)
    changed.writeUInt32LE(value, offset)
    await writeFile(file, changed)
    await deny(digest(changed))
  }
  await writeFile(file, header.subarray(0, 16))
  await deny(digest(header.subarray(0, 16)))
  await writeFile(file, header)
  await writeFile(join(tests, 'unexpected'), 'test')
  await deny(expected)
  await unlink(join(tests, 'unexpected'))
  await link(file, sibling)
  try { await deny(expected) } finally { await unlink(sibling) }
  assert.deepEqual(await verifiedIntelJourney(tests, expected), header)

  console.log(`PASS universal transfer · ${rejected} rejected artifacts · synthetic input only`)
} finally {
  await rm(folder,{recursive:true,force:true})
}
