import { createWebGPU } from './draw.js'
import { prepare } from './frame.js'
import { createPictures } from './pictures.js'

const load = async name => {
  const response = await fetch(new URL(name, import.meta.url))
  if (!response.ok) throw Error(`${name} is missing`)
  return response.text()
}

// Some browsers smooth into a canvas without regard to sRGB, which makes edges dark. Half white and half black must come out as 188.
async function smooths(device) {
  const stored = navigator.gpu.getPreferredCanvasFormat(), format = `${stored}-srgb`
  const module = device.createShaderModule({ code: '@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1, 0, 1); } @fragment fn fs() -> @location(0) vec4f { return vec4f(1); }' })
  const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format }] }, multisample: { count: 4, mask: 3 } })
  const make = (sampleCount, usage) => device.createTexture({ size: [1, 1], format: stored, viewFormats: [format], sampleCount, usage })
  const from = make(4, GPUTextureUsage.RENDER_ATTACHMENT), to = make(1, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC)
  const read = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), encoder = device.createCommandEncoder()
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view: from.createView({ format }), resolveTarget: to.createView({ format }), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'discard' }] })
  pass.setPipeline(pipeline)
  pass.draw(3)
  pass.end()
  encoder.copyTextureToBuffer({ texture: to }, { buffer: read }, [1, 1])
  device.queue.submit([encoder.finish()])
  await read.mapAsync(GPUMapMode.READ)
  const [value] = new Uint8Array(read.getMappedRange())
  for (const own of [from, to, read]) own.destroy()
  return Math.abs(value - 188) < 3
}

// A canvas can't change context types once claimed. Probe WebGPU before touching it.
async function connect(canvas, scenes) {
  let device
  try {
    const adapter = await navigator.gpu?.requestAdapter()
    if (!adapter) return null
    device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'].filter(f => adapter.features.has(f)) })
    const [code, mesh, cull, depth, bloom] = await Promise.all(['shaders', ...scenes ? ['mesh', 'cull', 'depth', 'bloom'] : []].map(name => load(`${name}.wgsl`)))
    const straight = scenes && await smooths(device)
    const context = canvas.getContext('webgpu')
    if (context) return { device, context, code, smooths: straight, scenes: scenes && { mesh, cull, depth, bloom }, card: adapter.info }
  } catch { /* WebGPU can be present but denied by browser policy. */ }
  device?.destroy()
  return null
}

// `scenes` gets ready for 3D. With `needsGpu` it returns null without WebGPU and leaves the canvas unclaimed.
// `transparent` shows the page behind the canvas wherever a UI frame draws nothing.
export async function openRenderer(canvas, { redraw = () => {}, lost = console.error, scenes = false, needsGpu = false, transparent = false, artwork } = {}) {
  const gpu = await connect(canvas, scenes)
  if (!gpu && needsGpu) return null
  const pictures = createPictures(redraw, artwork?.load)
  let closed = false
  let draw
  if (gpu) {
    try { draw = createWebGPU(gpu, pictures, transparent) }
    catch (error) { gpu.context.unconfigure(); gpu.device.destroy(); throw error }
    gpu.device.lost.then(info => {
      if (!closed) lost(Error(`The graphics stopped (${info.reason}). Reload to start again.`))
    })
  } else {
    const { createCanvas } = await import('./canvas.js')
    // Keep the same transparent text antialiasing as the WebGPU bands.
    draw = createCanvas(canvas, pictures, transparent || !!artwork)
  }
  const art = artwork && (await import('./artwork.js')).createArtwork(artwork, pictures, draw.text, redraw)
  return {
    ...draw, artwork: art,
    gpu: !!gpu,
    // Adapter for the UI host. Shaping takes place at the destination scale.
    frame(buffer, lanes, w, h, scale, done) {
      return !draw.busy() && draw.submit(art ? art.plan(lanes, scale) : prepare(buffer, lanes), w, h, scale, transparent ? 0 : 0xff161618, done)
    },
    close() {
      if (closed) return
      closed = true
      pictures.close()
      draw.close()
    },
  }
}
