// A place and size, then a colour and which of the sun's views is its own.
struct Lamp { at: vec4<f32>, color: vec4<f32> }
struct Scene {
    view_proj: mat4x4<f32>,
    // Towards the light, then how many lamps there are.
    sun: vec4<f32>,
    lamps: array<Lamp, 4>,
    // The viewer, then how far what is between it and `seen` has dissolved, from 0 to 1. The last of `seen` is how high the ground is.
    eye: vec4<f32>,
    seen: vec4<f32>,
    // How high the mirror lies, then 1 in the view that is seen in it.
    mirror: vec4<f32>,
}

struct Draw {
    model: mat4x4<f32>,
    color: vec4<f32>,
    shade: vec4<f32>,
    edge: vec4<f32>,
    // Shift, sharpness, how far the shade takes the hue of the lit picture.
    toon: vec4<f32>,
    glow: vec4<f32>,
    rim: vec4<f32>,
    air: vec4<f32>,
}

// One thing in a crowd. Colours are packed sRGB, red lowest.
struct Spot { at: vec3<f32>, color: u32, turn: vec4<f32>, size: vec3<f32>, shade: u32 }

struct Pose { joints: array<mat4x4<f32>, 256> }

@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var<uniform> item: Draw;
@group(0) @binding(2) var<uniform> pose: Pose;
@group(0) @binding(3) var<storage, read> spots: array<Spot>;
// Four views from the sun and then the lamps, side by side in one picture, and how wide a pixel of each is in the world, for a lamp a metre away.
// `look` is how dark its shadows are, how many pixels of the first view their edges reach and how many views are its own, then how many steps there are, and `tint` what they do to the light of the sky, as in `gfx.ShadowLook`. `lamps` is how dark the shadows from each lamp are.
struct Sun { views: array<mat4x4<f32>, 4>, texels: vec4<f32>, look: vec4<f32>, tint: vec4<f32>, lamps: vec4<f32>,
    // Steps in puddles: where, then at which second. `ways` is how far their waves go to each cell around them, as in `gfx.Wave`.
    steps: array<vec4<f32>, 8>, ways: array<vec4<f32>, 904> }
@group(0) @binding(4) var<uniform> sun: Sun;
@group(0) @binding(5) var sun_map: texture_depth_2d;
@group(0) @binding(6) var sun_samp: sampler_comparison;
@group(1) @binding(0) var color_map: texture_2d<f32>;
@group(1) @binding(1) var color_samp: sampler;
@group(2) @binding(0) var shade_map: texture_2d<f32>;
@group(2) @binding(1) var shade_samp: sampler;
@group(3) @binding(0) var light_map: texture_2d<f32>;
@group(3) @binding(1) var light_samp: sampler;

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
    @location(3) light: vec2<f32>,
    @location(4) world: vec3<f32>,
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
    return Point(scene.view_proj * vec4<f32>(world, 1.0), n, c.uv, c.shift, c.joints.xy, world);
}

@vertex fn mesh_vs(c: Corner) -> Point { return place(c, 0.0); }
@vertex fn edge_vs(c: Corner) -> Point { return place(c, c.edge); }

// How much light gets to a place in one of the views, from 0 to 1. Edges reach `reach` of its pixels. `pixel` is where it shows.
fn open_in(i: u32, at: vec3<f32>, reach: f32, pixel: vec2<f32>) -> f32 {
    let uv = (vec2<f32>(at.x, -at.y) * 0.5 + 0.5 + vec2<f32>(f32(i & 1u), f32(i >> 1u))) * 0.5;
    var sum = 0.0;
    if (reach <= 1.0) {
        for (var k = 0; k < 9; k++) {
            let by = vec2<f32>(f32(k % 3 - 1), f32(k / 3 - 1));
            sum += textureSampleCompareLevel(sun_map, sun_samp, uv + by * (reach / 4096.0), at.z);
        }
        return sum / 9.0;
    }
    // Four pixels beside each other share the work of a wide edge, or it would show as stripes. Each takes every other step.
    let shift = vec2<f32>(vec2<i32>(pixel) & vec2<i32>(1)) * 0.25 - 0.875;
    for (var k = 0; k < 16; k++) {
        let by = vec2<f32>(f32(k % 4), f32(k / 4)) * 0.5 + shift;
        sum += textureSampleCompareLevel(sun_map, sun_samp, uv + by * (reach / 4096.0), at.z);
    }
    return sum / 16.0;
}
// How many pixels an edge reaches in a view whose pixels are this wide.
fn reach_in(wide: f32) -> f32 { return select(clamp(sun.look.y * sun.texels.x / wide, 1.0, 8.0), sun.look.y, sun.look.y <= 1.0); }
// How much of the sun reaches a place, from 0 to 1.
fn sunshine(world: vec3<f32>, n: vec3<f32>, pixel: vec2<f32>) -> f32 {
    // Shadows that don't show aren't worth looking up.
    if (sun.look.x <= 0.0) { return 1.0; }
    for (var i = 0u; i < u32(sun.look.z); i++) {
        let wide = sun.texels[i];
        let reach = reach_in(wide);
        // A little off the surface, and more with a wide edge, or it would shade itself.
        let at = (sun.views[i] * vec4<f32>(world + n * wide * 1.5 * max(reach, 1.0), 1.0)).xyz;
        if (max(abs(at.x), abs(at.y)) > 0.99 || at.z >= 1.0) { continue; }
        return open_in(i, at, reach, pixel);
    }
    return 1.0;
}
// How much of a lamp reaches a place.
fn lamp_left(lamp: i32, world: vec3<f32>, n: vec3<f32>, pixel: vec2<f32>) -> f32 {
    let dark = sun.lamps[lamp];
    if (dark == 0.0) { return 1.0; }
    let i = u32(scene.lamps[lamp].color.w);
    let wide = sun.texels[i] * (sun.views[i] * vec4<f32>(world, 1.0)).w;
    if (wide <= 0.0) { return 1.0; }
    let reach = reach_in(wide);
    let seen = sun.views[i] * vec4<f32>(world + n * wide * 1.5 * max(reach, 1.0), 1.0);
    let at = seen.xyz / seen.w;
    if (seen.w <= 0.0 || max(abs(at.x), abs(at.y)) > 0.99 || at.z <= 0.0 || at.z >= 1.0) { return 1.0; }
    // It fades out before the end of what the lamp sees.
    return 1.0 - dark * (1.0 - smoothstep(0.8, 0.99, max(abs(at.x), abs(at.y)))) * (1.0 - open_in(i, at, reach, pixel));
}
// What a shadow leaves of the sun, and of the sky.
fn sun_left(open: f32) -> f32 { return 1.0 - (1.0 - open) * min(sun.look.x, 1.0); }
fn sky_left(open: f32) -> vec3<f32> { return mix(vec3<f32>(1.0), sun.tint.rgb * (1.0 - max(sun.look.x - 1.0, 0.0)), (1.0 - open) * min(sun.look.x, 1.0)); }
@fragment fn cut_fs(p: Point) { if (textureSample(color_map, color_samp, p.uv).a < 0.5) { discard; } }

fn toon(normal: vec3<f32>, front: bool, shift: f32, dark: vec3<f32>, lit: vec3<f32>, open: f32) -> vec3<f32> {
    let n = normalize(normal) * select(-1.0, 1.0, front);
    let soft = max(1.0 - item.toon.y, 0.001);
    let amount = clamp((dot(n, scene.sun.xyz) + item.toon.x + shift + soft) / (2.0 * soft), 0.0, 1.0);
    return mix(dark, lit, amount * open);
}

// What the lamps add on top of the even light. Each has a band of its own, with a brighter one where it faces the lamp fully.
fn lamplight(world: vec3<f32>, n: vec3<f32>, shift: f32) -> vec3<f32> {
    var sum = vec3<f32>(0.0);
    for (var i = 0; i < i32(scene.sun.w); i++) {
        let lamp = scene.lamps[i];
        let way = lamp.at.xyz - world;
        let far = dot(way, way);
        let facing = dot(n, way) / sqrt(max(far, 0.0001)) + shift;
        let band = 0.6 * smoothstep(0.0, 0.22, facing) + 0.4 * smoothstep(0.4, 0.75, facing);
        // A body as thick as `toon.w` is in the way of what sticks out on its far side, unless the lamp is overhead.
        let thick = item.toon.w;
        let out = dot(world.xz - item.model[3].xz, way.xz) / max(length(way.xz), 0.0001);
        let open = select(1.0, mix(1.0, smoothstep(-thick, -thick * 0.385, out), length(way.xz) / sqrt(max(far, 0.0001))), thick > 0.0);
        sum += lamp.color.rgb * (band * open / (far + lamp.at.w * lamp.at.w));
    }
    // A lamp right beside someone would wash out what they look like.
    return sum / max(1.0, max(sum.r, max(sum.g, sum.b)) / 1.1);
}

@fragment fn mesh_fs(p: Point, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> { return drawn(p, front, 1.0); }
// Looked up `rim.w` towards the sun, so a thing with thin parts can be shaded by others and not by itself.
@fragment fn mesh_sun_fs(p: Point, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    let n = normalize(p.normal) * select(-1.0, 1.0, front);
    return drawn(p, front, sun_left(sunshine(p.world + scene.sun.xyz * item.rim.w, select(n, vec3<f32>(0.0), item.rim.w > 0.0), p.at.xy)));
}
// The picture of the mirror also keeps how high what it shows is, from 32 up. It is 0 where nothing shows.
fn finished(c: vec3<f32>, world: vec3<f32>) -> vec4<f32> { return vec4<f32>(c, select(1.0, clamp(world.y - scene.mirror.x + 32.0, 1.0, 63.0), scene.mirror.y > 0.5)); }
// A pattern to leave pixels out by, from 0 to 1.
fn dots(at: vec4<f32>) -> f32 { return fract(52.9829189 * fract(dot(floor(at.xy), vec2<f32>(0.06711056, 0.00583715)))) * 0.98 + 0.01; }
fn drawn(p: Point, front: bool, open: f32) -> vec4<f32> {
    let d = item;
    let uv = fract(p.uv);
    let lit = textureSampleLevel(color_map, color_samp, uv, 0.0) * d.color;
    if (lit.a < 0.5 || item.glow.w > dots(p.at)) { discard; }
    let painted = textureSampleLevel(shade_map, shade_samp, uv, 0.0).rgb * d.shade.rgb;
    let grey = vec3<f32>(0.2126, 0.7152, 0.0722);
    let dark = mix(painted, lit.rgb * (dot(painted, grey) / max(dot(lit.rgb, grey), 0.0001)), d.toon.z);
    // Which way the viewer looks. The view's last row holds it.
    let look = vec3<f32>(scene.view_proj[0].w, scene.view_proj[1].w, scene.view_proj[2].w);
    let n = normalize(p.normal) * select(-1.0, 1.0, front);
    // A light behind someone still catches their outline, where nothing faces it.
    // It is thin up close, so it stays off the eyes, and wider far away, where it would be too thin to see.
    let wide = smoothstep(2.5, 7.0, 1.0 / p.at.w);
    let edge = smoothstep(0.62 - 0.2 * wide, 0.88 - 0.16 * wide, 1.0 - abs(dot(n, look)) / max(length(look), 0.000001)) * smoothstep(-0.45 * wide, 0.5 - 0.2 * wide, dot(n, d.rim.xyz));
    // A little of a lamp's own colour comes back from any surface, so blond hair turns pink and not orange.
    let c = toon(p.normal, front, p.shift, dark, lit.rgb, open) + d.glow.rgb * edge + mix(lit.rgb, vec3<f32>(dot(lit.rgb, grey)), 0.3) * lamplight(p.world, n, p.shift);
    return finished(mix(c, d.air.rgb, 1.0 - exp(-d.air.w / p.at.w)), p.world);
}
@fragment fn patch_fs(p: Point) -> @location(0) vec4<f32> {
    let far = length(p.uv - 0.5) * 2.0;
    let k = max(1.0 - far * far, 0.0);
    // Wide and soft, with a small dark middle where the feet touch.
    return vec4<f32>(item.color.rgb, min(item.color.a * (k * k + 0.3 * pow(k, 10.0)), 1.0));
}

// Whether this pixel of something in front of `seen` is left out. Its back never shows, and its front goes in a pattern of dots.
fn dissolves(p: Point, front: bool) -> bool {
    if (scene.eye.w == 0.0) { return false; }
    let way = scene.seen.xyz - scene.eye.xyz;
    let far = max(length(way), 0.0001);
    let to = p.world - scene.eye.xyz;
    let along = dot(to, way) / far;
    if (along > far - 0.35) { return false; }
    // At once, since nothing lit the back of a wall. The viewer has just gone through it, so nothing jumps.
    if (!front) { return true; }
    let n = normalize(p.normal);
    if (n.y < -0.5 || (n.y > 0.5 && p.world.y < scene.seen.w + 0.03)) { return false; }
    // What runs alongside hides nobody, so a wall she walks by stays. What lies flat goes with the wall it is on.
    let level = max(length(way.xz), 0.0001);
    let faces = max(smoothstep(0.28, 0.38, abs(dot(n.xz, way.xz)) / level), step(0.5, n.y));
    // Upright, so nothing is left standing below or above the hole.
    let off = abs(to.x * way.z - to.z * way.x) / level;
    let gone = scene.eye.w * faces * (1.0 - smoothstep(0.5, 1.1, off));
    return gone > dots(p.at);
}

// Colours brighter than 1 turn paler, as on film. Up to 1 nothing changes.
fn film(c: vec3<f32>) -> vec3<f32> { return c + max(max(c.r, max(c.g, c.b)) - 1.0, 0.0) * 0.22; }
// The second picture is what glows. Its smaller copies are used far away. `lamps` brighten it up to white and no further.
fn surface(p: Point, front: bool, lamps: vec3<f32>) -> vec4<f32> {
    let color = textureSample(color_map, color_samp, p.uv);
    let glow = textureSample(shade_map, shade_samp, p.uv).rgb * item.glow.rgb;
    let n = normalize(p.normal) * select(-1.0, 1.0, front);
    var light = mix(item.shade.rgb, item.color.rgb, max(dot(n, item.toon.xyz), 0.0));
    let baked = textureSampleLevel(light_map, light_samp, p.light, 0.0).rgb;
    if (item.toon.w > 0.0) { light = item.color.rgb * baked * baked * item.toon.w; }
    light += max(1.0 - light, vec3<f32>(0.0)) * lamps;
    // The last part of a pixel's place is one over its distance ahead of the viewer.
    let haze = 1.0 - exp(-item.edge.w / p.at.w);
    return vec4<f32>(mix(film(color.rgb * light + glow), item.edge.rgb, haze), color.a * item.color.a);
}
@fragment fn surface_fs(p: Point, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    // In the mirror this draws glass too.
    let c = surface(p, front, lamps_through(p.world) * scene.mirror.y);
    if (c.a < 0.5 || dissolves(p, front)) { discard; }
    return finished(c.rgb, p.world);
}
// Whole numbers, since cards round `sin` differently and each would get puddles of its own.
fn spot(p: vec2<f32>) -> f32 {
    let i = vec2<u32>(vec2<i32>(p));
    var h = (i.x * 1597334677u) ^ (i.y * 3812015801u);
    h = (h ^ (h >> 15u)) * 2246822519u;
    h = (h ^ (h >> 13u)) * 3266489917u;
    return f32((h ^ (h >> 16u)) >> 8u) / 16777216.0;
}
fn cloud(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let k = f * f * (3.0 - 2.0 * f);
    return mix(mix(spot(i), spot(i + vec2<f32>(1.0, 0.0)), k.x), mix(spot(i + vec2<f32>(0.0, 1.0)), spot(i + 1.0), k.x), k.y);
}
// How hard it rains, and where the puddles lie. Each whole number puts them elsewhere.
fn pours() -> f32 { return fract(item.shade.w * 0.5) * 2.0; }
// How deep rain stands at a place on level ground, from 0 to 1.
fn standing(at: vec2<f32>) -> f32 {
    return cloud(at * vec2<f32>(0.62, 1.15) + floor(item.shade.w * 0.5)) * 0.8 + cloud(at * vec2<f32>(1.5, 2.1)) * 0.14 + cloud(at * 5.0) * 0.06;
}
// The same, then how fast it gets deeper along x and z.
fn cloud_slope(p: vec2<f32>) -> vec3<f32> {
    let i = floor(p);
    let f = fract(p);
    let k = f * f * (3.0 - 2.0 * f);
    let d = 6.0 * f * (1.0 - f);
    let a = vec2<f32>(spot(i), spot(i + vec2<f32>(1.0, 0.0)));
    let b = vec2<f32>(spot(i + vec2<f32>(0.0, 1.0)), spot(i + 1.0));
    let low = mix(a.x, a.y, k.x);
    let high = mix(b.x, b.y, k.x);
    return vec3<f32>(mix(low, high, k.y), d.x * mix(a.y - a.x, b.y - b.x, k.y), d.y * (high - low));
}
fn standing_slope(at: vec2<f32>) -> vec3<f32> {
    return cloud_slope(at * vec2<f32>(0.62, 1.15) + floor(item.shade.w * 0.5)) * vec3<f32>(1.0, 0.62, 1.15) * 0.8 + cloud_slope(at * vec2<f32>(1.5, 2.1)) * vec3<f32>(1.0, 1.5, 2.1) * 0.14 + cloud_slope(at * 5.0) * vec3<f32>(1.0, 5.0, 5.0) * 0.06;
}
// Each square of the ground, moved by `off`, gets one drop at a time. Where the last one fell, then how far along its ring is, from 0 to 1. `gfx.next_drop` works out the same ones.
// Rings get up to `wide` metres across and stay inside their own square, so none is cut off at its edge.
fn drop_in(ground: vec2<f32>, off: f32, square: f32, wide: f32, time: f32) -> vec3<f32> {
    let home = floor((ground + off) / square);
    let clock = time * 1.25 + spot(home) * 8.0;
    let turn = floor(clock);
    let own = turn - floor(turn / 80.0) * 80.0;
    let seed = home + vec2<f32>(own * 7.0, own * 13.0);
    let mid = (home + 0.5) * square + (vec2<f32>(spot(seed), spot(seed + 91.0)) - 0.5) * (square - wide) - off;
    return vec3<f32>(mid, select(1.0, clock - turn, spot(seed + 47.0) <= pours()));
}
// Drops on ground that isn't under water leave small rings. `pixel` is how wide a pixel is there.
fn spattered(ground: vec2<f32>, time: f32, pixel: f32) -> f32 {
    let drop = drop_in(ground, 0.2, 1.15, 0.1, time);
    return (1.0 - smoothstep(pixel * 0.6, pixel * 1.8, abs(length(ground - drop.xy) - 0.05 * sqrt(drop.z)))) * (1.0 - drop.z);
}
// Waves from drops: how far they move what the water shows, in metres, then how high they stand. `depth` is how deep it is here and how fast that changes.
fn dropped(ground: vec2<f32>, time: f32, pixel: f32, depth: vec3<f32>, shore: f32) -> vec3<f32> {
    var sum = vec3<f32>(0.0);
    let steep = max(length(depth.yz), 0.05);
    let away = depth.yz / steep;
    let deep = depth.x - shore;
    let off = deep / steep;
    for (var kind = 0; kind < 2; kind++) {
        let one = select(vec4<f32>(0.0, 0.9, 0.5, 0.0), vec4<f32>(0.37, 1.1, 0.4, 3.3), kind == 1);
        for (var part = 0; part < 2; part++) {
            // What comes back off the shore is the ring as it would stand behind it, folded over.
            let back = part == 1;
            let loud = select(1.0, 0.75 * clamp(1.5 - off / 0.18, 0.0, 1.0), back);
            if (loud <= 0.0) { continue; }
            let at = select(ground, ground - away * off * 2.0, back);
            let drop = drop_in(at, one.x, one.y, one.z, time + one.w);
            if (drop.z >= 1.0) { continue; }
            let to = at - drop.xy;
            let far = max(length(to), 0.001);
            let by = far - one.z * 0.5 * sqrt(drop.z);
            if (abs(by) > 0.07) { continue; }
            // The drop has to fall in water, and its ring stays in it.
            let end = select(ground, ground - away * off, back);
            var dry = false;
            for (var i = 0; i < 3; i++) { if (standing(mix(drop.xy, end, f32(i) / 3.0)) < shore) { dry = true; } }
            // Folding only works where the shore is nearly straight.
            if (back && abs(standing(at) - shore + deep) > max(deep, 0.02) * 0.6) { dry = true; }
            if (dry) { continue; }
            let left = (1.0 - drop.z) * loud;
            let way = select(to / far, reflect(to / far, away), back);
            let bend = by / 0.03;
            let dip = (by + 0.035) / 0.018;
            sum += vec3<f32>(way * bend * exp(-bend * bend) * 0.03, 1.0 - smoothstep(pixel * 0.6, pixel * 1.8, abs(by)) - 0.4 * exp(-dip * dip)) * left;
        }
    }
    return sum;
}
// Lamps in wet ground. Waves draw each out into a streak, from under the lamp to where a still mirror would show it. `wide` is how far it spreads, in metres, and `least` what is left of it between the waves.
fn mirrored_lamps(world: vec3<f32>, time: f32, wide: f32, least: f32) -> vec3<f32> {
    // Towards the viewer. Everything on that line shows at the same place.
    let m = transpose(scene.view_proj);
    let at = scene.view_proj * vec4<f32>(world, 1.0);
    var v = cross(m[0].xyz - m[3].xyz * (at.x / at.w), m[1].xyz - m[3].xyz * (at.y / at.w));
    v = v * select(-1.0, 1.0, v.y > 0.0);
    let level = max(length(v.xz), 0.0001);
    let near = v.xz / level;
    var sum = vec3<f32>(0.0);
    for (var i = 0; i < i32(scene.sun.w); i++) {
        let lamp = scene.lamps[i];
        let high = lamp.at.y - world.y;
        if (high <= 0.0) { continue; }
        let to = world.xz - lamp.at.xz;
        let along = dot(to, near);
        let far = along * v.y / (high * level);
        let side = to.x * near.y - to.y * near.x + (sin(along * 23.0 - time * 2.6) + sin(along * 51.0 + time * 3.7) * 0.5) * 0.035;
        let gap = mix(least, 1.0, smoothstep(-0.55, 0.0, sin(along * 34.0 - time * 1.9 + sin(along * 9.0) * 1.5)));
        let most = max(lamp.color.r, max(lamp.color.g, lamp.color.b));
        sum += lamp.color.rgb / max(most, 0.001) * min(most * 0.4, 1.2) * gap * exp(-side * side / (wide * wide)) * smoothstep(-0.12, 0.1, far) * (1.0 - smoothstep(0.55, 1.25, far));
    }
    return sum;
}
// What still water shows at a place, then how much of it there is to see. `off` is how far waves move it along the ground, in metres.
fn reflected(world: vec3<f32>, off: vec2<f32>) -> vec4<f32> {
    let m = scene.view_proj;
    let higher = world.y - scene.mirror.x;
    let p = m * vec4<f32>(world.x + off.x, world.y - higher * 2.0, world.z + off.y, 1.0);
    let uv = p.xy / p.w * 0.5 + 0.5;
    let c = textureSampleLevel(light_map, light_samp, uv, 0.0);
    // Without perspective the one picture, moved up or down, also fits water at other heights.
    let fits = select(0.0, 1.0, abs(higher) < 0.1 || abs(m[0].w) + abs(m[1].w) + abs(m[2].w) < 0.000001);
    let inside = smoothstep(0.0, 0.03, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
    // What stands lower than the water doesn't show in it.
    return vec4<f32>(min(c.rgb, vec3<f32>(1.6)), fits * inside * smoothstep(-0.14, -0.05, c.a - 32.0 - higher));
}
// How far the waves of a step go to get to one cell around it, or with `part` 1 their echo off the shore, in steps of 1/160 metre. 255 is never.
fn way_to(i: i32, part: i32, x: i32, y: i32) -> f32 {
    let n = part * 676 + clamp(y, 0, 25) * 26 + clamp(x, 0, 25);
    let k = n / 3;
    let row = sun.ways[i * 113 + k / 4];
    return f32((u32(row[k % 4]) >> u32((n % 3) * 8)) & 255u);
}
// The same between cells, `to` metres away from the step: how many metres they go, then how much more that gets each metre along the ground.
// It is below 0 where nothing shows while the first wave has gone `front` metres.
fn way_at(i: i32, part: i32, to: vec2<f32>, front: f32) -> vec3<f32> {
    let at = to / 0.1 + 12.5;
    let c = vec2<i32>(floor(at + 0.5));
    let f = at - vec2<f32>(c);
    let own = way_to(i, part, c.x, c.y);
    let ahead = own / 160.0 - front;
    if (own > 254.0 || ahead > 0.25 || ahead < -1.2) { return vec3<f32>(-1.0, 0.0, 0.0); }
    // A soft curve through three cells each way.
    let wx = vec3<f32>(0.5 * (0.5 - f.x) * (0.5 - f.x), 0.75 - f.x * f.x, 0.5 * (0.5 + f.x) * (0.5 + f.x));
    let wy = vec3<f32>(0.5 * (0.5 - f.y) * (0.5 - f.y), 0.75 - f.y * f.y, 0.5 * (0.5 + f.y) * (0.5 + f.y));
    let dx = vec3<f32>(f.x - 0.5, -2.0 * f.x, f.x + 0.5);
    let dy = vec3<f32>(f.y - 0.5, -2.0 * f.y, f.y + 0.5);
    var sum = vec3<f32>(0.0);
    for (var y = 0; y < 3; y++) {
        var row = vec3<f32>(way_to(i, part, c.x - 1, c.y + y - 1), way_to(i, part, c.x, c.y + y - 1), way_to(i, part, c.x + 1, c.y + y - 1));
        row = select(row, vec3<f32>(own), row > vec3<f32>(254.0));
        let along = dot(row, wx);
        sum += vec3<f32>(along * wy[y], dot(row, dx) * wy[y], along * dy[y]);
    }
    return vec3<f32>(sum.x / 160.0, sum.yz / 16.0);
}
// Waves from steps: how far they move what the water shows, in metres, then how high they stand. They come back off the shore, and dry ground stops them.
// Each has a dip behind its peak. All of them add up, so waves that meet stand higher or cancel out.
fn waded(world: vec3<f32>, time: f32, pixel: f32) -> vec3<f32> {
    var sum = vec3<f32>(0.0);
    let count = i32(sun.look.w);
    for (var i = 0; i < count; i++) {
        let one = sun.steps[i];
        let age = fract((time - one.w) / 64.0) * 64.0;
        let to = world.xz - one.xz;
        let wide = max(abs(to.x), abs(to.y));
        if (age > 1.9 || wide > 1.25 || abs(one.y - world.y) > 0.2) { continue; }
        let front = 0.05 + age * 0.75;
        // Each later step calms the ones before it, so the oldest is hardly seen when it makes room.
        let left = pow(1.0 - age / 1.9, 0.7) * (1.0 - clamp((wide - 1.0) * 4.0, 0.0, 1.0)) * (1.0 - f32(count - 1 - i) / 8.0);
        for (var part = 0; part < 2; part++) {
            let way = way_at(i, part, to, front);
            if (way.x < 0.0) { continue; }
            let behind = front - way.x;
            let steep = length(way.yz);
            let loud = left * select(0.7, 1.0, part == 0);
            sum += vec3<f32>(way.yz / max(steep, 0.001) * sin(behind * 26.0) * smoothstep(-0.04, 0.03, behind) * exp(-max(behind, 0.0) * 4.0) * loud * 0.085, 0.0);
            for (var k = 0; k < 3 - part; k++) {
                let ring = behind - f32(k) * 0.13;
                let dip = (ring - 0.065) / 0.03;
                sum.z += (1.0 - smoothstep(pixel * 1.3, pixel * 2.8, abs(ring) / max(steep, 0.5)) - 0.45 * exp(-dip * dip)) * loud * (1.0 - f32(k) * 0.27) * step(f32(k) * 0.13 + 0.03, front);
            }
        }
    }
    return sum;
}
// What rain makes of level ground. `item.toon.w` is how clearly the water mirrors, and `item.air` is the colour of standing water, then the time in seconds. `item.glow.w` is how much of the ground it covers.
fn rained_on(dry: vec3<f32>, world: vec3<f32>, n: vec3<f32>) -> vec3<f32> {
    let time = item.air.w;
    let pixel = length(fwidth(world.xz)) * 0.7;
    let slope = standing_slope(world.xz);
    let depth = slope.x;
    let shore = 1.0 - item.glow.w * 0.5;
    let step_ = max(fwidth(depth), 0.00001);
    if (n.y < 0.9) { return dry; }
    let water = smoothstep(-0.5, 0.5, (depth - shore) / step_);
    // Most ground is wholly one or the other, and pays only for that.
    var damp = dry;
    if (water < 1.0) { damp = dry * (1.0 + 0.55 * spattered(world.xz, time * 2.0, pixel)) + mirrored_lamps(world, time, 0.4, 0.85) * (dry + 0.02) * 0.6; }
    if (water <= 0.0) { return damp; }
    // One flat tone inside, a paler one along the shore and a thin dark line around it.
    let deep = item.air.rgb * 0.8 + dry * 0.16;
    var pool = deep * select(1.0, 1.2, depth < shore + 0.03);
    pool = mix(pool, deep * 0.45, (1.0 - smoothstep(0.9, 2.0, abs(depth - shore) / step_)) * 0.8);
    let wave = waded(world, time, pixel) + dropped(world.xz, time, pixel, slope, shore) * vec3<f32>(1.0, 1.0, 0.5);
    let sway = vec2<f32>(sin(world.z * 21.0 + time * 1.7) + sin(world.z * 47.0 - time * 2.9) * 0.5, 0.0) * 0.012;
    let seen = reflected(world, wave.xy + sway);
    // Water keeps some of its own colour, and darkens what it mirrors a little.
    pool = mix(pool, seen.rgb * 0.82 + deep * 0.12, seen.a * item.toon.w);
    pool += (pool * 1.1 + item.air.rgb * 0.5 + 0.05) * clamp(wave.z, 0.0, 1.5) + mirrored_lamps(world, time, 0.17, 0.25);
    return mix(damp, pool, water);
}
// Sunlight where nothing is in the way, and the light of the sky everywhere, which is weaker from below.
@fragment fn surface_sun_fs(p: Point, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    let color = textureSample(color_map, color_samp, p.uv);
    if (color.a * item.color.a < 0.5 || dissolves(p, front)) { discard; }
    let glow = textureSample(shade_map, shade_samp, p.uv).rgb * item.glow.rgb;
    let n = normalize(p.normal) * select(-1.0, 1.0, front);
    let facing = max(dot(n, item.toon.xyz), 0.0);
    let open = sunshine(p.world, n, p.at.xy);
    let sky = item.shade.rgb * mix(vec3<f32>(0.62, 0.58, 0.55), vec3<f32>(0.94, 1.0, 1.12), n.y * 0.5 + 0.5) * sky_left(open);
    var lighting = sky + item.color.rgb * vec3<f32>(1.06, 1.0, 0.88) * (facing * sun_left(open));
    if (item.rim.w == 1.0) {
        for (var index = 0; index < i32(scene.sun.w); index++) {
            let lamp = scene.lamps[index];
            let way = lamp.at.xyz - p.world;
            let far = max(dot(way, way), 0.000001);
            let diffuse = max(dot(n, way), 0.0) / sqrt(far);
            let strong = diffuse / (far + lamp.at.w * lamp.at.w);
            let adds = item.rim.rgb * lamp.color.rgb * strong;
            // Where a lamp hardly shows, neither does its shadow.
            if (max(adds.r, max(adds.g, adds.b)) > 0.004) { lighting += adds * lamp_left(index, p.world, n, p.at.xy); } else { lighting += adds; }
        }
    }
    var shown = color.rgb * lighting + glow;
    if (item.glow.w > 0.0) { shown = rained_on(shown, p.world, n); }
    let haze = 1.0 - exp(-item.edge.w / p.at.w);
    return finished(mix(film(shown), item.edge.rgb, haze), p.world);
}
// The second picture is the scene in the mirror.
@fragment fn wet_fs(p: Point) -> @location(0) vec4<f32> {
    let color = textureSample(color_map, color_samp, p.uv).rgb;
    let baked = textureSampleLevel(light_map, light_samp, p.light, 0.0).rgb;
    let far = 1.0 / p.at.w;
    let depth = cloud(p.uv * 1.7) * 0.6 + cloud(p.uv * 4.1) * 0.27 + cloud(p.uv * 11.0) * 0.13;
    let puddle = smoothstep(0.53, 0.58, depth);
    let ripple = (cloud(p.uv * 23.0) - 0.5) * 0.004;
    let at = vec2<f32>(p.at.x * item.glow.x + ripple, 1.0 - p.at.y * item.glow.y);
    // Damp ground smears what it mirrors up and down, and standing water hardly does.
    let smear = mix(0.05, 0.0015, puddle);
    // A whole step of shake, or a small lamp would show once for each sample.
    let shake = spot(floor(p.at.xy)) - 0.5;
    var seen = vec3<f32>(0.0);
    for (var k = 0; k < 10; k++) { seen += min(textureSampleLevel(shade_map, shade_samp, at + vec2<f32>(0.0, (f32(k) - 4.5 + shake) * smear * 0.6), 0.0).rgb, vec3<f32>(2.0)); }
    seen = seen / 10.0;
    let down = item.shade.x / sqrt(item.shade.x * item.shade.x + far * far);
    let shine = (0.02 + 0.98 * pow(1.0 - down, 5.0)) * mix(0.3, 1.0, puddle) * item.glow.z;
    let dry = color * item.color.rgb * baked * baked * item.toon.w * mix(1.0, 0.4, puddle);
    return vec4<f32>(mix(mix(dry, seen, shine), item.edge.rgb, 1.0 - exp(-item.edge.w * far)), 1.0);
}
// Light passes through glass, so a lamp reaches it from either side.
fn lamps_through(world: vec3<f32>) -> vec3<f32> {
    var sum = vec3<f32>(0.0);
    if (item.rim.w != 1.0) { return sum; }
    for (var i = 0; i < i32(scene.sun.w); i++) {
        let lamp = scene.lamps[i];
        let way = lamp.at.xyz - world;
        sum += item.rim.rgb * lamp.color.rgb / max(dot(way, way) + lamp.at.w * lamp.at.w, 0.000001);
    }
    return sum / max(1.0, max(sum.r, max(sum.g, sum.b)));
}
@fragment fn glass_fs(p: Point, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    let c = surface(p, front, lamps_through(p.world));
    if (dissolves(p, front)) { discard; }
    return c;
}

// It takes nothing from the corners, since meshes and crowds hand over different things.
@fragment fn edge_fs(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> { if (item.glow.w > dots(at)) { discard; } return vec4<f32>(mix(item.edge.rgb, item.air.rgb, 1.0 - exp(-item.air.w / at.w)), 1.0); }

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
    return vec4<f32>(toon(p.normal, front, p.shift, dark, lit.rgb, 1.0), 1.0);
}

// For a crowd without pictures. Leaving pixels out would keep the card from skipping covered ones early.
@fragment fn crowd_plain_fs(p: Member, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
    return vec4<f32>(toon(p.normal, front, p.shift, item.shade.rgb * p.shade, item.color.rgb * p.color, 1.0), 1.0);
}
