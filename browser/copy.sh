#!/bin/sh
# Serve the resulting modules and shader together, next to the app or in a subdirectory.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out=${1:?usage: copy.sh OUTPUT_DIR}
mkdir -p "$out"
cp "$here"/*.js "$out/"
cat "$here/shaders.wgsl.inc" "$here/emoji.wgsl" > "$out/shaders.wgsl"
cp "$here/../gfx/mesh.wgsl" "$here/../gfx/cull.wgsl" "$here/../gfx/depth.wgsl" "$here/../gfx/bloom.wgsl" "$out/"
