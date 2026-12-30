// Bekker / Wong-Reece / Janosi-Hanamoto Wheel–Regolith Terramechanics
// References:
//   - Bekker, M. G. (1969), Introduction to Terrain-Vehicle Systems, Univ. of Michigan Press
//   - Wong, J. Y. (2008), Theory of Ground Vehicles (4th ed.), Wiley
//   - Carrier, W. D., Olhoeft, G. R. & Mendell, W. (1991), Lunar Sourcebook Ch. 9
//   - Ding et al. (2011), Experimental study and analysis on driving wheels' performance for planetary exploration rovers moving in deformable soil, J. Terramechanics

import { GEOM, LUNAR_GRAVITY, LUNAR_REGOLITH, MitigationConfig, RegolithParams } from './config';

export interface WheelTerraResult {
  normalLoadN: number;
  groundPressureKPa: number;
  staticSinkageM: number;
  slipSinkageM: number;
  totalSinkageM: number;
  contactLengthM: number;
  grossTractionN: number;
  compactionResistN: number;
  bulldozingResistN: number;
  drawbarPullN: number;
  slipRatio: number;
  slipWarning: boolean;
  sinkageWarning: boolean;
}

/**
 * Evaluate Bekker / Wong-Reece wheel–regolith interaction for a single rigid metal wheel.
 */
export function evaluateWheelTerramechanics(
  normalLoadN: number,
  slipRatio: number,
  cfg: MitigationConfig,
  reg: RegolithParams = LUNAR_REGOLITH,
  regolithSoftness = 1.0, // 1.0 nominal, <1 softer crater rim regolith
): WheelTerraResult {
  const FN = Math.max(0, normalLoadN);
  const sAbs = Math.min(0.98, Math.abs(slipRatio));
  const sSign = slipRatio >= 0 ? 1 : -1;

  if (FN < 1.0) {
    return {
      normalLoadN: FN,
      groundPressureKPa: 0,
      staticSinkageM: 0,
      slipSinkageM: 0,
      totalSinkageM: 0,
      contactLengthM: 0,
      grossTractionN: 0,
      compactionResistN: 0,
      bulldozingResistN: 0,
      drawbarPullN: 0,
      slipRatio,
      slipWarning: false,
      sinkageWarning: false,
    };
  }

  const R = GEOM.wheelRadius;
  const D = 2 * R;
  const b = Math.max(0.10, cfg.wheelWidthM);
  const hg = Math.max(0.0, cfg.grouserHeightM);
  const Ng = Math.max(6, Math.round(cfg.grouserCount));

  // Effective stiffness modulated by local regolith softness
  const kc = reg.kc * regolithSoftness;
  const kphi = reg.kphi * regolithSoftness;
  const n = reg.n;
  const kEff = kc + b * kphi;

  // 1. Bekker static sinkage z0:
  //    z0 = [ 3 * FN / ((3 - n) * (kc + b * kphi) * sqrt(D)) ] ^ (2 / (2n + 1))
  const z0Raw = Math.pow((3 * FN) / ((3 - n) * kEff * Math.sqrt(D)), 2 / (2 * n + 1));
  const staticSinkageM = Math.min(0.75 * R, z0Raw);

  // 2. Slip-sinkage (dig-in as wheel slips; Ding et al. 2011 / Ishigami et al. 2007)
  //    Wheel-walking gait cuts dynamic slip-sinkage by ~55% via anchored alternating strokes
  const walkSlipFactor = cfg.wheelWalking ? 0.45 : 1.0;
  const slipSinkageM = staticSinkageM * reg.slipSinkCoeff * walkSlipFactor * Math.pow(sAbs, reg.slipSinkExp);
  const totalSinkageM = Math.min(0.85 * R, staticSinkageM + slipSinkageM);

  // 3. Contact patch geometry
  const cosTheta1 = Math.max(-0.99, Math.min(1, 1 - totalSinkageM / R));
  const theta1 = Math.acos(cosTheta1); // entry angle
  const theta2 = 0.22 * theta1;        // small rear elastic recovery
  const contactLengthM = Math.max(0.03, R * (theta1 + theta2));
  const areaM2 = b * contactLengthM;
  const groundPressureKPa = (FN / areaM2) / 1000;

  // 4. Gross tractive effort (Janosi-Hanamoto shear stress integrated along contact patch)
  const phiRad = (reg.phiDeg * Math.PI) / 180;
  const tanPhi = Math.tan(phiRad);

  // Grouser engagement effect (Wong-Reece):
  //   - Extra sidewall & deeper soil-on-soil shear from grouser height hg
  //   - Grouser pitch pg = 2*pi*R / Ng; if pg < 2.2*hg regolith clogs between grousers
  const pitchM = (2 * Math.PI * R) / Ng;
  const engagedGrousers = Math.max(1, contactLengthM / pitchM);
  const clogPenalty = pitchM < 2.2 * hg ? Math.max(0.6, pitchM / (2.2 * hg)) : 1.0;
  // Grouser traction bonus: deeper shear plane + sidewall shear + soil-soil cohesion
  const grouserFactor = 1.0 + clogPenalty * (1.85 * (hg / b) * Math.min(2.2, engagedGrousers * 0.55) + 0.14 * (hg / 0.012));

  // Janosi-Hanamoto average shear factor over contact length L:
  //   avg(1 - exp(-s*x/K)) = 1 - (K / (s * L)) * (1 - exp(-s * L / K))
  let jhFactor = 0;
  if (sAbs > 1e-4) {
    const u = (sAbs * contactLengthM) / reg.K;
    jhFactor = u < 1e-3 ? 0.5 * u : 1 - (1 - Math.exp(-u)) / u;
  }

  // Max soil shear force (Mohr-Coulomb with grouser effective shear area)
  const Hmax = (reg.c * areaM2 + FN * tanPhi) * grouserFactor;
  // Wheel-walking adds mechanical inchworm leverage from rocker-bogie anchoring (+14% effective thrust)
  const walkThrustBonus = cfg.wheelWalking ? 1.14 : 1.0;
  const grossTractionN = Hmax * jhFactor * walkThrustBonus;

  // 5. Compaction resistance (Bekker): Rc = (kc + b*kphi) * z^(n+1) / (n + 1)
  const compactionResistN = (kEff * Math.pow(totalSinkageM, n + 1)) / (n + 1);

  // 6. Bulldozing resistance from bow-wave regolith pushed ahead of sunken wheel (Reece / Passive Rankine)
  const Kp = Math.tan(Math.PI / 4 + phiRad / 2) ** 2;
  const KcB = 2 * Math.sqrt(Kp);
  const bulldozingResistN =
    0.5 * reg.rho * LUNAR_GRAVITY * b * totalSinkageM * totalSinkageM * Kp +
    0.35 * reg.c * b * totalSinkageM * KcB;

  const drawbarPullN = sSign * grossTractionN - (compactionResistN + bulldozingResistN);

  // Warnings: slip > 20% OR total sinkage > 35 mm (or slip-sinkage > 12 mm)
  const slipWarning = sAbs >= 0.20;
  const sinkageWarning = totalSinkageM >= 0.035 || slipSinkageM >= 0.012;

  return {
    normalLoadN: FN,
    groundPressureKPa,
    staticSinkageM,
    slipSinkageM,
    totalSinkageM,
    contactLengthM,
    grossTractionN,
    compactionResistN,
    bulldozingResistN,
    drawbarPullN,
    slipRatio,
    slipWarning,
    sinkageWarning,
  };
}

export interface SlopeCapabilitySummary {
  maxClimbableSlopeDeg: number;
  optimalSlipPct: number;
  sinkageAtMaxSlopeMm: number;
  staticSinkageFlatMm: number;
  groundPressureFlatKPa: number;
  drawbarPullFlatN: number;
}

/**
 * Compute max climbable slope (deg) at given mass, CG, and mitigation config,
 * accounting for uphill longitudinal load transfer onto rear/mid wheels.
 */
export function computeSlopeCapability(
  totalMassKg: number,
  cg: { x: number; y: number; z: number },
  cfg: MitigationConfig,
  reg: RegolithParams = LUNAR_REGOLITH,
  regolithSoftness = 1.0,
): SlopeCapabilitySummary {
  const W = totalMassKg * LUNAR_GRAVITY;
  const L = GEOM.wheelbase;

  // Flat static sinkage & ground pressure (equal-ish load across 6 wheels)
  const flatRes = evaluateWheelTerramechanics(W / 6, 0.16, cfg, reg, regolithSoftness);

  // Without traction control, driver pushing hard on steep regolith drives slip into 0.45..0.65 dig-in zone;
  // With traction control, slip is actively limited to optimal drawbar-pull band (0.14..0.22).
  const slipGrid = cfg.tractionControl
    ? [0.10, 0.14, 0.16, 0.18, 0.20, 0.22]
    : [0.18, 0.28, 0.38, 0.48, 0.58];

  let maxSlope = 0;
  let bestSlip = 0.18;
  let sinkAtMax = flatRes.totalSinkageM * 1000;

  for (let deg = 0.5; deg <= 38; deg += 0.5) {
    const rad = (deg * Math.PI) / 180;
    const Wnorm = W * Math.cos(rad);
    const Wgrade = W * Math.sin(rad);

    // Uphill longitudinal weight transfer onto rear & mid axles
    const dF = (W * Math.sin(rad) * cg.z) / L;
    const FnFront = Math.max(5, Wnorm / 6 - 0.55 * dF);
    const FnMid   = Math.max(5, Wnorm / 6 + 0.10 * dF);
    const FnRear  = Math.max(5, Wnorm / 6 + 0.45 * dF);

    let pass = false;
    let passSlip = 0.18;
    let passSink = 0;

    if (cfg.tractionControl) {
      // TC picks optimal slip per wheel
      let sumDP = 0;
      let maxS = 0;
      let avgOpt = 0;
      for (const fn of [FnFront, FnFront, FnMid, FnMid, FnRear, FnRear]) {
        let bestW = -1e9;
        let bestWS = 0.16;
        let bestWSink = 0;
        for (const s of slipGrid) {
          const r = evaluateWheelTerramechanics(fn, s, cfg, reg, regolithSoftness);
          if (r.drawbarPullN > bestW) {
            bestW = r.drawbarPullN;
            bestWS = s;
            bestWSink = r.totalSinkageM * 1000;
          }
        }
        sumDP += bestW;
        maxS = Math.max(maxS, bestWSink);
        avgOpt += bestWS / 6;
      }
      if (sumDP >= Wgrade) {
        pass = true;
        passSlip = avgOpt;
        passSink = maxS;
      }
    } else {
      // Uncontrolled open-loop throttle: on steeper grades wheels spin higher (modeled as s = 0.18 + 0.014*deg)
      const s = Math.min(0.68, 0.16 + 0.016 * deg);
      let sumDP = 0;
      let maxS = 0;
      for (const fn of [FnFront, FnFront, FnMid, FnMid, FnRear, FnRear]) {
        const r = evaluateWheelTerramechanics(fn, s, cfg, reg, regolithSoftness);
        sumDP += r.drawbarPullN;
        maxS = Math.max(maxS, r.totalSinkageM * 1000);
      }
      if (sumDP >= Wgrade) {
        pass = true;
        passSlip = s;
        passSink = maxS;
      }
    }

    if (pass) {
      maxSlope = deg;
      bestSlip = passSlip;
      sinkAtMax = passSink;
    } else {
      break;
    }
  }

  return {
    maxClimbableSlopeDeg: maxSlope,
    optimalSlipPct: bestSlip * 100,
    sinkageAtMaxSlopeMm: sinkAtMax,
    staticSinkageFlatMm: flatRes.staticSinkageM * 1000,
    groundPressureFlatKPa: flatRes.groundPressureKPa,
    drawbarPullFlatN: flatRes.drawbarPullN * 6,
  };
}
