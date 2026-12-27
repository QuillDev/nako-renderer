// Picture runs adapted from Blood UI (LICENSE.blood).
/** A picture's shape in one color. */
const shapes = new WeakMap()
function filled(image, color) {
  let own = shapes.get(image)?.get(color)
  if (!own) {
    own = Object.assign(document.createElement('canvas'), { width: image.naturalWidth, height: image.naturalHeight })
    const ink = own.getContext('2d')
    ink.drawImage(image, 0, 0)
    ink.globalCompositeOperation = 'source-in'
    ink.fillStyle = color
    ink.fillRect(0, 0, own.width, own.height)
    if (!shapes.has(image)) shapes.set(image, new Map())
    shapes.get(image).set(color, own)
  }
  return own
}

// U+E000, sources in preference order and finally the fallback letters.
function paintPicture(ink, text, color, w, h, lookup) {
  const parts = text.slice(1).split('|')
  const letters = parts.pop()
  // Square ones have a frame: a circle for a source that starts with "circle:", and rounded corners for any other.
  const framed = isCircle => {
    if (w !== h) return
    const side = isCircle ? 24 : w
    ink.translate((w - side) / 2, (h - side) / 2)
    w = h = side
    ink.beginPath()
    ink.roundRect(0.5, 0.5, side - 1, side - 1, isCircle ? side / 2 : 7.5)
    ink.fillStyle = '#fff'
    ink.fill()
    ink.strokeStyle = 'rgb(128 128 128 / 0.16)'
    ink.lineWidth = 1
    ink.stroke()
    ink.beginPath()
    ink.roundRect(1, 1, side - 2, side - 2, isCircle ? side / 2 - 1 : 7)
    ink.clip()
    ink.translate(1, 1)
    w = h = side - 2
  }
  for (const part of parts) {
    const isCircle = part.startsWith('circle:')
    const isShape = part.startsWith('ink:')
    const own = lookup(part.replace(/^(circle|ink):/, ''))
    if (own.state === 'loading') break
    if (own.state === 'missing') continue
    framed(isCircle)
    const { naturalWidth: iw, naturalHeight: ih } = own.image
    const source = isShape ? filled(own.image, color) : own.image
    const fit = Math.min(w / iw, h / ih)
    ink.drawImage(source, (w - iw * fit) / 2, (h - ih * fit) / 2, iw * fit, ih * fit)
    return
  }
  framed(true)
  ink.font = `600 ${letters.length > 1 ? 9 : 12}px "Inter Variable",sans-serif`
  ink.textBaseline = 'middle'
  ink.textAlign = 'center'
  ink.fillStyle = color
  ink.fillText(letters, w / 2, h / 2)
}

// Each window owns its decoded images. Never share a private URL across sessions.
export function createPictures(redraw, load) {
  const sources = new Map()
  let revision = 0, closed = false
  function lookup(src) {
    if (!src) return { state: 'missing' }
    let item = sources.get(src)
    if (!item) {
      const image = new Image()
      item = { image, state: 'loading' }
      sources.set(src, item)
      // A tainted canvas cannot be read back for the GPU atlas.
      image.crossOrigin = 'anonymous'
      if (!load) image.src = src
      item.ready = (load ? load(image, src) : image.decode()).then(() => { item.state = 'ready' }, () => { item.state = 'missing' }).then(() => {
        if (closed) return
        revision++
        redraw()
      })
    }
    return item
  }
  return {
    lookup,
    clear() { sources.clear(); revision++ },
    get revision() { return revision },
    close() { closed = true; sources.clear() },
    paint(ctx, text, ink, w, h) {
      ctx.save()
      paintPicture(ctx, text, ink, w, h, lookup)
      ctx.restore()
    },
  }
}
