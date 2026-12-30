// Portable C-Ready Autonomous Navigation & Simulated Limelight 4 Stereo Perception Module (v9)
// ZERO Three.js / DOM dependencies — flat structs and pure math for direct porting to Ken's C navigation code.
//
// Perception-driven rules:
//   - Sensors: 4 forward Limelight 4 stereo cameras (±52 deg total horizontal FOV = 104 deg, range 0.8-18.0 m)
//   - Belly clearance: 0.310 m (Systems v31 / SUS-6W-LAYOUT-v1; legacy v6 Blender was 0.196 m)
//   - Wheel step-climb limit: 0.320 m conservative (0.70 x 0.457 m 18" wheel diameter; theoretical rocker-bogie ~1.0 D)
//   - Safe OVER height threshold: <= 0.250 m (margin under both belly & step-climb)
//   - Slope limits: 12.0 deg CAUTION, 15.0 deg NO-GO
//   - Slip limit: 25% peak wheel slip biases away / triggers STOP if stalled
//   - Pure-terrain rule: NO pre-planned full route line; only Start/Goal pins + short 5 m live local steering arc.

export type RockSourceTag = 'orbital-shadow' | 'dtm-unverified' | 'statistical' | 'challenge';

export interface WorldObstacleInput {
  x: number;
  z: number;
  radiusM: number;
  heightM: number;
  tag: RockSourceTag | 'structure';
}

export interface StereoDetection {
  /** Local rover frame: fwd (+m ahead), left (+m left) */
  fwdM: number;
  leftM: number;
  rangeM: number;
  bearingRad: number;
  estRadiusM: number;
  estHeightM: number;
  tag: RockSourceTag | 'structure';
}

export type NavDecision = 'IDLE' | 'CLEAR' | 'OVER' | 'AROUND' | 'STOP' | 'ARRIVED';

export interface NavOutput {
  decision: NavDecision;
  reason: string;
  vxCmd: number;
  vyCmd: number;
  omegaCmd: number;
  detections: StereoDetection[];
  /** Next ~5 m of live local planner intent (world XZ pairs); NEVER a full pre-planned route */
  localArcWorld: { x: number; z: number }[];
  goalDistM: number;
  goalBearingErrDeg: number;
}

export interface AutoNavRunLog {
  status: 'IDLE' | 'RUNNING' | 'SUCCESS' | 'FAIL';
  startX: number;
  startZ: number;
  goalX: number;
  goalZ: number;
  distanceM: number;
  elapsedS: number;
  overDecisions: number;
  aroundDecisions: number;
  stopDecisions: number;
  nearMisses: number;
  maxSlipPct: number;
  minTipMarginDeg: number;
  tipMarginExceeded: boolean;
  failReason: string;
  challengeSeed: number | null;
}

export const NAV_PARAMS = {
  // Limelight 4 x4 forward stereo frustum
  stereoHalfFovRad: (52 * Math.PI) / 180,
  stereoMinRangeM: 0.8,
  stereoMaxRangeM: 18.0,

  // Rover physical clearance limits (Systems v31 / SUS-6W-LAYOUT-v1)
  bellyClearanceM: 0.310,
  wheelStepClimbM: 0.320, // conservative 0.70 x 0.457 m wheel diameter
  overSafeHeightM: 0.250, // safe OVER threshold (< belly & step-climb)
  roverHalfWidthM: 1.15,  // track 2.25 m / 2 + small margin

  // Slope, slip & tip-over thresholds
  slopeCautionDeg: 12.0,
  slopeNoGoDeg: 15.0,
  slipLimitPct: 25.0,
  tipMarginMinDeg: 10.0,

  // Local planner kinematics
  cruiseSpeedMps: 1.35,
  lookaheadM: 6.0,
  goalToleranceM: 2.2,
  nearMissDistM: 0.65,
} as const;

/** Deterministic tiny stereo depth noise (no Math.random so seeded runs stay repeatable) */
function stereoNoise(x: number, z: number, rangeM: number): number {
  const h = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  const u = (h - Math.floor(h)) * 2 - 1;
  return u * 0.008 * rangeM; // ~1-14 cm stereo height/depth uncertainty at 1-18 m
}

/**
 * Simulate the 4 forward-facing Limelight 4 stereo cameras.
 * Returns ONLY obstacles inside the ±52° forward frustum within 0.8–18.0 m.
 */
export function senseLimelight4Stereo(
  roverX: number,
  roverZ: number,
  headingRad: number,
  worldObstacles: readonly WorldObstacleInput[],
): StereoDetection[] {
  const fx = -Math.sin(headingRad);
  const fz = -Math.cos(headingRad);
  const lx = -Math.cos(headingRad);
  const lz = Math.sin(headingRad);

  const out: StereoDetection[] = [];
  for (let i = 0; i < worldObstacles.length; i++) {
    const o = worldObstacles[i];
    const dx = o.x - roverX;
    const dz = o.z - roverZ;
    const range = Math.hypot(dx, dz);
    if (range < NAV_PARAMS.stereoMinRangeM || range > NAV_PARAMS.stereoMaxRangeM) continue;

    const fwd = dx * fx + dz * fz;
    if (fwd <= 0.3) continue;
    const left = dx * lx + dz * lz;
    const bearing = Math.atan2(left, fwd);
    if (Math.abs(bearing) > NAV_PARAMS.stereoHalfFovRad) continue;

    const n = stereoNoise(o.x, o.z, range);
    out.push({
      fwdM: fwd,
      leftM: left,
      rangeM: range,
      bearingRad: bearing,
      estRadiusM: Math.max(0.05, o.radiusM + n * 0.4),
      estHeightM: Math.max(0.03, o.heightM + n * 0.25),
      tag: o.tag,
    });
  }
  out.sort((a, b) => a.rangeM - b.rangeM);
  return out;
}

export class AutonomousNavigator {
  public active = false;
  public startPin: { x: number; z: number } | null = null;
  public goalPin: { x: number; z: number } | null = null;
  public log: AutoNavRunLog = this.makeEmptyLog();

  private lastDecision: NavDecision = 'IDLE';
  private stallTimerS = 0;
  private lastX = 0;
  private lastZ = 0;
  private nearMissCooldown = 0;

  private makeEmptyLog(): AutoNavRunLog {
    return {
      status: 'IDLE',
      startX: 0, startZ: 0, goalX: 0, goalZ: 0,
      distanceM: 0, elapsedS: 0,
      overDecisions: 0, aroundDecisions: 0, stopDecisions: 0,
      nearMisses: 0, maxSlipPct: 0, minTipMarginDeg: 90,
      tipMarginExceeded: false, failReason: '', challengeSeed: null,
    };
  }

  public setStart(x: number, z: number): void {
    this.startPin = { x, z };
  }

  public setGoal(x: number, z: number): void {
    this.goalPin = { x, z };
  }

  public startRun(challengeSeed: number | null): boolean {
    if (!this.startPin || !this.goalPin) return false;
    this.active = true;
    this.lastDecision = 'CLEAR';
    this.stallTimerS = 0;
    this.nearMissCooldown = 0;
    this.lastX = this.startPin.x;
    this.lastZ = this.startPin.z;
    this.log = {
      status: 'RUNNING',
      startX: this.startPin.x, startZ: this.startPin.z,
      goalX: this.goalPin.x, goalZ: this.goalPin.z,
      distanceM: 0, elapsedS: 0,
      overDecisions: 0, aroundDecisions: 0, stopDecisions: 0,
      nearMisses: 0, maxSlipPct: 0, minTipMarginDeg: 90,
      tipMarginExceeded: false, failReason: '', challengeSeed,
    };
    return true;
  }

  public stopRun(reason = 'USER STOPPED'): void {
    if (this.active && this.log.status === 'RUNNING') {
      this.log.status = 'FAIL';
      this.log.failReason = reason;
    }
    this.active = false;
  }

  /**
   * Run one perception-driven local planning step (pure function of stereo detections + local slope + telemetry).
   */
  public step(
    dt: number,
    roverX: number,
    roverZ: number,
    headingRad: number,
    speedMps: number,
    peakSlipPct: number,
    tipMarginDeg: number,
    detections: readonly StereoDetection[],
    slopeSampleAt: (wx: number, wz: number) => number,
  ): NavOutput {
    if (!this.active || !this.goalPin) {
      return {
        decision: 'IDLE', reason: 'MANUAL', vxCmd: 0, vyCmd: 0, omegaCmd: 0,
        detections: [...detections], localArcWorld: [], goalDistM: 0, goalBearingErrDeg: 0,
      };
    }

    // Update run log metrics
    this.log.elapsedS += dt;
    this.log.distanceM += Math.hypot(roverX - this.lastX, roverZ - this.lastZ);
    this.lastX = roverX;
    this.lastZ = roverZ;
    this.log.maxSlipPct = Math.max(this.log.maxSlipPct, peakSlipPct);
    this.log.minTipMarginDeg = Math.min(this.log.minTipMarginDeg, tipMarginDeg);
    if (tipMarginDeg < NAV_PARAMS.tipMarginMinDeg) this.log.tipMarginExceeded = true;

    // Near-miss counter (blocking obstacle passing within 0.65 m of rover footprint)
    if (this.nearMissCooldown > 0) this.nearMissCooldown -= dt;
    if (this.nearMissCooldown <= 0) {
      for (const d of detections) {
        if (d.estHeightM > NAV_PARAMS.overSafeHeightM) {
          const edgeDist = d.rangeM - d.estRadiusM - NAV_PARAMS.roverHalfWidthM;
          if (edgeDist > 0 && edgeDist < NAV_PARAMS.nearMissDistM) {
            this.log.nearMisses++;
            this.nearMissCooldown = 2.0;
            break;
          }
        }
      }
    }

    const gdx = this.goalPin.x - roverX;
    const gdz = this.goalPin.z - roverZ;
    const goalDistM = Math.hypot(gdx, gdz);
    const goalHeading = Math.atan2(-gdx, -gdz);
    let err = goalHeading - headingRad;
    while (err > Math.PI) err -= 2 * Math.PI;
    while (err < -Math.PI) err += 2 * Math.PI;
    const goalBearingErrDeg = (err * 180) / Math.PI;

    // Goal reached!
    if (goalDistM <= NAV_PARAMS.goalToleranceM) {
      this.active = false;
      this.log.status = 'SUCCESS';
      return {
        decision: 'ARRIVED', reason: 'GOAL REACHED', vxCmd: 0, vyCmd: 0, omegaCmd: 0,
        detections: [...detections], localArcWorld: [], goalDistM, goalBearingErrDeg,
      };
    }

    // Safety stop: tip margin < 10 deg
    if (tipMarginDeg < NAV_PARAMS.tipMarginMinDeg) {
      this.recordDecision('STOP');
      return {
        decision: 'STOP', reason: `TIP MARGIN ${tipMarginDeg.toFixed(1)}° < 10°`,
        vxCmd: 0, vyCmd: 0, omegaCmd: 0, detections: [...detections],
        localArcWorld: [], goalDistM, goalBearingErrDeg,
      };
    }

    // If goal is behind (> 75 deg off nose), spin in place to point forward Limelight 4 stereo toward goal
    if (Math.abs(err) > (75 * Math.PI) / 180) {
      return {
        decision: 'AROUND', reason: 'ALIGN STEREO TO GOAL',
        vxCmd: 0, vyCmd: 0, omegaCmd: Math.sign(err) * 0.75,
        detections: [...detections], localArcWorld: [], goalDistM, goalBearingErrDeg,
      };
    }

    // Evaluate 11 local candidate steering arcs (-60..+60 deg) using ONLY Limelight 4 stereo detections & local slope
    const candAngles = [-60, -45, -32, -20, -10, 0, 10, 20, 32, 45, 60];
    let bestScore = -1e9;
    let bestAngDeg = 0;
    let bestSafe = false;
    let bestOverRock: StereoDetection | null = null;
    let centerBlockedReason = '';

    for (const angDeg of candAngles) {
      const angRad = (angDeg * Math.PI) / 180;
      const worldH = headingRad + angRad;
      const fx = -Math.sin(worldH), fz = -Math.cos(worldH);
      let safe = true;
      let maxSlope = 0;
      let minClear = 6.0;
      let overCandidate: StereoDetection | null = null;
      let blockWhy = '';

      // 1. Check terrain slope along the 6 m candidate arc
      for (let s = 1.5; s <= NAV_PARAMS.lookaheadM; s += 1.5) {
        const sl = slopeSampleAt(roverX + fx * s, roverZ + fz * s);
        if (sl > maxSlope) maxSlope = sl;
        if (sl > NAV_PARAMS.slopeNoGoDeg) {
          safe = false;
          blockWhy = `SLOPE ${sl.toFixed(1)}° > 15°`;
          break;
        }
      }

      // 2. Check Limelight 4 stereo detections against this local arc
      if (safe) {
        for (const d of detections) {
          if (d.rangeM > NAV_PARAMS.lookaheadM + 2.0) continue;
          // Project detection onto candidate ray (rotated by angRad from rover nose)
          const ca = Math.cos(angRad), sa = Math.sin(angRad);
          const along = d.fwdM * ca + d.leftM * sa;
          const perp = -d.fwdM * sa + d.leftM * ca;
          if (along < 0.2 || along > NAV_PARAMS.lookaheadM + 1.0) continue;
          const clear = Math.abs(perp) - (NAV_PARAMS.roverHalfWidthM + d.estRadiusM);
          if (clear < 0) {
            // Obstacle lies in the rover path! Decide OVER vs AROUND using belly & step-climb limits
            if (d.tag !== 'structure' && d.estHeightM <= NAV_PARAMS.overSafeHeightM) {
              overCandidate = d; // Safe to drive OVER (< 0.310 m belly & < 0.320 m wheel step-climb)
            } else {
              safe = false;
              blockWhy = d.tag === 'structure'
                ? 'BASE STRUCTURE'
                : `${d.tag.toUpperCase()} ${d.estHeightM.toFixed(2)}m > BELLY`;
              break;
            }
          } else {
            minClear = Math.min(minClear, clear);
          }
        }
      }

      if (angDeg === 0 && !safe) centerBlockedReason = blockWhy;
      if (!safe) continue;

      // Score: align toward goal, prefer wider obstacle clearance, penalize caution slopes & high slip
      const goalAlign = Math.cos(angRad - err);
      const slopePen = maxSlope > NAV_PARAMS.slopeCautionDeg ? (maxSlope - NAV_PARAMS.slopeCautionDeg) * 0.25 : 0;
      const slipPen = peakSlipPct > NAV_PARAMS.slipLimitPct ? 0.35 * (maxSlope / 15) : 0;
      const overPen = overCandidate ? 0.12 : 0;
      const score = goalAlign * 2.2 + Math.min(minClear, 2.5) * 0.45 - slopePen - slipPen - overPen;

      if (score > bestScore) {
        bestScore = score;
        bestAngDeg = angDeg;
        bestSafe = true;
        bestOverRock = overCandidate;
      }
    }

    // Stall detection (high slip / stuck for > 6 s)
    if (speedMps < 0.05 && peakSlipPct > NAV_PARAMS.slipLimitPct) this.stallTimerS += dt;
    else this.stallTimerS = Math.max(0, this.stallTimerS - dt * 2);

    if (!bestSafe || this.stallTimerS > 6.0) {
      const why = this.stallTimerS > 6.0
        ? `HIGH SLIP STALL (${peakSlipPct.toFixed(0)}%)`
        : (centerBlockedReason || 'NO SAFE STEREO PATH');
      this.recordDecision('STOP');
      if (this.stallTimerS > 8.0) {
        this.active = false;
        this.log.status = 'FAIL';
        this.log.failReason = why;
      }
      return {
        decision: 'STOP', reason: why, vxCmd: 0, vyCmd: 0, omegaCmd: 0,
        detections: [...detections], localArcWorld: [], goalDistM, goalBearingErrDeg,
      };
    }

    let decision: NavDecision = 'CLEAR';
    let reason = `GOAL ${goalDistM.toFixed(0)}m`;
    if (bestOverRock) {
      decision = 'OVER';
      reason = `OVER ${bestOverRock.estHeightM.toFixed(2)}m < BELLY 0.31m`;
    } else if (Math.abs(bestAngDeg) >= 15 || centerBlockedReason) {
      decision = 'AROUND';
      reason = centerBlockedReason ? `AROUND (${centerBlockedReason})` : `STEER ${bestAngDeg > 0 ? 'L' : 'R'} ${Math.abs(bestAngDeg)}°`;
    }
    this.recordDecision(decision);

    // Build short 5 m live local arc preview (never a full pre-planned route!)
    const bestRad = (bestAngDeg * Math.PI) / 180;
    const localArcWorld: { x: number; z: number }[] = [];
    for (let k = 0; k <= 5; k++) {
      const s = k * 1.0;
      const h = headingRad + bestRad * (k / 5);
      localArcWorld.push({ x: roverX - Math.sin(h) * s, z: roverZ - Math.cos(h) * s });
    }

    // Slow down gently when approaching goal or climbing over rock
    const spd = Math.min(NAV_PARAMS.cruiseSpeedMps, Math.max(0.45, goalDistM * 0.45)) * (bestOverRock ? 0.65 : 1.0);
    const omegaCmd = Math.max(-0.85, Math.min(0.85, bestRad * 1.35));

    return {
      decision,
      reason,
      vxCmd: spd,
      vyCmd: 0,
      omegaCmd,
      detections: [...detections],
      localArcWorld,
      goalDistM,
      goalBearingErrDeg,
    };
  }

  private recordDecision(d: NavDecision): void {
    if (d !== this.lastDecision) {
      if (d === 'OVER') this.log.overDecisions++;
      else if (d === 'AROUND') this.log.aroundDecisions++;
      else if (d === 'STOP') this.log.stopDecisions++;
      this.lastDecision = d;
    }
  }
}
