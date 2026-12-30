import { ATLAS, COLORS, createText, half } from './text.js'
import { groups, STRIDE } from './frame.js'
import { createClock } from './clock.js'
import { createScenes } from './scene.js'
const GLYPH = STRIDE.glyph
const SHOW = 8 // Last in browser.PASSES.
const linear = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4

// Expand unshaped runs in place in the draw order, keeping color glyphs separate.
function shape(text, f) {
  for (let tries = 0; tries < 2; tries++) {
    if (text.full) text.forget()
    f.clips.length = f.clipCount * 8
    let words = new DataView(new ArrayBuffer(4096 * GLYPH)), n = 0
    const steps = [], own = []
    function put(x, y, g, ink, clip) {
      if ((n + 1) * GLYPH > words.byteLength) {
        const more = new Uint8Array(words.byteLength * 2)
        more.set(new Uint8Array(words.buffer))
        words = new DataView(more.buffer)
      }
      own.push(g.own === true)
      const o = n++ * GLYPH
      words.setFloat32(o, x, true); words.setFloat32(o + 4, y, true)
      ink.forEach((v, i) => words.setUint16(o + 8 + i * 2, v, true))
      const size = [g.width ?? g.w, g.height ?? g.h, g.x / g.side, g.y / g.side, g.w / g.side, g.h / g.side]
      size.forEach((v, i) => words.setUint16(o + 16 + i * 2, half(v), true))
      words.setUint32(o + 28, clip, true)
    }
    for (const step of f.steps) {
      const [kind, start, count] = step
      if (kind !== 'run') { steps.push(step); continue }
      const first = n
      for (let i = start; i < start + count; i++) text.run(f.run.mem, i * STRIDE.run, f.text, f.clips, f.clipCount, put)
      groups(first, n - first, i => own[i], (color, i, many) => steps.push([color ? 'emoji' : 'glyph', i, many]))
    }
    // A full atlas starts over once, with only what this frame shows.
    if (!text.full || tries === 1) {
      f.steps = steps
      f.glyph = { bytes: new Uint8Array(words.buffer, 0, n * GLYPH) }
      f.clip = { bytes: new Float32Array(f.clips) }
      return
    }
  }
}

// UI artwork can be much larger than the glyph atlas. Rasterize each band at
// device resolution and insert it at its original position in the image lane.
function bands(f, device, pictureGroup, nearest, pool, w, h, scale) {
  const runs = f.steps.filter(([kind]) => kind === 'run')
  const bytes = new Uint8Array(f.image.bytes.length + runs.length * STRIDE.image)
  bytes.set(f.image.bytes)
  let at = f.image.bytes.length
  const width = Math.round(w * scale), height = Math.round(h * scale)
  while (pool.length > runs.length) pool.pop().texture.destroy()
  if (runs.length && (pool[0]?.texture.width !== width || pool[0].texture.height !== height)) {
    while (pool.length) pool.pop().texture.destroy()
  }
  let index = 0
  for (const step of runs) {
    const [, start, count] = step
    let surface = pool[index]
    if (!surface) {
      const texture = device.createTexture({ size: [width, height], format: 'rgba8unorm-srgb',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT })
      const ctx = pool[0]?.ctx ?? new OffscreenCanvas(width, height).getContext('2d')
      surface = pool[index] = { ctx, texture, group: pictureGroup(texture, nearest) }
    }
    index++
    const { ctx, texture } = surface
    ctx.resetTransform()
    ctx.clearRect(0, 0, width, height)
    ctx.scale(scale, scale)
    for (let i = start; i < start + count; i++) {
      ctx.save(); f.paint(ctx, f, i); ctx.restore()
    }
    device.queue.copyExternalImageToTexture({ source: ctx.canvas }, { texture }, [width, height])
    const rect = new Float32Array(bytes.buffer, at, 12)
    rect.set([0, 0, w, h]); rect.set([0, 0, 1, 1], 8)
    new Uint16Array(bytes.buffer, at + 48, 4).fill(half(1))
    step.splice(0, 3, 'image', at / STRIDE.image, 1, null, surface.group)
    at += STRIDE.image
  }
  f.image = { bytes }
  f.glyph = { bytes: new Uint8Array() }
  f.clip = { bytes: new Float32Array(f.clips) }
}

// Frames blend in linear light, but the page blends encoded colors. Encode each color before its alpha is applied.
const PAGE = `
@group(0) @binding(0) var frame: texture_2d<f32>;
@vertex
fn page_vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  return vec4<f32>(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}
@fragment
fn page_fs(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
  let c = textureLoad(frame, vec2<i32>(at.xy), 0);
  let l = clamp(c.rgb / max(c.a, 1e-6), vec3<f32>(0.0), vec3<f32>(1.0));
  let s = select(1.055 * pow(l, vec3<f32>(1.0 / 2.4)) - 0.055, l * 12.92, l <= vec3<f32>(0.0031308));
  return vec4<f32>(s * c.a, c.a);
}`

function createPage(device, format, view) {
  const module = device.createShaderModule({ code: PAGE })
  const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'page_vs' }, fragment: { module, entryPoint: 'page_fs', targets: [{ format }] } })
  let frame, group
  return {
    target({ width, height }) {
      if (frame?.width !== width || frame.height !== height) {
        frame?.destroy()
        frame = device.createTexture({ size: [width, height], format: view, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING })
        group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: frame.createView() }] })
      }
      return frame.createView()
    },
    show(encoder, canvas) {
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: canvas.createView(), loadOp: 'clear', storeOp: 'store' }] })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, group)
      pass.draw(3)
      pass.end()
    },
  }
}

export function createWebGPU({ device, context, code, scenes: shaders, smooths, card }, pictures, transparent = false) {
  device.onuncapturederror = e => console.error(e.error.message)
  const format = navigator.gpu.getPreferredCanvasFormat(), view = `${format}-srgb`
  context.configure({ device, format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC, viewFormats: [view], alphaMode: transparent ? 'premultiplied' : 'opaque' })
  const page = transparent ? createPage(device, format, view) : null
  const module = device.createShaderModule({ code }), text = createText(pictures)
  const both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, seen = GPUShaderStage.FRAGMENT
  const store = binding => ({ binding, visibility: both, buffer: { type: 'read-only-storage' } })
  const frameLayout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: both, buffer: {} }, store(1), store(2), store(3), store(4), store(5),
    { binding: 6, visibility: seen, texture: {} }, { binding: 7, visibility: seen, sampler: {} }, store(8),
    { binding: 9, visibility: seen, texture: {} },
  ] })
  const imageLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: seen, texture: {} }, { binding: 1, visibility: seen, sampler: {} }] })
  const pipe = (name, groups, src = 'one', fragment = `${name}_fs`) => {
    const blend = { srcFactor: src, dstFactor: 'one-minus-src-alpha' }
    return device.createRenderPipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: groups }), vertex: { module, entryPoint: `${name}_vs` }, fragment: { module, entryPoint: fragment, targets: [{ format: view, blend: { color: blend, alpha: blend } }] } })
  }
  const pipes = {
    quad: pipe('quad', [frameLayout]),
    hole: pipe('quad', [frameLayout], 'zero', 'vibrancy_fs'),
    glyph: pipe('glyph', [frameLayout]),
    emoji: pipe('glyph', [frameLayout], 'one', 'emoji_fs'),
    tri: pipe('tri', [frameLayout]),
    stroke: pipe('stroke', [frameLayout]),
    image: pipe('image', [frameLayout, imageLayout]),
  }
  const atlas = device.createTexture({ size: [ATLAS, ATLAS], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
  const colors = device.createTexture({ size: [COLORS, COLORS], format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
  const nearest = device.createSampler(), smooth = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
  const uniforms = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const buffers = {}, images = new Map(), layers = []
  // For things in the scene: it repeats, and slanted and far surfaces stay sharp.
  const far = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 8 })
  const pictureGroup = (texture, sampler = smooth) => device.createBindGroup({ layout: imageLayout, entries: [{ binding: 0, resource: texture.createView() }, { binding: 1, resource: sampler }] })
  let group = null, nextImage = 1, submitted = 0, completed = 0, failed = false
  function upload(name, bytes) {
    if (!buffers[name] || buffers[name].size < bytes.byteLength) {
      buffers[name]?.destroy()
      buffers[name] = device.createBuffer({ size: Math.max(4096, Math.ceil(bytes.byteLength * 1.5 / 16) * 16), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
      group = null
    }
    if (bytes.byteLength) device.queue.writeBuffer(buffers[name], 0, bytes)
  }
  const clock = shaders ? createClock(device) : null
  let scenes = null
  if (shaders) {
    const texture = device.createTexture({ size: [1, 1], format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
    device.queue.writeTexture({ texture }, new Uint8Array(4).fill(255), {}, [1, 1])
    const white = pictureGroup(texture)
    scenes = createScenes(device, view, format, shaders, {
      layout: imageLayout, group: pictureGroup, picture: id => images.get(id)?.group ?? white,
      keep(id, texture) { images.set(id, { texture, group: pictureGroup(texture) }) },
    })
  }
  function drawFlat(encoder, shown, clearValue, f) {
    const pass = encoder.beginRenderPass({ ...clock?.pass(SHOW), colorAttachments: [{ view: shown, loadOp: 'clear', storeOp: 'store', clearValue }] })
    pass.setBindGroup(0, group)
    for (const [kind, first, many, id, band] of f.steps) {
      if (kind === 'image') {
        const picture = band ?? images.get(id)?.group
        if (!picture) continue
        pass.setBindGroup(1, picture)
      }
      pass.setPipeline(pipes[kind])
      pass.draw(kind === 'tri' ? 3 : 6, many, 0, first)
    }
    pass.end()
  }
  let memory, source, copy
  function discard() {
    copy?.buffer.destroy()
    copy = source = null
  }
  function output() {
    source = memory ?? context.getCurrentTexture()
    // After presentation the browser owns the swapchain texture. An issued copy still completes.
    if (!memory) queueMicrotask(() => { if (!memory) source = null })
    return source
  }
  // The scene and flat commands share one encoder and one output texture.
  let pending
  function begin() {
    clock?.begin()
    const canvas = output()
    const shown = page ? page.target(canvas) : canvas.createView({ format: view })
    return { encoder: device.createCommandEncoder(), canvas, shown, clock }
  }
  function reset() {
    discard()
    memory?.destroy()
    memory = pending = null
    scenes?.reset()
    for (const image of images.values()) image.texture.destroy()
    images.clear()
    while (layers.length) layers.pop().texture.destroy()
  }
  return {
    text, reset, scenes,
    target(offscreen, w, h) {
      discard()
      if (Math.max(w, h) > device.limits.maxTextureDimension2D) return false
      if (offscreen && (memory?.width !== w || memory.height !== h)) {
        memory?.destroy()
        memory = device.createTexture({ size: [w, h], format, viewFormats: [view], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
      }
      return true
    },
    // Map only on request. Never keep a view of WASM memory across an asynchronous boundary.
    readback(out) {
      if (!copy) {
        if (!source) return 0
        const { width, height } = source, row = width * 4, stride = Math.ceil(row / 256) * 256
        if (out.length < row * height || stride * height > device.limits.maxBufferSize) return 0
        const buffer = device.createBuffer({ size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
        const encoder = device.createCommandEncoder()
        encoder.copyTextureToBuffer({ texture: source }, { buffer, bytesPerRow: stride }, [width, height])
        device.queue.submit([encoder.finish()])
        const request = copy = { buffer, row, stride, height }
        buffer.mapAsync(GPUMapMode.READ).then(() => {
          if (copy === request) request.bytes = new Uint8Array(buffer.getMappedRange())
        }).catch(() => { request.failed = true })
      }
      const { bytes, failed, row, stride, height } = copy
      if (failed) return 2
      if (out.length < row * height) return 0
      if (!bytes) return 1
      for (let y = 0; y < height; y++) out.set(bytes.subarray(y * stride, y * stride + row), y * row)
      return format === 'bgra8unorm' ? row * height : -row * height
    },
    smooths: smooths && !page,
    scene(info) {
      pending = begin()
      pending.direct = info.direct
      scenes.prepare(pending, info)
      return Number(clock.detailed)
    },
    /** Call this as a frame begins. What is asked for later counts from the next one. */
    start() { clock?.start() },
    card: [card.description, card.device, `${card.vendor} ${card.architecture}`].find(s => s?.trim()) ?? '',
    report: detailed => clock.ask(detailed),
    ready: () => !failed,
    submitted: () => submitted,
    completed: () => completed,
    busy: () => submitted - completed > 1,
    atlas(rows, from, to) { device.queue.writeTexture({ texture: atlas, origin: [0, from] }, rows, { bytesPerRow: ATLAS }, [ATLAS, to - from]) },
    close() { discard(); memory?.destroy(); context.unconfigure(); device.destroy() },
    image(id, bytes, w, h, fine) {
      if (!w || !h || w * h * 4 > bytes.length || Math.max(w, h) > device.limits.maxTextureDimension2D) return 0
      const texture = device.createTexture({ size: [w, h], format: 'rgba8unorm-srgb', mipLevelCount: fine ? 1 + Math.floor(Math.log2(Math.max(w, h))) : 1, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | (fine ? GPUTextureUsage.RENDER_ATTACHMENT : 0) })
      device.queue.writeTexture({ texture }, bytes, { bytesPerRow: w * 4 }, [w, h])
      if (fine) scenes.shrink(texture)
      id ||= nextImage++
      images.get(id)?.texture.destroy()
      images.set(id, { texture, group: pictureGroup(texture, fine ? far : smooth) })
      return id
    },
    release(id) { images.get(id)?.texture.destroy(); images.delete(id) },

    submit(f, w, h, scale, clear, done) {
      if (f.paint) bands(f, device, pictureGroup, nearest, layers, w, h, scale)
      else if (f.run) {
        text.scale(scale)
        shape(text, f)
      }
      for (const [texture, { side, depth, pixels, dirty }] of [[atlas, text.inks], [colors, text.colors]]) {
        const [from, to] = dirty.splice(0, 2, side, 0)
        if (to > from) device.queue.writeTexture({ texture, origin: [0, from] }, pixels, { offset: from * side * depth, bytesPerRow: side * depth }, [side, to - from])
      }
      for (const name of ['quad', 'glyph', 'clip', 'stroke', 'image', 'tri']) upload(name, f[name].bytes)
      const about = new DataView(new ArrayBuffer(16))
      about.setFloat32(0, w, true); about.setFloat32(4, h, true); about.setFloat32(8, scale, true); about.setUint32(12, submitted, true)
      device.queue.writeBuffer(uniforms, 0, about)
      if (!group) {
        const entries = [uniforms, buffers.quad, buffers.glyph, buffers.clip, buffers.stroke, buffers.image]
          .map((buffer, binding) => ({ binding, resource: { buffer } }))
        entries.push({ binding: 6, resource: atlas.createView() }, { binding: 7, resource: nearest },
          { binding: 8, resource: { buffer: buffers.tri } }, { binding: 9, resource: colors.createView() })
        group = device.createBindGroup({ layout: frameLayout, entries })
      }
      const { encoder, canvas, shown, direct } = pending ?? begin()
      pending = null
      const clearValue = [linear(clear >>> 16 & 255), linear(clear >>> 8 & 255), linear(clear & 255), (clear >>> 24) / 255]
      if (!direct) drawFlat(encoder, shown, clearValue, f)
      page?.show(encoder, canvas)
      clock?.end(encoder)
      device.queue.submit([encoder.finish()])
      clock?.sent()
      const frame = ++submitted, sent = performance.now()
      device.queue.onSubmittedWorkDone().then(() => {
        completed = frame
        clock?.back(sent)
        done?.()
      }, () => { failed = true; done?.() })
      return true
    },
  }
}
