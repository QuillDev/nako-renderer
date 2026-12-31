import { openRenderer } from './renderer.js'
import { ordered } from './frame.js'
import { SUN } from './scene.js'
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
    browser_available: () => Number(!closed && draw.ready()),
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
    browser_picture(slot, p, w, h, fine) {
      if (!active) return 0
      // Image zero means allocate in the host API; gfx slots start at zero.
      if (!w || !h) { draw.release(slot + 1); return 1 }
      return draw.image(slot + 1, new Uint8Array(memory().buffer, p >>> 0, w * h * 4), w, h, fine)
    },
    browser_mesh(slot, p, np, i, ni) { if (active) draw.scenes.mesh(slot, bytes(p, np * 72), words(i, ni)) },
    browser_crowd(slot, p, n) { if (active) draw.scenes.crowd(slot, bytes(p, n * 48)) },
    browser_respot(slot, from, p, n) { if (active) draw.scenes.respot(slot, from, bytes(p, n * 48)) },
    browser_smooths: () => Number(draw.smooths),
    browser_depth_limit: () => draw.scenes.depthLimit,
    browser_scene(slot, w, h, samples, direct, x, y, view, insts, ni, joints, nj, looks, nl, fresh, nc, wide, high, size, levels, nz) {
      return draw.scene({ slot, w, h, samples, direct, x, y, about: floats(view, 60), mirrored: floats(view + 240, 60), background: floats(view + 480, 4), bloom: floats(view + 496, 1)[0],
        insts: bytes(insts, ni * 256), joints: floats(joints, nj), looks: bytes(looks, nl * 256), fresh: bytes(fresh, nc * 20),
        look: [wide, high], size, levels: bytes(levels, nz * 256) })
    },
    browser_suns: (numbers, views, n, stands, ns) => draw.scenes.suns(floats(numbers, SUN / 4), floats(views, n * 60), bytes(stands, ns * 256)),
    browser_shade: (part, whole) => draw.scenes.shade(part, whole),
    browser_sun: (i, x, y, w, h) => draw.scenes.sun(i, x, y, w, h),
    browser_cast: (mesh, at, pose, picture) => draw.scenes.cast(mesh, at, pose, picture),
    browser_reset_calls: (slot, from, clear) => draw.scenes.resetCalls(slot, from, clear),
    browser_compute: part => draw.scenes.compute(part),
    browser_pick: (slot, at, groups) => draw.scenes.pick(slot, at, groups),
    browser_count: (slot, times) => draw.scenes.count(slot, times),
    browser_depth: part => draw.scenes.depth(part),
    browser_reduce: (at, x, y) => draw.scenes.reduce(at, x, y),
    browser_paint: (part, first, last) => draw.scenes.paint(part, first, last),
    browser_mirror: part => draw.scenes.mirror(part),
    browser_model: (mesh, at, pose, picture, shade, light, pipe) => draw.scenes.model(mesh, at, pose, picture, shade, light, pipe),
    browser_bind_crowd: (slot, at, picture, shade, pipe) => draw.scenes.bindCrowd(slot, at, picture, shade, pipe),
    browser_detail: (mesh, k) => draw.scenes.detail(mesh, k),
    browser_end_pass: () => draw.scenes.endPass(),
    browser_bloom: part => draw.scenes.bloom(part),
    browser_end_scene: (calls, triangles) => draw.scenes.endScene(calls, triangles),
    browser_card: (p, n) => new TextEncoder().encodeInto(draw.card, bytes(p, n)).written,
    browser_report(detailed, p) {
      const r = draw.report(detailed)
      floats(p, 19).set([r.ms, r.calls, r.triangles, r.spots, Number(r.rough), Number(r.detailed), ...r.parts])
      return r.samples
    },
    browser_atlas(p, from, to) { if (active) draw.atlas(bytes((p >>> 0) + from * ATLAS, (to - from) * ATLAS), from, to) },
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
