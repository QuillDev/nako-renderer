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
    // Only the depth, of an open crowd and of a closed one.
    const depthPipe = cullMode => device.createRenderPipeline({
      layout: layout([crowdLayout]), vertex: { module, entryPoint: 'crowd_vs', buffers: [CORNER, MEMBER] },
      primitive: { cullMode }, multisample: { count: samples }, depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    })
    // Stage.crowds selects a pipeline by index. Outlines drop faces towards the viewer.
    const models = [pipe('mesh_vs', 'mesh_fs', meshLayout, [CORNER], 'none'), pipe('edge_vs', 'edge_fs', meshLayout, [CORNER], 'front')]
    const crowds = [
      crowdPipe('crowd_fs', 'none'), crowdPipe('crowd_fs', 'back'),
      crowdPipe('crowd_plain_fs', 'none'), crowdPipe('crowd_plain_fs', 'back'),
      pipe('crowd_edge_vs', 'edge_fs', crowdLayout, [CORNER, MEMBER], 'front'),
      depthPipe('none'), depthPipe('back'),
    ]
    const levels = [compute(deepen, samples > 1 ? 'depth_first' : 'depth_single', levelLayout), compute(deepen, 'depth_next', levelLayout)]
    return { models, crowds, levels, levelLayout }
  }

  const buffer = (size, usage) => device.createBuffer({ size, usage })
  const shapes = new Map(), crowds = new Map(), lists = {}
  const about = buffer(80, U.UNIFORM | U.COPY_DST)
  let target, encoder, clock, pass, output, view, clearValue, viewport, current, meshGroup, pipeline
  /** Sends a list, in a bigger buffer when it no longer fits. */
  function send(name, bytes, usage = U.UNIFORM) {
    if (!bytes.byteLength) return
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
  function fit(w, h, wide, high, samples, direct, split, look, bytes, sizes) {
    const hides = sizes.byteLength > 0
    if (target?.samples === samples && target.w === w && target.h === h && target.wide === wide && target.high === high && target.hides === hides && target.direct === direct && !(target.brief && split)) return
    dropTarget()
    const T = GPUTextureUsage, image = (own, usage, size = [wide, high]) => device.createTexture({ size, format: own, viewFormats: own === stored ? [format] : [], sampleCount: samples, usage })
    const pipes = variants[samples] ??= pipelines(samples)
    target = { w, h, wide, high, hides, direct, samples, pipes }
    // One pass never leaves a phone's tile memory, so it needs no other.
    target.brief = split ? 0 : T.TRANSIENT_ATTACHMENT ?? 0
    // A brief texture can't be seen in another format.
    if (samples > 1) target.color = image(direct ? stored : format, T.RENDER_ATTACHMENT | (direct ? 0 : target.brief))
    target.depth = image(DEPTH, T.RENDER_ATTACHMENT | target.brief)
    target.deep = buffer(bytes, U.STORAGE)
    if (!hides) return
    target.tested = image(DEPTH, T.RENDER_ATTACHMENT | T.TEXTURE_BINDING, look)
    target.sizes = buffer(sizes.byteLength, U.UNIFORM | U.COPY_DST)
    device.queue.writeBuffer(target.sizes, 0, sizes)
    target.levels = bind(pipes.levelLayout, [[0, { buffer: target.sizes, size: 16 }], [1, { buffer: target.deep }], [2, target.tested.createView()]])
  }
  function shown(slot) {
    if (!target.shown) {
      target.shown = device.createTexture({ size: [target.w, target.h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING })
      keep(slot, target.shown)
    }
    return target.shown.createView()
  }

  function setPipeline(next) {
    if (next !== pipeline) pass.setPipeline(next)
    pipeline = next
  }
  function shape(mesh) {
    const s = shapes.get(mesh)
    pass.setVertexBuffer(0, s.points)
    pass.setIndexBuffer(s.indices, 'uint32')
    return s.count
  }

  return {
    depthLimit: device.limits.maxStorageBufferBindingSize,
    reset() {
      dropTarget()
      for (const s of shapes.values()) { s.points.destroy(); s.indices.destroy() }
      for (const c of crowds.values()) for (const own of [c.spots, c.picked, c.seen]) own.destroy()
      shapes.clear(); crowds.clear(); current = null
    },
    mesh(slot, points, indices) {
      const old = shapes.get(slot)
      if (old) { old.points.destroy(); old.indices.destroy(); shapes.delete(slot) }
      if (!points.length) return
      const own = { points: buffer(points.byteLength, U.VERTEX | U.COPY_DST), indices: buffer(indices.byteLength, U.INDEX | U.COPY_DST), count: indices.byteLength / 4 }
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

    // The uniform arrays belong to Blood and only last for this call.
    prepare(frame, { slot, w, h, samples, direct, x, y, about: camera, background, insts, joints, looks, fresh, look, size, levels }) {
      encoder = frame.encoder
      clock = frame.clock
      fit(w, h, direct ? frame.canvas.width : w, direct ? frame.canvas.height : h, samples, direct, clock.detailed, look, size, levels)
      output = direct ? frame.shown : shown(slot)
      view = target.color?.createView({ format }) ?? output
      clearValue = [...background]
      viewport = [x, y, w, h, 0, 1]
      device.queue.writeBuffer(about, 0, camera)
      send('insts', insts); send('poses', joints)
      send('looks', looks); send('fresh', fresh, U.COPY_SRC)
    },
    resetCalls(slot, from, clear) {
      const own = crowds.get(slot)
      if (clear) encoder.clearBuffer(own.seen)
      encoder.copyBufferToBuffer(lists.fresh, from, own.picked, 0, CALLS)
    },
    compute(part) { pass = encoder.beginComputePass(clock.pass(part)) },
    pick(slot, at, groups) {
      const own = crowds.get(slot)
      own.pick ??= bind(pickLayout, [[0, { buffer: lists.looks, size: LOOK }], [1, { buffer: own.spots }], [2, { buffer: own.picked, offset: SHOWN }], [3, { buffer: own.picked, size: CALLS }], [4, { buffer: own.seen }], [5, { buffer: target.deep }]])
      setPipeline(pick)
      pass.setBindGroup(0, own.pick, [at])
      pass.dispatchWorkgroups(groups)
    },
    count(slot, times) { clock.count(encoder, crowds.get(slot).picked, times) },
    depth(part) {
      pass = encoder.beginRenderPass({ ...clock.pass(part), colorAttachments: [], depthStencilAttachment: { view: target.tested.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' } })
    },
    reduce(at, x, y) {
      setPipeline(target.pipes.levels[at ? 1 : 0])
      pass.setBindGroup(0, target.levels, [at])
      pass.dispatchWorkgroups(x, y)
    },
    paint(part, first, last) {
      const resolveTarget = last && target.color ? output : undefined
      pass = encoder.beginRenderPass({
        ...clock.pass(part),
        colorAttachments: [{ view, resolveTarget, loadOp: first ? 'clear' : 'load', clearValue, storeOp: resolveTarget ? 'discard' : 'store' }],
        depthStencilAttachment: { view: target.depth.createView(), depthLoadOp: first ? 'clear' : 'load', depthClearValue: 1, depthStoreOp: last ? 'discard' : 'store' },
      })
      pass.setViewport(...viewport)
    },
    model(mesh, at, pose, color, shade, edge) {
      meshGroup ??= bind(meshLayout, [[0, { buffer: about }], [1, { buffer: lists.insts, size: 128 }], [2, { buffer: lists.poses, size: POSE }]])
      setPipeline(target.pipes.models[edge])
      pass.setBindGroup(0, meshGroup, [at, pose])
      pass.setBindGroup(1, picture(color)); pass.setBindGroup(2, picture(shade))
      pass.drawIndexed(shape(mesh))
    },
    bindCrowd(slot, at, color, shade, pipe) {
      current = crowds.get(slot)
      current.draw ??= bind(crowdLayout, [[0, { buffer: about }], [1, { buffer: lists.insts, size: 128 }], [3, { buffer: current.spots }]])
      setPipeline(target.pipes.crowds[pipe])
      pass.setBindGroup(0, current.draw, [at])
      if (pipe < 5) {
        pass.setBindGroup(1, picture(color)); pass.setBindGroup(2, picture(shade))
      }
    },
    detail(mesh, k) {
      shape(mesh)
      pass.setVertexBuffer(1, current.picked, SHOWN + k * current.count * 4, current.count * 4)
      pass.drawIndexedIndirect(current.picked, k * CALL)
    },
    endPass() { pass.end(); pass = pipeline = null },
    endScene(calls, triangles) {
      clock.scene(calls, triangles, target.samples)
      encoder = output = view = current = null
    },
  }
}
