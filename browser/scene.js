// Draws a gfx.Scene with WebGPU. gfx/mesh.wgsl, cull.wgsl and depth.wgsl are the shaders, as on Vulkan.
const DEPTH = 'depth32float'
// No card asks for uniform offsets coarser than this.
const STEP = 256, INST = 176, ABOUT = 256
// Room for light brighter than 1, and how many times it is halved to spread.
const BRIGHT = 'rgba16float', SPREADS = 6
// The sun's four views lie side by side in one picture.
const SUNS = 4, SUN_SIDE = 2048
// `gfx.SUN_BYTES`.
export const SUN = 14912
const POSE = 16384, SPOT = 48, LOOK = 256, DETAILS = 4, CALL = 20, CALLS = DETAILS * CALL
// The indirect draws come first in `picked`, then a list of places in the crowd for each detail.
const SHOWN = 256
// A corner is a gfx.MeshPoint.
const CORNER = { arrayStride: 72, attributes: [['float32x3', 0], ['float32x3', 12], ['float32x2', 24], ['float32', 32], ['float32', 36], ['float32x4', 40], ['float32x4', 56]].map(([format, offset], shaderLocation) => ({ format, offset, shaderLocation })) }
const MEMBER = { arrayStride: 4, stepMode: 'instance', attributes: [{ format: 'uint32', offset: 0, shaderLocation: 7 }] }
// `format` is how the shaders see a picture and `stored` how the canvas keeps it.
export function createScenes(device, format, stored, { mesh, cull, depth, bloom }, { layout: pictureLayout, group: pictureGroup, picture, keep }) {
  const V = GPUShaderStage.VERTEX, F = GPUShaderStage.FRAGMENT, C = GPUShaderStage.COMPUTE, U = GPUBufferUsage
  const groupLayout = entries => device.createBindGroupLayout({ entries })
  const uniform = (binding, visibility, hasDynamicOffset = false) => ({ binding, visibility, buffer: { hasDynamicOffset } })
  const store = (binding, visibility, type = 'read-only-storage') => ({ binding, visibility, buffer: { type } })
  const meshLayout = groupLayout([uniform(0, V | F), uniform(1, V | F, true), uniform(2, V, true)])
  const shadedLayout = groupLayout([uniform(0, V | F), uniform(1, V | F, true), uniform(2, V, true), uniform(4, F), { binding: 5, visibility: F, texture: { sampleType: 'depth' } }, { binding: 6, visibility: F, sampler: { type: 'comparison' } }])
  const crowdLayout = groupLayout([uniform(0, V | F), uniform(1, V | F, true), store(3, V)])
  const pickLayout = groupLayout([uniform(0, C, true), store(1, C), store(2, C, 'storage'), store(3, C, 'storage'), store(4, C, 'storage'), store(5, C)])
  const layout = own => device.createPipelineLayout({ bindGroupLayouts: own })
  const module = device.createShaderModule({ code: mesh })
  // Passes over a whole picture.
  const spreader = device.createShaderModule({ code: bloom }), strengthLayout = groupLayout([uniform(0, F)]), strength = device.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST })
  const whole = (entryPoint, format, own = [pictureLayout], blend) => device.createRenderPipeline({ layout: layout(own), vertex: { module: spreader, entryPoint: 'whole_vs' }, fragment: { module: spreader, entryPoint, targets: [{ format, blend }] } })
  const add = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } }
  const copy = whole('copy_fs', 'rgba8unorm-srgb')
  let spreads = null
  function cover(encoder, pipeline, view, groups, { loadOp = 'clear', clearValue, timing, area } = {}) {
    const pass = encoder.beginRenderPass({ ...timing, colorAttachments: [{ view, loadOp, clearValue, storeOp: 'store' }] })
    if (area) { pass.setViewport(...area, 0, 1); pass.setScissorRect(...area) }
    pass.setPipeline(pipeline)
    groups.forEach((one, i) => pass.setBindGroup(i, one))
    pass.draw(3); pass.end()
  }
  const compute = (code, entryPoint, own) => device.createComputePipeline({ layout: layout([own]), compute: { module: code, entryPoint } })
  const deepen = device.createShaderModule({ code: depth })
  const pick = compute(device.createShaderModule({ code: cull }), 'cull', pickLayout)
  const variants = {}
  function pipelines(samples, format) {
    const levelLayout = groupLayout([uniform(0, C, true), store(1, C, 'storage'), { binding: 2, visibility: C, texture: { sampleType: 'depth', multisampled: samples > 1 } }])
    const over = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } }
    const pipe = (vs, fs, own, buffers, cullMode, blend) => device.createRenderPipeline({
      layout: layout([own, pictureLayout, pictureLayout, ...['surface_fs', 'glass_fs', 'wet_fs', 'surface_sun_fs'].includes(fs) ? [pictureLayout] : []]),
      vertex: { module, entryPoint: vs, buffers }, fragment: { module, entryPoint: fs, targets: [{ format, blend }] },
      primitive: { cullMode }, multisample: { count: samples }, depthStencil: { format: DEPTH, depthWriteEnabled: !blend, depthCompare: 'less' },
    })
    const crowdPipe = (fs, cullMode) => pipe('crowd_vs', fs, crowdLayout, [CORNER, MEMBER], cullMode)
    // Only the depth, of an open crowd and of a closed one.
    const depthPipe = cullMode => device.createRenderPipeline({
      layout: layout([crowdLayout]), vertex: { module, entryPoint: 'crowd_vs', buffers: [CORNER, MEMBER] },
      primitive: { cullMode }, multisample: { count: samples }, depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    })
    // Stage.models and Stage.crowds select a pipeline by index. Outlines drop faces towards the viewer.
    const model = (fs, blend) => pipe('mesh_vs', fs, meshLayout, [CORNER], 'none', blend)
    const models = [model('mesh_fs'), model('surface_fs'), model('glass_fs', over), model('wet_fs'), model('patch_fs', over), pipe('edge_vs', 'edge_fs', meshLayout, [CORNER], 'front')]
    // Made when a scene first has a sun.
    const shaded = () => [pipe('mesh_vs', 'mesh_sun_fs', shadedLayout, [CORNER], 'none'), pipe('mesh_vs', 'surface_sun_fs', shadedLayout, [CORNER], 'none')]
    const crowds = [
      crowdPipe('crowd_fs', 'none'), crowdPipe('crowd_fs', 'back'),
      crowdPipe('crowd_plain_fs', 'none'), crowdPipe('crowd_plain_fs', 'back'),
      pipe('crowd_edge_vs', 'edge_fs', crowdLayout, [CORNER, MEMBER], 'front'),
      depthPipe('none'), depthPipe('back'),
    ]
    const levels = [compute(deepen, samples > 1 ? 'depth_first' : 'depth_single', levelLayout), compute(deepen, 'depth_next', levelLayout)]
    return { models, shaded, crowds, levels, levelLayout }
  }

  const buffer = (size, usage) => device.createBuffer({ size, usage })
  const shapes = new Map(), crowds = new Map(), lists = {}
  const about = buffer(ABOUT, U.UNIFORM | U.COPY_DST), upside = buffer(ABOUT, U.UNIFORM | U.COPY_DST)
  let target, encoder, clock, pass, output, view, clearValue, viewport, current, meshGroup, mirrorGroup, pipeline, mirrors, shows, shade, shadedGroup, shadedMirror
  /** Sends a list, in a bigger buffer when it no longer fits. */
  function send(name, bytes, usage = U.UNIFORM) {
    if (!bytes.byteLength) return
    if (!lists[name] || lists[name].size < bytes.byteLength) {
      lists[name]?.destroy()
      lists[name] = buffer(Math.ceil(bytes.byteLength * 1.5 / STEP) * STEP, usage | U.COPY_DST)
      meshGroup = mirrorGroup = shadedGroup = shadedMirror = null
      if (shade) shade.groups = []
      for (const c of crowds.values()) c.draw = c.pick = null
    }
    device.queue.writeBuffer(lists[name], 0, bytes)
  }
  const bind = (own, entries) => device.createBindGroup({ layout: own, entries: entries.map(([binding, resource]) => ({ binding, resource })) })

  function dropTarget() {
    if (!target) return
    for (const own of [target.color, target.depth, target.tested, target.shown, target.deep, target.sizes, target.lit, target.mirror, target.mirrorColor, target.mirrorDepth, ...target.halves]) own?.destroy()
    target = null
    for (const c of crowds.values()) c.pick = null
  }
  /** The scene is `w` by `h`, and goes into a picture `wide` by `high`. */
  function fit(w, h, wide, high, samples, direct, blooms, split, look, bytes, sizes) {
    const hides = sizes.byteLength > 0
    if (target?.samples === samples && target.w === w && target.h === h && target.wide === wide && target.high === high && target.hides === hides && target.direct === direct && target.blooms === blooms && !(target.brief && split)) return
    dropTarget()
    const T = GPUTextureUsage, image = (own, usage, size = [wide, high]) => device.createTexture({ size, format: own, viewFormats: own === stored ? [format] : [], sampleCount: samples, usage })
    const pipes = variants[`${samples} ${blooms}`] ??= pipelines(samples, blooms ? BRIGHT : format)
    target = { w, h, wide, high, hides, direct, blooms, samples, pipes, halves: [] }
    // One pass never leaves a phone's tile memory, so it needs no other.
    target.brief = split ? 0 : T.TRANSIENT_ATTACHMENT ?? 0
    // A brief texture can't be seen in another format.
    if (samples > 1) target.color = image(blooms ? BRIGHT : direct ? stored : format, T.RENDER_ATTACHMENT | (direct ? 0 : target.brief))
    target.depth = image(DEPTH, T.RENDER_ATTACHMENT | target.brief)
    if (blooms) {
      const lit = size => device.createTexture({ size, format: BRIGHT, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING })
      target.lit = lit([w, h]); target.litGroup = pictureGroup(target.lit)
      for (let i = 1; i <= SPREADS && Math.min(w, h) >> i > 1; i++) target.halves.push(lit([w >> i, h >> i]))
      target.halfGroups = target.halves.map(one => pictureGroup(one))
    }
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

  /** Half as wide and high, made when something wet first needs it. */
  function makeMirror() {
    if (target.mirror) return
    const T = GPUTextureUsage, size = [Math.max(1, target.w >> 1), Math.max(1, target.h >> 1)], sampleCount = target.samples, brief = T.TRANSIENT_ATTACHMENT ?? 0
    target.mirror = device.createTexture({ size, format: BRIGHT, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING })
    if (sampleCount > 1) target.mirrorColor = device.createTexture({ size, format: BRIGHT, sampleCount, usage: T.RENDER_ATTACHMENT | brief })
    target.mirrorDepth = device.createTexture({ size, format: DEPTH, sampleCount, usage: T.RENDER_ATTACHMENT | brief })
    target.mirrorGroup = pictureGroup(target.mirror)
  }

  function makeShade() {
    const size = [SUN_SIDE * 2, SUN_SIDE * 2]
    const pipe = fragment => device.createRenderPipeline({
      layout: layout(fragment ? [meshLayout, pictureLayout] : [meshLayout]), vertex: { module, entryPoint: 'mesh_vs', buffers: [CORNER] }, fragment,
      primitive: { cullMode: 'none' }, depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    })
    shade = {
      map: device.createTexture({ size, format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }).createView(),
      numbers: buffer(SUN, U.UNIFORM | U.COPY_DST), views: buffer(SUNS * STEP, U.UNIFORM | U.COPY_DST), groups: [],
      sampler: device.createSampler({ magFilter: 'linear', minFilter: 'linear', compare: 'less-equal' }),
      clear: device.createRenderPipeline({
        layout: layout([]), vertex: { module: spreader, entryPoint: 'whole_vs' },
        depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'always' },
      }),
      // For solid things, and for those with holes.
      solid: pipe(), cut: pipe({ module, entryPoint: 'cut_fs', targets: [] }),
    }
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
    /** Fills in the smaller copies of a picture. */
    shrink(texture) {
      const own = device.createCommandEncoder(), level = baseMipLevel => texture.createView({ baseMipLevel, mipLevelCount: 1 })
      for (let i = 1; i < texture.mipLevelCount; i++) cover(own, copy, level(i), [pictureGroup({ createView: () => level(i - 1) })])
      device.queue.submit([own.finish()])
    },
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
    prepare(frame, { slot, w, h, samples, direct, x, y, about: camera, mirrored, bloom: glow, background, insts, joints, looks, fresh, look, size, levels }) {
      encoder = frame.encoder
      clock = frame.clock
      // Bloom needs the scene as a picture before it is shown.
      const blooms = glow > 0, onto = direct && !blooms
      fit(w, h, onto ? frame.canvas.width : w, onto ? frame.canvas.height : h, samples, onto, blooms, clock.detailed, look, size, levels)
      shows = { view: direct ? frame.shown : shown(slot), area: direct ? [x, y, w, h] : null, glow }
      output = blooms ? target.lit.createView() : shows.view
      view = target.color?.createView({ format: blooms ? BRIGHT : format }) ?? output
      clearValue = [...background]
      viewport = blooms ? [0, 0, w, h, 0, 1] : [x, y, w, h, 0, 1]
      device.queue.writeBuffer(about, 0, camera)
      device.queue.writeBuffer(upside, 0, mirrored)
      send('insts', insts); send('poses', joints)
      send('looks', looks); send('fresh', fresh, U.COPY_SRC)
    },
    suns(numbers, views, stands) {
      if (!shade) makeShade()
      device.queue.writeBuffer(shade.numbers, 0, numbers)
      for (let i = 0; i < views.length / 64; i++) device.queue.writeBuffer(shade.views, i * STEP, views, i * 64, 64)
      send('stands', stands)
    },
    shade(part, whole) {
      shade.whole = whole
      pass = encoder.beginRenderPass({ ...clock.pass(part), colorAttachments: [], depthStencilAttachment: { view: shade.map, depthLoadOp: whole ? 'clear' : 'load', depthClearValue: 1, depthStoreOp: 'store' } })
    },
    sun(i, x, y, w, h) {
      const area = [(i & 1) * SUN_SIDE, (i >> 1) * SUN_SIDE, SUN_SIDE, SUN_SIDE]
      pass.setScissorRect(area[0] + x, area[1] + y, w, h)
      if (!shade.whole) {
        // WebGPU only clears entire attachments. Draw the far depth inside the scissor instead.
        setPipeline(shade.clear)
        pass.setViewport(...area, 1, 1)
        pass.draw(3)
      }
      pass.setViewport(...area, 0, 1)
      shade.current = shade.groups[i] ??= bind(meshLayout, [[0, { buffer: shade.views, offset: i * STEP, size: ABOUT }], [1, { buffer: lists.stands, size: INST }], [2, { buffer: lists.poses, size: POSE }]])
    },
    cast(mesh, at, pose, holes) {
      setPipeline(holes ? shade.cut : shade.solid)
      pass.setBindGroup(0, shade.current, [at, pose])
      if (holes) pass.setBindGroup(1, picture(holes))
      pass.drawIndexed(shape(mesh))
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
    mirror(part) {
      makeMirror()
      const { mirror, mirrorColor, mirrorDepth } = target
      mirrors = true
      pass = encoder.beginRenderPass({
        ...clock.pass(part),
        colorAttachments: [{ view: (mirrorColor ?? mirror).createView(), resolveTarget: mirrorColor ? mirror.createView() : undefined, loadOp: 'clear', clearValue: [...clearValue.slice(0, 3), 0], storeOp: mirrorColor ? 'discard' : 'store' }],
        depthStencilAttachment: { view: mirrorDepth.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' },
      })
    },
    model(mesh, at, pose, color, second, light, pipe) {
      const own = camera => [[0, { buffer: camera }], [1, { buffer: lists.insts, size: INST }], [2, { buffer: lists.poses, size: POSE }]]
      const group = camera => bind(meshLayout, own(camera)), shaded = camera => bind(shadedLayout, [...own(camera), [4, { buffer: shade.numbers }], [5, shade.map], [6, shade.sampler]])
      // 6 and 7 are the first two in the shade of the sun, and 8 is the last of them with puddles.
      setPipeline(pipe > 5 ? (target.pipes.sunny ??= target.pipes.shaded())[Math.min(pipe - 6, 1)] : target.pipes.models[pipe])
      pass.setBindGroup(0, pipe > 5 ? mirrors ? shadedMirror ??= shaded(upside) : shadedGroup ??= shaded(about) : mirrors ? mirrorGroup ??= group(upside) : meshGroup ??= group(about), [at, pose])
      // What is wet shows the mirror.
      pass.setBindGroup(1, picture(color)); pass.setBindGroup(2, pipe === 3 ? target.mirrorGroup : picture(second))
      if (pipe > 0 && pipe < 4 || pipe > 6) pass.setBindGroup(3, pipe === 8 ? target.mirrorGroup : picture(light))
      pass.drawIndexed(shape(mesh))
    },
    bindCrowd(slot, at, color, shade, pipe) {
      current = crowds.get(slot)
      current.draw ??= bind(crowdLayout, [[0, { buffer: about }], [1, { buffer: lists.insts, size: INST }], [3, { buffer: current.spots }]])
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
    endPass() { pass.end(); pass = pipeline = null; mirrors = false },
    /** Adds the glow to `target.lit` and shows it. */
    bloom(part) {
      spreads ??= { bright: whole('bright_fs', BRIGHT), down: whole('down_fs', BRIGHT), up: whole('up_fs', BRIGHT, [pictureLayout], add), show: whole('show_fs', format, [pictureLayout, pictureLayout, strengthLayout]), group: bind(strengthLayout, [[0, { buffer: strength }]]) }
      const { halves, halfGroups, litGroup } = target
      const run = (pipeline, to, groups, more) => cover(encoder, pipeline, to, groups, { ...more, timing: clock.pass(part) })
      device.queue.writeBuffer(strength, 0, new Float32Array([shows.glow / halves.length, 0, 0, 0]))
      halves.forEach((one, i) => run(i ? spreads.down : spreads.bright, one.createView(), [i ? halfGroups[i - 1] : litGroup]))
      for (let i = halves.length - 1; i > 0; i--) run(spreads.up, halves[i - 1].createView(), [halfGroups[i]], { loadOp: 'load' })
      run(spreads.show, shows.view, [litGroup, halfGroups[0], spreads.group], { clearValue, area: shows.area })
    },
    endScene(calls, triangles) {
      clock.scene(calls, triangles, target.samples)
      encoder = output = view = current = shows = null
    },
  }
}
