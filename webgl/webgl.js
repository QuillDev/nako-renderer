// The WebGL 2 calls `gl.blood` declares, one for one. Objects go by number, and 0 is none.
// `restored` runs when the browser gives a lost context back, so the app can draw again.
export function webgl(canvas, memory, restored = () => {}) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true })
  const objects = [null], free = []
  // `broken` is the context whose shaders didn't build. Trying them again every frame wouldn't help.
  let context = 1, broken = 0
  // Timing waits for someone to ask, since it can slow drawing down.
  let clock = null, asked = 0, timing = null, waiting = [], spent = -1, passes = []
  // The frames the card may still be drawing, and when each was sent.
  let marks = [], submitted = 0n, came = 0, watched = -Infinity, rough = -1, polling = false
  // How the canvas stores colours, once that was asked for.
  let stored = 0, readable = false
  canvas.addEventListener('webglcontextlost', v => v.preventDefault())
  canvas.addEventListener('webglcontextrestored', () => { objects.length = 1; free.length = 0; context += 1; clock = null; timing = null; waiting = []; spent = -1; passes = []; marks = []; rough = -1; stored = 0; restored() })
  const part = i => { const query = gl.createQuery(); gl.beginQuery(clock.TIME_ELAPSED_EXT, query); timing.parts.push([i, query]) }
  // A synchronous read also finishes earlier work when sync objects are unavailable or stale.
  const finish = () => {
    const buffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, buffer)
  }
  // Browsers that hide the card's own timer still say when a frame came back. It was busy with it since then or since the last one came.
  const settle = (finished = false, recover = false) => {
    while (marks.length) {
      if (!finished && gl.getSyncParameter(marks[0][0], gl.SYNC_STATUS) !== gl.SIGNALED) {
        if (!recover || performance.now() - marks[0][1] <= 1000) break
        finish(); finished = true
      }
      const [mark, sent] = marks.shift(), now = performance.now()
      gl.deleteSync(mark); rough = now - Math.max(sent, came); came = now
    }
  }
  const poll = () => { polling = false; if (!gl.isContextLost()) { settle(); watch() } }
  const watch = () => { if (!polling && !clock && marks.length && performance.now() - watched < 1000) { polling = true; setTimeout(poll, 1) } }
  const keep = own => { if (!own) return 0; const i = free.pop() ?? objects.length; objects[i] = own; return i }
  const drop = (i, call) => { if (i) { gl[call](objects[i]); objects[i] = null; free.push(i) } }
  const bytes = (at, n) => new Uint8Array(memory().buffer, at >>> 0, n >>> 0)
  const text = (at, n) => new TextDecoder().decode(bytes(at, n).slice())
  return {
    webgl_ready: () => gl && !gl.isContextLost() && broken !== context ? context : 0,
    webgl_card: (at, n) => {
      const full = gl.getExtension('WEBGL_debug_renderer_info') ? gl.getParameter(0x9246) : gl.getParameter(gl.RENDERER)
      // Chrome wraps the name in the maker and the driver.
      const name = (/^ANGLE \([^,]*, (.*), [^,]*\)$/.exec(full)?.[1] ?? full ?? '').replace('ANGLE Metal Renderer: ', '')
      return new TextEncoder().encodeInto(name, bytes(at, n)).written
    },
    webgl_time: () => {
      if (!asked || waiting.length > 3) return
      clock ??= gl.getExtension('EXT_disjoint_timer_query_webgl2')
      if (clock) { timing = { detailed: asked > 1, parts: [] }; part(0) }
      asked = 0
    },
    webgl_time_pass: i => { if (timing?.detailed) { gl.endQuery(clock.TIME_ELAPSED_EXT); part(i) } },
    webgl_time_end: () => { if (timing) { gl.endQuery(clock.TIME_ELAPSED_EXT); waiting.push(timing); timing = null } },
    webgl_gpu_ms: detailed => {
      asked = detailed ? 2 : 1
      watched = performance.now()
      while (waiting.length && gl.getQueryParameter(waiting[0].parts.at(-1)[1], gl.QUERY_RESULT_AVAILABLE)) {
        const { parts } = waiting.shift(), valid = !gl.getParameter(clock.GPU_DISJOINT_EXT)
        if (valid) { spent = 0; passes = [] }
        for (const [i, query] of parts) {
          if (valid) { const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6; spent += ms; passes[i] = (passes[i] ?? 0) + ms }
          gl.deleteQuery(query)
        }
      }
      return clock ? spent : rough
    },
    webgl_is_rough: () => clock ? 0 : 1,
    webgl_now: () => performance.now(),
    webgl_pass_ms: i => passes[i] ?? -1,
    webgl_read_pixels: (at, w, h, offscreen) => {
      if (!offscreen && (!readable || gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h)) return 0
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes(at, w * h * 4))
      if (gl.getError() || gl.isContextLost()) return 0
      settle(true)
      return 1
    },
    // Reading a pixel makes the browser finish everything before it.
    webgl_wait() {
      finish()
      // Sync objects may still read as unsignaled until the next browser task.
      settle(true)
    },
    webgl_size: (w, h, linear) => {
      const want = linear ? gl.SRGB8_ALPHA8 : gl.RGBA8
      if (canvas.width === w && canvas.height === h && (stored || gl.RGBA8) === want) return
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      if (stored || linear) { gl.drawingBufferStorage(want, w, h); stored = want }
    },
    webgl_canvas_samples: () => {
      if (!gl.drawingBufferStorage) return 0
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      while (gl.getError()) if (gl.isContextLost()) return 0
      gl.drawingBufferStorage(gl.SRGB8_ALPHA8, canvas.width, canvas.height); stored = gl.SRGB8_ALPHA8
      return gl.getError() ? 0 : gl.getParameter(gl.SAMPLES)
    },
    webgl_program: (va, vn, fa, fn) => {
      const program = gl.createProgram()
      for (const [kind, source] of [[gl.VERTEX_SHADER, text(va, vn)], [gl.FRAGMENT_SHADER, text(fa, fn)]]) {
        const shader = gl.createShader(kind)
        gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader); gl.deleteShader(shader)
      }
      gl.linkProgram(program)
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) return keep(program)
      if (!gl.isContextLost()) { broken = context; console.error(gl.getProgramInfoLog(program)) }
      return 0
    },
    webgl_block: (p, at, n, slot) => { const i = gl.getUniformBlockIndex(objects[p], text(at, n)); if (i !== gl.INVALID_INDEX) gl.uniformBlockBinding(objects[p], i, slot) },
    webgl_uniform: (p, at, n) => keep(gl.getUniformLocation(objects[p], text(at, n))),
    webgl_uniform1i: (u, v) => gl.uniform1i(objects[u], v),
    webgl_uniform4f: (u, a, b, c, d) => gl.uniform4f(objects[u], a, b, c, d),
    webgl_delete_program: i => drop(i, 'deleteProgram'),
    webgl_use_program: p => gl.useProgram(objects[p]),
    webgl_create_buffer: () => keep(gl.createBuffer()),
    webgl_delete_buffer: i => drop(i, 'deleteBuffer'),
    webgl_bind_buffer: (target, i) => gl.bindBuffer(target, objects[i]),
    webgl_buffer_data: (target, at, n, usage) => gl.bufferData(target, bytes(at, n), usage),
    webgl_buffer_sub_data: (target, from, at, n) => gl.bufferSubData(target, from, bytes(at, n)),
    webgl_bind_buffer_range: (target, slot, i, from, n) => gl.bindBufferRange(target, slot, objects[i], from, n),
    webgl_create_vertex_array: () => keep(gl.createVertexArray()),
    webgl_delete_vertex_array: i => drop(i, 'deleteVertexArray'),
    webgl_bind_vertex_array: i => gl.bindVertexArray(objects[i]),
    webgl_attribute: (slot, size, stride, from) => { gl.enableVertexAttribArray(slot); gl.vertexAttribPointer(slot, size, gl.FLOAT, false, stride, from) },
    webgl_own_attribute: (slot, size, whole, stride, from) => {
      gl.enableVertexAttribArray(slot); gl.vertexAttribDivisor(slot, 1)
      whole ? gl.vertexAttribIPointer(slot, size, gl.UNSIGNED_INT, stride, from) : gl.vertexAttribPointer(slot, size, gl.FLOAT, false, stride, from)
    },
    webgl_create_texture: () => keep(gl.createTexture()),
    webgl_delete_texture: i => drop(i, 'deleteTexture'),
    webgl_bind_texture: (unit, i) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, objects[i]) },
    webgl_tex_storage: (levels, format, w, h) => gl.texStorage2D(gl.TEXTURE_2D, levels, format, w, h),
    webgl_tex_sub_image: (w, h, at, n) => gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes(at, n)),
    webgl_tex_shrink: () => {
      gl.generateMipmap(gl.TEXTURE_2D)
      const more = gl.getExtension('EXT_texture_filter_anisotropic')
      if (more) gl.texParameterf(gl.TEXTURE_2D, more.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(more.MAX_TEXTURE_MAX_ANISOTROPY_EXT)))
    },
    webgl_has_bright: () => gl.getExtension('EXT_color_buffer_float') ? 1 : 0,
    webgl_depth_write: on => gl.depthMask(!!on),
    webgl_blend_over: () => gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA),
    webgl_tex_parameter: (name, value) => gl.texParameteri(gl.TEXTURE_2D, name, value),
    webgl_create_renderbuffer: () => keep(gl.createRenderbuffer()),
    webgl_delete_renderbuffer: i => drop(i, 'deleteRenderbuffer'),
    webgl_renderbuffer: (i, samples, format, w, h) => { gl.bindRenderbuffer(gl.RENDERBUFFER, objects[i]); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h) },
    webgl_create_framebuffer: () => keep(gl.createFramebuffer()),
    webgl_delete_framebuffer: i => drop(i, 'deleteFramebuffer'),
    webgl_bind_framebuffer: (target, i) => gl.bindFramebuffer(target, objects[i]),
    webgl_attach_renderbuffer: (point, i) => gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, objects[i]),
    webgl_attach_texture: i => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, objects[i], 0),
    webgl_attach_depth: i => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, objects[i], 0),
    webgl_complete: () => gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE ? 1 : 0,
    webgl_resolve: (w, h) => gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST),
    webgl_forget: point => gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [point]),
    webgl_pending: token => { settle(); return Number(marks.some(mark => mark[2] === token)) },
    webgl_is_behind: () => {
      settle(false, true)
      return marks.length > 1 ? 1 : 0
    },
    webgl_sent: () => {
      // The default drawing buffer can be discarded when control returns to the browser.
      readable = true
      queueMicrotask(() => { readable = false })
      const mark = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      submitted++
      if (mark) marks.push([mark, performance.now(), submitted])
      else { finish(); settle(true) }
      gl.flush(); watch()
      return submitted
    },
    webgl_viewport: (x, y, w, h) => gl.viewport(x, y, w, h),
    webgl_scissor: (x, y, w, h) => gl.scissor(x, y, w, h),
    webgl_clear: (r, g, b, a, mask) => { gl.clearColor(r, g, b, a); gl.clear(mask) },
    webgl_toggle: (what, on) => on ? gl.enable(what) : gl.disable(what),
    webgl_cull_face: side => gl.cullFace(side),
    webgl_front_face: order => gl.frontFace(order),
    webgl_blend: (from, to) => gl.blendFunc(from, to),
    webgl_draw_arrays: count => gl.drawArrays(gl.TRIANGLES, 0, count),
    webgl_draw_elements: count => gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0),
    webgl_draw_many: (count, instances) => gl.drawElementsInstanced(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0, instances),
  }
}
