"""
Phase B Full Expansion (v10) — Streaming Shadow-Casting Boulder Detector across:
  1) NAC_DTM_NOBILE04_M1491660476_100CM.IMG (1.00 m/px, LOLA-controlled 1.71 m RMS, ~228 km^2 on-mesa)
  2) NAC_DTM_NOBILE01_M1098725033_90CM.IMG  (0.90 m/px, LOLA-controlled 0.94 m RMS, ~53 km^2 on-mesa)
Merged with Batch 1 dual-orbit confirmed Moon Base catalog.

Produces:
  - research/phase_b/mons_mouton_orbital_shadow_v10.csv & .json (full catalog)
  - public/orbital_shadow_boulders.json (compact sim asset for v10 orbital-shadow class)
  - public/dtm_relief_unverified.json (only 3 m DTM bumps OUTSIDE shadow coverage, honestly relabeled)
"""
import os, json, csv, math, time, requests
import numpy as np
import cv2
from scipy.ndimage import maximum_filter
from scipy.spatial import cKDTree

t_global = time.time()
OUT_DIR = "/workspace/mons-mouton-vr/research/phase_b"
PUB_DIR = "/workspace/mons-mouton-vr/public"
X0, Y0 = 98640.0, 133090.0  # Moon Base sim origin (SPS m)

def sps_to_latlon(sx, sy):
    R = 1737400.0
    r = math.hypot(sx, sy)
    lat = math.degrees(-math.pi / 2.0 + 2.0 * math.atan(r / (2.0 * R)))
    lon = math.degrees(math.atan2(sx, sy))
    if lon < 0: lon += 360.0
    return lat, lon

# Coverage bitmap at 250 m resolution over the 64x64 km mesa (SPS X in [55000..120000], Y in [96000..165000])
COV_RES = 250.0
COV_X0, COV_Y0 = 55000.0, 96000.0
COV_NX, COV_NY = 264, 280
cov_grid = np.zeros((COV_NY, COV_NX), dtype=np.uint8)  # 1 = valid NAC image, 2 = illuminated NAC image

def mark_coverage(sps_xs, sps_ys, is_illum):
    ix = np.floor((sps_xs - COV_X0) / COV_RES).astype(np.int32)
    iy = np.floor((sps_ys - COV_Y0) / COV_RES).astype(np.int32)
    ok = (ix >= 0) & (ix < COV_NX) & (iy >= 0) & (iy < COV_NY)
    if not ok.any(): return
    cov_grid[iy[ok], ix[ok]] = np.maximum(cov_grid[iy[ok], ix[ok]], np.where(is_illum[ok], 2, 1))

def process_strip(dn_strip, line_start, col_offset, cfg, u_col, u_row, tan_el):
    """Run paired bright-face + elongated-shadow boulder detector on one cropped valid strip."""
    h, w = dn_strip.shape
    if h < 64 or w < 64:
        return [], 0, 0
    scale = cfg["scale_m"]
    valid = (dn_strip > 2) & (dn_strip < 65534)
    n_valid = int(valid.sum())
    if n_valid < 5000:
        return [], n_valid, 0

    # Self-calibrating I/F-proportional float32 using valid median (eliminates per-frame gain differences)
    med_dn = float(np.median(dn_strip[valid]))
    if med_dn < 20.0:
        return [], n_valid, 0
    img = np.where(valid, dn_strip.astype(np.float32) / med_dn, 1.0)

    # Local illumination normalization (17 m Gaussian background, 21 m MAD sigma)
    k_bg = max(11, int(round(17.0 / scale)) | 1)
    k_mad = max(15, int(round(21.0 / scale)) | 1)
    bg = cv2.GaussianBlur(img, (k_bg, k_bg), 5.0 / scale)
    resid = img - bg
    mad = cv2.GaussianBlur(np.abs(resid), (k_mad, k_mad), 6.0 / scale) * 1.4826
    sigma = np.maximum(mad, 0.055)
    z = resid / sigma

    # Illuminated terrain mask: non-null and bg >= 0.36 * strip median (excludes deep macro-shadow)
    illum = valid & (bg >= 0.36)
    n_illum = int(illum.sum())

    # Update 250 m coverage bitmap (subsample every 64 px)
    sr = np.arange(0, h, 64)
    sc = np.arange(0, w, 64)
    rr2, cc2 = np.meshgrid(sr, sc, indexing="ij")
    v_sub = valid[rr2, cc2]
    if v_sub.any():
        sps_x = ((col_offset + cc2[v_sub]) - cfg["sample_proj_offset"]) * scale
        sps_y = (cfg["line_proj_offset"] - (line_start + rr2[v_sub])) * scale
        mark_coverage(sps_x, sps_y, illum[rr2, cc2][v_sub])

    if n_illum < 4000:
        return [], n_valid, n_illum

    z_s = cv2.GaussianBlur(z, (3, 3), 0.55)
    loc_max = (z_s == maximum_filter(z_s, size=5)) & (z_s >= 2.25) & illum
    pad = int(math.ceil(26.0 / scale))
    if h <= 2 * pad or w <= 2 * pad:
        return [], n_valid, n_illum
    loc_max[:pad, :] = False; loc_max[-pad:, :] = False
    loc_max[:, :pad] = False; loc_max[:, -pad:] = False
    cand_r, cand_c = np.where(loc_max)

    p_col, p_row = -u_row, u_col
    dets = []
    for r0, c0 in zip(cand_r, cand_c):
        peak_z = float(z_s[r0, c0])
        # (A) Crater rejection on sunward side (-u at 2..4 m)
        sun_near = [float(z[int(round(r0 - u_row * (s / scale))), int(round(c0 - u_col * (s / scale)))]) for s in (2.0, 3.0, 4.0)]
        if min(sun_near) < -1.35 or (sum(sun_near) / 3.0) < -0.65:
            continue

        # (B) Anti-sunward cast shadow trace (+u from 1..25 m)
        shad_prof = []
        max_s = int(round(25.0 / scale))
        for s in range(1, max_s + 1):
            rr = r0 + u_row * s; cc = c0 + u_col * s
            v0 = float(z[int(round(rr)), int(round(cc))])
            vL = float(z[int(round(rr + p_row * 0.8)), int(round(cc + p_col * 0.8))])
            vR = float(z[int(round(rr - p_row * 0.8)), int(round(cc - p_col * 0.8))])
            shad_prof.append(min(v0, vL, vR))

        s_start_lim = max(3, int(round(4.0 / scale)))
        shad_start = -1
        for idx in range(0, min(s_start_lim, len(shad_prof))):
            if shad_prof[idx] <= -1.25:
                shad_start = idx + 1
                break
        if shad_start < 0:
            continue

        min_shad_z = min(shad_prof[shad_start - 1 : min(len(shad_prof), shad_start + int(round(6.0 / scale)))])
        if min_shad_z > -1.70:
            continue

        shad_end = shad_start
        for idx in range(shad_start, len(shad_prof)):
            if shad_prof[idx] <= -0.75:
                shad_end = idx + 1
            else:
                break
        shad_len_m = float(shad_end - shad_start + 1.0) * scale
        if shad_len_m < 2.0 or shad_len_m > 24.0:
            continue

        # Reject broad crater shadows (check flanks ±4 m perpendicular at mid-shadow)
        s_mid = 0.5 * (shad_start + shad_end)
        r_mid = r0 + u_row * s_mid; c_mid = c0 + u_col * s_mid
        flank_px = 4.0 / scale
        z_sL = float(z[int(round(r_mid + p_row * flank_px)), int(round(c_mid + p_col * flank_px))])
        z_sR = float(z[int(round(r_mid - p_row * flank_px)), int(round(c_mid - p_col * flank_px))])
        if z_sL < -1.5 and z_sR < -1.5:
            continue

        # Cross-sun bright face width
        hwL = 0.5; hwR = 0.5
        for d in np.arange(0.5, 8.5 / scale, 0.5):
            if float(z_s[int(round(r0 + p_row * d)), int(round(c0 + p_col * d))]) >= 0.45 * peak_z: hwL = float(d)
            else: break
        for d in np.arange(0.5, 8.5 / scale, 0.5):
            if float(z_s[int(round(r0 - p_row * d)), int(round(c0 - p_col * d))]) >= 0.45 * peak_z: hwR = float(d)
            else: break
        d_bright_m = max(1.2, (hwL + hwR) * scale)
        if d_bright_m > 12.0:
            continue

        # Height from shadow length & flat-reference tan(el) (with physical aspect ratio filter)
        height_m = shad_len_m * tan_el
        diam_m = max(d_bright_m, height_m / 0.55)
        aspect = height_m / max(0.5, diam_m)
        if height_m < 0.16 or height_m > 4.5 or diam_m < 1.2 or diam_m > 14.0 or aspect < 0.08 or aspect > 1.25:
            continue

        # Confidence [0..1]
        c_b = min(1.0, (peak_z - 1.8) / 3.5)
        c_s = min(1.0, (-min_shad_z - 1.2) / 3.0)
        c_c = min(1.0, (min(sun_near) + 1.35) / 1.8)
        conf = round(max(0.05, min(0.95, 0.36 * c_b + 0.40 * c_s + 0.24 * c_c)), 3)
        if conf < 0.48:
            continue

        r_abs = line_start + r0 + u_row * 0.5
        c_abs = col_offset + c0 + u_col * 0.5
        sps_x = (c_abs - cfg["sample_proj_offset"]) * scale
        sps_y = (cfg["line_proj_offset"] - r_abs) * scale
        lat, lon = sps_to_latlon(sps_x, sps_y)
        dets.append({
            "lat": round(lat, 6), "lon": round(lon, 6),
            "sps_x": round(sps_x, 2), "sps_y": round(sps_y, 2),
            "world_x": round(sps_x - X0, 2), "world_z": round(-(sps_y - Y0), 2),
            "diameter_m": round(diam_m, 2), "height_m": round(height_m, 2),
            "shadow_len_m": round(shad_len_m, 1),
            "source_frame": cfg["product_id"],
            "confidence": conf,
        })
    return dets, n_valid, n_illum

def stream_ortho(cfg):
    """Stream entire PDS3 .IMG orthoimage in memory-bounded horizontal strips."""
    print(f"\n=== Streaming {cfg['product_id']} ({cfg['lines']}x{cfg['samples']} @ {cfg['scale_m']} m/px) ===")
    t0 = time.time()
    az_r = math.radians(cfg["sun_az_deg"])
    lon_r = math.radians(cfg["center_lon_deg"])
    sun_x = math.cos(az_r) * math.sin(lon_r) + math.sin(az_r) * math.cos(lon_r)
    sun_y = math.cos(az_r) * math.cos(lon_r) - math.sin(az_r) * math.sin(lon_r)
    u_col, u_row = -sun_x, +sun_y
    nu = math.hypot(u_col, u_row)
    u_col /= nu; u_row /= nu
    tan_el = math.tan(math.radians(cfg["sun_el_deg"]))

    rec_bytes = cfg["record_bytes"]
    strip_h = 2000
    overlap = 64
    total_lines = cfg["lines"]
    all_dets = []
    tot_valid = 0
    tot_illum = 0

    byte_start = rec_bytes  # ^IMAGE = 2 (skip 1 label record)
    byte_end = rec_bytes * (1 + total_lines) - 1

    with requests.get(cfg["url"], headers={"Range": f"bytes={byte_start}-{byte_end}"}, stream=True, timeout=300) as r:
        r.raise_for_status()
        buf = bytearray()
        cur_rows = []
        strip_start_line = 0
        lines_read = 0
        for chunk in r.iter_content(chunk_size=2 * 1024 * 1024):
            if not chunk: continue
            buf.extend(chunk)
            while len(buf) >= rec_bytes and lines_read < total_lines:
                row = np.frombuffer(buf[:rec_bytes], dtype="<u2").copy()
                del buf[:rec_bytes]
                cur_rows.append(row)
                lines_read += 1
                if len(cur_rows) >= strip_h or lines_read == total_lines:
                    arr = np.stack(cur_rows, axis=0)
                    # Crop to non-null columns to stay super fast!
                    col_any = ((arr > 2) & (arr < 65534)).any(axis=0)
                    if col_any.any():
                        nz = np.where(col_any)[0]
                        c0 = max(0, int(nz[0]) - 32)
                        c1 = min(arr.shape[1], int(nz[-1]) + 33)
                        dets, nv, ni = process_strip(arr[:, c0:c1], strip_start_line, c0, cfg, u_col, u_row, tan_el)
                        all_dets.extend(dets)
                        tot_valid += nv
                        tot_illum += ni
                    # Keep small overlap for next strip
                    if lines_read < total_lines:
                        cur_rows = cur_rows[-overlap:]
                        strip_start_line = lines_read - overlap
                    else:
                        cur_rows = []
                    if lines_read % 10000 < strip_h or lines_read == total_lines:
                        km2_v = tot_valid * (cfg["scale_m"] ** 2) / 1e6
                        km2_i = tot_illum * (cfg["scale_m"] ** 2) / 1e6
                        print(f"  line {lines_read}/{total_lines} ({time.time()-t0:.1f}s) | valid={km2_v:.1f} km^2 illum={km2_i:.1f} km^2 | raw dets={len(all_dets)}")

    km2_v = tot_valid * (cfg["scale_m"] ** 2) / 1e6
    km2_i = tot_illum * (cfg["scale_m"] ** 2) / 1e6
    print(f"Finished {cfg['product_id']} in {time.time()-t0:.1f}s: valid={km2_v:.2f} km^2, illum={km2_i:.2f} km^2, raw dets={len(all_dets)}")
    return all_dets, km2_v, km2_i

FRAMES = [
    {
        "product_id": "NAC_DTM_NOBILE04_M1491660476_100CM",
        "url": "https://pds.lroc.im-ldi.com/data/LRO-L-LROC-5-RDR-V1.0/LROLRC_2001/DATA/SDP/NAC_DTM/NOBILE04/NAC_DTM_NOBILE04_M1491660476_100CM.IMG",
        "lines": 39861, "samples": 40626, "record_bytes": 81252,
        "scale_m": 1.0, "sample_proj_offset": -69396.0, "line_proj_offset": 161592.0,
        "sun_az_deg": 298.164, "sun_el_deg": 3.984, "center_lon_deg": 36.54,
    },
    {
        "product_id": "NAC_DTM_NOBILE01_M1098725033_90CM",
        "url": "https://pds.lroc.im-ldi.com/data/LRO-L-LROC-5-RDR-V1.0/LROLRC_2001/DATA/SDP/NAC_DTM/NOBILE01/NAC_DTM_NOBILE01_M1098725033_90CM.IMG",
        "lines": 46453, "samples": 16583, "record_bytes": 33166,
        "scale_m": 0.9, "sample_proj_offset": -78272.166666667, "line_proj_offset": 176207.83333333,
        "sun_az_deg": 305.693, "sun_el_deg": 4.539, "center_lon_deg": 29.50,
    },
]

all_raw = []
total_valid_km2 = 0.0
total_illum_km2 = 0.0
for cfg in FRAMES:
    dets, kv, ki = stream_ortho(cfg)
    all_raw.extend(dets)
    total_valid_km2 += kv
    total_illum_km2 += ki

# Merge Batch 1 dual-orbit confirmed boulders (giving them top confidence priority in Moon Base patch)
b1_path = os.path.join(OUT_DIR, "moonbase_shadow_boulders_batch1.json")
if os.path.exists(b1_path):
    b1 = json.load(open(b1_path))["boulders"]
    for b in b1:
        b["confidence"] = round(min(0.99, b["confidence"] + 0.05), 3)
        all_raw.append(b)

# Global Non-Maximum Suppression (4.5 m) across NOBILE04 + NOBILE01 + Batch 1
all_raw.sort(key=lambda d: d["confidence"], reverse=True)
pts = np.array([[d["sps_x"], d["sps_y"]] for d in all_raw])
tree = cKDTree(pts)
used = np.zeros(len(all_raw), dtype=bool)
catalog = []
for i, d in enumerate(all_raw):
    if used[i]: continue
    catalog.append(d)
    for j in tree.query_ball_point(pts[i], r=4.5):
        used[j] = True

# Compute exact unique covered area from 250 m coverage grid
cov_valid_km2 = float((cov_grid >= 1).sum()) * (COV_RES ** 2) / 1e6
cov_illum_km2 = float((cov_grid == 2).sum()) * (COV_RES ** 2) / 1e6

dias = np.array([d["diameter_m"] for d in catalog])
hgts = np.array([d["height_m"] for d in catalog])
print(f"\n=== PHASE B FULL NOBILE04 + NOBILE01 COMPLETE ({time.time()-t_global:.1f}s) ===")
print(f"Unique NAC orthoimage coverage: {cov_valid_km2:.1f} km^2 valid ({cov_illum_km2:.1f} km^2 illuminated)")
print(f"Total deduplicated orbital-shadow boulders: {len(catalog)}")
print(f"Diameter: min={dias.min():.2f}m, p50={np.median(dias):.2f}m, p90={np.percentile(dias,90):.2f}m, max={dias.max():.2f}m")
print(f"Height:   min={hgts.min():.2f}m, p50={np.median(hgts):.2f}m, p90={np.percentile(hgts,90):.2f}m, max={hgts.max():.2f}m")

# Save full CSV & JSON catalog
csv_out = os.path.join(OUT_DIR, "mons_mouton_orbital_shadow_v10.csv")
fields = ["lat","lon","sps_x","sps_y","world_x","world_z","diameter_m","height_m","shadow_len_m","source_frame","confidence"]
with open(csv_out, "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=fields); w.writeheader()
    for d in catalog: w.writerow({k: d[k] for k in fields})

# Sort nearest to Moon Base for compact sim JSON
cat_sim = sorted(catalog, key=lambda d: math.hypot(d["world_x"], d["world_z"]))
sim_shadow = [[round(d["world_x"], 1), round(d["world_z"], 1), d["diameter_m"], d["height_m"], d["confidence"]] for d in cat_sim]
with open(os.path.join(PUB_DIR, "orbital_shadow_boulders.json"), "w") as f:
    json.dump({
        "source": "LROC NAC 0.90-1.00 m/px shadow-casting boulders (NOBILE04 M1491660476 + NOBILE01 M1098725033)",
        "tag": "orbital-shadow",
        "coverage_valid_km2": round(cov_valid_km2, 1),
        "coverage_illum_km2": round(cov_illum_km2, 1),
        "total_detected": len(catalog),
        "diameter_range_m": [round(float(dias.min()), 2), round(float(dias.max()), 2)],
        "height_range_m": [round(float(hgts.min()), 2), round(float(hgts.max()), 2)],
        "boulders": sim_shadow,
    }, f)

# Filter old 3 m DTM bumps: REMOVE all DTM bumps inside illuminated orbital-shadow coverage!
# Keep ONLY DTM bumps outside shadow coverage (e.g. macro-shadow pockets), honestly relabeled "dtm-unverified"!
old_dtm = json.load(open(os.path.join(PUB_DIR, "orbital_boulders.json")))["boulders"]
kept_dtm = []
removed_dtm = 0
for bx, bz, bdia, bprom in old_dtm:
    sx = X0 + bx; sy = Y0 - bz
    ix = int(math.floor((sx - COV_X0) / COV_RES))
    iy = int(math.floor((sy - COV_Y0) / COV_RES))
    in_shadow_cov = (0 <= ix < COV_NX and 0 <= iy < COV_NY and cov_grid[iy, ix] == 2)
    if in_shadow_cov:
        removed_dtm += 1
    else:
        kept_dtm.append([bx, bz, bdia, bprom])

print(f"Replaced {removed_dtm}/{len(old_dtm)} v9 DTM bumps inside illuminated shadow coverage; kept {len(kept_dtm)} outside-coverage bumps honestly relabeled 'dtm-unverified'.")
with open(os.path.join(PUB_DIR, "dtm_relief_unverified.json"), "w") as f:
    json.dump({
        "source": "3 m LROC NAC DTM local relief bumps OUTSIDE illuminated shadow-detection coverage (unverified, includes crater rims)",
        "tag": "dtm-unverified",
        "total": len(kept_dtm),
        "boulders": kept_dtm,
    }, f)
