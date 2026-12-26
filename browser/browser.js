import { openRenderer } from './renderer.js'
import { ordered } from './frame.js'
import { ATLAS } from './text.js'

// gfx.Kind.index, in order. WASM pointers belong to this frame, not to a particular
// ArrayBuffer: memory can grow between collecting the ranges and submitting them.
const kinds = ['quad', 'hole', 'tri', 'glyph', 'stroke', 'image']

export async function openBrowser(canvas, memory, onLost = console.error) {
  let active = false, closed = false, frame
  const draw = await openRenderer(canvas, { lost(error) { close(); onLost(error) } })
  function close() { closed = true; draw.close() }
  const imports = {
    browser_gpu: () => Number(draw.gpu),
    browser_open() {
      if (closed || active) return 0
      active = true
      return 1
    },
    browser_close() { active = false; frame = null; draw.reset() },
    browser_picture(slot, p, w, h) {
      if (closed) return 0
      // Image zero means allocate in the host API; gfx slots start at zero.
      if (!w || !h) { draw.release(slot + 1); return 1 }
      return draw.image(slot + 1, new Uint8Array(memory().buffer, p >>> 0, w * h * 4), w, h)
    },
    browser_atlas(p) { if (!closed) draw.atlas(new Uint8Array(memory().buffer, p >>> 0, ATLAS * ATLAS)) },
    browser_begin(width, height, w, h, scale, clear) {
      if (closed) return 2
      if (draw.busy()) return 0
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      frame = { w, h, scale, clear, steps: [] }
      return 1
    },
    browser_flat(q, nq, t, nt, s, ns, g, ng, i, ni, c, nc) {
      frame.lanes = { quad: [q, nq], tri: [t, nt], stroke: [s, ns], glyph: [g, ng], image: [i, ni], clip: [c, nc] }
    },
    browser_step(kind, first, count, slot) { frame.steps.push([kinds[kind], first, count, slot + 1]) },
    browser_finish() {
      const { lanes, steps, w, h, scale, clear } = frame
      frame = null
      return Number(draw.submit(ordered(memory().buffer, lanes, steps), w, h, scale, clear))
    },
  }
  return { imports, close }
}
