// Draws a gfx.Scene with WebGPU. gfx/mesh.wgsl, cull.wgsl and depth.wgsl are the shaders, as on Vulkan.
const SAMPLES = 4, DEPTH = 'depth32float'
// No card asks for uniform offsets coarser than this.
const STEP = 256
const POSE = 16384, SPOT = 48, LOOK = 256, DETAILS = 4, CALL = 20, CALLS = DETAILS * CALL
// The indirect draws come first in `picked`, then a list of places in the crowd for each detail.
const SHOWN = 256
// A corner is a gfx.MeshPoint.
const CORNER = { arrayStride: 72, attributes: [['float32x3', 0], ['float32x3', 12], ['float32x2', 24], ['float32', 32], ['float32', 36], ['float32x4', 40], ['float32x4', 56]].map(([format, offset], shaderLocation) => ({ format, offset, shaderLocation })) }
const MEMBER = { arrayStride: 4, stepMode: 'instance', attributes: [{ format: 'uint32', offset: 0, shaderLocation: 7 }] }
// By number, as `PASSES` in renderer.blood names them.
export const PART = { pick: 0, models: 1, crowds: 2, edges: 3, crowdEdges: 4, depth: 5, again: 6, smooth: 7, show: 8 }

export function createScenes(device, format, { mesh, cull, depth }, { layout: pictureLayout, picture, keep }) {
  const V = GPUShaderStage.VERTEX, F = GPUShaderStage.FRAGMENT, C = GPUShaderStage.COMPUTE, U = GPUBufferUsage
  const groupLayout = entries => device.createBindGroupLayout({ entries })
  const uniform = (binding, visibility, hasDynamicOffset = false) => ({ binding, visibility, buffer: { hasDynamicOffset } })
  const store = (binding, visibility, type = 'read-only-storage') => ({ binding, visibility, buffer: { type } })
  const meshLayout = groupLayout([uniform(0, V | F), uniform(1, V | F, true), uniform(2, V, true)])
  const crowdLayout = groupLayout([uniform(0, V | F), uniform(1, V | F, true), store(3, V)])
  const pickLayout = groupLayout([uniform(0, C, true), store(1, C), store(2, C, 'storage'), store(3, C, 'storage'), store(4, C, 'storage'), store(5, C)])
  const levelLayout = groupLayout([uniform(0, C, true), store(1, C, 'storage'), { binding: 2, visibility: C, texture: { sampleType: 'depth', multisampled: true } }])
  const layout = own => device.createPipelineLayout({ bindGroupLayouts: own })
  const module = device.createShaderModule({ code: mesh })
  const pipe = (vs, fs, own, buffers, cullMode) => device.createRenderPipeline({
    layout: layout([own, pictureLayout, pictureLayout]),
    vertex: { module, entryPoint: vs, buffers }, fragment: { module, entryPoint: fs, targets: [{ format }] },
    primitive: { cullMode }, multisample: { count: SAMPLES }, depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
  })
  const crowdPipe = (fs, cullMode) => pipe('crowd_vs', fs, crowdLayout, [CORNER, MEMBER], cullMode)
  // The outline is the inside of a slightly larger shell, so it drops the faces towards the viewer.
  const pipes = {
    mesh: pipe('mesh_vs', 'mesh_fs', meshLayout, [CORNER], 'none'),
    edge: pipe('edge_vs', 'edge_fs', meshLayout, [CORNER], 'front'),
    crowdEdge: pipe('crowd_edge_vs', 'edge_fs', crowdLayout, [CORNER, MEMBER], 'front'),
    crowd: [crowdPipe('crowd_fs', 'none'), crowdPipe('crowd_fs', 'back'), crowdPipe('crowd_plain_fs', 'none'), crowdPipe('crowd_plain_fs', 'back')],
  }
  const compute = (code, entryPoint, own) => device.createComputePipeline({ layout: layout([own]), compute: { module: code, entryPoint } })
  const deepen = device.createShaderModule({ code: depth })
  const pick = compute(device.createShaderModule({ code: cull }), 'cull', pickLayout)
  const levels = [compute(deepen, 'depth_first', levelLayout), compute(deepen, 'depth_next', levelLayout)]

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
    for (const own of [target.color, target.depth, target.shown, target.deep, target.sizes]) own?.destroy()
    target = null
    for (const c of crowds.values()) c.pick = null
  }
  function fit(w, h) {
    if (target?.w === w && target.h === h) return
    dropTarget()
    const T = GPUTextureUsage, image = (own, usage) => device.createTexture({ size: [w, h], format: own, sampleCount: SAMPLES, usage })
    target = { w, h, color: image(format, T.RENDER_ATTACHMENT), depth: image(DEPTH, T.RENDER_ATTACHMENT | T.TEXTURE_BINDING), shown: null, steps: [] }
    const sizes = []
    let [wide, high, source, start] = [w, h, 0, 0]
    do {
      const row = new Uint32Array(STEP / 4)
      row.set([wide, high, source, start])
      sizes.push(...row)
      wide = wide + 1 >> 1; high = high + 1 >> 1
      target.steps.push([wide + 7 >> 3, high + 7 >> 3])
      source = start; start += wide * high
    } while (wide > 1 || high > 1)
    target.deep = buffer(start * 4, U.STORAGE)
    target.sizes = buffer(sizes.length * 4, U.UNIFORM | U.COPY_DST)
    device.queue.writeBuffer(target.sizes, 0, new Uint32Array(sizes))
    target.levels = bind(levelLayout, [[0, { buffer: target.sizes, size: 16 }], [1, { buffer: target.deep }], [2, target.depth.createView()]])
  }
  function shown() {
    if (!target.shown) {
      target.shown = device.createTexture({ size: [target.w, target.h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING })
      keep(next.slot, target.shown)
    }
    return target.shown.createView()
  }

  function drawMeshes(pass, outline) {
    pass.setPipeline(outline ? pipes.edge : pipes.mesh)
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
      pass.setPipeline(outline ? pipes.crowdEdge : pipes.crowd[d.kind])
      pass.setBindGroup(0, d.own.draw, [d.at * STEP])
      pass.setBindGroup(1, picture(d.picture)); pass.setBindGroup(2, picture(d.shade))
      d.details.forEach((mesh, k) => {
        const shape = shapes.get(mesh)
        if (!shape) return
        pass.setVertexBuffer(0, shape.points); pass.setIndexBuffer(shape.indices, 'uint32')
        pass.setVertexBuffer(1, d.own.picked, SHOWN + k * d.own.count * 4, d.own.count * 4)
        pass.drawIndexedIndirect(d.own.picked, k * CALL)
      })
    }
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
        own = { count, spots: buffer(count * SPOT, U.STORAGE | U.COPY_DST), picked: buffer(SHOWN + DETAILS * count * 4, U.STORAGE | U.INDIRECT | U.VERTEX | U.COPY_DST | U.COPY_SRC), seen: buffer(count * 4, U.STORAGE) }
        crowds.set(slot, own)
      }
      device.queue.writeBuffer(own.spots, 0, spots)
    },
    respot(slot, from, spots) { device.queue.writeBuffer(crowds.get(slot).spots, from * SPOT, spots) },

    /** Sends what one frame shows. The arrays are Blood's and only last for this call. */
    prepare({ slot, view, sun, background, sight, insts, draws, crowds: many, joints, hides, w, h }) {
      fit(w, h)
      const first = new Float32Array(20)
      first.set(view); first.set(sun, 16)
      device.queue.writeBuffer(about, 0, first)
      const count = insts.byteLength / 128, spread = new Uint8Array(Math.max(1, count) * STEP)
      for (let i = 0; i < count; i++) spread.set(insts.subarray(i * 128, (i + 1) * 128), i * STEP)
      send('insts', spread); send('poses', joints)
      next = { slot, w, h, background: [...background], hides, draws: [], crowds: [], calls: 0, triangles: 0 }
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
          u.set([own.count, details.length, own.count, hides ? late : 2, w, h], 56)
        }
        next.crowds.push({ own, at: draws.length / 5 + i, look: i, picture: row[1], shade: row[2], outlined, kind: row[3] >> 1, details })
        next.calls += details.length * (outlined ? 2 : 1) * (hides ? 2 : 1)
      }
      send('looks', new Uint8Array(looks)); send('fresh', fresh, U.COPY_SRC)
      meshGroup ??= bind(meshLayout, [[0, { buffer: about }], [1, { buffer: lists.insts, size: 128 }], [2, { buffer: lists.poses, size: POSE }]])
      for (const { own } of next.crowds) {
        own.draw ??= bind(crowdLayout, [[0, { buffer: about }], [1, { buffer: lists.insts, size: 128 }], [3, { buffer: own.spots }]])
        own.pick ??= bind(pickLayout, [[0, { buffer: lists.looks, size: LOOK }], [1, { buffer: own.spots }], [2, { buffer: own.picked, offset: SHOWN }], [3, { buffer: own.picked, size: CALLS }], [4, { buffer: own.seen }], [5, { buffer: target.deep }]])
      }
    },

    draw(encoder, clock) {
      const resolveTarget = shown()
      const [r, g, b, a] = next.background
      const pickAll = (late, part) => {
        if (!next.crowds.length) return
        for (const d of next.crowds) encoder.copyBufferToBuffer(lists.fresh, d.look * CALLS, d.own.picked, 0, CALLS)
        const pass = encoder.beginComputePass(clock.pass(part))
        pass.setPipeline(pick)
        for (const d of next.crowds) {
          pass.setBindGroup(0, d.own.pick, [(d.look * 2 + late) * STEP])
          pass.dispatchWorkgroups(Math.ceil(d.own.count / 64))
        }
        pass.end()
        for (const d of next.crowds) clock.count(encoder, d.own.picked, d.outlined ? 2 : 1)
      }
      // Colour and depth stay in a phone's tile memory unless a later pass needs them.
      let begun = false
      const paint = (part, last, keepsDepth, run) => {
        const pass = encoder.beginRenderPass({
          ...clock.pass(part),
          colorAttachments: [{ view: target.color.createView(), loadOp: begun ? 'load' : 'clear', clearValue: { r, g, b, a }, storeOp: last ? 'discard' : 'store', ...last && { resolveTarget } }],
          depthStencilAttachment: { view: target.depth.createView(), depthLoadOp: begun ? 'load' : 'clear', depthClearValue: 1, depthStoreOp: keepsDepth ? 'store' : 'discard' },
        })
        begun = true
        run(pass)
        pass.end()
      }
      const crowdParts = [[PART.crowds, pass => drawCrowds(pass, false)], [PART.crowdEdges, pass => drawCrowds(pass, true)]]
      const parts = [[PART.models, pass => drawMeshes(pass, false)], crowdParts[0], [PART.edges, pass => drawMeshes(pass, true)], crowdParts[1]]
      const outlines = next.crowds.some(d => d.outlined)
      const wanted = own => own.filter(([part]) => part === PART.crowds ? next.crowds.length : part === PART.crowdEdges ? outlines : part === PART.edges ? next.draws.some(d => d.outlined) : true)
      // One pass is quickest. Parts can only be timed apart in passes of their own.
      const stage = (own, last) => {
        if (clock.detailed) {
          for (const [part, run] of wanted(own)) paint(part, false, true, run)
          if (last) paint(PART.smooth, true, false, () => {})
        } else paint(PART.models, last, !last, pass => { for (const [, run] of wanted(own)) run(pass) })
      }
      pickAll(0, PART.pick)
      stage(parts, !next.hides)
      if (next.hides) {
        // What showed last frame most likely shows now and hides much of the rest.
        const pass = encoder.beginComputePass(clock.pass(PART.depth))
        target.steps.forEach(([x, y], i) => {
          pass.setPipeline(levels[Math.min(i, 1)])
          pass.setBindGroup(0, target.levels, [i * STEP])
          pass.dispatchWorkgroups(x, y)
        })
        pass.end()
        pickAll(1, PART.again)
        stage(crowdParts, true)
      }
      clock.scene(next.calls, next.triangles)
      next = null
    },
  }
}
