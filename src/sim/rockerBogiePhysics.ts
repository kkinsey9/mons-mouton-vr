// Real Rigid-Body Articulated Rocker-Bogie Physics (cannon-es) under 1/6 g Lunar Gravity
// 5 coupled rigid bodies: Chassis + Rocker L/R + Bogie L/R, linked by HingeConstraints
// with anti-symmetric differential bar coupling, hard stops (±12.5° rocker, ±26° bogie),
// and per-wheel Bekker / Wong-Reece / Janosi-Hanamoto terramechanics.

import * as CANNON from 'cannon-es';
import {
  DEFAULT_MITIGATION,
  GEOM,
  LUNAR_GRAVITY,
  LUNAR_REGOLITH,
  MASS_BUDGET,
  MitigationConfig,
  WHEEL_STATIONS,
} from './config';
import { computeMassCgState, MassCgState } from './massCg';
import { computeSwerveCommands, SwerveMode } from './swerve';
import {
  computeSlopeCapability,
  evaluateWheelTerramechanics,
  SlopeCapabilitySummary,
  WheelTerraResult,
} from './terramechanics';

export interface TerrainQuery {
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number): { x: number; y: number; z: number };
  rockHeightBoost?(x: number, z: number): number;
  softnessAt?(x: number, z: number): number;
}

export interface WheelTelemetry extends WheelTerraResult {
  id: 'FL' | 'FR' | 'ML' | 'MR' | 'RL' | 'RR';
  steerRad: number;
  spinRad: number;
  grounded: boolean;
  worldPos: { x: number; y: number; z: number };
}

export interface RoverSimTelemetry {
  pos: { x: number; y: number; z: number };
  quat: { x: number; y: number; z: number; w: number };
  yawRad: number;
  speedMps: number;
  localSlopeDeg: number;
  rockerLDeg: number;
  rockerRDeg: number;
  bogieLDeg: number;
  bogieRDeg: number;
  swerveMode: SwerveMode;
  massCg: MassCgState;
  slopeCap: SlopeCapabilitySummary;
  wheels: WheelTelemetry[];
  anySlipWarning: boolean;
  anySinkageWarning: boolean;
  maxSlipPct: number;
  maxSinkageMm: number;
  totalDrawbarPullN: number;
}

/** Convert rover frame (X fwd, Y left, Z up) to Three.js/Cannon local (-Y, +Z, -X) */
export function roverToLocal(rx: number, ry: number, rz: number): CANNON.Vec3 {
  return new CANNON.Vec3(-ry, rz, -rx);
}

/** Signed pitch angle of child body relative to parent body around parent's local +X axis (rover +Y) */
function relativePitchX(parent: CANNON.Body, child: CANNON.Body): number {
  const invP = parent.quaternion.inverse();
  const qRel = invP.mult(child.quaternion);
  const f = qRel.vmult(new CANNON.Vec3(0, 0, -1));
  return Math.atan2(f.y, -f.z);
}

/** Relative angular velocity around parent's local +X axis */
function relativeOmegaX(parent: CANNON.Body, child: CANNON.Body): number {
  const dw = child.angularVelocity.vsub(parent.angularVelocity);
  const axisWorld = parent.quaternion.vmult(new CANNON.Vec3(1, 0, 0));
  return dw.dot(axisWorld);
}

export class RockerBogieSim {
  public readonly world: CANNON.World;
  public readonly chassis: CANNON.Body;
  public readonly rockerL: CANNON.Body;
  public readonly rockerR: CANNON.Body;
  public readonly bogieL: CANNON.Body;
  public readonly bogieR: CANNON.Body;

  public swerveMode: SwerveMode = 'FREE';
  public payloadMassKg = 0;
  public payloadDepthFrac = 0.9115; // Zp = 450 mm (SUS §6.3 low-well check case)
  public mitigation: MitigationConfig = { ...DEFAULT_MITIGATION };

  private readonly wheelLocalOffsets: CANNON.Vec3[] = [];
  private readonly wheelParents: CANNON.Body[] = [];
  private readonly steerRad: number[] = [0, 0, 0, 0, 0, 0];
  private readonly spinRad: number[] = [0, 0, 0, 0, 0, 0];
  private readonly prevSlipSinkM: number[] = [0, 0, 0, 0, 0, 0];
  private readonly wheelTel: WheelTelemetry[] = [];

  private walkPhase = 0;
  private accumTime = 0;
  private readonly fixedDt = 1 / 240; // 240 Hz substeps for stiff rigid-body rocker-bogie stability
  private cachedSlopeCap: SlopeCapabilitySummary;
  private cachedMassCg: MassCgState;

  // Component rigid-body masses (kg); chassis carries remainder so sum == totalMassKg
  private readonly mRocker = MASS_BUDGET.rockerSideMassKg;
  private readonly mBogie = MASS_BUDGET.bogieSideMassKg;

  constructor(private readonly terrain: TerrainQuery, startX = 0, startZ = 0, startYaw = 0) {
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -LUNAR_GRAVITY, 0),
    });
    const solver = new CANNON.GSSolver();
    solver.iterations = 28;
    solver.tolerance = 1e-4;
    this.world.solver = solver;

    const zChassis = GEOM.rockerPivot.z;
    this.cachedMassCg = computeMassCgState(this.payloadMassKg, this.payloadDepthFrac, 0);
    this.cachedSlopeCap = computeSlopeCapability(this.cachedMassCg.totalMassKg, this.cachedMassCg.cg, this.mitigation);

    const mChassis = Math.max(120, this.cachedMassCg.totalMassKg - 2 * this.mRocker - 2 * this.mBogie);

    this.chassis = new CANNON.Body({
      mass: mChassis,
      shape: new CANNON.Box(new CANNON.Vec3(GEOM.bodyBox.width / 2, GEOM.bodyBox.height / 2, GEOM.bodyBox.length / 2)),
      linearDamping: 0.04,
      angularDamping: 0.14,
      collisionFilterGroup: 0,
      collisionFilterMask: 0,
    });

    const rockerShape = new CANNON.Box(new CANNON.Vec3(0.14, 0.14, 0.65));
    this.rockerL = new CANNON.Body({
      mass: this.mRocker,
      shape: rockerShape,
      linearDamping: 0.04,
      angularDamping: 0.16,
      collisionFilterGroup: 0,
      collisionFilterMask: 0,
    });
    this.rockerR = new CANNON.Body({
      mass: this.mRocker,
      shape: rockerShape,
      linearDamping: 0.04,
      angularDamping: 0.16,
      collisionFilterGroup: 0,
      collisionFilterMask: 0,
    });

    const bogieShape = new CANNON.Box(new CANNON.Vec3(0.14, 0.14, 0.48));
    this.bogieL = new CANNON.Body({
      mass: this.mBogie,
      shape: bogieShape,
      linearDamping: 0.04,
      angularDamping: 0.16,
      collisionFilterGroup: 0,
      collisionFilterMask: 0,
    });
    this.bogieR = new CANNON.Body({
      mass: this.mBogie,
      shape: bogieShape,
      linearDamping: 0.04,
      angularDamping: 0.16,
      collisionFilterGroup: 0,
      collisionFilterMask: 0,
    });

    this.world.addBody(this.chassis);
    this.world.addBody(this.rockerL);
    this.world.addBody(this.rockerR);
    this.world.addBody(this.bogieL);
    this.world.addBody(this.bogieR);

    const rPivL = roverToLocal(GEOM.rockerPivot.x, +GEOM.rockerPivot.y, GEOM.rockerPivot.z - zChassis);
    const rPivR = roverToLocal(GEOM.rockerPivot.x, -GEOM.rockerPivot.y, GEOM.rockerPivot.z - zChassis);
    const pitchAxis = new CANNON.Vec3(1, 0, 0);

    this.world.addConstraint(new CANNON.HingeConstraint(this.chassis, this.rockerL, {
      pivotA: rPivL, axisA: pitchAxis, pivotB: new CANNON.Vec3(0, 0, 0), axisB: pitchAxis, collideConnected: false,
    }));
    this.world.addConstraint(new CANNON.HingeConstraint(this.chassis, this.rockerR, {
      pivotA: rPivR, axisA: pitchAxis, pivotB: new CANNON.Vec3(0, 0, 0), axisB: pitchAxis, collideConnected: false,
    }));

    const bRelL = roverToLocal(
      GEOM.bogiePivot.x - GEOM.rockerPivot.x,
      +GEOM.bogiePivot.y - GEOM.rockerPivot.y,
      GEOM.bogiePivot.z - GEOM.rockerPivot.z,
    );
    const bRelR = roverToLocal(
      GEOM.bogiePivot.x - GEOM.rockerPivot.x,
      -GEOM.bogiePivot.y - (-GEOM.rockerPivot.y),
      GEOM.bogiePivot.z - GEOM.rockerPivot.z,
    );
    this.world.addConstraint(new CANNON.HingeConstraint(this.rockerL, this.bogieL, {
      pivotA: bRelL, axisA: pitchAxis, pivotB: new CANNON.Vec3(0, 0, 0), axisB: pitchAxis, collideConnected: false,
    }));
    this.world.addConstraint(new CANNON.HingeConstraint(this.rockerR, this.bogieR, {
      pivotA: bRelR, axisA: pitchAxis, pivotB: new CANNON.Vec3(0, 0, 0), axisB: pitchAxis, collideConnected: false,
    }));

    const bodyMap: Record<string, CANNON.Body> = {
      rockerL: this.rockerL,
      rockerR: this.rockerR,
      bogieL: this.bogieL,
      bogieR: this.bogieR,
    };
    for (const st of WHEEL_STATIONS) {
      const parent = bodyMap[st.parent];
      this.wheelParents.push(parent);
      const orig =
        st.parent === 'rockerL'
          ? { x: GEOM.rockerPivot.x, y: +GEOM.rockerPivot.y, z: GEOM.rockerPivot.z }
          : st.parent === 'rockerR'
            ? { x: GEOM.rockerPivot.x, y: -GEOM.rockerPivot.y, z: GEOM.rockerPivot.z }
            : st.parent === 'bogieL'
              ? { x: GEOM.bogiePivot.x, y: +GEOM.bogiePivot.y, z: GEOM.bogiePivot.z }
              : { x: GEOM.bogiePivot.x, y: -GEOM.bogiePivot.y, z: GEOM.bogiePivot.z };
      this.wheelLocalOffsets.push(roverToLocal(st.x - orig.x, st.y - orig.y, st.z - orig.z));
      this.wheelTel.push({
        id: st.id,
        steerRad: 0,
        spinRad: 0,
        grounded: false,
        worldPos: { x: 0, y: 0, z: 0 },
        normalLoadN: 0,
        groundPressureKPa: 0,
        staticSinkageM: 0,
        slipSinkageM: 0,
        totalSinkageM: 0,
        contactLengthM: 0,
        grossTractionN: 0,
        compactionResistN: 0,
        bulldozingResistN: 0,
        drawbarPullN: 0,
        slipRatio: 0,
        slipWarning: false,
        sinkageWarning: false,
      });
    }

    this.resetPose(startX, startZ, startYaw);
  }

  public setPayload(massKg: number, depthFrac: number): void {
    this.payloadMassKg = Math.max(0, Math.min(500, massKg));
    this.payloadDepthFrac = Math.max(0, Math.min(1, depthFrac));
    this.refreshMassAndCap();
  }

  public setMitigation(patch: Partial<MitigationConfig>): void {
    this.mitigation = { ...this.mitigation, ...patch };
    this.refreshMassAndCap();
  }

  private refreshMassAndCap(): void {
    const slope = this.getLocalSlopeDeg();
    this.cachedMassCg = computeMassCgState(this.payloadMassKg, this.payloadDepthFrac, slope);
    this.cachedSlopeCap = computeSlopeCapability(this.cachedMassCg.totalMassKg, this.cachedMassCg.cg, this.mitigation);
    const mChassis = Math.max(120, this.cachedMassCg.totalMassKg - 2 * this.mRocker - 2 * this.mBogie);
    this.chassis.mass = mChassis;
    this.chassis.updateMassProperties();
  }

  public resetPose(x: number, z: number, yawRad: number): void {
    const h = this.terrain.heightAt(x, z);
    const n = this.terrain.normalAt(x, z);
    const zChassis = GEOM.rockerPivot.z;

    const qYaw = new CANNON.Quaternion();
    qYaw.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), yawRad);
    const up = new CANNON.Vec3(0, 1, 0);
    const nVec = new CANNON.Vec3(n.x, n.y, n.z).unit();
    const qTilt = new CANNON.Quaternion();
    qTilt.setFromVectors(up, nVec);
    const q = qTilt.mult(qYaw);

    const basePos = new CANNON.Vec3(x, h, z).vadd(nVec.scale(zChassis + 0.01));
    const place = (body: CANNON.Body, localOffset: CANNON.Vec3) => {
      const wOff = q.vmult(localOffset);
      body.position.set(basePos.x + wOff.x, basePos.y + wOff.y, basePos.z + wOff.z);
      body.quaternion.copy(q);
      body.velocity.setZero();
      body.angularVelocity.setZero();
      body.force.setZero();
      body.torque.setZero();
    };

    place(this.chassis, new CANNON.Vec3(0, 0, 0));
    place(this.rockerL, roverToLocal(GEOM.rockerPivot.x, +GEOM.rockerPivot.y, 0));
    place(this.rockerR, roverToLocal(GEOM.rockerPivot.x, -GEOM.rockerPivot.y, 0));
    place(this.bogieL, roverToLocal(GEOM.bogiePivot.x, +GEOM.bogiePivot.y, GEOM.bogiePivot.z - zChassis));
    place(this.bogieR, roverToLocal(GEOM.bogiePivot.x, -GEOM.bogiePivot.y, GEOM.bogiePivot.z - zChassis));

    this.prevSlipSinkM.fill(0);
    // Settle for 0.6s under 1/6 g lunar gravity
    for (let i = 0; i < 144; i++) {
      this.substep(this.fixedDt, 0, 0, 0);
    }
  }

  public getYawRad(): number {
    const fwd = this.chassis.quaternion.vmult(new CANNON.Vec3(0, 0, -1));
    return Math.atan2(-fwd.x, -fwd.z);
  }

  public getLocalSlopeDeg(): number {
    const n = this.terrain.normalAt(this.chassis.position.x, this.chassis.position.z);
    return (Math.acos(Math.max(-1, Math.min(1, n.y))) * 180) / Math.PI;
  }

  public step(dt: number, vxCmd: number, vyCmd: number, omegaCmd: number): RoverSimTelemetry {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));
    this.accumTime += clampedDt;
    let steps = 0;
    while (this.accumTime >= this.fixedDt && steps < 12) {
      this.substep(this.fixedDt, vxCmd, vyCmd, omegaCmd);
      this.accumTime -= this.fixedDt;
      steps++;
    }
    return this.getTelemetry();
  }

  private substep(dt: number, vxCmd: number, vyCmd: number, omegaCmd: number): void {
    // 1. Differential bar coupling + hard stops (rocker ±12.5°, bogie ±26°)
    const thetaL = relativePitchX(this.chassis, this.rockerL);
    const thetaR = relativePitchX(this.chassis, this.rockerR);
    const omegaL = relativeOmegaX(this.chassis, this.rockerL);
    const omegaR = relativeOmegaX(this.chassis, this.rockerR);

    const chassisAxisX = this.chassis.quaternion.vmult(new CANNON.Vec3(1, 0, 0));

    // Anti-symmetric differential bar: thetaL + thetaR = 0 (tuned for 240 Hz stability)
    const diffErr = thetaL + thetaR;
    const diffRate = omegaL + omegaR;
    const tauDiff = -380 * diffErr - 45 * diffRate;

    let tauL = tauDiff - 18 * omegaL;
    let tauR = tauDiff - 18 * omegaR;
    if (thetaL > GEOM.rockerLimitRad) tauL -= 650 * (thetaL - GEOM.rockerLimitRad) + 55 * Math.max(0, omegaL);
    if (thetaL < -GEOM.rockerLimitRad) tauL -= 650 * (thetaL + GEOM.rockerLimitRad) + 55 * Math.min(0, omegaL);
    if (thetaR > GEOM.rockerLimitRad) tauR -= 650 * (thetaR - GEOM.rockerLimitRad) + 55 * Math.max(0, omegaR);
    if (thetaR < -GEOM.rockerLimitRad) tauR -= 650 * (thetaR + GEOM.rockerLimitRad) + 55 * Math.min(0, omegaR);

    this.rockerL.torque.vadd(chassisAxisX.scale(tauL), this.rockerL.torque);
    this.rockerR.torque.vadd(chassisAxisX.scale(tauR), this.rockerR.torque);
    this.chassis.torque.vadd(chassisAxisX.scale(-(tauL + tauR)), this.chassis.torque);

    // Bogie bearing damping + hard stops at ±26°
    for (const [rocker, bogie] of [
      [this.rockerL, this.bogieL],
      [this.rockerR, this.bogieR],
    ] as const) {
      const tb = relativePitchX(rocker, bogie);
      const wb = relativeOmegaX(rocker, bogie);
      let tauB = -14 * wb;
      if (tb > GEOM.bogieLimitRad) tauB -= 550 * (tb - GEOM.bogieLimitRad) + 45 * Math.max(0, wb);
      if (tb < -GEOM.bogieLimitRad) tauB -= 550 * (tb + GEOM.bogieLimitRad) + 45 * Math.min(0, wb);
      const rAxisX = rocker.quaternion.vmult(new CANNON.Vec3(1, 0, 0));
      bogie.torque.vadd(rAxisX.scale(tauB), bogie.torque);
      rocker.torque.vadd(rAxisX.scale(-tauB), rocker.torque);
    }

    // 2. Swerve commands for all 6 wheels
    const cmds = computeSwerveCommands(this.swerveMode, vxCmd, vyCmd, omegaCmd, this.steerRad);
    const driving = Math.hypot(vxCmd, vyCmd) > 0.02 || Math.abs(omegaCmd) > 0.02;
    if (this.mitigation.wheelWalking && driving) {
      this.walkPhase = (this.walkPhase + dt * 2.4) % (2 * Math.PI);
    }

    const maxSteerStep = 4.5 * dt;
    for (let i = 0; i < 6; i++) {
      let diff = cmds[i].steerRad - this.steerRad[i];
      while (diff > Math.PI) diff -= 2 * Math.PI;
      while (diff < -Math.PI) diff += 2 * Math.PI;
      this.steerRad[i] += Math.max(-maxSteerStep, Math.min(maxSteerStep, diff));
    }

    // 3. Per-wheel terrain contact + Bekker / Wong-Reece terramechanics
    const R = GEOM.wheelRadius;
    const b = this.mitigation.wheelWidthM;
    const reg = LUNAR_REGOLITH;
    const chassisFwd = this.chassis.quaternion.vmult(new CANNON.Vec3(0, 0, -1));
    const chassisLeft = this.chassis.quaternion.vmult(new CANNON.Vec3(-1, 0, 0));

    // Numerically stable vertical regolith contact stiffness bounded by body mass & 240 Hz dt
    const mShare = this.cachedMassCg.totalMassKg / 6;
    const kMaxStable = 22000; // N/m (sqrt(22000/85) = 16 rad/s -> ultra-stable at 240 Hz!)
    const cVert = 2.0 * 0.85 * Math.sqrt(kMaxStable * mShare); // near-critically damped

    for (let i = 0; i < 6; i++) {
      const parent = this.wheelParents[i];
      const localOff = this.wheelLocalOffsets[i];
      const wPos = parent.pointToWorldFrame(localOff);
      const tel = this.wheelTel[i];
      tel.worldPos = { x: wPos.x, y: wPos.y, z: wPos.z };
      tel.steerRad = this.steerRad[i];

      const hBase = this.terrain.heightAt(wPos.x, wPos.z);
      const rockBoost = this.terrain.rockHeightBoost ? this.terrain.rockHeightBoost(wPos.x, wPos.z) : 0;
      const hSurf = hBase + rockBoost;
      const nObj = this.terrain.normalAt(wPos.x, wPos.z);
      const nVec = new CANNON.Vec3(nObj.x, nObj.y, nObj.z).unit();
      const softness = this.terrain.softnessAt ? this.terrain.softnessAt(wPos.x, wPos.z) : 1.0;

      // Normal-projected penetration of wheel bottom below terrain surface
      const pen = ((hSurf - wPos.y) * nVec.y) + R;
      if (pen <= 0) {
        tel.grounded = false;
        tel.normalLoadN = 0;
        tel.groundPressureKPa = 0;
        tel.staticSinkageM = 0;
        tel.slipSinkageM = 0;
        tel.totalSinkageM = 0;
        tel.drawbarPullN = 0;
        tel.slipRatio = 0;
        tel.slipWarning = false;
        tel.sinkageWarning = false;
        this.prevSlipSinkM[i] *= 0.92;
        continue;
      }

      tel.grounded = true;
      const contactPt = wPos.vsub(nVec.scale(R));
      const velAtWheel = parent.getVelocityAtWorldPoint(contactPt, new CANNON.Vec3());
      const vNorm = velAtWheel.dot(nVec);

      // Bekker load-sinkage curve with slip-sinkage dig-in offset (capped slope for stability)
      const penEff = Math.max(0, pen - this.prevSlipSinkM[i]);
      const kEff = (reg.kc + b * reg.kphi) * softness;
      const FnBekker = ((3 - reg.n) / 3) * kEff * Math.sqrt(2 * R) * Math.pow(penEff, (2 * reg.n + 1) / 2);
      const FnLinearCap = kMaxStable * penEff;
      const Fn = Math.max(0, Math.min(1400, Math.min(FnBekker, FnLinearCap) - cVert * vNorm));

      // Steered wheel forward & lateral unit vectors projected onto terrain tangent plane
      const cs = Math.cos(this.steerRad[i]);
      const sn = Math.sin(this.steerRad[i]);
      const rawFwd = chassisFwd.scale(cs).vadd(chassisLeft.scale(sn));
      const tFwd = rawFwd.vsub(nVec.scale(rawFwd.dot(nVec)));
      if (tFwd.lengthSquared() > 1e-6) tFwd.normalize();
      else tFwd.set(0, 0, -1);
      const tLat = nVec.cross(tFwd);
      if (tLat.lengthSquared() > 1e-6) tLat.normalize();

      const vFwd = velAtWheel.dot(tFwd);
      const vLat = velAtWheel.dot(tLat);

      let vCmd = cmds[i].speedMps;
      if (this.mitigation.wheelWalking && Math.abs(vCmd) > 0.02) {
        const tripod = i === 0 || i === 3 || i === 4 ? 0 : Math.PI;
        const wave = Math.sin(this.walkPhase + tripod);
        vCmd *= 0.72 + 0.48 * Math.max(0, wave);
      }

      if (this.mitigation.tractionControl && Math.abs(vCmd) > 0.04) {
        const sTarget = 0.17;
        const sign = vCmd >= 0 ? 1 : -1;
        const vAligned = Math.max(0, sign * vFwd);
        const maxWheelV = Math.max(0.16, vAligned / (1 - sTarget));
        if (Math.abs(vCmd) > maxWheelV) vCmd = sign * maxWheelV;
      }

      let slip = 0;
      let Fdrive = 0;
      if (Math.abs(vCmd) > 0.02) {
        const denom = Math.max(Math.abs(vCmd), Math.abs(vFwd), 0.35);
        slip = Math.max(-0.95, Math.min(0.95, (vCmd - vFwd) / denom));
        const terra = evaluateWheelTerramechanics(Fn, slip, this.mitigation, reg, softness);
        const Rroll = terra.compactionResistN + terra.bulldozingResistN;
        const rollDir = Math.abs(vFwd) > 0.04 ? Math.sign(vFwd) : vFwd / 0.04;
        Fdrive = (slip >= 0 ? 1 : -1) * terra.grossTractionN - rollDir * Rroll;
        this.prevSlipSinkM[i] += (terra.slipSinkageM - this.prevSlipSinkM[i]) * Math.min(1, dt * 3.5);
        Object.assign(tel, terra);
      } else {
        const terra = evaluateWheelTerramechanics(Fn, 0.05, this.mitigation, reg, softness);
        const maxHold = terra.grossTractionN + terra.compactionResistN + 35;
        Fdrive = Math.max(-maxHold, Math.min(maxHold, -480 * vFwd));
        this.prevSlipSinkM[i] *= 0.98;
        Object.assign(tel, { ...terra, slipRatio: 0, slipWarning: false, drawbarPullN: Fdrive });
      }

      // Lateral regolith cornering resistance
      const phiRad = (reg.phiDeg * Math.PI) / 180;
      const maxLat = Fn * Math.tan(phiRad) * 1.15 + 30;
      const Flat = Math.max(-maxLat, Math.min(maxLat, -420 * vLat));

      // Apply force at wheel center (avoiding over-levered torque spikes on small bogie bodies)
      const Ftotal = nVec.scale(Fn).vadd(tFwd.scale(Fdrive)).vadd(tLat.scale(Flat));
      parent.applyForce(Ftotal, wPos.vsub(parent.position));

      const spinSpeed = Math.abs(vCmd) > 0.02 ? vCmd : vFwd;
      this.spinRad[i] = (this.spinRad[i] + (spinSpeed / R) * dt) % (2 * Math.PI);
      tel.spinRad = this.spinRad[i];
    }

    // 4. Keep rover inside 64x64 km Mons Mouton mesa quadtree (±31000 m around origin)
    const cx = this.chassis.position.x;
    const cz = this.chassis.position.z;
    if (cx < -43000) this.chassis.force.x += 900 * (-43000 - cx);
    if (cx > 21800) this.chassis.force.x -= 900 * (cx - 21800);
    if (cz < -27800) this.chassis.force.z += 900 * (-27800 - cz);
    if (cz > 37000) this.chassis.force.z -= 900 * (cz - 37000);

    if (this.swerveMode === 'CRAB' && driving) {
      // Active yaw-hold controller in Crab mode so body heading stays locked while translating
      const yawAxis = this.chassis.quaternion.vmult(new CANNON.Vec3(0, 1, 0));
      const yawRate = this.chassis.angularVelocity.dot(yawAxis);
      this.chassis.torque.vadd(yawAxis.scale(-420 * yawRate), this.chassis.torque);
    }

    this.world.step(dt);
  }

  public getTelemetry(): RoverSimTelemetry {
    const localSlopeDeg = this.getLocalSlopeDeg();
    const massCg = computeMassCgState(this.payloadMassKg, this.payloadDepthFrac, localSlopeDeg);
    this.cachedMassCg = massCg;

    let anySlipWarning = false;
    let anySinkageWarning = false;
    let maxSlipPct = 0;
    let maxSinkageMm = 0;
    let totalDrawbarPullN = 0;

    for (const w of this.wheelTel) {
      if (w.slipWarning) anySlipWarning = true;
      if (w.sinkageWarning) anySinkageWarning = true;
      maxSlipPct = Math.max(maxSlipPct, Math.abs(w.slipRatio) * 100);
      maxSinkageMm = Math.max(maxSinkageMm, w.totalSinkageM * 1000);
      totalDrawbarPullN += w.drawbarPullN;
    }

    const toDeg = 180 / Math.PI;
    const v = this.chassis.velocity;
    return {
      pos: { x: this.chassis.position.x, y: this.chassis.position.y, z: this.chassis.position.z },
      quat: {
        x: this.chassis.quaternion.x,
        y: this.chassis.quaternion.y,
        z: this.chassis.quaternion.z,
        w: this.chassis.quaternion.w,
      },
      yawRad: this.getYawRad(),
      speedMps: Math.hypot(v.x, v.z),
      localSlopeDeg,
      rockerLDeg: relativePitchX(this.chassis, this.rockerL) * toDeg,
      rockerRDeg: relativePitchX(this.chassis, this.rockerR) * toDeg,
      bogieLDeg: relativePitchX(this.rockerL, this.bogieL) * toDeg,
      bogieRDeg: relativePitchX(this.rockerR, this.bogieR) * toDeg,
      swerveMode: this.swerveMode,
      massCg,
      slopeCap: this.cachedSlopeCap,
      wheels: this.wheelTel,
      anySlipWarning,
      anySinkageWarning,
      maxSlipPct,
      maxSinkageMm,
      totalDrawbarPullN,
    };
  }
}
