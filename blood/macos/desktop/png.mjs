// CI-only checks for Blood's 8-bit, non-interlaced RGB(A) window captures.
// Compare layout evidence, not platform-dependent font rasterization hashes.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, inflateSync } from 'node:zlib'

const width = 1120
const height = 700
const pages = ['first', 'subscriptions', 'profiles', 'login', 'preview', 'home', 'accounts', 'policy', 'pool', 'activity', 'usage', 'stats', 'migration', 'doctor']
const signature = Buffer.from('89504e470d0a1a0a', 'hex')

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function paeth(a, b, c) {
  const p = a + b - c
  const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c)
  return da <= db && da <= dc ? a : db <= dc ? b : c
}

function pixels(file) {
  const stat = lstatSync(file)
  check(stat.isFile() && stat.size <= 8 * 1024 * 1024, 'expected a regular PNG file under 8 MiB')
  const png = readFileSync(file)
  check(png.subarray(0, 8).equals(signature), 'bad PNG signature')
  let channels = 0, end = false, offset = 8
  const chunks = []
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    const last = offset + 8 + length
    check(last + 4 <= png.length, 'incomplete PNG chunk')
    check(crc32(png.subarray(offset + 4, last)) === png.readUInt32BE(last), 'invalid PNG chunk CRC')
    const body = png.subarray(offset + 8, last)
    if (type === 'IHDR') {
      check(offset === 8 && length === 13, 'invalid PNG header')
      const w = body.readUInt32BE(0), h = body.readUInt32BE(4)
      check(w === width && h === height, `expected ${width}×${height}, got ${w}×${h}`)
      check(body[8] === 8 && [2, 6].includes(body[9]) && body[10] === 0 &&
        body[11] === 0 && body[12] === 0, 'expected non-interlaced RGB8 or RGBA8')
      channels = body[9] === 2 ? 3 : 4
    } else {
      check(channels !== 0, 'missing initial PNG header')
      if (type === 'IDAT') chunks.push(body)
      else if (type === 'IEND') {
        check(length === 0 && last + 4 === png.length, 'invalid PNG end')
        end = true
        break
      } else {
        check(type === 'PLTE' || /^[a-z]/.test(type), 'unknown critical PNG chunk')
        check(!['tRNS', 'acTL', 'fcTL', 'fdAT'].includes(type), 'unexpected transparency key or animated frame')
      }
    }
    offset = last + 4
  }
  check(end && chunks.length > 0, 'missing pixel data or PNG end')
  const stride = width * channels
  const size = (stride + 1) * height
  const compressed = Buffer.concat(chunks)
  const { buffer, engine } = inflateSync(compressed, { info: true, maxOutputLength: size })
  check(engine.bytesWritten === compressed.length && buffer.length === size, 'incorrect PNG payload length')

  // Undo the five standard scanline filters used by ImageIO.
  const rgba = Buffer.alloc(width * height * 4, 255)
  let row = Buffer.alloc(stride), prior = Buffer.alloc(stride), i = 0
  for (let y = 0; y < height; y++) {
    const filter = buffer[i++]
    check(filter <= 4, 'invalid PNG filter')
    for (let x = 0; x < stride; x++) {
      const a = x < channels ? 0 : row[x - channels]
      const b = prior[x], c = x < channels ? 0 : prior[x - channels]
      const predictor = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b
        : filter === 3 ? (a + b) >>> 1 : paeth(a, b, c)
      row[x] = buffer[i++] + predictor
    }
    if (channels === 4) row.copy(rgba, y * stride)
    else for (let x = 0, j = y * width * 4; x < stride; x += 3, j += 4) {
      rgba[j] = row[x]
      rgba[j + 1] = row[x + 1]
      rgba[j + 2] = row[x + 2]
    }
    const tmp = prior
    prior = row
    row = tmp
  }
  return rgba
}

function inspect(file, dark, illustrated) {
  const data = pixels(file)
  let opaque = 0, background = 0, contrast = 0, orange = 0, art = 0
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (data[i + 3] < 240) continue
      opaque++
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const luma = (r * 3 + g * 6 + b) / 10
      if (dark ? luma < 95 : luma > 185) background++
      if (x < 650 && y > 95 && y < height - 90 && (dark ? luma > 160 : luma < 100)) contrast++
      if (r > 175 && r - g > 40 && g - b > 18) {
        orange++
        if (x > 720 && x < 1030 && y > 140 && y < 570) art++
      }
    }
  }
  check(opaque > width * height * 0.9, 'unexpectedly transparent capture')
  check(background > width * height * 0.55, 'incorrect theme or missing background')
  check(contrast > 900, 'empty main content or missing foreground text')
  check(orange > 200, 'missing CarteLink accent')
  if (illustrated) check(art > 2500, 'missing illustration in the right pane')
  return createHash('sha256').update(data).digest('hex')
}

export function verifyScreens(directory) {
  const files = readdirSync(directory)
  const seen = new Map()
  for (const theme of ['light', 'dark']) {
    for (const page of pages) {
      const name = `${theme}-${page}.png`
      check(files.includes(name), `Missing native screenshot ${name}`)
      let digest
      const illustrated = ['first', 'login', 'preview', 'home', 'migration'].includes(page)
      try { digest = inspect(join(directory, name), theme === 'dark', illustrated) }
      catch (error) { throw new Error(`${name}: ${error.message}`) }
      check(!seen.has(digest), `${name} repeats the pixels of ${seen.get(digest)}`)
      seen.set(digest, name)
    }
  }
  check(files.length === seen.size, 'unexpected extra screenshot or other file in renderer output')
  return seen.size
}
