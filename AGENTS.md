# Working on nako-renderer

This is one drawing API over every graphics API, written in Blood. An app describes what to draw with `gfx` and never names what draws it.

- `gfx` holds frames, scenes, meshes, pictures and shaders. It must not depend on a renderer or a window package.
- `vulkan`, `metal`, `webgl` and the CPU (`gfx/raster.blood`, `paint`) each take the same `gfx.Frame` and `gfx.Resources`. None depends on another.
- Add a feature to `gfx` first, then to every renderer in the same change. Write the ones you can't run too.
- Write 3D shaders once in `gfx/mesh.wgsl` and run `gfx/build-shaders.py`. Don't edit what it writes.
- Update the table under "What has been tested" in `README.md` with every feature. Say tested only after running it there and looking at the result.
