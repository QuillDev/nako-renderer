// Draws a gfx.Scene with WebGPU. gfx/mesh.wgsl, cull.wgsl and depth.wgsl are the shaders, as on Vulkan.
const DEPTH = 'depth32float'
// No card asks for uniform offsets coarser than this.
const STEP = 256
const POSE = 16384, SPOT = 48, LOOK = 256, DETAILS = 4, CALL = 20, CALLS = DETAILS * CALL
// The indirect draws come first in `picked`, then a list of places in the crowd for each detail.
const SHOWN = 256
// A corner is a gfx.MeshPoint.
const CORNER = { arrayStride: 72, attributes: [['float32x3', 0], ['float32x3', 12], ['float32x2', 24], ['float32', 32], ['float32', 36], ['float32x4', 40], ['float32x4', 56]].map(([format, offset], shaderLocation) => ({ format, offset, shaderLocation })) }
const MEMBER = { arrayStride: 4, stepMode: 'instance', attributes: [{ format: 'uint32', offset: 0, shaderLocation: 7 }] }
// Finding what is hidden takes about as long on a phone as drawing 14,000 more cubes. A city this big has that many in view.
const MANY = 240000
// By number, as `PASSES` in renderer.blood names them.
export const PART = { pick: 0, models: 1, crowds: 2, edges: 3, crowdEdges: 4, depth: 5, again: 6, smooth: 7, show: 8 }

// `format` is how the shaders see a picture and `stored` how the canvas keeps it.
export function createScenes(device, format, stored, { mesh, cull, depth }, { layout: pictureLayout, picture, keep }) {
  const V = GPUShaderStage.VERTEX, F = GPUShaderStage.FRAGMENT, C = GPUShaderStage.COMPUTE, U = GPUBufferUsage
  const groupLayout = entries => device.createBindGroupLayout({ entries })
  const uniform = (binding, visibility, hasDynamicOffset = false) => ({ binding, visibility, buffer: { hasDynamicOffset } })
  const store = (binding, visibility, type = 'read-only-storage') => ({ binding, visibility, buffer: { type } })
  const meshLayout = groupLayout([uniform(0, V | F), uniform(1, V | F, true), uniform(2, V, true)])
  const crowdLayout = groupLayout([uniform(0, V | F), uniform(1, V | F, true), store(3, V)])
  const pickLayout = groupLayout([uniform(0, C, true), store(1, C), store(2, C, 'storage'), store(3, C, 'storage'), store(4, C, 'storage'), store(5, C)])
  const layout = own => device.createPipelineLayout({ bindGroupLayouts: own })
  const module = device.createShaderModule({ code: mesh })
  const compute = (code, entryPoint, own) => device.createComputePipeline({ layout: layout([own]), compute: { module: code, entryPoint } })
  const deepen = device.createShaderModule({ code: depth })
  const pick = compute(device.createShaderModule({ code: cull }), 'cull', pickLayout)
  const variants = {}
  function pipelines(samples) {
    const levelLayout = groupLayout([uniform(0, C, true), store(1, C, 'storage'), { binding: 2, visibility: C, texture: { sampleType: 'depth', multisampled: samples > 1 } }])
    const pipe = (vs, fs, own, buffers, cullMode) => device.createRenderPipeline({
      layout: layout([own, pictureLayout, pictureLayout]),
      vertex: { module, entryPoint: vs, buffers }, fragment: { module, entryPoint: fs, targets: [{ format }] },
      primitive: { cullMode }, multisample: { count: samples }, depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    })
    const crowdPipe = (fs, cullMode) => pipe('crowd_vs', fs, crowdLayout, [CORNER, MEMBER], cullMode)
    // The outline is the inside of a slightly larger shell, so it drops the faces towards the viewer.
    const pipes = {
      mesh: pipe('mesh_vs', 'mesh_fs', meshLayout, [CORNER], 'none'),
      edge: pipe('edge_vs', 'edge_fs', meshLayout, [CORNER], 'front'),
      crowdEdge: pipe('crowd_edge_vs', 'edge_fs', crowdLayout, [CORNER, MEMBER], 'front'),
      crowd: [crowdPipe('crowd_fs', 'none'), crowdPipe('crowd_fs', 'back'), crowdPipe('crowd_plain_fs', 'none'), crowdPipe('crowd_plain_fs', 'back')],
    }
    // Only the depth, of an open crowd and of a closed one.
    const depthPipe = cullMode => device.createRenderPipeline({
      layout: layout([crowdLayout]), vertex: { module, entryPoint: 'crowd_vs', buffers: [CORNER, MEMBER] },
      primitive: { cullMode }, multisample: { count: samples }, depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    })
    const ahead = [depthPipe('none'), depthPipe('back')]
    const levels = [compute(deepen, samples > 1 ? 'depth_first' : 'depth_single', levelLayout), compute(deepen, 'depth_next', levelLayout)]
    return { ...pipes, ahead, levels, levelLayout }
  }

  const buffer = (size, usage) => device.createBuffer({ size, usage })
  const shapes = new Map(), crowds = new Map(), lists = {}
  const about = buffer(80, U.UNIFORM | U.COPY_DST)
  let target = null, next = null, meshGroup = null
  /** Sends a list, in a bigger buffer when it no longer fits. */
  function send(name, bytes, usage = U.UNIFORM) {
    if (!lists[name] || lists[name].size < bytes.byteLength) {
      lists[name]?.destroy()
      lists[name] = buffer(Math.ceil(bytes.byteLength * 1.5 / STEP) * STEP, usage | U.COPY_DST)
      meshGroup = null
      for (const c of crowds.values()) c.draw = c.pick = null
    }
    device.queue.writeBuffer(lists[name], 0, bytes)
  }
  const bind = (own, entries) => device.createBindGroup({ layout: own, entries: entries.map(([binding, resource]) => ({ binding, resource })) })

  function dropTarget() {
    if (!target) return
    for (const own of [target.color, target.depth, target.tested, target.shown, target.deep, target.sizes]) own?.destroy()
    target = null
    for (const c of crowds.values()) c.pick = null
  }
  /** The scene is `w` by `h`, and goes into a picture `wide` by `high`. */
  function fit(w, h, wide, high, hides, direct, split) {
    const { samples } = next
    if (target?.samples === samples && target.w === w && target.h === h && target.wide === wide && target.high === high && target.hides === hides && target.direct === direct && !(target.brief && split)) return
    dropTarget()
    const T = GPUTextureUsage, image = (own, usage, size = [wide, high]) => device.createTexture({ size, format: own, viewFormats: own === stored ? [format] : [], sampleCount: samples, usage })
    const pipes = variants[samples] ??= pipelines(samples)
    target = { w, h, wide, high, hides, direct, samples, pipes, look: [w, h], shown: null, steps: [] }
    // One pass never leaves a phone's tile memory, so it needs no other.
    target.brief = split ? 0 : T.TRANSIENT_ATTACHMENT ?? 0
    // A brief texture can't be seen in another format.
    if (samples > 1) target.color = image(direct ? stored : format, T.RENDER_ATTACHMENT | (direct ? 0 : target.brief))
    target.depth = image(DEPTH, T.RENDER_ATTACHMENT | target.brief)
    if (!hides) { target.deep = buffer(4, U.STORAGE); return }
    // Four samples of half the size are one for each pixel. With one sample, test at full size.
    let [x, y, source, start] = [samples > 1 ? w + 1 >> 1 : w, samples > 1 ? h + 1 >> 1 : h, 0, 0]
    target.look = [x, y]
    target.tested = image(DEPTH, T.RENDER_ATTACHMENT | T.TEXTURE_BINDING, target.look)
    const sizes = []
    do {
      const row = new Uint32Array(STEP / 4)
      row.set([x, y, source, start])
      sizes.push(...row)
      x = x + 1 >> 1; y = y + 1 >> 1
      target.steps.push([x + 7 >> 3, y + 7 >> 3])
      source = start; start += x * y
    } while (x > 1 || y > 1)
    target.deep = buffer(start * 4, U.STORAGE)
    target.sizes = buffer(sizes.length * 4, U.UNIFORM | U.COPY_DST)
    device.queue.writeBuffer(target.sizes, 0, new Uint32Array(sizes))
    target.levels = bind(pipes.levelLayout, [[0, { buffer: target.sizes, size: 16 }], [1, { buffer: target.deep }], [2, target.tested.createView()]])
  }
  function shown() {
    if (!target.shown) {
      target.shown = device.createTexture({ size: [target.w, target.h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING })
      keep(next.slot, target.shown)
    }
    return target.shown.createView()
  }

  function drawMeshes(pass, outline) {
    pass.setPipeline(outline ? target.pipes.edge : target.pipes.mesh)
    next.draws.forEach((d, i) => {
      const shape = shapes.get(d.mesh)
      if (!shape || outline && !d.outlined) return
      pass.setBindGroup(0, meshGroup, [i * STEP, d.pose * POSE])
      pass.setBindGroup(1, picture(d.picture)); pass.setBindGroup(2, picture(d.shade))
      pass.setVertexBuffer(0, shape.points); pass.setIndexBuffer(shape.indices, 'uint32')
      pass.drawIndexed(shape.count)
    })
  }
  function drawCrowds(pass, outline) {
    for (const d of next.crowds) {
      if (outline && !d.outlined) continue
      pass.setPipeline(outline ? target.pipes.crowdEdge : target.pipes.crowd[d.kind])
      pass.setBindGroup(0, d.own.draw, [d.at * STEP])
      pass.setBindGroup(1, picture(d.picture)); pass.setBindGroup(2, picture(d.shade))
      drawDetails(pass, d)
    }
  }
  function drawDetails(pass, d) {
    d.details.forEach((mesh, k) => {
      const shape = shapes.get(mesh)
      if (!shape) return
      pass.setVertexBuffer(0, shape.points); pass.setIndexBuffer(shape.indices, 'uint32')
      pass.setVertexBuffer(1, d.own.picked, SHOWN + k * d.own.count * 4, d.own.count * 4)
      pass.drawIndexedIndirect(d.own.picked, k * CALL)
    })
  }

  return {
    waits: () => !!next,
    reset() {
      dropTarget()
      for (const s of shapes.values()) { s.points.destroy(); s.indices.destroy() }
      for (const c of crowds.values()) for (const own of [c.spots, c.picked, c.seen]) own.destroy()
      shapes.clear(); crowds.clear(); next = null
    },
    mesh(slot, points, indices, bounds) {
      const old = shapes.get(slot)
      if (old) { old.points.destroy(); old.indices.destroy(); shapes.delete(slot) }
      if (!points.length) return
      const own = { points: buffer(points.byteLength, U.VERTEX | U.COPY_DST), indices: buffer(indices.byteLength, U.INDEX | U.COPY_DST), count: indices.byteLength / 4, bounds: bounds.slice() }
      device.queue.writeBuffer(own.points, 0, points)
      device.queue.writeBuffer(own.indices, 0, indices)
      shapes.set(slot, own)
    },
    crowd(slot, spots) {
      const count = spots.byteLength / SPOT
      let own = crowds.get(slot)
      if (own && own.count !== count) {
        for (const one of [own.spots, own.picked, own.seen]) one.destroy()
        crowds.delete(slot); own = null
      }
      if (!count) return
      if (!own) {
        // `seen` starts at zero: nothing showed before the first frame.
        own = { count, spots: buffer(count * SPOT, U.STORAGE | U.COPY_DST), picked: buffer(SHOWN + DETAILS * count * 4, U.STORAGE | U.INDIRECT | U.VERTEX | U.COPY_DST | U.COPY_SRC), seen: buffer(count * 4, U.STORAGE | U.COPY_DST) }
        crowds.set(slot, own)
      }
      device.queue.writeBuffer(own.spots, 0, spots)
    },
    respot(slot, from, spots) { device.queue.writeBuffer(crowds.get(slot).spots, from * SPOT, spots) },

    /** Sends what one frame shows. The arrays are Blood's and only last for this call. */
    prepare({ slot, view, sun, background, sight, insts, draws, crowds: many, joints, w, h, samples = 4 }) {
      const first = new Float32Array(20)
      first.set(view); first.set(sun, 16)
      device.queue.writeBuffer(about, 0, first)
      const count = insts.byteLength / 128, spread = new Uint8Array(Math.max(1, count) * STEP)
      for (let i = 0; i < count; i++) spread.set(insts.subarray(i * 128, (i + 1) * 128), i * STEP)
      send('insts', spread); send('poses', joints)
      let spots = 0
      for (let i = 0; i < many.length; i += 13) spots += crowds.get(many[i])?.count ?? 0
      const hides = spots >= MANY
      next = { slot, w, h, samples, background: [...background], hides, draws: [], crowds: [], calls: 0, triangles: 0 }
      for (let i = 0; i < draws.length; i += 5) {
        const [mesh, picture, shade, outlined, pose] = draws.subarray(i, i + 5), times = outlined ? 2 : 1
        const n = shapes.get(mesh)?.count
        next.draws.push({ mesh, picture, shade, outlined, pose })
        if (n) { next.calls += times; next.triangles += n / 3 * times }
      }
      const total = many.length / 13, looks = new ArrayBuffer(Math.max(1, total) * 2 * STEP), fresh = new Uint32Array(Math.max(1, total) * CALLS / 4)
      const least = new Float32Array(many.buffer, many.byteOffset, many.length)
      for (let i = 0; i < total; i++) {
        const row = many.subarray(i * 13, i * 13 + 13), own = crowds.get(row[0])
        if (!own) continue
        const details = [...row.subarray(5, 5 + row[4])], bounds = shapes.get(details[0])?.bounds ?? new Float32Array(8)
        const outlined = row[3] & 1
        details.forEach((mesh, k) => { fresh[(i * CALLS + k * CALL) / 4] = shapes.get(mesh)?.count ?? 0 })
        for (const late of [0, 1]) {
          const f = new Float32Array(looks, (i * 2 + late) * STEP, LOOK / 4), u = new Uint32Array(f.buffer, f.byteOffset, f.length)
          f.set(sight); f.set(bounds.subarray(0, 4), 28); f.set(least.subarray(i * 13 + 9, i * 13 + 13), 32)
          f.set(view, 36); f.set(bounds.subarray(4), 52)
          if (!outlined) f[55] = 0
          // 2 picks everything in view in one go.
          u.set([own.count, details.length, own.count, hides ? late : 2], 56)
        }
        next.crowds.push({ own, at: draws.length / 5 + i, look: i, picture: row[1], shade: row[2], outlined, kind: row[3] >> 1, details })
        next.calls += details.length * ((outlined ? 2 : 1) + (hides && row[3] & 4 ? 1 : 0))
      }
      next.looks = looks
      send('fresh', fresh, U.COPY_SRC)
    },

    /** Gets ready to draw into a picture `wide` by `high`. */
    place({ wide, high, view }, split) {
      fit(next.w, next.h, wide, high, next.hides, !!view, split)
      for (let at = 0; at < next.looks.byteLength; at += STEP) new Uint32Array(next.looks, at).set(target.look, 60)
      send('looks', new Uint8Array(next.looks))
      meshGroup ??= bind(meshLayout, [[0, { buffer: about }], [1, { buffer: lists.insts, size: 128 }], [2, { buffer: lists.poses, size: POSE }]])
      for (const { own } of next.crowds) {
        own.draw ??= bind(crowdLayout, [[0, { buffer: about }], [1, { buffer: lists.insts, size: 128 }], [3, { buffer: own.spots }]])
        own.pick ??= bind(pickLayout, [[0, { buffer: lists.looks, size: LOOK }], [1, { buffer: own.spots }], [2, { buffer: own.picked, offset: SHOWN }], [3, { buffer: own.picked, size: CALLS }], [4, { buffer: own.seen }], [5, { buffer: target.deep }]])
      }
    },

    /** The scene that waits to be drawn. */
    about: () => next,
    /** `straight` is where the scene goes on the canvas when that is all the frame shows. Then it needs no picture of its own. */
    draw(encoder, clock, straight) {
      const at = straight ?? { x: 0, y: 0, wide: next.w, high: next.h }
      this.place(at, clock.detailed)
      const output = straight?.view ?? shown()
      const view = target.color?.createView({ format }) ?? output
      const [r, g, b, a] = next.background
      const pickAll = (late, part, counts = true) => {
        if (!next.crowds.length) return
        for (const d of next.crowds) encoder.copyBufferToBuffer(lists.fresh, d.look * CALLS, d.own.picked, 0, CALLS)
        const pass = encoder.beginComputePass(clock.pass(part))
        pass.setPipeline(pick)
        for (const d of next.crowds) {
          pass.setBindGroup(0, d.own.pick, [(d.look * 2 + late) * STEP])
          pass.dispatchWorkgroups(Math.ceil(d.own.count / 64))
        }
        pass.end()
        if (counts) for (const d of next.crowds) clock.count(encoder, d.own.picked, d.outlined ? 2 : 1)
      }
      // Colour and depth stay in a phone's tile memory unless a later pass needs them.
      const paint = (part, first, last, run) => {
        const resolveTarget = last && target.color ? output : undefined
        const pass = encoder.beginRenderPass({
          ...clock.pass(part),
          colorAttachments: [{ view, resolveTarget, loadOp: first ? 'clear' : 'load', clearValue: { r, g, b, a }, storeOp: resolveTarget ? 'discard' : 'store' }],
          depthStencilAttachment: { view: target.depth.createView(), depthLoadOp: first ? 'clear' : 'load', depthClearValue: 1, depthStoreOp: last ? 'discard' : 'store' },
        })
        pass.setViewport(at.x, at.y, next.w, next.h, 0, 1)
        run(pass)
        pass.end()
      }
      pickAll(0, PART.pick, !next.hides)
      if (next.hides) {
        // What showed last frame most likely shows now and hides much of the rest.
        const pass = encoder.beginRenderPass({ ...clock.pass(PART.depth), colorAttachments: [], depthStencilAttachment: { view: target.tested.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' } })
        for (const d of next.crowds) {
          // Pictures can have holes.
          if (!(d.kind & 2)) continue
          pass.setPipeline(target.pipes.ahead[d.kind & 1])
          pass.setBindGroup(0, d.own.draw, [d.at * STEP])
          drawDetails(pass, d)
        }
        pass.end()
        const sum = encoder.beginComputePass(clock.pass(PART.depth))
        target.steps.forEach(([x, y], i) => {
          sum.setPipeline(target.pipes.levels[Math.min(i, 1)])
          sum.setBindGroup(0, target.levels, [i * STEP])
          sum.dispatchWorkgroups(x, y)
        })
        sum.end()
        // All that shows is picked again, not only what the first round missed.
        for (const d of next.crowds) encoder.clearBuffer(d.own.seen)
        pickAll(1, PART.again)
      }
      const parts = [[PART.models, pass => drawMeshes(pass, false)]]
      if (next.crowds.length) parts.push([PART.crowds, pass => drawCrowds(pass, false)])
      if (next.draws.some(d => d.outlined)) parts.push([PART.edges, pass => drawMeshes(pass, true)])
      if (next.crowds.some(d => d.outlined)) parts.push([PART.crowdEdges, pass => drawCrowds(pass, true)])
      // One pass is quickest. Parts can only be timed apart in passes of their own.
      if (clock.detailed) {
        parts.forEach(([part, run], i) => paint(part, i === 0, !target.color && i === parts.length - 1, run))
        if (target.color) paint(PART.smooth, false, true, () => {})
      } else paint(PART.models, true, true, pass => { for (const [, run] of parts) run(pass) })
      clock.scene(next.calls, next.triangles, target.samples)
      next = null
    },
  }
}
