// 4th Rock Lunar Rover v8 Engineering Simulation — Systems v31 PROVISIONAL Inputs
// Sources:
//   - /workspace/4th-rock-rover/calc/sys_curb_rev15h_live_v31_breakdown.csv (PROVISIONAL, metal-wheel config)
//   - /workspace/4th-rock-rover/calc/sys_curb_rev15h_live_v31_output.txt (PROVISIONAL, rated 329 kg)
//   - /workspace/4th-rock-rover/suspension/layout/SUS-6W-LAYOUT-v1.md §1 (2026-12-13)
//   - Carrier, Olhoeft & Mendell (1991), Lunar Sourcebook Ch. 9; Bekker (1969); Wong (2008); Ding et al. (2011)

export const LUNAR_GRAVITY = 1.62; // m/s^2 (1/6 g)

// Rover frame: X forward, Y left, Z up, origin on ground under rocker pivot (meters)
export const GEOM = {
  wheelRadius: 0.2286, // 18-inch (457.2 mm) Perseverance-style metal wheel (Z = 228.6 mm)
  baseWheelWidth: 0.2159, // 8.5-inch baseline width (SUS-6W-LAYOUT-v1 §2)
  baseGrouserHeight: 0.012, // 12 mm baseline chevron grousers
  baseGrouserCount: 24, // 24 chevron grousers around 1.436 m circumference

  // A8 / v31 Steer stations X (m): F +611.0 / M -11.6 / R -576.5 mm
  steerX: { front: 0.611, mid: -0.0116, rear: -0.5765 },
  // Wide box SUS-6W-LAYOUT-v1 Steer Y (m): corners ±1039.2 mm, mid ±1123.6 mm
  steerY: { corner: 1.0392, mid: 1.1236 },
  // Systems v31 A8 narrow-tub wheel contact Y (m): corners ±745.2 mm, mid ±829.6 mm (steer ±735 / ±819.4)
  v31ContactY: { corner: 0.7452, mid: 0.8296 },
  wheelbase: 1.1875,

  // Pivots (m)
  rockerPivot: { x: 0.0, y: 0.81, z: 0.56 },
  bogiePivot: { x: -0.2941, y: 0.8742, z: 0.433 },

  // Articulation hard stops (rad)
  rockerLimitRad: (12.5 * Math.PI) / 180,
  bogieLimitRad: (26.0 * Math.PI) / 180,

  // Box body: 2.0 x 1.5 x 0.5 m, belly at Z = 0.310 m, top deck at Z = 0.810 m
  bodyBox: { length: 2.0, width: 1.5, height: 0.5, bellyZ: 0.31, topZ: 0.81 },
  // Center through-hole payload bay (ICD-STR-TUB-RING-RevD: lid Z 665, low-well Z 450, lid+300 base Z 965)
  payloadBay: { width: 0.60, length: 0.60, minCgZ: 0.40, lowWellZ: 0.45, maxCgZ: 0.965 },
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

export interface MassGroupRow {
  group: string;
  carrier: 'body' | 'rock' | 'bog' | 'stat';
  massKg: number;
  cgMm: { x: number; y: number; z: number };
}

// Exact per-group mass & XYZ CG from /workspace/4th-rock-rover/calc/sys_curb_rev15h_live_v31_breakdown.csv (PROVISIONAL)
export const V31_BREAKDOWN: readonly MassGroupRow[] = [
  { group: 'Tub structure (RevD CAD base)', carrier: 'body', massKg: 35.2900, cgMm: { x: -34.60, y: 0.00, z: 456.6 } },
  { group: 'Battery pack — rear (LiTime 200Ah + tray)', carrier: 'body', massKg: 21.6300, cgMm: { x: -476.50, y: 0.00, z: 488.0 } },
  { group: 'Battery pack — front (LiTime 200Ah + tray)', carrier: 'body', massKg: 21.6300, cgMm: { x: 509.00, y: 0.00, z: 488.0 } },
  { group: 'Electrical base (bus, contactor, harness)', carrier: 'body', massKg: 17.5000, cgMm: { x: 73.29, y: 0.00, z: 400.0 } },
  { group: 'Navigation base (ZED 2i, Orin, Pigeon)', carrier: 'body', massKg: 2.0000, cgMm: { x: 150.00, y: 0.00, z: 480.0 } },
  { group: 'Belly UHMW skid (base)', carrier: 'body', massKg: 1.1000, cgMm: { x: 0.00, y: 0.00, z: 312.0 } },
  { group: 'ICD-11 payload feet hardware (base)', carrier: 'body', massKg: 0.9500, cgMm: { x: -10.00, y: 0.00, z: 665.0 } },
  { group: 'Body deltas: diff bar/links, lid/tub/elec/nav RevD-v30', carrier: 'body', massKg: 82.7667, cgMm: { x: -32.44, y: 0.00, z: 465.0 } },
  { group: 'Rocker assemblies (RB-101/103/106, saddles, front C6)', carrier: 'rock', massKg: 28.1920, cgMm: { x: 102.56, y: 0.00, z: 565.0 } },
  { group: 'Bogie assemblies (RB-102/107, mid/rear C6)', carrier: 'bog', massKg: 16.7380, cgMm: { x: -272.32, y: 0.00, z: 566.0 } },
  { group: 'Wheel modules x6 (B2W steer/drive, TS-01, slip hubs, limiters)', carrier: 'stat', massKg: 162.0380, cgMm: { x: 7.63, y: 0.00, z: 595.0 } },
  { group: 'Metal wheels x6 (18x8.5 Al 6061-T6 grousered, SUS §6.1 [E])', carrier: 'stat', massKg: 84.0000, cgMm: { x: 7.63, y: 0.00, z: 228.6 } },
] as const;

// Systems v31 PROVISIONAL metal-wheel baseline constants
export const MASS_BUDGET = {
  provisionalLabel: 'Systems v31 PROVISIONAL',
  curbMassKg: 473.8347, // exact sum of V31_BREAKDOWN (473.835 kg; +8.880 kg vs v30 Tweel)
  curbCgNominalM: { x: -0.00299, y: 0.0, z: 0.4762 },
  curbCgWorstModXM: { x: -0.00695, y: 0.0, z: 0.4762 }, // -3.96 mm worst-case module X shift
  // Conservative PD-016/v31 tip-envelope curb Z (m) that reproduces v31 output Z=758.8@Zp=965 & Z=494.4@Zp=450
  curbCgTipEnvelopeZM: 0.5413,
  ratedPayloadKg: 329, // PROVISIONAL (wheel-load limited at 142.22 kg static L-rear)
  maxTestPayloadKg: 500, // unrated test case above 329 kg rating
  // Per-carrier curb split for cannon-es rigid bodies (sum = 473.835 kg):
  // Rocker carries 1/2 rocker asm + 1 wheel module + 1 metal wheel per side
  rockerSideMassKg: 28.192 / 2 + (162.038 + 84.0) / 6, // 55.102 kg/side
  // Bogie carries 1/2 bogie asm + 2 wheel modules + 2 metal wheels per side
  bogieSideMassKg: 16.738 / 2 + (162.038 + 84.0) / 3,  // 90.382 kg/side
  // Chassis body carries remaining 182.867 kg + payload
} as const;

export interface RegolithParams {
  name: string;
  kc: number;
  kphi: number;
  n: number;
  c: number;
  phiDeg: number;
  K: number;
  rho: number;
  slipSinkCoeff: number;
  slipSinkExp: number;
}

// Published South Pole highland loose lunar regolith parameters
// Carrier, Olhoeft & Mendell (1991), Lunar Sourcebook Ch. 9; Wong (2008); Ding et al. (2011)
export const LUNAR_REGOLITH: RegolithParams = {
  name: 'Mons Mouton Highland Regolith (Carrier 1991 / Wong 2008)',
  kc: 1400,
  kphi: 820000,
  n: 1.0,
  c: 170,
  phiDeg: 35.0,
  K: 0.010,
  rho: 1500,
  slipSinkCoeff: 2.35,
  slipSinkExp: 1.15,
};

export interface MitigationConfig {
  wheelWidthM: number;
  grouserHeightM: number;
  grouserCount: number;
  tractionControl: boolean;
  wheelWalking: boolean;
}

export const DEFAULT_MITIGATION: MitigationConfig = {
  wheelWidthM: GEOM.baseWheelWidth,
  grouserHeightM: GEOM.baseGrouserHeight,
  grouserCount: GEOM.baseGrouserCount,
  tractionControl: false,
  wheelWalking: false,
};
