// Works out the farthest depth in each block of pixels, for `cull.wgsl` to test against.
struct Level {
    // The size of what is read, in pixels or blocks.
    wide: u32,
    high: u32,
    // Where the level read and the level written start in `deep`.
    source: u32,
    start: u32,
}
@group(0) @binding(0) var<uniform> level: Level;
@group(0) @binding(1) var<storage, read_write> deep: array<f32>;
@group(0) @binding(2) var drawn: texture_depth_multisampled_2d;
// Each first pass reads just one of these two kinds of depth at binding 2.
@group(0) @binding(2) var single: texture_depth_2d;

fn put(at: vec2<u32>, v: f32) { deep[level.start + at.y * ((level.wide + 1u) / 2u) + at.x] = v; }
fn outside(at: vec2<u32>) -> bool { return any(at * 2u >= vec2<u32>(level.wide, level.high)); }

@compute @workgroup_size(8, 8) fn depth_first(@builtin(global_invocation_id) id: vec3<u32>) {
    if (outside(id.xy)) { return; }
    var far = 0.0;
    for (var k = 0u; k < 4u; k++) {
        let p = min(id.xy * 2u + vec2<u32>(k & 1u, k >> 1u), vec2<u32>(level.wide, level.high) - 1u);
        for (var n = 0; n < 4; n++) { far = max(far, textureLoad(drawn, vec2<i32>(p), n)); }
    }
    put(id.xy, far);
}
@compute @workgroup_size(8, 8) fn depth_next(@builtin(global_invocation_id) id: vec3<u32>) {
    if (outside(id.xy)) { return; }
    var far = 0.0;
    for (var k = 0u; k < 4u; k++) {
        let p = min(id.xy * 2u + vec2<u32>(k & 1u, k >> 1u), vec2<u32>(level.wide, level.high) - 1u);
        far = max(far, deep[level.source + p.y * level.wide + p.x]);
    }
    put(id.xy, far);
}
@compute @workgroup_size(8, 8) fn depth_single(@builtin(global_invocation_id) id: vec3<u32>) {
    if (outside(id.xy)) { return; }
    var far = 0.0;
    for (var k = 0u; k < 4u; k++) {
        let p = min(id.xy * 2u + vec2<u32>(k & 1u, k >> 1u), vec2<u32>(level.wide, level.high) - 1u);
        far = max(far, textureLoad(single, vec2<i32>(p), 0));
    }
    put(id.xy, far);
}
