// The site may contain public resources only. Do not copy target/site or a whole working tree.
import { readFile, lstat, writeFile, mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const repo = 'gitkalenyuk/CarteLink'
const filename = 'CarteLink-Windows-x64.zip'
const macFilename = 'CarteLink-macOS-arm64.zip'
const universalFilename = 'CarteLink-macOS-universal.zip'
const releases = `https://github.com/${repo}/releases`
const manifest = await readFile(path.join(root, 'blood/package.blood'), 'utf8')
const version = manifest.match(/^\s*version:\s*"(\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?)"/m)?.[1]
assert(version, 'Missing the CarteLink version')
const tag = 'v' + version
const sourceFilename = `CarteLink-Blood-source-${tag}.zip`
const icons = ['windows', 'github', 'claude-code', 'qwen-icon', 'opencode-icon', 'openai', 'gemini', 'google-icon', 'github-copilot', 'moonshot-ai-icon']
const screens = ['first', 'subscriptions', 'profiles', 'login', 'preview', 'project', 'home', 'accounts', 'policy', 'quick', 'pool', 'activity', 'usage', 'stats', 'migration', 'doctor']
const assets = [
  'index.html', '.nojekyll', 'favicon.ico', 'assets/brand/cartelink-128.webp',
  ...['site.css', 'site.js', 'cover.png', 'cover-dark.png', 'switch.png', 'light-panel.png', 'dark-panel.png'].map(file => `assets/site/${file}`),
  'assets/fonts/OFL.txt', 'assets/fonts/font.css',
  ...['latin', 'cyrillic', 'latin-ext', 'cyrillic-ext'].map(code => `assets/fonts/manrope-${code}.woff2`),
  'assets/icons/icons-credits.json',
  ...icons.map(icon => `assets/icons/${icon}.svg`),
  ...['light', 'dark'].flatMap(tone => screens.map(screen => `assets/screens/${tone}-${screen}.png`))
]

function publishedZip(release, name, optional = false) {
  const candidates = release.assets.filter(asset => asset.name === name)
  if (optional && candidates.length === 0) return null
  assert.equal(candidates.length, 1, `Expected one ${name}`)
  const [asset] = candidates
  assert(asset.state === 'uploaded' && Number.isSafeInteger(asset.size) && asset.size > 0, 'Expected a complete upload')
  assert.match(asset.digest || '', /^sha256:[0-9a-f]{64}$/, 'Missing the public asset SHA-256')
  assert.equal(asset.browser_download_url, `${releases}/download/${tag}/${name}`, 'Unexpected download URL')
  return asset
}

function verifiedAsset(release) {
  assert(release && release.tag_name === tag && release.draft === false && release.published_at, 'Expected a published release for this version')
  assert.equal(release.html_url, `${releases}/tag/${tag}`, 'Wrong source repository')
  const windows = publishedZip(release, filename)
  const arm64 = publishedZip(release, macFilename, true)
  const universal = publishedZip(release, universalFilename, true)
  const source = publishedZip(release, sourceFilename, true)
  const digests = [windows,arm64,universal,source].filter(Boolean).map(file=>file.digest)
  assert.equal(new Set(digests).size,digests.length,'The release files cannot share the same archive')
  return {windows, macOS: universal ?? arm64, source}
}

async function currentRelease() {
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, {
    redirect: 'error', signal: AbortSignal.timeout(20000), headers: { Accept: 'application/vnd.github+json' }
  })
  if (!response.ok) throw new Error(`Could not verify the public release ${tag} (HTTP ${response.status})`)
  return verifiedAsset(await response.json())
}

function packageNote(asset, arch) {
  const size = (asset.size / 1048576).toFixed(1).replace('.', ',')
  return `${version} · ZIP · ${arch} · ${size} МБ · <a href="${releases}/tag/${tag}">Про випуск</a></p>` +
    `<details class="artifact"><summary>Контрольна сума SHA-256</summary><code>${asset.digest.slice(7)}</code></details>`
}

function distribution(html, asset) {
  assert(!html.includes('data-bundle') && !html.includes('file:///') && !html.includes('target/site'), 'Use docs/index.html as source')
  assert.equal(html.match(/ data-download /g)?.length, 2)
  assert(html.includes('data-download href="#install"') && html.includes(`data-download href="${releases}"`))
  if (!asset) return html
  const {windows, macOS, source} = asset
  // Keep the source tied to this exact published tag, even on releases
  // without a separately uploaded Blood archive. Never use a moving branch.
  const codeURL = source?.browser_download_url ?? `https://github.com/${repo}/archive/refs/tags/${tag}.zip`
  assert.equal(html.match(/ data-v4-source /g)?.length, 1)
  let prepared = html.replace(/(<a class="action primary" data-download )href="[^"]+"(>.*?<span>)[^<]+/g,
    `$1href="${windows.browser_download_url}"$2Завантажити для Windows`)
    .replace(/data-v4-source href="[^"]+"/, `data-v4-source href="${codeURL}"`)
    .replace(/(<p class="fine" id="distribution">)[^<]+<\/p>/, `$1${packageNote(windows,'x64')}`)
  assert.equal(prepared.split(windows.browser_download_url).length, 3)
  assert(prepared.includes(`data-v4-source href="${codeURL}"`))
  assert(!prepared.includes('Виберіть випуск на GitHub'))
  if (!macOS) return prepared
  const universal = macOS.name === universalFilename
  const chip = universal ? 'Apple Silicon або Intel' : 'Apple Silicon'
  const arch = universal ? 'Universal' : 'ARM64'
  prepared = prepared
    .replace('ключів API для Windows</title>', 'ключів API для Windows і macOS</title>')
    .replace('AI-інструментів у Windows.', 'AI-інструментів у Windows і macOS.')
    .replace('<img class="ink-icon" src="assets/icons/windows.svg" width="15" height="15" alt=""><span id="platform-label">Windows 10 та 11</span>',
      '<span id="platform-label">Windows і macOS</span>')
    .replace('<span>Windows x64 · Blood</span>', universal ? '<span>Windows x64 · macOS · Blood</span>' : '<span>Windows x64 · Apple Silicon · Blood</span>')
    .replace('<div id="for-macos" hidden>', '<div id="for-macos">')
    .replace(/<button type="button" class="action primary" id="mac-build".*?<\/button>/,
      '<p class="mac-signing" id="mac-signing">Збірка не має підпису розробника (Developer ID). macOS може заблокувати запуск.</p>' +
      `<a class="action primary" data-mac-download data-arch="${arch}" aria-describedby="mac-signing" href="${macOS.browser_download_url}"><svg class="icon"><use href="#download"/></svg><span>Завантажити для Mac</span></a>`)
    .replace(/(<p class="fine" id="mac-distribution">)[^<]+<\/p>/, `$1${packageNote(macOS,arch)}`)
    .replace('Для Mac з чипом Apple Silicon і macOS 15', `Для Mac з чипом ${chip} і macOS 15`)
    .replace(/<p id="mac-status">.*?<\/p>/,
      `<p id="mac-status">Так, для Mac з чипом ${chip} і macOS 15 або новішою. Збірка без підпису Developer ID. <a data-for-mac href="#install">Відкрити версію для Mac</a>. <a href="#previous">Завантажити CarteLink 3.0.0 для Mac</a>.</p>`)
  assert.equal(prepared.split(macOS.browser_download_url).length, 2)
  assert(prepared.includes('Windows і macOS</span>') && prepared.includes(macOS.digest.slice(7)))
  assert(!prepared.includes('збірки власноруч') && !prepared.includes('mac-build'))
  return prepared
}

async function directory(dir) {
  const entry = await lstat(dir)
  assert(entry.isDirectory() && !entry.isSymbolicLink(), 'Unexpected directory link at ' + path.basename(dir))
}

async function publicFile(source, relative) {
  const parts = relative.split('/')
  let parent = source
  for (const component of parts.slice(0, -1)) {
    parent = path.join(parent, component)
    await directory(parent)
  }
  const file = path.join(source, relative)
  const stat = await lstat(file)
  assert(stat.isFile() && stat.nlink === 1 && stat.size <= 6 * 1048576, 'Unexpected site asset ' + relative)
  const data = await readFile(file)
  if (/\.(js|html|txt|svg|json|css)$/.test(relative)) return Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n'))
  return data
}

async function buildPages(asset) {
  const source = path.join(root, 'docs')
  const target = path.join(root, 'target')
  await directory(source)
  await mkdir(target, { recursive: true })
  await directory(target)
  const base = path.join(target, 'pages')
  await mkdir(base, { recursive: true })
  await directory(base)
  const job = await mkdtemp(path.join(base, 'build-'))
  const output = path.join(job, 'site')
  await mkdir(output)
  const files = {}
  for (const relative of assets) {
    let data = await publicFile(source, relative)
    if (relative === 'index.html') data = Buffer.from(distribution(data.toString('utf8'), asset))
    if (relative === 'assets/icons/icons-credits.json') {
      const used = JSON.parse(data).filter(row => icons.some(icon => icon + '.svg' === row.file))
      assert.equal(used.length, icons.length)
      data = Buffer.from(JSON.stringify(used, null, 2) + '\n')
    }
    const dest = path.join(output, relative)
    await mkdir(path.dirname(dest), { recursive: true })
    await writeFile(dest, data, { flag: 'wx' })
    files[relative] = createHash('sha256').update(data).digest('hex')
  }
  const report = { version, tag: asset ? tag : null, zipSha256: asset?.windows.digest.slice(7) ?? null,
    macZipName: asset?.macOS?.name ?? null, macZipSha256: asset?.macOS?.digest.slice(7) ?? null,
    sourceZipSha256: asset?.source?.digest.slice(7) ?? null, files }
  await writeFile(path.join(job, 'manifest.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  return path.relative(root, output).replaceAll(path.sep, '/')
}

if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { release: { type: 'boolean' } } })
  const asset = values.release ? await currentRelease() : null
  console.log(await buildPages(asset))
}

export { assets, distribution, verifiedAsset, filename, macFilename, universalFilename, sourceFilename, version, tag, releases, publicFile }
