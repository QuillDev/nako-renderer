import { createWebGPU } from './draw.js'
import { prepare } from './frame.js'
import { createPictures } from './pictures.js'

// A canvas can't change context types once claimed. Probe WebGPU before touching it.
async function connect(canvas) {
  let device
  try {
    const adapter = await navigator.gpu?.requestAdapter()
    if (!adapter) return null
    device = await adapter.requestDevice()
    const response = await fetch(new URL('shaders.wgsl', import.meta.url))
    if (response.ok) {
      const code = await response.text()
      const context = canvas.getContext('webgpu')
      if (context) return { device, context, code }
    }
  } catch { /* WebGPU can be present but denied by browser policy. */ }
  device?.destroy()
  return null
}

export async function openRenderer(canvas, { redraw = () => {}, lost = console.error } = {}) {
  const gpu = await connect(canvas)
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
