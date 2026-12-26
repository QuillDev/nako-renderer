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

@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var<storage, read> draws: array<Draw>;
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
}

struct Point {
    @builtin(position) at: vec4<f32>,
    @location(0) normal: vec3<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) @interpolate(flat) draw: u32,
    @location(3) shift: f32,
}

fn place(c: Corner, ix: u32, grow: f32) -> Point {
    let m = draws[ix].model;
    // Columns over their squared length turn normals correctly on stretched boxes.
    let n = normalize(m[0].xyz * (c.normal.x / dot(m[0].xyz, m[0].xyz))
        + m[1].xyz * (c.normal.y / dot(m[1].xyz, m[1].xyz))
        + m[2].xyz * (c.normal.z / dot(m[2].xyz, m[2].xyz)));
    let world = (m * vec4<f32>(c.pos, 1.0)).xyz + n * grow;
    return Point(scene.view_proj * vec4<f32>(world, 1.0), n, c.uv, ix, c.shift);
}

@vertex fn mesh_vs(c: Corner, @builtin(instance_index) ix: u32) -> Point { return place(c, ix, 0.0); }
@vertex fn edge_vs(c: Corner, @builtin(instance_index) ix: u32) -> Point { return place(c, ix, c.edge); }

@fragment fn mesh_fs(p: Point, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    let d = draws[p.draw];
    let uv = fract(p.uv);
    let lit = textureSampleLevel(color_map, color_samp, uv, 0.0) * d.color;
    if (lit.a < 0.5) { discard; }
    let dark = textureSampleLevel(shade_map, shade_samp, uv, 0.0).rgb * d.shade.rgb;
    let n = normalize(p.normal) * select(-1.0, 1.0, front);
    let soft = max(1.0 - d.toon.y, 0.001);
    let amount = clamp((dot(n, scene.sun.xyz) + d.toon.x + p.shift + soft) / (2.0 * soft), 0.0, 1.0);
    return vec4<f32>(mix(dark, lit.rgb, amount), 1.0);
}

@fragment fn edge_fs(p: Point) -> @location(0) vec4<f32> { return vec4<f32>(draws[p.draw].edge.rgb, 1.0); }
