// Layout for browser text runs. WebGPU stores glyph masks and color tiles in separate atlases.
export const ATLAS = 2048, COLORS = 1024
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u
const MONO = 'ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, monospace'
const REST = 'system-ui, sans-serif'
const NAMES = { 0: ['Inter-Regular'], 1: ['Inter-Medium'], 2: ['Inter-SemiBold'], 3: ['Inter-SemiBold'], 4: [], 5: ['Inter-Regular'], 6: [] }

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer)
export function half(x) {
  f32[0] = x
  const b = u32[0], sign = (b >>> 16) & 0x8000, e = ((b >>> 23) & 255) - 112, m = b & 0x7fffff
  if (e <= 0) return e < -10 ? sign : sign | (((m | 0x800000) >> (1 - e)) + 0x1000 >> 13)
  return e >= 31 ? sign | 0x7c00 : sign + (e << 10) + (m + 0x1000 >> 13)
}
const linear = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4

// The Windows text curve, the same one nako-native uses: light ink needs more of the edges filled in than dark ink.
const CURVE = [[0, 0], [22.5, 0], [48, 0.143], [80, 0.148], [92, 0.177], [112, 0.107], [127.5, 0], [128.5, 0], [144, 0.078], [173.5, 0]]
const inkShade = ([r, g, b]) => Math.round((0.2126 * r + 0.7152 * g + 0.0722 * b) * 15 / 255)
function inkExponent(shade) {
  const luma = shade * 17, e = 1.12 + (0.45 - 1.12) * luma / 255
  const i = CURVE.findIndex(([x]) => luma <= x)
  if (i < 1) return e
  const [a, b] = CURVE[i - 1], [x, y] = CURVE[i]
  return e + b + (y - b) * (luma - a) / (x - a)
}

export function createText(pictures, paint = null) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const segments = Intl.Segmenter && new Intl.Segmenter(undefined, { granularity: 'grapheme' }), decoder = new TextDecoder()
  const faces = new Map(Object.entries(NAMES).map(([k, v]) => [+k, v[0]]))
  // Glyphs that are one ink keep only how much of each pixel they cover. Emoji keep their colors, in a sheet of their own.
  const sheet = (side, depth) => ({ side, depth, pixels: new Uint8Array(paint ? 0 : side * side * depth), x: 1, y: 1, row: 0, dirty: [side, 0] })
  const inks = sheet(ATLAS, 1), colors = sheet(COLORS, 4)
  let glyphs = new Map(), widths = new Map(), shapes = new Map(), metrics = new Map(), scale = 1
  let full = false, revision = 0
  const tiles = new Map()

  const use = (face, px) => {
    const name = faces.get(face)
    ctx.font = `${px}px ${name ? `"${name}", ${REST}` : face === 4 || face === 6 ? MONO : `"Inter-Regular", ${REST}`}`
    ctx.textRendering = 'geometricPrecision'
  }
  // Runs arrive with their size in sixteenths of a point, so measuring rounds to those first. Otherwise a run can be drawn wider than its box.
  const sized = pt => Math.max(24, Math.round(Math.max(Math.round(pt * 16) / 16, 6) * scale * 4)) / 4
  function wide(face, px, text) {
    const key = `${face} ${px} ${text}`
    let w = widths.get(key)
    if (w === undefined) {
      if (widths.size > 60000) widths.clear()
      use(face, px); widths.set(key, w = ctx.measureText(text).width)
    }
    return w
  }
  // Each cluster and how far the next one is from it, kerning included.
  function shape(face, px, text) {
    const key = `${face} ${px} ${text}`
    let out = shapes.get(key)
    if (out) return out
    const parts = !segments || /^[\x20-\x7e]*$/.test(text) ? [...text] : [...segments.segment(text)].map(s => s.segment)
    let sum = 0
    out = { parts, steps: parts.map((c, i) => { const w = i + 1 < parts.length ? wide(face, px, c + parts[i + 1]) - wide(face, px, parts[i + 1]) : wide(face, px, c); sum += w; return w }) }
    out.width = sum
    if (shapes.size > 8000) shapes.clear()
    shapes.set(key, out)
    return out
  }
  function lines(face, px) {
    let m = metrics.get(face)
    if (!m) {
      use(face, 1000)
      const box = ctx.measureText('H')
      metrics.set(face, m = [(box.fontBoundingBoxAscent ?? 970) / 1000, (box.fontBoundingBoxDescent ?? 240) / 1000, box.actualBoundingBoxAscent / 1000])
    }
    // FreeType rounds a face's height out to whole pixels.
    return { up: Math.ceil(m[0] * px - 0.01), down: Math.ceil(m[1] * px - 0.01), cap: m[2] * px }
  }
  function pack(rgba, w, h, own, exponent = 1) {
    const s = own ? colors : inks
    if (s.x + w + 1 >= s.side) { s.x = 1; s.y += s.row + 1; s.row = 0 }
    if (s.y + h + 1 >= s.side) { full = true; return { w: 0 } }
    for (let r = 0; r < h; r++) {
      const to = (s.y + r) * s.side + s.x
      if (own) s.pixels.set(rgba.subarray(r * w * 4, (r + 1) * w * 4), to * 4)
      else for (let c = 0; c < w; c++) s.pixels[to + c] = Math.round((rgba[(r * w + c) * 4 + 3] / 255) ** exponent * 255)
    }
    const g = { x: s.x, y: s.y, w, h, own, side: s.side }
    s.x += w + 1; s.row = Math.max(s.row, h)
    s.dirty = [Math.min(s.dirty[0], g.y), Math.max(s.dirty[1], g.y + h)]
    return g
  }
  // Small pictures share the color glyph sheet, preserving text order, opacity and clipping.
  function tile(text, ink, w, h) {
    if (revision !== pictures.revision) { tiles.clear(); revision = pictures.revision }
    const key = `${w} ${h} ${ink} ${text}`
    if (tiles.has(key)) return tiles.get(key)
    // Leave room for other marks and emoji even at high display scales.
    const ratio = Math.min(scale, (COLORS / 4 - 2) / Math.max(w, h))
    const surface = Object.assign(document.createElement('canvas'), { width: Math.ceil(w * ratio), height: Math.ceil(h * ratio) })
    const ctx = surface.getContext('2d')
    ctx.scale(ratio, ratio)
    pictures.paint(ctx, text, ink, w, h)
    const rgba = ctx.getImageData(0, 0, surface.width, surface.height).data
    const g = pack(rgba, surface.width, surface.height, true)
    tiles.set(key, g)
    return g
  }
  function raster(face, px, part, bin, shade) {
    const key = `${face} ${px} ${bin} ${shade} ${part}`
    let g = glyphs.get(key)
    if (g) return g
    use(face, px)
    const m = ctx.measureText(part)
    const left = Math.floor(-m.actualBoundingBoxLeft) - 1, top = Math.ceil(m.actualBoundingBoxAscent) + 1
    const w = Math.min(256, Math.ceil(m.actualBoundingBoxRight) + 2 - left), h = Math.min(256, Math.ceil(m.actualBoundingBoxDescent) + 1 + top)
    g = { w: 0, h: 0 }
    if (part.trim() && w > 0 && h > 0) {
      ctx.clearRect(0, 0, w, h)
      // Windows draws white letters heavier than black ones, which looks blurry once inked.
      ctx.fillStyle = '#000'
      ctx.fillText(part, bin / 4 - left, top)
      const rgba = ctx.getImageData(0, 0, w, h).data
      let own = false
      // An emoji looks the same whatever the ink.
      if (EMOJI.test(part)) {
        ctx.clearRect(0, 0, w, h)
        ctx.fillStyle = '#fff'
        ctx.fillText(part, bin / 4 - left, top)
        const other = ctx.getImageData(0, 0, w, h).data
        own = rgba.some(Boolean) && rgba.every((v, i) => v === other[i])
      }
      g = { ...pack(rgba, w, h, own, inkExponent(shade)), left, top }
    }
    glyphs.set(key, g)
    return g
  }
  function forget() { tiles.clear(); glyphs = new Map(); full = false; for (const s of [inks, colors]) { s.pixels.fill(0); s.x = s.y = 1; s.row = 0; s.dirty = [0, s.side] } }

  return {
    inks, colors,
    family(face) {
      const fallback = face === 4 || face === 6 ? MONO : REST
      return faces.get(face) ? `"${faces.get(face)}", ${fallback}` : fallback
    },
    scale(to) { if (to !== scale) { scale = to; shapes.clear(); widths.clear(); forget() } },
    face(slot, file) { faces.set(slot, file); metrics.delete(slot); shapes.clear(); widths.clear(); forget() },
    measure(face, pt, text) { return pt > 0 ? shape(face, sized(pt), text).width / scale : 0 },
    metrics(face, pt) { const m = lines(face, sized(pt)); return [m.up / scale, m.down / scale, 0, m.cap / scale] },
    get full() { return full },
    forget,

    // Writes the glyphs of `run` through `out`, clipped to a new slot in `clips`.
    run(mem, at, text, clips, frameClips, out) {
      const f = o => mem.getFloat32(at + o, true)
      const off = mem.getUint32(at + 32, true), len = mem.getUint32(at + 36, true), milli = mem.getUint16(at + 40, true)
      const face = mem.getUint8(at + 42), align = mem.getUint8(at + 43), alpha = mem.getUint8(at + 47) / 255
      const [bx, by, bw, bh] = [f(0), f(4), f(8), f(12)]
      if (!milli || !len || off + len > text.length || !(bw > 1) || !(bh > 1) || !alpha) return
      const sx = f(48) || 0, sy = f(52) || 0, loose = Math.min(1, Math.max(0, f(56) || 0)), fade = f(60)
      let area = [bx + sx, by + sy, bw, bh], cut = null
      if (align & 0x40) {
        const ix = mem.getUint32(at + 16, true)
        if (!((align & 8) && ix === 0xffffffff)) { if (ix >= frameClips) return; cut = clips.slice(ix * 8, ix * 8 + 8) }
      } else cut = [f(16), f(20), f(24), f(28), 0, 0, 0, 0]
      if (cut && !(cut[0] || cut[1] || cut[2] || cut[3])) cut = null
      const meet = (a, b) => { const l = Math.max(a[0], b[0]), t = Math.max(a[1], b[1]); return [l, t, Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - l), Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - t)] }
      if (cut) area = meet(area, cut)
      if (!(area[2] > 0.5) || !(area[3] > 0.5)) return
      let clip = clips.length / 8
      if (cut && fade > 0) { clip |= (Math.round(Math.min(255, fade) * 64) & 0x3fff) << 16; area[1] = cut[1]; area[3] = cut[3] }
      // Only corners the box still reaches stay round.
      const r = cut ? cut.slice(4) : [0, 0, 0, 0]
      if (cut && r.some(Boolean)) {
        const l = area[0] <= cut[0], t = area[1] <= cut[1], rt = area[0] + area[2] >= cut[0] + cut[2], b = area[1] + area[3] >= cut[1] + cut[3]
        if (!(l && t)) r[0] = 0; if (!(rt && t)) r[1] = 0; if (!(rt && b)) r[2] = 0; if (!(l && b)) r[3] = 0
      }
      clips.push(...area, ...r)
      clip = (clip | (align & 0x10 ? 1 : align & 0x20 ? 2 : 0) << 30) >>> 0
      const rgb = [0, 1, 2].map(i => mem.getUint8(at + 44 + i))
      const shade = inkShade(rgb)
      const css = `rgb(${rgb.join(' ')})`
      const said = decoder.decode(text.subarray(off, off + len))
      const picture = face === 15 && said.startsWith('\ue000')
      const ink = rgb.map(c => half(linear(c) * alpha)); ink.push(half(alpha))
      if (paint) {
        paint.beginPath(); paint.roundRect(...area, r); paint.clip()
        paint.globalAlpha = alpha
      }
      if (picture) {
        if (paint) {
          paint.translate(bx + sx, by + sy)
          pictures.paint(paint, said, css, bw, bh)
        } else {
          const g = tile(said, css, bw, bh)
          if (g.w) out((bx + sx) * scale, (by + sy) * scale, { ...g, width: bw * scale, height: bh * scale }, ink, clip)
        }
        return
      }
      const pt = milli / 16, px = sized(pt), m = lines(face, px)
      if (paint) {
        paint.setTransform(1, 0, 0, 1, sx * scale, sy * scale)
        use(face, px); paint.font = ctx.font; paint.textRendering = 'geometricPrecision'; paint.fillStyle = css
      }
      const put = (part, gx, base) => {
        if (paint) { paint.fillText(part, gx, Math.round(base)); return }
        const fl = Math.floor(gx), bin = Math.floor((gx - fl) * 4) & 3, g = raster(face, px, part, bin, shade)
        if (!g.w) return
        const snap = Math.round(base)
        out(fl + g.left + sx * scale + loose * (gx - fl - bin / 4), snap - g.top + sy * scale + loose * (base - snap), g, ink, clip)
      }
      const range = (s, i, end, pen, base) => { for (; i < end; i++) { put(s.parts[i], pen, base); pen += s.steps[i] } return pen }
      const left = bx * scale, room = bw * scale
      if ((align & 4) || bh <= pt * 2.2) {
        const s = shape(face, px, said)
        let keep = s.parts.length, w = s.width, more = false
        if (w > (bw + 1) * scale && bw > 20) {
          const dots = wide(face, px, '…')
          for (w = 0, keep = 0; keep < s.parts.length && w + s.steps[keep] <= room - dots; keep++) w += s.steps[keep]
          w += dots; more = true
        }
        const from = left + (w < room ? (align & 3) === 1 ? (room - w) / 2 : (align & 3) === 2 ? room - w : 0 : 0)
        const base = by * scale + (align & 4 && m.cap ? (bh * scale + m.cap) / 2 : (bh * scale + m.up - m.down) / 2)
        const pen = range(s, 0, keep, from, base)
        if (more) put('…', pen, base)
        return
      }
      const pitch = m.up + m.down
      let base = by * scale + m.up
      for (const line of said.split('\n')) {
        const s = shape(face, px, line)
        let start = 0
        do {
          if (base + m.down > (by + bh) * scale + 0.5) return
          let w = 0, i = start, gap = -1
          for (; i < s.parts.length && !(w + s.steps[i] > room && i > start); i++) { if (s.parts[i] === ' ') gap = i; w += s.steps[i] }
          let end = i, next = i
          if (i < s.parts.length && gap > start) { end = gap; next = gap + 1 }
          range(s, start, end, left, base)
          base += pitch; start = next
        } while (start < s.parts.length)
      }
    },
  }
}
