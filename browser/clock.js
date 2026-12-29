// What a frame took on the graphics card, part by part. It only measures frames someone asked about.
const PARTS = 13, MOST = 32, CALL = 20, CALLS = 80
/** The size of the scene's crowds, twice for the two times they are picked. */
const COUNTS = 256 * 2 * CALLS

export function createClock(device) {
  const has = device.features.has('timestamp-query'), U = GPUBufferUsage
  const last = { samples: 1, ms: -1, detailed: false, rough: !has, calls: 0, triangles: 0, spots: 0, parts: Array(PARTS).fill(-1) }
  const free = []
  let set, asked = 0, wanted = 0, made = 0, frame = null, came = 0
  function take() {
    if (free.length) return free.pop()
    // The card answers a few frames later. When it is slower than that, some frames go unmeasured.
    if (made === 4) return null
    made++
    return { raw: device.createBuffer({ size: MOST * 16, usage: U.QUERY_RESOLVE | U.COPY_SRC }), read: device.createBuffer({ size: MOST * 16 + COUNTS, usage: U.MAP_READ | U.COPY_DST }) }
  }
  function settle({ own, detailed, parts, times, calls, triangles }) {
    const all = own.read.getMappedRange()
    if (parts.length) {
      const stamps = new BigUint64Array(all, 0, parts.length * 2)
      last.parts.fill(-1); last.ms = 0; last.detailed = detailed
      // A phone can begin a pass before the one ahead of it ends. That time counts once, for the earlier one.
      let end = 0n
      parts.forEach((part, i) => {
        const from = stamps[i * 2] > end ? stamps[i * 2] : end, to = stamps[i * 2 + 1]
        const ms = to > from ? Number(to - from) / 1e6 : 0
        if (to > end) end = to
        last.parts[part] = Math.max(0, last.parts[part]) + ms
        last.ms += ms
      })
    }
    last.calls = calls; last.triangles = triangles; last.spots = 0
    const counts = new Uint32Array(all, MOST * 16)
    times.forEach((many, i) => {
      for (let k = 0; k < CALLS / CALL; k++) {
        const at = (i * CALLS + k * CALL) / 4
        last.spots += counts[at + 1]
        last.triangles += counts[at] / 3 * counts[at + 1] * many
      }
    })
  }
  return {
    get detailed() { return !!frame?.detailed },
    ask(detailed) { asked = detailed ? 2 : 1; return last },
    start() { wanted = asked; asked = 0 },
    begin() {
      last.samples = 1
      const own = wanted ? take() : null
      frame = own && { own, detailed: has && wanted > 1, parts: [], times: [], calls: 0, triangles: 0 }
    },
    /** What to add to a pass's description to time it. */
    pass(part) {
      if (!has || !frame || frame.parts.length === MOST) return {}
      set ??= device.createQuerySet({ type: 'timestamp', count: MOST * 2 })
      const i = frame.parts.push(part) - 1
      return { timestampWrites: { querySet: set, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 } }
    },
    count(encoder, picked, times) { if (frame) encoder.copyBufferToBuffer(picked, 0, frame.own.read, MOST * 16 + (frame.times.push(times) - 1) * CALLS, CALLS) },
    scene(calls, triangles, samples) {
      last.samples = samples
      if (frame) Object.assign(frame, { calls, triangles })
    },
    end(encoder) {
      const n = frame?.parts.length
      if (!n) return
      encoder.resolveQuerySet(set, 0, n * 2, frame.own.raw, 0)
      encoder.copyBufferToBuffer(frame.own.raw, 0, frame.own.read, 0, n * 16)
    },
    /** Without a timer, the card was busy with a frame since it was sent or since the one before it came back. */
    back(sent) { const now = performance.now(); if (!has) last.ms = now - Math.max(sent, came); came = now },
    sent() {
      if (!frame) return
      const one = frame
      frame = null
      // It fails only when the device is gone.
      one.own.read.mapAsync(GPUMapMode.READ).then(() => { settle(one); one.own.read.unmap(); free.push(one.own) }, () => {})
    },
  }
}
