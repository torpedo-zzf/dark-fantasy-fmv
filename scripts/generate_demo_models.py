"""Generate the two v3 clue relics and optional chapter relics with Blender 5.2.

Run with: blender -b --factory-startup --python-exit-code 1 \
    -P scripts/generate_demo_models.py -- public/models --verify /tmp/relic-v3-verify

For the compressed lantern and staff only, pass: -- public/models --chapter-relics

Blender +Z maps to glTF +Y, and the camera sees the Blender -Y face.
"""

import argparse
from contextlib import contextmanager
from math import cos, pi, sin, sqrt
from pathlib import Path
import random
import sys
import json

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.geometry import interpolate_bezier

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from demo_model_textures import ALTAR, CENSER, LANTERN, RELIC, RELIC_V3, SWORD_V3, Atlas


TAU = 2 * pi
IDENTITY = Matrix.Identity(4)


def mesh(atlas, name, points, faces, surface, *, transform=IDENTITY, chart=None, smooth=False):
    data = bpy.data.meshes.new(name)
    data.from_pydata(points, [], faces)
    data.materials.append(atlas.material)

    # Recalculate normals before writing loop-domain UV coordinates.
    editable = bmesh.new()
    editable.from_mesh(data)
    bmesh.ops.recalc_face_normals(editable, faces=list(editable.faces))
    editable.to_mesh(data)
    editable.free()
    data.update()

    limits = [(min(axis), max(axis)) for axis in zip(*points)]
    uv = data.uv_layers.new(name="PBR Atlas").uv
    for polygon in data.polygons:
        polygon.use_smooth = smooth
        axis = max(range(3), key=lambda index: abs(polygon.normal[index]))
        horizontal, vertical = ((1, 2), (0, 2), (0, 1))[axis]
        u0, u1 = limits[horizontal]
        v0, v1 = limits[vertical]
        # Box-projected charts preserve lateral detail across coplanar faces.
        # Paths and engraved surfaces can supply their own continuous charts.
        width, height = max(u1 - u0, 1e-5), max(v1 - v0, 1e-5)
        for loop in polygon.loop_indices:
            vertex = data.loops[loop].vertex_index
            point = points[vertex]
            custom = chart(polygon, vertex, point) if chart else None
            if custom:
                key, u, v = custom
            else:
                u = (point[horizontal] - u0) / width
                v = (point[vertical] - v0) / height
                if polygon.normal[axis] * (-1 if axis == 1 else 1) < 0:
                    u = 1 - u
                key = surface
            uv[loop].vector = atlas.uv(key, u, v)

    data.transform(transform)
    # glTF's tangent basis is defined on the triangles that reach the browser.
    # Tessellate after mapping so caps retain the parent face's UV projection.
    editable = bmesh.new()
    editable.from_mesh(data)
    bmesh.ops.triangulate(editable, faces=list(editable.faces))
    editable.to_mesh(data)
    editable.free()
    data.update()
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    return obj


def profiles(atlas, name, rows, surface, *, closed=False, **kwargs):
    stride = len(rows[0])
    length = len(rows)
    faces = [] if closed else [tuple(reversed(range(stride)))]
    for row in range(length if closed else length - 1):
        first, second = row * stride, (row + 1) % length * stride
        for index in range(stride):
            end = (index + 1) % stride
            faces.append((first + index, first + end, second + end, second + index))
    if not closed:
        faces.append(tuple(range((length - 1) * stride, length * stride)))
    return mesh(atlas, name, [point for row in rows for point in row], faces, surface, **kwargs)


def extrusion(atlas, name, outline, sections, surface, *, transform=IDENTITY):
    """Extrude a polygon in the local XY plane with explicit bevel profiles."""
    cx = sum(x for x, _ in outline) / len(outline)
    cy = sum(y for _, y in outline) / len(outline)
    rows = [[(cx + (x - cx) * scale, cy + (y - cy) * scale, z) for x, y in outline]
            for z, scale in sections]
    return profiles(atlas, name, rows, surface, transform=transform)


def lathe(atlas, name, section, surface, *, sides=24, flutes=0, closed=False,
          transform=IDENTITY, chart=None, smooth=False):
    """Turn (height, radius) profiles around local Z, optionally closing the bore."""
    rows = []
    for z, radius in section:
        row = []
        for i in range(sides):
            angle = TAU * i / sides
            r = radius * (1 + 0.030 * cos(flutes * angle)) if flutes else radius
            row.append((r * cos(angle), r * sin(angle), z))
        rows.append(row)
    return profiles(atlas, name, rows, surface, closed=closed, transform=transform, chart=chart, smooth=smooth)


def tube(atlas, name, path, radius, surface, *, sides=6, closed=False, transform=IDENTITY, smooth=True, guide_axis=None):
    """Sweep a faceted metal or stone molding along a planar or helical centerline."""
    path = [Vector(point) for point in path]
    rows = []
    for i, point in enumerate(path):
        before = path[(i - 1) % len(path)] if i or closed else point
        after = path[(i + 1) % len(path)] if i + 1 < len(path) or closed else point
        tangent = (after - before).normalized()
        guide = guide_axis or (Vector((0, 0, 1)) if abs(tangent.z) < 0.92 else Vector((0, 1, 0)))
        axis = tangent.cross(guide).normalized()
        if i and axis.dot(previous_axis) < 0:
            axis.negate()
        previous_axis = axis
        other = tangent.cross(axis)
        r = radius if isinstance(radius, (int, float)) else radius[i]
        rows.append([tuple(point + r * (cos(TAU * j / sides) * axis + sin(TAU * j / sides) * other))
                     for j in range(sides)])
    return profiles(atlas, name, rows, surface, closed=closed, transform=transform, smooth=smooth)


def medallion(atlas, transform, *, display):
    """An open reliquary with a carved bronze bezel and a double-ended crystal."""
    # Model in a local XY face plane. The caller turns local +Z towards the viewer.
    fine = 112 if display else 32
    bronze = "bronze"
    dark = "black_bronze" if display else bronze
    gilt = "bright_bronze" if display else bronze
    bezel = [(-0.014, 0.121), (-0.025, 0.131), (-0.025, 0.221), (-0.033, 0.227),
             (-0.036, 0.267), (-0.028, 0.275), (-0.028, 0.287), (-0.036, 0.292),
             (-0.038, 0.313), (-0.029, 0.330), (-0.018, 0.336), (0.018, 0.336),
             (0.029, 0.330), (0.038, 0.313), (0.036, 0.292), (0.028, 0.287),
             (0.028, 0.275), (0.036, 0.267), (0.033, 0.227), (0.025, 0.221),
             (0.025, 0.131), (0.014, 0.121)]

    def engraving(polygon, _vertex, point):
        x, y, _ = point
        if abs(polygon.normal.z) > 0.64:
            if polygon.normal.z < 0:
                x = -x
            return "engraved", x / 0.73 + 0.5, y / 0.73 + 0.5
        return None

    lathe(atlas, "Fluted open bronze bezel", bezel, bronze, sides=fine, flutes=16, closed=True,
          transform=transform, chart=engraving if display else None)

    def polar(radius, angle, depth):
        return radius * cos(angle), radius * sin(angle), depth

    def ring(name, radius, depth, wire, surface, segments, scallop=0):
        path = [polar(radius + scallop * cos(8 * TAU * i / segments), TAU * i / segments, depth)
                for i in range(segments)]
        tube(atlas, name, path, wire, surface, sides=6 if display else 4, closed=True, transform=transform)

    for side in ((-1, 1) if display else (1,)):
        ring("Worn outer beading", 0.307, side * 0.038, 0.0052, gilt, 80 if display else 24, 0.004)
        ring("Inner chamfer and crystal collar", 0.127, side * 0.028, 0.006, gilt, 56 if display else 20)
        if display:
            ring("Scalloped tracery bed", 0.204, side * 0.030, 0.004, dark, 64, 0.010)
        for index in range(8):
            angle = TAU * index / 8
            shape = [(0.248, 0), (0.285, -0.022), (0.321, -0.019), (0.351, 0),
                     (0.321, 0.019), (0.285, 0.022)]
            outline = [(radius * cos(angle) - across * sin(angle), radius * sin(angle) + across * cos(angle))
                       for radius, across in shape]
            foot, mid, peak = side * 0.025, side * 0.044, side * 0.054
            extrusion(atlas, "Beveled lancet boss", outline, [(foot, 0.92), (mid, 1), (peak, 0.64)],
                      bronze, transform=transform)
            x, y, _ = polar(0.311, angle, 0)
            lathe(atlas, "Hammered boss rivet", [(side * 0.048, 0.010), (side * 0.057, 0.010),
                                                (side * 0.063, 0.005)], gilt, sides=10 if display else 6,
                  transform=transform @ Matrix.Translation((x, y, 0)))

            for turn in (-1, 1):
                sweep = [(0.284, 0.03), (0.255, 0.15), (0.224, 0.27), (0.192, 0.29),
                         (0.166, 0.20), (0.154, 0.07), (0.168, 0.02), (0.177, 0.14), (0.164, 0.19)]
                if not display:
                    sweep = sweep[:6:2] + [sweep[5]]
                path = [polar(r, angle + turn * offset, side * (0.041 + 0.006 * sin(i * pi / len(sweep))))
                        for i, (r, offset) in enumerate(sweep)]
                wire = [0.0057 - 0.0033 * i / (len(path) - 1) for i in range(len(path))]
                tube(atlas, "Scrolled bronze filigree", path, wire, gilt, sides=6 if display else 4,
                     transform=transform)

            tooth = [polar(r, angle + k, side * d) for r, k, d in
                     ((0.144, 0, 0.029), (0.115, 0, 0.048), (0.094, 0, 0.067), (0.083, 0, 0.076))]
            tube(atlas, "Claw cradling the crystal", tooth, [0.009, 0.008, 0.005, 0.0028], dark,
                 sides=6, transform=transform)

    # The top bail is open in a front view and welded visually into the upper boss.
    bail = [(0.043 * cos(a), 0.352 + 0.045 * sin(a), 0.002 * cos(2 * a))
            for a in (TAU * i / (36 if display else 16) for i in range(36 if display else 16))]
    tube(atlas, "Open suspension bail", bail, 0.011, gilt, sides=8 if display else 5, closed=True, transform=transform)

    crystal_rows = [(-0.093, 0.016, 0.042), (-0.061, 0.071, 0.102), (-0.012, 0.086, 0.113),
                    (0.037, 0.078, 0.109), (0.079, 0.054, 0.083), (0.112, 0.017, 0.048)]
    points = []
    for row, (depth, width, height) in enumerate(crystal_rows):
        for i in range(8):
            angle = TAU * i / 8 + pi / 2 + (row % 2) * 0.094
            points.append((width * cos(angle) + 0.003 * sin(i + row), height * sin(angle), depth + 0.0035 * sin(i * 2)))
    faces = [tuple(reversed(range(8)))]
    for row in range(len(crystal_rows) - 1):
        for i in range(8):
            a, b, c, d = row * 8 + i, row * 8 + (i + 1) % 8, (row + 1) * 8 + (i + 1) % 8, (row + 1) * 8 + i
            faces.extend(((a, b, c), (a, c, d)))
    faces.append(tuple(range(8 * (len(crystal_rows) - 1), 8 * len(crystal_rows))))

    def crystal_chart(polygon, _vertex, point):
        x, y, z = point
        # The cold front and warmer buried facets have independent image detail.
        warm = sum(points[index][1] for index in polygon.vertices) / len(polygon.vertices) < -0.065
        surface = "ember_crystal" if display and warm else "crystal"
        u = 0.5 + (x * 0.72 + z * 0.50) / 0.23
        v = 0.5 + (y * 0.73 - z * 0.30) / 0.24
        return surface, u, v

    mesh(atlas, "Double terminated abyssal crystal", points, faces, "crystal",
         chart=crystal_chart, transform=transform)


def chipped_slab(atlas, name, rng, z, height, width, depth, corner, surface, *, center=(0, 0), rough=0.012, turn=0):
    x, y = width / 2, depth / 2
    outline = [(-x + corner, -y), (x - corner, -y), (x, -y + corner), (x, y - corner),
               (x - corner, y), (-x + corner, y), (-x, y - corner), (-x, -y + corner)]
    chipped = []
    for index, (ax, ay) in enumerate(outline):
        bx, by = outline[(index + 1) % len(outline)]
        chipped.append((ax, ay))
        if rough:
            t = rng.uniform(0.31, 0.68)
            inset = rng.uniform(0.0, rough)
            distance = sqrt((bx - ax) ** 2 + (by - ay) ** 2)
            chipped.append((ax + (bx - ax) * t - (by - ay) * inset / distance,
                            ay + (by - ay) * t + (bx - ax) * inset / distance))
    inset = min(0.15, height * 0.47 / min(width, depth))
    transform = Matrix.Translation((*center, 0)) @ Matrix.Rotation(turn, 4, "Z")
    extrusion(atlas, name, chipped, [(z, 1 - inset), (z + height * 0.24, 1),
                                    (z + height * 0.73, 1), (z + height, 1 - inset * 1.20)], surface,
              transform=transform)


def arch_points(radius, foot, peak, steps=5):
    """Sample two intersecting circular arcs and their vertical jambs."""
    rise = min(peak - foot - 0.025, radius * sqrt(3))
    spring = peak - rise
    right = [(radius * (2 * cos(pi * i / (3 * steps)) - 1),
              spring + rise * sin(pi * i / (3 * steps)) / sin(pi / 3)) for i in range(steps + 1)]
    return [(-radius, foot), *[(-x, z) for x, z in right[:-1]], right[-1], *reversed(right[:-1]), (radius, foot)]


def stone_arch(atlas, location, angle, radius, foot=0.33, peak=0.661):
    # Local XY is the face and local Z points out from the pedestal.
    transform = (Matrix.Translation(Vector((*location, 0))) @ Matrix.Rotation(angle, 4, "Z")
                 @ Matrix.Rotation(pi / 2, 4, "X"))
    steps = 5 if radius > 0.10 else 3
    outline = arch_points(radius, foot, peak, steps)
    extrusion(atlas, "Recessed shadow inside lancet", outline, [(0.002, 0.98), (0.006, 1)], "char", transform=transform)
    tube(atlas, "Carved outer archivolt", [(x, z, 0.021) for x, z in outline], 0.015, "basalt", sides=5,
         transform=transform, closed=True, smooth=False)
    inner = arch_points(radius * 0.79, foot + 0.018, peak - 0.025, steps)
    tube(atlas, "Chamfered inner archivolt", [(x, z, 0.017) for x, z in inner], 0.0053, "stone_edge", sides=5,
         transform=transform, closed=True)
    tube(atlas, "Pierced central Gothic tracery", [(0, foot + 0.022, 0.011), (0, peak - 0.044, 0.013)], 0.0065,
         "stone_edge", sides=5, transform=transform)
    if radius > 0.10:
        for side in (-1, 1):
            path = [(x + side * radius * 0.31, z, 0.011)
                    for x, z in arch_points(radius * 0.29, foot + 0.024, peak - 0.106, 3)]
            tube(atlas, "Cusp of a divided lancet", path, 0.0048, "basalt", sides=4,
                 transform=transform, closed=True, smooth=False)


def candle(atlas, x, y, base, height, rng):
    transform = Matrix.Translation((x, y, base))
    cup = [(0, 0.035), (0.006, 0.044), (0.013, 0.045), (0.018, 0.029), (0.026, 0.024),
           (0.035, 0.034), (0.039, 0.048), (0.053, 0.049), (0.055, 0.044), (0.048, 0.031), (0.039, 0.025)]
    lathe(atlas, "Fluted black-iron candlestick cup", cup, "iron", sides=16, flutes=8, transform=transform)
    wax = []
    for row, (z, radius) in enumerate(((0.047, 0.028), (0.069, 0.030), (height - 0.012, 0.027),
                                       (height, 0.028), (height + 0.003, 0.019), (height - 0.009, 0.010))):
        wax.append([(radius * cos(i * TAU / 12) + z * 0.04, radius * sin(i * TAU / 12),
                     z + (0.0037 if row >= 2 else 0.0011) * sin(i * 1.89 + row * 0.6)) for i in range(12)])
    profiles(atlas, "Melted tallow candle with collapsed lip", wax, "wax", transform=transform, smooth=True)
    for i in range(4):
        a = i * TAU / 4 + rng.uniform(0.0, 0.9)
        run = rng.uniform(0.029, height * 0.56)
        levels = (height - 0.004, height - 0.014, height - run + 0.006, height - run)
        path = [((0.028 + 0.001 * step) * cos(a + 0.04 * step) + 0.04 * z,
                 (0.028 + 0.001 * step) * sin(a + 0.04 * step), z) for step, z in enumerate(levels)]
        tube(atlas, "Solidified wax run", path, [0.0032, 0.0054, 0.0044, 0.0020], "wax", sides=5, transform=transform)
    tube(atlas, "Carbon wick", [(0.005, 0, height - 0.012), (0.009, 0, height + 0.013)], 0.0021, "char",
         sides=5, transform=transform)
    flame = [[(0.010 + lean + r * cos(i * TAU / 8), r * sin(i * TAU / 8), height + z)
              for i in range(8)] for z, r, lean in ((0.006, 0.001, 0), (0.015, 0.0062, 0), (0.026, 0.0045, 0.002),
                                                    (0.038, 0.0011, 0.005), (0.040, 0.0003, 0.006))]
    profiles(atlas, "Small warm flame", flame, "flame", transform=transform, smooth=True)


def greatsword(atlas):
    # Fix the blade center on the hotspot, then cant the sword as a single piece.
    pivot = Vector((0.10, 0, 1.10))
    tilt = (Matrix.Translation(pivot) @ Matrix.Rotation(pi / 18, 4, "Y")
            @ Matrix.Diagonal((1, 1, 0.922, 1)) @ Matrix.Translation(-pivot))
    transform = tilt @ Matrix.Translation((0.10, 0.0, 0.0))
    blade = []
    # Explicit edge notches with an asymmetric pitch. Depth stays constant in the
    # fuller, which sits inside the shoulders of the diamond section on both faces.
    stations = [(0.835, 0.019, 0.013), (0.900, 0.048, 0.021), (0.980, 0.066, 0.021),
                (1.015, 0.067, 0.022), (1.020, 0.050, 0.022), (1.040, 0.069, 0.022),
                (1.118, 0.073, 0.024), (1.190, 0.077, 0.024), (1.265, 0.081, 0.025),
                (1.280, 0.081, 0.025), (1.287, 0.062, 0.025), (1.308, 0.082, 0.025),
                (1.382, 0.087, 0.027), (1.457, 0.093, 0.027), (1.470, 0.074, 0.027),
                (1.493, 0.094, 0.027), (1.558, 0.095, 0.029), (1.604, 0.093, 0.029),
                (1.650, 0.075, 0.027), (1.684, 0.068, 0.027)]
    for row, (z, edge, depth) in enumerate(stations):
        right = edge + (0.013 if row in (4, 10) else 0.0) - (0.013 if row in (6, 13) else 0)
        shoulder = min(0.042, edge * 0.68)
        fuller = shoulder * 0.56
        blade.append([(-edge, 0, z), (-shoulder, -depth, z), (-fuller, -depth * 0.49, z),
                      (fuller, -depth * 0.49, z), (shoulder, -depth, z), (right, 0, z),
                      (shoulder, depth, z), (fuller, depth * 0.49, z), (-fuller, depth * 0.49, z),
                      (-shoulder, depth, z)])

    def blade_chart(polygon, vertex, point):
        x, _, z = point
        column = vertex % 10
        face_columns = {value % 10 for value in polygon.vertices}
        v = (z - stations[0][0]) / (stations[-1][0] - stations[0][0])
        if face_columns in ({2, 3}, {7, 8}):
            return "fuller", 0.08 if column in (2, 7) else 0.92, v
        return "steel", 0.5 + x * 4.8, v

    profiles(atlas, "Notched diamond blade with recessed fullers", blade, "steel", transform=transform, chart=blade_chart)

    face = transform @ Matrix.Rotation(pi / 2, 4, "X")
    for side in (-1, 1):
        outline = [(side * x, z) for x, z in
                   ((0.019, 1.645), (0.087, 1.628), (0.149, 1.616), (0.210, 1.587), (0.264, 1.581),
                    (0.291, 1.619), (0.268, 1.609), (0.231, 1.643), (0.155, 1.668), (0.083, 1.698), (0.027, 1.720))]
        extrusion(atlas, "Swept hooked and beveled crossguard", outline,
                  [(-0.036, 0.87), (-0.025, 1), (0.025, 1), (0.036, 0.87)], "steel", transform=face)
        for front in (-1, 1):
            tracery = [(side * x, z, front * 0.038) for x, z in
                       ((0.039, 1.684), (0.079, 1.670), (0.125, 1.653), (0.164, 1.645),
                        (0.202, 1.632), (0.225, 1.613), (0.248, 1.602), (0.266, 1.607))]
            tube(atlas, "Brass quillon chasing", tracery, [0.006, 0.006, 0.005, 0.005, 0.004, 0.004, 0.003, 0.002],
                 "bronze", sides=5, transform=face)

    lathe(atlas, "Layered fluted guard collar", [(1.648, 0.046), (1.665, 0.060), (1.685, 0.061),
                                                 (1.698, 0.046), (1.720, 0.044), (1.728, 0.039)],
          "bronze", sides=36, flutes=12, transform=transform)
    lathe(atlas, "Dark tapered leather handle", [(1.708, 0.032), (1.729, 0.036), (1.770, 0.032),
                                                 (1.854, 0.030), (1.914, 0.034), (1.932, 0.036)],
          "leather", sides=20, transform=transform, smooth=True)
    wrap = []
    for step in range(97):
        t = step / 96
        a = TAU * 8 * t
        r = 0.031 + 0.004 * (2 * t - 1) ** 2
        wrap.append((r * cos(a), r * sin(a), 1.730 + t * 0.180))
    tube(atlas, "Spiral leather wrap and raised seams", wrap, 0.0047, "leather", sides=6, transform=transform)
    for z in (1.719, 1.908, 1.928):
        lathe(atlas, "Gilt grip binding", [(z, 0.032), (z + 0.003, 0.040), (z + 0.009, 0.040),
                                         (z + 0.012, 0.033)], "bronze", sides=20, transform=transform)
    lathe(atlas, "Gothic crown pommel", [(1.936, 0.027), (1.949, 0.046), (1.974, 0.054),
                                        (1.992, 0.044), (2.001, 0.027), (2.048, 0.003)],
          "steel", sides=12, flutes=6, transform=transform)
    for j in range(6):
        angle = TAU * j / 6
        path = [(r * cos(angle), r * sin(angle), z) for z, r in ((1.947, 0.035), (1.980, 0.049), (2.016, 0.057))]
        tube(atlas, "Raked gilded pommel spike", path, [0.009, 0.011, 0.0014], "bronze", sides=5, transform=transform)


def floor_flags(atlas, rng):
    for row in range(5):
        for column in range(6):
            if 0 < row < 4 and 0 < column < 5 and (row == 2 or column in (2, 3)):
                continue
            x = (column - 2.5) * 0.431 + (row % 2) * 0.026
            y = (row - 2) * 0.401
            if (row + column * 2) % 5:
                chipped_slab(atlas, "Chipped raised flagstone", rng, 0.073, rng.uniform(0.035, 0.048),
                             rng.uniform(0.389, 0.421), rng.uniform(0.357, 0.389), 0.028, "basalt", center=(x, y))
            else:
                scar = [(-0.069, -0.191), (-0.032, -0.064), (0.013, -0.012), (-0.023, 0.075), (0.064, 0.182)]
                for sign in (-1, 1):
                    edge = [(x + px + sign * 0.005, y + py) for px, py in scar]
                    bound = x + sign * 0.206
                    outline = [(bound, y - 0.174), *edge, (bound, y + 0.169)]
                    extrusion(atlas, "Flagstone broken along a visible fault", outline,
                              [(0.073, 0.95), (0.083, 1), (0.110, 1), (0.118, 0.95)], "basalt")


def build_altar():
    atlas = Atlas("Sanctuary basalt and cursed steel", ALTAR)
    rng = random.Random(141)
    chipped_slab(atlas, "Grounded octagonal sanctuary foundation", rng, 0.0, 0.084, 2.67, 2.045, 0.28, "char")
    floor_flags(atlas, rng)
    tiers = [
        (0.108, 0.056, 1.76, 1.20, 0.21, "basalt"), (0.162, 0.043, 1.65, 1.10, 0.19, "stone_edge"),
        (0.203, 0.036, 1.58, 1.03, 0.17, "char"), (0.236, 0.062, 1.47, 0.94, 0.16, "basalt"),
        (0.294, 0.433, 1.27, 0.76, 0.125, "basalt"),
        (0.698, 0.035, 1.39, 0.85, 0.145, "char"), (0.725, 0.033, 1.49, 0.94, 0.18, "stone_edge"),
        (0.755, 0.053, 1.58, 1.01, 0.185, "basalt"), (0.802, 0.027, 1.62, 1.05, 0.19, "char"),
        (0.826, 0.031, 1.69, 1.10, 0.20, "stone_edge"), (0.849, 0.075, 1.76, 1.17, 0.22, "basalt"),
    ]
    for z, height, width, depth, corner, stone in tiers:
        chipped_slab(atlas, "Octagonal basalt course and cornice", rng, z, height, width, depth, corner, stone, rough=0.019)

    # The main relief sits close to the inner masonry, behind its framing piers.
    for sign in (-1, 1):
        face_angle = 0 if sign == -1 else pi
        for x in (-0.338, 0.0, 0.338):
            stone_arch(atlas, (x, sign * 0.381), face_angle, 0.126)
        for y in (-0.113, 0.113):
            stone_arch(atlas, (sign * 0.636, y), sign * pi / 2, 0.077)
        for side in (-1, 1):
            angle = side * pi / 4 if sign == -1 else pi - side * pi / 4
            stone_arch(atlas, (side * 0.575, sign * 0.320), angle, 0.055, foot=0.372, peak=0.628)

    for y in (-0.406, 0.406):
        for x in (-0.502, -0.170, 0.170, 0.502):
            chipped_slab(atlas, "Stepped engaged pier", rng, 0.309, 0.374, 0.061, 0.074, 0.013, "basalt", center=(x, y), rough=0)
            for z in (0.313, 0.660):
                chipped_slab(atlas, "Chamfered pier impost", rng, z, 0.032, 0.088, 0.092, 0.016,
                             "stone_edge", center=(x, y), rough=0)

    for side in (-1, 1):
        for index in range(11):
            x = (index - 5) * 0.126
            chipped_slab(atlas, "Rough-cut stone cornice dentil", rng, 0.766, 0.035, 0.070, 0.067, 0.012,
                         "stone_edge", center=(x, side * 0.505), rough=0)
        for index in range(5):
            chipped_slab(atlas, "Side cornice dentil", rng, 0.767, 0.034, 0.073, 0.060, 0.011,
                         "stone_edge", center=(side * 0.784, (index - 2) * 0.128), rough=0)

    chipped_slab(atlas, "Fractured black sword socket", rng, 0.911, 0.030, 0.360, 0.209, 0.054,
                 "char", center=(0.075, 0.0), rough=0.022)
    for sign in (-1, 1):
        for x, y, height in ((0.715, -0.306, 0.151 if sign == 1 else 0.117), (0.646, 0.285, 0.196)):
            candle(atlas, sign * x, y, 0.921, height, rng)
    candle(atlas, 0.601, -0.349, 0.919, 0.111, rng)

    ash = []
    for _ in range(160):
        a = rng.random() * TAU
        r = sqrt(rng.random()) * 0.131
        x, y = -0.55 + r * cos(a), -0.15 + r * sin(a) * 0.82
        size = rng.uniform(0.012, 0.040)
        if any((x - px) ** 2 + (y - py) ** 2 < (0.65 * (size + other)) ** 2 for px, py, other in ash):
            continue
        ash.append((x, y, size))
        z = rng.uniform(0.916, 0.921)
        chipped_slab(atlas, "Charcoal and ash around relic", rng, z, rng.uniform(0.010, 0.018),
                     size, size * 0.77, size * 0.15, "char", center=(x, y), rough=0, turn=a)
        if len(ash) == 22:
            break
    placement = (Matrix.Translation((-0.55, -0.15, 0.936)) @ Matrix.Rotation(-0.52, 4, "Z")
                 @ Matrix.Rotation(0.30, 4, "X") @ Matrix.Scale(0.235, 4))
    medallion(atlas, placement, display=False)
    greatsword(atlas)



@contextmanager
def assembly(name, pivot=(0, 0, 0)):
    """Keep each independently animatable part in a single mesh, with a useful local origin."""
    existing = set(bpy.context.scene.objects)
    yield
    parts = [obj for obj in bpy.context.scene.objects if obj not in existing]
    bpy.ops.object.select_all(action="DESELECT")
    for part in parts:
        part.select_set(True)
    root = parts[0]
    bpy.context.view_layer.objects.active = root
    bpy.ops.object.join()
    root.name = root.data.name = name
    root.location = pivot
    root.data.transform(Matrix.Translation(-Vector(pivot)))


def oval_link(atlas, name, center, across, along, wire, surface, segments=20):
    center, across, along = map(Vector, (center, across, along))
    path = [center + across * cos(a) + along * sin(a) for a in (TAU * i / segments for i in range(segments))]
    return tube(atlas, name, path, wire, surface, sides=6, closed=True)


def build_lantern():
    atlas = Atlas("Salt-worn watch lantern", LANTERN)
    bronze, gold, dark = "bronze", "bright_bronze", "black_bronze"
    with assembly("Lantern_Frame"):
        lathe(atlas, "Stepped hexagonal foot", [(0, .084), (.005, .097), (.012, .098), (.018, .089),
              (.025, .084), (.040, .103), (.045, .114), (.055, .114), (.060, .104)], bronze, sides=6)
        lathe(atlas, "Oil reservoir and wick collar", [(.057, .057), (.064, .062), (.071, .061),
              (.085, .036), (.088, .030), (.096, .021), (.100, .021)], dark, sides=32, flutes=8)
        lathe(atlas, "Hexagonal canopy", [(.240, .109), (.247, .117), (.254, .118), (.258, .111),
              (.266, .098), (.281, .086), (.303, .064), (.320, .042), (.328, .040)], bronze, sides=6)
        lathe(atlas, "Finial and vent collar", [(.321, .038), (.331, .040), (.335, .032),
              (.343, .023), (.350, .024), (.355, .016), (.374, .006)], gold, sides=12, flutes=6)

        for i in range(6):
            angle = TAU * i / 6
            corner = Matrix.Rotation(angle, 4, "Z") @ Matrix.Translation((.101, 0, 0))
            lathe(atlas, "Buttressed corner mullion", [(.050, .011), (.065, .012), (.073, .009),
                  (.080, .007), (.210, .006), (.222, .010), (.230, .013), (.246, .012)],
                  bronze, sides=8, transform=corner)
            tube(atlas, "Raised canopy seam", [(.114, 0, .251), (.095, 0, .268), (.066, 0, .304),
                 (.037, 0, .327)], [.004, .0035, .003, .002], gold, transform=Matrix.Rotation(angle, 4, "Z"))
            face = Matrix.Rotation(angle + pi / 6, 4, "Z")
            # Two cusped lancets meet above the open light well in each bay.
            for side in (-1, 1):
                path = [(.087, side * y, z) for y, z in [
                    (.051, .100), (.047, .142), (.042, .175), (.031, .193),
                    (.022, .197), (.020, .192), (.017, .204), (.010, .217), (0, .229)]]
                tube(atlas, "Cusped lancet molding", path, [.0045, .004, .0036, .0036,
                     .0030, .0026, .0030, .0034, .004], gold, transform=face)
            # A lozenge studs the tympanum between arch and cornice.
            tube(atlas, "Crown lozenge", [(.087, 0, .221), (.087, .008, .233),
                 (.087, 0, .244), (.087, -.008, .233)], .0024, gold, closed=True, transform=face)

        oval_link(atlas, "Finial eye", (0, 0, .380), (0, .014, 0), (0, 0, .019), .0045, gold)

    with assembly("Lantern_Handle", (0, 0, .394)):
        oval_link(atlas, "Hammered carry ring", (0, 0, .433), (.050, 0, 0), (0, 0, .043),
                  .006, bronze, segments=52)
        path = [(.050 * cos(a), 0, .433 + .043 * sin(a)) for a in (pi * i / 28 for i in range(4, 25))]
        tube(atlas, "Polished ring grip", path, .0072, gold, sides=10)

    with assembly("Lantern_Flame", (0, 0, .099)):
        # Twisting offsets keep the tapered tongue legible in profile and in rotation.
        rings = [(.097, .007, 0), (.105, .017, 0), (.119, .022, -.002), (.136, .020, -.005),
                 (.154, .013, -.003), (.173, .009, .003), (.190, .005, .011), (.209, .0007, .008)]
        rows = [[(offset + radius * cos(a), radius * .83 * sin(a) + offset * .45, z)
                 for a in (TAU * i / 16 for i in range(16))] for z, radius, offset in rings]
        profiles(atlas, "Tidal wick flame", rows, "tide_flame", smooth=True)


def build_staff():
    atlas = Atlas("Thurible iron and hammered bronze", CENSER)
    bronze, gold = "bronze", "bright_bronze"
    shoulder_z = 1.39
    center_x, center_z = .195, 1.365
    with assembly("Staff_Crook"):
        lathe(atlas, "Forged shaft", [(0, .009), (.018, .014), (.11, .017), (.14, .014),
              (.84, .016), (1.14, .019), (1.33, .019), (1.39, .024)], "iron", sides=24, flutes=8)
        for z, radius in [(.026, .016), (.098, .018), (.71, .020), (.910, .023),
                          (1.19, .023), (1.32, .026), (1.37, .029)]:
            lathe(atlas, "Turned staff collar", [(z, radius * .82), (z + .004, radius),
                  (z + .01, radius), (z + .012, radius * .89), (z + .02, radius * .81)],
                  gold, sides=24, flutes=8)
        lathe(atlas, "Leather grip", [(.720, .017), (.730, .018), (.912, .020)], "leather", sides=20)
        turns = [TAU * 9 * i / 240 for i in range(241)]
        path = [((.018 + .002 * i / 240) * cos(a), (.018 + .002 * i / 240) * sin(a), .729 + .181 * i / 240)
                for i, a in enumerate(turns)]
        tube(atlas, "Spiral grip binding", path, .0025, bronze)

        # A swept crozier grows out of the ferrule and tapers around the suspension eye.
        curve = bpy.data.curves.new("Crozier pattern", "CURVE")
        spline = curve.splines.new("BEZIER")
        outline = [(0, shoulder_z, .023), (-.014, 1.49, .022), (-.021, 1.58, .021),
                   (.017, 1.684, .020), (.095, 1.737, .018), (.118, 1.756, .014),
                   (.155, 1.720, .014), (.204, 1.683, .013), (.221, 1.641, .011),
                   (.211, 1.614, .010), (center_x, 1.606, .008)]
        spline.bezier_points.add(len(outline) - 1)
        for point, (x, z, _) in zip(spline.bezier_points, outline):
            point.co = (x, 0, z)
            point.handle_left_type = point.handle_right_type = "AUTO"
        path, widths = [], []
        for i, (p, q) in enumerate(zip(spline.bezier_points, list(spline.bezier_points)[1:])):
            path.extend(interpolate_bezier(p.co, p.handle_right, q.handle_left, q.co, 8)[:-1])
            widths.extend(outline[i][2] + (outline[i + 1][2] - outline[i][2]) * j / 7 for j in range(7))
        path.append(spline.bezier_points[-1].co.copy())
        widths.append(outline[-1][2])
        tube(atlas, "Cast crook", path, widths, bronze, sides=12, guide_axis=Vector((0, 1, 0)))
        for sign in (-1, 1):
            tube(atlas, "Raised crook rib", [(p.x, sign * r * .91, p.z) for p, r in zip(path, widths)],
                 [r * .20 for r in widths], gold, sides=6)
        bpy.data.curves.remove(curve)
        oval_link(atlas, "Hook eye", (center_x, 0, 1.600), (.012, 0, 0), (0, 0, .015), .0045, gold)
        for sign in (-1, 1):
            path = [(-.004, sign * .012, 1.410), (-.035, sign * .020, 1.473),
                    (-.066, sign * .014, 1.505), (-.076, sign * .010, 1.550),
                    (-.070, sign * .004, 1.566)]
            tube(atlas, "Acanthus spur", path, [.013, .011, .013, .006, .001], bronze, sides=8)

    with assembly("Censer_Chains", (center_x, 0, 1.588)):
        for strand in range(3):
            a = TAU * strand / 3 + pi / 6
            direction = Vector((cos(a), sin(a), 0))
            top = Vector((center_x, 0, 1.588)) + .003 * direction
            base = Vector((center_x, 0, center_z + .045)) + .062 * direction
            step = (base - top) / 14
            tangent = Vector((-sin(a), cos(a), 0))
            for link in range(15):
                across = tangent if link % 2 else step.normalized().cross(tangent)
                oval_link(atlas, "Interlocking chain", top + link * step, .0054 * across,
                          .60 * step, .0017, gold, segments=14)

    offset = Matrix.Translation((center_x, 0, center_z))
    with assembly("Censer_Bowl", (center_x, 0, center_z)):
        lathe(atlas, "Ash cup and pendant knop", [(-.111, .003), (-.102, .012), (-.095, .014),
              (-.092, .010), (-.083, .018), (-.076, .037), (-.063, .056), (-.044, .070),
              (-.039, .070), (-.039, .062), (-.048, .058)], bronze, sides=40, flutes=10, transform=offset)
        lathe(atlas, "Pierced lid collar", [(.054, .060), (.058, .064), (.064, .059), (.069, .051),
              (.071, .046), (.067, .045), (.060, .054)], gold, sides=40, closed=True, transform=offset)
        lathe(atlas, "Thurible finial", [(.081, .022), (.086, .025), (.092, .017),
              (.097, .012), (.100, .013), (.113, .003)], bronze, sides=20, transform=offset)
        for i in range(10):
            for sign in (-1, 1):
                path = []
                for j in range(21):
                    t = j / 20
                    angle = TAU * i / 10 + sign * .32 * sin(pi * t)
                    z = -.046 + .132 * t
                    r = .080 * sqrt(max(.02, 1 - (z / .090) ** 2))
                    path.append((r * cos(angle), r * sin(angle), z))
                tube(atlas, "Pierced ogee lattice", path, .0034, bronze, sides=6, transform=offset)
        for z, radius in [(-.040, .071), (.002, .080)]:
            oval_link(atlas, "Beaded belt", (center_x, 0, center_z + z), (radius, 0, 0),
                      (0, radius, 0), .0034, gold, segments=64)
        for i in range(3):
            a = TAU * i / 3 + pi / 6
            oval_link(atlas, "Chain lug", (center_x + .063 * cos(a), .063 * sin(a), center_z + .049),
                      (-.008 * sin(a), .008 * cos(a), 0), (0, 0, .010), .003, bronze)

    with assembly("Censer_Embers", (center_x, 0, center_z)):
        for i, (x, y, z, radius) in enumerate([(-.016, .011, -.015, .034), (.018, -.008, -.024, .030),
                                               (.006, -.019, .001, .023)]):
            rows = []
            for j, (height, width) in enumerate([(-.72, .48), (-.34, 1), (.35, .91), (.77, .47)]):
                row = []
                for k in range(9):
                    a = TAU * (k + .33 * j) / 9 + i
                    r = radius * width * (1 + .12 * sin(k * 5 + j))
                    row.append((x + r * cos(a), y + r * sin(a), z + radius * height))
                rows.append(row)
            profiles(atlas, "Banked coal", rows, "coal", transform=offset)


def bounds():
    bpy.context.view_layer.update()
    points = [obj.matrix_world @ vertex.co for obj in bpy.context.scene.objects if obj.type == "MESH" for vertex in obj.data.vertices]
    return Vector([min(point[i] for point in points) for i in range(3)]), Vector([max(point[i] for point in points) for i in range(3)])


def remap_medallion(obj, atlas):
    """Back charts run right-to-left in object space, so viewed text is upright."""
    data = obj.data
    uv = data.uv_layers.active.uv
    for polygon in data.polygons:
        side = polygon.normal.z
        for loop in polygon.loop_indices:
            x, y, _ = data.vertices[data.loops[loop].vertex_index].co
            surface = "v3_back" if side < -.75 else "v3_face" if side > .75 else "v3_bronze"
            uv[loop].vector = atlas.uv(surface, .5 + (-x if side < 0 else x) / .70, .5 + y / .70)


def build_medallion():
    """Solid aged bronze, interlaced Gothic hexagram, powder ash and cut keyhole."""
    atlas = Atlas("V3 ash medallion • 拾叁 • incised bronze", RELIC_V3)
    # Build in local XY, with +Z facing the player; turn to glTF +Z at the end.
    body = lathe(atlas, "Solid weathered bronze medallion", [(-.027, .313), (-.024, .330),
                 (.020, .330), (.028, .313)], "v3_bronze", sides=128)
    keyhole = [(.075 * cos(a), .085 + .075 * sin(a))
               for a in (-1.20 + (pi + 2.40) * i / 48 for i in range(49))]
    keyhole += [(-.041, -.173), (.041, -.173)]
    cutter = extrusion(atlas, "Temporary keyhole recess cutter", keyhole,
                       [(-.080, 1), (.006, 1)], "v3_dark")
    modifier = body.modifiers.new("Real recessed keyhole — not a black decal", "BOOLEAN")
    modifier.operation, modifier.solver, modifier.object = "DIFFERENCE", "EXACT", cutter
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.data.objects.remove(cutter, do_unlink=True)
    remap_medallion(body, atlas)

    # Separate front powder bed and two raised rims match the anchor's silhouette.
    lathe(atlas, "Rough nonmetallic ash bed", [(.0281, .300), (.030, .300)],
          "v3_ash", sides=128)
    for radius, wire, depth in ((.320, .008, .029), (.302, .0044, .035),
                                 (.322, .004, -.026)):
        tube(atlas, "Double raised worn copper rim",
             [(radius * cos(i * TAU / 128), radius * sin(i * TAU / 128), depth)
              for i in range(128)], wire, "v3_gold", sides=8, closed=True)

    def relief(name, path, width=.0085, depth=.043):
        # Flat flanks and a high ridge, instead of round wire filigree.
        rows = []
        for i, (x, y) in enumerate(path):
            a = Vector(path[max(0, i - 1)])
            b = Vector(path[min(len(path) - 1, i + 1)])
            direction = (b - a).normalized()
            normal = Vector((-direction.y, direction.x))
            foot = .0275 - (depth - .040) * .14
            rows.append([(x + normal.x * offset, y + normal.y * offset, z)
                         for offset, z in ((-width, foot), (-width, depth - .003), (0, depth + .007),
                                           (width, depth - .003), (width, foot))])
        profiles(atlas, name, rows, "v3_gold")

    relief("Upright triangular six-point Gothic emblem",
           [(0, .277), (-.205, -.153), (.205, -.153), (0, .277)], .010, .047)
    relief("Inverted interlaced triangular emblem",
           [(0, -.277), (-.205, .170), (0, .036), (.205, .170), (0, -.277)], .010, .052)
    for sign in (-1, 1):
        path = [(sign * x, y) for x, y in ((.197, .163), (.174, .066), (.176, -.043),
                                          (.215, -.174), (.120, -.126), (.066, -.082),
                                          (0, -.026))]
        relief("Swept pointed-arch side tracery", path, .006, .046)
        relief("Gothic central lancet", [(0, .232), (sign * .058, .120),
                                         (sign * .072, .018), (sign * .047, -.048),
                                         (0, -.091)], .0053, .049)
    relief("Central vertical liturgical cross", [(0, -.250), (0, -.102), (0, .035), (0, .224)], .0046, .054)
    relief("Cross arm", [(-.047, .147), (0, .154), (.047, .147)], .0043, .054)

    # Real shallow granules catch light around and under the copper relief.
    rng = random.Random(1303)
    points, faces, occupied = [], [], {}
    for _ in range(1150):
        angle, r = rng.random() * TAU, .295 * sqrt(rng.random())
        x, y = r * cos(angle), r * sin(angle)
        radius = rng.uniform(.0014, .0039)
        cell = (int(x / .008), int(y / .008))
        neighbours = [grain for dx in (-1, 0, 1) for dy in (-1, 0, 1)
                      for grain in occupied.get((cell[0] + dx, cell[1] + dy), [])]
        if any((x - px) ** 2 + (y - py) ** 2 < (radius + pr + .0003) ** 2
               for px, py, pr in neighbours):
            continue
        occupied.setdefault(cell, []).append((x, y, radius))
        base = len(points)
        points.extend([(x + radius * cos(a), y + radius * sin(a), .029)
                       for a in (0, TAU / 3, 2 * TAU / 3)])
        points.append((x + .0004, y, .0302 + radius * rng.uniform(.5, 1.2)))
        faces.extend(tuple(base + j for j in tri) for tri in ((0, 2, 1), (0, 1, 3), (1, 2, 3), (2, 0, 3)))
    mesh(atlas, "Loose uncemented pale incense ash granules", points, faces, "v3_ash")
    # A little powder stays in the bottom of the keyhole recess, behind the lip.
    extrusion(atlas, "Ash residue inside recessed keyhole", [(-.033, -.172), (.033, -.172),
               (.030, -.161), (-.030, -.164)], [(.005, 1), (.003, .96)], "v3_ash")
    for i in range(4):
        center = (0 if i % 2 == 0 else .011, .354 + i * .044, .002 + .016 * (i % 2))
        oval_link(atlas, "Bronze suspension bail" if i == 0 else "Short interlocking bronze chain",
                  center, (.037 if i == 0 else .022, 0, 0),
                  (0, .039 if i == 0 else .033, 0) if i % 2 == 0 else (0, 0, .033),
                  .0075 if i == 0 else .006, "v3_bronze", segments=40)
    transform = Matrix.Rotation(pi / 2, 4, "X")
    for obj in bpy.context.scene.objects:
        obj.data.transform(transform)
    minimum, maximum = bounds()
    center = (minimum + maximum) / 2
    for obj in bpy.context.scene.objects:
        obj.data.transform(Matrix.Translation(-center))


def build_rune_sword():
    """Only the reference sword: no altar, candles, socket, stone or floor."""
    atlas = Atlas("V3 black steel • amber runes • 别拔。——十三", SWORD_V3)
    face = Matrix.Rotation(pi / 2, 4, "X")
    # Width changes at the ricasso and an asymmetric splintered fracture.
    outline = [(-.061, 1.185), (-.061, 1.102), (-.079, 1.038), (-.061, 1.025),
               (-.057, .222), (-.052, .161), (-.039, .182), (-.040, .114),
               (-.027, .137), (-.019, .064), (-.009, .079), (.004, .014),
               (.020, .063), (.017, .099), (.033, .077), (.029, .144),
               (.045, .120), (.040, .177), (.053, .152), (.056, .213),
               (.061, 1.025), (.079, 1.038), (.061, 1.102), (.061, 1.185)]
    blade_rows = [[(x * width, y, depth) for x, y in outline]
                  for depth, width in ((-.014, .76), (-.002, 1), (.002, 1), (.014, .76))]
    def steel_chart(polygon, _vertex, point):
        x, y, _ = point
        return "v3_steel", .5 + x / .17, y / 1.20
    profiles(atlas, "Wide double-edged black steel and jagged broken tip", blade_rows,
             "v3_steel", transform=face, chart=steel_chart)
    # Central inset strips follow the blade instead of floating on a display stand.
    for back in (False, True):
        sign = -1 if back else 1
        chart = "v3_warning" if back else "v3_runes"
        strip_outline = [(-.0205, .215), (-.0205, 1.151), (.0205, 1.151),
                         (.0205, .215), (0, .163)]
        def fuller_chart(polygon, _vertex, point, back=back, chart=chart):
            x, y, _ = point
            return chart, .5 + (-x if back else x) / .045, (y - .157) / 1.01
        # Direct mesh construction allows an independent correctly oriented rear UV.
        sections = [(sign * .0141, 1), (sign * .0155, .98)]
        rows = [[(x * scale, y, z) for x, y in strip_outline] for z, scale in sections]
        profiles(atlas, "Rear incised warning 别拔。——十三" if back else "Front amber emissive rune fuller",
                 rows, chart, chart=fuller_chart, transform=face)
    # Two raised Gothic ears flank the ricasso, just below the guard.
    for sign in (-1, 1):
        ear = [(sign * (x + .0012), y) for x, y in ((.035, 1.173), (.061, 1.176), (.062, 1.099),
                (.079, 1.038), (.052, 1.049), (.034, 1.111))]
        extrusion(atlas, "Pointed Gothic ricasso shoulder", ear,
                  [(-.016, .92), (-.018, 1), (.018, 1), (.022, .88)], "v3_edge", transform=face)
        guard = [(sign * x, y) for x, y in ((.008, 1.214), (.075, 1.204), (.150, 1.197),
                 (.206, 1.207), (.216, 1.218), (.222, 1.174), (.208, 1.177),
                 (.155, 1.184), (.075, 1.185), (.008, 1.169))]
        extrusion(atlas, "Slightly down-curved dark iron crossguard with upturned quillon", guard,
                  [(-.017, .88), (-.023, 1), (.023, 1), (.029, .88)], "v3_steel", transform=face)
    extrusion(atlas, "Faceted guard center diamond", [(0, 1.156), (-.028, 1.188),
               (0, 1.225), (.028, 1.188)], [(-.029, .75), (0, 1), (.034, .65)], "v3_edge", transform=face)

    lathe(atlas, "Slender two-handed dark brown leather grip", [(1.208, .026), (1.220, .026),
                 (1.360, .0215), (1.488, .023), (1.513, .024)], "v3_leather", sides=24, smooth=True)
    path = []
    for step in range(369):
        t = step / 368
        a = TAU * 23 * t
        r = .022 + .003 * abs(2 * t - 1)
        path.append((r * cos(a), r * sin(a), 1.220 + .284 * t))
    tube(atlas, "Tightly wrapped leather cord and worn seams", path, .0022, "v3_leather", sides=6)
    for z in (1.215, 1.358, 1.501):
        lathe(atlas, "Dark steel grip binding collar", [(z, .025), (z + .003, .028),
                  (z + .010, .028), (z + .013, .024)], "v3_edge", sides=32)
    pommel = [(0, 1.635), (-.044, 1.600), (-.027, 1.571), (-.022, 1.511),
              (.022, 1.511), (.027, 1.571), (.044, 1.600)]
    extrusion(atlas, "Gothic diamond black steel pommel", pommel,
              [(-.017, .78), (0, 1), (.020, .78)], "v3_steel", transform=face)
    for side in (-1, 1):
        tube(atlas, "Pommel inset lancet engraving", [(x, z, side * .018) for x, z in
             ((-.020, 1.535), (-.022, 1.574), (0, 1.613), (.022, 1.574), (.020, 1.535))],
             .0022, "v3_edge", sides=5, transform=face)
    # Grounded and vertical; the existing inspector recenters the bounds itself.
    minimum, _ = bounds()
    for obj in bpy.context.scene.objects:
        obj.data.transform(Matrix.Translation((0, 0, -minimum.z)))


def export_model(output, build, *, web=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    build()
    minimum, maximum = bounds()
    triangles = 0
    for obj in bpy.context.scene.objects:
        obj.data.calc_loop_triangles()
        triangles += len(obj.data.loop_triangles)
    centered_relic = output.stem == "ash_medallion"
    correct_pivot = (minimum + maximum).length < 0.002 if centered_relic else abs(minimum.z) < 0.002
    if not 0 < triangles < 30_000 or not correct_pivot:
        raise RuntimeError(f"{output.name}: invalid triangle budget or pivot: {triangles}, {minimum}, {maximum}")
    compression = dict(export_draco_mesh_compression_enable=True,
                       export_draco_mesh_compression_level=6,
                       export_draco_position_quantization=16,
                       export_draco_texcoord_quantization=14,
                       export_image_format="WEBP", export_image_quality=95) if web else {}
    bpy.ops.export_scene.gltf(filepath=str(output), export_format="GLB", export_animations=False,
                              export_tangents=True, **compression)
    print(f"{output.name}: {triangles:,} triangles, bounds {tuple(minimum)} to {tuple(maximum)}")


def verify_relic(output, directory):
    """Read the delivered Draco/WebP GLB back, then render the actual shipped data."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(output))
    parts = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    minimum, maximum = bounds()
    center = (minimum + maximum) / 2
    triangles = sum(len(obj.data.loop_triangles) for obj in parts)
    report = {"model": str(output), "blender": bpy.app.version_string,
              "triangles": triangles, "bytes": output.stat().st_size,
              "dimensions_m": list(maximum - minimum), "meshes": len(parts),
              "font": "/System/Library/Fonts/Supplemental/Songti.ttc",
              "clue": "拾叁 / XIII" if output.stem == "ash_medallion" else "别拔。——十三"}
    assert 0 < triangles < 30000
    assert all(obj.data.uv_layers for obj in parts)
    assert all(not obj.data.validate() for obj in parts)
    # Triangle/UV/winding checks do not mistake intentionally loose ash grains
    # and interlocked chain rings for missing connected geometry.
    issues = []
    for obj in parts:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        # The importer splits vertices at UV seams; weld only the audit copy.
        bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-7)
        bad = [face for face in bm.faces if face.calc_area() < 1e-12]
        nonmanifold = [edge for edge in bm.edges if not edge.is_manifold]
        if bad or nonmanifold:
            issues.append({"mesh": obj.name, "zero_area": len(bad), "open_edges": len(nonmanifold)})
        bm.free()
    report["topology_issues"] = issues
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 40
    scene.cycles.use_denoising = True
    scene.cycles.seed = 13
    scene.render.resolution_x = 1100 if output.stem == "ash_medallion" else 850
    scene.render.resolution_y = 1100 if output.stem == "ash_medallion" else 1500
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.world = bpy.data.worlds.new("Neutral charcoal studio")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (.045, .047, .044, 1)
    scene.world.node_tree.nodes["Background"].inputs["Strength"].default_value = .35
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    camera_data = bpy.data.cameras.new("Readback verification camera")
    camera = bpy.data.objects.new("Readback verification camera", camera_data)
    bpy.context.collection.objects.link(camera)
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = (maximum.z - minimum.z) * 1.17
    scene.camera = camera
    lights = []
    height = maximum.z - minimum.z
    for name, x, y, z, energy, size, color in (
        ("Warm broad key", -.8, -1.1, .9, 160, 1.2, (1, .88, .70)),
        ("Cool strip fill", .7, -.7, .1, 110, .9, (.69, .83, 1)),
        ("High rim", .3, .5, .8, 140, .8, (1, .95, .81))):
        data = bpy.data.lights.new(name, "AREA")
        data.energy = energy * height ** 2
        data.shape, data.size, data.color = "DISK", size * height, color
        light = bpy.data.objects.new(name, data)
        bpy.context.collection.objects.link(light)
        light.location = center + Vector((x, y, z)) * height
        light.rotation_euler = (center - light.location).to_track_quat("-Z", "Y").to_euler()
        lights.append(light)
    report["renders"] = []
    for back in (False, True):
        sign = 1 if back else -1
        camera.location = center + Vector((0, sign * 3 * height, 0))
        camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
        # Mirror the studio positions, never the model or its glyphs.
        if back:
            for light in lights:
                light.location.y = 2 * center.y - light.location.y
                light.rotation_euler = (center - light.location).to_track_quat("-Z", "Y").to_euler()
        filename = directory / f"{output.stem}_{'back' if back else 'front'}.png"
        scene.render.filepath = str(filename)
        bpy.ops.render.render(write_still=True)
        report["renders"].append(str(filename))
    (directory / f"{output.stem}_report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False))
    print("RESULT " + json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--chapter-relics", action="store_true", help="Write the web-ready lantern and staff only")
    parser.add_argument("--verify", type=Path, help="Re-import shipped GLBs and render front/back PNGs here")
    arguments = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    directory = arguments.directory.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    if arguments.chapter_relics:
        export_model(directory / "brass_lantern.glb", build_lantern, web=True)
        export_model(directory / "censer_staff.glb", build_staff, web=True)
    else:
        export_model(directory / "tripo_cursed_sword.glb", build_rune_sword, web=True)
        export_model(directory / "ash_medallion.glb", build_medallion, web=True)
        if arguments.verify:
            arguments.verify.mkdir(parents=True, exist_ok=True)
            for filename in ("ash_medallion.glb", "tripo_cursed_sword.glb"):
                verify_relic(directory / filename, arguments.verify.resolve())
