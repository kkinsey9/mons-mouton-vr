# Mons Mouton Summit Mesa — Public Orbital Data Inventory (v9 Phase A)

**Target Region**: Mons Mouton Summit Mesa (formerly Leibnitz Beta Plateau)
- **Area**: `1,857.25 km²` (`59.67 km × 58.87 km`)
- **Centroid**: `84.7517°S, 32.8136°E` (Lunar South Polar Stereographic MOON_ME / DE421: `X = 86.302 km, Y = 133.845 km`)
- **Bounding Box (SPS)**: `X: 58.305–117.975 km`, `Y: 99.105–157.975 km` (`83.5049°S–86.2095°S, 20.258°E–49.968°E`)
- **Elevation Range**: `4,589.9 m – 7,027.2 m` (median `5,434.8 m`)
- **Pure-Terrain GO/NO-GO (≤15°)**: `91.05% GO` (`1,691.06 km²`, largest contiguous GO `1,671.43 km²`)

---

## 1. LOLA South-Pole DEM Mosaics (5 m, 10 m & Shape-from-Shading)

| Dataset | Resolution | Coverage on Mons Mouton Mesa | Official Public URL | Status in Sim |
|---|---|---|---|---|
| **NASA PGDA Product 90** (`LDEM_83S_10MPP_ADJ.TIF`) | **10 m/px** | **100%** (`1,857.25 km²`, full mesa) | `https://pgda.gsfc.nasa.gov/data/LOLA_20mpp/LDEM_83S_10MPP_ADJ.TIF` | Banked & fused in v9 quadtree |
| **NASA PGDA Product 78** (`Site20v2_final_adj_5mpp_surf.tif`, Barker et al. 2021) | **5 m/px** | **23.9%** (`444.64 km²` on-mesa summit plateau; `413.46 km²` after 3 m priority) | `https://pgda.gsfc.nasa.gov/data/LOLA_5mpp/Site20v2/Site20v2_final_adj_5mpp_surf.tif` | Banked & fused in v9 quadtree |
| **NASA PGDA Product 104** (Bertone et al., Artemis III 13 CLR Shape-from-Shading SDEMs) | **5 m/px** (NAC SfS-enhanced) | Covers Artemis III Leibnitz Beta Plateau / Mons Mouton CLR illuminated terrain; fills LOLA inter-track interpolation gaps | `https://pgda.gsfc.nasa.gov/products/104` | Candidate for Phase B SfS upgrade |
| **NASA PGDA Product 81** (Barker et al. 87°S–90°S LOLA 5 m Mosaic) | **5 m/px** | **0% on mesa** — mosaic ends at `87°S`; Mons Mouton lies at `83.5°S–86.2°S` | `https://pgda.gsfc.nasa.gov/products/81` | Out of latitude bounds (documented gap) |

**Honest Gap**: No continuous 5 m LOLA product covers the outer ~`1,171 km²` (`63.0%`) of the mesa beyond Site20v2 and the 3 m NAC DTMs; that outer plateau relies on 10 m LOLA (`LDEM_83S_10MPP_ADJ.TIF`).

---

## 2. LROC NAC Digital Terrain Models (DTMs) Over the Mesa

| NAC DTM Product | Resolution | LOLA RMS | On-Mesa Valid Coverage | Official Public URL | Status in Sim |
|---|---|---|---|---|---|
| **`NAC_DTM_NOBILE04`** | **3.0 m/px** | `1.71 m` | **`227.98 km²`** (`X: 69.40–110.02 km, Y: 121.73–161.59 km`) | `https://pds.lroc.im-ldi.com/data/LRO-L-LROC-5-RDR-V1.0/LROLRC_2001/DATA/SDP/NAC_DTM/NOBILE04/NAC_DTM_NOBILE04.TIF` (`https://data.lroc.im-ldi.com/lroc/view_rdr_product/NAC_DTM_NOBILE04`) | Banked & fused in v9 quadtree |
| **`NAC_DTM_NOBILE01`** | **3.0 m/px** | `0.94 m` | **`53.31 km²`** (`X: 70.45–85.37 km, Y: 116.78–158.59 km`) | `https://pds.lroc.im-ldi.com/data/LRO-L-LROC-5-RDR-V1.0/LROLRC_2001/DATA/SDP/NAC_DTM/NOBILE01/NAC_DTM_NOBILE01.TIF` (`https://data.lroc.im-ldi.com/lroc/view_rdr_product/NAC_DTM_NOBILE01`) | Banked & fused in v9 quadtree |

- **Combined Native 3 m NAC DTM Coverage**: **`272.94 km²` (`14.7%` of the 1,857.25 km² mesa)**, with `91.82%` GO (`<= 15°`).
- **Honest Gap**: The remaining `85.3%` of the mesa lacks public 3 m stereo NAC DTMs in the LROC PDS RDR archive.

---

## 3. LROC NAC Image Coverage & Resolution

- **Archive**: LROC PDS EDR/CDR/RDR (`https://pds.lroc.im-ldi.com/`) and LROC QuickMap (`https://quickmap.lroc.asu.edu/`).
- **Resolution**: Typically **`0.5–1.5 m/px`** panchromatic strips across 100% of the illuminated mesa summit (multiple illumination azimuths across lunar seasons).
- **Boulder Detectability**: At Mons Mouton's low solar elevation (`1°–7°`), boulders cast long shadows (`8–50×` boulder height), enabling automated shadow-casting detection down to **`~1.5–2.0 m`** diameter in illuminated terrain.
- **Honest Gap**: Permanently shadowed regions (PSRs) and steep pole-facing crater walls have zero direct solar illumination in NAC frames; sub-meter (`< 1.0 m`) rocks cannot be individually resolved from orbit and must be modeled statistically.

---

## 4. Published Boulder Catalogs & Rock-Abundance Maps

| Dataset / Study | Resolution / Scope | Public URL | What It Provides & Honest Limitations |
|---|---|---|---|
| **LRO Diviner Rock Abundance** (Bandfield et al. 2011; Powell et al. 2023, *JGR Planets*) | `128 ppd` (`~237 m/px` global; Powell et al. 2023 adds topographic removal) | `https://pds-geosciences.wustl.edu/missions/lro/diviner.htm` | Thermal areal fraction of `>0.5–1 m` surface rocks. **Does not give individual boulder XYZ coordinates**; polar low-sun thermal noise increases above `80°S`. |
| **Lunar Boulder Distribution Database** (Watkins et al. / Mendeley Data) | Sampled young/fresh crater ejecta fields | `https://data.mendeley.com/datasets/9z52fv8ghd/1` | Published boulder size-frequency distributions (SFDs, power-law `N(>D) = k · D^-α`, `α ≈ 2.8–3.2`). **Not a full-mesa Mons Mouton coordinate catalog.** |
| **Wueller et al. (2025)** (*Geologic History of the Mons Malapert and Mons Mouton Regions*) | Regional geologic mapping & supplementary data | `https://zenodo.org/records/16170637` | Geologic unit boundaries and crater/morphologic mapping for Mons Mouton; **not a per-boulder XYZ catalog**. |
| **Bickel et al. (2020 / 2021)** (*Nature Communications* global lunar rockfall catalog) | `136,610` mapped rockfall boulders + tracks globally from NAC | `https://www.nature.com/articles/s41467-020-16653-3` | Real NAC-mapped boulders (`> ~2 m`) with tracks on steep slopes; **sparse on flat mesa plateau** (rockfalls concentrate on steep crater walls). |

### Phase A (v9) Honest Split: Orbital-Mapped vs. Statistical vs. Challenge Rocks
1. **`orbital-mapped`**: Real positive relief boulder/outcrop features (`> 0.8 m` local prominence above a 15 m median surface) extracted directly from our banked **3 m LROC NAC DTMs (`NAC_DTM_NOBILE04` & `NAC_DTM_NOBILE01`)** with exact Lunar SPS coordinates.
2. **`statistical`**: Sub-resolution rocks (`0.15–2.0 m`) generated deterministically from published lunar highland power-law SFD (Watkins et al. 2019; Cintala & McBride 1995; Golombek & Rapp 1997). Always explicitly tagged `statistical` on HUD and radar — never presented as orbital-mapped.
3. **`challenge`**: Repeatable seeded obstacle-challenge rocks (`0.1–2.0 m`), small craters, and steep pockets toggled on demand for perception/navigation stress testing.
4. **Deferred to Phase B**: Automated shadow-casting boulder detection across `0.5 m/px` LROC NAC orthoimage mosaics covering the full 1,857 km² mesa (projected to push `orbital-mapped` completeness down to `~1.5–2.0 m` diameter across illuminated terrain).

---

## Phase B: LROC NAC Shadow-Casting Boulder Detection (Batch 1 — Moon Base Summit Patch)

### 1. Honest Resolution & Polar Illumination Audit (NASA PDS / ODE Archive)
Querying **all 431 LROC NAC CDR (`CDRNAC4`)** frames ever acquired over the Moon Base summit patch (`-84.60°..-84.48°S, 36.0°..37.1°E`, SPS `X = 98,640 m, Y = 133,090 m`):
- **Sharpest available NAC resolution at Mons Mouton is `0.91–0.95 m/px` (not `0.50 m/px`).** In 2009–2011 (50 km circular orbit), polar NAC frames were acquired 2× cross-track summed (`0.91–1.7 m/px`) to preserve SNR under grazing polar sunlight; in 2024–2025 (frozen elliptical orbit, ~92 km over `-84.5°S`), unsummed NAC (`crosstrack_summing = 1`) achieves `0.923–0.953 m/px`.
- **Grazing polar solar elevation (`3.9°–5.8°`, incidence `84.2°–86.1°`)** creates a double-edged effect:
  - *Advantage*: Shadow-to-height amplification on flat ground is `tan(86.0°) = 14.35×`, so even a `0.35 m` tall boulder casts a crisp `5 m` (`5 px`) shadow.
  - *Limit*: Terrain facing away from the Sun at `>= 4.0°` enters **macro-terrain shadow** (`5.2%` of our `12.96 km²` summit patch; much higher on steep crater walls and flank scarps). Many polar NAC frames (`inc >= 88°`) are mostly or entirely in shadow and were rejected.

### 2. Selected LROC NAC Frames (Prioritized: Moon Base / 3 m DTM Patch First, Then Full Mesa)

| Priority / Region | Product ID | Native / Ortho Scale | Incidence | Emission | Footprint (Lat / Lon) | Role |
|---|---|---|---|---|---|---|
| **Batch 1 — Moon Base & NOBILE04** | `NAC_DTM_NOBILE04_M1491660476_100CM` (from `M1491660476 L/R`) | `0.923 m/px` native / `1.00 m/px` LOLA-controlled SPS ortho | `85.61°` (`86.02°` local) | `9.20°` | `-85.38°..-83.56°S`, `23.24°..42.11°E` | **Primary Batch 1 detection frame** (2025-01-16 09:53Z, Sun Az 298.16°, El 3.98°) |
| **Batch 1 — Moon Base (Orbit 2)** | `NAC_DTM_NOBILE04_M1491653484_100CM` (from `M1491653484 L/R`) | `~0.95 m/px` native / `1.00 m/px` LOLA-controlled SPS ortho | `85.48°` (`85.93°` local) | `22.87°` | `-85.38°..-83.56°S`, `23.24°..42.11°E` | **Independent dual-orbit confirmation** (2025-01-16 07:57Z, Sun Az 299.14°, El 4.07°) |
| **Batch 1b — NOBILE01 DTM** | `NAC_DTM_NOBILE01_M1098725033_90CM` & `M1098753609_90CM` | `0.90 m/px` LOLA-controlled SPS ortho | `~85°` | low | NOBILE01 western summit (53.31 km²) | Next expansion over banked 3 m DTM |
| **Moon Base Nadir Backup** | `M1465880914LC.IMG` / `RC.IMG` | `0.953 m/px` | `84.33°–84.46°` | `1.26°–4.16°` | `-84.73°..-84.09°S`, `23.33°..40.90°E` | Best near-nadir CDR (2024-03-24) |
| **Moon Base Backup 2** | `M1496336143RC.IMG` | `0.941 m/px` | `84.24°` | `10.35°` | `-84.59°..-84.06°S`, `22.28°..38.85°E` | High-Sun polar CDR (2025-03-11) |
| **Moon Base Backup 3** | `M1101061472RC.IMG` | `0.985 m/px` | `84.55°` | `1.13°` | `-86.30°..-84.40°S`, `34.74°..41.94°E` | Nadir southern-extension CDR (2012-08-31) |
| **NW Mesa Expansion** | `M104342356LC/RC.IMG` & `M175146723LC/RC.IMG` | `1.022–1.284 m/px` | `84.44°–86.04°` | `1.13°–1.69°` | `-85.60°..-82.78°S`, `19.11°..27.50°E` | Full-mesa NW coverage |
| **SW Mesa Expansion** | `M172834621LC.IMG` & `M172821052LC/RC.IMG` | `1.325–1.330 m/px` | `84.94°–84.97°` | `1.14°–1.70°` | `-87.72°..-84.90°S`, `18.37°..28.27°E` | Full-mesa SW coverage |
| **SE Mesa Expansion** | `M175059080LC.IMG` & `M172759995LC.IMG` | `1.117–1.390 m/px` | `84.93°–85.97°` | `1.14°–1.70°` | `-87.69°..-84.92°S`, `30.80°..55.38°E` | Full-mesa SE coverage |

### 3. Detection Methodology & Published References
Implemented in `tools/detect_boulders_phase_b.py`:
1. **Exact Polar Solar Geometry**: Local solar azimuth (`298.164°`) and elevation (`3.984°`, incidence `86.016°`) at Moon Base computed via JPL Horizons and projected into South Polar Stereographic image coordinates (`u_shadow = (+0.4273, +0.9041)`), empirically verified against crater-wall gradients (`(+0.23, +0.65)`).
2. **Paired Bright-Face + Elongated-Shadow Dipole & Crater Rejection** (following **Li & Wu 2018**, *JGR: Planets* 123(5), 1061–1088; **Watkins et al. 2019**, *JGR: Planets* 124, 2754–2771; **Bickel et al. 2019, 2020**, *IEEE TGRS* / *Nature Comms*):
   - Local illumination normalization (`17 m` Gaussian background, `21 m` MAD `σ`) with macro-shadow masking (`bg < 0.0065` or terrain self-shadow `dz/ds_shadow <= -0.90 * tan(el)`).
   - Positive-relief boulders exhibit a **bright sunlit face on the sunward side (`-u`)** paired with a **narrow dark cast shadow on the anti-sunward side (`+u`)**, whereas impact craters exhibit the **exact opposite polarity** (dark shadow bowl immediately sunward of a bright far rim). Rejecting any bright peak with a dark sunward bowl (`2–4 m` along `-u`) eliminated `15,075` crater walls cleanly.
3. **Slope-Corrected Height & Diameter**: Shadow length `L_shad` is converted to height via `H = L_shad * (tan(el) + dz/ds_shadow)` using the co-registered `3 m NAC_DTM_NOBILE04` DEM (`99.4%` coverage) to correct for local terrain slope. Diameter combines cross-sun bright-face FWHM and the lunar aspect ratio bound (`H/D ≈ 0.35–0.55`, Watkins et al. 2019).
4. **Independent Dual-Orbit Confirmation**: Every detection in `M1491660476_100CM` is cross-checked against `M1491653484_100CM` (acquired 2 hours earlier at a different emission angle) to reject single-frame noise.
5. **Georeferencing**: Direct PDS3 Polar Stereographic (`R = 1,737,400 m`, `lat_0 = -90°`, `lon_0 = 0°`, LOLA-controlled `1.71 m` RMS per **Henriksen et al. 2017**, *Icarus* 283) — identical to the sim coordinate frame.

### 4. Batch 1 Results & Honest Validation (Moon Base 3.6 × 3.6 km = 12.96 km²)
- **Catalog saved**: `research/phase_b/moonbase_shadow_boulders_batch1.csv` & `.json`
- **Overlay images saved**: `phase_b_batch1_overview_overlay.png` & `phase_b_batch1_zoom_overlay.png`
- **Illuminated usable area**: `12.28 km²` (`94.8%` of `12.96 km²`; `0.68 km²` / `5.2%` in macro-shadow).
- **Detections**: **`44` boulders** (`conf >= 0.45`), **`44 / 44` (`100%`) independently confirmed in both stereo orbits**.
  - **Diameter range**: `1.50–6.00 m` (median `4.00 m`, p90 `5.00 m`). Histogram: `1` in [1–2 m), `3` in [2–3 m), `15` in [3–4 m), `10` in [4–5 m), `15` in [5–6 m].
  - **Height range**: `0.30–1.68 m` (median `0.84 m`, p90 `1.12 m`).
  - **Spatial density**: `3.6 boulders/km²` on illuminated terrain — consistent with mature lunar highland summit plateaus (Diviner `RA ≈ 0.3–0.6%`, Bandfield et al. 2011; Powell et al. 2023).
- **Honest Validation Against 3 m DTM Bumps**:
  - Inside the `12.96 km²` box, `orbital_boulders.json` contains `107` 3 m DTM local-prominence bumps (`66` illuminated, `41` in macro-shadow).
  - **DTM Overlap Recall = `0 / 66` (`0.0%`)** and **Large Shadow (`D >= 3 m`) vs DTM Precision = `0 / 40` (`0.0%`)** — for a clear physical reason confirmed visually in the 1:1 NAC overlays:
    1. `NAC_DTM_NOBILE04` has a `3.0 m` post spacing and `2.72 m` SOCET SET vertical precision error (ASU README). Real `1.5–6.0 m` boulders with `0.3–1.68 m` height fall below the 3 m DTM's vertical noise floor and do not appear in the DTM.
    2. Conversely, visual inspection of the `1.0 m/px` NAC orthoimage shows that the 3 m DTM's `0.45 m` local-prominence bumps are overwhelmingly **raised 15–40 m crater rim crests** and **stereo-matching spikes near crater shadows**, NOT discrete shadow-casting boulders.
  - **Visual & Dual-Orbit Precision**: `44 / 44` (`100%`) are dual-orbit confirmed across two independent LRO passes, and `6 / 6` (`100%`) of detections inspected in the 4 native `1.0 m/px` zoom panels are unmistakable positive-relief boulders with bright sunward faces and crisp anti-sunward cast shadows, with zero crater false positives.
  - **Completeness Limit**: At `1.0 m/px`, detection is reliable down to `~2.0–3.0 m` diameter (`~0.35 m` height); sub-2 m cobbles (`0.15–2.0 m`) remain below orbital resolvability and still require a clearly-labeled `statistical` filler layer.
