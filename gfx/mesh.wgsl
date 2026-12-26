struct Scene {
    view_proj: mat4x4<f32>,
    // Towards the light.
    sun: vec4<f32>,
}

struct Draw {
    model: mat4x4<f32>,
    color: vec4<f32>,
    shade: vec4<f32>,
    edge: vec4<f32>,
    // Shift, sharpness.
    toon: vec4<f32>,
}

// One thing in a crowd. Colours are packed sRGB, red lowest.
struct Spot { at: vec3<f32>, color: u32, turn: vec4<f32>, size: vec3<f32>, shade: u32 }

struct Pose { joints: array<mat4x4<f32>, 256> }

@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var<uniform> item: Draw;
@group(0) @binding(2) var<uniform> pose: Pose;
@group(0) @binding(3) var<storage, read> spots: array<Spot>;
@group(1) @binding(0) var color_map: texture_2d<f32>;
@group(1) @binding(1) var color_samp: sampler;
@group(2) @binding(0) var shade_map: texture_2d<f32>;
@group(2) @binding(1) var shade_samp: sampler;

struct Corner {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    @location(3) edge: f32,
    @location(4) shift: f32,
    @location(5) joints: vec4<f32>,
    @location(6) weights: vec4<f32>,
}

struct Point {
    @builtin(position) at: vec4<f32>,
    @location(0) normal: vec3<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) shift: f32,
}

fn place(c: Corner, grow: f32) -> Point {
    let m = item.model;
    let j = vec4<u32>(c.joints);
    let w = c.weights;
    let bend = pose.joints[j.x] * w.x + pose.joints[j.y] * w.y + pose.joints[j.z] * w.z + pose.joints[j.w] * w.w;
    // What the joints don't hold stays where it is.
    let rest = 1.0 - (w.x + w.y + w.z + w.w);
    let pos = (bend * vec4<f32>(c.pos, 1.0)).xyz + c.pos * rest;
    let normal = (bend * vec4<f32>(c.normal, 0.0)).xyz + c.normal * rest;
    // Columns over their squared length turn normals correctly on stretched boxes.
    let n = normalize(m[0].xyz * (normal.x / dot(m[0].xyz, m[0].xyz))
        + m[1].xyz * (normal.y / dot(m[1].xyz, m[1].xyz))
        + m[2].xyz * (normal.z / dot(m[2].xyz, m[2].xyz)));
    let world = (m * vec4<f32>(pos, 1.0)).xyz + n * grow;
    return Point(scene.view_proj * vec4<f32>(world, 1.0), n, c.uv, c.shift);
}

@vertex fn mesh_vs(c: Corner) -> Point { return place(c, 0.0); }
@vertex fn edge_vs(c: Corner) -> Point { return place(c, c.edge); }

fn toon(normal: vec3<f32>, front: bool, shift: f32, dark: vec3<f32>, lit: vec3<f32>) -> vec3<f32> {
    let n = normalize(normal) * select(-1.0, 1.0, front);
    let soft = max(1.0 - item.toon.y, 0.001);
    let amount = clamp((dot(n, scene.sun.xyz) + item.toon.x + shift + soft) / (2.0 * soft), 0.0, 1.0);
    return mix(dark, lit, amount);
}

@fragment fn mesh_fs(p: Point, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    let d = item;
    let uv = fract(p.uv);
    let lit = textureSampleLevel(color_map, color_samp, uv, 0.0) * d.color;
    if (lit.a < 0.5) { discard; }
    let dark = textureSampleLevel(shade_map, shade_samp, uv, 0.0).rgb * d.shade.rgb;
    return vec4<f32>(toon(p.normal, front, p.shift, dark, lit.rgb), 1.0);
}

@fragment fn edge_fs(p: Point) -> @location(0) vec4<f32> { return vec4<f32>(item.edge.rgb, 1.0); }

struct Member {
    @builtin(position) at: vec4<f32>,
    @location(0) normal: vec3<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) shift: f32,
    @location(3) @interpolate(flat) color: vec3<f32>,
    @location(4) @interpolate(flat) shade: vec3<f32>,
}

fn turned(q: vec4<f32>, p: vec3<f32>) -> vec3<f32> {
    let t = 2.0 * cross(q.xyz, p);
    return p + t * q.w + cross(q.xyz, t);
}
fn linear(c: u32) -> vec3<f32> {
    let v = unpack4x8unorm(c).rgb;
    return mix(v / 12.92, pow((v + 0.055) / 1.055, vec3<f32>(2.4)), step(vec3<f32>(0.04045), v));
}
fn join(c: Corner, s: Spot, grow: f32) -> Member {
    let n = normalize(turned(s.turn, c.normal / s.size));
    let world = s.at + turned(s.turn, c.pos * s.size) + n * grow;
    return Member(scene.view_proj * vec4<f32>(world, 1.0), n, c.uv, c.shift, linear(s.color), linear(s.shade));
}

// Where the graphics card picked who shows, each instance is a place in `spots`.
@vertex fn crowd_vs(c: Corner, @location(7) i: u32) -> Member { return join(c, spots[i], 0.0); }
@vertex fn crowd_edge_vs(c: Corner, @location(7) i: u32) -> Member { return join(c, spots[i], c.edge); }

// Without storage buffers, each instance brings its own.
struct Own {
    @location(7) at: vec3<f32>,
    @location(8) color: u32,
    @location(9) turn: vec4<f32>,
    @location(10) size: vec3<f32>,
    @location(11) shade: u32,
}
@vertex fn crowd_own_vs(c: Corner, o: Own) -> Member { return join(c, Spot(o.at, o.color, o.turn, o.size, o.shade), 0.0); }
@vertex fn crowd_own_edge_vs(c: Corner, o: Own) -> Member { return join(c, Spot(o.at, o.color, o.turn, o.size, o.shade), c.edge); }

@fragment fn crowd_fs(p: Member, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    let d = item;
    let uv = fract(p.uv);
    let lit = textureSampleLevel(color_map, color_samp, uv, 0.0) * vec4<f32>(d.color.rgb * p.color, d.color.a);
    if (lit.a < 0.5) { discard; }
    let dark = textureSampleLevel(shade_map, shade_samp, uv, 0.0).rgb * d.shade.rgb * p.shade;
    return vec4<f32>(toon(p.normal, front, p.shift, dark, lit.rgb), 1.0);
}

// For a crowd without pictures. Leaving pixels out would keep the card from skipping covered ones early.
@fragment fn crowd_plain_fs(p: Member, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    return vec4<f32>(toon(p.normal, front, p.shift, item.shade.rgb * p.shade, item.color.rgb * p.color), 1.0);
}
