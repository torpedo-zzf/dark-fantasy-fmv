"""Build packed 1K PBR atlases with Blender's bundled NumPy."""

import bpy
import numpy as np
from pathlib import Path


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

# Two independent face charts prevent mirrored clues when the relic is turned.
RELIC_V3 = {
    "v3_face": (0, 0, 2), "v3_back": (2, 0, 2),
    "v3_bronze": (0, 2, 2), "v3_ash": (2, 2, 1),
    "v3_gold": (3, 2, 1), "v3_dark": (2, 3, 1),
}
SWORD_V3 = {
    "v3_runes": (0, 0, 2), "v3_warning": (2, 0, 2),
    "v3_steel": (0, 2, 2), "v3_iron": (2, 2, 1),
    "v3_leather": (3, 2, 1), "v3_edge": (2, 3, 1),
}


def glyph_mask(text, size, box, *, stretch=False):
    """Rasterize actual system font outlines, with no Pillow or external tools.

    Blender's FreeType tessellation handles TTC Chinese fonts. Rasterizing its
    triangles also preserves the counters in 拾/叁 rather than filling holes.
    Coordinates are bottom-up, exactly like glTF UVs and Blender image pixels.
    """
    candidates = ("/System/Library/Fonts/Supplemental/Songti.ttc",
                  "/System/Library/Fonts/STHeiti Medium.ttc")
    path = next((p for p in candidates if Path(p).exists()), None)
    if path is None:
        raise RuntimeError("Install a Chinese Songti/STHeiti font before building relic clues")
    font = bpy.data.fonts.load(path, check_existing=True)
    curve = bpy.data.curves.new("Temporary Chinese glyph outlines", "FONT")
    curve.body, curve.font, curve.size = text, font, 1
    curve.resolution_u = 12
    obj = bpy.data.objects.new("Temporary clue rasterizer", curve)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.update()
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    data = evaluated.to_mesh()
    data.calc_loop_triangles()
    if len(data.loop_triangles) < 8:
        raise RuntimeError(f"Font has no usable outlines for {text!r}")
    vertices = np.asarray([tuple(v.co)[:2] for v in data.vertices])
    minimum, maximum = vertices.min(axis=0), vertices.max(axis=0)
    x0, y0, x1, y1 = np.asarray(box) * size * 2
    scale = np.asarray(((x1 - x0) / (maximum[0] - minimum[0]),
                        (y1 - y0) / (maximum[1] - minimum[1])))
    if not stretch:
        scale = min(scale)
    vertices = (vertices - (minimum + maximum) / 2) * scale + ((x0 + x1) / 2, (y0 + y1) / 2)
    mask = np.zeros((size * 2, size * 2), dtype=np.float32)
    for triangle in data.loop_triangles:
        a, b, c = vertices[list(triangle.vertices)]
        low = np.maximum(np.floor(np.minimum.reduce((a, b, c))).astype(int), 0)
        high = np.minimum(np.ceil(np.maximum.reduce((a, b, c))).astype(int) + 1, size * 2)
        yy, xx = np.mgrid[low[1]:high[1], low[0]:high[0]] + .5
        edges = [(xx - p[0]) * (q[1] - p[1]) - (yy - p[1]) * (q[0] - p[0])
                 for p, q in ((a, b), (b, c), (c, a))]
        inside = ((edges[0] >= 0) & (edges[1] >= 0) & (edges[2] >= 0)) | \
                 ((edges[0] <= 0) & (edges[1] <= 0) & (edges[2] <= 0))
        mask[low[1]:high[1], low[0]:high[0]][inside] = 1
    evaluated.to_mesh_clear()
    bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.curves.remove(curve)
    return mask.reshape(size, 2, size, 2).mean(axis=(1, 3))


def dilate(mask):
    padded = np.pad(mask, 1)
    return np.maximum.reduce([padded[y:y + len(mask), x:x + len(mask)]
                              for y in range(3) for x in range(3)])


def relic_tile(name, size, seed):
    """Physically distinct bronze, powder ash, steel and recessed clue fields."""
    rng = np.random.default_rng(seed)
    v, u = np.mgrid[0:size, 0:size].astype(np.float32) / (size - 1)
    cloud = noise(rng, u, v, 7, 9)
    grain = noise(rng, u, v, 173, 181)
    grit = rng.random(u.shape, dtype=np.float32)
    height = .035 * grain + .012 * grit
    emission = np.zeros((*u.shape, 3), dtype=np.float32)
    cavity = np.ones_like(u)
    if name in {"v3_face", "v3_back", "v3_bronze", "v3_gold", "v3_dark"}:
        patina = clip((cloud * .75 + grain * .25 - .29) * 1.6)
        wear = clip((grain - .40) * 2)
        color = mix((66, 53, 37), (122, 103, 70), wear * .65 + cloud * .15)
        color = mix(color, (43, 64, 53), patina * (.88 if name == "v3_back" else .65))
        color *= (.88 + .22 * grit)[..., None]
        rough = .52 + .27 * patina + .12 * grit
        metal = .89 - .48 * patina
        height -= .035 * patina
        if name == "v3_gold":
            color = mix(color, (177, 153, 105), .33 + .3 * wear)
            rough -= .14
        if name in {"v3_face", "v3_dark"}:
            color *= .57
        if name == "v3_back":
            # A broad, high-contrast incised clue below the real keyhole cavity.
            clue = glyph_mask("拾叁", size, (.22, .12, .78, .34))
            roman = glyph_mask("XIII", size, (.37, .79, .63, .87))
            clue = np.maximum(clue, roman)
            lip = clip(dilate(clue) - clue)
            color = mix(color, (17, 24, 20), dilate(clue) * .85)
            color = mix(color, (199, 204, 182), clue * .96)
            color = mix(color, (116, 123, 108), lip * .55)
            height -= clue * 1.1
            rough = rough * (1 - clue) + .95 * clue
            metal = metal * (1 - clue) + .05 * clue
            cavity -= clue * .22
    elif name == "v3_ash":
        lumps = grain * .45 + grit * .55
        color = mix((86, 88, 81), (150, 152, 141), lumps)
        height = .09 * grain + .06 * grit
        rough, metal = .94 + .06 * grit, np.zeros_like(u)
    elif name == "v3_leather":
        seam = np.sin((v * 32 + .04 * cloud) * np.pi * 2)
        color = mix((24, 11, 6), (85, 38, 17), .3 * cloud + .4 * grain)
        height += .02 * seam
        rough, metal = .77 + .19 * grit, np.zeros_like(u)
    else:
        hammer = noise(rng, u, v, 101, 17)
        stain = clip((cloud - .50) * 2)
        color = mix((43, 48, 50), (105, 111, 109), .38 * grain + .26 * hammer)
        color = mix(color, (63, 43, 30), stain * .3)
        rough, metal = .39 + .24 * grain + .12 * stain, .94 - .17 * stain
        if name == "v3_edge":
            color *= 1.6
            rough -= .12
        if name == "v3_iron":
            color *= .70
        cracks = joints(rng, u, v, 12)
        fracture = np.exp(-cracks * 230) * clip((cloud - .18) * 3)
        color *= (1 - .60 * fracture)[..., None]
        height -= fracture * .12
        if name == "v3_runes":
            distance = np.full_like(u, 1)
            incise(distance, u, v, [(.5, .055), (.5, .95)])
            for index in range(11):
                cy = .09 + index * .076
                if index in (2, 6, 9):
                    glyph_shape(distance, u, v, 0, .5, cy, .25, .060)
                else:
                    sign = 1 if index % 2 else -1
                    incise(distance, u, v, [(.5, cy), (.5 + sign * .23, cy + .024),
                                           (.5 + sign * .23, cy + .041)])
                    incise(distance, u, v, [(.5, cy + .020), (.5 - sign * .17, cy + .035)])
            core = np.exp(-(distance / .0080) ** 2)
            trough = np.exp(-(distance / .014) ** 2)
            color = mix(color, (21, 13, 6), trough)
            color = mix(color, (255, 158, 28), core)
            emission = mix((0, 0, 0), (255, 183, 45), core * (.82 + .18 * grit)) / 255
            height -= trough * .65
            rough += trough * .2
        elif name == "v3_warning":
            # Seven vertical signs. Dashes are vertical, as in traditional
            # vertical Chinese typography; every Chinese glyph stays upright.
            clue = np.zeros_like(u)
            for index, char in enumerate("别拔。——十三"):
                top = .91 - index * .101
                if char == "—":
                    mark = ((abs(u - .5) < .018) & (abs(v - (top - .033)) < .030)).astype(float)
                elif char == "。":
                    mark = glyph_mask(char, size, (.68, top - .064, .84, top - .054), stretch=True)
                else:
                    mark = glyph_mask(char, size, (.10, top - .072, .90, top), stretch=True)
                clue = np.maximum(clue, mark)
            edge = clip(dilate(clue) - clue)
            color = mix(color, (7, 13, 17), dilate(clue) * .98)
            color = mix(color, (178, 209, 218), clue)
            height -= clue * 1.6
            rough = rough * (1 - clue) + .74 * clue
            emission = mix((0, 0, 0), (45, 83, 106), clue) / 255
            cavity -= .4 * clue
    dy, dx = np.gradient(height)
    # The 512px clue tiles retain crisp cut lips after WebP compression.
    strength = 3.8 if name in {"v3_back", "v3_warning"} else 2.0
    nx, ny = -dx * strength, -dy * strength
    normal = np.stack((nx, ny, np.ones_like(u)), -1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    orm = np.stack((cavity, np.broadcast_to(rough, u.shape), np.broadcast_to(metal, u.shape)), -1)
    return clip(color / 255), normal * .5 + .5, clip(orm), emission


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
    if not data and name.startswith("V3"):
        # Image.pixels are scene-linear, while our authored colors are sRGB.
        # Data maps must never receive this transfer function.
        pixels = np.where(pixels <= .04045, pixels / 12.92,
                          ((pixels + .055) / 1.055) ** 2.4)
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
            maker = relic_tile if surface.startswith("v3_") else tile
            maps = maker(surface, extent - 2 * BLEED, seed=3541 + index * 113)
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
