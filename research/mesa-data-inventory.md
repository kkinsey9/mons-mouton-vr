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
