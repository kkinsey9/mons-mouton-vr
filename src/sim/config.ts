// 4th Rock Lunar Rover v8 Engineering Simulation — Provisional Inputs & Editable Constants
// Sources:
//   - /workspace/4th-rock-rover/suspension/layout/SUS-6W-LAYOUT-v1.md §1 (2026-12-13)
//   - /workspace/4th-rock-rover/mass-power-budget.md Rev 15h v30 (l.795)
//   - Carrier, Olhoeft & Mendell (1991), Lunar Sourcebook Ch. 9; Bekker (1969); Wong (2008)

export const LUNAR_GRAVITY = 1.62; // m/s^2 (1/6 g)

// Rover frame: X forward, Y left, Z up, origin on ground under rocker pivot (meters)
export const GEOM = {
  wheelRadius: 0.2286, // 18-inch (457.2 mm) Perseverance-style metal wheel
  baseWheelWidth: 0.2159, // 8.5-inch baseline width (SUS-6W-LAYOUT-v1 §2)
  baseGrouserHeight: 0.012, // 12 mm baseline chevron grousers
  baseGrouserCount: 24, // 24 chevron grousers around 1.436 m circumference (~60 mm pitch)

  // Steer stations X (m): F +611.0 / M -11.6 / R -576.5 mm
  steerX: { front: 0.611, mid: -0.0116, rear: -0.5765 },
  // Steer Y (m): corners ±1039.2 mm (track 2.0784 m), mid ±1123.6 mm (track 2.2472 m)
  steerY: { corner: 1.0392, mid: 1.1236 },
  wheelbase: 1.1875,

  // Pivots (m)
  rockerPivot: { x: 0.0, y: 0.81, z: 0.56 },
  bogiePivot: { x: -0.2941, y: 0.8742, z: 0.433 },

  // Articulation hard stops (rad)
  rockerLimitRad: (12.5 * Math.PI) / 180,
  bogieLimitRad: (26.0 * Math.PI) / 180,

  // Box body: 2.0 x 1.5 x 0.5 m, belly at Z = 0.310 m, top deck at Z = 0.810 m
  bodyBox: { length: 2.0, width: 1.5, height: 0.5, bellyZ: 0.31, topZ: 0.81 },
  // Center through-hole payload bay (0.60 x 0.60 m)
  payloadBay: { width: 0.60, length: 0.60, minCgZ: 0.44, maxCgZ: 0.98 },
} as const;

export interface WheelStationDef {
  id: 'FL' | 'FR' | 'ML' | 'MR' | 'RL' | 'RR';
  side: 'L' | 'R';
  parent: 'rockerL' | 'rockerR' | 'bogieL' | 'bogieR';
  x: number;
  y: number;
  z: number;
}

export const WHEEL_STATIONS: readonly WheelStationDef[] = [
  { id: 'FL', side: 'L', parent: 'rockerL', x: GEOM.steerX.front, y: +GEOM.steerY.corner, z: GEOM.wheelRadius },
  { id: 'FR', side: 'R', parent: 'rockerR', x: GEOM.steerX.front, y: -GEOM.steerY.corner, z: GEOM.wheelRadius },
  { id: 'ML', side: 'L', parent: 'bogieL',  x: GEOM.steerX.mid,   y: +GEOM.steerY.mid,    z: GEOM.wheelRadius },
  { id: 'MR', side: 'R', parent: 'bogieR',  x: GEOM.steerX.mid,   y: -GEOM.steerY.mid,    z: GEOM.wheelRadius },
  { id: 'RL', side: 'L', parent: 'bogieL',  x: GEOM.steerX.rear,  y: +GEOM.steerY.corner, z: GEOM.wheelRadius },
  { id: 'RR', side: 'R', parent: 'bogieR',  x: GEOM.steerX.rear,  y: -GEOM.steerY.corner, z: GEOM.wheelRadius },
] as const;

// Editable mass budget constants (kg)
export const MASS_BUDGET = {
  // Systems baseline v30 (pre-change) from mass-power-budget.md l.795
  baselineCurbKg: 464.955,
  baselineCurbCg: { x: 0.014, y: 0.0, z: 0.545 },

  // PO ruling: 6-wheel 360° swerve already in v30 baseline (3 Krakens per module) -> 0 kg delta
  deltaSteerActuatorsKg: 0.0,

  // Estimated delta: 6 x 18" Perseverance-style machined 7075-T6 Al rim + curved Ti-6Al-4V spokes + chevron grousers
  // (~12.5 kg/wheel vs ~9.5 kg/Tweel => +3.0 kg/wheel x 6 = +18.0 kg at wheel centers Z = 0.2286 m)
  deltaMetalWheelsKg: 18.0,
  deltaMetalWheelsCg: { x: 0.008, y: 0.0, z: GEOM.wheelRadius },

  // Estimated delta: box tub widening (Y ±445.8 -> ±750 mm), wider rocker/bogie outriggers, reinforced beams
  // & through-hole payload ring sized for 500 kg rated payload (vs 337 kg old rating, ~16% growth on ~165 kg structure)
  deltaStructure500kgKg: 26.5,
  deltaStructure500kgCg: { x: 0.0, y: 0.0, z: 0.52 },

  maxPayloadKg: 500,
};

export interface RegolithParams {
  name: string;
  kc: number;        // N/m^(n+1) cohesive sinkage modulus
  kphi: number;      // N/m^(n+2) frictional sinkage modulus
  n: number;         // sinkage exponent
  c: number;         // Pa cohesion
  phiDeg: number;    // deg internal friction angle
  K: number;         // m Janosi-Hanamoto shear deformation modulus
  rho: number;       // kg/m^3 regolith bulk density (top 15 cm)
  slipSinkCoeff: number; // slip-sinkage multiplier (Ding et al. 2011 / Ishigami et al. 2007)
  slipSinkExp: number;   // slip-sinkage exponent
}

// Published South Pole highland loose lunar regolith parameters
// Carrier, Olhoeft & Mendell (1991), Lunar Sourcebook Ch. 9; Wong (2008); Ding et al. (2011)
export const LUNAR_REGOLITH: RegolithParams = {
  name: 'Mons Mouton Highland Regolith (Carrier 1991 / Wong 2008)',
  kc: 1400,          // 0.14 N/cm^2 -> 1400 N/m^2 (Carrier et al. 1991)
  kphi: 820000,      // 0.82 N/cm^3 -> 820 kN/m^3 (Carrier et al. 1991)
  n: 1.0,
  c: 170,            // 0.17 kPa loose highland regolith (Carrier et al. 1991: 0.1-1.0 kPa)
  phiDeg: 35.0,      // 35 deg loose highland regolith (Carrier et al. 1991: 30-50 deg)
  K: 0.010,          // 1.0 cm Janosi-Hanamoto shear deformation modulus (Wong 2008 loose regolith)
  rho: 1500,         // 1.50 g/cm^3 top 15 cm (Carrier et al. 1991)
  slipSinkCoeff: 2.35, // Ding et al. (2011) / Ishigami et al. (2007) lunar wheel slip-sinkage dig-in
  slipSinkExp: 1.15,
};

export interface MitigationConfig {
  wheelWidthM: number;     // 0.2159 (baseline 8.5"), 0.300 (11.8"), 0.350 (13.8")
  grouserHeightM: number;  // 0.012 (baseline), 0.022, 0.028
  grouserCount: number;    // 24 (baseline), 18, 32
  tractionControl: boolean; // per-wheel slip limiting (~18% optimal slip)
  wheelWalking: boolean;    // phased rocker-bogie + swerve inchworm gait
}

export const DEFAULT_MITIGATION: MitigationConfig = {
  wheelWidthM: GEOM.baseWheelWidth,
  grouserHeightM: GEOM.baseGrouserHeight,
  grouserCount: GEOM.baseGrouserCount,
  tractionControl: false,
  wheelWalking: false,
};
