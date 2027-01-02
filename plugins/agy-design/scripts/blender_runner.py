#!/usr/bin/env python3
"""Headless Blender runner for AGY Design (Blender 3.6 - 4.x / 5.x compatible).

Invocation:
  blender --background --factory-startup --python-exit-code 1 \
    --python scripts/blender_runner.py -- \
    --spec .design/boards/hero.scene.json \
    --out-dir .design/assets/3d \
    --out-glb .design/assets/3d/hero.glb \
    --name hero \
    --views hero,front
"""

import argparse
import json
import math
import os
import platform
import sys
import time


def parse_args(argv):
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="AGY Design Blender Runner")
    parser.add_argument("--spec", required=True, help="Path to .scene.json")
    parser.add_argument("--out-dir", required=True, help="Output directory for renders")
    parser.add_argument("--out-glb", required=False, help="Output path for uncompressed .glb")
    parser.add_argument("--name", required=False, help="Base name for renders and .glb (defaults to scene id)")
    parser.add_argument("--views", default="hero", help="Comma-separated views: hero,front,side,top,turntable")
    parser.add_argument("--engine", default="CYCLES", choices=["CYCLES", "EEVEE"], help="Preferred render engine")
    parser.add_argument("--samples", type=int, default=48, help="Render samples")
    return parser.parse_args(argv)


def hex_to_linear_rgba(hex_str):
    s = (hex_str or "#D97757").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) < 6:
        s = "D97757"
    r = int(s[0:2], 16) / 255.0
    g = int(s[2:4], 16) / 255.0
    b = int(s[4:6], 16) / 255.0

    def to_lin(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (to_lin(r), to_lin(g), to_lin(b), 1.0)


def configure_render_engine(bpy, scene, prefer="CYCLES", samples=48):
    enum_ids = {e.identifier for e in scene.render.bl_rna.properties["engine"].enum_items}
    eevee_id = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in enum_ids else "BLENDER_EEVEE"

    if prefer == "EEVEE":
        scene.render.engine = eevee_id
        if hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = samples
        return (eevee_id, "GPU")

    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = True
    try:
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass

    # Avoid first-run Metal kernel compilation exhausting the preview budget
    # on a cold macOS host. A configured GPU is still available on request.
    default_device = "CPU" if platform.system() == "Darwin" else "AUTO"
    if os.environ.get("AGY_CYCLES_DEVICE", default_device).upper() == "CPU":
        scene.cycles.device = "CPU"
        return ("CYCLES", "CPU")
    selected_device = "CPU"
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        priority = ["METAL"] if platform.system() == "Darwin" else ["OPTIX", "CUDA", "HIP", "ONEAPI"]
        for dev_type in priority:
            try:
                prefs.compute_device_type = dev_type
                prefs.get_devices()
                gpu_devices = [d for d in prefs.devices if d.type == dev_type]
                if gpu_devices:
                    for d in prefs.devices:
                        d.use = d.type == dev_type
                    scene.cycles.device = "GPU"
                    selected_device = dev_type
                    break
            except Exception:
                continue
    except Exception:
        selected_device = "CPU"

    if selected_device == "CPU":
        scene.cycles.device = "CPU"
    return ("CYCLES", selected_device)


def create_material(bpy, name, color_hex, metalness=0.1, roughness=0.4):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba(color_hex)
        if "Metallic" in bsdf.inputs:
            bsdf.inputs["Metallic"].default_value = float(metalness)
        if "Roughness" in bsdf.inputs:
            bsdf.inputs["Roughness"].default_value = float(roughness)
        if "Coat Weight" in bsdf.inputs:
            bsdf.inputs["Coat Weight"].default_value = 0.15
        elif "Clearcoat" in bsdf.inputs:
            bsdf.inputs["Clearcoat"].default_value = 0.15
    return mat


def build_scene_from_spec(bpy, spec):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    # World background
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg_node = world.node_tree.nodes.get("Background")
    if bg_node:
        bg_node.inputs[0].default_value = hex_to_linear_rgba(spec.get("background", "#FAF9F5"))
        bg_node.inputs[1].default_value = 0.4

    # Primitives
    primitives = spec.get("primitives") or [
        {"id": "default-box", "kind": "rounded-box", "position": [0, 0.5, 0], "scale": [1, 1, 1], "color": "#D97757"}
    ]
    for idx, p in enumerate(primitives):
        kind = p.get("kind", "rounded-box")
        pos = p.get("position", [0, 0.5, 0])
        rot = p.get("rotation", [0, 0, 0])
        sc = p.get("scale", [1, 1, 1])
        # Convert Three.js Y-up coordinates into Blender Z-up: (x, y, z) -> (x, -z, y)
        bl_loc = (float(pos[0]), -float(pos[2]), float(pos[1]))
        bl_scale = (float(sc[0]) * 0.5, float(sc[2]) * 0.5, float(sc[1]) * 0.5)

        if kind == "sphere":
            bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=1.0, location=bl_loc)
        elif kind == "cylinder":
            bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=1.0, depth=2.0, location=bl_loc)
        elif kind == "torus":
            bpy.ops.mesh.primitive_torus_add(major_segments=48, minor_segments=24, major_radius=1.0, minor_radius=0.32, location=bl_loc)
        elif kind == "plane":
            bpy.ops.mesh.primitive_plane_add(size=2.0, location=bl_loc)
        else:
            bpy.ops.mesh.primitive_cube_add(size=2.0, location=bl_loc)

        obj = bpy.context.active_object
        obj.name = p.get("id", f"prim_{idx}")
        obj.scale = bl_scale
        obj.rotation_euler = (math.radians(rot[0]), math.radians(rot[2]), math.radians(rot[1]))

        if kind == "rounded-box":
            bev = obj.modifiers.new(name="Bevel", type="BEVEL")
            bev.width = 0.14
            bev.segments = 4
        bpy.ops.object.shade_smooth()

        mat = create_material(
            bpy,
            f"mat_{obj.name}",
            p.get("color", "#D97757"),
            p.get("metalness", 0.15),
            p.get("roughness", 0.35),
        )
        obj.data.materials.append(mat)

    # 3-Point Studio Lighting Rig
    lights = [
        ("KeyLight", (3.5, -3.5, 4.5), 280.0, 2.5, (1.0, 0.96, 0.90)),
        ("FillLight", (-4.0, -2.5, 2.5), 120.0, 3.5, (0.88, 0.94, 1.0)),
        ("RimLight", (0.0, 4.5, 3.5), 180.0, 2.0, (1.0, 1.0, 1.0)),
    ]
    for name, loc, energy, size, col in lights:
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.size = size
        ldata.color = col
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        scene.collection.objects.link(lobj)
        lobj.location = loc
        direction = (-loc[0], -loc[1], 0.5 - loc[2])
        from mathutils import Vector

        lobj.rotation_euler = Vector(direction).to_track_quat("-Z", "Y").to_euler()

    # Camera
    cam_data = bpy.data.cameras.new(name="StudioCamera")
    cam_spec = spec.get("camera") or {}
    cam_data.lens_unit = "FOV"
    cam_data.angle = math.radians(float(cam_spec.get("fov", 40)))
    cam_obj = bpy.data.objects.new(name="StudioCamera", object_data=cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    return scene, cam_obj


def aim_camera(cam_obj, loc, target=(0.0, 0.0, 0.5)):
    from mathutils import Vector

    cam_obj.location = Vector(loc)
    direction = Vector(target) - Vector(loc)
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def main():
    args = parse_args(sys.argv)
    start_t = time.time()

    import bpy

    with open(args.spec, "r", encoding="utf-8") as fh:
        spec = json.load(fh)

    os.makedirs(args.out_dir, exist_ok=True)
    scene, cam_obj = build_scene_from_spec(bpy, spec)
    engine_used, device_used = configure_render_engine(bpy, scene, prefer=args.engine, samples=args.samples)

    # Color management (AgX in Blender 4.x+, fallback Filmic)
    try:
        scene.view_settings.view_transform = "AgX"
    except Exception:
        try:
            scene.view_settings.view_transform = "Filmic"
        except Exception:
            pass

    scene.render.film_transparent = bool(spec.get("transparentBackground", True))
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720

    warnings = []
    base_name = args.name or spec.get("id") or "scene"
    glb_out = args.out_glb or os.path.join(args.out_dir, f"{base_name}.glb")

    # Export CSP-safe uncompressed .glb (no Draco WASM decoder required in Three.js MCP App)
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.export_scene.gltf(
        filepath=glb_out,
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
        export_cameras=True,
        export_lights=False,
        export_animations=True,
        export_draco_mesh_compression_enable=False,
    )

    view_presets = {
        "hero": (2.8, -3.6, 2.0),
        "front": (0.0, -4.2, 0.8),
        "side": (4.2, 0.0, 0.8),
        "top": (0.0, -0.4, 4.8),
    }

    renders = []
    requested_views = [v.strip() for v in args.views.split(",") if v.strip()]
    camera = spec.get("camera") or {}
    cx, cy, cz = camera.get("position", [2.8, 2.0, 3.6])
    tx, ty, tz = camera.get("target", [0, 0.5, 0])
    target = (tx, -tz, ty)
    view_presets["hero"] = (cx, -cz, cy)
    if "fov" in camera:
        vertical = math.radians(max(10, min(140, float(camera["fov"]))))
        cam_obj.data.angle = 2 * math.atan(math.tan(vertical / 2) * 16 / 9)

    for view in requested_views:
        if view == "turntable":
            frames = 12
            for f in range(frames):
                ang = (2.0 * math.pi * f) / frames
                aim_camera(cam_obj, (3.8 * math.sin(ang), -3.8 * math.cos(ang), 1.8), target)
                out_png = os.path.join(args.out_dir, f"{base_name}-turntable-{f + 1:03d}.png")
                scene.render.filepath = out_png
                bpy.ops.render.render(write_still=True)
                renders.append(out_png)
        else:
            loc = view_presets.get(view, view_presets["hero"])
            aim_camera(cam_obj, loc, target)
            out_png = os.path.join(args.out_dir, f"{base_name}-{view}.png")
            scene.render.filepath = out_png
            bpy.ops.render.render(write_still=True)
            renders.append(out_png)

    event = {
        "status": "ok",
        "blenderVersion": ".".join(str(x) for x in bpy.app.version),
        "engineUsed": engine_used,
        "deviceUsed": device_used,
        "glbPath": glb_out,
        "renders": renders,
        "warnings": warnings,
        "elapsedMs": int((time.time() - start_t) * 1000),
    }
    print(f"__AGY_EVENT__:{json.dumps(event)}")


if __name__ == "__main__":
    main()
