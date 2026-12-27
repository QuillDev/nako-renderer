# nako-renderer

One portable 2D and 3D drawing API for [Blood](https://github.com/anomalyco/blood). Describe your shapes, text, images, and 3D meshes once, and render them with Vulkan, Metal, WebGPU, Canvas 2D, WebGL 2, or a zero-driver CPU fallback without changing your drawing code.

## Why nako-renderer

- **Write drawing code once.** Every backend consumes the same 2D `Frame` and 3D `Scene` commands through `gfx.Driver`.
- **Automatic fallback and recovery.** If a GPU driver is missing or resets mid-run, drawing falls back cleanly and recovers when it can.
- **Native and browser targets.** Powers desktop, mobile, and WebAssembly apps across the Nako suite (and ships as part of [Nako Native](https://github.com/QuillDev/nako-native)).

| Package | Draws with |
|---|---|
| `vulkan` | Vulkan on Windows, Linux, and Android |
| `metal` | Metal on macOS |
| `browser` | WebGPU or Canvas 2D in browsers |
| `webgl` | WebGL 2 in browsers |
| `gfx`, `paint` | CPU software renderer (no driver required) |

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

### What has been tested

<details>
<summary>Backend feature test matrix</summary>

"Written" means the code is there and nobody has seen it run. "Tested before" means it worked, then the drawing code was rearranged and nobody has run it since.

| Feature | Vulkan, Linux | Vulkan, Windows | Vulkan, Android | Metal, macOS | WebGL 2 | CPU |
|---|---|---|---|---|---|---|
| Shapes, strokes and text | Tested, software driver | Tested before, under Wine | Tested before, in the emulator | Tested before | Written | Tested |
| Images | Tested, software driver | Tested before, under Wine | Tested before, in the emulator | Tested before | Tested with the scene picture only | Tested |
| Meshes, depth and pictures | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Tested on Linux |
| Cel shading and outlines | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Tested on Linux |
| Meshes bent by joints | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Tested on Linux |
| Smoothed 3D edges | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Not supported |
| Crowds: many things with one mesh | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Tested on Linux |
| `Renderer.report`: card, GPU time and what was drawn | Tested, software driver | Written | Written | Written, without the size of crowds | Tested in Chrome, software driver | Names the CPU only |
| `Report.passes`: GPU time by part | Tested, software driver | Written | Written | Not supported | Tested in Chrome, software driver | Not supported |
| `gfx.Trace`: time by part on the CPU | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Written |
| `Report.is_rough`: GPU time without a GPU timer | Not needed | Not needed | Not needed | Not needed | Tested in Chrome with the timer hidden, software driver | Not supported |
| `Renderer.wait` | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Nothing to wait for |
| `Target.Fastest` and reading the picture back with `vulkan.picture` | Tested, software driver | Tested under Wine, software driver | Written | Not supported | Not supported | Not supported |
| Scenes without `smooth` | Stays smooth | Stays smooth | Stays smooth | Stays smooth | Tested in Chrome, software driver | Always rough |
| Skipping what is hidden in a crowd | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver, for boxes with `fills` | Not supported |
| Leaving out the backs of `closed` crowds | Tested, software driver | Written | Written | Written | Tested in Chrome, software driver | Draws them |

| Android renderer | Vulkan | CPU |
|---|---|---|
| `transparent`: see-through fills over another surface | Tested in the emulator, software driver | Tested in the emulator |
| Redrawing only what changed | Not supported | Tested in the emulator, opaque window only |

| Browser renderer | WebGPU | Canvas 2D |
|---|---|---|
| UI frames, text, clipping and overlays | Tested in Chromium, software driver | Tested in Chromium and Firefox, including denied WebGPU in Chromium |
| `gfx.show`, ordered quads, picture slot zero, glyph mask and scene background | Tested in Chromium, software driver | Tested in Chromium |
| `transparent`: see-through fills over the page | Tested in Chromium, software driver | Tested in Chromium |
| 3D meshes, joints, outlines and crowds | Tested in Chrome, software driver | Written, CPU rasterization |
| Drawing a scene in one pass | Tested in Chrome, software driver, and on a Mali-G715 phone | Not supported |
| Drawing a scene straight on the canvas, where the browser smooths it right | Tested in Chrome, software driver, for placement only | Not supported |
| Skipping what is hidden in a crowd, from 240,000 things in a scene | Tested in Chrome, software driver, with a lower limit | Not supported |
| `Report.passes`: GPU time by part, and `Report.is_slowed` | Tested in Chrome, software driver, and on a Mali-G715 phone | Not supported |
| Opening a lost card again | Tested in Chrome, software driver | Not needed |

</details>

## License

MIT. Includes parts adapted from Blood's host (also MIT); see [LICENSE.blood](LICENSE.blood) and [THIRD-PARTY-NOTICES.blood.md](THIRD-PARTY-NOTICES.blood.md).
