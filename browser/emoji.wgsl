// Color glyphs for the browser. Adapted from Blood UI (LICENSE.blood).
@group(0) @binding(9) var color_atlas: texture_2d<f32>;

fn color_texel(uv: vec2<f32>) -> vec4<f32> {
    let c = textureSampleLevel(color_atlas, atlas_samp, uv, 0.0);
    return vec4<f32>(c.rgb * c.a, c.a);
}

// Emoji keep their own colors. Only the run's alpha applies.
@fragment
fn emoji_fs(in: GlyphVOut) -> @location(0) vec4<f32> {
    var clip_cov = 1.0;
    let slot = in.clip_ix & 0xFFFFu;
    if (slot < arrayLength(&clips)) {
        let cr = clips[slot];
        clip_cov = clip_coverage(cr, in.pt, 0.5 / max(u.scale, 1.0));
        let feather = (in.clip_ix >> 16u) & 0x3FFFu;
        if (feather != 0u) {
            let edge = min(in.pt.y - cr.rect.y, cr.rect.y + cr.rect.w - in.pt.y);
            clip_cov = clip_cov * clamp(edge * (64.0 / f32(feather)), 0.0, 1.0);
        }
    }
    let texel = 1.0 / vec2<f32>(textureDimensions(color_atlas));
    let here = step(in.cell, in.size);
    let back = step(vec2<f32>(1.0), in.cell);
    let c00 = color_texel(in.uv) * here.x * here.y;
    let c10 = color_texel(in.uv - vec2<f32>(texel.x, 0.0)) * back.x * here.y;
    let c01 = color_texel(in.uv - vec2<f32>(0.0, texel.y)) * here.x * back.y;
    let c11 = color_texel(in.uv - texel) * back.x * back.y;
    let c = mix(mix(c00, c10, in.frac.x), mix(c01, c11, in.frac.x), in.frac.y) * in.color.a * clip_cov;
    if (c.a <= 0.002) { discard; }
    return c;
}
