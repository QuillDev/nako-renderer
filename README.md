# nako-renderer

One portable 2D and 3D drawing API for [Blood](https://github.com/anomalyco/blood). Describe your shapes, text, images, and 3D meshes once, and render them with Vulkan, Metal, WebGPU, Canvas 2D, WebGL 2, or a zero-driver CPU fallback without changing your drawing code.

## Why nako-renderer

- **Write drawing code once.** Every backend consumes the same 2D `Frame` and 3D `Scene` commands through `gfx.Driver`.
- **Device recovery.** `gfx.show` closes a lost renderer and tries to open a new one on the next call. The host chooses whether to fall back to another backend.
- **Native and browser targets.** Powers desktop, mobile, and WebAssembly apps across the Nako suite (and ships as part of [Nako Native](https://github.com/QuillDev/nako-native)).

| Package | Draws with |
|---|---|
| `vulkan` | Vulkan on Windows, Linux, and Android |
| `metal` | Metal on macOS |
| `browser` | WebGPU or Canvas 2D in browsers |
| `webgl` | WebGL 2 in browsers |
| `gfx`, `paint` | CPU software renderer (no driver required) |

The renderer draws to surfaces supplied by the caller. Windows and input live in [Nako Platform](https://github.com/QuillDev/nako-platform). [Nako Native](https://github.com/QuillDev/nako-native) joins the two and builds apps.

## Quick example

Pick a backend at your app's entry point; your drawing code stays backend-agnostic:

```blood
provide { vulkan.Driver } { provide { vulkan.Renderer } { run() } }

fn run() needs { gfx.Driver } {
    let renderer: Option<gfx.Renderer> = .None
    let resources = gfx.Resources.new()
    let shown = gfx.show(mut renderer, .Memory, frame, mut resources, 256, 160)
}
```

`gfx.Driver.available(target)` probes for a renderer without opening the target. After a draw, `renderer.pending()` returns the newest frame's token if it is still in flight. Poll `renderer.pending(token)` on the same renderer until it returns zero.

For measurements, `renderer.wait()` returns `Complete` when every submitted frame has finished, or `Lost` if the renderer needs replacing. On WebGPU it can return `Pending`: yield to the browser before checking again. Being ready to accept another frame does not mean the previous one finished.

Use `Target.Memory` for offscreen frames. `Target.Fastest` does the same but prefers a high-performance card on Vulkan and Metal. For windows, `provide { gfx.Driver.Performance }` around the window loop asks for the faster adapter without changing the target. Browser drivers keep the adapter the page opened. After a successful present, `renderer.readback(mut out)` returns `Ready(n)` for `n` bytes of tightly packed BGRA, top row first, or `Unavailable` for a short buffer or no readable frame. On `Pending`, yield to the browser and retry before presenting again. Frame completion and readback completion are separate. For `Target.Canvas`, start the read before returning to the browser. Native windows are not memory targets.

On Vulkan and Metal, `renderer.report()` returns the latest `submitted` frame number and the `completed` frame number for the GPU time and draw counts. Match by number on the same renderer, not by when you read the report. Zero means unknown. Set `Frame.skip_report` when you don't need a result: native drivers skip timing and counting for that frame. The last completed report can still be visible.

Ask for `renderer.report(true)` before drawing to collect details. Vulkan's `Report.waits` times CPU work inside driver calls for the current frame, including setup, resize, waits and submission. Its GPU time includes the final 2D `Composite` pass, but not offscreen readback. With multiple shadow views, the `Shadows` pass breaks down into `Pass.views` in scene order. A full redraw includes setup and clearing in the first view and ending the pass in the last. When some views are reused, only the redrawn ones run a pass. Don't add the views to the total a second time.

### Pixel artwork

Use `resources.pixels(w, h, [gfx.PixelLayer { slot: 0, sizing: .Cover }])` to sample a picture at physical resolution. `.Fit` leaves transparent bars, `.Cover` crops, `.Stretch` fills, and `.Slice(8.0)` keeps an eight-pixel border. `.Sheet { columns: 4, rows: 2, frame: 5 }` stretches the sixth cell in row-major order. Supply multiple layers with weights totalling at most 255 to mix them before drawing over the background. Upload the result to another slot and draw it one-to-one with `frame.image`. `resources.snapshot(frame, w, h)` replays a frame on the CPU and returns the same kind of straight-alpha bitmap.

`gfx.pixel_origin(rect, width, cap, align, scale)` returns the snapped left edge and baseline for a measured line. For SVG path data, opt into `paths` and call `paths.stroke(mut frame, data, pen, clip)`. It turns curves and optional dash pairs into ordinary strokes, so drivers and apps without paths do not need SVG.

For single-line browser UI frames, `browser.artwork` uses the same patch layout and alignment. Export `native_artwork(runs: [browser.Run], text: [u8], scale: f32)` and call `browser.artwork(runs, text, scale, styles)` inside `provide { browser.Art }`. Pass `artwork: { wasm: () => exports }` to `openRenderer` and include `draw.artwork.imports` in the module environment. Picture keys accept `pixel:`, `fit:`, `cover:`, `slice:8:`, `sheet:4:2:5:` or `mix:100:a|mix:155:b`. Unprefixed pictures stretch smoothly. `load(image, key)` can decode local handles; `resolve(key, width)` can return a snapshot, `null` while pending, or `undefined` for normal loading.

### What has been tested

<details>
<summary>Backend feature test matrix</summary>

"Written" means the code is there and nobody has seen it run. "Tested before" means it worked, then the drawing code was rearranged and nobody has run it since.

| Feature | Vulkan, Linux | Vulkan, Windows | Vulkan, Android | Metal, macOS | WebGL 2 | CPU |
|---|---|---|---|---|---|---|
| Shapes, strokes and text | Tested, software driver | Tested under Wine, software driver | Tested before, in the emulator | Tested before | Tested in Edge on an RTX 5070. Plain boxes and holes are drawn on the card. Shadows, glass, glows, gradients, lines, triangles and letters are drawn on the CPU and laid over the scene | Tested |
| Heavier light text | Written | Written | Written | Curve tested on an M5 Pro, not in a window | Written | Tested on macOS |
| `Resources.atlas_rows` | Written | Tested under Wine, software driver | Written | Tested offscreen on an M5 Pro | Written | Tested under Wine |
| Pixel art, sprite sheets, slices, isolated mixes, snapshots, paths and pixel origins | Written | Written | Written | Written | Written | Tested on Linux |
| `Resources.patch` and retained damage | Full texture sync | Full texture sync | Full texture sync | Full texture sync | Full texture sync | Tested on Linux |
| Images | Tested, software driver | Tested under Wine, software driver | Tested before, in the emulator | Tested before | Tested in Edge on an RTX 5070, with clips | Tested |
| Meshes, depth and pictures | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Tested on Linux |
| Cel shading and outlines | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Tested on Linux |
| Meshes bent by joints | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Tested on Linux |
| Smoothed 3D edges | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Not supported |
| Crowds: many things with one mesh | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Tested on Linux |
| `Renderer.report`: card, GPU time and what was drawn | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Names the CPU only |
| `Report.passes`: GPU time by part | Tested, software driver | Written | Written | Written, with `is_slowed` when passes split | Tested in Chrome, software driver | Not supported |
| `gfx.Trace`: time by part on the CPU | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Written |
| `Driver.Performance`: prefer the high-performance adapter | Written | Tested on two laptop GPUs offscreen and in a window | Written | Written | Keeps browser adapter | Not applicable |
| `Report.waits`: CPU waits for the previous frame, image acquisition and presentation | Tested offscreen for the previous frame, software driver | Tested on a laptop GPU and under Wine | Written | Not reported | Not reported | Not reported |
| `Report.submitted` and `Report.completed` | Tested offscreen, software driver | Tested on a laptop GPU and under Wine | Written | Written | Not reported | Not reported |
| `Frame.skip_report` | Written | Tested under Wine, toggling reports | Written | Written | Not applicable | Not applicable |
| Driver setup and submission times, `Composite` and individual shadow view times | Tested offscreen, software driver | Tested on a laptop GPU and under Wine | Written | Not reported | Not reported | Not reported |
| `Report.is_rough`: GPU time without a GPU timer | Not needed | Not needed | Not needed | Not needed | Tested in Chrome with the timer hidden, software driver | Not supported |
| `Driver.available` and `Renderer.pending` | Tested, software driver | Tested under Wine, software driver | Written | Written | Tested in Chrome, software driver | Tested on Linux and under Wine, immediate |
| `Renderer.wait` | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver, including context loss | Tested on Linux, immediate |
| Scenes without `smooth` | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Always rough |
| `Renderer.readback` on `Memory` and `Fastest` | Tested, software driver | Tested under Wine, software driver | Written | Written | Tested in Chrome, software driver, also on `Canvas` | Tested on Linux |
| Skipping what is hidden in a crowd | Tested, software driver | Written | Written | Written, with view-only culling if depth is unavailable | Tested in Chrome, software driver, for boxes with `fills` | Not supported |
| Leaving out the backs of `closed` crowds | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Draws them |
| `Surface`, `Glass`, `Wet` and `Patch` looks | Tested, software driver | Written | Written | Tested on an M5 Pro | Tested in Chrome, software driver | Tested on Linux, with `Wet` drawn dry |
| `bloom` | Tested, software driver | Written | Written | Tested on an M5 Pro | Tested in Chrome, software driver | Not supported |
| `fine` pictures: smaller copies for far away | Tested, software driver | Written | Written | Tested on an M5 Pro | Tested in Chrome, software driver | Reads the full size only |
| Edge glow and haze on `Toon` | Tested, software driver | Written | Written | Tested on an M5 Pro | Tested in Chrome, software driver | Tested on Linux |
| `Scene.lamps` on `Toon` | Tested, software driver | Written | Written | Tested on an M5 Pro | Written | Tested on Linux |
| `Scene.lamps` on sun-shadowed `Surface` meshes | Tested, software driver | Tested offscreen on an RTX 5070 | Written | Written | Tested in Edge on an RTX 5070 | Tested on Linux |
| `Scene.lamps` on `Glass` | Written | Tested offscreen on an RTX 5070 | Written | Written | Tested in Edge on an RTX 5070 | Tested on Linux |
| `Scene.suns`: shadows from the sun | Tested, software driver | Tested on an RTX 5070 | Written | Tested on an M5 Pro | Tested in Chrome, software driver | Tested on Linux, with coarser shadows |
| `Scene.shadow`: how dark, soft and tinted sun shadows are | Written | Tested offscreen on an RTX 5070 | Written | Written | Written | Tested on Linux, with coarser edges |
| `Lamp.sun`: shadows from lamps | Written | Tested offscreen on an RTX 5070 | Written | Written | Tested in Edge on an RTX 5070 | Tested on Linux, with coarser edges |
| Rain on `Surface` meshes: puddles that mirror the scene, rings from drops and waves from `Scene.steps` | Written | Tested offscreen on an RTX 5070 | Written | Written | Tested in Edge on an RTX 5070 | Draws it dry |
| Reuse unchanged sun shadow tiles and limit clears to moving meshes | Tested offscreen, software driver | Tested offscreen on a laptop GPU | Written | Tested offscreen on an M5 Pro | Tested in Edge on an RTX 5070 | Redraws |
| Skipping meshes hidden behind others, in scenes of 2048 or more | Tested, software driver | Tested on an RTX 5070 | Written | Draws them | Draws them | Draws them |
| Pictures in `Bc1` and `Bc3` blocks | Tested, software driver | Tested on an RTX 5070 | Written, unpacked where the card can't read them | Written, unpacked first | Written, unpacked first | Written, unpacked first |

| Browser renderer | WebGPU | Canvas 2D |
|---|---|---|
| Sprite sheet cells | Written | Written |
| Pixel UI images, slices, mixes, snapshots, paths and aligned labels | Tested in Chrome, software driver | Tested in Chrome |
| UI frames, text, clipping and overlays | Tested in Chromium, software driver | Tested in Chromium and Firefox, including denied WebGPU in Chromium |
| `gfx.show`, ordered quads, picture slot zero, glyph mask and scene background | Tested in Chromium, software driver | Tested in Chromium |
| `transparent`: see-through fills over the page | Tested in Chromium, software driver | Tested in Chromium |
| 3D meshes, joints, outlines and crowds | Tested in Chrome, software driver, including textured levels of detail | Only a single unskinned mesh tested in Chrome, CPU rasterization |
| `Scene.suns`: shadows from the sun | Tested in Chrome, software driver | Not written |
| `Scene.shadow`: how dark, soft and tinted sun shadows are | Tested in Edge on an RTX 5070 | Not written |
| Rain on `Surface` meshes: puddles, rings and waves | Written | Not written |
| `Lamp.sun`: shadows from lamps | Tested in Edge on an RTX 5070 | Not written |
| Reuse unchanged sun shadow tiles and limit clears to moving meshes | Tested in Chrome, software driver | Not supported |
| `Scene.lamps` on sun-shadowed `Surface` meshes | Written | Written, CPU rasterization |
| `Scene.lamps` on `Glass` | Written | Not written |
| Scenes without `smooth` | Tested in Chrome, software driver | Always rough |
| Drawing a scene in one pass | Tested in Chrome, software driver; earlier version tested on a Mali-G715 phone | Not supported |
| Drawing a scene straight on the canvas, where the browser smooths it right | Tested in Chrome, software driver, with direct placement forced | Not supported |
| Skipping hidden spots when visible geometry outweighs the depth pass | Tested in Chrome, software driver, with dense and sparse crowds | Not supported |
| `Report.passes`: GPU time by part, and `Report.is_slowed` | Tested in Chrome, software driver; earlier version tested on a Mali-G715 phone | Not supported |
| `Report.submitted`, `Report.completed`, driver setup and individual shadow view times | Not reported | Not reported |
| `Driver.available` and `Renderer.pending` | Tested in Chrome, software driver | Tested in Chrome, immediate |
| `Renderer.wait` | Tested in Chrome, software driver: pending, complete and device loss | Tested in Chrome, immediate |
| `Renderer.readback` on `Memory`, `Fastest` and `Canvas` | Tested in Chrome, software driver: pending then ready | Tested in Chrome, immediate |
| `Surface`, `Glass`, `Wet` and `Patch` looks, `bloom`, `fine` pictures, edge glow, haze and `lamps` on `Toon` | Tested in Chrome, software driver | Not written |
| Opening a lost card again | Tested in Chrome, software driver | Not needed |

</details>

## License

No license is granted for this code. Parts adapted from Blood's host stay under Blood's MIT license; see [LICENSE.blood](LICENSE.blood) and [THIRD-PARTY-NOTICES.blood.md](THIRD-PARTY-NOTICES.blood.md).
