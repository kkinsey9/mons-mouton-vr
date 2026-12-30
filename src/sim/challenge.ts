// Repeatable Seeded Obstacle Challenge Mode (v9)
// Scatters extra boulders (0.1 - 2.0 m), small impact craters, and steep pockets tagged "challenge"
// so they remain strictly distinct from "orbital-mapped" and "statistical" rocks.

export interface ChallengeBoulder {
  x: number;
  z: number;
  diameterM: number;
  heightM: number;
  tag: 'challenge';
}

export interface ChallengeCrater {
  x: number;
  z: number;
  radiusM: number;
  depthM: number;
  rimHeightM: number;
}

export interface ChallengeSteepPocket {
  x: number;
  z: number;
  radiusM: number;
  peakHeightM: number;
}

export interface ChallengeField {
  enabled: boolean;
  seed: number;
  centerX: number;
  centerZ: number;
  boulders: ChallengeBoulder[];
  craters: ChallengeCrater[];
  pockets: ChallengeSteepPocket[];
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Generate a repeatable obstacle challenge field around (centerX, centerZ) within radiusM */
export function generateChallengeField(
  seed: number,
  centerX: number,
  centerZ: number,
  radiusM = 120,
  enabled = true,
): ChallengeField {
  if (!enabled) {
    return { enabled: false, seed, centerX, centerZ, boulders: [], craters: [], pockets: [] };
  }
  const rnd = mulberry32(seed * 2654435761 + 17);
  const boulders: ChallengeBoulder[] = [];
  const craters: ChallengeCrater[] = [];
  const pockets: ChallengeSteepPocket[] = [];

  // 160 extra challenge boulders (0.10 - 2.00 m diameter)
  for (let i = 0; i < 160; i++) {
    const a = rnd() * Math.PI * 2;
    const r = 8 + Math.sqrt(rnd()) * (radiusM - 8);
    const x = centerX + Math.cos(a) * r;
    const z = centerZ + Math.sin(a) * r;
    // Skew toward 0.15-0.8 m with plenty of >0.35 m blocking boulders (up to 2.0 m)
    const u = rnd();
    const dia = u < 0.45 ? 0.12 + rnd() * 0.28 : u < 0.80 ? 0.40 + rnd() * 0.65 : 1.05 + rnd() * 0.95;
    const h = dia * (0.55 + rnd() * 0.30);
    boulders.push({ x, z, diameterM: dia, heightM: h, tag: 'challenge' });
  }

  // 18 small craters (1.5 - 5.0 m radius, 0.3 - 1.1 m deep)
  for (let i = 0; i < 18; i++) {
    const a = rnd() * Math.PI * 2;
    const r = 14 + Math.sqrt(rnd()) * (radiusM - 16);
    const x = centerX + Math.cos(a) * r;
    const z = centerZ + Math.sin(a) * r;
    const cr = 1.5 + rnd() * 3.5;
    const depth = cr * (0.18 + rnd() * 0.10);
    craters.push({ x, z, radiusM: cr, depthM: depth, rimHeightM: depth * 0.18 });
  }

  // 12 steep pockets / mounds (3 - 6 m radius, 16-23 deg local slopes)
  for (let i = 0; i < 12; i++) {
    const a = rnd() * Math.PI * 2;
    const r = 14 + Math.sqrt(rnd()) * (radiusM - 16);
    const x = centerX + Math.cos(a) * r;
    const z = centerZ + Math.sin(a) * r;
    const pr = 3.0 + rnd() * 3.0;
    const pk = pr * (0.32 + rnd() * 0.12);
    pockets.push({ x, z, radiusM: pr, peakHeightM: pk });
  }

  return { enabled: true, seed, centerX, centerZ, boulders, craters, pockets };
}

/** Local terrain elevation delta (m) from challenge craters & steep pockets */
export function challengeHeightDelta(field: ChallengeField, x: number, z: number): number {
  if (!field.enabled) return 0;
  let dz = 0;
  for (let i = 0; i < field.craters.length; i++) {
    const c = field.craters[i];
    const d = Math.hypot(x - c.x, z - c.z);
    if (d >= c.radiusM * 1.45) continue;
    const u = d / c.radiusM;
    if (u < 1.0) {
      dz -= c.depthM * (1 - u * u);
    } else {
      const rim = Math.max(0, 1 - (u - 1.0) / 0.45);
      dz += c.rimHeightM * rim * rim;
    }
  }
  for (let i = 0; i < field.pockets.length; i++) {
    const p = field.pockets[i];
    const d = Math.hypot(x - p.x, z - p.z);
    if (d >= p.radiusM) continue;
    const u = d / p.radiusM;
    dz += p.peakHeightM * Math.cos(u * Math.PI * 0.5);
  }
  return dz;
}
