// Picks which spots of a crowd show, and with which mesh.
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
    count: u32,
    details: u32,
    // How many places each detail has in `shown`.
    room: u32,
    spare: u32,
}
struct Call { indices: u32, instances: atomic<u32>, first: u32, base: i32, start: u32 }

@group(0) @binding(0) var<uniform> look: Look;
@group(0) @binding(1) var<storage, read> spots: array<Spot>;
@group(0) @binding(2) var<storage, read_write> shown: array<u32>;
@group(0) @binding(3) var<storage, read_write> calls: array<Call, 4>;

fn turned(q: vec4<f32>, p: vec3<f32>) -> vec3<f32> {
    let t = 2.0 * cross(q.xyz, p);
    return p + t * q.w + cross(q.xyz, t);
}

@compute @workgroup_size(64) fn cull(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= look.count) { return; }
    let s = spots[i];
    let size = abs(s.size);
    let r = look.ball.w * max(size.x, max(size.y, size.z));
    let mid = s.at + turned(s.turn, look.ball.xyz * s.size);
    for (var k = 0u; k < 6u; k++) {
        if (dot(look.planes[k].xyz, mid) + look.planes[k].w < -r) { return; }
    }
    let share = r * look.eye.w / max(distance(mid, look.eye.xyz) - r, 0.0001);
    for (var d = 0u; d < look.details; d++) {
        if (share >= look.least[d]) {
            shown[d * look.room + atomicAdd(&calls[d].instances, 1u)] = i;
            return;
        }
    }
}
