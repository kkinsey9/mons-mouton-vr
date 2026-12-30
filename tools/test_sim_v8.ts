import { DEFAULT_MITIGATION } from '../src/sim/config';
import { computeMassCgState } from '../src/sim/massCg';
import { computeSlopeCapability } from '../src/sim/terramechanics';
import { RockerBogieSim } from '../src/sim/rockerBogiePhysics';

const MITIGATED = {
  wheelWidthM: 0.35,
  grouserHeightM: 0.028,
  grouserCount: 32,
  tractionControl: true,
  wheelWalking: true,
};

console.log('=== MASS, CG & TIP ANGLES ===');
for (const depth of [1.0, 0.85, 0.0]) {
  const st0 = computeMassCgState(0, depth, 0);
  const st500 = computeMassCgState(500, depth, 0);
  console.log(`depth=${depth}: curb=${st0.curbMassKg.toFixed(3)}kg CG=(${st0.cg.x.toFixed(3)},${st0.cg.z.toFixed(3)}) emptyTip(N/T/L/R)=${st0.tip.noseDeg.toFixed(1)}/${st0.tip.tailDeg.toFixed(1)}/${st0.tip.leftDeg.toFixed(1)}/${st0.tip.rightDeg.toFixed(1)} | 500kg total=${st500.totalMassKg.toFixed(1)}kg CGz=${st500.cg.z.toFixed(3)} loadedTip=${st500.tip.noseDeg.toFixed(1)}/${st500.tip.tailDeg.toFixed(1)}/${st500.tip.leftDeg.toFixed(1)}/${st500.tip.rightDeg.toFixed(1)}`);
}

console.log('\n=== TERRAMECHANICS: 0 kg & 500 kg, BASELINE vs MITIGATIONS ===');
for (const payload of [0, 500]) {
  const mc = computeMassCgState(payload, 0.85, 0);
  for (const [label, cfg] of [
    ['Baseline (216mm, 12mmx24, TC=off, Walk=off)', DEFAULT_MITIGATION],
    ['+Traction Control only', { ...DEFAULT_MITIGATION, tractionControl: true }],
    ['+Wide 350mm + 28mmx32 grousers', { ...DEFAULT_MITIGATION, wheelWidthM: 0.35, grouserHeightM: 0.028, grouserCount: 32 }],
    ['Full Mitigations (350mm, 28mmx32, TC=on, Walk=on)', MITIGATED],
  ] as const) {
    const cap = computeSlopeCapability(mc.totalMassKg, mc.cg, cfg);
    console.log(`[${payload}kg] ${label}: flatSink=${cap.staticSinkageFlatMm.toFixed(1)}mm P=${cap.groundPressureFlatKPa.toFixed(2)}kPa | maxSlope=${cap.maxClimbableSlopeDeg.toFixed(1)}deg slip@max=${cap.optimalSlipPct.toFixed(0)}% sink@max=${cap.sinkageAtMaxSlopeMm.toFixed(1)}mm`);
  }
}

console.log('\n=== CANNON-ES ARTICULATION & CRAB PHYSICS TEST ===');
const slopeTan = Math.tan(12 * Math.PI / 180);
const terr = {
  heightAt: (x: number, z: number) =>
    -z * slopeTan + (x < -0.3 && Math.abs(z + 2) < 1.2 ? 0.16 * Math.cos((z + 2) * Math.PI / 2.4) : 0),
  normalAt: (x: number, z: number) => {
    const eps = 0.05;
    const dhx = (terr.heightAt(x + eps, z) - terr.heightAt(x - eps, z)) / (2 * eps);
    const dhz = (terr.heightAt(x, z + eps) - terr.heightAt(x, z - eps)) / (2 * eps);
    const l = Math.hypot(dhx, 1, dhz);
    return { x: -dhx / l, y: 1 / l, z: -dhz / l };
  },
};
const sim = new RockerBogieSim(terr, 0, -2, 0);
sim.setPayload(500, 0.85);
for (let i = 0; i < 120; i++) sim.step(1 / 60, 1.0, 0, 0);
let tel = sim.getTelemetry();
console.log(`Slope+bump 500kg drive: pos=(${tel.pos.x.toFixed(2)},${tel.pos.y.toFixed(2)},${tel.pos.z.toFixed(2)}) v=${tel.speedMps.toFixed(2)}m/s rockerL/R=${tel.rockerLDeg.toFixed(1)}/${tel.rockerRDeg.toFixed(1)}deg bogieL/R=${tel.bogieLDeg.toFixed(1)}/${tel.bogieRDeg.toFixed(1)}deg maxSlip=${tel.maxSlipPct.toFixed(1)}% maxSink=${tel.maxSinkageMm.toFixed(1)}mm`);
console.log('  per-wheel FN(N):', tel.wheels.map(w => w.id + ':' + w.normalLoadN.toFixed(0)).join(' '));
console.log('  per-wheel sink(mm):', tel.wheels.map(w => w.id + ':' + (w.totalSinkageM * 1000).toFixed(1)).join(' '));

sim.swerveMode = 'CRAB';
const yaw0 = sim.getYawRad();
for (let i = 0; i < 120; i++) sim.step(1 / 60, 0.8, 0.8, 0);
tel = sim.getTelemetry();
console.log(`Crab drive: pos=(${tel.pos.x.toFixed(2)},${tel.pos.z.toFixed(2)}) yawDelta=${((tel.yawRad - yaw0) * 180 / Math.PI).toFixed(2)}deg steer=${tel.wheels.map(w => (w.steerRad * 180 / Math.PI).toFixed(0)).join(',')}deg`);
