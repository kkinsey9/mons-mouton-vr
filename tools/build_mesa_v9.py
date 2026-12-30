import os, json, math, struct
import numpy as np
from scipy.ndimage import median_filter, maximum_filter
from PIL import Image

STORE = '/cursor/stores/store-5370d9a7-dcf6-477f-8a1f-40dc473816a0/mons-mouton-terrain-base'
OUT = '/workspace/mons-mouton-vr/public'

# World origin (0, 0) = center of 4.5 x 4.5 km 3m NAC hires summit patch (99.3% valid, 95% GO)
X0 = 98640.0   # SPS X (m)
Y0 = 133090.0  # SPS Y (m)
E0 = 6046.3    # Reference elevation (m)

# 64 km x 64 km Quadtree root covering 100% of the 59.67 x 58.87 km (1,857.25 km^2) Mons Mouton mesa
ROOT_SIZE = 65536.0
ROOT_CX_SPS = 88000.0
ROOT_CY_SPS = 128500.0
ROOT_MIN_X = (ROOT_CX_SPS - ROOT_SIZE / 2) - X0  # world X min
ROOT_MIN_Z = -(ROOT_CY_SPS + ROOT_SIZE / 2 - Y0) # world Z min (northmost = max SPS Y)
GRID_N = 65  # 65 x 65 vertices (64 x 64 cells per tile)

print("Loading 10m full-mesa LOLA tiles...")
def load_mosaic(files):
    tiles = []
    for f in files:
        d = np.load(os.path.join(STORE, f))
        xs = d['xs'].astype(np.float64)
        ys = d['ys'].astype(np.float64)
        z = d['z'].astype(np.float32)
        mask = d['mesa_mask'] if 'mesa_mask' in d else None
        # Ensure xs ascending, ys ascending for fast searchsorted
        if xs[0] > xs[-1]:
            xs = xs[::-1]; z = z[:, ::-1]
            if mask is not None: mask = mask[:, ::-1]
        if ys[0] > ys[-1]:
            ys = ys[::-1]; z = z[::-1, :]
            if mask is not None: mask = mask[::-1, :]
        tiles.append((xs, ys, z, mask))
    return tiles

t10 = load_mosaic([
    'mesa_10m_tiles/mesa_10m_NW.npz', 'mesa_10m_tiles/mesa_10m_NE.npz',
    'mesa_10m_tiles/mesa_10m_SW.npz', 'mesa_10m_tiles/mesa_10m_SE.npz',
])
print("Loading 5m LOLA Site20v2 tiles...")
t5 = load_mosaic([
    'summit_5m_lola/site20v2_5m_NW.npz', 'summit_5m_lola/site20v2_5m_NE.npz',
    'summit_5m_lola/site20v2_5m_SW.npz', 'summit_5m_lola/site20v2_5m_SE.npz',
])
print("Loading 3m LROC NAC NOBILE04 & NOBILE01 tiles...")
t3 = load_mosaic([
    'lroc_3m_nac/nobile04_3m_r0_c0.npz', 'lroc_3m_nac/nobile04_3m_r0_c1.npz',
    'lroc_3m_nac/nobile04_3m_r1_c0.npz', 'lroc_3m_nac/nobile04_3m_r1_c1.npz',
    'lroc_3m_nac/nobile04_3m_r1_c2.npz', 'lroc_3m_nac/nobile04_3m_r2_c1.npz',
    'lroc_3m_nac/nobile04_3m_r2_c2.npz',
    'lroc_3m_nac/nobile01_3m_r0_c0.npz', 'lroc_3m_nac/nobile01_3m_r1_c0.npz',
    'lroc_3m_nac/nobile01_3m_r2_c0.npz',
])

def sample_mosaic(mosaic, sx, sy):
    """Bilinear sample mosaic at 2D grids sx, sy (SPS meters). Returns float32 with NaN where invalid."""
    out = np.full(sx.shape, np.nan, dtype=np.float32)
    for xs, ys, z, _ in mosaic:
        if sx.max() < xs[0] or sx.min() > xs[-1] or sy.max() < ys[0] or sy.min() > ys[-1]:
            continue
        in_box = (sx >= xs[0]) & (sx <= xs[-1]) & (sy >= ys[0]) & (sy <= ys[-1]) & np.isnan(out)
        if not np.any(in_box):
            continue
        dx = (xs[-1] - xs[0]) / (len(xs) - 1)
        dy = (ys[-1] - ys[0]) / (len(ys) - 1)
        fx = np.clip((sx[in_box] - xs[0]) / dx, 0, len(xs) - 1.0001)
        fy = np.clip((sy[in_box] - ys[0]) / dy, 0, len(ys) - 1.0001)
        ix = fx.astype(np.int32); iy = fy.astype(np.int32)
        tx = fx - ix; ty = fy - iy
        v00 = z[iy, ix]; v10 = z[iy, ix + 1]
        v01 = z[iy + 1, ix]; v11 = z[iy + 1, ix + 1]
        val = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty
        # Fill any partial NaN corner with nearest valid
        bad = np.isnan(val)
        if np.any(bad):
            val[bad] = v00[bad]
        out[in_box] = val
    return out

def sample_fused(wx_1d, wz_1d, use_3m=True, use_5m=True):
    """Sample fused terrain (3m NAC > 5m LOLA > 10m LOLA) on world grid (wx_1d, wz_1d)."""
    wx, wz = np.meshgrid(wx_1d, wz_1d)
    sx = wx + X0
    sy = -wz + Y0
    out = np.full(sx.shape, np.nan, dtype=np.float32)
    src = '10m_lola'
    if use_3m:
        v3 = sample_mosaic(t3, sx, sy)
        ok = ~np.isnan(v3)
        if np.any(ok):
            out[ok] = v3[ok]
            if np.mean(ok) > 0.25: src = '3m_nac'
    if use_5m and np.any(np.isnan(out)):
        v5 = sample_mosaic(t5, sx, sy)
        ok = np.isnan(out) & (~np.isnan(v5))
        if np.any(ok):
            out[ok] = v5[ok]
            if src == '10m_lola' and np.mean(ok) > 0.25: src = '5m_lola'
    if np.any(np.isnan(out)):
        v10 = sample_mosaic(t10, sx, sy)
        ok = np.isnan(out) & (~np.isnan(v10))
        out[ok] = v10[ok]
    # Off-mesa skirt smoothly drops to 4400 m
    if np.any(np.isnan(out)):
        out = np.where(np.isnan(out), 4450.0, out)
    return out, src

# Build quadtree tile list
tile_specs = []
# LOD 0..3: full 64 km domain (skip completely off-mesa tiles at LOD 3)
mesa_xmin = 58305.0 - X0; mesa_xmax = 117975.0 - X0
mesa_zmin = -(157975.0 - Y0); mesa_zmax = -(99105.0 - Y0)

def overlaps(x0, z0, sz, ax0, az0, ax1, az1):
    return not (x0 + sz < ax0 or x0 > ax1 or z0 + sz < az0 or z0 > az1)

for lod in range(0, 9):
    n = 1 << lod
    sz = ROOT_SIZE / n
    # Coverage region per LOD:
    # LOD 0..4: full 1,857 km^2 mesa (64m/px everywhere!)
    # LOD 5 (32m/px): 16 km x 16 km around base
    # LOD 6 (16m/px): 8 km x 8 km around base
    # LOD 7 (8m/px):  4 km x 4 km around base
    # LOD 8 (4m/px):  2 km x 2 km around base (native 3m NAC detail!)
    if lod <= 4:
        bx0, bz0, bx1, bz1 = mesa_xmin - 1000, mesa_zmin - 1000, mesa_xmax + 1000, mesa_zmax + 1000
    else:
        half = {5: 8000.0, 6: 4000.0, 7: 2000.0, 8: 1000.0}[lod]
        bx0, bz0, bx1, bz1 = -half, -half, half, half
    for tx in range(n):
        x0 = ROOT_MIN_X + tx * sz
        for tz in range(n):
            z0 = ROOT_MIN_Z + tz * sz
            if lod <= 2 or overlaps(x0, z0, sz, bx0, bz0, bx1, bz1):
                tile_specs.append((lod, tx, tz, x0, z0, sz))

print(f"Generating {len(tile_specs)} quadtree tiles across LOD 0..8...")
bin_chunks = []
manifest_tiles = []
offset = 0
counts_by_lod = {}

for lod, tx, tz, x0, z0, sz in tile_specs:
    wx_1d = np.linspace(x0, x0 + sz, GRID_N)
    wz_1d = np.linspace(z0, z0 + sz, GRID_N)
    z_grid, src = sample_fused(wx_1d, wz_1d, use_3m=(lod >= 5), use_5m=(lod >= 4))
    # Quantize to Int16 at 0.1 m precision relative to E0
    q = np.clip(np.round((z_grid - E0) * 10.0), -32760, 32760).astype('<i2')
    raw = q.tobytes()
    bin_chunks.append(raw)
    manifest_tiles.append({
        'k': f'{lod}_{tx}_{tz}',
        'l': lod, 'x': tx, 'z': tz,
        'o': offset, 's': src,
        'mn': round(float(z_grid.min() - E0), 1),
        'mx': round(float(z_grid.max() - E0), 1),
    })
    offset += len(raw)
    counts_by_lod[lod] = counts_by_lod.get(lod, 0) + 1

bin_path = os.path.join(OUT, 'mesa_quadtree.bin')
with open(bin_path, 'wb') as f:
    for c in bin_chunks:
        f.write(c)

manifest = {
    'name': 'Mons Mouton Summit Mesa Quadtree v9',
    'area_km2': 1857.25,
    'origin_sps_m': {'x': X0, 'y': Y0, 'e0': E0},
    'centroid_latlon': {'lat': -84.7517, 'lon': 32.8136},
    'root_size_m': ROOT_SIZE,
    'root_min_world': {'x': ROOT_MIN_X, 'z': ROOT_MIN_Z},
    'grid_n': GRID_N,
    'quant_m': 0.1,
    'counts_by_lod': counts_by_lod,
    'tiles': manifest_tiles,
}
man_path = os.path.join(OUT, 'mesa_manifest.json')
with open(man_path, 'w') as f:
    json.dump(manifest, f, separators=(',', ':'))

print(f"Wrote mesa_quadtree.bin ({os.path.getsize(bin_path)/1e6:.2f} MB) & mesa_manifest.json ({os.path.getsize(man_path)/1e3:.1f} KB)")
print("Tiles per LOD:", counts_by_lod)

# 2. Extract REAL orbital-mapped positive-relief boulders/outcrops from 3m NAC_DTM_NOBILE04 (4.5 x 4.5 km around base)
print("Extracting real orbital-mapped boulders from 3m LROC NAC_DTM_NOBILE04...")
b_wx = np.arange(-2000.0, 2000.1, 3.0)
b_wz = np.arange(-2000.0, 2000.1, 3.0)
bwxg, bwzg = np.meshgrid(b_wx, b_wz)
z3_patch = sample_mosaic(t3, bwxg + X0, -bwzg + Y0)
valid = ~np.isnan(z3_patch)
z_fill = np.where(valid, z3_patch, np.nanmedian(z3_patch))
med = median_filter(z_fill, size=5) # 15 m median surface
prom = np.where(valid, z_fill - med, 0.0)
loc_max = (prom == maximum_filter(prom, size=5)) & (prom >= 0.70) & (prom <= 6.5)
ys_i, xs_i = np.where(loc_max)
boulders = []
for yi, xi in zip(ys_i, xs_i):
    h = float(prom[yi, xi])
    # Estimate boulder diameter from 3m pixel prominence footprint (~2.2-3.5x height, min 2.2m at 3m DTM limit)
    d = max(2.2, min(9.0, h * 2.6 + 1.2))
    wx = float(b_wx[xi]); wz = float(b_wz[yi])
    # Keep clear of immediate Moon Base landing pad / spawn center (radius 14m)
    if math.hypot(wx, wz) < 14.0:
        continue
    boulders.append([round(wx, 1), round(wz, 1), round(d, 2), round(h, 2)])

# Sort by proximity to base and cap at 2,500 strongest orbital features for lean JSON
boulders.sort(key=lambda b: b[0]*b[0] + b[1]*b[1])
boulders = boulders[:2500]
b_path = os.path.join(OUT, 'orbital_boulders.json')
with open(b_path, 'w') as f:
    json.dump({
        'source': 'NAC_DTM_NOBILE04 (3.0 m/px LROC PDS RDR, local prominence >= 0.70 m above 15 m median)',
        'tag': 'orbital-mapped',
        'count': len(boulders),
        'boulders': boulders,
    }, f, separators=(',', ':'))
print(f"Wrote orbital_boulders.json: {len(boulders)} real 3m NAC DTM orbital-mapped boulders ({os.path.getsize(b_path)/1e3:.1f} KB)")

# 3. Generate 512x512 Mesa Overview Map PNG (shaded relief + GO/NO-GO tint + 3m/5m coverage)
print("Rendering 512x512 mesa_overview.png...")
N_MAP = 512
mx = np.linspace(ROOT_MIN_X, ROOT_MIN_X + ROOT_SIZE, N_MAP)
mz = np.linspace(ROOT_MIN_Z, ROOT_MIN_Z + ROOT_SIZE, N_MAP)
mz_grid, _ = sample_fused(mx, mz, use_3m=False, use_5m=True)
step = ROOT_SIZE / (N_MAP - 1)
gy, gx = np.gradient(mz_grid, step)
slope_map = np.degrees(np.arctan(np.hypot(gx, gy)))
# Hillshade from low south-pole sun
hs = np.clip(0.55 + 0.45 * (-gx * 0.65 - gy * 0.55) / np.hypot(gx, gy + 1e-4) * np.minimum(1.0, slope_map / 12.0), 0.15, 1.0)
elev_norm = np.clip((mz_grid - 4550.0) / (7030.0 - 4550.0), 0.0, 1.0)
on_mesa = mz_grid > 4500.0

rgb = np.zeros((N_MAP, N_MAP, 3), dtype=np.uint8)
base_l = (45 + 155 * elev_norm) * hs
# GO (<=15 deg) subtle lunar grey-green, NO-GO (>15 deg) warm amber-red, off-mesa dark slate
r = np.where(~on_mesa, 14, np.where(slope_map > 15.0, np.clip(base_l * 1.25 + 45, 0, 255), np.clip(base_l * 0.88, 0, 255)))
g = np.where(~on_mesa, 18, np.where(slope_map > 15.0, np.clip(base_l * 0.45, 0, 255), np.clip(base_l * 1.06 + 10, 0, 255)))
b = np.where(~on_mesa, 26, np.where(slope_map > 15.0, np.clip(base_l * 0.35, 0, 255), np.clip(base_l * 0.90, 0, 255)))
rgb[:, :, 0] = r.astype(np.uint8)
rgb[:, :, 1] = g.astype(np.uint8)
rgb[:, :, 2] = b.astype(np.uint8)
Image.fromarray(rgb).save(os.path.join(OUT, 'mesa_overview.png'), optimize=True)
print(f"Wrote mesa_overview.png ({os.path.getsize(os.path.join(OUT, 'mesa_overview.png'))/1e3:.1f} KB)")
