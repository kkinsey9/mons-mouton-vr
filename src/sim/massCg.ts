import { GEOM, MASS_BUDGET } from './config';

export interface TipAngles {
  noseDeg: number;
  tailDeg: number;
  leftDeg: number;
  rightDeg: number;
  minDeg: number;
}

export interface MassCgState {
  curbMassKg: number;
  payloadMassKg: number;
  totalMassKg: number;
  payloadCgZ: number;
  cg: { x: number; y: number; z: number };
  tip: TipAngles;
  emptyTip: TipAngles;
  loadedTip: TipAngles;
  slopeMarginDeg: number;
  tipWarning: boolean;
}

export function getCurbMassAndCg(): { massKg: number; cg: { x: number; y: number; z: number } } {
  const m0 = MASS_BUDGET.baselineCurbKg;
  const mW = MASS_BUDGET.deltaMetalWheelsKg;
  const mS = MASS_BUDGET.deltaStructure500kgKg;
  const mA = MASS_BUDGET.deltaSteerActuatorsKg;
  const total = m0 + mW + mS + mA;
  const x = (m0 * MASS_BUDGET.baselineCurbCg.x + mW * MASS_BUDGET.deltaMetalWheelsCg.x + mS * MASS_BUDGET.deltaStructure500kgCg.x) / total;
  const y = (m0 * MASS_BUDGET.baselineCurbCg.y + mW * MASS_BUDGET.deltaMetalWheelsCg.y + mS * MASS_BUDGET.deltaStructure500kgCg.y) / total;
  const z = (m0 * MASS_BUDGET.baselineCurbCg.z + mW * MASS_BUDGET.deltaMetalWheelsCg.z + mS * MASS_BUDGET.deltaStructure500kgCg.z) / total;
  return { massKg: total, cg: { x, y, z } };
}

/**
 * Exact 2D distance from CG (x, y) to the convex hull edges of the 6 wheel ground contacts:
 *   FL (+0.6110, +1.0392), ML (-0.0116, +1.1236), RL (-0.5765, +1.0392), and mirrored right side.
 */
function lateralSupportDist(cgX: number, cgY: number, sideSign: 1 | -1): number {
  const xF = GEOM.steerX.front;
  const xM = GEOM.steerX.mid;
  const xR = GEOM.steerX.rear;
  const yC = GEOM.steerY.corner * sideSign;
  const yM = GEOM.steerY.mid * sideSign;

  // Distance from (cgX, cgY) to line segment AB (perpendicular to edge)
  const segDist = (ax: number, ay: number, bx: number, by: number): number => {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    // Outward normal for sideSign (+1 left -> +Y outward; -1 right -> -Y outward)
    const cross = (cgX - ax) * dy - (cgY - ay) * dx;
    return Math.abs(cross) / len;
  };
  return Math.min(segDist(xF, yC, xM, yM), segDist(xM, yM, xR, yC));
}

export function computeTipAngles(cg: { x: number; y: number; z: number }): TipAngles {
  const z = Math.max(0.05, cg.z);
  const dNose = Math.max(0.01, GEOM.steerX.front - cg.x);
  const dTail = Math.max(0.01, cg.x - GEOM.steerX.rear);
  const dLeft = Math.max(0.01, lateralSupportDist(cg.x, cg.y, 1));
  const dRight = Math.max(0.01, lateralSupportDist(cg.x, cg.y, -1));

  const toDeg = 180 / Math.PI;
  const noseDeg = Math.atan2(dNose, z) * toDeg;
  const tailDeg = Math.atan2(dTail, z) * toDeg;
  const leftDeg = Math.atan2(dLeft, z) * toDeg;
  const rightDeg = Math.atan2(dRight, z) * toDeg;
  return {
    noseDeg,
    tailDeg,
    leftDeg,
    rightDeg,
    minDeg: Math.min(noseDeg, tailDeg, leftDeg, rightDeg),
  };
}

/**
 * payloadDepthFrac: 0 = mounted on top deck (Z_cg = 0.98 m), 1 = dropped deep into center through-hole (Z_cg = 0.44 m)
 */
export function computeMassCgState(
  payloadMassKg: number,
  payloadDepthFrac: number,
  localSlopeDeg: number,
): MassCgState {
  const curb = getCurbMassAndCg();
  const pMass = Math.max(0, Math.min(MASS_BUDGET.maxPayloadKg, payloadMassKg));
  const depth = Math.max(0, Math.min(1, payloadDepthFrac));
  const payloadCgZ = GEOM.payloadBay.maxCgZ - depth * (GEOM.payloadBay.maxCgZ - GEOM.payloadBay.minCgZ);
  // Payload centered in through-hole at X = 0, Y = 0
  const totalMassKg = curb.massKg + pMass;
  const cg = {
    x: (curb.massKg * curb.cg.x + pMass * 0.0) / totalMassKg,
    y: (curb.massKg * curb.cg.y + pMass * 0.0) / totalMassKg,
    z: (curb.massKg * curb.cg.z + pMass * payloadCgZ) / totalMassKg,
  };

  const tip = computeTipAngles(cg);
  const emptyTip = computeTipAngles(curb.cg);

  const loadedTotal = curb.massKg + MASS_BUDGET.maxPayloadKg;
  const loadedCg = {
    x: (curb.massKg * curb.cg.x) / loadedTotal,
    y: (curb.massKg * curb.cg.y) / loadedTotal,
    z: (curb.massKg * curb.cg.z + MASS_BUDGET.maxPayloadKg * payloadCgZ) / loadedTotal,
  };
  const loadedTip = computeTipAngles(loadedCg);

  const slopeMarginDeg = tip.minDeg - localSlopeDeg;
  return {
    curbMassKg: curb.massKg,
    payloadMassKg: pMass,
    totalMassKg,
    payloadCgZ,
    cg,
    tip,
    emptyTip,
    loadedTip,
    slopeMarginDeg,
    tipWarning: slopeMarginDeg < 10.0,
  };
}
