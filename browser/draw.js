import { ATLAS, COLORS, createText, half } from './text.js'
import { groups, STRIDE } from './frame.js'
import { createClock } from './clock.js'
import { createScenes, PART } from './scene.js'
const GLYPH = STRIDE.glyph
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

/** Where the scene goes on a canvas `wide` by `high`, when showing it pixel for pixel is all the frame does. */
function straight(f, { slot, w, h, background }, clear, scaleX, scaleY, wide, high) {
  const [[kind, first, many, id] = []] = f.steps
  if (f.steps.length !== 1 || kind !== 'image' || many !== 1 || id !== slot) return null
  const m = f.image.mem, at = first * STRIDE.image, floats = o => [0, 4, 8, 12].map(i => m.getFloat32(at + o + i, true))
  const [x, y, width, height] = floats(0).map((v, i) => Math.round(v * (i % 2 ? scaleY : scaleX)))
  const isWhole = width === w && height === h && floats(32).join() === '0,0,1,1' && [48, 50, 52, 54].every(o => m.getUint16(at + o, true) === 0x3c00)
  const isCut = m.getUint32(at + 60, true) & 32 || floats(16).some(v => v)
  if (!isWhole || isCut || x < 0 || y < 0 || x + w > wide || y + h > high || background[3] !== 1) return null
  // One clear fills the scene and what is around it.
  if ((w !== wide || h !== high) && background.some((v, i) => Math.abs(v - clear[i]) > 1e-4)) return null
  return { x, y, wide, high }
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
  const buffers = {}, images = new Map()
  const pictureGroup = texture => device.createBindGroup({ layout: imageLayout, entries: [{ binding: 0, resource: texture.createView() }, { binding: 1, resource: smooth }] })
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
      layout: imageLayout, picture: id => images.get(id)?.group ?? white,
      keep(id, texture) { images.set(id, { texture, group: pictureGroup(texture) }) },
    })
  }
  function drawFlat(encoder, shown, clearValue, f) {
    const pass = encoder.beginRenderPass({ ...clock?.pass(PART.show), colorAttachments: [{ view: shown, loadOp: 'clear', storeOp: 'store', clearValue }] })
    pass.setBindGroup(0, group)
    for (const [kind, first, many, id] of f.steps) {
      if (kind === 'image') {
        const image = images.get(id)
        if (!image) continue
        pass.setBindGroup(1, image.group)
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
  function reset() {
    discard()
    memory?.destroy()
    memory = null
    scenes?.reset()
    for (const image of images.values()) image.texture.destroy()
    images.clear()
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
    /** Call this as a frame begins. What is asked for later counts from the next one. */
    start() { clock?.start() },
    card: [card.description, card.device, `${card.vendor} ${card.architecture}`].find(s => s?.trim()) ?? '',
    report: detailed => clock.ask(detailed),
    ready: () => !failed,
    submitted: () => submitted,
    completed: () => completed,
    busy: () => submitted - completed > 1,
    atlas(mask) { device.queue.writeTexture({ texture: atlas }, mask, { bytesPerRow: ATLAS }, [ATLAS, ATLAS]) },
    close() { discard(); memory?.destroy(); context.unconfigure(); device.destroy() },
    image(id, bytes, w, h) {
      if (!w || !h || w * h * 4 > bytes.length || Math.max(w, h) > device.limits.maxTextureDimension2D) return 0
      const texture = device.createTexture({ size: [w, h], format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
      device.queue.writeTexture({ texture }, bytes, { bytesPerRow: w * 4 }, [w, h])
      id ||= nextImage++
      images.get(id)?.texture.destroy()
      images.set(id, { texture, group: pictureGroup(texture) })
      return id
    },
    release(id) { images.get(id)?.texture.destroy(); images.delete(id) },

    submit(f, w, h, scale, clear, done) {
      if (f.run) {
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
      const encoder = device.createCommandEncoder()
      clock?.begin()
      const clearValue = [linear(clear >>> 16 & 255), linear(clear >>> 8 & 255), linear(clear & 255), (clear >>> 24) / 255]
      const canvas = output(), shown = page ? page.target(canvas) : canvas.createView({ format: view })
      const scene = scenes?.about()
      const place = scene && smooths && !page ? straight(f, scene, clearValue, canvas.width / w, canvas.height / h, canvas.width, canvas.height) : null
      if (scene) scenes.draw(encoder, clock, place && { ...place, view: shown })
      if (!place) drawFlat(encoder, shown, clearValue, f)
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
