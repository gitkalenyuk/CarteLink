// Check the guides as shipped. A valid repository link may still point to
// a file that never arrives in the portable folder or Contents/Resources.
import assert from 'node:assert/strict'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

const { values } = parseArgs({ options: {
  windows: { type: 'string' }, macos: { type: 'string' }, sources: { type: 'boolean' }
} })
const windows = ['clients.md','usage.md','gitlab.md','signin.md','providers.md','parity.md','engine.md']
const apple = ['clients.md','gitlab.md']

function checkGuides(label, files) {
  const anchors = new Map()
  for (const [file, text] of files) {
    const ids = new Set()
    for (const [, title] of text.matchAll(/^#{1,6}[ \t]+(.+)$/gm)) {
      const slug = title.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').trim().replace(/ /g, '-')
      let id = slug
      for (let i = 1; ids.has(id); ++i) id = slug + '-' + i
      ids.add(id)
    }
    assert(ids.size, label + ': missing headings in ' + file)
    anchors.set(file, ids)
  }
  let references = 0
  for (const [file, text] of files) {
    for (const [, raw] of text.matchAll(/\]\(([^\s)]+)/g)) {
      if (/^(https?:\/\/|mailto:)/i.test(raw)) continue
      const [to, id, ...extra] = decodeURIComponent(raw).split('#')
      const target = to || file
      const note = label + ' missing local reference from ' + file + ' to ' + raw
      assert(anchors.has(target) && !extra.length && (to || id), note)
      if (id) assert(anchors.get(target).has(id), note)
      ++references
    }
  }
  return references
}

async function guide(file) {
  const info = await lstat(file)
  assert(info.isFile() && info.size > 0 && info.size <= 2 * 1024 * 1024)
  return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file))
}

async function installed(label, folder, expected) {
  const files = new Map()
  for (const name of expected) files.set(name, await guide(path.join(folder, name)))
  const links = checkGuides(label, files)
  assert(links > 0)
  console.log('PASS ' + label + ' • ' + files.size + ' offline guides • ' + links + ' local references')
}

assert(values.windows || values.macos || values.sources, 'Pass --windows or --macos with an extracted folder, or --sources')
if (values.sources) {
  const base = fileURLToPath(new URL('../', import.meta.url))
  const files = new Map([
    ['clients.md', await guide(path.join(base, 'macos/clients/README.md'))],
    ['gitlab.md', await guide(path.join(base, 'docs/gitlab.md'))]
  ])
  const good = checkGuides('macOS sources', files)
  assert(good > 0)
  for (const link of ['../docs/dev.md', 'test.mjs', 'CLIENTS.md', 'clients.md#absent', '#bad', 'file:///local', 'image.png']) {
    const broken = new Map(files)
    broken.set('clients.md', files.get('clients.md') + '\n![private](' + link + ')\n')
    assert.throws(() => checkGuides('fixture', broken), /missing local reference/)
  }
  console.log('PASS macOS resource map • ' + good + ' links • 7 rejected fixtures')
}
if (values.windows) await installed('Windows archive', values.windows, windows)
if (values.macos) await installed('macOS bundle', values.macos, apple)
