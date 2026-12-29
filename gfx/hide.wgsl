// Finds which meshes are wholly behind what is drawn so far. `cull.wgsl` does the same for crowds.
struct Look {
    count: u32,
    // The size of the picture in pixels.
    wide: u32,
    high: u32,
    spare: u32,
}
// The middle of the mesh's box and which of `places` it stands in, then half its size.
struct Box { mid: vec3<f32>, place: u32, half: vec4<f32> }
struct Call { indices: u32, instances: u32, first: u32, base: i32, start: u32 }

@group(0) @binding(0) var<uniform> look: Look;
@group(0) @binding(1) var<storage, read> boxes: array<Box>;
@group(0) @binding(2) var<storage, read_write> calls: array<Call>;
@group(0) @binding(3) var<storage, read_write> seen: array<u32>;
// The farthest depth in each block of pixels, as `depth.wgsl` leaves it.
@group(0) @binding(4) var<storage, read> deep: array<f32>;
// From a mesh's own space straight to the screen's.
@group(0) @binding(5) var<storage, read> places: array<mat4x4<f32>>;

fn hidden(b: Box) -> bool {
    let m = places[b.place];
    var low = vec3<f32>(1.0e9);
    var high = vec3<f32>(-1.0e9);
    for (var k = 0u; k < 8u; k++) {
        let side = vec3<f32>(vec3<u32>(k, k >> 1u, k >> 2u) & vec3<u32>(1u)) * 2.0 - 1.0;
        let p = m * vec4<f32>(b.mid + side * b.half.xyz, 1.0);
        // Something this close can't be judged.
        if (p.z <= 0.0 || p.w <= 0.0) { return false; }
        low = min(low, p.xyz / p.w);
        high = max(high, p.xyz / p.w);
    }
    let size = vec2<f32>(f32(look.wide), f32(look.high));
    let first = vec2<u32>(clamp(vec2<f32>(low.x + 1.0, 1.0 - high.y) * 0.5 * size, vec2<f32>(0.0), size - 1.0));
    let last = vec2<u32>(clamp(vec2<f32>(high.x + 1.0, 1.0 - low.y) * 0.5 * size, vec2<f32>(0.0), size - 1.0));
    // The first level where it touches at most four blocks each way.
    var start = 0u;
    var row = (look.wide + 1u) / 2u;
    var rows = (look.high + 1u) / 2u;
    var a = first / 2u;
    var z = last / 2u;
    while (any(z - a > vec2<u32>(3u))) {
        start += row * rows;
        row = (row + 1u) / 2u;
        rows = (rows + 1u) / 2u;
        a = a / 2u;
        z = z / 2u;
    }
    for (var y = a.y; y <= z.y; y++) {
        for (var x = a.x; x <= z.x; x++) { if (low.z <= deep[start + y * row + x]) { return false; } }
    }
    return true;
}

@compute @workgroup_size(64) fn hide(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= look.count) { return; }
    let shows = select(1u, 0u, hidden(boxes[i]));
    seen[i] = shows;
    calls[i].instances = shows;
}
