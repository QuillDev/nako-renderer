import { STRIDE, NO_CLIP, QUAD_CLIP_INDEX } from './frame.js'
import { clip, color, createQuadPainter, decodeHalf } from './paint.js'
import { ATLAS, createText } from './text.js'

const half = (v, p) => decodeHalf(v.getUint16(p, true))
const floats = (v, p, n) => new Float32Array(v.buffer, v.byteOffset + p, n)
function stroke(ctx, v, p) {
  const [x, y, a, b, ex, ey, radius] = floats(v, p, 7)
  const from = half(v, p + 32), to = half(v, p + 34), period = half(v, p + 38)
  if (!(radius > 0 && to > from)) return
  const flags = v.getUint32(p + 56, true)
  ctx.lineWidth = radius * 2
  ctx.lineCap = flags & 1 ? 'round' : 'butt'
  if (flags & 16 && period > 0) {
    const on = period * v.getUint32(p + 52, true) / 255
    ctx.setLineDash([on, period - on])
  }
  ctx.strokeStyle = color(v, p + 40)
  ctx.beginPath()
  if (v.getUint32(p + 60, true) === 2) {
    ctx.arc(x, y, ex, a + (b - a) * from, a + (b - a) * to, b < a)
  } else {
    // Split the quadratic at the ends of the visible interval.
    const at = (x, a, end, t, u) => (1 - u) * ((1 - t) * x + t * a) + u * ((1 - t) * a + t * end)
    ctx.moveTo(at(x, a, ex, from, from), at(y, b, ey, from, from))
    ctx.quadraticCurveTo(at(x, a, ex, from, to), at(y, b, ey, from, to), at(x, a, ex, to, to), at(y, b, ey, to, to))
  }
  ctx.stroke()
}

function triangle(ctx, v, p) {
  const [x, y, a, b, ex, ey] = floats(v, p, 6)
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(a, b); ctx.lineTo(ex, ey); ctx.closePath()
  ctx.fillStyle = color(v, p + 24); ctx.fill()
}

// Pre-shaped glyphs from gfx use a grayscale coverage atlas instead of browser fonts.
function drawMask(mask, bytes, from, to) {
  const ctx = mask.getContext('2d'), pixels = ctx.createImageData(ATLAS, to - from)
  for (let i = 0; i < bytes.length; i++) pixels.data[i * 4 + 3] = bytes[i]
  ctx.putImageData(pixels, 0, from)
}

export function createCanvas(canvas, pictures, transparent = false) {
  const screen = canvas.getContext('2d', { alpha: transparent })
  let ctx = screen, memory, drawn = false
  if (!ctx) throw Error('This window needs a 2D canvas or WebGPU.')
  const text = createText(pictures, ctx), images = new Map()
  let nextImage = 1, mask, tile
  function glyph(v, p, scale) {
    if (!mask) return
    const w = half(v, p + 16), h = half(v, p + 18)
    if (!(w > 0 && h > 0)) return
    tile ??= document.createElement('canvas').getContext('2d')
    if (tile.canvas.width < w) tile.canvas.width = Math.ceil(w)
    if (tile.canvas.height < h) tile.canvas.height = Math.ceil(h)
    tile.globalCompositeOperation = 'copy'
    tile.drawImage(mask, ...[20, 22, 24, 26].map(o => ATLAS * half(v, p + o)), 0, 0, w, h)
    tile.globalCompositeOperation = 'source-in'
    tile.fillStyle = color(v, p + 8)
    tile.fillRect(0, 0, w, h)
    const [x, y] = floats(v, p, 2)
    ctx.drawImage(tile.canvas, 0, 0, w, h, x / scale, y / scale, w / scale, h / scale)
  }
  function image(v, p, id) {
    const source = images.get(id)
    if (!source) return
    const [u, t, right, bottom] = floats(v, p + 32, 4)
    ctx.globalAlpha = half(v, p + 54)
    ctx.drawImage(source, u * source.width, t * source.height, (right - u) * source.width, (bottom - t) * source.height, ...floats(v, p, 4))
  }
  function reset() { images.clear(); mask = tile = memory = null; ctx = screen; drawn = false }
  return {
    text, reset, close: reset,
    ready: () => !ctx.isContextLost?.(),
    busy: () => false,
    target(offscreen, w, h) {
      if (offscreen) {
        memory ??= document.createElement('canvas').getContext('2d')
        if (!memory) return false
        if (memory.canvas.width !== w) memory.canvas.width = w
        if (memory.canvas.height !== h) memory.canvas.height = h
      }
      ctx = offscreen ? memory : screen
      return !ctx.isContextLost?.()
    },
    readback(out) {
      const { width, height } = ctx.canvas
      if (!drawn || width * height * 4 > out.length) return 0
      if (ctx.isContextLost?.()) return 2
      const pixels = ctx.getImageData(0, 0, width, height).data
      out.set(pixels)
      return -pixels.length
    },
    atlas(rows, from, to) {
      mask ??= Object.assign(document.createElement('canvas'), { width: ATLAS, height: ATLAS })
      drawMask(mask, rows, from, to)
    },
    image(id, bytes, w, h) {
      if (!w || !h || w * h * 4 > bytes.length) return 0
      const source = Object.assign(document.createElement('canvas'), { width: w, height: h })
      const pixels = new ImageData(new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, w * h * 4), w, h)
      source.getContext('2d').putImageData(pixels, 0, 0)
      id ||= nextImage++
      images.set(id, source)
      return id
    },
    release(id) { images.delete(id) },
    submit(f, w, h, scale, clear, done) {
      const clips = f.clips ?? new Float32Array(f.clip.bytes.buffer, f.clip.bytes.byteOffset, f.clip.bytes.length / 4)
      if (f.run) text.scale(scale)
      ctx.setTransform(f.run ? scale : ctx.canvas.width / w, 0, 0, f.run ? scale : ctx.canvas.height / h, 0, 0)
      if (transparent || memory) ctx.clearRect(0, 0, w, h)
      ctx.fillStyle = `rgb(${clear >>> 16 & 255} ${clear >>> 8 & 255} ${clear & 255} / ${(clear >>> 24) / 255})`
      ctx.fillRect(0, 0, w, h)
      const quad = createQuadPainter(ctx, clips, f.quad.mem, scale)
      for (const [kind, first, count, id] of f.steps) {
        const lane = kind === 'hole' ? 'quad' : kind, v = f[lane].mem
        for (let i = first; i < first + count; i++) {
          const p = i * STRIDE[lane]
          if (lane === 'quad') { quad(p, v.getUint32(p + 36, true)); continue }
          ctx.save()
          if (kind === 'run') {
            if (f.paint) f.paint(ctx, f, i)
            else text.run(v, p, f.text, clips, f.clipCount)
          } else {
            let ix
            if (kind === 'image') {
              const flags = v.getUint32(p + 60, true)
              ix = flags & QUAD_CLIP_INDEX ? flags >>> 16 : NO_CLIP
              if (ix === NO_CLIP) clip(ctx, floats(v, p + 16, 4))
            } else if (kind === 'glyph') {
              ix = v.getUint32(p + 28, true) & 0xffff
              if (ix === 0xffff) ix = NO_CLIP
            } else ix = v.getUint32(p + 48, true)
            if (ix !== NO_CLIP) clip(ctx, clips.slice(ix * 8, ix * 8 + 4), clips.slice(ix * 8 + 4, ix * 8 + 8))
            if (kind === 'image') image(v, p, id)
            if (kind === 'glyph') glyph(v, p, scale)
            if (kind === 'stroke') stroke(ctx, v, p)
            if (kind === 'tri') triangle(ctx, v, p)
          }
          ctx.restore()
        }
      }
      drawn = true
      done?.()
      return true
    },
  }
}
