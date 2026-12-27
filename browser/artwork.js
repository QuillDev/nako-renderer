import { createCanvas } from './canvas.js'
import { NO_CLIP, STRIDE, prepare } from './frame.js'
import { clip } from './paint.js'

// Collect browser draws by original run. Blood may grow memory while planning,
// so borrow the frame lanes only after the last call into the module.
export function createArtwork({ wasm, resolve }, pictures, text, redraw) {
  const decoder = new TextDecoder(), meter = new OffscreenCanvas(1, 1).getContext('2d')
  const read = (p, n) => decoder.decode(new Uint8Array(wasm().memory.buffer, p >>> 0, n))
  const box = p => Array.from(new Float32Array(wasm().memory.buffer, p >>> 0, 4))
  let marks, mark, image, label, pending, scratch
  const imports = {
    browser_art_begin(i, x, y) { marks[i] = mark = { x, y, patches: [] } },
    browser_art_measure(p, n, face, size, weight) {
      const font = `${weight} ${size}px ${text.family(face)}`
      meter.font = font
      label = read(p, n)
      mark.font = font
      return meter.measureText(label).width
    },
    browser_art_label(x, y, anchor) {
      const { font } = mark, value = label
      mark.paint = ctx => {
        ctx.font = font
        ctx.textAlign = ['left', 'center', 'right'][anchor] ?? 'left'
        ctx.fillText(value, x, y)
      }
    },
    browser_art_path(p, n, sx, sy, width, on, off) {
      const path = new Path2D(read(p, n)), { x, y } = mark
      mark.paint = ctx => {
        ctx.translate(x, y); ctx.scale(sx, sy)
        ctx.lineJoin = ctx.lineCap = 'round'
        ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = width
        if (on || off) { ctx.lineCap = 'butt'; ctx.setLineDash([on, off]) }
        ctx.stroke(path)
      }
    },
    browser_art_source(p, n, width) {
      const key = read(p, n)
      image = resolve?.(key, width)
      if (image === undefined) {
        const item = pictures.lookup(key)
        if (item.state === 'loading') pending?.add(item.ready)
        image = item.state === 'ready' ? item.image : null
      }
      return image?.naturalWidth ?? image?.width ?? 0
    },
    browser_art_height() { return image.naturalHeight ?? image.height },
    browser_art_patch(src, dst, weight, smooth) {
      mark.patches.push({ image, src: box(src), dst: box(dst), alpha: weight / 255, smooth: !!smooth })
    },
    browser_art_mix(w, h, width, height) { mark.mix = { w, h, width, height } },
  }
  function paint(ctx, f, i) {
    const m = f.marks[f.run.order[i]]
    if (!m) return
    const v = f.run.mem, p = i * STRIDE.run
    if (v.getUint8(p + 43) & 64) {
      const ix = v.getUint32(p + 16, true)
      if (ix !== NO_CLIP) {
        if (ix >= f.clipCount) return
        clip(ctx, f.clips.slice(ix * 8, ix * 8 + 4), f.clips.slice(ix * 8 + 4, ix * 8 + 8))
      }
    } else clip(ctx, [16, 20, 24, 28].map(o => v.getFloat32(p + o, true)))
    const [r, g, b, a] = new Uint8Array(v.buffer, v.byteOffset + p + 44, 4)
    if (m.paint) {
      ctx.fillStyle = `rgb(${r} ${g} ${b} / ${a / 255})`
      return m.paint(ctx)
    }
    if (!m.patches.length) return
    ctx.translate(m.x, m.y)
    ctx.globalAlpha = a / 255
    let target = ctx
    if (m.mix) {
      const { width, height } = m.mix
      scratch ??= new OffscreenCanvas(width, height).getContext('2d')
      if (scratch.canvas.width !== width) scratch.canvas.width = width
      if (scratch.canvas.height !== height) scratch.canvas.height = height
      scratch.clearRect(0, 0, width, height)
      scratch.globalCompositeOperation = 'lighter'
      target = scratch
    }
    for (const patch of m.patches) {
      if (m.mix) target.globalAlpha = patch.alpha
      target.imageSmoothingEnabled = patch.smooth
      target.drawImage(patch.image, ...patch.src, ...patch.dst)
    }
    if (m.mix) {
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(scratch.canvas, 0, 0, m.mix.w, m.mix.h)
    }
  }
  function plan(lanes, scale) {
    const e = wasm()
    marks = []
    e.native_artwork(...lanes.runs, ...lanes.text, scale)
    const f = prepare(e.memory.buffer, lanes)
    f.marks = marks; f.paint = paint
    marks = mark = image = label = null
    return f
  }
  // Offscreen frames share the same fonts and decoded pictures as the window.
  function snapshot(w, h, scale, clear = 0) {
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)))
    const draw = createCanvas(canvas, pictures, true)
    let waiting
    return {
      raster(...args) {
        const lanes = {}
        for (const [i, key] of ['quads', 'tris', 'runs', 'text', 'strokes', 'images', 'clips'].entries()) {
          lanes[key] = [args[2 * i] >>> 0, args[2 * i + 1] >>> 0]
        }
        pending = new Set()
        try {
          const frame = plan(lanes, scale)
          waiting = pending.size ? Promise.all(pending) : null
          if (!waiting) draw.submit(frame, w, h, scale, clear)
        } finally { pending = null }
      },
      get waiting() { return waiting },
      take: () => canvas.transferToImageBitmap(),
    }
  }
  return { imports, plan, snapshot, redraw, picture: pictures.lookup, clear: pictures.clear }
}
