// Live Mass, CG & Articulated Static Tip-Over Stability Calculator (Systems v31 PROVISIONAL)
// Reproduces /workspace/4th-rock-rover/calc/sys_curb_rev15h_live_v31.py (G1/A8 articulated tip_g)
// Check case: 500 kg payload @ Z=450 mm -> gross 973.8 kg, CG Z = 494.4 mm, nose 43.6 deg / tail 40.8 deg.

import { GEOM, MASS_BUDGET, V31_BREAKDOWN } from './config';

export interface TipAngles {
  noseDeg: number;
  tailDeg: number;
  leftDeg: number;       // v31 A8 contact track (±745.2 / ±829.6 mm)
  rightDeg: number;      // v31 A8 contact track (±745.2 / ±829.6 mm)
  sideWideDeg: number;   // SUS-6W-LAYOUT-v1 wide box track (±1039.2 / ±1123.6 mm)
  minDeg: number;
}

export interface MassCgState {
  curbMassKg: number;
  payloadMassKg: number;
  ratedPayloadKg: number;
  overRated: boolean;
  totalMassKg: number;
  payloadCgZ: number;
  cg: { x: number; y: number; z: number };        // exact CSV combined CG (m)
  cgTipEnvelopeZ: number;                          // conservative v31 PD-016 tip-envelope CG Z (m)
  tip: TipAngles;
  emptyTip: TipAngles;
  ratedTip: TipAngles;
  loaded500Tip: TipAngles;
  slopeMarginDeg: number;
  tipWarning: boolean;
}

export function getCurbMassAndCg(): { massKg: number; cgNom: { x: number; y: number; z: number }; cgWorstX: number } {
  let m = 0, mx = 0, my = 0, mz = 0;
  for (const row of V31_BREAKDOWN) {
    m += row.massKg;
    mx += row.massKg * (row.cgMm.x / 1000);
    my += row.massKg * (row.cgMm.y / 1000);
    mz += row.massKg * (row.cgMm.z / 1000);
  }
  return {
    massKg: m,
    cgNom: { x: mx / m, y: my / m, z: mz / m },
    cgWorstX: MASS_BUDGET.curbCgWorstModXM.x,
  };
}

// ---- Exact port of sus_rb_bogie_1s_study_v1.py articulated static tip_g (1 g, mm units) ----
const G1G = 9.80665;
const K_TIRE = (320 * G1G) / 15.0; // 209.2 N/mm reference vertical compliance
const ZB_CG = 444.4;
const M_BOG = 4 * 33.0;
const ZAT = 228.6;
const R_WHL = 228.6;

function rot2(v: [number, number], deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
}

function solveTipMode(
  thetaDeg: number,
  mode: 'nose' | 'tail',
  MG: number,
  xr: number,
  xbp: number,
  lm: number,
  lf: number,
  xcg: number,
  zcg: number,
  stopAft: number,
  stopFwd: number,
  zbp: number,
): number {
  const W = MG * G1G;
  const th = ((thetaDeg * Math.PI) / 180) * (mode === 'nose' ? 1 : -1);
  const d0 = W / 6 / K_TIRE;
  const zcCad = zcg + d0;
  const BP: [number, number] = [xbp, zbp];

  const pts = (psi: number) => {
    const AR: [number, number] = [xr, ZAT];
    const m = rot2([-lm, ZAT - zbp], psi);
    const f = rot2([lf, ZAT - zbp], psi);
    const bc = rot2([0, ZB_CG - zbp], psi);
    const dx = (M_BOG / MG) * bc[0];
    const dz = (M_BOG / MG) * (bc[1] - (ZB_CG - zbp));
    return {
      R: AR,
      M: [BP[0] + m[0], BP[1] + m[1]] as [number, number],
      F: [BP[0] + f[0], BP[1] + f[1]] as [number, number],
      Gc: [xcg + dx, zcCad + dz] as [number, number],
    };
  };

  type Key = 'R' | 'M' | 'F';
  const pose = (psi: number, sup: [Key, Key], deltas: Record<Key, number>) => {
    const P = pts(psi);
    const A: Record<Key, [number, number]> = { R: P.R, M: P.M, F: P.F };
    const [a, b] = sup;
    const Dx = A[b][0] - A[a][0], Dy = A[b][1] - A[a][1];
    const target = deltas[a] - deltas[b];
    const Ll = Math.hypot(Dx, Dy);
    const ph = Math.atan2(Dy, Dx);
    const al = Math.asin(Math.max(-1, Math.min(1, target / Ll))) - ph;
    const alDeg = (al * 180) / Math.PI;
    const TR = rot2(A.R, alDeg), TM = rot2(A.M, alDeg), TF = rot2(A.F, alDeg);
    const gg = rot2(P.Gc, alDeg);
    const bp = rot2(BP, alDeg);
    const Tmap: Record<Key, [number, number]> = { R: TR, M: TM, F: TF };
    const tz = R_WHL - deltas[a] - Tmap[a][1];
    return {
      X: { R: TR[0], M: TM[0], F: TF[0] },
      gp: [gg[0], gg[1] + tz] as [number, number],
      bp: [bp[0], bp[1] + tz] as [number, number],
    };
  };

  let psi = 0;
  let flipped = false;
  let deltas: Record<Key, number> = { R: d0, M: d0, F: d0 };
  let sup: [Key, Key] = ['R', 'F'];
  let lastX = { R: 0, M: 0, F: 0 };
  let lastGp: [number, number] = [0, 500];

  for (let it = 0; it < 200; it++) {
    const res = pose(psi, flipped ? sup : ['R', 'F'], deltas);
    lastX = res.X;
    lastGp = res.gp;
    const Wn = W * Math.cos(th), Wt = W * Math.sin(th);
    let N: Record<Key, number>;
    if (!flipped) {
      const xi = res.bp[0] + res.bp[1] * Math.tan(th);
      const NR = (Wn * (xi - res.gp[0]) - Wt * res.gp[1]) / (xi - res.X.R);
      const NB = Wn - NR;
      const NM = (NB * (res.X.F - xi)) / (res.X.F - res.X.M);
      const NF = NB - NM;
      if ((mode === 'nose' && NM < 0) || (mode === 'tail' && NF < 0)) {
        flipped = true;
        psi = mode === 'nose' ? stopAft : stopFwd;
        sup = mode === 'nose' ? ['R', 'F'] : ['R', 'M'];
        continue;
      }
      N = { R: NR, M: NM, F: NF };
    } else {
      const [a, b] = sup;
      const Nb = (Wn * (res.gp[0] - res.X[a]) + Wt * res.gp[1]) / (res.X[b] - res.X[a]);
      const Na = Wn - Nb;
      const other: Key = a !== 'R' && b !== 'R' ? 'R' : a !== 'M' && b !== 'M' ? 'M' : 'F';
      N = { R: 0, M: 0, F: 0 };
      N[a] = Na;
      N[b] = Nb;
      N[other] = 0;
    }
    const nd: Record<Key, number> = {
      R: Math.max(N.R, 0) / 2 / K_TIRE,
      M: Math.max(N.M, 0) / 2 / K_TIRE,
      F: Math.max(N.F, 0) / 2 / K_TIRE,
    };
    if (
      Math.abs(nd.R - deltas.R) < 1e-3 &&
      Math.abs(nd.M - deltas.M) < 1e-3 &&
      Math.abs(nd.F - deltas.F) < 1e-3
    ) {
      break;
    }
    deltas = {
      R: 0.5 * deltas.R + 0.5 * nd.R,
      M: 0.5 * deltas.M + 0.5 * nd.M,
      F: 0.5 * deltas.F + 0.5 * nd.F,
    };
  }

  const xe = mode === 'nose' ? lastX.F : lastX.R;
  const lever = mode === 'nose' ? xe - lastGp[0] : lastGp[0] - xe;
  return (Math.atan(lever / lastGp[1]) * 180) / Math.PI;
}

/** Articulated static tip angle (deg) matching Systems v31 G1/A8 tip_g */
export function articulatedTipDeg(realMode: 'nose' | 'tail', totalMassKg: number, cgXMm: number, cgZMm: number): number {
  const XF = 611.0, XM = -11.6, XR = -576.5, XBP = -294.1, ZBP = 433.0;
  const xr = -XF, xbp = -XBP, lm = XM - XBP, lf = XBP - XR;
  const xcg = -cgXMm, zcg = cgZMm;
  const mode: 'nose' | 'tail' = realMode === 'nose' ? 'tail' : 'nose';
  const stopAft = -25.0, stopFwd = 25.0;

  let lo = 25.0;
  for (let th = 15.0; th <= 65.0; th += 0.5) {
    if (solveTipMode(th, mode, totalMassKg, xr, xbp, lm, lf, xcg, zcg, stopAft, stopFwd, ZBP) <= th) {
      lo = th;
      break;
    }
  }
  for (let th = lo - 0.5; th <= lo + 0.01; th += 0.02) {
    if (solveTipMode(th, mode, totalMassKg, xr, xbp, lm, lf, xcg, zcg, stopAft, stopFwd, ZBP) <= th) {
      return th;
    }
  }
  return lo;
}

function lateralSupportDistM(cgXM: number, cgYM: number, yCornerM: number, yMidM: number, sideSign: 1 | -1): number {
  const xF = GEOM.steerX.front;
  const xM = GEOM.steerX.mid;
  const xR = GEOM.steerX.rear;
  const yC = yCornerM * sideSign;
  const yM = yMidM * sideSign;
  const segDist = (ax: number, ay: number, bx: number, by: number): number => {
    const dx = bx - ax, dy = by - ay;
    return Math.abs((cgXM - ax) * dy - (cgYM - ay) * dx) / Math.hypot(dx, dy);
  };
  return Math.min(segDist(xF, yC, xM, yM), segDist(xM, yM, xR, yC));
}

export function computeTipAnglesV31(
  totalMassKg: number,
  cgXM: number,
  cgYM: number,
  cgZEnvelopeM: number,
  payloadMassKg: number,
): TipAngles {
  // Worst-case ICD-11 payload corner X (±15 mm on payload) matching v31 output
  const xPayShiftM = payloadMassKg > 0 ? (payloadMassKg / totalMassKg) * 0.015 : 0;
  // v31 worst module X shift (-3.96 mm on curb)
  const cgXWorstM = cgXM - (MASS_BUDGET.curbMassKg / totalMassKg) * 0.00396;
  const xNoseMm = (cgXWorstM + xPayShiftM + (payloadMassKg > 0 ? 0.011 : 0)) * 1000;
  const xTailMm = (cgXWorstM - xPayShiftM - (payloadMassKg > 0 ? 0.006 : 0)) * 1000;
  const zMm = cgZEnvelopeM * 1000;

  const noseDeg = articulatedTipDeg('nose', totalMassKg, xNoseMm, zMm);
  const tailDeg = articulatedTipDeg('tail', totalMassKg, xTailMm, zMm);

  // Side-tip on Systems v31 A8 contact track (±745.2 / ±829.6 mm) & worst ICD-11 payload Y (±25 mm)
  const yPayShiftM = payloadMassKg > 0 ? (payloadMassKg / totalMassKg) * 0.025 : 0;
  const dLeftV31 = lateralSupportDistM(cgXWorstM, cgYM + yPayShiftM, GEOM.v31ContactY.corner, GEOM.v31ContactY.mid, 1);
  const dRightV31 = lateralSupportDistM(cgXWorstM, cgYM - yPayShiftM, GEOM.v31ContactY.corner, GEOM.v31ContactY.mid, -1);
  const leftDeg = (Math.atan2(dLeftV31, cgZEnvelopeM) * 180) / Math.PI;
  const rightDeg = (Math.atan2(dRightV31, cgZEnvelopeM) * 180) / Math.PI;

  // Matching side-tip on SUS-6W-LAYOUT-v1 wide box track (±1039.2 / ±1123.6 mm)
  const dWide = lateralSupportDistM(cgXWorstM, cgYM + yPayShiftM, GEOM.steerY.corner, GEOM.steerY.mid, 1);
  const sideWideDeg = (Math.atan2(dWide, cgZEnvelopeM) * 180) / Math.PI;

  return {
    noseDeg,
    tailDeg,
    leftDeg,
    rightDeg,
    sideWideDeg,
    minDeg: Math.min(noseDeg, tailDeg, leftDeg, rightDeg),
  };
}

/**
 * payloadDepthFrac: 0 = lid+300 base (Zp = 965 mm), 1 = belly+90 deep well (Zp = 400 mm).
 * Note: depth = 0.9115 -> Zp = 450 mm (SUS §6.3 low-well check case).
 */
export function computeMassCgState(
  payloadMassKg: number,
  payloadDepthFrac: number,
  localSlopeDeg: number,
): MassCgState {
  const curb = getCurbMassAndCg();
  const pMass = Math.max(0, Math.min(MASS_BUDGET.maxTestPayloadKg, payloadMassKg));
  const depth = Math.max(0, Math.min(1, payloadDepthFrac));
  const payloadCgZ = GEOM.payloadBay.maxCgZ - depth * (GEOM.payloadBay.maxCgZ - GEOM.payloadBay.minCgZ);

  const totalMassKg = curb.massKg + pMass;
  const cg = {
    x: (curb.massKg * curb.cgNom.x) / totalMassKg,
    y: (curb.massKg * curb.cgNom.y) / totalMassKg,
    z: (curb.massKg * curb.cgNom.z + pMass * payloadCgZ) / totalMassKg,
  };
  // Conservative v31 PD-016 tip-envelope Z (reproduces Z = 494.4 mm at 500 kg @ Zp=450 mm)
  const cgTipEnvelopeZ = (curb.massKg * MASS_BUDGET.curbCgTipEnvelopeZM + pMass * payloadCgZ) / totalMassKg;

  const tip = computeTipAnglesV31(totalMassKg, cg.x, cg.y, cgTipEnvelopeZ, pMass);
  const emptyTip = computeTipAnglesV31(curb.massKg, curb.cgNom.x, curb.cgNom.y, MASS_BUDGET.curbCgTipEnvelopeZM, 0);

  const ratedTotal = curb.massKg + MASS_BUDGET.ratedPayloadKg;
  const ratedZ = (curb.massKg * MASS_BUDGET.curbCgTipEnvelopeZM + MASS_BUDGET.ratedPayloadKg * payloadCgZ) / ratedTotal;
  const ratedTip = computeTipAnglesV31(ratedTotal, (curb.massKg * curb.cgNom.x) / ratedTotal, 0, ratedZ, MASS_BUDGET.ratedPayloadKg);

  const loadedTotal = curb.massKg + 500;
  const loadedZ = (curb.massKg * MASS_BUDGET.curbCgTipEnvelopeZM + 500 * payloadCgZ) / loadedTotal;
  const loaded500Tip = computeTipAnglesV31(loadedTotal, (curb.massKg * curb.cgNom.x) / loadedTotal, 0, loadedZ, 500);

  const slopeMarginDeg = tip.minDeg - localSlopeDeg;
  return {
    curbMassKg: curb.massKg,
    payloadMassKg: pMass,
    ratedPayloadKg: MASS_BUDGET.ratedPayloadKg,
    overRated: pMass > MASS_BUDGET.ratedPayloadKg,
    totalMassKg,
    payloadCgZ,
    cg,
    cgTipEnvelopeZ,
    tip,
    emptyTip,
    ratedTip,
    loaded500Tip,
    slopeMarginDeg,
    tipWarning: slopeMarginDeg < 10.0,
  };
}
