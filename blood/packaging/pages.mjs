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
const releases = `https://github.com/${repo}/releases`
const manifest = await readFile(path.join(root, 'blood/package.blood'), 'utf8')
const version = manifest.match(/^\s*version:\s*"(\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?)"/m)?.[1]
assert(version, 'Missing the CarteLink version')
const tag = 'v' + version
const icons = ['windows', 'github', 'claude-code', 'qwen-icon', 'opencode-icon', 'openai', 'gemini']
const screens = ['first', 'login', 'preview', 'home', 'accounts', 'policy', 'activity', 'usage', 'doctor']
const assets = [
  'index.html', '.nojekyll', 'favicon.ico', 'assets/brand/cartelink-128.webp',
  ...['site.css', 'site.js', 'cover.png', 'cover-dark.png', 'switch.png'].map(file => `assets/site/${file}`),
  'assets/fonts/OFL.txt', 'assets/fonts/font.css',
  ...['latin', 'cyrillic', 'latin-ext', 'cyrillic-ext'].map(code => `assets/fonts/manrope-${code}.woff2`),
  'assets/icons/icons-credits.json',
  ...icons.map(icon => `assets/icons/${icon}.svg`),
  ...['light', 'dark'].flatMap(tone => screens.map(screen => `assets/screens/${tone}-${screen}.png`))
]

function verifiedAsset(release) {
  assert(release && release.tag_name === tag && release.draft === false && release.published_at, 'Expected a published release for this version')
  assert.equal(release.html_url, `${releases}/tag/${tag}`, 'Wrong source repository')
  const candidates = release.assets.filter(asset => asset.name === filename)
  assert.equal(candidates.length, 1, 'Expected exactly one Windows ZIP')
  const [asset] = candidates
  assert(asset.state === 'uploaded' && Number.isSafeInteger(asset.size) && asset.size > 0, 'Expected a complete upload')
  assert.match(asset.digest || '', /^sha256:[0-9a-f]{64}$/, 'Missing the public asset SHA-256')
  assert.equal(asset.browser_download_url, `${releases}/download/${tag}/${filename}`, 'Unexpected download URL')
  return asset
}

async function currentRelease() {
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, {
    redirect: 'error', signal: AbortSignal.timeout(20000), headers: { Accept: 'application/vnd.github+json' }
  })
  if (!response.ok) throw new Error(`Could not verify the public release ${tag} (HTTP ${response.status})`)
  return verifiedAsset(await response.json())
}

function distribution(html, asset) {
  assert(!html.includes('data-bundle') && !html.includes('file:///') && !html.includes('target/site'), 'Use docs/index.html as source')
  assert.equal(html.match(/ data-download /g)?.length, 2)
  assert(html.includes('data-download href="#install"') && html.includes(`data-download href="${releases}"`))
  if (!asset) return html
  const prepared = html.replace(/(<a class="action primary" data-download )href="[^"]+"(>.*?<span>)[^<]+/g,
    `$1href="${asset.browser_download_url}"$2Завантажити для Windows`)
    .replace(/(<p class="fine" id="distribution">)[^<]+/, `$1${version} · ZIP · x64 · ${(asset.size / 1048576).toFixed(1).replace('.', ',')} МБ · <a href="${releases}/tag/${tag}">Про випуск</a>`)
  assert.equal(prepared.split(asset.browser_download_url).length, 3)
  assert(!prepared.includes('На GitHub доступні попередні випуски.'))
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
  const report = { version, tag: asset ? tag : null, zipSha256: asset?.digest?.slice(7) ?? null, files }
  await writeFile(path.join(job, 'manifest.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  return path.relative(root, output).replaceAll(path.sep, '/')
}

if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { release: { type: 'boolean' } } })
  const asset = values.release ? await currentRelease() : null
  console.log(await buildPages(asset))
}

export { assets, distribution, verifiedAsset, filename, version, tag, releases, publicFile }
