// Spreads what is brighter than 1 around it: smaller and smaller copies, then added up again on the way back.
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(1) @binding(0) var spread: texture_2d<f32>;
@group(1) @binding(1) var spread_samp: sampler;
@group(2) @binding(0) var<uniform> strength: vec4<f32>;

struct Spot { @builtin(position) at: vec4<f32>, @location(0) uv: vec2<f32> }
@vertex fn whole_vs(@builtin(vertex_index) i: u32) -> Spot {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return Spot(vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}
fn tap(uv: vec2<f32>) -> vec3<f32> { return textureSampleLevel(image, samp, uv, 0.0).rgb; }
fn over(uv: vec2<f32>) -> vec4<f32> {
    let c = max(tap(uv) - 1.0, vec3<f32>(0.0));
    // One very bright pixel counts for less, or it would flicker.
    return vec4<f32>(c, 1.0) / (1.0 + max(c.r, max(c.g, c.b)));
}
@fragment fn bright_fs(p: Spot) -> @location(0) vec4<f32> {
    let d = 1.0 / vec2<f32>(textureDimensions(image));
    let c = over(p.uv - d) + over(p.uv + vec2<f32>(d.x, -d.y)) + over(p.uv + vec2<f32>(-d.x, d.y)) + over(p.uv + d);
    return vec4<f32>(c.rgb / c.a, 1.0);
}
@fragment fn down_fs(p: Spot) -> @location(0) vec4<f32> {
    let d = 1.0 / vec2<f32>(textureDimensions(image));
    let c = tap(p.uv) * 4.0 + tap(p.uv - d) + tap(p.uv + vec2<f32>(d.x, -d.y)) + tap(p.uv + vec2<f32>(-d.x, d.y)) + tap(p.uv + d);
    return vec4<f32>(c / 8.0, 1.0);
}
@fragment fn up_fs(p: Spot) -> @location(0) vec4<f32> {
    let d = 0.5 / vec2<f32>(textureDimensions(image));
    let x = vec2<f32>(d.x * 2.0, 0.0);
    let y = vec2<f32>(0.0, d.y * 2.0);
    let c = tap(p.uv - x) + tap(p.uv + x) + tap(p.uv - y) + tap(p.uv + y) + 2.0 * (tap(p.uv - d) + tap(p.uv + d) + tap(p.uv + vec2<f32>(d.x, -d.y)) + tap(p.uv + vec2<f32>(-d.x, d.y)));
    return vec4<f32>(c / 12.0, 1.0);
}
@fragment fn show_fs(p: Spot) -> @location(0) vec4<f32> {
    return vec4<f32>(tap(p.uv) + textureSampleLevel(spread, spread_samp, p.uv, 0.0).rgb * strength.x, 1.0);
}

// Half as wide and half as high, for the smaller copies of a picture. See-through pixels count for less.
@fragment fn copy_fs(p: Spot) -> @location(0) vec4<f32> {
    let last = vec2<i32>(textureDimensions(image)) - 1;
    let at = vec2<i32>(p.at.xy) * 2;
    var sum = vec4<f32>(0.0);
    for (var k = 0; k < 4; k++) {
        let c = textureLoad(image, min(at + vec2<i32>(k & 1, k >> 1u), last), 0);
        let share = c.a + 0.00004;
        sum += vec4<f32>(c.rgb * share, share);
    }
    return vec4<f32>(sum.rgb / sum.a, sum.a / 4.0);
}
