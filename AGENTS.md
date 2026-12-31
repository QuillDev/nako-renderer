# Working on nako-renderer

This is one drawing API over every graphics API, written in Blood. An app describes what to draw with `gfx` and never names what draws it.

- Only drawing belongs here, chosen by the hardware available. Windows, input and other operating system services go in Nako Platform, and the app API in Nako Native.
- `gfx` holds frames, scenes, meshes, pictures and shaders. It must not depend on a renderer or a window package.
- `gfx.Driver` (`gfx/driver.blood`) is the only way to a graphics API. `vulkan.Renderer`, `metal.Renderer`, `browser.Renderer`, `webgl.Renderer` and `gfx.Driver.Cpu` are its layers, and none depends on another. The build fails when a layer misses an operation.
- Call `gfx.present` or `gfx.show` and let the program's entry point provide the layer. Code between the two needs `gfx.Driver` and names no renderer.
- Add a feature to `gfx` first, as an operation or a match on a closed enum, then to every renderer in the same change. Write the ones you can't run too.
- Write 3D shaders once in `gfx/mesh.wgsl`, `gfx/cull.wgsl` and `gfx/depth.wgsl` and run `gfx/build-shaders.py`. Don't edit what it writes.
- Update the table under "What has been tested" in `README.md` with every feature. Say tested only after running it there and looking at the result.
