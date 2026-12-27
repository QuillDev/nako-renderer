// gfx/frame.blood storage buffers, plus the UI adapter's unshaped text runs.
export const STRIDE = { quad: 80, tri: 64, stroke: 64, glyph: 32, image: 64, clip: 32, run: 64 }
export const NO_CLIP = 0xffffffff, QUAD_CLIP_INDEX = 32

function view(bytes) {
  return { bytes, mem: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) }
}

// gfx.Driver has already put the steps in draw order. Borrow the buffers until submission.
export function ordered(buffer, lanes, steps) {
  const frame = { steps }
  for (const [kind, [at, n]] of Object.entries(lanes)) {
    frame[kind] = view(new Uint8Array(buffer, at >>> 0, n * STRIDE[kind]))
  }
  return frame
}

// UI frames arrive in separate lanes. Group by layer and band, preserving order within each.
function lane(mem, [at, n], size, keyOf) {
  const keys = [], order = []
  let sorted = true
  for (let i = 0; i < n; i++) {
    const key = keyOf(at + i * size)
    if (key < 0) { sorted = false; continue }
    if (order.length && key < keys[order[order.length - 1]]) sorted = false
    keys[i] = key
    order.push(i)
  }
  if (!sorted) order.sort((a, b) => keys[a] - keys[b])
  const from = new Uint8Array(mem.buffer, at, n * size), parts = new Map()
  const bytes = sorted ? from : new Uint8Array(order.length * size)
  order.forEach((i, to) => {
    if (!sorted) bytes.set(from.subarray(i * size, (i + 1) * size), to * size)
    const part = parts.get(keys[i])
    if (part) part[1]++
    else parts.set(keys[i], [to, 1])
  })
  return { ...view(bytes), parts, order }
}

// Join consecutive images of one texture, quads of one kind or glyphs of one atlas.
export function groups(first, count, key, emit) {
  const end = first + count
  for (let i = first, j; i < end; i = j) {
    const value = key(i)
    for (j = i + 1; j < end && key(j) === value; j++);
    emit(value, i, j - i)
  }
}

export function prepare(buffer, f) {
  const mem = new DataView(buffer), u = p => mem.getUint32(p, true)
  const band = flags => (flags & 4 ? 256 : 0) | (flags >>> 8 & 255)
  const flagged = o => p => {
    const v = u(p + o)
    return (v & QUAD_CLIP_INDEX) && v >>> 16 >= f.clips[1] ? -1 : band(v)
  }
  const meta = o => p => u(p + 48) === NO_CLIP || u(p + 48) < f.clips[1] ? band(u(p + o)) : -1
  const quad = lane(mem, f.quads, STRIDE.quad, flagged(36))
  const tri = lane(mem, f.tris, STRIDE.tri, meta(52))
  const image = lane(mem, f.images, STRIDE.image, flagged(60))
  const stroke = lane(mem, f.strokes, STRIDE.stroke, meta(56))
  const run = lane(mem, f.runs, STRIDE.run, p => {
    const a = mem.getUint8(p + 43)
    return (a & 128 ? 256 : 0) | ((a & 0x48) === 0x48 ? u(p + 20) & 255 : 0)
  })
  const clips = Array.from(new Float32Array(buffer.slice(f.clips[0], f.clips[0] + f.clips[1] * STRIDE.clip)))
  const steps = [], keys = new Set()
  for (const lane of [quad, tri, image, stroke, run]) for (const key of lane.parts.keys()) keys.add(key)
  for (const key of [...keys].sort((a, b) => a - b)) {
    if (quad.parts.has(key)) groups(...quad.parts.get(key), i => quad.mem.getUint32(i * STRIDE.quad + 32, true) === 1,
      (hole, i, n) => steps.push([hole ? 'hole' : 'quad', i, n]))
    if (tri.parts.has(key)) steps.push(['tri', ...tri.parts.get(key)])
    if (image.parts.has(key)) groups(...image.parts.get(key), i => image.mem.getUint32(i * STRIDE.image + 56, true),
      (id, i, n) => steps.push(['image', i, n, id]))
    if (stroke.parts.has(key)) steps.push(['stroke', ...stroke.parts.get(key)])
    if (run.parts.has(key)) steps.push(['run', ...run.parts.get(key)])
  }
  return { quad, tri, image, stroke, run, steps, clips, text: new Uint8Array(buffer, ...f.text), clipCount: f.clips[1] }
}
