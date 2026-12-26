// Canvas primitives adapted from Blood UI (LICENSE.blood).
import { QUAD_CLIP_INDEX } from './frame.js'

const QUAD_KIND = Object.freeze({
  rect: 0,
  vibrancy: 1,
  glass: 2,
  glassPill: 3,
  glow: 4,
  gradient: 5,
})

const QUAD = Object.freeze({
  rect: 0,
  clip: 16,
  kind: 32,
  flags: 36,
  radii: 40,
  border: 48,
  fill: 56,
  secondInk: 64,
  shadow: 72,
})

export function decodeHalf(word) {
  const sign = word & 0x8000 ? -1 : 1
  const exponent = (word >> 10) & 0x1f
  const frac = word & 0x03ff
  if (exponent === 0x1f) return frac ? NaN : sign * Infinity
  if (exponent === 0) return sign * frac * 2 ** -24
  return sign * (1024 + frac) * 2 ** (exponent - 25)
}

function linToSrgbByte(c) {
  if (!(c > 0)) return 0
  if (c >= 1) return 255
  const s = c < 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
  return Math.min(255, Math.max(0, Math.round(255 * s)))
}

function finiteNonNeg(v) {
  return Number.isFinite(v) && v > 0 ? v : 0
}

function reset2dPaintState(ctx) {
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.shadowColor = 'rgba(0,0,0,0)'
  ctx.shadowBlur = 0
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 0
  ctx.filter = 'none'
  if (typeof ctx.setLineDash === 'function') ctx.setLineDash([])
}

function sanitizeRadii(radii) {
  if (!radii) return null
  const r0 = finiteNonNeg(radii[0])
  const r1 = finiteNonNeg(radii[1])
  const r2 = finiteNonNeg(radii[2])
  const r3 = finiteNonNeg(radii[3])
  return (r0 || r1 || r2 || r3) ? [r0, r1, r2, r3] : null
}

export function clip(ctx, [x, y, w, h], radii = null) {
  if (x === 0 && y === 0 && w === 0 && h === 0) return
  const cw = finiteNonNeg(w)
  const ch = finiteNonNeg(h)
  const safeRadii = sanitizeRadii(radii)
  ctx.beginPath()
  if (!Number.isFinite(x) || !Number.isFinite(y) || cw === 0 || ch === 0) {
    ctx.rect(-1, -1, 0, 0)
  } else if (safeRadii) {
    ctx.roundRect(x, y, cw, ch, safeRadii)
  } else {
    ctx.rect(x, y, cw, ch)
  }
  ctx.clip()
}

export function color(data, p) {
  const half = off => decodeHalf(data.getUint16(off, true))
  const rawA = half(p + 6)
  if (!(rawA > 0) || !Number.isFinite(rawA)) return 'transparent'
  const a = Math.min(1, rawA)
  return `rgba(${linToSrgbByte(half(p) / rawA)},${linToSrgbByte(half(p + 2) / rawA)},${linToSrgbByte(half(p + 4) / rawA)},${a})`
}

export function createQuadPainter(ctx, clips, data, scale) {
  const half = p => decodeHalf(data.getUint16(p, true))
  return function drawOne(p, flags) {
    const x = data.getFloat32(p + QUAD.rect, true)
    const y = data.getFloat32(p + QUAD.rect + 4, true)
    const w = data.getFloat32(p + QUAD.rect + 8, true)
    const h = data.getFloat32(p + QUAD.rect + 12, true)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || !(w > 0 && h > 0)) return
    const kind = data.getUint32(p + QUAD.kind, true)
    const radii = [
      finiteNonNeg(half(p + QUAD.radii)),
      finiteNonNeg(half(p + QUAD.radii + 2)),
      finiteNonNeg(half(p + QUAD.radii + 4)),
      finiteNonNeg(half(p + QUAD.radii + 6)),
    ]
    const border = finiteNonNeg(half(p + QUAD.border))
    ctx.save()
    try {
      reset2dPaintState(ctx)
      if (flags & QUAD_CLIP_INDEX) {
        const at = (flags >>> 16) * 8
        clip(ctx, clips.slice(at, at + 4), clips.slice(at + 4, at + 8))
      } else {
        clip(ctx, [
          data.getFloat32(p + QUAD.clip, true),
          data.getFloat32(p + QUAD.clip + 4, true),
          data.getFloat32(p + QUAD.clip + 8, true),
          data.getFloat32(p + QUAD.clip + 12, true),
        ])
      }
      let hasShadow = false
      let blur = 0, dy = 0, sa = 0
      let strokeStyle = null
      if (kind === QUAD_KIND.gradient) {
        const vertical = half(p + QUAD.shadow) > 0.5
        const g = vertical
          ? ctx.createLinearGradient(x, y, x, y + h)
          : ctx.createLinearGradient(x, y, x + w, y)
        g.addColorStop(0, color(data, p + QUAD.fill))
        g.addColorStop(1, color(data, p + QUAD.secondInk))
        ctx.fillStyle = g
        const rimAlpha = Math.min(1, finiteNonNeg(half(p + QUAD.shadow + 2)))
        if (border > 0 && rimAlpha > 0.001) strokeStyle = `rgba(255,255,255,${rimAlpha})`
      } else {
        ctx.fillStyle = color(data, p + QUAD.fill)
        if (kind === QUAD_KIND.rect) {
          blur = finiteNonNeg(half(p + QUAD.shadow))
          const rawDy = half(p + QUAD.shadow + 2)
          dy = Number.isFinite(rawDy) ? rawDy : 0
          sa = Math.min(1, finiteNonNeg(half(p + QUAD.shadow + 6)))
          hasShadow = blur > 0.01 && sa > 0.001
        }
        if (border > 0 && kind !== QUAD_KIND.glow && kind !== QUAD_KIND.vibrancy) {
          strokeStyle = color(data, p + QUAD.secondInk)
        }
      }
      ctx.beginPath()
      ctx.roundRect(x, y, w, h, radii)
      if (hasShadow) {
        ctx.save()
        try {
          ctx.shadowColor = `rgba(0,0,0,${sa})`
          ctx.shadowBlur = blur * scale
          ctx.shadowOffsetX = 0
          ctx.shadowOffsetY = dy * scale
          ctx.fill()
        } finally {
          ctx.restore()
        }
        reset2dPaintState(ctx)
      } else {
        ctx.fill()
      }
      if (strokeStyle) {
        ctx.clip()
        ctx.lineWidth = 2 * border
        ctx.strokeStyle = strokeStyle
        ctx.stroke()
      }
    } finally {
      ctx.restore()
    }
  }
}
