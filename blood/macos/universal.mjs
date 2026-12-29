// Transfer the exact Apple Silicon build to a separate Intel runner.
// No developer credentials, signing service or external metadata are used.
const assert = (await import('node:assert/strict')).default
const {createHash} = await import('node:crypto')
const {lstat, readFile, readdir} = await import('node:fs/promises')
const {resolve, join} = await import('node:path')
const {fileURLToPath} = await import('node:url')

const name = 'CarteLink-macOS-universal.zip'
const checksums = 'SHA256SUMS.txt'
export async function verifiedUniversal(folder, expected) {
  assert.match(expected || '', /^[0-9a-f]{64}$/, 'Missing the independent SHA-256 from the Apple Silicon build')
  assert((await lstat(folder)).isDirectory(), 'Expected an artifact directory')
  assert.deepEqual((await readdir(folder)).sort(), [name,checksums])
  async function load(file, max) {
    const path = join(folder,file)
    const s = await lstat(path)
    assert(s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= max, 'Invalid artifact entry ' + file)
    return readFile(path)
  }
  const lines = (await load(checksums,1024)).toString('utf8')
  assert.equal(lines, `${expected}  ${name}\n`, 'Unexpected checksum file')
  const archive = await load(name,256*1024*1024)
  assert.equal(createHash('sha256').update(archive).digest('hex'), expected, 'Unexpected archive contents')
  assert.equal(archive.readUInt32LE(0),0x04034b50,'Expected ZIP')
  return true
}

// The journey fixture travels separately and never appears in the review ZIP.
// Return the bytes checked here so the Intel runner need not reopen the input.
export async function verifiedIntelJourney(folder, expected) {
  assert.match(expected || '', /^[0-9a-f]{64}$/, 'Missing the independent journey checksum')
  assert((await lstat(folder)).isDirectory(), 'Expected a separate QA directory')
  assert.deepEqual(await readdir(folder), ['journey'])
  const file = join(folder, 'journey')
  const s = await lstat(file)
  assert(s.isFile() && s.nlink === 1 && s.size >= 32 && s.size <= 128*1024*1024, 'Invalid QA input')
  const bytes = await readFile(file)
  assert.equal(bytes.length, s.size)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, 'Unexpected QA executable')
  assert.equal(bytes.readUInt32LE(0), 0xfeedfacf, 'Expected one Mach-O 64 slice')
  assert.equal(bytes.readUInt32LE(4), 0x01000007, 'Expected x86_64')
  assert.equal(bytes.readUInt32LE(8) & 0x7fffffff, 3, 'Expected generic x86_64 with optional LIB64 flag')
  assert.equal(bytes.readUInt32LE(12), 2, 'Expected MH_EXECUTE')
  return bytes
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length,3)
  await verifiedUniversal(process.argv[2],process.env.CARTELINK_EXPECTED_UNIVERSAL)
  console.log('Verified the universal archive against the independent Apple Silicon job output')
}
