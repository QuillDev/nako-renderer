// Picks which spots of a crowd show, and with which mesh. It runs twice a frame.
// First it picks what showed in the last frame. Once those are drawn, it tests everything against their depth and picks what they missed.
struct Spot { at: vec3<f32>, color: u32, turn: vec4<f32>, size: vec3<f32>, shade: u32 }
struct Look {
    // Each points inwards.
    planes: array<vec4<f32>, 6>,
    // Where the viewer is, then how many times its radius over its distance a thing covers of the view's height.
    eye: vec4<f32>,
    // The middle of the mesh and its radius.
    ball: vec4<f32>,
    // The least share of the view's height each detail is for.
    least: vec4<f32>,
    view_proj: mat4x4<f32>,
    // Half the mesh's box, then how far its outline stands off.
    half: vec4<f32>,
    count: u32,
    details: u32,
    // How many places each detail has in `shown`.
    room: u32,
    // 0 the first time and 1 the second. 2 picks everything in view in one go.
    late: u32,
    // The size of the picture in pixels.
    wide: u32,
    high: u32,
    spare_a: u32,
    spare_b: u32,
}
struct Call { indices: u32, instances: atomic<u32>, first: u32, base: i32, start: u32 }

@group(0) @binding(0) var<uniform> look: Look;
@group(0) @binding(1) var<storage, read> spots: array<Spot>;
@group(0) @binding(2) var<storage, read_write> shown: array<u32>;
@group(0) @binding(3) var<storage, read_write> calls: array<Call, 4>;
// Whether each spot showed in the last frame.
@group(0) @binding(4) var<storage, read_write> seen: array<u32>;
// The farthest depth in each block of pixels, 2 wide in the first level and twice as wide in each one after.
@group(0) @binding(5) var<storage, read> deep: array<f32>;

fn turned(q: vec4<f32>, p: vec3<f32>) -> vec3<f32> {
    let t = 2.0 * cross(q.xyz, p);
    return p + t * q.w + cross(q.xyz, t);
}

// Whether what is already drawn covers all of the box.
fn hidden(s: Spot, mid: vec3<f32>) -> bool {
    var low = vec3<f32>(1.0e9);
    var high = vec3<f32>(-1.0e9);
    for (var k = 0u; k < 8u; k++) {
        let side = vec3<f32>(vec3<u32>(k, k >> 1u, k >> 2u) & vec3<u32>(1u)) * 2.0 - 1.0;
        let corner = mid + turned(s.turn, side * (look.half.xyz * abs(s.size) + look.half.w));
        let p = look.view_proj * vec4<f32>(corner, 1.0);
        // Something this close can't be judged.
        if (p.z <= 0.0 || p.w <= 0.0) { return false; }
        low = min(low, p.xyz / p.w);
        high = max(high, p.xyz / p.w);
    }
    let size = vec2<f32>(f32(look.wide), f32(look.high));
    let first = vec2<u32>(clamp(vec2<f32>(low.x + 1.0, 1.0 - high.y) * 0.5 * size, vec2<f32>(0.0), size - 1.0));
    let last = vec2<u32>(clamp(vec2<f32>(high.x + 1.0, 1.0 - low.y) * 0.5 * size, vec2<f32>(0.0), size - 1.0));
    // The first level where it touches at most two blocks each way.
    var start = 0u;
    var row = (look.wide + 1u) / 2u;
    var rows = (look.high + 1u) / 2u;
    var a = first / 2u;
    var b = last / 2u;
    while (any(b - a > vec2<u32>(1u))) {
        start += row * rows;
        row = (row + 1u) / 2u;
        rows = (rows + 1u) / 2u;
        a = a / 2u;
        b = b / 2u;
    }
    let far = max(max(deep[start + a.y * row + a.x], deep[start + a.y * row + b.x]), max(deep[start + b.y * row + a.x], deep[start + b.y * row + b.x]));
    return low.z > far;
}

@compute @workgroup_size(64) fn cull(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= look.count) { return; }
    let s = spots[i];
    let size = abs(s.size);
    let r = look.ball.w * max(size.x, max(size.y, size.z)) + look.half.w;
    let mid = s.at + turned(s.turn, look.ball.xyz * s.size);
    for (var k = 0u; k < 6u; k++) {
        if (dot(look.planes[k].xyz, mid) + look.planes[k].w < -r) { if (look.late == 1u) { seen[i] = 0u; } return; }
    }
    let share = r * look.eye.w / max(distance(mid, look.eye.xyz) - r, 0.0001);
    for (var d = 0u; d < look.details; d++) {
        if (share >= look.least[d]) {
            let was = seen[i] == 1u;
            if (look.late == 1u) {
                let shows = !hidden(s, mid);
                seen[i] = select(0u, 1u, shows);
                if (was || !shows) { return; }
            } else if (look.late == 0u && !was) { return; }
            shown[d * look.room + atomicAdd(&calls[d].instances, 1u)] = i;
            return;
        }
    }
    if (look.late == 1u) { seen[i] = 0u; }
}
