"""Build original glTF props. Blender +Z becomes glTF +Y, and Blender -Y faces the camera."""

from array import array
from math import cos, pi, sin
from pathlib import Path
import sys

import bmesh
import bpy
from mathutils import Vector, noise


def pbr(name, color, *, metal=0.0, roughness=0.5, emission=None):
    material = bpy.data.materials.new(name)
    if material.node_tree is None:
        material.use_nodes = True
    material.diffuse_color = (*color, 1.0)
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1.0)
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Roughness"].default_value = roughness
    if emission:
        shader.inputs["Emission Color"].default_value = (*color, 1.0)
        shader.inputs["Emission Strength"].default_value = emission
    return material


def basalt_material():
    stone = pbr("Fine-grained sanctuary basalt", (0.044, 0.048, 0.055), roughness=0.91)
    size = 256
    image = bpy.data.images.new("Basalt base color", width=size, height=size, alpha=False)
    pixels = array("f")
    for y in range(size):
        for x in range(size):
            point = Vector((x / size * 6, y / size * 6, 0.73))
            grain = noise.fractal(point, 0.9, 2.1, 4)
            vein = max(0.0, 1 - abs(sin(point.x * 5 + point.y * 3 + grain * 7)) * 5)
            shade = 0.25 + 0.075 * grain + 0.034 * vein
            pixels.extend((shade * 0.92, shade * 0.99, shade * 1.06, 1.0))
    image.pixels.foreach_set(pixels)
    image.update()
    image.pack()
    nodes = stone.node_tree.nodes
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = image
    stone.node_tree.links.new(texture.outputs["Color"], nodes.get("Principled BSDF").inputs["Base Color"])
    return stone


def assign(obj, material):
    obj.data.materials.append(material)
    return obj


def bevel(obj, width, segments=2):
    rounded = obj.modifiers.new("Edge chamfers", "BEVEL")
    rounded.width = width
    rounded.segments = segments
    rounded.angle_limit = 0.30
    rounded.harden_normals = True
    normals = obj.modifiers.new("Face-weighted normals", "WEIGHTED_NORMAL")
    normals.keep_sharp = True


def box(name, center, dimensions, material, edge=0.01, turn=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=center)
    obj = bpy.context.object
    obj.name = name
    for vertex in obj.data.vertices:
        vertex.co.x *= dimensions[0]
        vertex.co.y *= dimensions[1]
        vertex.co.z *= dimensions[2]
    obj.rotation_euler.z = turn
    if edge:
        bevel(obj, edge)
    return assign(obj, material)


def loft(name, rings, materials, face_materials=None):
    """Connect closed profiles with an equal vertex count."""
    stride = len(rings[0])
    faces = [tuple(reversed(range(stride)))]
    for base in range(0, stride * (len(rings) - 1), stride):
        for index in range(stride):
            first = base + index
            second = base + (index + 1) % stride
            faces.append((first, second, second + stride, first + stride))
    faces.append(tuple(range(stride * (len(rings) - 1), stride * len(rings))))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([point for ring in rings for point in ring], [], faces)
    for material in materials:
        mesh.materials.append(material)
    if face_materials:
        for face in list(mesh.polygons)[1:-1]:
            face.material_index = face_materials[(face.index - 1) % stride]

    editable = bmesh.new()
    editable.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(editable, faces=list(editable.faces))
    editable.to_mesh(mesh)
    editable.free()
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def stroke(name, start, end, width, material):
    direction = Vector(end) - Vector(start)
    center = Vector(start) + direction / 2
    obj = box(name, center, (width, width, direction.length), material, edge=width * 0.22)
    obj.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()
    return obj


def disc(name, center, radius, depth, material, *, upright=True, vertices=48):
    rotation = (pi / 2, 0, 0) if upright else (0, 0, 0)
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=center, rotation=rotation)
    obj = bpy.context.object
    obj.name = name
    bevel(obj, min(depth * 0.22, radius * 0.17), 2)
    return assign(obj, material)


def ring(name, center, radius, thickness, material):
    bpy.ops.mesh.primitive_torus_add(
        major_radius=radius, minor_radius=thickness, major_segments=40, minor_segments=8,
        location=center, rotation=(pi / 2, 0, 0),
    )
    obj = bpy.context.object
    obj.name = name
    for face in obj.data.polygons:
        face.use_smooth = True
    return assign(obj, material)


def build_altar():
    stone = basalt_material()
    shadow = pbr("Obsidian seams", (0.017, 0.023, 0.032), roughness=0.94)
    brass = pbr("Aged reliquary brass", (0.31, 0.15, 0.044), metal=0.76, roughness=0.34)
    steel = pbr("Cold steel bevel", (0.24, 0.29, 0.33), metal=0.89, roughness=0.27)
    blade_core = pbr("Blackened blade fuller", (0.047, 0.059, 0.081), metal=0.83, roughness=0.35)
    leather = pbr("Charred leather wrap", (0.041, 0.020, 0.012), roughness=0.82)
    ember = pbr("Amber rune", (0.95, 0.28, 0.035), roughness=0.43, emission=1.65)

    box("Grounded basalt foundation", (0, 0, 0.057), (2.56, 1.96, 0.114), stone, 0.047)
    for row in range(3):
        for column in range(4):
            if row == 1 and column in (1, 2):
                continue
            x = (column - 1.5) * 0.59
            y = (row - 1) * 0.55
            box("Dressed floor flagstone", (x, y, 0.122), (0.573, 0.530, 0.031), stone, 0.011,
                turn=(column - row) * 0.006)
    tiers = [
        (0.178, 1.48, 0.96, 0.115, stone),
        (0.264, 1.29, 0.82, 0.075, shadow),
        (0.437, 1.17, 0.71, 0.29, stone),
        (0.602, 1.28, 0.78, 0.072, shadow),
        (0.687, 1.45, 0.90, 0.119, stone),
    ]
    for index, (z, width, depth, height, material) in enumerate(tiers):
        box(f"Altar tier {index + 1}", (0, 0, z), (width, depth, height), material, 0.021)
    for x in (-0.37, 0, 0.37):
        box("Recessed face panel", (x, -0.353, 0.44), (0.29, 0.021, 0.194), shadow)
        top = (x, -0.367, 0.525)
        for sign in (-1, 1):
            side = (x + sign * 0.095, -0.367, 0.436)
            stroke("Pointed inlay", top, side, 0.007, brass)
            stroke("Pointed inlay", side, (x + sign * 0.095, -0.367, 0.36), 0.007, brass)
        stroke("Inlay foot", (x - 0.095, -0.367, 0.36), (x + 0.095, -0.367, 0.36), 0.007, brass)
    for x in (-0.55, 0.55):
        box("Corner pier", (x, -0.344, 0.436), (0.093, 0.078, 0.247), stone)
    box("Upper brass seam", (0, -0.396, 0.618), (1.19, 0.015, 0.011), brass, 0.004)
    disc("Ash medallion visible on the altar", (-0.55, -0.17, 0.754), 0.062, 0.018, brass, upright=False)
    disc("Ash medallion glint", (-0.55, -0.17, 0.764), 0.023, 0.007,
         pbr("Cold ash crystal", (0.16, 0.52, 0.78), emission=0.85), upright=False, vertices=8)

    x, y = 0.10, 0.0
    box("Blade socket", (x, y, 0.75), (0.245, 0.127, 0.028), shadow)
    blade = []
    for z, width, depth in ((0.732, 0.039, 0.012), (0.85, 0.069, 0.023), (1.26, 0.075, 0.030), (1.34, 0.057, 0.027)):
        blade.append([(x - width, y, z), (x - width * 0.5, y - depth, z),
                      (x + width * 0.5, y - depth, z), (x + width, y, z),
                      (x + width * 0.5, y + depth, z), (x - width * 0.5, y + depth, z)])
    loft("Six-facet embedded blade", blade, [steel, blade_core], [0, 1, 0, 0, 1, 0])
    stroke("Amber fuller", (x, y - 0.026, 0.91), (x, y - 0.032, 1.27), 0.009, ember)
    for z in (0.965, 1.075, 1.185):
        for sign in (-1, 1):
            stroke("Split rune stroke", (x, y - 0.034, z), (x + sign * 0.023, y - 0.033, z + 0.030), 0.006, ember)
        stroke("Rune crossbar", (x - 0.021, y - 0.034, z - 0.027), (x + 0.021, y - 0.034, z - 0.027), 0.006, ember)
    box("Brass guard collar", (x, y, 1.34), (0.132, 0.081, 0.059), brass, 0.012)
    for sign in (-1, 1):
        tip = (x + sign * 0.224, y, 1.28)
        stroke("Swept brass quillon", (x + sign * 0.041, y, 1.345), tip, 0.046, brass)
        box("Dark quillon cap", tip, (0.048, 0.056, 0.043), blade_core, 0.009)
    disc("Leather grip", (x, y, 1.455), 0.031, 0.185, leather, upright=False, vertices=12)
    for i in range(5):
        disc("Brass grip band", (x, y, 1.387 + i * 0.034), 0.033, 0.008, brass, upright=False, vertices=12)
    disc("Faceted brass pommel", (x, y, 1.58), 0.051, 0.064, brass, upright=False, vertices=8)


def build_medallion():
    bronze = pbr("Gothic patinated bronze", (0.105, 0.065, 0.038), metal=0.68, roughness=0.40)
    gilt = pbr("Worn bronze chasing", (0.34, 0.19, 0.076), metal=0.72, roughness=0.32)
    recess = pbr("Oxidized recess", (0.021, 0.037, 0.044), metal=0.45, roughness=0.62)
    crystal = pbr("Pale blue luminous crystal", (0.23, 0.65, 0.98), metal=0.18, roughness=0.22, emission=1.05)
    facet = pbr("Cold blue crystal facets", (0.095, 0.33, 0.60), metal=0.27, roughness=0.25, emission=0.55)
    z = 0.222
    disc("Bronze medallion body", (0, 0, z), 0.206, 0.040, bronze)
    disc("Recessed patina", (0, -0.022, z), 0.177, 0.014, recess)
    ring("Front rim bead", (0, -0.028, z), 0.195, 0.008, gilt)
    ring("Reverse rim bead", (0, 0.022, z), 0.190, 0.008, gilt)
    ring("Crystal seat", (0, -0.036, z), 0.110, 0.009, gilt)
    disc("Crystal setting", (0, -0.032, z), 0.107, 0.020, bronze)

    for i in range(8):
        angle = pi * i / 4
        direction = Vector((cos(angle), 0, sin(angle)))
        x, _, tip_z = (direction * 0.191) + Vector((0, 0, z))
        disc("Rim rivet", (x, -0.036, tip_z), 0.013, 0.015, gilt, vertices=8)
        rim = (x, -0.033, tip_z)
        for sign in (-1, 1):
            swept = angle + sign * 0.18
            elbow = (0.153 * cos(swept), -0.034, z + 0.153 * sin(swept))
            foot = (0.118 * cos(angle + sign * 0.35), -0.036, z + 0.118 * sin(angle + sign * 0.35))
            stroke("Gothic rim tracery", rim, elbow, 0.006, gilt)
            stroke("Gothic rim tracery", elbow, foot, 0.006, gilt)
        notch = (0.16 * cos(angle), 0.029, z + 0.16 * sin(angle))
        stroke("Reverse radial engraving", (0.076 * cos(angle), 0.029, z + 0.076 * sin(angle)), notch, 0.005, gilt)

    profiles = []
    for y, width, height in ((-0.041, 0.073, 0.096), (-0.065, 0.063, 0.082), (-0.094, 0.027, 0.042)):
        profiles.append([(width * cos(i * pi / 3), y, z + height * sin(i * pi / 3)) for i in range(6)])
    loft("Faceted ash crystal", profiles, [crystal, facet], [0, 1, 0, 1, 0, 1])
    ring("Reverse seal border", (0, 0.026, z), 0.072, 0.005, gilt)
    # A small bottom lobe gives the prop a clean ground contact and keeps its center on X=0.
    disc("Grounded lower gothic lobe", (0, 0, 0.022), 0.022, 0.027, bronze, vertices=16)


def export_model(output, build):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    build()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    triangles = 0
    positions = []
    for obj in bpy.context.scene.objects:
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        mesh.calc_loop_triangles()
        triangles += len(mesh.loop_triangles)
        positions.extend(evaluated.matrix_world @ vertex.co for vertex in mesh.vertices)
        evaluated.to_mesh_clear()
    ground = min(point.z for point in positions)
    if not 0 < triangles < 30_000 or abs(ground) > 0.002:
        raise RuntimeError(f"{output.name}: {triangles} triangles, base z={ground:.5f}")
    bpy.ops.export_scene.gltf(filepath=str(output), export_format="GLB", export_apply=True)
    print(f"{output.name}: {triangles:,} triangles, base z={ground:.5f} m")


if __name__ == "__main__":
    directory = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    export_model(directory / "tripo_cursed_sword.glb", build_altar)
    export_model(directory / "ash_medallion.glb", build_medallion)
