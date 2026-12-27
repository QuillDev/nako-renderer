import { openRenderer } from './renderer.js'
import { ordered } from './frame.js'
import { ATLAS } from './text.js'

// gfx.Kind.index, in order. WASM pointers belong to this frame, not to a particular
// ArrayBuffer: memory can grow between collecting the ranges and submitting them.
const kinds = ['quad', 'hole', 'tri', 'glyph', 'stroke', 'image']

// With `needsGpu` it returns null without WebGPU, and the canvas is still free for WebGL.
// With `restored` a lost card is opened again, and `restored` runs when the app can draw.
export async function openBrowser(canvas, memory, onLost = console.error, { needsGpu = false, restored } = {}) {
  let offscreen = false, active = false, closed = false, ended = false, frame, draw
  const open = needsGpu => openRenderer(canvas, { scenes: true, needsGpu, async lost(error) {
    // The app must open again, since everything it sent is gone.
    closed = true; active = false; frame = null; draw.close()
    if (!restored) return onLost(error)
    // A canvas that was WebGPU's can't become a 2D one.
    const next = await open(true).catch(() => null)
    if (!next) return onLost(error)
    if (ended) return next.close()
    draw = next; closed = false; restored()
  } })
  draw = await open(needsGpu)
  if (!draw) return null
  function close() { ended = closed = true; draw.close() }
  const bytes = (p, n) => new Uint8Array(memory().buffer, p >>> 0, n >>> 0), floats = (p, n) => new Float32Array(memory().buffer, p >>> 0, n), words = (p, n) => new Uint32Array(memory().buffer, p >>> 0, n)
  const ready = () => active && !closed && draw.ready()
  const imports = {
    browser_ready: () => Number(ready()),
    browser_submitted: () => BigInt(draw.submitted?.() ?? 0),
    browser_completed: () => BigInt(draw.completed?.() ?? 0),
    browser_gpu: () => Number(draw.gpu),
    browser_open(memoryTarget) {
      if (closed || active || !draw.ready()) return 0
      offscreen = !!memoryTarget
      active = true
      return 1
    },
    browser_close() { if (active) draw.reset(); active = false; frame = null },
    browser_readback(p, n) {
      if (!ready()) return 2
      return draw.readback(bytes(p, n))
    },
    browser_picture(slot, p, w, h) {
      if (!active) return 0
      // Image zero means allocate in the host API; gfx slots start at zero.
      if (!w || !h) { draw.release(slot + 1); return 1 }
      return draw.image(slot + 1, new Uint8Array(memory().buffer, p >>> 0, w * h * 4), w, h)
    },
    browser_mesh(slot, p, np, i, ni, bounds) { if (active) draw.scenes.mesh(slot, bytes(p, np * 72), words(i, ni), floats(bounds, 8)) },
    browser_crowd(slot, p, n) { if (active) draw.scenes.crowd(slot, bytes(p, n * 48)) },
    browser_respot(slot, from, p, n) { if (active) draw.scenes.respot(slot, from, bytes(p, n * 48)) },
    browser_scene(slot, w, h, look, insts, ni, draws, nd, crowds, nc, joints, nj, samples) {
      const f = floats(look, 52)
      draw.scenes.prepare({ slot: slot + 1, w, h, samples, view: f.subarray(0, 16), sun: f.subarray(16, 20), background: f.subarray(20, 24), sight: f.subarray(24, 52), insts: bytes(insts, ni * 128), draws: words(draws, nd), crowds: words(crowds, nc), joints: floats(joints, nj) })
    },
    browser_card: (p, n) => new TextEncoder().encodeInto(draw.card, bytes(p, n)).written,
    browser_report(detailed, p) {
      const r = draw.report(detailed)
      floats(p, 15).set([r.ms, r.calls, r.triangles, r.spots, Number(r.rough), Number(r.detailed), ...r.parts])
      return r.samples
    },
    browser_atlas(p) { if (active) draw.atlas(new Uint8Array(memory().buffer, p >>> 0, ATLAS * ATLAS)) },
    browser_begin(width, height, w, h, scale, clear) {
      if (!ready()) return 2
      if (draw.busy()) return 0
      if (!offscreen) {
        if (canvas.width !== width) canvas.width = width
        if (canvas.height !== height) canvas.height = height
      }
      if (!draw.target(offscreen, width, height)) return 2
      draw.start?.()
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
