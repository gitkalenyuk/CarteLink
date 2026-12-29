// Static inspection only. No target code, compiler from the SDK or Apple
// frameworks are executed. The optional ld64 pass must reject the bare objects.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync } from 'node:fs'
import { devNull } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const args = ['objects', 'sdk', 'ir', 'package', 'packages', 'lld']
const { values } = parseArgs({ options: Object.fromEntries(args.map(key => [key, { type: 'string' }])) })
assert(values.objects && values.sdk, 'Supply --objects <cross-*/objects> and --sdk <Blood macOS arm64 .tar.gz>')
const objects = path.resolve(values.objects)
const sdk = path.resolve(values.sdk)
const ir = path.resolve(values.ir || path.join(objects, '../src/apple.ir'))
const manifest = path.resolve(values.package || fileURLToPath(new URL('./package.blood', import.meta.url)))
const utf8 = file => readFileSync(file, 'utf8')
const sorted = set => [...set].sort()
const minus = (all, known) => sorted(all).filter(name => !known.has(name))
const sha = createHash('sha256')
for await (const chunk of createReadStream(sdk)) sha.update(chunk)
assert.equal(sha.digest('hex'), 'd057a989731a975d68da322a5cee546b72dff5a0553ae9a7df0bf3cdbe2bf028',
  'Expected the original Blood 0.0.26 macOS arm64 archive')

// nlist_64. Private externs are still visible between the objects of this image.
// Multiple weak definitions can coalesce. Two strong definitions are an error.
function symbols(arch = 'arm64') {
  const definitions = new Map(), references = new Set(), publicNames = new Set()
  let weakDuplicates = 0
  function scan(b, file, executable = false) {
    const u32 = at => b.readUInt32LE(at)
    const string = (at, limit) => {
      const end = b.indexOf(0, at)
      assert(at < limit && end >= at && end < limit, 'Bad string in ' + file)
      return b.toString('utf8', at, end)
    }
    const intel = arch === 'x86_64'
    assert(u32(0) === 0xfeedfacf && u32(4) === (intel ? 0x01000007 : 0x0100000c) && u32(8) === (intel ? 3 : 0) &&
      u32(12) === (executable ? 2 : 1), 'Expected thin ' + arch + ' Mach-O in ' + file)
    let at = 32, table, mac = false
    const libs = ['']
    const limit = at + u32(20)
    assert(limit <= b.length, 'Truncated load commands in ' + file)
    for (let i = 0; i < u32(16); i++) {
      const command = u32(at), size = u32(at + 4)
      assert(size >= 8 && at + size <= limit, 'Malformed command in ' + file)
      if (command === 2) { // LC_SYMTAB
        assert(size >= 24 && !table)
        table = { start: u32(at + 8), count: u32(at + 12), strings: u32(at + 16), size: u32(at + 20) }
      } else if (command === 0x32) { // LC_BUILD_VERSION
        mac = size >= 24 && u32(at + 8) === 1 && u32(at + 12) === 0x000f0000
      } else if ([0xc, 0x80000018, 0x8000001f, 0x80000023, 0x20].includes(command)) {
        libs.push(string(at + u32(at + 8), at + size))
      }
      at += size
    }
    assert(at === limit && mac && table, 'Expected a macOS 15.0 deployment target and symbol table in ' + file)
    const { start, count, strings, size } = table
    assert(start + count * 16 <= b.length && strings + size <= b.length, 'Invalid table in ' + file)
    for (let i = 0; i < count; i++) {
      const p = start + i * 16, type = b[p + 4], desc = b.readUInt16LE(p + 6)
      if (type & 0xe0 || !(type & 1)) continue // STAB or not external
      const name = string(strings + u32(p), strings + size)
      const kind = type & 0x0e
      if (kind === 0) {
        assert.equal(b.readBigUInt64LE(p + 8), 0n, 'Unexpected common symbol ' + name)
        if (!executable || libs[desc >>> 8] === '/usr/lib/libSystem.B.dylib') references.add(name)
      } else {
        assert(kind === 0x0e || kind === 2, 'Unexpected symbol kind for ' + name)
        if (!(type & 0x10)) publicNames.add(name)
        const weak = !!(desc & 0x80)
        const other = definitions.get(name)
        if (other) {
          assert(weak || other.weak, 'Duplicate ' + name + ' in ' + other.file + ' and ' + file)
          weakDuplicates++
        }
        if (!other || !weak) definitions.set(name, { weak, file })
      }
    }
  }
  return { scan, definitions, references, publicNames, coalesced: () => weakDuplicates }
}

const inputs = readdirSync(objects).filter(name => name.endsWith('.o')).sort()
const inventory = utf8(path.join(ir, 'MANIFEST.txt'))
const target = inventory.match(/^target: (aarch64|x86_64)-apple-darwin\r?$/m)?.[1]
assert(target, 'Unexpected IR target')
const arch = target === 'x86_64' ? 'x86_64' : 'arm64'
const app = symbols(arch)
const shards = [...inventory.matchAll(/^(\d+-[\w-]+)\.ll (\d+) [0-9a-f]{64}\r?$/gm)]
assert(shards.length && shards.some(([, stem]) => stem.includes('shard_std_')), 'Missing Blood IR shards')
assert.deepEqual(inputs, shards.map(([, stem]) => stem + '.o').sort(), 'Object list differs from the IR manifest')
for (const name of inputs) app.scan(readFileSync(path.join(objects, name)), name)
for (const name of ['_main', '_cartelink_curl_header', '_cartelink_curl_write', '_blood_ui_live_relayout_cb']) {
  assert(app.publicNames.has(name), 'Missing public entry ' + name)
}
const external = minus(app.references, app.definitions)
const internal = app.references.size - external.length
assert(internal > 0, 'No internal references found')

// Read only the pinned archive's binaries and static libraries into memory.
// The compiler import table establishes which names *it* obtains from libSystem.
// The pinned SDK is arm64. For Intel those names are a static comparison
// only. They never serve as link inputs or prove x86_64 ABI compatibility.
const tarTool = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar'
const tar = (...args) => execFileSync(tarTool, args, { windowsHide: true, maxBuffer: 96 * 1024 * 1024 })
const entry = member => tar('-xOf', sdk, member)
const system = new Set()
for (const name of ['blood', 'blood-dev']) {
  const tool = symbols()
  tool.scan(entry(name), name, true)
  for (const ref of tool.references) system.add(ref)
}
const archives = tar('-tf', sdk).toString().split(/\r?\n/).filter(member =>
  /^std-store\/k2-std\/\w+\/std-archive\/arm64-apple-macosx15\.0\/\w+\/libblood_std-[0-9a-f]+\.a$/.test(member))
assert.equal(archives.length, 3, 'Unexpected standard library inventory')
const standardLibraries = archives.map(member => {
  const lib = symbols()
  const b = entry(member)
  assert.equal(b.toString('ascii', 0, 8), '!<arch>\n')
  let count = 0
  for (let at = 8; at < b.length;) {
    const header = b.toString('ascii', at, at + 60)
    assert(header.startsWith('#1/') && header.endsWith(String.fromCharCode(96, 10)), 'Expected BSD archive')
    const skip = Number(header.slice(3, 16)), size = Number(header.slice(48, 58))
    at += 60
    assert(skip > 0 && skip <= size && at + size <= b.length, 'Malformed archive member')
    const name = b.toString('utf8', at, at + skip).replaceAll('\0', '')
    if (name.endsWith('.o')) {
      lib.scan(b.subarray(at + skip, at + size), name)
      count++
    } else assert(name.startsWith('__.SYMDEF'), 'Unexpected library member ' + name)
    at += size + (size % 2)
  }
  const overlap = [...lib.definitions.keys()].filter(name => app.definitions.has(name)).length
  assert(count && overlap, 'No overlap with the standard library')
  // An IR build already contains its own std shards. Do not mix the three
  // alternative prebuilt standard libraries into the application objects.
  assert.deepEqual(external.filter(name => lib.definitions.has(name)), [], 'An external still needs a std archive')
  return { archive: path.basename(member).slice(13, 21), objects: count, definitions: lib.definitions.size, overlap }
})

// The cross build copies the UI packages' native sources, not compiled
// Objective-C. Match C definitions (not header declarations) to the IR ABI.
const ui = new Set(external.filter(name => name.startsWith('_blood_ui_')).map(name => name.slice(1)))
const declared = new Map(), provided = new Map()
const nativeFiles = new Map()
const textOf = (name, bytes) => {
  const b = readFileSync(path.join(ir, name))
  assert.equal(b.length, Number(bytes), 'Manifest length mismatch for ' + name)
  return b.toString('utf8')
}
for (const [, stem, bytes] of shards) {
  const text = textOf(stem + '.ll', bytes)
  for (const [, result, name, args] of text.matchAll(/^declare (\w+) @(blood_ui_\w+)\(([^)]*)\)/gm)) {
    const signature = result + '(' + args + ')'
    if (declared.has(name)) assert.equal(signature, declared.get(name), 'Conflicting declarations for ' + name)
    declared.set(name, signature)
  }
}
function abi(c) {
  const type = c.trim().split(/\s+/)[0]
  if (c.includes('*') || type === 'UiLiveEventFn') return 'ptr'
  if (type === 'void' || type === 'float') return type
  if (/^u?int(32|64)_t$/.test(type)) return 'i' + type.match(/\d+/)[0]
  assert.fail('Unreviewed native UI type ' + type)
}
for (const [, name, bytes] of inventory.matchAll(/^native-src: (native\/p\d+\/[\w/]+\.[mc]) (\d+) [0-9a-f]{64}\r?$/gm)) {
  const text = textOf(name, bytes)
  const relative = name.split('/').slice(2).join('/')
  assert(!nativeFiles.has(relative), 'Duplicate native path ' + relative)
  nativeFiles.set(relative, name)
  const clean = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ')
  for (const [, result, fn, args] of clean.matchAll(/^(\w+)\s+(blood_ui_\w+)\s*\(([^;{}()]*)\)\s*\{/gm)) {
    if (!ui.has(fn)) continue
    const params = args.trim() === 'void' || !args.trim() ? [] : args.split(',').map(abi)
    assert(!provided.has(fn), 'Multiple native definitions for ' + fn)
    provided.set(fn, abi(result) + '(' + params.join(', ') + ')')
  }
}
assert(ui.size && nativeFiles.size, 'Missing native UI dependencies')
for (const fn of ui) {
  assert(provided.has(fn) && declared.has(fn), 'Missing ABI definition or declaration for ' + fn)
  assert.equal(declared.get(fn), provided.get(fn), 'Incompatible native UI signature for ' + fn)
}

const link = text => {
  const mac = text.match(/\bmacos:\s*Link\s*\{([^}]*)\}/)?.[1]
  assert(mac, 'Missing macOS link settings')
  const array = key => {
    const list = mac.match(new RegExp('\\b' + key + ':\\s*\\[([^\\]]*)\\]'))?.[1] || ''
    return new Set([...list.matchAll(/"([^"]+)"/g)].map(match => match[1]))
  }
  return { frameworks: array('frameworks'), libs: array('libs'), sources: array('c_sources') }
}
const product = link(utf8(manifest))
const staged = link(utf8(path.join(ir, '../package.blood')))
const addedFlags = [...minus(product.libs, staged.libs), ...minus(product.frameworks, staged.frameworks)]
const missingFlags = [...minus(staged.libs, product.libs), ...minus(staged.frameworks, product.frameworks)]
assert.deepEqual(missingFlags, [], 'Staged link flags removed from the selected package')
for (const name of ['CoreFoundation', 'Foundation', 'Security', 'AppKit']) {
  assert(product.frameworks.has(name), 'Missing framework ' + name)
}
for (const name of ['curl', 'objc']) assert(product.libs.has(name), 'Missing explicit -l' + name)

const dependencies = new Set()
if (values.packages) {
  const lock = utf8(path.join(ir, '../package.lock'))
  const sources = new Set()
  for (const name of ['ui', 'ui.desktop']) {
    const key = lock.split('name: "' + name + '"')[1]?.split('}')[0]?.match(/hash:\s*"blake3:([0-9a-f]{64})"/)?.[1]
    assert(key, 'Missing lock entry for ' + name)
    const pkg = path.join(values.packages, key)
    const settings = link(utf8(path.join(pkg, 'package.blood')))
    for (const framework of settings.frameworks) dependencies.add(framework)
    for (const file of settings.sources) {
      assert(nativeFiles.has(file), 'Missing staged UI source ' + file)
      assert(readFileSync(path.join(pkg, file)).equals(readFileSync(path.join(ir, nativeFiles.get(file)))),
        'Staged source differs from the cached UI package for ' + file)
      sources.add(file)
    }
  }
  assert.deepEqual(minus(nativeFiles.keys(), sources), [], 'Unexpected staged sources')
  for (const framework of ['AppKit', 'Metal', 'QuartzCore', 'CoreText', 'CoreGraphics', 'ImageIO',
    'UniformTypeIdentifiers', 'Carbon', 'CoreVideo', 'IOSurface', 'Foundation', 'Security', 'UserNotifications']) {
    assert(dependencies.has(framework), 'Missing UI dependency framework ' + framework)
  }
}

// Exact names, not prefixes. An unknown reference must be reviewed instead
// of being mistaken for a system function. Only the libSystem intersection
// above is independently observed in the two official Blood executables.
const expected = {
  libSystem: '__Unwind_Resume _getsockname _printf _putchar _recv _shutdown _strnlen _time _umask',
  linker: '___dso_handle',
  objc: '_OBJC_EHTYPE_id ___objc_personality_v0 _objc_autoreleasePoolPop _objc_autoreleasePoolPush ' +
    '_objc_begin_catch _objc_end_catch _objc_msgSend _objc_release _objc_retain',
  AppKit: '_OBJC_CLASS_$_NSPasteboard',
  CoreFoundation: '_CFBundleCopyResourcesDirectoryURL _CFBundleGetMainBundle _CFDataCreate _CFDataGetBytePtr ' +
    '_CFDataGetLength _CFDictionaryCreate _CFEqual _CFNumberCreate _CFPreferencesCopyAppValue ' +
    '_CFPreferencesGetAppBooleanValue _CFRelease _CFStringCreateWithBytes _CFURLGetFileSystemRepresentation',
  Security: '_SecItemAdd _SecKeyCopyExternalRepresentation _SecKeyCopyPublicKey _SecKeyCreateDecryptedData ' +
    '_SecKeyCreateEncryptedData _SecKeyCreateRandomKey _SecKeyCreateSignature _SecKeyCreateWithData _SecKeyGetBlockSize',
  curl: '_curl_easy_cleanup _curl_easy_init _curl_easy_pause _curl_easy_setopt _curl_global_cleanup _curl_global_init ' +
    '_curl_multi_add_handle _curl_multi_cleanup _curl_multi_info_read _curl_multi_init _curl_multi_perform ' +
    '_curl_multi_poll _curl_multi_remove_handle _curl_slist_append _curl_slist_free_all'
}
if (arch === 'x86_64') {
  expected.libSystem += ' ___bzero _fstat$INODE64 _fstatat$INODE64 _lstat$INODE64'
  expected.compilerRT = '___extendhfsf2 ___truncsfhf2'
}
const origins = new Map()
for (const [label, names] of Object.entries(expected)) for (const name of names.split(' ')) origins.set(name, label)
for (const name of system) origins.set(name, 'libSystemInBloodSDK')
for (const name of ui) origins.set('_' + name, 'uiSources')
assert.deepEqual(minus(external, origins), [], 'Unclassified external symbols')
const totals = {}
for (const name of external) {
  const label = origins.get(name)
  totals[label] = (totals[label] || 0) + 1
}

// Strict negative control. No dynamic_lookup, substitute libraries, SDK or
// fabricated definitions. Independent ld64 diagnostics must match exactly.
let strictUndefined = null
if (values.lld) {
  const cmd = ['-flavor', 'darwin', '--error-limit=0', '--no-color-diagnostics',
    '-arch', arch, '-platform_version', 'macos', '15.0', '15.0', '-o', devNull, ...inputs]
  const child = spawnSync(path.resolve(values.lld), cmd, {
    cwd: objects, windowsHide: true, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024
  })
  if (child.error) throw child.error
  assert.equal(child.status, 1, 'Expected ld64 to reject the objects without system libraries')
  const reported = new Set()
  for (const line of child.stderr.split(/\r?\n/)) {
    if (!/:\s*(error|warning):/.test(line)) continue
    const name = line.match(/: error: undefined symbol: (\S+)$/)?.[1]
    assert(name, 'Unexpected linker diagnostic ' + line)
    reported.add(name)
  }
  assert.deepEqual(sorted(reported), external.filter(name => origins.get(name) !== 'linker'),
    'ld64 diagnostic set differs from the static symbol table')
  strictUndefined = reported.size
}

console.log(JSON.stringify({
  ok: true, audit: 'macOS 15 ' + arch + ' objects', sdkComparison: 'arm64', linked: false, executed: false,
  objects: inputs.length, definitions: app.definitions.size, coalesced: app.coalesced(),
  references: app.references.size, internal, external: external.length, origins: totals,
  standardLibraries, nativeSources: nativeFiles.size, uiSignatures: ui.size,
  frameworks: sorted(product.frameworks), libraries: sorted(product.libs),
  additionalFlagsSinceStaging: addedFlags,
  cachedDependencyFrameworks: values.packages ? sorted(dependencies) : null,
  strictUndefined
}, null, 2))
