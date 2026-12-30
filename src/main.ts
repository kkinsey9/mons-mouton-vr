import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import * as THREE from 'three';
import { VRButton } from 'three/examples/jsm/webxr/VRButton.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GEOM, DEFAULT_MITIGATION, MitigationConfig } from './sim/config';
import { RockerBogieSim, RoverSimTelemetry } from './sim/rockerBogiePhysics';
import { RoverVisualAssembly } from './sim/roverVisuals';
import { SwerveMode, SWERVE_MODES, SWERVE_MODE_LABELS } from './sim/swerve';
import { QuadtreeTerrain } from './sim/quadtreeTerrain';
interface OrbitalShadowFile { coverage_valid_km2: number; coverage_illum_km2: number; total_detected: number; boulders: [number, number, number, number, number][]; }
interface DtmUnverifiedFile { total: number; boulders: [number, number, number, number][]; }
import { generateChallengeField, challengeHeightDelta, ChallengeField } from './sim/challenge';
import { AutonomousNavigator, NavOutput, AutoNavRunLog, RockSourceTag, senseLimelight4Stereo, WorldObstacleInput } from './sim/autonav';
import { computeLunarEphemeris, DEFAULT_SUNLIT_EPOCH_MS, createPhasedEarthMesh, LunarSkyState } from './sim/lunarEphemeris';
import { createHapkeUniforms, applyHapkeRegolithShader } from './sim/hapkeMaterial';
import { createFarHorizonRing } from './sim/farHorizon';
import { LunarWheelEffects, WheelSample } from './sim/wheelEffects';
import { LunarRoverAudio } from './sim/lunarAudio';
import { VRComfortVignette } from './sim/vrComfort';

// ---------- v9 full-mesa quadtree terrain (1,857.25 km² Mons Mouton Summit Mesa) ----------
const NOGO = 15;
const CAUTION = 12;
const SPEEDS = [0.5, 1.5, 4.0];
const VIEWS = ['Cockpit', '2.2 m Mast Cam', 'Chase Cam', 'Wheel Cam', 'Mesa Overview'] as const;

let qTerrain!: QuadtreeTerrain;
let E0 = 6046.3;
let HALF_X = 32000;
let HALF_Z = 32000;

function heightAt(x: number, z: number): number { return qTerrain.heightAt(x, z); }
function terrainNormalAt(x: number, z: number): { x: number; y: number; z: number } { return qTerrain.normalAt(x, z); }
function slopeAt(x: number, z: number): number { return qTerrain.slopeAt(x, z); }
const inBounds = (x: number, z: number, m = 25) => qTerrain.inBounds(x, z, m);

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 165000);

// v11: Real selenocentric Sun & Earth ephemeris + Hapke regolith shader uniforms
let lunarEpochMs = DEFAULT_SUNLIT_EPOCH_MS;
let skyState: LunarSkyState = computeLunarEphemeris(new Date(lunarEpochMs));
const hapkeUniforms = createHapkeUniforms(skyState.sunDir);
const wheelEffects = new LunarWheelEffects();
scene.add(wheelEffects.group);
const lunarAudio = new LunarRoverAudio();
const vrComfort = new VRComfortVignette();
scene.add(vrComfort.mesh);
let xrFoveationActive = false;
let xrFoveationLevel = 0;

// ---------- procedural lunar regolith texture set (1024) ----------
const TEX = 1024;
const MAXANISO = renderer.capabilities.getMaxAnisotropy();
function hash2(ix: number, iy: number, seed: number) {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x: number, y: number, per: number, seed: number) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const w = (i: number) => ((i % per) + per) % per;
  const a = hash2(w(ix), w(iy), seed), b = hash2(w(ix + 1), w(iy), seed);
  const c = hash2(w(ix), w(iy + 1), seed), d = hash2(w(ix + 1), w(iy + 1), seed);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
function fbm(u: number, v: number, base: number, oct: number, seed: number) {
  let sum = 0, amp = 0.5, per = base, f = base;
  for (let o = 0; o < oct; o++) { sum += amp * vnoise(u * f, v * f, per, seed + o * 17); amp *= 0.5; per *= 2; f *= 2; }
  return sum;
}
interface Craterlet { x: number; y: number; r: number; depth: number }
function makeCraterlets(n: number, seed: number, rmin: number, rmax: number): Craterlet[] {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const out: Craterlet[] = [];
  for (let i = 0; i < n; i++) out.push({ x: rnd(), y: rnd(), r: rmin + Math.pow(rnd(), 2) * (rmax - rmin), depth: 0.5 + rnd() * 0.5 });
  return out;
}
function craterField(list: Craterlet[], u: number, v: number) {
  let h = 0;
  for (const c of list) {
    let dx = Math.abs(u - c.x), dy = Math.abs(v - c.y);
    if (dx > 0.5) dx = 1 - dx; if (dy > 0.5) dy = 1 - dy;
    const d = Math.hypot(dx, dy) / c.r;
    if (d > 1.6) continue;
    if (d < 1) h -= c.depth * (1 - d * d) * 0.8;
    h += c.depth * 0.28 * Math.exp(-((d - 1.05) * (d - 1.05)) / 0.05);
  }
  return h;
}
function makeRegolithSet() {
  const S = TEX;
  const micro = makeCraterlets(22, 99, 0.008, 0.03);
  const hgt = new Float32Array(S * S);
  const alb = document.createElement('canvas'); alb.width = alb.height = S;
  const rgh = document.createElement('canvas'); rgh.width = rgh.height = S;
  const nrm = document.createElement('canvas'); nrm.width = nrm.height = S;
  const actx = alb.getContext('2d')!, rctx = rgh.getContext('2d')!, nctx = nrm.getContext('2d')!;
  const ai = actx.createImageData(S, S), ri = rctx.createImageData(S, S), ni = nctx.createImageData(S, S);
  let seed = 4242;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, i = y * S + x;
    const broad = fbm(u, v, 4, 4, 3);
    const grain = fbm(u, v, 32, 3, 11);
    const fine = rnd();
    const cr = craterField(micro, u, v);
    hgt[i] = broad * 0.55 + grain * 0.3 + cr * 0.9 + fine * 0.05;
    let a = 112 + (broad - 0.5) * 26 + (grain - 0.5) * 40 + (fine - 0.5) * 34 + cr * 9;
    if (fine > 0.992) a += 38;
    a = Math.max(40, Math.min(210, a));
    ai.data[i * 4] = a; ai.data[i * 4 + 1] = a * 0.985; ai.data[i * 4 + 2] = a * 0.95; ai.data[i * 4 + 3] = 255;
    const r = Math.max(180, Math.min(255, 236 + (grain - 0.5) * 30 - cr * 10));
    ri.data[i * 4] = ri.data[i * 4 + 1] = ri.data[i * 4 + 2] = r; ri.data[i * 4 + 3] = 255;
  }
  const H = (x: number, y: number) => hgt[((y + S) % S) * S + ((x + S) % S)];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    const dx = (H(x + 1, y) - H(x - 1, y)) * 1.6, dy = (H(x, y + 1) - H(x, y - 1)) * 1.6;
    const len = Math.hypot(dx, dy, 1);
    ni.data[i] = (-dx / len * 0.5 + 0.5) * 255;
    ni.data[i + 1] = (dy / len * 0.5 + 0.5) * 255;
    ni.data[i + 2] = (1 / len * 0.5 + 0.5) * 255;
    ni.data[i + 3] = 255;
  }
  actx.putImageData(ai, 0, 0); rctx.putImageData(ri, 0, 0); nctx.putImageData(ni, 0, 0);
  const mk = (cv: HTMLCanvasElement, srgb: boolean) => {
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(60, 60);
    t.anisotropy = MAXANISO;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: mk(alb, true), normalMap: mk(nrm, false), roughnessMap: mk(rgh, false) };
}

const regolith = makeRegolithSet();
qTerrain = await QuadtreeTerrain.load(import.meta.env.BASE_URL, regolith.map);
for (const tm of qTerrain.getMaterials()) {
  applyHapkeRegolithShader(tm, hapkeUniforms, { applyCurvature: true, tag: tm === qTerrain.getMaterials()[0] ? 'plain' : 'overlay' });
}
const farHorizonRing = createFarHorizonRing(qTerrain, regolith.map, hapkeUniforms);
scene.add(farHorizonRing);
E0 = qTerrain.E0;
HALF_X = qTerrain.rootSize / 2;
HALF_Z = qTerrain.rootSize / 2;
scene.add(qTerrain.group);
qTerrain.updateLOD(0, 0);

let overlayOn = false;
function applyOverlay() {
  qTerrain.setOverlay(overlayOn);
  const btn = document.getElementById('bOverlay')!;
  btn.textContent = 'GO / NO-GO: ' + (overlayOn ? 'ON' : 'OFF');
  btn.classList.toggle('on', overlayOn);
}

// ---------- sculpted lunar rocks (instanced, deterministic) ----------
function rockNoise3(x: number, y: number, z: number, seed: number) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let fx = x - ix, fy = y - iy, fz = z - iz;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const h = (a: number, b: number, c: number) => hash2(a * 57 + c * 131, b * 113 + c * 7, seed);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const x00 = l(h(ix, iy, iz), h(ix + 1, iy, iz), fx), x10 = l(h(ix, iy + 1, iz), h(ix + 1, iy + 1, iz), fx);
  const x01 = l(h(ix, iy, iz + 1), h(ix + 1, iy, iz + 1), fx), x11 = l(h(ix, iy + 1, iz + 1), h(ix + 1, iy + 1, iz + 1), fx);
  return l(l(x00, x10, fy), l(x01, x11, fy), fz);
}
function makeLunarRock(seed: number, detail: number, rough: number, planes: number) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const stretch = new THREE.Vector3(0.85 + rnd() * 0.4, 0.78 + rnd() * 0.25, 0.85 + rnd() * 0.4);
  const cuts: { n: THREE.Vector3; d: number }[] = [];
  for (let k = 0; k < planes; k++) cuts.push({ n: new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize(), d: 0.62 + rnd() * 0.25 });
  const disp: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    let n = 0, amp = 0.5, f = 1.3;
    for (let o = 0; o < 4; o++) { const q = rockNoise3(v.x * f + 10, v.y * f + 20, v.z * f + 30, seed + o); n += amp * (1 - Math.abs(q * 2 - 1)); amp *= 0.5; f *= 2.1; }
    let r = 0.78 + rough * (n - 0.5) * 0.9;
    for (const c of cuts) { const pr = v.dot(c.n); if (pr > 0) r = Math.min(r, c.d / pr); }
    disp.push(r);
  }
  const acc = new Map<string, [number, number]>();
  const key = (i: number) => pos.getX(i).toFixed(4) + ',' + pos.getY(i).toFixed(4) + ',' + pos.getZ(i).toFixed(4);
  for (let i = 0; i < pos.count; i++) { const k = key(i); const a = acc.get(k) || [0, 0]; a[0] += disp[i]; a[1]++; acc.set(k, a); }
  const cols = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const a = acc.get(key(i))!; const r = a[0] / a[1];
    v.fromBufferAttribute(pos, i).normalize();
    pos.setXYZ(i, v.x * r * stretch.x, v.y * r * stretch.y, v.z * r * stretch.z);
    const pit = rockNoise3(v.x * 9 + 3, v.y * 9 + 5, v.z * 9 + 7, seed + 50);
    const shade = 0.78 + 0.22 * THREE.MathUtils.clamp((r - 0.6) / 0.5, 0, 1) - 0.12 * (pit > 0.62 ? 1 : 0);
    cols[i * 3] = shade; cols[i * 3 + 1] = shade * 0.99; cols[i * 3 + 2] = shade * 0.96;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  g.computeVertexNormals();
  return g;
}
function makeRockTexture() {
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, i = (y * S + x) * 4;
    const n = fbm(u, v, 8, 4, 71);
    const a = 120 + (n - 0.5) * 70;
    img.data[i] = a; img.data[i + 1] = a * 0.99; img.data[i + 2] = a * 0.96; img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  let seed = 5;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let k = 0; k < 160; k++) {
    const x = rnd() * S, y = rnd() * S, r = 1 + rnd() * 4;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(30,30,30,0.6)'); g.addColorStop(1, 'rgba(160,160,155,0.0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAXANISO;
  return t;
}
const rockList: number[] = []; // [x, z, dia, heightAboveGround] per rock (4 floats)
const rockTags: RockSourceTag[] = []; // parallel tag: 'orbital-mapped' | 'statistical' | 'challenge'
const rockMeshes: THREE.InstancedMesh[] = [];
let orbitalShadowCount = 0, dtmUnverifiedCount = 0, statisticalCount = 0, challengeCount = 0;
let baseRockCount = 0; // index boundary before dynamic challenge rocks
const rockTexShared = makeRockTexture();
const rockGeoSet = [makeLunarRock(11, 3, 1.0, 2), makeLunarRock(23, 3, 0.85, 3), makeLunarRock(37, 3, 1.25, 1), makeLunarRock(51, 2, 0.9, 2)];
const statRockMat = new THREE.MeshStandardMaterial({ map: rockTexShared, normalMap: regolith.normalMap, normalScale: new THREE.Vector2(0.18, 0.18), vertexColors: true, roughness: 0.96, metalness: 0.0, color: 0xbcb8b0 });
const orbitalShadowMat = new THREE.MeshStandardMaterial({ map: rockTexShared, normalMap: regolith.normalMap, normalScale: new THREE.Vector2(0.24, 0.24), vertexColors: true, roughness: 0.84, metalness: 0.08, color: 0x9ce8fa });
const dtmUnverMat = new THREE.MeshStandardMaterial({ map: rockTexShared, normalMap: regolith.normalMap, normalScale: new THREE.Vector2(0.20, 0.20), vertexColors: true, roughness: 0.92, metalness: 0.03, color: 0xe6c896 });
const challengeRockMat = new THREE.MeshStandardMaterial({ map: rockTexShared, normalMap: regolith.normalMap, normalScale: new THREE.Vector2(0.20, 0.20), vertexColors: true, roughness: 0.90, metalness: 0.05, color: 0xf490d0 });
applyHapkeRegolithShader(statRockMat, hapkeUniforms, { applyCurvature: false, tag: 'rock_stat' });
applyHapkeRegolithShader(orbitalShadowMat, hapkeUniforms, { applyCurvature: false, tag: 'rock_orb' });
applyHapkeRegolithShader(dtmUnverMat, hapkeUniforms, { applyCurvature: false, tag: 'rock_dtm' });
applyHapkeRegolithShader(challengeRockMat, hapkeUniforms, { applyCurvature: false, tag: 'rock_chal' });
let challengeRockMesh: THREE.InstancedMesh | null = null;
let challengeField: ChallengeField = generateChallengeField(42, 0, 0, 120, false);
let challengeOn = false;
let challengeSeed = 42;

{
  const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3();
  // (A1) REAL ORBITAL-SHADOW BOULDERS detected from 0.90-1.00 m/px LROC NAC cast shadows (NOBILE04 + NOBILE01)
  try {
    const shData: OrbitalShadowFile = await (await fetch(import.meta.env.BASE_URL + 'orbital_shadow_boulders.json')).json();
    const shMesh = new THREE.InstancedMesh(rockGeoSet[2], orbitalShadowMat, shData.boulders.length);
    shMesh.frustumCulled = false;
    let nSh = 0;
    for (let i = 0; i < shData.boulders.length; i++) {
      const [bx, bz, dia, hgt] = shData.boulders[i];
      if (Math.hypot(bx, bz) < 10) continue;
      const sx = dia * 0.54;
      const sy = Math.max(0.24, hgt * 1.05);
      p.set(bx, heightAt(bx, bz) + sy * 0.22, bz);
      e.set(0.08 * Math.sin(i), (i * 2.39996) % (Math.PI * 2), 0.08 * Math.cos(i));
      q.setFromEuler(e);
      sc.set(sx, sy, sx * (0.86 + 0.28 * ((i % 7) / 6)));
      m.compose(p, q, sc);
      shMesh.setMatrixAt(nSh++, m);
      rockList.push(bx, bz, dia, sy);
      rockTags.push('orbital-shadow');
    }
    shMesh.count = nSh;
    shMesh.castShadow = false;
    shMesh.receiveShadow = true;
    orbitalShadowCount = nSh;
    scene.add(shMesh);
    rockMeshes.push(shMesh);
  } catch (err) {
    console.warn('orbital_shadow_boulders.json failed to load', err);
  }

  // (A2) DTM RELIEF, UNVERIFIED: 3 m DTM local bumps strictly OUTSIDE illuminated shadow coverage
  try {
    const dtmData: DtmUnverifiedFile = await (await fetch(import.meta.env.BASE_URL + 'dtm_relief_unverified.json')).json();
    const dtmMesh = new THREE.InstancedMesh(rockGeoSet[1], dtmUnverMat, dtmData.boulders.length);
    dtmMesh.frustumCulled = false;
    let nDtm = 0;
    for (let i = 0; i < dtmData.boulders.length; i++) {
      const [bx, bz, dia, prom] = dtmData.boulders[i];
      if (Math.hypot(bx, bz) < 12) continue;
      const sx = dia * 0.50;
      const sy = Math.max(0.40, prom * 0.90);
      p.set(bx, heightAt(bx, bz) + sy * 0.20, bz);
      e.set(0.06 * Math.cos(i), (i * 1.618) % (Math.PI * 2), 0.06 * Math.sin(i));
      q.setFromEuler(e);
      sc.set(sx, sy, sx * 0.92);
      m.compose(p, q, sc);
      dtmMesh.setMatrixAt(nDtm++, m);
      rockList.push(bx, bz, dia, sy);
      rockTags.push('dtm-unverified');
    }
    dtmMesh.count = nDtm;
    dtmMesh.castShadow = false;
    dtmMesh.receiveShadow = true;
    dtmUnverifiedCount = nDtm;
    scene.add(dtmMesh);
    rockMeshes.push(dtmMesh);
  } catch (err) {
    console.warn('dtm_relief_unverified.json failed to load', err);
  }

  // (B) SUB-RESOLUTION STATISTICAL ROCKS (0.15-2.0 m lunar highland power-law SFD around Moon Base patch)
  let seed = 777;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const statPatch = 220; // ±220 m around Moon Base (never presented as orbital-mapped)
  const counts = [140, 120, 110, 260];
  rockGeoSet.forEach((g, vi) => {
    const cobble = vi === 3;
    const mesh = new THREE.InstancedMesh(g, statRockMat, counts[vi]);
    let n = 0, tries = 0;
    while (n < counts[vi] && tries < 20000) {
      tries++;
      let x: number, z: number;
      if (cobble && rnd() < 0.55) {
        const a = rnd() * Math.PI * 2, d = 3 + Math.sqrt(rnd()) * 40;
        x = Math.cos(a) * d; z = Math.sin(a) * d;
      } else { x = (rnd() * 2 - 1) * statPatch; z = (rnd() * 2 - 1) * statPatch; }
      if (Math.hypot(x, z) < (cobble ? 2.5 : 8)) continue;
      if (Math.hypot(x - 10, z - 100) < 28) continue;
      const s = cobble ? 0.06 + Math.pow(rnd(), 2) * 0.16 : 0.28 + Math.pow(rnd(), 2.2) * 0.95;
      const sy = s * (0.65 + rnd() * 0.35);
      p.set(x, heightAt(x, z) + sy * 0.22, z);
      e.set((rnd() - 0.5) * 0.5, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.5); q.setFromEuler(e);
      sc.set(s * (0.85 + rnd() * 0.4), sy, s * (0.85 + rnd() * 0.4));
      m.compose(p, q, sc); mesh.setMatrixAt(n++, m);
      rockList.push(x, z, s * 1.5, 0.97 * sy);
      rockTags.push('statistical');
    }
    mesh.count = n;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    statisticalCount += n;
    scene.add(mesh);
    rockMeshes.push(mesh);
  });
  baseRockCount = rockTags.length;
}

// v11 Quest 2 72 fps optimization: dedicated low-poly near-field rock shadow caster (<=48 rocks within 42 m = <=3,840 tris)
const MAX_NEAR_SHADOW_ROCKS = 48;
const nearShadowGeo = makeLunarRock(37, 1, 0.9, 2); // 80 tris per boulder
const nearShadowMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
const nearShadowRocks = new THREE.InstancedMesh(nearShadowGeo, nearShadowMat, MAX_NEAR_SHADOW_ROCKS);
nearShadowRocks.castShadow = true;
nearShadowRocks.receiveShadow = false;
nearShadowRocks.frustumCulled = false;
nearShadowRocks.count = 0;
scene.add(nearShadowRocks);
let lastShadowRockX = 1e9, lastShadowRockZ = 1e9;
const _nsM = new THREE.Matrix4(), _nsP = new THREE.Vector3(), _nsQ = new THREE.Quaternion(), _nsS = new THREE.Vector3(), _nsE = new THREE.Euler();
function updateNearRockShadows(cx: number, cz: number, force = false) {
  if (!force && Math.hypot(cx - lastShadowRockX, cz - lastShadowRockZ) < 10) return;
  lastShadowRockX = cx; lastShadowRockZ = cz;
  let cnt = 0;
  const total = rockList.length / 4;
  for (let i = 0; i < total && cnt < MAX_NEAR_SHADOW_ROCKS; i++) {
    const bx = rockList[i * 4], bz = rockList[i * 4 + 1], dia = rockList[i * 4 + 2], hgt = rockList[i * 4 + 3];
    if (hgt < 0.22) continue;
    const dx = bx - cx, dz = bz - cz;
    if (dx * dx + dz * dz > 42 * 42) continue;
    _nsP.set(bx, heightAt(bx, bz) + hgt * 0.22, bz);
    _nsE.set(0.06 * Math.sin(i), (i * 2.39996) % (Math.PI * 2), 0.06 * Math.cos(i));
    _nsQ.setFromEuler(_nsE);
    _nsS.set(dia * 0.50, Math.max(0.24, hgt), dia * 0.48);
    _nsM.compose(_nsP, _nsQ, _nsS);
    nearShadowRocks.setMatrixAt(cnt++, _nsM);
  }
  nearShadowRocks.count = cnt;
  nearShadowRocks.instanceMatrix.needsUpdate = true;
}

// ---------- sky: stars, sun, earth ----------
{
  let seed = 42;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pts: number[] = [];
  for (let i = 0; i < 1400; i++) {
    const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, rr = Math.sqrt(1 - u * u), R = 152000;
    if (u < -0.05) continue;
    pts.push(R * rr * Math.cos(th), R * u, R * rr * Math.sin(th));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false })));
}
function discTexture(draw: (ctx: CanvasRenderingContext2D, S: number) => void, S = 256) {
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  draw(cv.getContext('2d')!, S);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}
// v11: Real selenocentric ephemeris Sun & Earth at Mons Mouton (84.7517°S, 32.8136°E)
const sunDir = skyState.sunDir.clone();
const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({
  map: discTexture((ctx, S) => {
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(255,255,252,1)');
    g.addColorStop(0.14, 'rgba(255,252,238,1)');
    g.addColorStop(0.24, 'rgba(255,245,210,0.42)');
    g.addColorStop(0.55, 'rgba(255,235,190,0.08)');
    g.addColorStop(1, 'rgba(255,235,190,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  }),
  depthWrite: false,
  fog: false,
}));
sunSprite.name = 'sun';
scene.add(sunSprite);

// Physically phased 3D Earth sphere (true ~1.90 deg angular diameter, lit directly by sunDir)
const earthObj = createPhasedEarthMesh();
scene.add(earthObj.mesh);

// High-contrast airless lunar directional Sun with rover-following 1024x1024 long-shadow frustum
const sunLight = new THREE.DirectionalLight(0xfff8ee, 3.85);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(1024, 1024);
const SHADOW_EXT = 34;
sunLight.shadow.camera.left = -SHADOW_EXT;
sunLight.shadow.camera.right = SHADOW_EXT;
sunLight.shadow.camera.top = SHADOW_EXT;
sunLight.shadow.camera.bottom = -SHADOW_EXT;
sunLight.shadow.camera.near = 2;
sunLight.shadow.camera.far = 260;
sunLight.shadow.bias = -0.0008;
sunLight.shadow.normalBias = 0.04;
scene.add(sunLight);
scene.add(sunLight.target);

// Faint cool Earthshine directional fill from real Earth position + minimal lunar regolith mutual bounce
const earthFillLight = new THREE.DirectionalLight(0x6b9cff, 0.16);
scene.add(earthFillLight);
const hemiLight = new THREE.HemisphereLight(0x181c28, 0x262523, 0.22);
scene.add(hemiLight);
const ambLight = new THREE.AmbientLight(0x181a20, 0.12);
scene.add(ambLight);

function updateShadowFrustum(cx: number, cy: number, cz: number) {
  // Snap shadow target to texel grid to eliminate shadow edge shimmer when driving
  const texelM = (SHADOW_EXT * 2) / 1024;
  const sx = Math.round(cx / texelM) * texelM;
  const sz = Math.round(cz / texelM) * texelM;
  sunLight.target.position.set(sx, cy, sz);
  sunLight.target.updateMatrixWorld();
  // Clamp shadow elevation >= 3.2 deg for clean shadow projection even when grazing horizon
  const effEl = Math.max(THREE.MathUtils.degToRad(3.2), Math.asin(THREE.MathUtils.clamp(sunDir.y, -1, 1)));
  const az = Math.atan2(sunDir.x, -sunDir.z);
  const sdx = Math.sin(az) * Math.cos(effEl), sdy = Math.sin(effEl), sdz = -Math.cos(az) * Math.cos(effEl);
  sunLight.position.set(sx + sdx * 110, cy + sdy * 110, sz + sdz * 110);
}

function applyLunarEpoch(ms: number) {
  lunarEpochMs = ms;
  skyState = computeLunarEphemeris(new Date(ms));
  sunDir.copy(skyState.sunDir);
  hapkeUniforms.uSunDir.value.copy(sunDir);

  // Sun sprite at 128 km (0.53 deg photosphere core + soft optical corona)
  const SUN_DIST = 128000;
  sunSprite.position.copy(sunDir).multiplyScalar(SUN_DIST);
  sunSprite.scale.setScalar(SUN_DIST * Math.tan(THREE.MathUtils.degToRad(2.2)));

  // 3D Earth at 134 km with exact angular diameter (~1.90 deg -> radius = D * tan(diam/2))
  const EARTH_DIST = 134000;
  earthObj.mesh.position.copy(skyState.earthDir).multiplyScalar(EARTH_DIST);
  const earthR = EARTH_DIST * Math.tan(THREE.MathUtils.degToRad(skyState.earthAngDiamDeg * 0.5));
  earthObj.mesh.scale.setScalar(earthR);
  earthObj.mesh.rotation.y = (ms / 86400000) * Math.PI * 2;
  earthObj.uniforms.uSunDir.value.copy(sunDir);

  // Airless lunar intensity scaling
  const elFade = THREE.MathUtils.smoothstep(skyState.sunElDeg, -1.2, 1.5);
  sunLight.intensity = 0.08 + 3.8 * elFade;
  sunLight.castShadow = elFade > 0.15;
  earthFillLight.position.copy(skyState.earthDir).multiplyScalar(300);
  earthFillLight.intensity = 0.08 + 0.16 * skyState.earthSunlitFrac;

  const valEl = document.getElementById('valEpoch');
  if (valEl) valEl.textContent = skyState.isoUtc;
  const skyEl = document.getElementById('skyStats');
  if (skyEl) {
    skyEl.innerHTML =
      `Sun: <b>Az ${skyState.sunAzDeg.toFixed(1)}° · El ${skyState.sunElDeg.toFixed(2)}°</b><br/>` +
      `Earth: <b>Az ${skyState.earthAzDeg.toFixed(1)}° · El ${skyState.earthElDeg.toFixed(2)}°</b> (${(skyState.earthSunlitFrac * 100).toFixed(0)}% lit, ${skyState.earthAngDiamDeg.toFixed(2)}°)`;
  }
}
applyLunarEpoch(lunarEpochMs);

// ---------- 4th Rock LowArms rover ----------
const rover = new THREE.Group(); // positioned at ground contact center; +z forward? we'll use -z forward like camera default
scene.add(rover);
const chassis = new THREE.Group();
rover.add(chassis);
const wheels: THREE.Mesh[] = [];
{
  const charcoal = new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 0.55, metalness: 0.55 });
  const gunmetal = new THREE.MeshStandardMaterial({ color: 0x3a3f47, roughness: 0.45, metalness: 0.7 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.8, metalness: 0.2 });
  const tweel = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.9 });
  const blue = new THREE.MeshStandardMaterial({ color: 0x1b3fd8, emissive: 0x1a3cff, emissiveIntensity: 1.6, roughness: 0.4 });
  const white = new THREE.MeshStandardMaterial({ color: 0xf4fbff, emissive: 0xdff6ff, emissiveIntensity: 1.4 });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x3a3e45, roughness: 0.85, metalness: 0.2 });

  const L = 1.6444, W = 1.4646, R = 0.2286; // 18-inch Tweels
  // tub / hood (Art Deco tapered nose toward -z)
  const tub = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.34, L * 0.86), charcoal);
  tub.position.set(0, R + 0.2, 0.02);
  chassis.add(tub);
  const hood = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.5, 0.5, 4, 1), charcoal);
  hood.rotation.y = Math.PI / 4; hood.rotation.x = Math.PI / 2; hood.scale.set(1.25, 1, 0.62);
  hood.position.set(0, R + 0.2, -L * 0.43 + 0.05);
  chassis.add(hood);
  // glowing royal-blue grille border + fluorescent-white vertical grille lights on the nose
  const noseZ = -L * 0.5 + 0.02;
  const frame = new THREE.Group();
  const fw = 0.62, fh = 0.24, t = 0.025;
  for (const [w, h, x, y] of [[fw, t, 0, fh / 2], [fw, t, 0, -fh / 2], [t, fh, -fw / 2, 0], [t, fh, fw / 2, 0]] as const) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.02), blue); b.position.set(x, y, 0); frame.add(b);
  }
  for (let i = -2; i <= 2; i++) { const v = new THREE.Mesh(new THREE.BoxGeometry(0.022, fh - 0.06, 0.022), white); v.position.set(i * 0.1, 0, 0.005); frame.add(v); }
  frame.position.set(0, R + 0.2, noseZ - 0.2);
  chassis.add(frame);
  // flat top payload deck with rectangular center through-hole
  const deckShape = new THREE.Shape();
  const dw = 1.04, dl = 1.36;
  deckShape.moveTo(-dw / 2, -dl / 2); deckShape.lineTo(dw / 2, -dl / 2); deckShape.lineTo(dw / 2, dl / 2); deckShape.lineTo(-dw / 2, dl / 2); deckShape.closePath();
  const hole = new THREE.Path();
  const hw = 0.2, hl = 0.3;
  hole.moveTo(-hw, -hl); hole.lineTo(-hw, hl); hole.lineTo(hw, hl); hole.lineTo(hw, -hl); hole.closePath();
  deckShape.holes.push(hole);
  const deck = new THREE.Mesh(new THREE.ExtrudeGeometry(deckShape, { depth: 0.04, bevelEnabled: false }), deckMat);
  deck.rotation.x = -Math.PI / 2;
  deck.position.set(0, R + 0.37, 0.04);
  chassis.add(deck);
  // through-hole liner
  const liner = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 - 0.01, 0.3, hl * 2 - 0.01), dark);
  liner.position.set(0, R + 0.22, 0.04);
  chassis.add(liner);
  // dual side-stowed 7-DoF arm silhouettes
  for (const s of [-1, 1]) {
    const arm = new THREE.Group();
    const seg1 = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.62), gunmetal); seg1.position.set(0, 0, 0.0);
    const joint = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.09, 12), dark); joint.rotation.z = Math.PI / 2; joint.position.set(0, 0, 0.32);
    const seg2 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.5), gunmetal); seg2.position.set(0, 0.07, 0.08);
    const ee = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.05, 0.1), dark); ee.position.set(0, 0.07, -0.2);
    arm.add(seg1, joint, seg2, ee);
    arm.position.set(s * 0.56, R + 0.36, 0.05);
    chassis.add(arm);
  }
  // 6 Tweels + rocker-bogie arms
  const axleZ = [-0.56, 0.02, 0.58];
  const wheelX = W / 2 - 0.1;
  for (const s of [-1, 1]) {
    for (const z of axleZ) {
      const wg = new THREE.Group();
      const tire = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.18, 24), tweel);
      tire.rotation.z = Math.PI / 2;
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.45, R * 0.45, 0.19, 16), gunmetal);
      hub.rotation.z = Math.PI / 2;
      const spokes = new THREE.Mesh(new THREE.TorusGeometry(R * 0.72, 0.012, 6, 24), gunmetal);
      spokes.rotation.y = Math.PI / 2; spokes.position.x = s * 0.092;
      wg.add(tire, hub, spokes);
      wg.position.set(s * wheelX, R, z);
      rover.add(wg); // wheels stay level with ground, not tilted with chassis (visual simplification)
      wheels.push(tire);
    }
    // rocker: pivot near middle, arms to front and to bogie
    const pivot = new THREE.Vector3(s * (wheelX - 0.1), R + 0.2, 0.0);
    const link = (a: THREE.Vector3, b: THREE.Vector3) => {
      const len = a.distanceTo(b);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.045, len), gunmetal);
      bar.position.copy(a).add(b).multiplyScalar(0.5);
      bar.lookAt(b);
      chassis.add(bar);
    };
    link(pivot, new THREE.Vector3(s * (wheelX - 0.1), R, axleZ[0]));
    const bogiePivot = new THREE.Vector3(s * (wheelX - 0.1), R + 0.12, 0.3);
    link(pivot, bogiePivot);
    link(bogiePivot, new THREE.Vector3(s * (wheelX - 0.1), R, axleZ[1]));
    link(bogiePivot, new THREE.Vector3(s * (wheelX - 0.1), R, axleZ[2]));
  }
  // small mast stub
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.5, 8), gunmetal);
  mast.position.set(0.3, R + 0.62, -0.45);
  chassis.add(mast);
}

// ---------- camera rig (attached to rover) ----------
const cameraRig = new THREE.Group();
rover.add(cameraRig);
const headYaw = new THREE.Group(); // desktop look / right-stick look offset
cameraRig.add(headYaw);
headYaw.add(camera);
let viewIdx = 2; // v10: start in Hero Showcase Chase Cam (3/4 framing of rover, solar array, Moon Base & lunar boulders)
let lookYaw = 0.22, lookPitch = -0.13;
// v11: Seated cockpit reference bezel (grounds 1:1 Quest 2 rover scale & cuts VR motion sickness)
const cockpitFrame = new THREE.Group();
{
  const bezelMat = new THREE.MeshStandardMaterial({ color: 0x1e242c, roughness: 0.62, metalness: 0.55 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0x454f5c, roughness: 0.48, metalness: 0.72 });
  const accentMat = new THREE.MeshBasicMaterial({ color: 0x38e89e });
  // Lower forward dash cowling above the 0.81 m rover top deck
  const cowl = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.08, 0.22), bezelMat);
  cowl.position.set(0, 0.94, -0.64);
  cowl.rotation.x = 0.28;
  // Subtle angled left/right grab-bar struts at lower periphery
  const strutGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.36, 8);
  const strutL = new THREE.Mesh(strutGeo, railMat);
  strutL.position.set(-0.49, 1.06, -0.60);
  strutL.rotation.set(0.32, 0, 0.22);
  const strutR = new THREE.Mesh(strutGeo, railMat);
  strutR.position.set(0.49, 1.06, -0.60);
  strutR.rotation.set(0.32, 0, -0.22);
  // Crisp thin centerline attitude index bar
  const idxBar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.008, 0.012), accentMat);
  idxBar.position.set(0, 0.99, -0.58);
  cockpitFrame.add(cowl, strutL, strutR, idxBar);
  cockpitFrame.visible = false;
  rover.add(cockpitFrame);
}

// True seated cockpit eye height: 0.81 m top deck + 0.67 m seated eye = 1.48 m above ground
function applyView() {
  if (viewIdx === 0) { cameraRig.position.set(0, 1.48, 0.22); lookYaw = 0; lookPitch = -0.10; }
  else if (viewIdx === 1) { cameraRig.position.set(0, 2.35, -0.62); lookYaw = 0; lookPitch = -0.12; }
  else if (viewIdx === 2) { cameraRig.position.set(1.25, 2.15, 5.25); lookYaw = 0.22; lookPitch = -0.13; }
  else if (viewIdx === 3) { cameraRig.position.set(-2.35, 0.72, -0.25); lookYaw = -Math.PI / 2; lookPitch = -0.14; } // wheel close-up
  else { cameraRig.position.set(0, 3800, 6200); lookYaw = 0; lookPitch = -0.52; } // Mesa Overview (full 60 km Mons Mouton)
  cockpitFrame.visible = viewIdx === 0 || renderer.xr.isPresenting;
  document.getElementById('bView')!.textContent = 'View: ' + VIEWS[viewIdx] + ' [C]';
}
applyView();

// ---------- v5: real Blender LowArms rover (GLB); procedural rover kept as fallback ----------
const proceduralParts: THREE.Object3D[] = [];
for (const c of chassis.children) proceduralParts.push(c);
for (const c of rover.children) if (c !== chassis && c !== cameraRig) proceduralParts.push(c);
let glbRoverLoaded = false;
let solarAz: THREE.Object3D | null = null, solarEl: THREE.Object3D | null = null;
let solarReady = false;
const solarPts: number[] = [];
let solarAzCur = 0, solarElCur = 0;
let _dbgBest: number[] = []; // radians, offsets from rest pose
let solarAzDeg = 0, solarElDeg = 0, solarCosLoss = 0, solarClamped = false;
// rest panel normal in model frame (before model yaw): blanket normal blender (0,-0.906,0.423) -> glTF (0,0.423,0.906)
const SOLAR_REST_N = new THREE.Vector3(0, 0.423, 0.906).normalize();
const SOLAR_AZ_PIVOT = new THREE.Vector3(-0.9915, 0, 0); // model frame (glTF), azimuth pivot
const SOLAR_EL_PIVOT = new THREE.Vector3(-0.9915, 0.8495, 0);

{
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.22;
  pmrem.dispose();
}
const roverFail = (err: unknown) => {
  console.warn('LowArms GLB failed to load, using procedural rover', err);
};
const gltfLoader = new GLTFLoader();
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath(import.meta.env.BASE_URL + 'draco/');
dracoLoader.setDecoderConfig({ type: 'js' }); // JS decoder only: no binary .wasm fetch needed
gltfLoader.setDRACOLoader(dracoLoader);
// v8: articulated Three.js rocker-bogie + 18" Perseverance-style metal wheels + payload bay
const roverVisuals = new RoverVisualAssembly(DEFAULT_MITIGATION);
roverVisuals.root.traverse((o) => {
  if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; }
});
scene.add(roverVisuals.root);
for (const p of proceduralParts) p.visible = false;

fetch(import.meta.env.BASE_URL + 'lowarms_body_v8.glb').then(async (res) => {
  if (!res.ok) throw new Error('glb http ' + res.status);
  const buf = await res.arrayBuffer();
  // GitHub Pages copy may be stored as base64 text (published through a text-only API)
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  let data: ArrayBuffer = buf;
  if (!(head[0] === 0x67 && head[1] === 0x6c && head[2] === 0x54 && head[3] === 0x46)) {
    const txt = new TextDecoder().decode(buf).replace(/\s+/g, '');
    const bin = atob(txt);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    data = u8.buffer;
  }
  gltfLoader.parse(data, '', onRover, roverFail);
}, roverFail);
const onRover = (gltf: { scene: THREE.Group }) => {
  const model = gltf.scene;
  let tris = 0;
  model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
      const g = m.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mm of mats) {
        const pm = mm as THREE.MeshPhysicalMaterial;
        if (pm.transmission && pm.transmission > 0) { pm.transmission = 0; pm.transparent = false; pm.roughness = 0.1; pm.metalness = 0.2; }
      }
    }
  });
  for (const p of proceduralParts) p.visible = false;
  roverVisuals.attachGlbBody(model);
  // v6: solar tracking nodes (azimuth about vertical, elevation about lateral hinge)
  solarAz = model.getObjectByName('SolarAzimuth') ?? null;
  solarEl = model.getObjectByName('SolarElevation') ?? null;
  if (solarAz && solarEl) {
    model.updateMatrixWorld(true);
    const elMesh = model.getObjectByName('Solar_Elevation_Mesh');
    if (elMesh) {
      const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
      const v = new THREE.Vector3();
      elMesh.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const pos = m.geometry.attributes.position;
        const step = Math.max(1, Math.floor(pos.count / 220));
        for (let i = 0; i < pos.count; i += step) {
          v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).applyMatrix4(inv);
          solarPts.push(v.x, v.y, v.z);
        }
      });
      // rest panel normal from geometry: use known rest normal (scene frame) computed from blanket
    }
    solarReady = true;
  }
  glbRoverLoaded = true;
  (window as unknown as { __roverTris: number }).__roverTris = tris;
};


// cockpit dash + HUD (children of rig so they follow the view)
const dash = new THREE.Group();
cameraRig.add(dash);
const hudCanvas = document.createElement('canvas');
hudCanvas.width = 2048; hudCanvas.height = 768; // v6: wide, high-res HUD
const hudCtx = hudCanvas.getContext('2d')!;
const hudTex = new THREE.CanvasTexture(hudCanvas);
hudTex.colorSpace = THREE.SRGBColorSpace;
hudTex.anisotropy = 4;
// v6: HUD is a curved visor band (cylinder arc ±45°) centred on the eye axis, so the edges face the viewer and stay readable.
const HUD_R = 2.8, HUD_ARC = THREE.MathUtils.degToRad(90), HUD_H = HUD_R * HUD_ARC * 768 / 2048;
const hudPanel = new THREE.Mesh(new THREE.CylinderGeometry(HUD_R, HUD_R, HUD_H, 64, 1, true, Math.PI - HUD_ARC / 2, HUD_ARC), new THREE.MeshBasicMaterial({ map: hudTex, transparent: true, depthWrite: false, depthTest: false, side: THREE.BackSide }));
hudTex.wrapS = THREE.RepeatWrapping; hudTex.repeat.x = -1; hudTex.offset.x = 1; // seen from inside: un-mirror
hudPanel.renderOrder = 999;
// sky visor HUD: attached to the camera so it stays in the upper line of sight in VR and on desktop
// v3: HUD lives in headYaw (rover-forward frame), NOT on `camera` — in WebXR the
// user camera object does not carry the headset eye pose, so a camera child sits at floor level.
headYaw.add(hudPanel);
const hudEye = new THREE.Vector3();
function placeHud() {
  if (renderer.xr.isPresenting) {
    // v4: use ONLY the headset's local height (local-floor pose, relative to the rig).
    // Never read world Y here: world Y includes cameraRig.position.y and feeds back every frame.
    const localHeadY = THREE.MathUtils.clamp(renderer.xr.getCamera().position.y || 1.15, 0.5, 2.0);
    const target = viewIdx === 0 ? 1.48 : viewIdx === 1 ? 2.35 : viewIdx === 2 ? 2.15 : 0.85;
    const baseZ = viewIdx === 0 ? 0.22 : viewIdx === 1 ? -0.62 : viewIdx === 2 ? 5.25 : -0.25;
    cameraRig.position.set(0, target - localHeadY + cockpitVibY, baseZ); // absolute, non-accumulating
    hudPanel.position.set(0, localHeadY + 0.24, 0);
    hudPanel.rotation.set(0, 0, 0);
  } else {
    hudPanel.position.set(0, 0.30, 0);
    hudPanel.rotation.set(0, 0, 0);
  }
}

// ---------- state ----------
let rx = 0, rz = 0, heading = 0; // face north (-z), toward the low Sun and Earth; the crater rim is behind
let speedIdx = 1;
let distance = 0;
let blocked = false;
let chassisPitch = 0, chassisRoll = 0, groundY = 0;
const keys = new Set<string>();
const spawn = { x: 0, z: 0 };

let sim!: RockerBogieSim;
let latestTel: RoverSimTelemetry | null = null;

function cycleSwerveMode() {
  if (!sim) return;
  const idx = (SWERVE_MODES.indexOf(sim.swerveMode) + 1) % SWERVE_MODES.length;
  setSwerveMode(SWERVE_MODES[idx]);
}
function setSwerveMode(mode: SwerveMode) {
  if (!sim) return;
  sim.swerveMode = mode;
  const btn = document.getElementById('bSwerve');
  if (btn) btn.textContent = 'Swerve: ' + mode + ' [M]';
  document.querySelectorAll('#engPanel button[data-swerve]').forEach((el) => {
    el.classList.toggle('on', (el as HTMLElement).dataset.swerve === mode);
  });
}
let engPanelOn = true;
function toggleEngPanel() {
  engPanelOn = !engPanelOn;
  const p = document.getElementById('engPanel');
  if (p) p.style.display = engPanelOn ? 'block' : 'none';
  document.getElementById('bPanel')?.classList.toggle('on', engPanelOn);
}

function reset() {
  rx = spawn.x; rz = spawn.z; heading = 0; distance = 0; blocked = false;
  wheelEffects.reset();
  if (sim) {
    sim.resetPose(spawn.x, spawn.z, 0);
    roverVisuals.syncFromSim(sim);
    latestTel = sim.getTelemetry();
  }
  applyView();
}

// conform chassis to terrain under wheel footprint (1.19 m track x 1.46 m wheelbase)
function conform(dt: number) {
  const fx = -Math.sin(heading), fz = -Math.cos(heading); // forward
  const sx = Math.cos(heading), sz = -Math.sin(heading);  // right
  const hw = 1.19 / 2, hl = 1.46 / 2;
  const sample = (a: number, b: number) => heightAt(rx + fx * a + sx * b, rz + fz * a + sz * b);
  const fL = sample(hl, -hw), fR = sample(hl, hw), rL = sample(-hl, -hw), rR = sample(-hl, hw);
  const front = (fL + fR) / 2, rear = (rL + rR) / 2, left = (fL + rL) / 2, right = (fR + rR) / 2;
  const pitchT = Math.atan2(front - rear, 2 * hl);   // + = nose up
  const rollT = Math.atan2(right - left, 2 * hw);    // + = right side up
  const k = 1 - Math.exp(-dt * 6);
  chassisPitch += (pitchT - chassisPitch) * k;
  chassisRoll += (rollT - chassisRoll) * k;
  const gy = heightAt(rx, rz);
  groundY += (gy - groundY) * Math.min(1, k * 1.5);
  rover.position.set(rx, groundY, rz);
  rover.rotation.set(0, heading, 0);
  chassis.rotation.set(chassisPitch, 0, -chassisRoll);
}

// ---------- input ----------
window.addEventListener('keydown', (e) => {
  keys.add(e.key.toLowerCase());
  if (e.repeat) return;
  const k = e.key.toLowerCase();
  if (k === 'o') toggleOverlay();
  if (k === 'v') cycleSpeed();
  if (k === 'c') cycleView();
  if (k === 'r') reset();
  if (k === 'h') cycleHudMode();
  if (k === 'f') toggleAvoid();
  if (k === 'm') cycleSwerveMode();
  if (k === 'p') toggleEngPanel();
  if (k === 'u') toggleAudio();
  if (k === 'n') toggleVignette();
  lunarAudio.unlock();
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));

let dragging = false, lastX = 0, lastY = 0;
renderer.domElement.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; lunarAudio.unlock(); });
window.addEventListener('pointerup', () => { dragging = false; });
window.addEventListener('pointermove', (e) => {
  if (!dragging || renderer.xr.isPresenting) return;
  lookYaw -= (e.clientX - lastX) * 0.005;
  lookPitch = THREE.MathUtils.clamp(lookPitch - (e.clientY - lastY) * 0.004, -1.2, 1.0);
  lastX = e.clientX; lastY = e.clientY;
});

function toggleOverlay() { overlayOn = !overlayOn; applyOverlay(); }
function cycleSpeed() { speedIdx = (speedIdx + 1) % SPEEDS.length; document.getElementById('bSpeed')!.textContent = 'Speed: ' + SPEEDS[speedIdx].toFixed(1) + ' m/s'; }
function cycleView() { viewIdx = (viewIdx + 1) % VIEWS.length; applyView(); }
document.getElementById('bOverlay')!.onclick = toggleOverlay;
document.getElementById('bSpeed')!.onclick = cycleSpeed;
document.getElementById('bView')!.onclick = cycleView;
document.getElementById('bReset')!.onclick = reset;
document.getElementById('bSwerve')!.onclick = cycleSwerveMode;
document.getElementById('bPanel')!.onclick = toggleEngPanel;
function toggleAudio() {
  const muted = lunarAudio.toggleMute();
  const b = document.getElementById('bAudio');
  if (b) { b.textContent = muted ? 'Audio: OFF [U]' : 'Audio: ON [U]'; b.classList.toggle('on', !muted); }
}
function toggleVignette() {
  vrComfort.enabled = !vrComfort.enabled;
  const b = document.getElementById('bVignette');
  if (b) { b.textContent = vrComfort.enabled ? 'Vignette: ON [N]' : 'Vignette: OFF [N]'; b.classList.toggle('on', vrComfort.enabled); }
}
document.getElementById('bAudio')!.onclick = toggleAudio;
document.getElementById('bVignette')!.onclick = toggleVignette;

// Lunar Ephemeris UI controls
const slEpoch = document.getElementById('slEpoch') as HTMLInputElement | null;
if (slEpoch) {
  slEpoch.oninput = () => {
    const offsetDays = parseFloat(slEpoch.value);
    applyLunarEpoch(DEFAULT_SUNLIT_EPOCH_MS + offsetDays * 86400000);
    document.getElementById('bEpochSunlit')?.classList.remove('on');
    document.getElementById('bEpochLive')?.classList.remove('on');
    document.getElementById('bEpochHigh')?.classList.remove('on');
  };
}
document.getElementById('bEpochSunlit')?.addEventListener('click', () => {
  if (slEpoch) slEpoch.value = '0';
  applyLunarEpoch(DEFAULT_SUNLIT_EPOCH_MS);
  document.getElementById('bEpochSunlit')?.classList.add('on');
  document.getElementById('bEpochLive')?.classList.remove('on');
  document.getElementById('bEpochHigh')?.classList.remove('on');
});
document.getElementById('bEpochLive')?.addEventListener('click', () => {
  applyLunarEpoch(Date.now());
  document.getElementById('bEpochLive')?.classList.add('on');
  document.getElementById('bEpochSunlit')?.classList.remove('on');
  document.getElementById('bEpochHigh')?.classList.remove('on');
});
document.getElementById('bEpochHigh')?.addEventListener('click', () => {
  if (slEpoch) slEpoch.value = '4';
  applyLunarEpoch(Date.UTC(2027, 0, 19, 17, 0, 0)); // Sun Az 2.7°, El +5.83°
  document.getElementById('bEpochHigh')?.classList.add('on');
  document.getElementById('bEpochSunlit')?.classList.remove('on');
  document.getElementById('bEpochLive')?.classList.remove('on');
});

// VR button
const vrBtn = VRButton.createButton(renderer);
vrBtn.classList.add('vrbtn');
document.body.appendChild(vrBtn);
const styleVR = () => {
  vrBtn.textContent = renderer.xr.isPresenting ? 'EXIT VR' : 'ENTER VR (Quest 2)';
  Object.assign(vrBtn.style, {
    position: 'fixed', left: '50%', bottom: '22px', transform: 'translateX(-50%)', width: 'auto', padding: '14px 26px',
    fontSize: '18px', fontWeight: '700', background: '#1f4fd1', color: '#fff', border: '2px solid #8fb0ff', borderRadius: '12px', opacity: '1',
  });
};
styleVR();
new MutationObserver(() => { if (vrBtn.textContent === 'ENTER VR') vrBtn.textContent = 'ENTER VR (Quest 2)'; }).observe(vrBtn, { childList: true, characterData: true, subtree: true });
renderer.xr.addEventListener('sessionstart', () => {
  // Auto-enter true 1:1 seated cockpit view on Quest 2 & enable Fixed Foveated Rendering
  viewIdx = 0;
  applyView();
  cockpitFrame.visible = true;
  lunarAudio.unlock();
  renderer.shadowMap.type = THREE.PCFShadowMap; // faster Adreno 650 shadow sampling in VR
  try {
    renderer.xr.setFramebufferScaleFactor(1.0);
    renderer.xr.setFoveation(1.0);
    xrFoveationActive = true;
    xrFoveationLevel = 1.0;
  } catch {
    xrFoveationActive = false;
  }
  styleVR();
  document.getElementById('ui')!.style.display = 'none';
  document.getElementById('engPanel')!.style.display = 'none';
});
renderer.xr.addEventListener('sessionend', () => {
  xrFoveationActive = false;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  applyView();
  styleVR();
  document.getElementById('ui')!.style.display = 'flex';
  if (engPanelOn) document.getElementById('engPanel')!.style.display = 'block';
});
if (!navigator.xr) {
  vrBtn.textContent = 'VR NOT AVAILABLE IN THIS BROWSER';
}

const prevButtons: Record<string, boolean[]> = {};
function edge(id: string, i: number, pressed: boolean) {
  const arr = (prevButtons[id] ||= []);
  const was = !!arr[i]; arr[i] = pressed;
  return pressed && !was;
}
const dz = (v: number) => (Math.abs(v) < 0.15 ? 0 : v);

let snapCooldown = 0;
function stickAxes(gp: Gamepad): [number, number] {
  const a = gp.axes;
  const p01 = Math.hypot(a[0] ?? 0, a[1] ?? 0), p23 = Math.hypot(a[2] ?? 0, a[3] ?? 0);
  return p23 >= p01 && a.length >= 4 ? [a[2] ?? 0, a[3] ?? 0] : [a[0] ?? 0, a[1] ?? 0];
}
let ctrlInfo = 'CTRL: NONE';
let rawT = 0, rawS = 0;
function pollXR(dt: number): { vx: number; vy: number; omega: number } {
  let vx = 0, vy = 0, omega = 0;
  const session = renderer.xr.getSession();
  if (!session) return { vx, vy, omega };
  const pads: { id: XRHandedness; gp: Gamepad }[] = [];
  for (const src of session.inputSources) if (src.gamepad) pads.push({ id: src.handedness, gp: src.gamepad });
  const hasLeft = pads.some((p) => p.id === 'left');
  const hands = pads.map((p) => p.id === 'left' ? 'L' : p.id === 'right' ? 'R' : '?');
  ctrlInfo = pads.length === 0 ? 'CTRL: NONE' : 'CTRL: ' + hands.join('+');
  rawT = 0; rawS = 0;
  for (const { id, gp } of pads) {
    const [sx, sy] = stickAxes(gp);
    const x = dz(sx), y = dz(sy);
    if (id === 'left' || !hasLeft) {
      rawT = -y; rawS = -x;
      vx += -y; // forward/back
      vy += -x; // left/right translation
    }
    if (id === 'right' && hasLeft) {
      omega += -x; // right stick X rotates yaw
      lookPitch = THREE.MathUtils.clamp(lookPitch - y * dt * 1.0, -1.2, 1.0);
    }
    const b = gp.buttons;
    const trig = !!b[0]?.pressed;
    const squeeze = !!b[1]?.pressed;
    const bA = !!b[4]?.pressed;
    const bB = !!b[5]?.pressed;
    if (edge(id + 't', 0, trig) || (id !== 'left' && edge(id, 4, bA))) toggleOverlay();
    if (id === 'right' && edge(id, 5, bB)) cycleSwerveMode(); // Right B cycles swerve mode
    if (id === 'left' && edge(id, 5, bB)) cycleSpeed();        // Left Y cycles speed
    if (edge(id + 's', 1, squeeze)) cycleView();
    if (edge(id + 'k', 3, !!b[3]?.pressed)) cycleHudMode();
    if (id === 'left' && edge(id + 'x', 4, !!b[4]?.pressed)) toggleAvoid();
  }
  return {
    vx: THREE.MathUtils.clamp(vx, -1, 1),
    vy: THREE.MathUtils.clamp(vy, -1, 1),
    omega: THREE.MathUtils.clamp(omega, -1, 1),
  };
}


// ---------- v5 fighter-style HUD ----------
// Modes: 0 full, 1 minimal, 2 off. Canvas redrawn at ~12 Hz; spatial queries use a grid.
let hudMode = 0;
const HUD_MODES = ['FULL', 'MINIMAL', 'OFF'];
function cycleHudMode() { hudMode = (hudMode + 1) % 3; hudPanel.visible = hudMode !== 2; for (const sp of labelPool) sp.visible = false; }


// ---------- v7: Moon base (procedural, real published proportions where available) ----------
interface BaseItem { name: string; short: string; x: number; z: number; r: number; h: number; color: string; note?: string }
const baseItems: BaseItem[] = [];
const baseTrackers: THREE.Object3D[] = [];
const BASE = {
  // pad at the SW corner of the patch: farthest GO site from the habitat the 300 m patch allows (~233 m)
  pad: { x: -124, z: 70 },
  hab: { x: 62, z: -70 },
  cast: { x: 42, z: -58 },
  ltv: { x: 78, z: -58 },
  cruiser: { x: 46, z: -86 },
  node: { x: 80, z: -86 },
  reactor: { x: 134, z: -130 },
};
{
  const white = new THREE.MeshStandardMaterial({ color: 0xe9edf1, roughness: 0.45, metalness: 0.25 });
  const silver = new THREE.MeshStandardMaterial({ color: 0xb9c0c7, roughness: 0.35, metalness: 0.6 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 0.6, metalness: 0.3 });
  const grey = new THREE.MeshStandardMaterial({ color: 0x8e8b84, roughness: 0.95, metalness: 0.0 });
  const padMat = new THREE.MeshStandardMaterial({ color: 0x9a968d, roughness: 0.95, metalness: 0.0 });
  const solarMat = new THREE.MeshStandardMaterial({ color: 0x14264f, roughness: 0.35, metalness: 0.4 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xc9a24a, roughness: 0.4, metalness: 0.7 });
  const radMat = new THREE.MeshStandardMaterial({ color: 0xd8dde2, roughness: 0.5, metalness: 0.3, side: THREE.DoubleSide });
  const cableMat = new THREE.MeshStandardMaterial({ color: 0x2b2b2b, roughness: 0.8, metalness: 0.1 });
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.9, metalness: 0.2 });

  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D) => {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.userData.base = true; parent.add(o); return o;
  };
  const cyl = (rt: number, rb: number, h: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D, seg = 24) => {
    const o = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m); o.position.set(x, y, z); o.userData.base = true; parent.add(o); return o;
  };
  const group = (x: number, z: number, y?: number) => {
    const g = new THREE.Group(); g.position.set(x, y ?? heightAt(x, z), z); scene.add(g); return g;
  };
  // ground height range under a disc
  const rangeUnder = (x: number, z: number, r: number) => {
    let lo = Infinity, hi = -Infinity;
    for (let a = 0; a < 24; a++) for (const rr of [0, r * 0.5, r]) {
      const h = heightAt(x + Math.cos(a / 24 * Math.PI * 2) * rr, z + Math.sin(a / 24 * Math.PI * 2) * rr);
      lo = Math.min(lo, h); hi = Math.max(hi, h);
    }
    return { lo, hi };
  };

  // --- landing pad: 50 m diameter, level, no berm ---
  const PAD_R = 25;
  const pr = rangeUnder(BASE.pad.x, BASE.pad.z, PAD_R);
  const padTop = pr.hi + 0.12;
  const padG = new THREE.Group(); padG.position.set(BASE.pad.x, 0, BASE.pad.z); scene.add(padG);
  const padDepth = padTop - pr.lo + 0.3;
  cyl(PAD_R, PAD_R, padDepth, padMat, 0, padTop - padDepth / 2, 0, padG, 64);
  // markings: outer ring, inner ring, centre cross, drawn as thin flat rings/strips
  const markMat = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.8 });
  const ring = (r0: number, r1: number) => { const m = new THREE.Mesh(new THREE.RingGeometry(r0, r1, 64), markMat); m.rotation.x = -Math.PI / 2; m.position.y = padTop + 0.02; m.userData.base = true; padG.add(m); };
  ring(22.5, 23.2); ring(8.5, 9.0);
  box(12, 0.02, 1.0, markMat, 0, padTop + 0.02, 0, padG);
  box(1.0, 0.02, 12, markMat, 0, padTop + 0.02, 0, padG);

  // --- Starship HLS: ~50 m tall, 9 m diameter, on legs ---
  const ship = new THREE.Group(); ship.position.set(0, padTop, 0); padG.add(ship);
  const R = 4.5;
  const legH = 2.2; // hull base above pad on legs (estimated)
  // legs: 6
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * Math.PI * 2 + Math.PI / 6;
    const leg = cyl(0.22, 0.3, 4.2, silver, 0, 0, 0, ship, 8);
    const top = new THREE.Vector3(Math.cos(a) * R * 0.85, legH + 1.6, Math.sin(a) * R * 0.85);
    const foot = new THREE.Vector3(Math.cos(a) * (R + 2.6), 0.1, Math.sin(a) * (R + 2.6));
    leg.position.copy(top).add(foot).multiplyScalar(0.5);
    leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), top.clone().sub(foot).normalize());
    leg.scale.y = top.distanceTo(foot) / 4.2;
    cyl(1.1, 1.2, 0.25, dark, foot.x, 0.12, foot.z, ship, 12);
  }
  // hull: base skirt to nose. Total height 50 m from pad.
  const noseBase = 40.5;
  cyl(R, R, noseBase - legH, white, 0, legH + (noseBase - legH) / 2, 0, ship, 40);
  // silver lower band
  cyl(R + 0.03, R + 0.03, 3.0, silver, 0, legH + 1.5, 0, ship, 40);
  // dark band (solar / thermal band) mid-upper hull
  cyl(R + 0.04, R + 0.04, 6.0, dark, 0, 24, 0, ship, 40);
  // nose ogive
  const prof: THREE.Vector2[] = [];
  for (let k = 0; k <= 12; k++) {
    const t = k / 12; const y = noseBase + t * (50 - noseBase);
    const rr = R * Math.sqrt(Math.max(0, 1 - t * t)) ;
    prof.push(new THREE.Vector2(Math.max(rr, 0.05), y));
  }
  { const nose = new THREE.Mesh(new THREE.LatheGeometry(prof, 40), white); nose.userData.base = true; ship.add(nose); }
  // landing thrusters ~3/4 up the hull: ring of pods around 37 m
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2;
    const pod = cyl(0.45, 0.7, 1.2, dark, Math.cos(a) * (R + 0.35), 37.5, Math.sin(a) * (R + 0.35), ship, 10);
    pod.rotation.z = Math.cos(a) * 0.35; pod.rotation.x = -Math.sin(a) * 0.35;
  }
  // crew airlock hatch high on hull + elevator rail down the side, elevator cab
  box(1.8, 2.4, 0.3, dark, 0, 33, R + 0.1, ship);
  box(0.25, 31, 0.25, silver, -1.3, legH + 15.5, R + 0.35, ship);
  box(0.25, 31, 0.25, silver, 1.3, legH + 15.5, R + 0.35, ship);
  box(3.2, 3.0, 1.6, silver, 0, 6.0, R + 1.0, ship); // elevator cab partway down
  box(3.4, 0.15, 1.8, dark, 0, 4.45, R + 1.0, ship);
  baseItems.push({ name: 'STARSHIP HLS', short: 'HLS', x: BASE.pad.x, z: BASE.pad.z, r: 8.5, h: 50, color: '#eafff2' });

  // --- MPH HAB (ASI): cylinder 3 m dia x ~7 m, horizontal, on legs, airlock ---
  const hab = group(BASE.hab.x, BASE.hab.z);
  {
    const body = cyl(1.5, 1.5, 7.0, white, 0, 2.6, 0, hab, 28); body.rotation.z = Math.PI / 2;
    for (const sx of [-1, 1]) { const cap = new THREE.Mesh(new THREE.SphereGeometry(1.5, 20, 10), white); cap.userData.base = true; cap.scale.x = 0.45; cap.position.set(sx * 3.5, 2.6, 0); hab.add(cap); }
    const al = cyl(1.1, 1.1, 2.0, silver, 4.9, 2.4, 0, hab, 18); al.rotation.z = Math.PI / 2;
    box(0.9, 1.8, 0.12, dark, 4.9, 2.2, 1.12, hab);
    for (const sx of [-2.4, 2.4]) for (const sz of [-1, 1]) {
      const leg = cyl(0.12, 0.16, 1.6, silver, sx, 0.8, sz * 1.2, hab, 8);
      leg.rotation.x = -sz * 0.35;
      box(0.6, 0.12, 0.6, dark, sx, 0.06, sz * 1.6, hab);
    }
    box(7.2, 0.08, 1.2, solarMat, 0, 4.16, 0, hab); // top radiator/solar strip
  }
  baseItems.push({ name: 'MPH HAB (ASI)', short: 'HAB', x: BASE.hab.x, z: BASE.hab.z, r: 5.6, h: 4.3, color: '#eafff2' });

  // --- miniCAST: solar + comms mast, rover charging spot. Height ESTIMATED (not published) ---
  const cast = group(BASE.cast.x, BASE.cast.z);
  {
    cyl(0.35, 0.6, 0.5, grey, 0, 0.25, 0, cast, 12);
    cyl(0.18, 0.24, 16, silver, 0, 8.2, 0, cast, 10);
    const yaw = new THREE.Group(); yaw.position.y = 12.5; cast.add(yaw); baseTrackers.push(yaw);
    { const w = box(4.0, 6.0, 0.08, solarMat, 0, 0, 0, yaw); w.userData.noMerge = true; }
    { const a = box(4.2, 0.12, 0.14, silver, 0, 3.05, 0, yaw); a.userData.noMerge = true; const b = box(4.2, 0.12, 0.14, silver, 0, -3.05, 0, yaw); b.userData.noMerge = true; }
    const dish = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2.4), white);
    dish.position.set(0, 16.4, 0); dish.rotation.x = Math.PI; dish.userData.base = true; cast.add(dish);
    cyl(0.04, 0.04, 2.0, silver, 0, 17.6, 0, cast, 6);
    box(1.2, 1.4, 0.8, white, 1.6, 0.7, 0, cast); // charging unit at base
  }
  baseItems.push({ name: 'miniCAST', short: 'CAST', x: BASE.cast.x, z: BASE.cast.z, r: 2.4, h: 18, color: '#6ff0ff' });

  // --- LTV: Astrolab CLV-1 unfolded ~4.0 x 2.3 x 2.6 m ---
  const ltv = group(BASE.ltv.x, BASE.ltv.z);
  ltv.rotation.y = 0.6;
  {
    box(2.0, 0.35, 3.0, silver, 0, 0.95, 0, ltv);
    box(1.6, 0.9, 0.9, white, 0, 1.55, -0.8, ltv);
    box(1.8, 0.06, 1.6, solarMat, 0, 2.05, 0.5, ltv);
    for (const sx of [-1, 1]) for (const sz of [-1, 0, 1]) {
      const w = cyl(0.5, 0.5, 0.3, wheelMat, sx * 1.0, 0.5, sz * 1.45, ltv, 14); w.rotation.z = Math.PI / 2;
    }
  }
  baseItems.push({ name: 'LTV', short: 'LTV', x: BASE.ltv.x, z: BASE.ltv.z, r: 2.4, h: 2.6, color: '#eafff2' });

  // --- Pressurized rover: JAXA/Toyota Lunar Cruiser 6.0 x 5.2 x 3.8 m ---
  const cru = group(BASE.cruiser.x, BASE.cruiser.z);
  cru.rotation.y = -0.4;
  {
    box(3.6, 2.3, 5.2, white, 0, 2.35, 0, cru);
    box(3.0, 0.8, 0.1, dark, 0, 2.8, 2.62, cru); // front windows
    box(3.6, 0.08, 4.6, solarMat, 0, 3.55, 0, cru);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const w = cyl(0.8, 0.8, 0.55, wheelMat, sx * 2.25, 0.8, sz * 1.9, cru, 16); w.rotation.z = Math.PI / 2;
    }
  }
  baseItems.push({ name: 'PRESSURIZED ROVER', short: 'PR', x: BASE.cruiser.x, z: BASE.cruiser.z, r: 3.6, h: 3.8, color: '#eafff2' });

  // --- power distribution node with battery storage (dimensions estimated) ---
  const node = group(BASE.node.x, BASE.node.z);
  {
    box(3.0, 2.0, 2.2, white, 0, 1.0, 0, node);
    box(3.1, 0.3, 2.3, dark, 0, 2.1, 0, node);
    box(1.2, 1.4, 1.0, silver, 2.2, 0.7, 0, node);
    box(0.6, 0.6, 0.05, gold, 0, 1.2, 1.12, node);
  }
  baseItems.push({ name: 'POWER NODE', short: 'PWR', x: BASE.node.x, z: BASE.node.z, r: 2.8, h: 2.3, color: '#ffd24a' });

  // --- Aalo Atomics reactor placeholder (dimensions estimated; see report) + radiator panel ---
  const rea = group(BASE.reactor.x, BASE.reactor.z);
  {
    box(6.0, 0.4, 3.2, grey, 0, 0.2, 0, rea);
    const vessel = cyl(1.25, 1.25, 4.2, silver, -1.2, 2.5, 0, rea, 20);
    cyl(1.3, 1.3, 0.3, dark, -1.2, 4.7, 0, rea, 20);
    box(2.4, 2.2, 2.4, white, 1.8, 1.5, 0, rea); // power conversion module
    // radiator panel, vertical, behind
    const rad = box(7.0, 3.2, 0.08, radMat, 0, 3.4, -2.4, rea);
    for (const sx of [-3.2, 3.2]) box(0.12, 2.0, 0.12, silver, sx, 1.0, -2.4, rea);
    void vessel; void rad;
  }
  baseItems.push({ name: 'AALO ATOMICS · REACTOR (PLACEHOLDER)', short: 'REACTOR', x: BASE.reactor.x, z: BASE.reactor.z, r: 4.2, h: 5.2, color: '#ffd24a' });

  // --- ground power cables (infrastructure conduits, not rover routes) ---
  const cable = (a: { x: number; z: number }, b: { x: number; z: number }, off: number) => {
    const pts: THREE.Vector3[] = [];
    const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 2);
    const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz);
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const x = a.x + dx * t - dz / L * off, z = a.z + dz * t + dx / L * off;
      pts.push(new THREE.Vector3(x, heightAt(x, z) + 0.07, z));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const m = new THREE.Mesh(new THREE.TubeGeometry(curve, n, 0.07, 5, false), cableMat); m.userData.base = true;
    m.frustumCulled = false;
    scene.add(m);
  };
  cable(BASE.reactor, BASE.node, 0);
  cable(BASE.cast, BASE.node, 0);
  cable(BASE.node, BASE.hab, 0);
  cable(BASE.pad, BASE.node, 0.4);

  // clear rocks that overlap structures
  {
    const m = new THREE.Matrix4();
    let idx = 0;
    for (const mesh of rockMeshes) {
      for (let n = 0; n < mesh.count; n++) {
        const i = idx++;
        const x = rockList[i * 4], z = rockList[i * 4 + 1], rr = rockList[i * 4 + 2] * 0.5;
        let hit = Math.hypot(x - BASE.pad.x, z - BASE.pad.z) < PAD_R + 1 + rr;
        for (const b of baseItems) if (Math.hypot(x - b.x, z - b.z) < b.r + 1.5 + rr) hit = true;
        if (hit) {
          rockList[i * 4 + 3] = 0; rockList[i * 4 + 2] = 0;
          mesh.getMatrixAt(n, m); m.scale(new THREE.Vector3(0, 0, 0)); mesh.setMatrixAt(n, m);
        }
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
// v7: merge static base meshes by material to keep draw calls low on Quest 2
{
  scene.updateMatrixWorld(true);
  const groups = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const remove: THREE.Mesh[] = [];
  const baseRoots = new Set<THREE.Object3D>();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || (m as THREE.InstancedMesh).isInstancedMesh || (o as THREE.Sprite).isSprite) return;
    if (Array.isArray(m.material)) return;
    // only meshes created for the base: tagged via userData
    if (!m.userData.base) return;
    if (m.userData.noMerge) return;
    let g = m.geometry.clone();
    if (g.index) g = g.toNonIndexed();
    g.applyMatrix4(m.matrixWorld);
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    const arr = groups.get(m.material) ?? [];
    arr.push(g); groups.set(m.material, arr);
    remove.push(m);
  });
  for (const m of remove) m.parent?.remove(m);
  for (const [mat, arr] of groups) {
    const merged = mergeGeometries(arr, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);
  }
  void baseRoots;
}
function structurePenetration(b: BaseItem, px: number, pz: number, h: number): number {
  const dx = b.x - px, dz = b.z - pz;
  const fwd = -dx * Math.sin(h) - dz * Math.cos(h);
  const right = dx * Math.cos(h) - dz * Math.sin(h);
  const cf = THREE.MathUtils.clamp(fwd, -FOOT_L / 2, FOOT_L / 2);
  const cr = THREE.MathUtils.clamp(right, -FOOT_W / 2, FOOT_W / 2);
  const d = Math.hypot(fwd - cf, right - cr);
  const inside = Math.abs(fwd) <= FOOT_L / 2 && Math.abs(right) <= FOOT_W / 2;
  return inside ? b.r + d : b.r - d;
}
const qStruct = { i: -1 };
function blockingStructureAt(px: number, pz: number, h: number): number {
  qStruct.i = -1;
  let worst = 0;
  for (let i = 0; i < baseItems.length; i++) {
    const pen = structurePenetration(baseItems[i], px, pz, h);
    if (pen > worst) { worst = pen; qStruct.i = i; }
  }
  return qStruct.i;
}
let structBlocked = false, structName = '';
function updateBaseTrackers() {
  // miniCAST solar wing faces the Sun in azimuth (vertical wing)
  for (const t of baseTrackers) {
    t.rotation.y = Math.atan2(sunDir.x, sunDir.z);
  }
}

const GRID = 10;
const gridMap = new Map<number, number[]>();
const gkey = (gx: number, gz: number) => (gx + 16384) * 65536 + (gz + 16384);
function rebuildRockGrid() {
  gridMap.clear();
  for (let i = 0; i < rockList.length; i += 4) {
    const k = gkey(Math.floor(rockList[i] / GRID), Math.floor(rockList[i + 1] / GRID));
    let a = gridMap.get(k); if (!a) { a = []; gridMap.set(k, a); }
    a.push(i / 4);
  }
}
rebuildRockGrid();

// Sample NO-GO slope cells (>15 deg) in ±600 m around Moon Base (plus dynamic local sampling when driving far)
const hazX: number[] = [], hazZ: number[] = [], hazS: number[] = [], hazRim: boolean[] = [];
const hazGrid = new Map<number, number[]>();
function rebuildHazardsAround(cx: number, cz: number) {
  hazX.length = 0; hazZ.length = 0; hazS.length = 0; hazRim.length = 0; hazGrid.clear();
  const R = 300, step = 8;
  for (let z = cz - R; z <= cz + R; z += step) {
    for (let x = cx - R; x <= cx + R; x += step) {
      const sl = slopeAt(x, z);
      if (sl <= NOGO) continue;
      const h0 = heightAt(x, z);
      let lo = h0;
      for (let dz = -16; dz <= 16; dz += 8) for (let dx = -16; dx <= 16; dx += 8) {
        lo = Math.min(lo, heightAt(x + dx, z + dz));
      }
      const idx = hazX.length;
      hazX.push(x); hazZ.push(z); hazS.push(sl); hazRim.push(h0 - lo > 2.0);
      const k = gkey(Math.floor(x / GRID), Math.floor(z / GRID));
      let a = hazGrid.get(k); if (!a) { a = []; hazGrid.set(k, a); }
      a.push(idx);
    }
  }
}
rebuildHazardsAround(0, 0);
let lastHazX = 0, lastHazZ = 0;
const qRock = { i: -1, d: Infinity, ahead: false };
function nearestRock(aheadOnly: boolean, maxR: number) {
  qRock.i = -1; qRock.d = Infinity;
  const fx = -Math.sin(heading), fz = -Math.cos(heading);
  const R = Math.ceil(maxR / GRID);
  const gx0 = Math.floor(rx / GRID), gz0 = Math.floor(rz / GRID);
  for (let gx = gx0 - R; gx <= gx0 + R; gx++) for (let gz = gz0 - R; gz <= gz0 + R; gz++) {
    const a = gridMap.get(gkey(gx, gz)); if (!a) continue;
    for (let j = 0; j < a.length; j++) {
      const i = a[j], dx = rockList[i * 4] - rx, dz = rockList[i * 4 + 1] - rz;
      const d = Math.hypot(dx, dz);
      if (d > maxR || d < 0.5) continue;
      if (aheadOnly && rockList[i * 4 + 2] < 0.3) continue;
      if (aheadOnly) { const f = dx * fx + dz * fz; if (f <= 0 || Math.abs(dx * fz - dz * fx) > f * 0.7) continue; }
      if (d < qRock.d) { qRock.d = d; qRock.i = i; }
    }
  }
}
const qHaz = { i: -1, d: Infinity };
function nearestHaz(maxR: number) {
  qHaz.i = -1; qHaz.d = Infinity;
  const R = Math.ceil(maxR / GRID);
  const gx0 = Math.floor(rx / GRID), gz0 = Math.floor(rz / GRID);
  for (let gx = gx0 - R; gx <= gx0 + R; gx++) for (let gz = gz0 - R; gz <= gz0 + R; gz++) {
    const a = hazGrid.get(gkey(gx, gz)); if (!a) continue;
    for (let j = 0; j < a.length; j++) {
      const i = a[j], d = Math.hypot(hazX[i] - rx, hazZ[i] - rz);
      if (d < qHaz.d && d <= maxR) { qHaz.d = d; qHaz.i = i; }
    }
  }
}
function bearingTo(x: number, z: number) { // absolute compass bearing, deg
  return ((THREE.MathUtils.radToDeg(Math.atan2(x - rx, -(z - rz))) % 360) + 360) % 360;
}
function boundaryDist() {
  return Math.max(0, Math.min(rx - qTerrain.rootMinX, (qTerrain.rootMinX + qTerrain.rootSize) - rx, rz - qTerrain.rootMinZ, (qTerrain.rootMinZ + qTerrain.rootSize) - rz));
}

// label pool (billboards in world, positioned on real entities)
const LABEL_N = 12;
const labelPool: THREE.Sprite[] = [];
const labelCanvas: HTMLCanvasElement[] = [];
const labelTex: THREE.CanvasTexture[] = [];
const labelLast: string[] = [];
for (let i = 0; i < LABEL_N; i++) {
  const cv = document.createElement('canvas'); cv.width = 2048; cv.height = 192;
  const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tx, transparent: true, depthWrite: false, depthTest: false }));
  sp.renderOrder = 1001; (sp.material as THREE.SpriteMaterial).toneMapped = false; sp.visible = false; sp.scale.set(6, 1.125, 1);
  scene.add(sp);
  labelPool.push(sp); labelCanvas.push(cv); labelTex.push(tx); labelLast.push('');
}
const clearImageCache = new Map<HTMLCanvasElement, ImageData>();
function clearOverlayCanvas(c: CanvasRenderingContext2D) {
  // Some browsers leave previous pixels when clearing a canvas that has been uploaded as a WebGL texture.
  const cv = c.canvas;
  let blank = clearImageCache.get(cv);
  if (!blank) { blank = c.createImageData(cv.width, cv.height); clearImageCache.set(cv, blank); }
  c.putImageData(blank, 0, 0);
}
function setLabel(i: number, text: string, x: number, y: number, z: number, dist: number, color: string, size: number) {
  const sp = labelPool[i];
  if (labelLast[i] !== text + color) {
    labelLast[i] = text + color;
    const c = labelCanvas[i].getContext('2d')!;
    clearOverlayCanvas(c);
    c.strokeStyle = color; c.lineWidth = 3;
    c.shadowColor = color; c.shadowBlur = 8;
    // corner brackets
    const L = 36, x0 = 12, y0 = 12, x1 = 2036, y1 = 180;
    c.beginPath();
    c.moveTo(x0, y0 + L); c.lineTo(x0, y0); c.lineTo(x0 + L, y0);
    c.moveTo(x1 - L, y0); c.lineTo(x1, y0); c.lineTo(x1, y0 + L);
    c.moveTo(x1, y1 - L); c.lineTo(x1, y1); c.lineTo(x1 - L, y1);
    c.moveTo(x0 + L, y1); c.lineTo(x0, y1); c.lineTo(x0, y1 - L);
    c.stroke();
    c.lineWidth = 10; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.lineJoin = 'round'; c.textAlign = 'center'; c.textBaseline = 'middle';
    let fs = 84; c.font = 'bold ' + fs + 'px "Courier New", monospace';
    while (c.measureText(text).width > 1960 && fs > 40) { fs -= 4; c.font = 'bold ' + fs + 'px "Courier New", monospace'; }
    c.strokeText(text, 1024, 100);
    c.fillStyle = color;
    c.fillText(text, 1024, 100);
    c.globalCompositeOperation = 'destination-over';
    const textW = c.measureText(text).width;
    c.shadowBlur = 0;
    c.fillStyle = 'rgba(0,0,0,0.55)';
    c.fillRect(1024 - textW / 2 - 24, 40, textW + 48, 120);
    c.globalCompositeOperation = 'source-over';
    sp.userData.frac = Math.min(1, (c.measureText(text).width + 120) / 2048);
    labelTex[i].needsUpdate = true; // upload changed text; otherwise labels keep their initial content
  }
  sp.position.set(x, y - 0.35 * size, z);
  sp.userData.baseLabel = false;
  const sc = THREE.MathUtils.clamp(dist * 0.22, 3.2, 45) * size;
  sp.scale.set(sc * 2, sc * 96 / 512, 1);
  (sp.material as THREE.SpriteMaterial).opacity = sp.userData.baseLabel ? 0.95 : THREE.MathUtils.clamp(1.15 - dist / 110, 0.65, 1);
  sp.visible = true;
}
const _camPos = new THREE.Vector3(), _camDir = new THREE.Vector3(), _toT = new THREE.Vector3();
function inView(x: number, y: number, z: number) {
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  _toT.set(x - _camPos.x, y - _camPos.y, z - _camPos.z).normalize();
  return _toT.dot(_camDir) > Math.cos(THREE.MathUtils.degToRad(48));
}
const GREEN = '#5dff9a', AMBER = '#ffd24a', RED = '#ff5a5a', CYAN = '#6ff0ff';


// v7: keep floating labels out of the HUD text columns, off the heading tape and centre status, and from overlapping each other.
// Labels in a side column slide inward to the nearest clear spot beside it (dropping just under the centre status block if needed).
// Labels are never pushed down onto the rover and never hidden for being low.
const _lp = new THREE.Vector3(), _lcam = new THREE.Vector3(), _lright = new THREE.Vector3(), _lup = new THREE.Vector3(), _lq = new THREE.Quaternion();
function layoutLabels() {
  camera.updateMatrixWorld();
  camera.getWorldPosition(_lcam);
  camera.getWorldQuaternion(_lq);
  _lright.set(1, 0, 0).applyQuaternion(_lq);
  _lup.set(0, 1, 0).applyQuaternion(_lq);
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  type L = { sp: THREE.Sprite; sx: number; sy: number; sx0: number; sy0: number; hw: number; hh: number; dist: number };
  const ls: L[] = [];
  for (const sp of labelPool) {
    if (!sp.visible) continue;
    _lp.copy(sp.position).project(camera);
    if (_lp.z > 1 || _lp.z < -1 || Math.abs(_lp.x) > 1.25) continue;
    _toT.copy(sp.position).applyMatrix4(camera.matrixWorldInverse);
    const dist = Math.max(0.5, -_toT.z); // depth along the camera axis determines projected size
    const frac = (sp.userData.frac as number) || 0.6;
    const hw = (sp.scale.x / 2) * frac / (2 * dist * tanV * camera.aspect) + 0.004;
    const hh = (sp.scale.y / 2) * 0.9 / (2 * dist * tanV) + 0.003;
    const sx = (_lp.x + 1) / 2, sy = (1 - _lp.y) / 2;
    ls.push({ sp, sx, sy, sx0: sx, sy0: sy, hw, hh, dist });
  }

  // Project the actual curved HUD regions so exclusion zones follow the HUD when the user looks around.
  type Z = [number, number, number, number];
  const zones: Z[] = [];
  hudPanel.updateMatrixWorld(true);
  const hp = new THREE.Vector3();
  const hudZone = (u0: number, u1: number, v0: number, v1: number) => {
    // Split wide regions into smaller pieces to follow the curved visor.
    const pieces = Math.max(1, Math.ceil((u1 - u0) / 0.1));
    for (let k = 0; k < pieces; k++) {
      const a = u0 + (u1 - u0) * k / pieces, b = u0 + (u1 - u0) * (k + 1) / pieces;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      let valid = true;
      for (let i = 0; i <= 2; i++) for (let j = 0; j <= 2; j++) {
        const u = a + (b - a) * i / 2, v = v0 + (v1 - v0) * j / 2;
        const theta = Math.PI + HUD_ARC / 2 - u * HUD_ARC;
        hp.set(HUD_R * Math.sin(theta), HUD_H * (0.5 - v / 768), HUD_R * Math.cos(theta));
        hudPanel.localToWorld(hp);
        hp.applyMatrix4(camera.matrixWorldInverse);
        if (hp.z >= -0.05) { valid = false; continue; }
        hp.applyMatrix4(camera.projectionMatrix);
        const x = (hp.x + 1) / 2, y = (1 - hp.y) / 2;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      if (valid) zones.push([x0 - 0.006, x1 + 0.006, y0 - 0.006, y1 + 0.006]);
    }
  };
  hudZone(0, 1, 0, 112);       // heading tape
  hudZone(0.455, 0.545, 112, 184); // heading box
  for (const t of hudTextBounds) hudZone((t[0] - 24) / 2048, (t[1] + 24) / 2048, t[2] - 6, t[3] + 6);
  // Protect each side readout column as a whole, including gaps between its lines.
  const leftColumn = hudTextBounds.filter(t => Math.abs(t[0] - 28) < 1);
  const rightColumn = hudTextBounds.filter(t => Math.abs(t[1] - 2020) < 1);
  for (const column of [leftColumn, rightColumn]) {
    if (!column.length) continue;
    hudZone(
      Math.max(0, Math.min(...column.map(t => t[0])) - 16) / 2048,
      Math.min(2048, Math.max(...column.map(t => t[1])) + 16) / 2048,
      Math.min(...column.map(t => t[2])) - 6,
      Math.max(...column.map(t => t[3])) + 6
    );
  }
  hudZone((790 - 170) / 2048, (790 + 210) / 2048, 405, 745); // radar and its tags

  if (viewIdx === 2) zones.push([0.40, 0.60, 0.40, 0.95]);
  else if (viewIdx === 0) zones.push([0.26, 0.74, 0.76, 1.0]);
  else zones.push([0.40, 0.60, 0.62, 1.0]);
  const hitZ = (x: number, y: number, hw: number, hh: number, z: Z) =>
    x + hw > z[0] && x - hw < z[1] && y + hh > z[2] && y - hh < z[3];
  const inAny = (l: L, x: number, y: number) => zones.some((z) => hitZ(x, y, l.hw, l.hh, z));
  const overlap = (l: L, x: number, y: number, o: L) => Math.abs(x - o.sx) < l.hw + o.hw + 0.006 && Math.abs(y - o.sy) < l.hh + o.hh + 0.006;
  const pri = (l: L) => { const t = labelLast[labelPool.indexOf(l.sp)] || ''; return l.sp.userData.baseLabel ? 0 : t.startsWith('ROCK') ? 3 : t.startsWith('EARTH') || t.startsWith('SUN') ? 2 : 1; };
  ls.sort((a, b) => pri(a) - pri(b) || a.dist - b.dist);
  const placed: L[] = [];
  for (const l of ls) {
    const ok = (x: number, y: number) =>
      x - l.hw > 0.005 && x + l.hw < 0.995 && y - l.hh > 0.005 && y + l.hh < 0.90 && !inAny(l, x, y) && !placed.some((o) => overlap(l, x, y, o));
    if (!ok(l.sx, l.sy)) {
      let best: [number, number, number] | null = null;
      for (let rad = 1; rad <= 32; rad++) {
        const d = rad * 0.01;
        if (best && d > best[2]) break;
        for (let ang = 0; ang < 32; ang++) {
          const th = ang / 32 * Math.PI * 2;
          const x = l.sx0 + Math.cos(th) * d, y = l.sy0 + Math.sin(th) * d;
          if (!ok(x, y)) continue;
          const cost = Math.hypot(x - l.sx0, (y - l.sy0) * 1.1);
          if (!best || cost < best[2]) best = [x, y, cost];
        }
      }
      if (best) { l.sx = best[0]; l.sy = best[1]; }
      else l.sp.visible = false;
    }
    if (l.sp.visible) placed.push(l);
  }
  (window as unknown as { __ls?: unknown }).__ls = ls.map((l) => [labelLast[labelPool.indexOf(l.sp)].replace(/#.*$/, ''), +l.sx0.toFixed(3), +l.sy0.toFixed(3), +l.sx.toFixed(3), +l.sy.toFixed(3), +l.hw.toFixed(3), +l.hh.toFixed(3), l.sp.visible ? 'shown' : 'hidden']);
  for (const l of ls) {
    const dx = l.sx - l.sx0, dy = l.sy - l.sy0;
    if (Math.abs(dx) > 1e-4) l.sp.position.addScaledVector(_lright, dx * 2 * l.dist * tanV * camera.aspect);
    if (Math.abs(dy) > 1e-4) l.sp.position.addScaledVector(_lup, -dy * 2 * l.dist * tanV);
  }
}
function updateLabels() {
  for (const sp of labelPool) sp.visible = false;
  
  if (hudMode !== 0) return;
  let n = 0;
  // nearest rocks (real instances), within 60 m and in view
  const fx = -Math.sin(heading), fz = -Math.cos(heading);
  const cand: number[] = [];
  const R = 6, gx0 = Math.floor(rx / GRID), gz0 = Math.floor(rz / GRID);
  for (let gx = gx0 - R; gx <= gx0 + R; gx++) for (let gz = gz0 - R; gz <= gz0 + R; gz++) {
    const a = gridMap.get(gkey(gx, gz)); if (!a) continue;
    for (let j = 0; j < a.length; j++) cand.push(a[j]);
  }
  cand.sort((a, b) => Math.hypot(rockList[a * 4] - rx, rockList[a * 4 + 1] - rz) - Math.hypot(rockList[b * 4] - rx, rockList[b * 4 + 1] - rz));
  for (let j = 0; j < cand.length && n < 4; j++) {
    const i = cand[j], x = rockList[i * 4], z = rockList[i * 4 + 1], size = rockList[i * 4 + 2];
    const tag = rockTags[i] ?? 'statistical';
    const d = Math.hypot(x - rx, z - rz);
    if (d > (tag === 'orbital-shadow' || tag === 'dtm-unverified' ? 140 : 60) || size < 0.35) continue;
    const y = heightAt(x, z) + size * 0.6 + 0.6;
    if (!inView(x, y, z)) continue;
    const lbl = tag === 'orbital-shadow' ? '[ORB-SHADOW] ' : tag === 'dtm-unverified' ? '[DTM-UNVER] ' : tag === 'challenge' ? '[CHAL] ' : '[STAT] ';
    const col = tag === 'orbital-shadow' ? CYAN : tag === 'dtm-unverified' ? AMBER : tag === 'challenge' ? '#ff7be5' : GREEN;
    setLabel(n++, lbl + size.toFixed(1) + 'm · ' + d.toFixed(0) + 'm', x, y, z, d, col, 1);
  }
  void fx; void fz;
  nearestHaz(150);
  if (qHaz.i >= 0 && n < LABEL_N) {
    const i = qHaz.i, x = hazX[i], z = hazZ[i], y = heightAt(x, z) + 2.5;
    if (inView(x, y, z)) {
      const t = hazRim[i] ? 'CRATER RIM ' + hazS[i].toFixed(0) + '° · ' + qHaz.d.toFixed(0) + 'm' : 'NO-GO SLOPE ' + hazS[i].toFixed(0) + '° · ' + qHaz.d.toFixed(0) + 'm';
      setLabel(n++, t, x, y, z, qHaz.d, RED, 1.3);
    }
  }
  // v7: moon-base structures, nearest first, within 260 m and in view
  const order = baseItems.map((b, i) => ({ i, d: Math.hypot(b.x - rx, b.z - rz) })).sort((a, b) => a.d - b.d);
  for (const o of order) {
    if (n >= LABEL_N || o.d > 260) break;
    const b = baseItems[o.i];
    const y = heightAt(b.x, b.z) + b.h + 1.5;
    if (!inView(b.x, Math.min(y, heightAt(b.x, b.z) + 12), b.z) && !inView(b.x, heightAt(b.x, b.z) + 2, b.z)) continue;
    const ly = b.h > 15 ? heightAt(b.x, b.z) + Math.min(b.h * 0.55, 30) : y;
    let t = (b.short === 'REACTOR' ? 'AALO REACTOR (PLACEHOLDER)' : b.name) + ' · ' + o.d.toFixed(0) + 'm';
    setLabel(n++, t, b.x, ly, b.z, Math.max(o.d, 25), b.color, b.h > 15 ? 1.05 : 0.95);
    labelPool[n - 1].userData.baseLabel = true; (labelPool[n - 1].material as THREE.SpriteMaterial).opacity = 0.95;
  }
  // Earth / Sun sprites, only when in view
  const sky: [THREE.Object3D | undefined, string][] = [[scene.getObjectByName('earth'), 'EARTH'], [scene.getObjectByName('sun'), 'SUN']];
  for (const [o, name] of sky) {
    if (!o || n >= LABEL_N) continue;
    if (!inView(o.position.x, o.position.y, o.position.z)) continue;
    const az = bearingTo(o.position.x, o.position.z);
    // place label a short way toward the sprite so it sits under it in view
    const dx = o.position.x - rx, dz = o.position.z - rz, L = Math.hypot(dx, dz);
    const px = rx + dx / L * 120, pz = rz + dz / L * 120;
    const py = heightAt(rx, rz) + (o.position.y - heightAt(rx, rz)) / L * 120 - 6;
    setLabel(n++, name + ' · BRG ' + az.toFixed(0).padStart(3, '0') + '°', px, py, pz, 60, name === 'SUN' ? AMBER : CYAN, 1.2);
  }
  if (!(window as unknown as { __nolayout?: boolean }).__nolayout) layoutLabels();
}
function drawRadar(ctx: CanvasRenderingContext2D, cx: number, cy: number, rad: number) {
  ctx.save();
  ctx.strokeStyle = 'rgba(93,255,154,0.75)'; ctx.lineWidth = 3;
  ctx.shadowColor = 'rgba(93,255,154,0.7)'; ctx.shadowBlur = 6;
  const rings = [10, 25, 50, 100];
  for (const r of rings) {
    const rr = rad * r / 100;
    ctx.beginPath(); ctx.arc(cx, cy, rr, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.beginPath(); ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy); ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad); ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.font = 'bold 26px "Courier New", monospace'; ctx.fillStyle = 'rgba(160,255,200,0.9)'; ctx.textAlign = 'left';
  for (const r of rings) ctx.fillText(r + '', cx + 3, cy - rad * r / 100 + 14);
  // heading-up: rotate world offsets by heading
  const ch = Math.cos(heading), sh = Math.sin(heading);
  const plot = (x: number, z: number, col: string, sz: number, shape: number) => {
    const dx = x - rx, dz = z - rz;
    // rover forward = (-sin h, -cos h); right = (cos h, -sin h)
    const fwd = -dx * sh - dz * ch, right = dx * ch - dz * sh;
    const d = Math.hypot(dx, dz); if (d > 100) return;
    const px = cx + right / 100 * rad, py = cy - fwd / 100 * rad;
    ctx.fillStyle = col; ctx.strokeStyle = col;
    if (shape === 0) { ctx.beginPath(); ctx.arc(px, py, sz, 0, Math.PI * 2); ctx.fill(); }
    else { ctx.fillRect(px - sz, py - sz, sz * 2, sz * 2); }
  };
  for (let i = 0; i < rockList.length; i += 4) {
    if (rockList[i + 2] < 0.25) continue;
    const tag = rockTags[i / 4] ?? 'statistical';
    if (tag === 'orbital-shadow') plot(rockList[i], rockList[i + 1], '#00f0ff', 3.8, 1);
    else if (tag === 'dtm-unverified') plot(rockList[i], rockList[i + 1], '#f5c56b', 3.0, 1);
    else if (tag === 'challenge') plot(rockList[i], rockList[i + 1], '#ff66d9', 3.0, 0);
    else plot(rockList[i], rockList[i + 1], 'rgba(142,255,176,0.85)', 2.0, 0);
  }
  for (let i = 0; i < hazX.length; i++) plot(hazX[i], hazZ[i], 'rgba(255,90,90,0.55)', 1.6, 1);
  if (startPinPos) plot(startPinPos.x, startPinPos.z, '#5dff9a', 5.0, 0);
  if (goalPinPos) plot(goalPinPos.x, goalPinPos.z, '#ffe45c', 5.5, 1);
  ctx.font = 'bold 18px "Courier New", monospace';
  ctx.fillStyle = '#00f0ff'; ctx.fillText('■SHAD', cx - rad - 4, cy + rad + 22);
  ctx.fillStyle = '#f5c56b'; ctx.fillText('■DTM?', cx - 72, cy + rad + 22);
  ctx.fillStyle = '#8effb0'; ctx.fillText('●STAT', cx + 12, cy + rad + 22);
  ctx.fillStyle = '#ff66d9'; ctx.fillText('●CHAL', cx + 90, cy + rad + 22);
  // v7 base structures: blips with short tags (within 100 m ring; farther ones clamped to rim)
  const radarTags: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const b of baseItems) {
    const dx = b.x - rx, dz = b.z - rz;
    const fwd = -dx * sh - dz * ch, right = dx * ch - dz * sh;
    const d = Math.hypot(dx, dz);
    const k = d > 100 ? 100 / d : 1;
    const px = cx + right * k / 100 * rad, py = cy - fwd * k / 100 * rad;
    ctx.fillStyle = b.color; ctx.strokeStyle = b.color; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px, py - 7); ctx.lineTo(px + 7, py); ctx.lineTo(px, py + 7); ctx.lineTo(px - 7, py); ctx.closePath(); ctx.fill();
    ctx.font = 'bold 22px "Courier New", monospace';
    const tw = ctx.measureText(b.short).width;
    // try candidate slots around the blip (right, left, above, below, diagonals) and take the first clear one
    const cands: [number, number][] = [
      [px + 10, py + 6], [px - 10 - tw, py + 6],
      [px + 10, py - 16], [px - 10 - tw, py - 16],
      [px + 10, py + 28], [px - 10 - tw, py + 28],
      [px - tw / 2, py - 18], [px - tw / 2, py + 30],
      [px + 10, py - 38], [px - 10 - tw, py + 50], [px + 10, py + 50], [px - 10 - tw, py - 38],
    ];
    let tx = cands[0][0], ty = cands[0][1];
    for (const [cx2, cy2] of cands) {
      const clear = !radarTags.some((t) => cx2 < t.x1 + 2 && cx2 + tw > t.x0 - 2 && cy2 - 12 < t.y1 + 2 && cy2 + 12 > t.y0 - 2);
      if (clear) { tx = cx2; ty = cy2; break; }
    }
    radarTags.push({ x0: tx, y0: ty - 12, x1: tx + tw, y1: ty + 12 });
    ctx.textAlign = 'left';
    ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.strokeText(b.short, tx, ty);
    ctx.fillStyle = b.color; ctx.fillText(b.short, tx, ty);
  }
  // rover symbol
  ctx.fillStyle = GREEN; ctx.beginPath(); ctx.moveTo(cx, cy - 8); ctx.lineTo(cx - 6, cy + 6); ctx.lineTo(cx + 6, cy + 6); ctx.closePath(); ctx.fill();
  ctx.restore();
}

// ---------- HUD ----------
let hudTimer = 0;
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
let turnState = 0;
const hudTextBounds: [number, number, number, number][] = [];
function hudText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, font: string, color: string, align: CanvasTextAlign = 'left') {
  ctx.font = font; ctx.textAlign = align;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 8; ctx.strokeStyle = 'rgba(0,0,0,0.82)';
  ctx.shadowBlur = 0;
  {
    const tw = ctx.measureText(text).width;
    const fs = parseFloat(font.replace('bold ', '')) || 40;
    const x0 = align === 'right' ? x - tw : align === 'center' ? x - tw / 2 : x;
    hudTextBounds.push([x0, x0 + tw, y - fs * 0.62, y + fs * 0.62]);
    // Dark backing follows each readout, without covering a large part of the scene.
    if (hudMode === 0 && (x <= 28 || x >= ctx.canvas.width - 28)) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(x0 - 8, y - fs * 0.62, tw + 16, fs * 1.24);
    }
  }
  ctx.strokeText(text, x, y);
  ctx.shadowColor = 'rgba(60,255,140,0.8)'; ctx.shadowBlur = 10;
  ctx.fillStyle = color; ctx.fillText(text, x, y);
  ctx.shadowBlur = 0;
}
function drawHUD(fps: number) {
  const ctx = hudCtx, W = hudCanvas.width, H = hudCanvas.height;
  const s = slopeAt(rx, rz);
  const status = s > NOGO ? 'NO-GO' : s > CAUTION ? 'CAUTION' : 'GO';
  const col = s > NOGO ? RED : s > CAUTION ? AMBER : GREEN;
  const hdg = ((THREE.MathUtils.radToDeg(-heading) % 360) + 360) % 360;
  const card = COMPASS[Math.round(hdg / 22.5) % 16];
  clearOverlayCanvas(ctx);
  hudTextBounds.length = 0;
  if (hudMode === 2) { hudTex.needsUpdate = true; updateLabels(); return; }
  const G = 'rgba(93,255,154,0.95)';
  ctx.textBaseline = 'middle';
  // heading tape across the full width (±45°)
  const tapeTop = 4, tapeH = 104, cx = W / 2, pxPerDeg = W / 90;
  ctx.save();
  ctx.beginPath(); ctx.rect(0, tapeTop, W, tapeH); ctx.clip();
  const base = Math.round(hdg / 5) * 5;
  for (let d = -60; d <= 60; d += 5) {
    const raw = base + d;
    const deg = ((raw % 360) + 360) % 360;
    const x = cx + (raw - hdg) * pxPerDeg;
    if (x < 0 || x > W) continue;
    const major = deg % 45 === 0, mid = deg % 15 === 0;
    ctx.strokeStyle = G; ctx.lineWidth = major ? 6 : 3;
    ctx.beginPath(); ctx.moveTo(x, tapeTop + tapeH - 4); ctx.lineTo(x, tapeTop + tapeH - (major ? 38 : mid ? 26 : 15)); ctx.stroke();
    if (major) hudText(ctx, COMPASS[(deg / 22.5) % 16], x, tapeTop + 34, 'bold 62px "Courier New", monospace', '#eafff2', 'center');
    else if (mid) hudText(ctx, String(deg).padStart(3, '0'), x, tapeTop + 34, 'bold 46px "Courier New", monospace', 'rgba(190,255,215,0.95)', 'center');
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(93,255,154,0.75)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(0, tapeTop + tapeH); ctx.lineTo(W, tapeTop + tapeH); ctx.stroke();
  // heading readout box under the centre of the tape
  ctx.strokeStyle = G; ctx.lineWidth = 4;
  ctx.strokeRect(cx - 118, tapeTop + tapeH + 6, 236, 68);
  ctx.beginPath(); ctx.moveTo(cx, tapeTop + tapeH - 2); ctx.lineTo(cx - 18, tapeTop + tapeH - 26); ctx.lineTo(cx + 18, tapeTop + tapeH - 26); ctx.closePath(); ctx.stroke();
  hudText(ctx, hdg.toFixed(0).padStart(3, '0') + ' ' + card, cx, tapeTop + tapeH + 41, 'bold 58px "Courier New", monospace', '#ffffff', 'center');

  // status banner, centred just under the heading box (upper band)
  let banner: string, bcol = GREEN;
  const spd = Math.abs(curSpeed);
  const tel = latestTel;
  if (autoNav.active && lastAutoRes) {
    banner = 'AUTONAV [' + lastAutoRes.decision + '] · ' + lastAutoRes.reason;
    bcol = lastAutoRes.decision === 'STOP' ? RED : lastAutoRes.decision === 'AROUND' ? AMBER : lastAutoRes.decision === 'OVER' ? CYAN : GREEN;
  }
  else if (rockBlocked) { banner = 'BLOCKED · ROCK ' + rockBlockSize.toFixed(1) + 'm'; bcol = RED; }
  else if (structBlocked) { banner = 'BLOCKED · ' + structName; bcol = RED; }
  else if (avoidOn && avoidStopped) { banner = 'AVOID · NO SAFE PATH'; bcol = RED; }
  else if (tel && tel.massCg.tipWarning) { banner = 'WARN · TIP MARGIN ' + tel.massCg.slopeMarginDeg.toFixed(1) + '°'; bcol = RED; }
  else if (tel && (tel.anySlipWarning || tel.anySinkageWarning)) {
    banner = 'WARN · SLIP ' + tel.maxSlipPct.toFixed(0) + '% · SINK ' + tel.maxSinkageMm.toFixed(0) + 'mm';
    bcol = tel.maxSlipPct >= 30 || tel.maxSinkageMm >= 40 ? RED : AMBER;
  }
  else if (tel && tel.massCg.overRated) {
    banner = 'OVER RATED (' + tel.massCg.payloadMassKg.toFixed(0) + ' > 329 kg PROV) · ' + SWERVE_MODE_LABELS[tel.swerveMode];
    bcol = AMBER;
  }
  else if (blocked) { banner = 'HOLD — NO-GO SLOPE'; bcol = RED; }
  else if (autoNav.active && lastAutoRes) {
    banner = 'AUTONAV [' + lastAutoRes.decision + '] · ' + lastAutoRes.reason;
    bcol = lastAutoRes.decision === 'STOP' ? RED : lastAutoRes.decision === 'AROUND' ? AMBER : lastAutoRes.decision === 'OVER' ? CYAN : GREEN;
  }
  else if (spd < 0.03) banner = (tel ? SWERVE_MODE_LABELS[tel.swerveMode] : 'ENG SIM') + ' · READY';
  else banner = (tel ? SWERVE_MODE_LABELS[tel.swerveMode] : 'DRIVE') + ' · ' + spd.toFixed(2) + ' m/s';
  hudText(ctx, banner, cx, 236, 'bold 36px "Courier New", monospace', bcol, 'center');
  hudText(ctx, status + ' ' + s.toFixed(1) + '°', cx - 640, 236, 'bold 36px "Courier New", monospace', col, 'center');
  hudText(ctx, 'v11 · ENG SIM · ' + HUD_MODES[hudMode], cx + 660, 236, 'bold 38px "Courier New", monospace', '#ffe45c', 'center');
  if (hudMode === 0) {
    const srcInf = qTerrain.sourceAt(rx, rz);
    const srcLbl = srcInf.source.replace('_', ' ').toUpperCase() + ' (LOD ' + srcInf.lod + ', ' + srcInf.resolutionM.toFixed(0) + 'm)';
    const skyShort = `SUN ${skyState.sunAzDeg.toFixed(0)}°/${skyState.sunElDeg.toFixed(1)}° · EARTH ${skyState.earthAzDeg.toFixed(0)}°/${skyState.earthElDeg.toFixed(1)}° (${(skyState.earthSunlitFrac * 100).toFixed(0)}%)`;
    const subLine = autoNav.active && lastAutoRes
      ? 'LL4: ' + lastAutoRes.detections.length + ' det · GOAL ' + lastAutoRes.goalDistM.toFixed(1) + 'm · ' + skyShort
      : skyShort + ' · ' + skyState.isoUtc;
    hudText(ctx, subLine, cx, 274, 'bold 26px "Courier New", monospace', 'rgba(210,238,255,0.98)', 'center');
  }

  if (hudMode === 0) {
    // LEFT column (upper-left edge): CG, Tip-Over Stability, Slope Capability & Hazards
    nearestRock(true, 120);
    nearestHaz(200);
    const L: [string, string, string][] = [];
    if (tel) {
      const mc = tel.massCg;
      L.push(['MASS (v31 PROV) · CG Z', mc.totalMassKg.toFixed(1) + ' kg · ' + (mc.cgTipEnvelopeZ * 1000).toFixed(0) + 'mm' + (mc.overRated ? ' [>329]' : ''), mc.overRated ? AMBER : '#eafff2']);
      L.push(['TIP N/T · L/R', mc.tip.noseDeg.toFixed(1) + '°/' + mc.tip.tailDeg.toFixed(1) + '° · ' + mc.tip.leftDeg.toFixed(1) + '°', mc.tipWarning ? RED : GREEN]);
      L.push(['TIP MARGIN · MAX CLIMB', '+' + mc.slopeMarginDeg.toFixed(1) + '° · ' + tel.slopeCap.maxClimbableSlopeDeg.toFixed(1) + '°', mc.tipWarning ? RED : (s > tel.slopeCap.maxClimbableSlopeDeg ? AMBER : '#eafff2')]);
      L.push(['ROCKER L/R · BOGIE L/R', tel.rockerLDeg.toFixed(1) + '/' + tel.rockerRDeg.toFixed(1) + '° · ' + tel.bogieLDeg.toFixed(1) + '/' + tel.bogieRDeg.toFixed(1) + '°', CYAN]);
    }
    L.push(['SHAD/DTM?/STAT/CHAL', orbitalShadowCount + '/' + dtmUnverifiedCount + '/' + statisticalCount + '/' + challengeCount, CYAN]);
    if (qRock.i >= 0) {
      const rt = rockTags[qRock.i];
      const rtag = rt === 'orbital-shadow' ? 'ORB-SHAD' : rt === 'dtm-unverified' ? 'DTM-UNV' : rt === 'challenge' ? 'CHAL' : 'STAT';
      L.push(['ROCK AHEAD [' + rtag + ']', rockList[qRock.i * 4 + 2].toFixed(1) + 'm · ' + qRock.d.toFixed(0) + 'm', rt === 'orbital-shadow' ? CYAN : rt === 'dtm-unverified' ? AMBER : rt === 'challenge' ? '#ff7be5' : '#eafff2']);
    } else L.push(['ROCK AHEAD', 'CLEAR', '#eafff2']);
    if (qHaz.i >= 0) {
      const i = qHaz.i;
      L.push([hazRim[i] ? 'CRATER RIM' : 'NO-GO SLOPE', hazS[i].toFixed(0) + '° · ' + qHaz.d.toFixed(0) + 'm', qHaz.d < 30 ? RED : AMBER]);
    } else L.push(['NO-GO SLOPE', '>200 m', AMBER]);
    L.forEach(([k, v, c], i) => {
      const y = 314 + i * 72;
      hudText(ctx, k, 28, y, 'bold 28px "Courier New", monospace', 'rgba(170,255,205,0.95)');
      hudText(ctx, v, 28, y + 36, 'bold 40px "Courier New", monospace', c);
    });

    // RIGHT column (upper-right edge): 6-Wheel Steer / Slip / Sinkage + Solar + Avoid
    const solarTxt = solarReady ? 'AZ ' + solarAzDeg.toFixed(0).padStart(3, '0') + '° EL ' + solarElDeg.toFixed(1) + '°' : 'NO ARRAY';
    const R: [string, string, string][] = [];
    if (tel) {
      const fmtW = (idx: number) => {
        const w = tel.wheels[idx];
        const stDeg = Math.round((w.steerRad * 180) / Math.PI);
        return w.id + ' ' + (stDeg >= 0 ? '+' : '') + stDeg + '° ' + (Math.abs(w.slipRatio) * 100).toFixed(0) + '% ' + (w.totalSinkageM * 1000).toFixed(0) + 'mm';
      };
      const pairCol = (a: number, b: number) =>
        (tel.wheels[a].slipWarning || tel.wheels[b].slipWarning) ? RED
          : (tel.wheels[a].sinkageWarning || tel.wheels[b].sinkageWarning) ? AMBER : '#eafff2';
      R.push(['WHEELS FRONT (STR/SLP/SNK)', fmtW(0) + ' | ' + fmtW(1), pairCol(0, 1)]);
      R.push(['WHEELS MID (STR/SLP/SNK)', fmtW(2) + ' | ' + fmtW(3), pairCol(2, 3)]);
      R.push(['WHEELS REAR (STR/SLP/SNK)', fmtW(4) + ' | ' + fmtW(5), pairCol(4, 5)]);
      R.push(['DRAWBAR PULL · MITIG', tel.totalDrawbarPullN.toFixed(0) + ' N · TC:' + (sim.mitigation.tractionControl ? 'ON' : 'OFF') + ' W:' + (sim.mitigation.wheelWalking ? 'ON' : 'OFF'), GREEN]);
    }
    R.push(['SOLAR TRACKING', solarTxt, solarReady ? GREEN : AMBER]);
    R.push(['AVOID · P/R', (avoidOn ? avoidState : 'OFF') + ' · ' + THREE.MathUtils.radToDeg(chassisPitch).toFixed(1) + '°/' + THREE.MathUtils.radToDeg(chassisRoll).toFixed(1) + '°', avoidOn ? CYAN : '#eafff2']);
    R.forEach(([k, v, c], i) => {
      const y = 296 + i * 76;
      hudText(ctx, k, W - 28, y, 'bold 26px "Courier New", monospace', 'rgba(170,255,205,0.95)', 'right');
      hudText(ctx, v, W - 28, y + 36, 'bold 36px "Courier New", monospace', c, 'right');
    });
    // radar disc, larger, lower-left inboard of the hazard column (upper band, left of centre)
    drawRadar(ctx, 790, 575, 165);
    // avoid steering cue (HUD only), just under the status banner
    if (avoidOn) {
      const cueX = cx + THREE.MathUtils.clamp(steerCue(), -1, 1) * 170;
      ctx.strokeStyle = CYAN; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.moveTo(cx - 180, 300); ctx.lineTo(cx + 180, 300); ctx.stroke();
      ctx.fillStyle = avoidState === 'STOPPED' ? RED : CYAN;
      ctx.beginPath(); ctx.moveTo(cueX, 322); ctx.lineTo(cueX - 16, 288); ctx.lineTo(cueX + 16, 288); ctx.closePath(); ctx.fill();
    }
  } else {
    hudText(ctx, 'P/R ' + THREE.MathUtils.radToDeg(chassisPitch).toFixed(1) + '° / ' + THREE.MathUtils.radToDeg(chassisRoll).toFixed(1) + '°', 28, 330, 'bold 48px "Courier New", monospace', col);
    hudText(ctx, 'EDGE ' + boundaryDist().toFixed(0) + ' m · AVOID ' + (avoidOn ? 'ON' : 'OFF'), W - 28, 330, 'bold 48px "Courier New", monospace', '#eafff2', 'right');
  }
  void fps;
  hudTex.needsUpdate = true;
  updateLabels();
}
function steerCue() { return avoidOn ? (avoidState === 'STEERING' ? avoidSteer : 0) : 0; }


// ---------- v6: solar array sun tracking ----------
const _sunLocal = new THREE.Vector3();
const _qInv = new THREE.Quaternion();
const _n = new THREE.Vector3();
function rotZ(x: number, y: number, a: number): [number, number] { const c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; }
function solarPoseClips(az: number, el: number): boolean {
  // panel points in model frame; elevation about glTF Z (lateral hinge), then azimuth about glTF Y (vertical)
  for (let i = 0; i < solarPts.length; i += 3) {
    let x = solarPts[i], y = solarPts[i + 1], z = solarPts[i + 2];
    // elevation: rotate (x,y) about Z axis through elevation pivot
    const ey = y - SOLAR_EL_PIVOT.y, ez = z - SOLAR_EL_PIVOT.z;
    const ce = Math.cos(el), se = Math.sin(el);
    y = ey * ce - ez * se + SOLAR_EL_PIVOT.y;
    z = ey * se + ez * ce + SOLAR_EL_PIVOT.z;
    // azimuth: rotate (x,z) about Y through azimuth pivot. Rotation about +Y: x' = x cos + z sin, z' = -x sin + z cos
    const ax = x - SOLAR_AZ_PIVOT.x, azz = z - SOLAR_AZ_PIVOT.z;
    const c = Math.cos(az), sn = Math.sin(az);
    x = ax * c + azz * sn + SOLAR_AZ_PIVOT.x;
    z = -ax * sn + azz * c + SOLAR_AZ_PIVOT.z;
    // deck footprint in model frame: blender x > -0.58 (after shift), |blender y| < 0.40, height > 0.62
    if (x > -0.58 && Math.abs(z) < 0.40 && y > 0.62) return true;
  }
  return false;
}
function panelNormal(az: number, el: number, out: THREE.Vector3) {
  // elevation about Z, then azimuth about Y
  let x = SOLAR_REST_N.x, y = SOLAR_REST_N.y, z = SOLAR_REST_N.z;
  { const ce = Math.cos(el), se = Math.sin(el); const y1 = y * ce - z * se, z1 = y * se + z * ce; y = y1; z = z1; }
  const c = Math.cos(az), sn = Math.sin(az);
  const x2 = x * c + z * sn, z2 = -x * sn + z * c;
  out.set(x2, y, z2);
}
function updateSolar(dt: number) {
  if (!solarReady || !solarAz || !solarEl) return;
  // sun direction in model frame
  roverVisuals.chassisGroup.updateMatrixWorld(true);
  solarAz.parent!.getWorldQuaternion(_qInv).invert();
  _sunLocal.copy(sunDir).applyQuaternion(_qInv).normalize();
  // search best pose on a coarse grid then refine: maximise dot(normal, sun), excluding clipping poses
  let bestAz = solarAzCur, bestEl = solarElCur, bestDot = -2;
  const evalPose = (az: number, el: number) => {
    panelNormal(az, el, _n);
    const d = _n.dot(_sunLocal);
    if (d > bestDot && !solarPoseClips(az, el)) { bestDot = d; bestAz = az; bestEl = el; }
  };
  for (let a = -180; a < 180; a += 6) for (let e = -70; e <= 70; e += 5) evalPose(THREE.MathUtils.degToRad(a), THREE.MathUtils.degToRad(e));
  const a0 = bestAz, e0 = bestEl;
  for (let a = -6; a <= 6; a += 1) for (let e = -5; e <= 5; e += 1) evalPose(a0 + THREE.MathUtils.degToRad(a), THREE.MathUtils.clamp(e0 + THREE.MathUtils.degToRad(e), -1.3, 1.3));
  // rate limit ~30 deg/s, shortest azimuth path
  const maxStep = THREE.MathUtils.degToRad(30) * dt;
  let dAz = bestAz - solarAzCur;
  dAz = Math.atan2(Math.sin(dAz), Math.cos(dAz));
  solarAzCur += THREE.MathUtils.clamp(dAz, -maxStep, maxStep);
  solarElCur += THREE.MathUtils.clamp(bestEl - solarElCur, -maxStep, maxStep);
  solarAz.rotation.y = solarAzCur;
  solarEl.rotation.x = solarElCur;
  _dbgBest = [THREE.MathUtils.radToDeg(bestAz), THREE.MathUtils.radToDeg(bestEl), bestDot, dt];
  solarAzDeg = ((THREE.MathUtils.radToDeg(solarAzCur) % 360) + 360) % 360;
  solarElDeg = THREE.MathUtils.radToDeg(solarElCur);
  panelNormal(solarAzCur, solarElCur, _n);
  const cosI = THREE.MathUtils.clamp(_n.dot(_sunLocal), 0, 1);
  solarCosLoss = (1 - cosI) * 100;
  // ideal (unclamped) alignment check
  solarClamped = bestDot < 0.999;
}

// ---------- v6: rock collision + hazard-avoid mode ----------
const BELLY = GEOM.bodyBox.bellyZ; // 0.310 m belly clearance (SUS-6W-LAYOUT-v1)
const FOOT_L = GEOM.bodyBox.length, FOOT_W = GEOM.bodyBox.width;
let rockBlocked = false, rockBlockSize = 0;
let avoidOn = false;
let avoidStopped = false;
let avoidSteer = 0, avoidState = 'OFF'; // OFF | CLEAR | STEERING | STOPPED
function toggleAvoid() { avoidOn = !avoidOn; }
function rockRadius(i: number) { return rockList[i * 4 + 2] * 0.5; }
// penetration depth of rock circle into rover footprint (oriented rectangle) at pose (px,pz,h); <=0 means clear
function rockPenetration(i: number, px: number, pz: number, h: number): number {
  const dx = rockList[i * 4] - px, dz = rockList[i * 4 + 1] - pz;
  const fwd = -dx * Math.sin(h) - dz * Math.cos(h);
  const right = dx * Math.cos(h) - dz * Math.sin(h);
  const cf = THREE.MathUtils.clamp(fwd, -FOOT_L / 2, FOOT_L / 2);
  const cr = THREE.MathUtils.clamp(right, -FOOT_W / 2, FOOT_W / 2);
  const d = Math.hypot(fwd - cf, right - cr);
  const inside = Math.abs(fwd) <= FOOT_L / 2 && Math.abs(right) <= FOOT_W / 2;
  const r = rockRadius(i);
  return inside ? r + d : r - d;
}
const qHit = { i: -1 };
function blockingRockAt(px: number, pz: number, h: number, margin: number): number {
  qHit.i = -1;
  const R = 2;
  const gx0 = Math.floor(px / GRID), gz0 = Math.floor(pz / GRID);
  let worst = margin;
  for (let gx = gx0 - R; gx <= gx0 + R; gx++) for (let gz = gz0 - R; gz <= gz0 + R; gz++) {
    const a = gridMap.get(gkey(gx, gz)); if (!a) continue;
    for (let j = 0; j < a.length; j++) {
      const i = a[j];
      if (rockList[i * 4 + 3] <= BELLY) continue; // under clearance: drive over
      const pen = rockPenetration(i, px, pz, h);
      if (pen > worst) { worst = pen; qHit.i = i; }
    }
  }
  return qHit.i;
}
function slopeBlockedAt(px: number, pz: number, fromSlope: number) {
  if (!inBounds(px, pz)) return true;
  const sN = slopeAt(px, pz);
  return sN > NOGO && sN >= fromSlope - 0.05;
}
// hazard-avoid: score candidate arcs
const AVOID_LOOK = 12;
let avoidTimer = 0;
let avoidGoal = 0, avoidGoalSet = false, avoidWasActive = false;
function computeAvoid(driverSteer: number, dir: number, dt: number): number {
  avoidTimer -= dt;
  const sHere = slopeAt(rx, rz);
  // simulate arcs with constant curvature
  let bestScore = -Infinity, bestSteer = driverSteer, anySafe = false;
  let straightSafe = true;
  const cands = [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1];
  for (const c of cands) {
    let px = rx, pz = rz, h = heading, safe = true, minClear = 5, maxSlope = 0;
    const steps = 12, ds = AVOID_LOOK / steps;
    for (let k = 0; k < steps && safe; k++) {
      h += c * 0.55 * (ds / 1.0) * (dir >= 0 ? 1 : -1) * 0.35 * 2.2;
      px -= Math.sin(h) * ds * (dir >= 0 ? 1 : -1);
      pz -= Math.cos(h) * ds * (dir >= 0 ? 1 : -1);
      if (slopeBlockedAt(px, pz, sHere)) { safe = false; break; }
      maxSlope = Math.max(maxSlope, slopeAt(px, pz));
      const hit = blockingRockAt(px, pz, h, 0.0);
      if (hit >= 0 || blockingStructureAt(px, pz, h) >= 0) { safe = false; break; }
      // clearance margin
      const gx0 = Math.floor(px / GRID), gz0 = Math.floor(pz / GRID);
      for (let gx = gx0 - 1; gx <= gx0 + 1; gx++) for (let gz = gz0 - 1; gz <= gz0 + 1; gz++) {
        const a = gridMap.get(gkey(gx, gz)); if (!a) continue;
        for (let j = 0; j < a.length; j++) {
          const i = a[j];
          if (rockList[i * 4 + 3] <= BELLY) continue;
          const pen = rockPenetration(i, px, pz, h);
          minClear = Math.min(minClear, -pen);
        }
      }
    }
    if (c === 0 || Math.abs(c - driverSteer) < 0.13) { if (c === 0) straightSafe = safe; }
    if (!safe) continue;
    anySafe = true;
    // prefer driver intent, clearance, low slope, small deviation
    const score = -Math.abs(c - driverSteer) * 1.0 - Math.abs(c) * 0.15 + Math.min(minClear, 2) * 0.6 - Math.max(0, maxSlope - 10) * 0.1;
    if (score > bestScore) { bestScore = score; bestSteer = c; }
  }
  if (!anySafe) { avoidState = 'STOPPED'; return 0; }
  avoidState = Math.abs(bestSteer - driverSteer) > 0.1 ? 'STEERING' : 'CLEAR';
  void straightSafe;
  return bestSteer;
}

// ---------- v8: real rigid-body articulated rocker-bogie physics + Engineering Panel ----------
function climbableRockBoostAt(x: number, z: number): number {
  const gx0 = Math.floor(x / GRID), gz0 = Math.floor(z / GRID);
  let boost = 0;
  for (let gx = gx0 - 1; gx <= gx0 + 1; gx++) for (let gz = gz0 - 1; gz <= gz0 + 1; gz++) {
    const a = gridMap.get(gkey(gx, gz)); if (!a) continue;
    for (let j = 0; j < a.length; j++) {
      const i = a[j];
      const rh = rockList[i * 4 + 3];
      if (rh <= 0.03 || rh > 0.28) continue; // small climbable rocks articulate the rocker-bogie
      const r = rockList[i * 4 + 2] * 0.5;
      const d = Math.hypot(rockList[i * 4] - x, rockList[i * 4 + 1] - z);
      if (d < r) {
        const b = rh * Math.cos((d / r) * Math.PI * 0.5);
        if (b > boost) boost = b;
      }
    }
  }
  return boost;
}

sim = new RockerBogieSim({
  heightAt,
  normalAt: terrainNormalAt,
  rockHeightBoost: climbableRockBoostAt,
  softnessAt: (x, z) => {
    // Crater rims / steep regolith are slightly looser/softer than flat compacted plateau
    const sl = slopeAt(x, z);
    return sl > 12 ? 0.85 : 1.0;
  },
}, spawn.x, spawn.z, 0);
roverVisuals.syncFromSim(sim);
latestTel = sim.getTelemetry();

// Wire up Engineering Simulation & Mitigation Panel DOM controls
{
  const slMass = document.getElementById('slMass') as HTMLInputElement;
  const slDepth = document.getElementById('slDepth') as HTMLInputElement;
  const valMass = document.getElementById('valMass')!;
  const valDepth = document.getElementById('valDepth')!;
  const selWidth = document.getElementById('selWidth') as HTMLSelectElement;
  const selGrouserH = document.getElementById('selGrouserH') as HTMLSelectElement;
  const selGrouserN = document.getElementById('selGrouserN') as HTMLSelectElement;
  const bTC = document.getElementById('bTC')!;
  const bWalk = document.getElementById('bWalk')!;

  const applyPayloadUI = () => {
    const m = Number(slMass.value);
    const d = Number(slDepth.value) / 100;
    sim.setPayload(m, d);
    const zpMm = Math.round((GEOM.payloadBay.maxCgZ - d * (GEOM.payloadBay.maxCgZ - GEOM.payloadBay.minCgZ)) * 1000);
    valMass.textContent = m.toFixed(0) + ' kg' + (m > 329 ? ' [>RATED]' : '');
    valDepth.textContent = Math.round(d * 100) + '% (' + zpMm + 'mm)';
  };
  slMass.oninput = applyPayloadUI;
  slDepth.oninput = applyPayloadUI;
  const setQuickPay = (kg: number) => { slMass.value = String(kg); applyPayloadUI(); };
  document.getElementById('bPay0')!.onclick = () => setQuickPay(0);
  document.getElementById('bPay329')!.onclick = () => setQuickPay(329);
  document.getElementById('bPay500')!.onclick = () => setQuickPay(500);

  document.querySelectorAll('#engPanel button[data-swerve]').forEach((el) => {
    (el as HTMLButtonElement).onclick = () => setSwerveMode((el as HTMLElement).dataset.swerve as SwerveMode);
  });

  const applyMitigUI = () => {
    sim.setMitigation({
      wheelWidthM: Number(selWidth.value),
      grouserHeightM: Number(selGrouserH.value),
      grouserCount: Number(selGrouserN.value),
    });
    roverVisuals.updateWheelGeometryIfChanged(sim.mitigation);
  };
  selWidth.onchange = applyMitigUI;
  selGrouserH.onchange = applyMitigUI;
  selGrouserN.onchange = applyMitigUI;

  bTC.onclick = () => {
    const next = !sim.mitigation.tractionControl;
    sim.setMitigation({ tractionControl: next });
    bTC.textContent = 'Traction Ctrl: ' + (next ? 'ON' : 'OFF');
    bTC.classList.toggle('on', next);
  };
  bWalk.onclick = () => {
    const next = !sim.mitigation.wheelWalking;
    sim.setMitigation({ wheelWalking: next });
    bWalk.textContent = 'Wheel-Walk: ' + (next ? 'ON' : 'OFF');
    bWalk.classList.toggle('on', next);
  };
}

function updateEngPanelStats(tel: RoverSimTelemetry) {
  const el = document.getElementById('engStats');
  if (!el || !engPanelOn) return;
  const mc = tel.massCg;
  const warnCls = (tel.anySlipWarning || tel.anySinkageWarning || mc.tipWarning) ? ' class="warn"' : '';
  el.innerHTML =
    `Curb: ${mc.curbMassKg.toFixed(3)} kg [v31 PROV] · Gross: <b>${mc.totalMassKg.toFixed(1)} kg</b><br/>` +
    (mc.overRated ? `<span class="warn">OVER RATED (&gt;329 kg PROV, wheel-load limit)</span><br/>` : `Rated: 329 kg [PROVISIONAL]<br/>`) +
    `CG: X=${(mc.cg.x * 1000).toFixed(1)}mm · Z=${(mc.cg.z * 1000).toFixed(0)}mm (tip-env <b>${(mc.cgTipEnvelopeZ * 1000).toFixed(1)}mm</b>)<br/>` +
    `Tip N/T: <b>${mc.tip.noseDeg.toFixed(1)}°/${mc.tip.tailDeg.toFixed(1)}°</b> · Side v31/wide: ${mc.tip.leftDeg.toFixed(1)}°/${mc.tip.sideWideDeg.toFixed(1)}°<br/>` +
    `Empty N/T: ${mc.emptyTip.noseDeg.toFixed(1)}°/${mc.emptyTip.tailDeg.toFixed(1)}° · 500kg: ${mc.loaded500Tip.noseDeg.toFixed(1)}°/${mc.loaded500Tip.tailDeg.toFixed(1)}°<br/>` +
    `Slope: ${tel.localSlopeDeg.toFixed(1)}° · Margin: <b${mc.tipWarning ? ' class="warn"' : ''}>+${mc.slopeMarginDeg.toFixed(1)}°</b> · MaxClimb: <b>${tel.slopeCap.maxClimbableSlopeDeg.toFixed(1)}°</b><br/>` +
    `<span${warnCls}>Peak Slip: ${tel.maxSlipPct.toFixed(0)}% · Peak Sink: ${tel.maxSinkageMm.toFixed(1)} mm</span><br/>` +
    `Rocker L/R: ${tel.rockerLDeg.toFixed(1)}°/${tel.rockerRDeg.toFixed(1)}° · Bogie: ${tel.bogieLDeg.toFixed(1)}°/${tel.bogieRDeg.toFixed(1)}°`;
}

// ---------- v9: Start/Goal pins (pure terrain: NO pre-planned route), short 5 m live local arc, Challenge Mode, AutoNav ----------
const autoNav = new AutonomousNavigator();
let lastAutoRes: NavOutput | null = null;
function collectStereoObstacles(cx: number, cz: number): WorldObstacleInput[] {
  const out: WorldObstacleInput[] = [];
  const R = 3, gx0 = Math.floor(cx / GRID), gz0 = Math.floor(cz / GRID);
  for (let gx = gx0 - R; gx <= gx0 + R; gx++) for (let gz = gz0 - R; gz <= gz0 + R; gz++) {
    const a = gridMap.get(gkey(gx, gz)); if (!a) continue;
    for (let j = 0; j < a.length; j++) {
      const i = a[j];
      out.push({ x: rockList[i * 4], z: rockList[i * 4 + 1], radiusM: rockList[i * 4 + 2] * 0.5, heightM: rockList[i * 4 + 3], tag: rockTags[i] ?? 'statistical' });
    }
  }
  for (const b of baseItems) {
    if (Math.hypot(b.x - cx, b.z - cz) < 35) out.push({ x: b.x, z: b.z, radiusM: b.r, heightM: b.h, tag: 'structure' });
  }
  return out;
}
let startPinPos: { x: number; z: number } | null = null;
let goalPinPos: { x: number; z: number } | null = null;

function makeBeaconPin(colorHex: number): THREE.Group {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.08, 0.08, 4.5, 10),
    new THREE.MeshBasicMaterial({ color: colorHex })
  );
  pole.position.y = 2.25;
  const head = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.55, 0),
    new THREE.MeshBasicMaterial({ color: colorHex })
  );
  head.position.y = 4.9;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.8, 1.15, 24),
    new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.08;
  g.add(pole, head, ring);
  g.visible = false;
  scene.add(g);
  return g;
}
const startPinMesh = makeBeaconPin(0x5dff9a);
const goalPinMesh = makeBeaconPin(0xffe45c);

// Short live local planner steering arc (~5 m ahead ONLY while AutoNav drives; never a full pre-planned route)
const localArcGeo = new THREE.BufferGeometry();
localArcGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(8 * 3), 3));
const localArcLine = new THREE.Line(localArcGeo, new THREE.LineBasicMaterial({ color: 0x5ceeff, linewidth: 2 }));
localArcLine.visible = false;
localArcLine.frustumCulled = false;
scene.add(localArcLine);

function updatePinMeshes() {
  if (startPinPos) {
    startPinMesh.position.set(startPinPos.x, heightAt(startPinPos.x, startPinPos.z), startPinPos.z);
    startPinMesh.visible = true;
  } else startPinMesh.visible = false;
  if (goalPinPos) {
    goalPinMesh.position.set(goalPinPos.x, heightAt(goalPinPos.x, goalPinPos.z), goalPinPos.z);
    goalPinMesh.visible = true;
  } else goalPinMesh.visible = false;
}

function setChallengeMode(on: boolean, seed = challengeSeed) {
  challengeOn = on;
  challengeSeed = seed;
  // Truncate previous challenge rocks from rockList/rockTags
  rockList.length = baseRockCount * 4;
  rockTags.length = baseRockCount;
  if (challengeRockMesh) {
    scene.remove(challengeRockMesh);
    challengeRockMesh.dispose();
    challengeRockMesh = null;
  }
  challengeCount = 0;
  challengeField = generateChallengeField(seed, rx, rz, 120, on);
  if (on) {
    qTerrain.heightModifier = (x, z) => challengeHeightDelta(challengeField, x, z);
    const b = challengeField.boulders;
    const mesh = new THREE.InstancedMesh(rockGeoSet[1], challengeRockMat, b.length);
    mesh.frustumCulled = false;
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3();
    for (let i = 0; i < b.length; i++) {
      const r = b[i];
      const sx = r.diameterM * 0.5;
      p.set(r.x, heightAt(r.x, r.z) + r.heightM * 0.25, r.z);
      e.set(0.12 * Math.sin(i), (i * 1.9) % (Math.PI * 2), 0.12 * Math.cos(i));
      q.setFromEuler(e);
      sc.set(sx, r.heightM, sx * 0.9);
      m.compose(p, q, sc);
      mesh.setMatrixAt(i, m);
      rockList.push(r.x, r.z, r.diameterM, r.heightM);
      rockTags.push('challenge');
    }
    mesh.count = b.length;
    challengeCount = b.length;
    mesh.castShadow = false;
  mesh.receiveShadow = true;
  challengeRockMesh = mesh;
    scene.add(mesh);
  } else {
    qTerrain.heightModifier = null;
  }
  qTerrain.rebuildActiveMeshes();
  rebuildRockGrid();
  rebuildHazardsAround(rx, rz);
  const b1 = document.getElementById('bChallenge')!;
  const b2 = document.getElementById('bChalToggle')!;
  const lbl = on ? 'Challenge: ON (#' + seed + ')' : 'Challenge: OFF';
  b1.textContent = lbl; b2.textContent = lbl;
  b1.classList.toggle('chalOn', on); b2.classList.toggle('chalOn', on);
  (document.getElementById('inSeed') as HTMLInputElement).value = String(seed);
  const elC = document.getElementById('lgChal'); if (elC) elC.textContent = String(challengeCount);
}

function updateNavLogUI(log: AutoNavRunLog | null) {
  const box = document.getElementById('navLogBox');
  if (!box) return;
  if (!log) {
    box.innerHTML = 'AutoNav: IDLE (manual drive)';
    return;
  }
  const stCol = log.status === 'SUCCESS' ? '#5dff9a' : log.status === 'RUNNING' ? '#5ceeff' : '#ff6b6b';
  box.innerHTML =
    '<b style="color:' + stCol + '">RUN: ' + log.status + '</b>' + (log.failReason ? ' (' + log.failReason + ')' : '') + '<br/>' +
    'Dist: ' + log.distanceM.toFixed(1) + 'm · Time: ' + log.elapsedS.toFixed(1) + 's<br/>' +
    'OVER: <b>' + log.overDecisions + '</b> · AROUND: <b>' + log.aroundDecisions + '</b> · STOP: <b>' + log.stopDecisions + '</b><br/>' +
    'Near-Miss: ' + log.nearMisses + ' · MaxSlip: ' + log.maxSlipPct.toFixed(0) + '% · TipExc: <b style="color:' + (log.tipMarginExceeded ? '#ff6b6b' : '#5dff9a') + '">' + (log.tipMarginExceeded ? 'YES' : 'NO') + '</b>';
}

function startAutonomousRun(sx: number, sz: number, gx: number, gz: number) {
  startPinPos = { x: sx, z: sz };
  goalPinPos = { x: gx, z: gz };
  qTerrain.updateLOD(sx, sz);
  const initYaw = Math.atan2(-(gx - sx), -(gz - sz));
  if (!sim.mitigation.tractionControl) {
    sim.setMitigation({ tractionControl: true });
    const btc = document.getElementById('bTC');
    if (btc) { btc.textContent = 'Traction Ctrl: ON'; btc.classList.add('on'); }
  }
  sim.resetPose(sx, sz, initYaw);
  latestTel = sim.getTelemetry();
  syncRoverGroupFromSim(latestTel);
  updatePinMeshes();
  autoNav.setStart(sx, sz);
  autoNav.setGoal(gx, gz);
  autoNav.startRun(challengeOn ? challengeSeed : null);
  lastAutoRes = null;
  updateNavLogUI(autoNav.log);
}

// Mesa Overview Map modal (click to place START and GOAL pins on the 64x64 km mesa)
{
  const modal = document.getElementById('mapModal')!;
  const cv = document.getElementById('mapCanvas') as HTMLCanvasElement;
  const ctx = cv.getContext('2d')!;
  const info = document.getElementById('mapInfo')!;
  const mapImg = new Image();
  let mapReady = false;
  mapImg.onload = () => { mapReady = true; drawMesaMap(); };
  fetch(import.meta.env.BASE_URL + 'mesa_overview.png').then(async (r) => {
    const buf = await r.arrayBuffer();
    const u8 = new Uint8Array(buf);
    // PNG magic is 0x89 0x50 0x4E 0x47; if ASCII base64 text (from GitHub text API), load as data URL
    if (u8[0] === 0x89 && u8[1] === 0x50) {
      mapImg.src = URL.createObjectURL(new Blob([buf], { type: 'image/png' }));
    } else {
      mapImg.src = 'data:image/png;base64,' + new TextDecoder().decode(u8).replace(/\s+/g, '');
    }
  }).catch(() => { mapImg.src = import.meta.env.BASE_URL + 'mesa_overview.png'; });

  const worldToPx = (wx: number, wz: number): [number, number] => {
    const u = (wx - qTerrain.rootMinX) / qTerrain.rootSize;
    const v = (wz - qTerrain.rootMinZ) / qTerrain.rootSize;
    return [u * cv.width, v * cv.height];
  };
  const pxToWorld = (px: number, py: number): [number, number] => {
    return [qTerrain.rootMinX + (px / cv.width) * qTerrain.rootSize, qTerrain.rootMinZ + (py / cv.height) * qTerrain.rootSize];
  };

  function drawMesaMap() {
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, cv.width, cv.height);
    if (mapReady) ctx.drawImage(mapImg, 0, 0, cv.width, cv.height);
    // Moon Base marker at (0, 0)
    const [bx, by] = worldToPx(0, 0);
    ctx.strokeStyle = '#5ceeff'; ctx.lineWidth = 2;
    ctx.strokeRect(bx - 5, by - 5, 10, 10);
    // Rover marker
    const [rxp, ryp] = worldToPx(rx, rz);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(rxp, ryp, 4, 0, Math.PI * 2); ctx.fill();
    // START & GOAL pins ONLY (never draw a pre-planned route line!)
    if (startPinPos) {
      const [sx, sy] = worldToPx(startPinPos.x, startPinPos.z);
      ctx.fillStyle = '#5dff9a';
      ctx.beginPath(); ctx.arc(sx, sy, 7, 0, Math.PI * 2); ctx.fill();
      ctx.font = 'bold 14px monospace'; ctx.fillText('START', sx + 9, sy + 5);
    }
    if (goalPinPos) {
      const [gx, gy] = worldToPx(goalPinPos.x, goalPinPos.z);
      ctx.fillStyle = '#ffe45c';
      ctx.beginPath(); ctx.arc(gx, gy, 7, 0, Math.PI * 2); ctx.fill();
      ctx.font = 'bold 14px monospace'; ctx.fillText('GOAL', gx + 9, gy + 5);
    }
    info.textContent =
      (startPinPos ? 'START (' + startPinPos.x.toFixed(0) + ', ' + startPinPos.z.toFixed(0) + ')m ' : 'START: — ') +
      (goalPinPos ? '· GOAL (' + goalPinPos.x.toFixed(0) + ', ' + goalPinPos.z.toFixed(0) + ')m' : '· GOAL: —');
  }
  (window as unknown as { __drawMesaMap?: () => void }).__drawMesaMap = drawMesaMap;

  let nextPin: 'start' | 'goal' = 'start';
  cv.onclick = (ev) => {
    const rect = cv.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / rect.width) * cv.width;
    const py = ((ev.clientY - rect.top) / rect.height) * cv.height;
    const [wx, wz] = pxToWorld(px, py);
    if (nextPin === 'start') { startPinPos = { x: wx, z: wz }; nextPin = 'goal'; }
    else { goalPinPos = { x: wx, z: wz }; nextPin = 'start'; }
    updatePinMeshes();
    drawMesaMap();
  };
  const toggleMap = () => {
    const show = modal.style.display !== 'block';
    modal.style.display = show ? 'block' : 'none';
    if (show) drawMesaMap();
  };
  document.getElementById('bMap')!.onclick = toggleMap;
  document.getElementById('bOpenMap2')!.onclick = toggleMap;
  document.getElementById('bCloseMap')!.onclick = () => { modal.style.display = 'none'; };
  document.getElementById('bPickNear')!.onclick = () => {
    startPinPos = { x: rx, z: rz };
    goalPinPos = { x: rx - Math.sin(heading) * 60, z: rz - Math.cos(heading) * 60 };
    updatePinMeshes(); drawMesaMap();
  };
  document.getElementById('bStartAuto')!.onclick = () => {
    if (!startPinPos) startPinPos = { x: rx, z: rz };
    if (!goalPinPos) goalPinPos = { x: startPinPos.x, z: startPinPos.z - 60 };
    startAutonomousRun(startPinPos.x, startPinPos.z, goalPinPos.x, goalPinPos.z);
    modal.style.display = 'none';
  };
  document.getElementById('bStopAuto')!.onclick = () => { autoNav.stopRun(); localArcLine.visible = false; updateNavLogUI(autoNav.log); };
  document.getElementById('bStopAuto2')!.onclick = () => { autoNav.stopRun(); localArcLine.visible = false; updateNavLogUI(autoNav.log); };
  document.getElementById('bQuickAuto')!.onclick = () => {
    startAutonomousRun(rx, rz, rx - Math.sin(heading) * 60, rz - Math.cos(heading) * 60);
  };
  document.getElementById('bClearPins')!.onclick = () => {
    startPinPos = null; goalPinPos = null; nextPin = 'start';
    autoNav.stopRun('CLEARED'); localArcLine.visible = false;
    updatePinMeshes(); drawMesaMap(); updateNavLogUI(null);
  };
  document.getElementById('bChallenge')!.onclick = () => setChallengeMode(!challengeOn, Number((document.getElementById('inSeed') as HTMLInputElement).value) || 42);
  document.getElementById('bChalToggle')!.onclick = () => setChallengeMode(!challengeOn, Number((document.getElementById('inSeed') as HTMLInputElement).value) || 42);
  (document.getElementById('inSeed') as HTMLInputElement).onchange = () => {
    if (challengeOn) setChallengeMode(true, Number((document.getElementById('inSeed') as HTMLInputElement).value) || 42);
  };
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === 'g') toggleMap();
    if (k === 'l') {
      const lg = document.getElementById('rockLegend')!;
      const next = lg.style.display === 'none';
      lg.style.display = next ? 'block' : 'none';
      document.getElementById('bLegend')!.classList.toggle('on', next);
    }
  });
  document.getElementById('bLegend')!.onclick = () => {
    const lg = document.getElementById('rockLegend')!;
    const next = lg.style.display === 'none';
    lg.style.display = next ? 'block' : 'none';
    document.getElementById('bLegend')!.classList.toggle('on', next);
  };
  const s1 = document.getElementById('lgOrbShad'); if (s1) s1.textContent = String(orbitalShadowCount);
  const s2 = document.getElementById('lgDtmUnv'); if (s2) s2.textContent = String(dtmUnverifiedCount);
  const s3 = document.getElementById('lgStat'); if (s3) s3.textContent = String(statisticalCount);
  const s4 = document.getElementById('lgChal'); if (s4) s4.textContent = String(challengeCount);
}

// ---------- loop ----------
let curSpeed = 0;
let cockpitVibY = 0;
let cockpitVibPitch = 0;
let cockpitVibRoll = 0;
let prevWheelLoadSum = 0;
let grouserVibPhase = 0;
const wheelSamples: WheelSample[] = Array.from({ length: 6 }, () => ({
  x: 0, y: 0, z: 0, headingRad: 0, speedMs: 0, slip: 0, inContact: false,
}));
const clock = new THREE.Clock();
let fpsAvg = 72;
const _eul = new THREE.Euler();
const _qChassis = new THREE.Quaternion();
reset();

function syncRoverGroupFromSim(tel: RoverSimTelemetry) {
  rx = tel.pos.x;
  rz = tel.pos.z;
  heading = tel.yawRad;
  curSpeed = tel.speedMps;
  _qChassis.set(tel.quat.x, tel.quat.y, tel.quat.z, tel.quat.w);
  _eul.setFromQuaternion(_qChassis, 'YXZ');
  chassisPitch = _eul.x;
  chassisRoll = -_eul.z;
  groundY = tel.pos.y - GEOM.rockerPivot.z;
  rover.position.set(rx, groundY, rz);
  rover.rotation.set(0, heading, 0);
  roverVisuals.syncFromSim(sim);
  hapkeUniforms.uCurvOrigin.value.set(rx, rz);
  updateShadowFrustum(rx, groundY, rz);
  updateNearRockShadows(rx, rz);
  qTerrain.updateLOD(rx, rz, false, renderer.xr.isPresenting);
  if (Math.hypot(rx - lastHazX, rz - lastHazZ) > 120) {
    lastHazX = rx; lastHazZ = rz;
    rebuildHazardsAround(rx, rz);
  }
}

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  fpsAvg += ((1 / Math.max(dt, 1e-3)) - fpsAvg) * 0.05;

  // Desktop + Quest 2 6-wheel swerve inputs
  let vxIn = 0, vyIn = 0, omegaIn = 0;
  if (keys.has('w') || keys.has('arrowup')) vxIn += 1;
  if (keys.has('s') || keys.has('arrowdown')) vxIn -= 1;
  if (keys.has('a')) vyIn += 1;
  if (keys.has('d')) vyIn -= 1;
  if (keys.has('q') || keys.has('arrowleft')) omegaIn += 1;
  if (keys.has('e') || keys.has('arrowright')) omegaIn -= 1;

  const xr = pollXR(dt);
  vxIn = THREE.MathUtils.clamp(vxIn + xr.vx, -1, 1);
  vyIn = THREE.MathUtils.clamp(vyIn + xr.vy, -1, 1);
  omegaIn = THREE.MathUtils.clamp(omegaIn + xr.omega, -1, 1);

  const maxSpd = SPEEDS[speedIdx];
  let vxCmd = vxIn * maxSpd;
  let vyCmd = vyIn * maxSpd;
  let omegaCmd = omegaIn * 0.9;

  // Manual input cancels AutoNav cleanly
  if (autoNav.active && (Math.abs(vxIn) > 0.1 || Math.abs(vyIn) > 0.1 || Math.abs(omegaIn) > 0.1)) {
    autoNav.stopRun('MANUAL OVERRIDE');
    localArcLine.visible = false;
    updateNavLogUI(autoNav.log);
  }
  if (autoNav.active) {
    const dets = senseLimelight4Stereo(rx, rz, heading, collectStereoObstacles(rx, rz));
    const res = autoNav.step(
      dt, rx, rz, heading, curSpeed,
      latestTel ? latestTel.maxSlipPct : 0,
      latestTel ? latestTel.massCg.slopeMarginDeg : 30,
      dets, slopeAt
    );
    lastAutoRes = res;
    vxCmd = res.vxCmd;
    vyCmd = res.vyCmd;
    omegaCmd = res.omegaCmd;
    if (res.localArcWorld.length >= 2) {
      const posAttr = localArcGeo.attributes.position as THREE.BufferAttribute;
      const nPts = Math.min(res.localArcWorld.length, posAttr.count);
      for (let i = 0; i < nPts; i++) {
        const pt = res.localArcWorld[i];
        posAttr.setXYZ(i, pt.x, heightAt(pt.x, pt.z) + 0.35, pt.z);
      }
      localArcGeo.setDrawRange(0, nPts);
      posAttr.needsUpdate = true;
      localArcLine.visible = true;
    } else {
      localArcLine.visible = false;
    }
    if (!autoNav.active) {
      localArcLine.visible = false;
      updateNavLogUI(autoNav.log);
    }
  }

  // Hazard-avoid integration
  if (avoidOn) {
    const dir = vxCmd < -0.02 ? -1 : 1;
    if (!avoidGoalSet) { avoidGoal = heading; avoidGoalSet = true; }
    if (Math.abs(omegaIn) > 0.1 || Math.abs(vyIn) > 0.1) avoidGoal = heading;
    avoidSteer = computeAvoid(omegaIn, dir, dt);
    if (avoidState === 'STOPPED') { vxCmd = 0; vyCmd = 0; omegaCmd = 0; }
    else if (avoidState === 'STEERING') { omegaCmd = avoidSteer * 0.85; avoidWasActive = true; }
    else if (avoidWasActive) {
      let err = avoidGoal - heading; err = Math.atan2(Math.sin(err), Math.cos(err));
      if (Math.abs(err) < 0.03) { avoidWasActive = false; }
      else { omegaCmd = THREE.MathUtils.clamp(err / 0.35, -1, 1) * 0.7; avoidState = 'RESUMING'; }
    }
  } else { avoidState = 'OFF'; avoidGoalSet = false; avoidWasActive = false; }

  // Check large rock (>0.31 m belly) & base structure collision ahead
  blocked = false; rockBlocked = false; avoidStopped = false; structBlocked = false;
  if (avoidOn && avoidState === 'STOPPED' && Math.hypot(vxIn, vyIn) > 0.05) {
    blocked = true; avoidStopped = true; vxCmd = 0; vyCmd = 0;
  }
  const prevX = sim.chassis.position.x, prevZ = sim.chassis.position.z;
  const tel = sim.step(dt, vxCmd, vyCmd, omegaCmd);
  latestTel = tel;

  // Enforce hard blocking against tall boulders (>BELLY) and Moon Base structures
  const hitRock = blockingRockAt(tel.pos.x, tel.pos.z, tel.yawRad, 0.0);
  const hitStruct = blockingStructureAt(tel.pos.x, tel.pos.z, tel.yawRad);
  if (hitRock >= 0 && rockPenetration(hitRock, tel.pos.x, tel.pos.z, tel.yawRad) > rockPenetration(hitRock, prevX, prevZ, tel.yawRad) + 1e-4) {
    rockBlocked = true; rockBlockSize = rockList[hitRock * 4 + 3]; blocked = true;
    sim.chassis.position.x = prevX; sim.chassis.position.z = prevZ;
    sim.chassis.velocity.x *= -0.15; sim.chassis.velocity.z *= -0.15;
  } else if (hitStruct >= 0 && structurePenetration(baseItems[qStruct.i], tel.pos.x, tel.pos.z, tel.yawRad) > structurePenetration(baseItems[qStruct.i], prevX, prevZ, tel.yawRad) + 1e-4) {
    structBlocked = true; structName = baseItems[qStruct.i].short; blocked = true;
    sim.chassis.position.x = prevX; sim.chassis.position.z = prevZ;
    sim.chassis.velocity.x *= -0.15; sim.chassis.velocity.z *= -0.15;
  } else {
    distance += Math.hypot(tel.pos.x - prevX, tel.pos.z - prevZ);
  }

  syncRoverGroupFromSim(tel);
  updateSolar(dt);
  updateBaseTrackers();

  // v11: Wheel tracks, vacuum ballistic dust, structure-borne spatial audio & subtle cockpit suspension vibration
  let loadSumN = 0;
  let groundedCount = 0;
  for (let i = 0; i < Math.min(tel.wheels.length, 6); i++) {
    const w = tel.wheels[i];
    const ws = wheelSamples[i];
    ws.x = w.worldPos.x;
    ws.y = w.worldPos.y;
    ws.z = w.worldPos.z;
    ws.headingRad = heading + w.steerRad;
    ws.speedMs = curSpeed;
    ws.slip = w.slipRatio;
    ws.inContact = w.grounded;
    loadSumN += w.normalLoadN;
    if (w.grounded) groundedCount++;
  }
  wheelEffects.update(wheelSamples, dt, heightAt, terrainNormalAt);
  lunarAudio.update(curSpeed, omegaCmd, loadSumN, groundedCount, dt);

  // Subtle suspension & grouser cockpit vibration (capped <= 3.5 mm / 0.28 deg for VR comfort)
  const spdAbs = Math.abs(curSpeed);
  const loadImpulse = Math.min(1, Math.abs(loadSumN - prevWheelLoadSum) / 420);
  prevWheelLoadSum = loadSumN;
  const grouserFreq = (GEOM.baseGrouserCount * spdAbs) / (2 * Math.PI * GEOM.wheelRadius);
  grouserVibPhase += grouserFreq * dt * Math.PI * 2;
  const vibAmp = spdAbs > 0.05 ? Math.min(0.0035, 0.0008 + spdAbs * 0.0007 + loadImpulse * 0.0018) : 0;
  const targetVibY = Math.sin(grouserVibPhase) * vibAmp;
  const targetVibP = Math.cos(grouserVibPhase * 0.7) * vibAmp * 0.9;
  const targetVibR = Math.sin(grouserVibPhase * 0.5 + 1.1) * vibAmp * 0.8;
  const vk = 1 - Math.exp(-dt * 18);
  cockpitVibY += (targetVibY - cockpitVibY) * vk;
  cockpitVibPitch += (targetVibP - cockpitVibPitch) * vk;
  cockpitVibRoll += (targetVibR - cockpitVibRoll) * vk;

  // VR comfort vignette (active during yaw turns or higher-speed cockpit/VR driving)
  vrComfort.update(omegaCmd, curSpeed, renderer.xr.isPresenting || viewIdx === 0, dt);

  if (renderer.xr.isPresenting) {
    headYaw.rotation.set(0, lookYaw, 0);
    camera.rotation.set(0, 0, 0);
  } else {
    headYaw.rotation.set(0, 0, 0);
    const vibScale = viewIdx === 0 ? 1.0 : 0.0;
    camera.rotation.set(lookPitch + cockpitVibPitch * vibScale, lookYaw, cockpitVibRoll * vibScale, 'YXZ');
    if (viewIdx === 0) cameraRig.position.y = 1.48 + cockpitVibY;
  }
  dash.visible = false;

  hudTimer += dt;
  if (hudTimer > 0.1) {
    hudTimer = 0;
    drawHUD(fpsAvg);
    updateEngPanelStats(tel);
    if (autoNav.active) updateNavLogUI(autoNav.log);
  }

  placeHud();
  renderer.render(scene, camera);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

document.getElementById('loading')!.style.display = 'none';
(window as unknown as { __mmvr: unknown }).__mmvr = {
  dbgLabels: () => labelPool.map((sp, i) => ({ scr: sp.position.clone().project(camera).toArray().map((v: number) => +v.toFixed(2)), i, v: sp.visible, t: labelLast[i], op: (sp.material as THREE.SpriteMaterial).opacity, sx: +sp.scale.x.toFixed(1), sy: +sp.scale.y.toFixed(2), p: sp.position.toArray().map((v) => +v.toFixed(1)) })),
  setPose: (x: number, z: number, h: number) => {
    sim.resetPose(x, z, h);
    latestTel = sim.getTelemetry();
    syncRoverGroupFromSim(latestTel);
    drawHUD(fpsAvg);
    updateEngPanelStats(latestTel);
  },
  setView: (idx: number) => { viewIdx = idx % VIEWS.length; applyView(); },
  setLook: (yaw: number, pitch: number) => { lookYaw = yaw; lookPitch = pitch; },
  setPayload: (kg: number, depth: number) => {
    sim.setPayload(kg, depth);
    (document.getElementById('slMass') as HTMLInputElement).value = String(kg);
    (document.getElementById('slDepth') as HTMLInputElement).value = String(Math.round(depth * 100));
    document.getElementById('valMass')!.textContent = kg.toFixed(0) + ' kg';
    document.getElementById('valDepth')!.textContent = Math.round(depth * 100) + '%';
    latestTel = sim.getTelemetry();
    syncRoverGroupFromSim(latestTel);
    drawHUD(fpsAvg);
    updateEngPanelStats(latestTel);
  },
  setMitigation: (patch: Partial<MitigationConfig>) => {
    sim.setMitigation(patch);
    roverVisuals.updateWheelGeometryIfChanged(sim.mitigation);
    if (patch.wheelWidthM !== undefined) (document.getElementById('selWidth') as HTMLSelectElement).value = String(patch.wheelWidthM);
    if (patch.grouserHeightM !== undefined) (document.getElementById('selGrouserH') as HTMLSelectElement).value = String(patch.grouserHeightM);
    if (patch.grouserCount !== undefined) (document.getElementById('selGrouserN') as HTMLSelectElement).value = String(patch.grouserCount);
    if (patch.tractionControl !== undefined) {
      const b = document.getElementById('bTC')!;
      b.textContent = 'Traction Ctrl: ' + (patch.tractionControl ? 'ON' : 'OFF');
      b.classList.toggle('on', patch.tractionControl);
    }
    if (patch.wheelWalking !== undefined) {
      const b = document.getElementById('bWalk')!;
      b.textContent = 'Wheel-Walk: ' + (patch.wheelWalking ? 'ON' : 'OFF');
      b.classList.toggle('on', patch.wheelWalking);
    }
    latestTel = sim.getTelemetry();
    drawHUD(fpsAvg);
    updateEngPanelStats(latestTel);
  },
  setSwerveMode: (mode: SwerveMode) => { setSwerveMode(mode); latestTel = sim.getTelemetry(); drawHUD(fpsAvg); },
  setHudMode: (m: number) => { hudMode = m % 3; hudPanel.visible = hudMode !== 2; drawHUD(fpsAvg); },
  driveStep: (vx: number, vy: number, omega: number, frames: number) => {
    for (let i = 0; i < frames; i++) latestTel = sim.step(1 / 60, vx, vy, omega);
    if (latestTel) {
      syncRoverGroupFromSim(latestTel);
      drawHUD(fpsAvg);
      updateEngPanelStats(latestTel);
    }
    return latestTel;
  },
  rocks: () => rockList.slice(),
  setChallenge: (on: boolean, seed = 42) => { setChallengeMode(on, seed); drawHUD(fpsAvg); },
  setStartGoal: (sx: number, sz: number, gx: number, gz: number) => {
    startPinPos = { x: sx, z: sz }; goalPinPos = { x: gx, z: gz };
    updatePinMeshes();
    (window as unknown as { __drawMesaMap?: () => void }).__drawMesaMap?.();
  },
  startAutoNav: (sx: number, sz: number, gx: number, gz: number) => {
    startAutonomousRun(sx, sz, gx, gz);
    drawHUD(fpsAvg);
  },
  stepAutoNav: (frames: number) => {
    for (let i = 0; i < frames && autoNav.active; i++) {
      const dets = senseLimelight4Stereo(rx, rz, heading, collectStereoObstacles(rx, rz));
      const res = autoNav.step(
        1 / 60, rx, rz, heading, curSpeed,
        latestTel ? latestTel.maxSlipPct : 0,
        latestTel ? latestTel.massCg.slopeMarginDeg : 30,
        dets, slopeAt
      );
      lastAutoRes = res;
      latestTel = sim.step(1 / 60, res.vxCmd, res.vyCmd, res.omegaCmd);
      syncRoverGroupFromSim(latestTel);
      for (let wi = 0; wi < Math.min(latestTel.wheels.length, 6); wi++) {
        const w = latestTel.wheels[wi], ws = wheelSamples[wi];
        ws.x = w.worldPos.x; ws.y = w.worldPos.y; ws.z = w.worldPos.z;
        ws.headingRad = heading + w.steerRad; ws.speedMs = curSpeed; ws.slip = w.slipRatio; ws.inContact = w.grounded;
      }
      wheelEffects.update(wheelSamples, 1 / 60, heightAt, terrainNormalAt);
      if (res.localArcWorld.length >= 2) {
        const posAttr = localArcGeo.attributes.position as THREE.BufferAttribute;
        const nPts = Math.min(res.localArcWorld.length, posAttr.count);
        for (let k = 0; k < nPts; k++) posAttr.setXYZ(k, res.localArcWorld[k].x, heightAt(res.localArcWorld[k].x, res.localArcWorld[k].z) + 0.35, res.localArcWorld[k].z);
        localArcGeo.setDrawRange(0, nPts); posAttr.needsUpdate = true; localArcLine.visible = true;
      }
    }
    drawHUD(fpsAvg);
    if (latestTel) updateEngPanelStats(latestTel);
    updateNavLogUI(autoNav.log);
    return { lastAutoRes, log: autoNav.log };
  },
  stopAutoNav: () => { autoNav.stopRun(); localArcLine.visible = false; updateNavLogUI(autoNav.log); drawHUD(fpsAvg); },
  openMap: (on: boolean) => {
    const modal = document.getElementById('mapModal')!;
    modal.style.display = on ? 'block' : 'none';
    if (on) (window as unknown as { __drawMesaMap?: () => void }).__drawMesaMap?.();
  },
  getRunLog: () => autoNav.log,
  state: () => ({
    rx, rz, heading, curSpeed, blocked, slope: slopeAt(rx, rz), overlayOn, viewIdx, speedIdx, fps: fpsAvg,
    hudMode, glbRoverLoaded, solarAzDeg, solarElDeg, solarCosLoss, solarClamped, avoidOn, avoidState,
    rockBlocked, calls: renderer.info.render.calls, tris: renderer.info.render.triangles,
    tel: latestTel, mitigation: sim.mitigation,
    activeTiles: qTerrain.getActiveTileCount(),
    terrainSource: qTerrain.sourceAt(rx, rz),
    rockCounts: { orbitalShadow: orbitalShadowCount, dtmUnverified: dtmUnverifiedCount, statistical: statisticalCount, challenge: challengeCount },
    challengeOn, challengeSeed,
    autoNavActive: autoNav.active, lastAutoRes, runLog: autoNav.log,
    v11: {
      epochUtc: skyState.isoUtc,
      sunAzDeg: skyState.sunAzDeg,
      sunElDeg: skyState.sunElDeg,
      earthAzDeg: skyState.earthAzDeg,
      earthElDeg: skyState.earthElDeg,
      earthAngDiamDeg: skyState.earthAngDiamDeg,
      earthSunlitFrac: skyState.earthSunlitFrac,
      shadowMapEnabled: renderer.shadowMap.enabled,
      xrFoveationActive,
      xrFoveationLevel,
      audioMuted: lunarAudio.isMuted,
      vignetteOn: vrComfort.enabled,
    },
  }),
  setLunarEpoch: (isoOrMs: string | number) => {
    const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
    if (!Number.isNaN(ms)) applyLunarEpoch(ms);
    drawHUD(fpsAvg);
    return skyState;
  },
  setLiveUtc: () => { applyLunarEpoch(Date.now()); drawHUD(fpsAvg); return skyState; },
  toggleAudio,
  toggleVignette,
};
