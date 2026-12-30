import bpy
from mathutils import Vector, Matrix

skip_cols = {'Lunar_SouthPole_Environment', '00_Studio_Lighting', '02_Mobility_RockerBogie'}
for o in list(bpy.data.objects):
    cols = {c.name for c in o.users_collection}
    if cols & skip_cols or o.type in ('CAMERA', 'LIGHT') or o.hide_get() or o.name == 'StudioFloor':
        bpy.data.objects.remove(o, do_unlink=True)

bpy.ops.object.select_all(action='DESELECT')
curves = [o for o in bpy.data.objects if o.type == 'CURVE']
for o in curves: o.select_set(True)
if curves:
    bpy.context.view_layer.objects.active = curves[0]
    bpy.ops.object.convert(target='MESH')

meshes = [o for o in bpy.data.objects if o.type == 'MESH']
print('v8 body+arms+solar meshes:', len(meshes))

bpy.ops.object.select_all(action='DESELECT')
for o in meshes: o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.make_single_user(object=True, obdata=True)
for o in meshes:
    bpy.context.view_layer.objects.active = o
    for m in list(o.modifiers):
        try: bpy.ops.object.modifier_apply(modifier=m.name)
        except Exception as e: pass

dark = bpy.data.materials.get('SW_Gunmetal_Blackened')
for o in meshes:
    if len(o.material_slots) == 0:
        o.data.materials.append(dark)
    for s in o.material_slots:
        if s.material is None: s.material = dark

for m in bpy.data.materials:
    if not m.use_nodes: continue
    nt = m.node_tree
    bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if not bsdf: continue
    bc = bsdf.inputs['Base Color']
    if bc.is_linked and bc.links[0].from_node.type != 'TEX_IMAGE':
        col = tuple(bc.default_value)
        nt.links.remove(bc.links[0])
        bc.default_value = col
    for inp in ('Metallic', 'Roughness', 'Normal', 'Emission Color', 'Alpha'):
        s = bsdf.inputs[inp]
        if s.is_linked and s.links[0].from_node.type != 'TEX_IMAGE':
            nt.links.remove(s.links[0])
    if m.name == 'Logo_4R_Emblem_Backlit':
        tex = next((n for n in nt.nodes if n.type == 'TEX_IMAGE'), None)
        if tex:
            nt.links.new(tex.outputs['Color'], bsdf.inputs['Emission Color'])
            bsdf.inputs['Emission Strength'].default_value = 1.2
    if m.name in ('LED_RoyalBlue_Neon', 'LED_Headlight_CoolWhite_Diffuser'):
        bsdf.inputs['Emission Strength'].default_value = min(bsdf.inputs['Emission Strength'].default_value, 6.0)

for o in meshes:
    o.data.calc_loop_triangles()
    t = len(o.data.loop_triangles)
    if t > 300:
        d = o.modifiers.new('dec', 'DECIMATE')
        d.ratio = 0.14 if t > 5000 else 0.18 if t > 1500 else 0.28
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=d.name)

for img in bpy.data.images:
    if img.size[0] > 512:
        w, h = img.size; sc = 512 / max(w, h)
        img.scale(max(1, int(w * sc)), max(1, int(h * sc)))

def descendants(o):
    out = []
    for c in o.children:
        out.append(c); out += descendants(c)
    return out

azp = bpy.data.objects['Solar_Azimuth_Pivot']
elp = bpy.data.objects['Solar_Elevation_Pivot']
az_world = azp.matrix_world.translation.copy()
el_world = elp.matrix_world.translation.copy()
el_set = set(descendants(elp))
az_set = set(descendants(azp)) - el_set

groups = {'body': [], 'az': [], 'el': []}
for o in meshes:
    if o in el_set: groups['el'].append(o)
    elif o in az_set: groups['az'].append(o)
    else: groups['body'].append(o)

joined = {}
for g, lst in groups.items():
    bpy.ops.object.select_all(action='DESELECT')
    for o in lst: o.select_set(True)
    bpy.context.view_layer.objects.active = lst[0]
    bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
    if len(lst) > 1: bpy.ops.object.join()
    j = bpy.context.view_layer.objects.active
    j.name = {'body': 'LowArms_Rover', 'az': 'Solar_Azimuth_Mesh', 'el': 'Solar_Elevation_Mesh'}[g]
    joined[g] = j

total = 0
for g, j in joined.items():
    bpy.ops.object.select_all(action='DESELECT'); j.select_set(True); bpy.context.view_layer.objects.active = j
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for v in j.data.vertices: v.co.x += 0.0185
    j.data.calc_loop_triangles(); t = len(j.data.loop_triangles); total += t
    ws = [j.matrix_world @ v.co for v in j.data.vertices]
    print('group', g, 'tris', t, 'bbox_min', [round(min(w[i] for w in ws), 4) for i in range(3)], 'bbox_max', [round(max(w[i] for w in ws), 4) for i in range(3)])
print('v8 body tris total:', total)

def mk(name, pos):
    e = bpy.data.objects.new(name, None); bpy.context.scene.collection.objects.link(e)
    e.matrix_world = Matrix.Translation((pos.x + 0.0185, pos.y, pos.z))
    return e

az = mk('SolarAzimuth', az_world)
el = mk('SolarElevation', el_world)
bpy.context.view_layer.update()
el.parent = az; el.matrix_parent_inverse = az.matrix_world.inverted()
el.matrix_world = Matrix.Translation((el_world.x + 0.0185, el_world.y, el_world.z))
bpy.context.view_layer.update()
for g, par in (('az', az), ('el', el)):
    j = joined[g]; j.parent = par; j.matrix_parent_inverse = Matrix.Identity(4)
    j.matrix_basis = par.matrix_world.inverted()
bpy.context.view_layer.update()

for o in joined.values(): o.animation_data_clear()
for a in list(bpy.data.actions): bpy.data.actions.remove(a)
keep = {joined['body'], joined['az'], joined['el'], az, el}
for o in list(bpy.data.objects):
    if o not in keep: bpy.data.objects.remove(o, do_unlink=True)
bpy.context.view_layer.update()

bpy.ops.export_scene.gltf(
    filepath='/workspace/mons-mouton-vr/public/lowarms_body_v8.glb',
    export_format='GLB', use_selection=False, export_apply=False, export_yup=True,
    export_image_format='AUTO', export_materials='EXPORT',
    export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=8,
    export_draco_position_quantization=14, export_draco_normal_quantization=10,
    export_draco_texcoord_quantization=12
)
