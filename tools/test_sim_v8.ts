import { DEFAULT_MITIGATION, GEOM } from '../src/sim/config';
import { computeMassCgState } from '../src/sim/massCg';
import { computeSlopeCapability } from '../src/sim/terramechanics';

const MITIGATED = {
  wheelWidthM: 0.35,
  grouserHeightM: 0.028,
  grouserCount: 32,
  tractionControl: true,
  wheelWalking: true,
};

// Exact Zp = 450 mm depth fraction: (0.965 - 0.450) / (0.965 - 0.400) = 0.9115044
const d450 = (GEOM.payloadBay.maxCgZ - 0.450) / (GEOM.payloadBay.maxCgZ - GEOM.payloadBay.minCgZ);

console.log('=== SYSTEMS v31 PROVISIONAL CHECK CASE (500 kg @ Zp=450 mm) ===');
for (const [label, pay, d] of [
  ['0 kg Empty (curb)', 0, d450],
  ['329 kg Rated PROVISIONAL (Zp=965 lid+300)', 329, 0.0],
  ['329 kg Rated PROVISIONAL (Zp=450 low-well)', 329, d450],
  ['500 kg CHECK CASE (Zp=450 low-well)', 500, d450],
] as const) {
  const st = computeMassCgState(pay, d, 0);
  console.log(`${label}: curb=${st.curbMassKg.toFixed(3)}kg gross=${st.totalMassKg.toFixed(1)}kg overRated=${st.overRated} | CSV_CG=(${(st.cg.x*1000).toFixed(2)}, ${(st.cg.z*1000).toFixed(1)})mm tipEnvZ=${(st.cgTipEnvelopeZ*1000).toFixed(1)}mm | Nose=${st.tip.noseDeg.toFixed(2)}° Tail=${st.tip.tailDeg.toFixed(2)}° Side_v31(L/R)=${st.tip.leftDeg.toFixed(2)}°/${st.tip.rightDeg.toFixed(2)}° Side_wide=${st.tip.sideWideDeg.toFixed(2)}°`);
}

console.log('\n=== TERRAMECHANICS (v31 PROVISIONAL): 0 kg, 329 kg (Rated), 500 kg (Test>Rated) ===');
for (const payload of [0, 329, 500]) {
  const mc = computeMassCgState(payload, d450, 0);
  for (const [label, cfg] of [
    ['Baseline (216mm, 12mmx24, TC=off, Walk=off)', DEFAULT_MITIGATION],
    ['+Traction Control only', { ...DEFAULT_MITIGATION, tractionControl: true }],
    ['+Wide 350mm + 28mmx32 grousers', { ...DEFAULT_MITIGATION, wheelWidthM: 0.35, grouserHeightM: 0.028, grouserCount: 32 }],
    ['Full Mitigations (350mm, 28mmx32, TC=on, Walk=on)', MITIGATED],
  ] as const) {
    const cap = computeSlopeCapability(mc.totalMassKg, { x: mc.cg.x, y: 0, z: mc.cgTipEnvelopeZ }, cfg);
    console.log(`[${payload}kg, gross ${mc.totalMassKg.toFixed(1)}kg] ${label}: flatSink=${cap.staticSinkageFlatMm.toFixed(1)}mm P=${cap.groundPressureFlatKPa.toFixed(2)}kPa | maxSlope=${cap.maxClimbableSlopeDeg.toFixed(1)}° slip@max=${cap.optimalSlipPct.toFixed(0)}% sink@max=${cap.sinkageAtMaxSlopeMm.toFixed(1)}mm`);
  }
}
