import { createWebGPU } from './draw.js'
import { prepare } from './frame.js'
import { createPictures } from './pictures.js'

const load = async name => {
  const response = await fetch(new URL(name, import.meta.url))
  if (!response.ok) throw Error(`${name} is missing`)
  return response.text()
}

// A canvas can't change context types once claimed. Probe WebGPU before touching it.
async function connect(canvas, scenes) {
  let device
  try {
    const adapter = await navigator.gpu?.requestAdapter()
    if (!adapter) return null
    device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'].filter(f => adapter.features.has(f)) })
    const [code, mesh, cull, depth] = await Promise.all(['shaders', ...scenes ? ['mesh', 'cull', 'depth'] : []].map(name => load(`${name}.wgsl`)))
    const context = canvas.getContext('webgpu')
    if (context) return { device, context, code, scenes: scenes && { mesh, cull, depth }, card: adapter.info }
  } catch { /* WebGPU can be present but denied by browser policy. */ }
  device?.destroy()
  return null
}

// `scenes` gets ready for 3D. With `needsGpu` it returns null without WebGPU and leaves the canvas unclaimed.
export async function openRenderer(canvas, { redraw = () => {}, lost = console.error, scenes = false, needsGpu = false } = {}) {
  const gpu = await connect(canvas, scenes)
  if (!gpu && needsGpu) return null
  const pictures = createPictures(redraw)
  let closed = false
  let draw
  if (gpu) {
    try { draw = createWebGPU(gpu, pictures) }
    catch (error) { gpu.context.unconfigure(); gpu.device.destroy(); throw error }
    gpu.device.lost.then(info => {
      if (!closed) lost(Error(`The graphics stopped (${info.reason}). Reload to start again.`))
    })
  } else {
    const { createCanvas } = await import('./canvas.js')
    draw = createCanvas(canvas, pictures)
  }
  return {
    ...draw,
    gpu: !!gpu,
    // Adapter for the UI host. Shaping takes place at the destination scale.
    frame(buffer, lanes, w, h, scale, done) {
      return !draw.busy() && draw.submit(prepare(buffer, lanes), w, h, scale, 0xff161618, done)
    },
    close() {
      if (closed) return
      closed = true
      pictures.close()
      draw.close()
    },
  }
}
