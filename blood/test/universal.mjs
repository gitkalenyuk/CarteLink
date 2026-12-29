// File transfer boundary only. The bytes are synthetic and never executed.
const assert = (await import('node:assert/strict')).default
const {createHash} = await import('node:crypto')
const {mkdtemp, mkdir, link, unlink, writeFile, rm} = await import('node:fs/promises')
const {join, dirname} = await import('node:path')
const {fileURLToPath} = await import('node:url')
const {verifiedUniversal} = await import('../macos/universal.mjs')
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
  console.log(`PASS universal transfer · ${rejected} rejected artifacts · synthetic input only`)
} finally {
  await rm(folder,{recursive:true,force:true})
}
