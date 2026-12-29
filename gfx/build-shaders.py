#!/usr/bin/env python3
"""Writes every renderer's 3D shaders from mesh.wgsl: BNAGA=path/to/bnaga python3 gfx/build-shaders.py"""
import os, pathlib, re, struct, subprocess, tempfile

root = pathlib.Path(__file__).resolve().parent.parent
source = root / 'gfx/mesh.wgsl'
note = "/// Made from `gfx/mesh.wgsl` by `gfx/build-shaders.py`. Don't edit.\n"
tmp = pathlib.Path(tempfile.mkdtemp())


def convert(name, *options, source=source):
    out = tmp / name
    subprocess.run([os.environ.get('BNAGA', 'bnaga'), *options, source, out], check=True)
    return out


out = f'{note}namespace vulkan\n'
for kind in ('mesh', 'cull', 'depth', 'hide', 'bloom'):
    words = [w for w, in struct.iter_unpack('<I', convert(f'{kind}.spv', '--keep-coordinate-space', source=root / f'gfx/{kind}.wgsl').read_bytes())]
    rows = '\n'.join('    ' + ', '.join(map(hex, words[i:i + 16])) + ',' for i in range(0, len(words), 16))
    out += f'\nconst {kind.upper()}_SHADERS: [u32; {len(words)}] = [\n{rows}\n]\n'
(root / 'vulkan/mesh_shaders.blood').write_text(out)

# The converter leaves Metal's slots open. `metal/mesh.blood` binds these.
SLOTS = {'mesh': {'scene': 'buffer(0)', 'item': 'buffer(1)', 'pose': 'buffer(2)', 'spots': 'buffer(4)', '_buffer_sizes': 'buffer(5)', 'color_map': 'texture(0)', 'color_samp': 'sampler(0)', 'shade_map': 'texture(1)', 'shade_samp': 'sampler(1)', 'light_map': 'texture(2)', 'light_samp': 'sampler(2)', 'sun': 'buffer(6)', 'sun_map': 'texture(3)', 'sun_samp': 'sampler(3)'},
    'cull': {'look': 'buffer(0)', 'spots': 'buffer(1)', 'shown': 'buffer(2)', 'calls': 'buffer(3)', '_buffer_sizes': 'buffer(4)', 'seen': 'buffer(5)', 'deep': 'buffer(6)'},
    'depth': {'level': 'buffer(0)', 'deep': 'buffer(1)', '_buffer_sizes': 'buffer(2)', 'drawn': 'texture(0)', 'single': 'texture(0)'},
    'bloom': {'image': 'texture(0)', 'samp': 'sampler(0)', 'spread': 'texture(1)', 'spread_samp': 'sampler(1)', 'strength': 'buffer(0)'}}
out = f'{note}namespace metal\n'
for kind, slots in SLOTS.items():
    metal = convert(f'{kind}.metal', '--keep-coordinate-space', '--metal-version', '2.0', source=root / f'gfx/{kind}.wgsl').read_text()
    # Loop guards and signed casts in the compute shaders use unqualified uint2 and as_type.
    if kind in ('cull', 'depth'):
        metal = metal.replace('using metal::uint;', 'using namespace metal;')
    for name, slot in slots.items():
        metal = re.sub(rf'\b{name} \[\[user\(fake0\)\]\]', f'{name} [[{slot}]]', metal)
    assert 'fake0' not in metal
    out += f'\nconst {kind.upper()}_SOURCE: str = """\n{metal}"""\n'
(root / 'metal/mesh_shaders.blood').write_text(out)

(root / 'webgl').mkdir(exist_ok=True)
# WebGL's depth runs from -1 and its textures from the bottom, so these are converted: a front face turns clockwise.
glsl = ''
for entry, kind in (('mesh_vs', 'vert'), ('mesh_fs', 'frag'), ('edge_vs', 'vert'), ('edge_fs', 'frag'), ('crowd_own_vs', 'vert'), ('crowd_fs', 'frag'), ('crowd_own_edge_vs', 'vert'), ('crowd_plain_fs', 'frag'), ('surface_fs', 'frag'), ('glass_fs', 'frag'), ('wet_fs', 'frag'), ('patch_fs', 'frag'), ('mesh_sun_fs', 'frag'), ('surface_sun_fs', 'frag'), ('cut_fs', 'frag'),
        ('whole_vs', 'vert'), ('bright_fs', 'frag'), ('down_fs', 'frag'), ('up_fs', 'frag'), ('show_fs', 'frag')):
    own = source if entry.startswith(('mesh', 'edge', 'crowd', 'surface', 'glass', 'wet', 'patch', 'cut')) else root / 'gfx/bloom.wgsl'
    text = convert(f'{entry}.{kind}', '--profile', 'es300', '--entry-point', entry, source=own).read_text()
    glsl += f'\nconst {entry.upper()}: str = """\n{text}"""\n'
(root / 'webgl/mesh_shaders.blood').write_text(f'{note}namespace webgl\n{glsl}')
