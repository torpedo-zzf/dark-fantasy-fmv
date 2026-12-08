"""Build packed 1K PBR atlases with Blender's bundled NumPy."""

import bpy
import numpy as np


SIZE = 1024
BLEED = 8

# Atlas rectangles, in 256-pixel cells. Stone and the two hero engravings get
# half-width tiles. All four images share the same UV layout.
ALTAR = {
    "basalt": (0, 0, 2), "fuller": (2, 0, 2), "char": (0, 2, 1),
    "stone_edge": (1, 2, 1), "steel": (2, 2, 1), "bronze": (3, 2, 1),
    "leather": (0, 3, 1), "wax": (1, 3, 1), "flame": (2, 3, 0.5), "iron": (2, 3.5, 0.5),
    "crystal": (3, 3, 1),
}
RELIC = {
    "engraved": (0, 0, 2), "crystal": (2, 0, 2), "bronze": (0, 2, 1),
    "bright_bronze": (1, 2, 1), "black_bronze": (2, 2, 1), "ember_crystal": (3, 2, 1),
}

LANTERN = {
    "bronze": (0, 0, 2), "bright_bronze": (2, 0, 1),
    "black_bronze": (3, 0, 1), "tide_flame": (2, 1, 1),
}
CENSER = {
    "iron": (0, 0, 2), "bronze": (2, 0, 1), "bright_bronze": (3, 0, 1),
    "coal": (2, 1, 1), "leather": (3, 1, 1),
}


def clip(value):
    return np.clip(value, 0, 1)


def mix(first, second, weight):
    weight = weight[..., None]
    return np.asarray(first) * (1 - weight) + np.asarray(second) * weight


def noise(rng, u, v, cells_x, cells_y):
    lattice = rng.random((cells_y + 1, cells_x + 1), dtype=np.float32)
    x, y = u * (cells_x - 1e-4), v * (cells_y - 1e-4)
    i, j = x.astype(int), y.astype(int)
    x, y = x - i, y - j
    x, y = x * x * (3 - 2 * x), y * y * (3 - 2 * y)
    return ((lattice[j, i] * (1 - x) + lattice[j, i + 1] * x) * (1 - y)
            + (lattice[j + 1, i] * (1 - x) + lattice[j + 1, i + 1] * x) * y)


def joints(rng, u, v, cells):
    """Distance gap between the two closest irregular stone cells."""
    x, y = u * cells, v * cells
    i, j = x.astype(int) + 1, y.astype(int) + 1
    offsets = rng.uniform(0.18, 0.82, (cells + 3, cells + 3, 2))
    first = np.full(u.shape, np.inf)
    second = first.copy()
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            ox, oy = offsets[j + dy, i + dx].transpose(2, 0, 1)
            dist = (x - i + 1 - dx - ox) ** 2 + (y - j + 1 - dy - oy) ** 2
            second = np.minimum(second, np.maximum(first, dist))
            first = np.minimum(first, dist)
    return np.sqrt(second) - np.sqrt(first)


def incise(distance, u, v, points):
    """Add a polyline to a signed-detail field in tile coordinates."""
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        dx, dy = x1 - x0, y1 - y0
        t = clip(((u - x0) * dx + (v - y0) * dy) / (dx * dx + dy * dy))
        np.minimum(distance, np.hypot(u - x0 - t * dx, v - y0 - t * dy), out=distance)


# Original angular marks, each made from incised strokes.
GLYPHS = (
    (((0, 0), (-0.65, 0.53), (0, 1), (0.65, 0.53), (0, 0)), ((0, -0.15), (0, 1.14))),
    (((-0.68, 0), (0, 0.55), (0, 1.1)), ((0.68, 0), (0, 0.55)), ((-0.44, 0.85), (0.44, 0.85))),
    (((-0.62, 0.96), (-0.23, 0.52), (-0.62, 0.13)), ((-0.23, 0.52), (0.51, 0.52), (0.51, 0.94)),
     ((0.21, 0.14), (0.51, 0.52))),
    (((0.57, 0.11), (-0.50, 0.42), (0.47, 0.76), (0, 1.10)), ((-0.50, 0.42), (-0.50, 0.90))),
)


def glyph_shape(distance, u, v, glyph, cx, cy, width, height):
    for stroke in GLYPHS[glyph % len(GLYPHS)]:
        incise(distance, u, v, [(cx + x * width, cy + y * height) for x, y in stroke])


def tile(name, size, seed):
    rng = np.random.default_rng(seed)
    v, u = np.mgrid[0:size, 0:size].astype(np.float32) / (size - 1)
    cloud = noise(rng, u, v, 5, 6)
    grain = noise(rng, u, v, 32, 34)
    grit = noise(rng, u, v, 91, 96)
    oxide = noise(rng, u, v, 12, 13) * 0.53 + cloud * 0.38 + grain * 0.09
    edge = np.exp(-11 * np.minimum.reduce((u, v, 1 - u, 1 - v)))
    emissive = np.zeros((*u.shape, 3), dtype=np.float32)
    height = 0.1 * grain + 0.04 * grit
    cavity = np.ones_like(u)

    if name in {"basalt", "stone_edge", "char"}:
        split = joints(rng, clip(u + 0.048 * (grain - 0.5)), clip(v + 0.046 * (grain - 0.5)), 5)
        hairline = joints(rng, clip(u + 0.029 * (grit - 0.5)), clip(v + 0.029 * (grain - 0.5)), 11)
        fracture = np.maximum(np.exp(-split * 46) * clip((oxide - 0.21) * 3.4),
                              np.exp(-hairline * 71) * clip((cloud - 0.57) * 2.8) * 0.52)
        pits = clip((grit - 0.68) * 2.8) * grain
        moss = clip((oxide - 0.42) * 2.5) * (0.35 + 0.65 * cloud)
        wear = clip((edge * 0.65 + grain - 0.69) * 1.7)
        color = mix((45, 50, 57), (110, 113, 108), clip(cloud * 0.52 + grain * 0.22 + grit * 0.14 + wear * 0.32))
        color = mix(color, (62, 69, 42), moss)
        color *= (1 - 0.67 * fracture - pits * 0.22)[..., None]
        color *= {"basalt": 1.0, "stone_edge": 1.16, "char": 0.52}[name]
        height += cloud * 0.17 - fracture * 0.42 - pits * 0.12 + wear * 0.06
        cavity = 1 - fracture * 0.53 - pits * 0.18
        roughness = 0.73 + grain * 0.17 + fracture * 0.08 - wear * 0.10
        metallic = 0

    elif name in {"bronze", "bright_bronze", "black_bronze", "engraved"}:
        patina = clip((oxide - (0.58 if name == "bright_bronze" else 0.44)) * 3.5)
        worn = clip((edge * 0.52 + cloud * 0.45 + grain * 0.18 - 0.2) * 1.3)
        color = mix((92, 58, 37), (190, 142, 83), worn)
        color = mix(color, (49, 97, 83), patina)
        if name == "bright_bronze":
            color *= 1.24
        elif name == "black_bronze":
            color *= 0.63
        height += (grain * 0.09 - patina * 0.13
                   + np.sin(2 * np.pi * (v * 63 + u * 8 + cloud * 0.47)) * 0.018)
        roughness = 0.30 + patina * 0.48 + grain * 0.18 - worn * 0.09
        metallic = 0.94 - patina * 0.41 - grit * 0.06
        if name == "engraved":
            x, y = u - 0.5, v - 0.5
            radius, angle = np.hypot(x, y), np.arctan2(y, x)
            sector = (angle + np.pi / 32) % (np.pi / 16) - np.pi / 32
            channel = np.minimum(abs(radius - 0.343), abs(radius - 0.448))
            # Thirty-two radial strikes, with longer cuts on alternating beats.
            channel = np.minimum(channel, np.hypot(sector * radius, np.maximum(abs(radius - 0.393) - 0.029, 0)))
            for slot in range(0, 16, 2):
                a = (slot + 0.5) * np.pi / 8
                tangent = x * -np.sin(a) + y * np.cos(a)
                radial = x * np.cos(a) + y * np.sin(a)
                glyph_shape(channel, tangent, radial, slot // 2, 0, 0.224, 0.020, 0.075)
            trough = np.exp(-(channel / 0.0036) ** 2)
            lip = np.exp(-((channel - 0.0053) / 0.0022) ** 2)
            color = mix(color, (187, 136, 75), lip * 0.39)
            color = mix(color, (32, 44, 39), trough * 0.90)
            height += lip * 0.09 - trough * 0.34
            cavity = 1 - trough * 0.48
            roughness += trough * 0.28

    elif name in {"steel", "fuller", "iron"}:
        forging = noise(rng, u, v, 105, 8)
        folds = np.sin(2 * np.pi * (u * 13 + cloud * 0.42 + v * 1.6 + v ** 2 * 2.5))
        scratches = clip((forging - 0.65) * 2.9) * clip((grain - 0.2) * 1.6)
        stain = clip((oxide - 0.50) * 3.2)
        color = mix((61, 73, 83), (167, 180, 184), clip(0.22 + 0.09 * folds + grain * 0.24 + scratches * 0.38))
        color = mix(color, (71, 52, 42), stain * 0.66)
        height += 0.022 * folds - 0.10 * scratches
        roughness = 0.29 + grain * 0.21 + stain * 0.24 - scratches * 0.10
        metallic = 0.94 - stain * 0.31 - grit * 0.08
        if name == "iron":
            corrosion = clip((oxide * 0.81 + grit * 0.19 - 0.39) * 3.5)
            color = mix(color * 0.54, (67, 44, 34), corrosion)
            height -= (corrosion * grain) * 0.36
            roughness += 0.19 + corrosion * 0.13
            metallic -= corrosion * 0.26
        elif name == "fuller":
            color *= (0.57 + 0.38 * (abs(u - 0.5) * 2) ** 2)[..., None]
            cut = np.full(u.shape, 1.0)
            for index in range(6):
                glyph_shape(cut, u, v, index, 0.5, 0.11 + index * 0.128, 0.35, 0.076)
            cut = np.maximum(cut + 0.0032 * (grain - 0.5), 0)
            trough = np.exp(-(cut / 0.014) ** 2)
            core = np.exp(-(cut / 0.0058) ** 2) * (0.43 + grit * 0.57)
            color = mix(color, (28, 15, 11), trough * 0.85)
            color = mix(color, (227, 101, 30), core)
            emissive = mix((0, 0, 0), (255, 177, 83), core)
            height -= trough * 0.42
            cavity = 1 - trough * 0.37
            roughness += trough * 0.24

    elif name == "leather":
        pores = clip((grit - 0.59) * 2.4)
        color = mix((30, 22, 20), (93, 59, 44), cloud * 0.52 + edge * 0.26 + grain * 0.15)
        color *= (1 - pores * 0.33)[..., None]
        height -= pores * 0.13
        roughness, metallic = 0.69 + grain * 0.19, 0

    elif name == "wax":
        drip = noise(rng, u, v, 26, 5)
        color = mix((104, 76, 55), (208, 177, 126), clip(0.20 + 0.53 * drip + 0.42 * v - oxide * 0.37))
        height += drip * 0.27
        roughness, metallic = 0.52 + drip * 0.27, 0

    elif name == "tide_flame":
        heat = clip(1.1 - v * 1.13 - abs(u - 0.50) * 0.85 + cloud * 0.20)
        color = emissive = mix((6, 48, 155), (91, 210, 250), heat ** 1.4)
        roughness, metallic = 0.44, 0

    elif name == "coal":
        cracks = joints(rng, u, v, 7)
        heat = np.exp(-36 * cracks) * (0.30 + 0.70 * cloud)
        color = mix((58, 53, 53), (121, 106, 101), grain)
        color = mix(color, (235, 111, 40), heat)
        emissive = mix((0, 0, 0), (239, 93, 29), heat)
        height -= heat * 0.31
        roughness, metallic = 0.84 + grit * 0.13, 0

    elif name == "flame":
        heat = clip((1 - v) * 0.63 + cloud * 0.32)
        color = emissive = mix((129, 33, 8), (255, 199, 105), heat)
        roughness, metallic = 0.68, 0

    else:
        striae = np.sin(2 * np.pi * (u * 3.7 + v * 12 + cloud * 0.49))
        strata = clip((cloud * 0.55 + grain * 0.17 + 0.13 * striae - 0.08) * 1.8)
        if name == "ember_crystal":
            color = mix((47, 36, 50), (181, 142, 136), strata)
            emissive = mix((24, 10, 16), (183, 112, 67), strata * 0.38)
        else:
            color = mix((33, 65, 83), (170, 221, 228), strata)
            inner_glow = clip(1 - abs(u - 0.55) * 3.0 - abs(v - 0.47) * 1.5)
            emissive = mix((9, 29, 61), (143, 212, 240), clip(strata * 0.46 + inner_glow * 0.31))
        height += striae * 0.033
        roughness, metallic = 0.23 + oxide * 0.27, 0.10 + grain * 0.16

    dy, dx = np.gradient(height)
    strength = 2.8 if name in {"basalt", "stone_edge", "char", "engraved"} else 1.6
    dx, dy = -dx * strength, -dy * strength
    normal = (np.stack((dx, dy, np.ones_like(dx)), -1) / np.sqrt(1 + dx * dx + dy * dy)[..., None])
    orm = np.stack((cavity, np.broadcast_to(roughness, u.shape), np.broadcast_to(metallic, u.shape)), -1)
    return color / 255, normal * 0.5 + 0.5, orm, emissive / 255


def image(name, pixels, data):
    packed = bpy.data.images.new(name, SIZE, SIZE, alpha=False)
    if data:
        packed.colorspace_settings.name = "Non-Color"
    rgba = np.ones((SIZE, SIZE, 4), dtype=np.float32)
    rgba[..., :3] = clip(pixels)
    packed.pixels.foreach_set(rgba.ravel())
    packed.update()
    packed.pack()
    return packed


class Atlas:
    def __init__(self, name, layout):
        self.layout = layout
        labels = ("BaseColor", "Normal", "Occlusion-Roughness-Metallic", "Emissive")
        channels = [np.zeros((SIZE, SIZE, 3), dtype=np.float32) for _ in labels]
        channels[1][:] = (0.5, 0.5, 1)
        channels[2][:] = (1, 1, 0)
        for index, (surface, (column, row, span)) in enumerate(layout.items()):
            x, y, extent = int(column * 256), int(row * 256), int(span * 256)
            maps = tile(surface, extent - 2 * BLEED, seed=3541 + index * 113)
            for pixels, channel in zip(channels, maps):
                pixels[y:y + extent, x:x + extent] = np.pad(channel, ((BLEED, BLEED), (BLEED, BLEED), (0, 0)), mode="edge")
        images = [image(f"{name} {label}", table, index in (1, 2))
                  for index, (label, table) in enumerate(zip(labels, channels))]
        material = bpy.data.materials.new(name)
        if material.node_tree is None:
            material.use_nodes = True
        nodes, links = material.node_tree.nodes, material.node_tree.links
        shader = nodes.get("Principled BSDF")
        textures = []
        for packed in images:
            texture = nodes.new("ShaderNodeTexImage")
            texture.image = packed
            textures.append(texture.outputs["Color"])
        normal = nodes.new("ShaderNodeNormalMap")
        links.new(textures[1], normal.inputs["Color"])
        channels = nodes.new("ShaderNodeSeparateColor")
        links.new(textures[2], channels.inputs["Color"])
        for output, socket in ((textures[0], "Base Color"), (normal.outputs[0], "Normal"),
                               (channels.outputs["Green"], "Roughness"), (channels.outputs["Blue"], "Metallic"),
                               (textures[3], "Emission Color")):
            links.new(output, shader.inputs[socket])
        # Blender recognizes the glTF material output socket and reuses the ORM image.
        settings = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        settings.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        occlusion = nodes.new("ShaderNodeGroup")
        occlusion.node_tree = settings
        links.new(channels.outputs["Red"], occlusion.inputs["Occlusion"])
        shader.inputs["Emission Strength"].default_value = 2.4
        self.material = material

    def uv(self, surface, u, v):
        column, row, span = self.layout[surface]
        extent = span * 256 - 2 * BLEED - 1
        inset = BLEED + 0.5
        return ((256 * column + inset + extent * u) / SIZE,
                (256 * row + inset + extent * v) / SIZE)
