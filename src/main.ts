import * as THREE from 'three';
import { VRButton } from 'three/examples/jsm/webxr/VRButton.js';

// ---------- terrain data ----------
interface TerrainFile {
  meta: {
    grid: { rows: number; cols: number; cell_m: number };
    center: { lat_deg: number; lon_deg: number };
    elevation_m_moon_me: { min: number; max: number; median: number };
  };
  elev_m: number[];
  slope_deg: number[];
}

const NOGO = 15;
const CAUTION = 12;
const SPEEDS = [0.5, 1.5, 4.0];
const VIEWS = ['Cockpit', '2.2 m Mast Cam', 'Chase Cam'] as const;

const data: TerrainFile = await (await fetch(import.meta.env.BASE_URL + 'terrain.json')).json();
const ROWS = data.meta.grid.rows, COLS = data.meta.grid.cols, CELL = data.meta.grid.cell_m;
const E0 = data.meta.elevation_m_moon_me.median;
const HALF_X = ((COLS - 1) * CELL) / 2, HALF_Z = ((ROWS - 1) * CELL) / 2;
const elev = Float32Array.from(data.elev_m);
const slope = Float32Array.from(data.slope_deg);

// world: +x east, -z north. row 0 = north edge.
function heightAt(x: number, z: number): number {
  const fc = THREE.MathUtils.clamp((x + HALF_X) / CELL, 0, COLS - 1.0001);
  const fr = THREE.MathUtils.clamp((z + HALF_Z) / CELL, 0, ROWS - 1.0001);
  const c0 = Math.floor(fc), r0 = Math.floor(fr), tx = fc - c0, tz = fr - r0;
  const h00 = elev[r0 * COLS + c0], h10 = elev[r0 * COLS + c0 + 1];
  const h01 = elev[(r0 + 1) * COLS + c0], h11 = elev[(r0 + 1) * COLS + c0 + 1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz - E0;
}
function slopeAt(x: number, z: number): number {
  const c = Math.round(THREE.MathUtils.clamp((x + HALF_X) / CELL, 0, COLS - 1));
  const r = Math.round(THREE.MathUtils.clamp((z + HALF_Z) / CELL, 0, ROWS - 1));
  return slope[r * COLS + c];
}
const inBounds = (x: number, z: number, m = 3) => Math.abs(x) <= HALF_X - m && Math.abs(z) <= HALF_Z - m;

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 6000);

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

function cr(p0: number, p1: number, p2: number, p3: number, t: number) {
  return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
}
function demBicubic(fc: number, fr: number) {
  const c1 = Math.floor(fc), r1 = Math.floor(fr), tx = fc - c1, ty = fr - r1;
  const E = (r: number, c: number) => elev[THREE.MathUtils.clamp(r, 0, ROWS - 1) * COLS + THREE.MathUtils.clamp(c, 0, COLS - 1)];
  const rows: number[] = [];
  for (let j = -1; j <= 2; j++) rows.push(cr(E(r1 + j, c1 - 1), E(r1 + j, c1), E(r1 + j, c1 + 1), E(r1 + j, c1 + 2), tx));
  return cr(rows[0], rows[1], rows[2], rows[3], ty);
}
function slopeBilinear(fc: number, fr: number) {
  const c0 = Math.floor(fc), r0 = Math.floor(fr), tx = fc - c0, ty = fr - r0;
  const S = (r: number, c: number) => slope[THREE.MathUtils.clamp(r, 0, ROWS - 1) * COLS + THREE.MathUtils.clamp(c, 0, COLS - 1)];
  return (S(r0, c0) * (1 - tx) + S(r0, c0 + 1) * tx) * (1 - ty) + (S(r0 + 1, c0) * (1 - tx) + S(r0 + 1, c0 + 1) * tx) * ty;
}

const DENSE = 256;
const geo = new THREE.PlaneGeometry((COLS - 1) * CELL, (ROWS - 1) * CELL, DENSE - 1, DENSE - 1);
geo.rotateX(-Math.PI / 2);
const vslope = new Float32Array(DENSE * DENSE);
{
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const fc = ((pos.getX(i) + HALF_X) / CELL), fr = ((pos.getZ(i) + HALF_Z) / CELL);
    pos.setY(i, demBicubic(fc, fr) - E0);
    vslope[i] = slopeBilinear(fc, fr);
  }
  geo.computeVertexNormals();
}
const baseColors = new Float32Array(geo.attributes.position.count * 3);
{
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < nrm.count; i++) {
    const s = vslope[i] / 25;
    const v = 0.86 + 0.14 * Math.min(1, s) + 0.04 * nrm.getY(i);
    baseColors[i * 3] = v; baseColors[i * 3 + 1] = v * 0.99; baseColors[i * 3 + 2] = v * 0.96;
  }
}
geo.setAttribute('color', new THREE.BufferAttribute(baseColors.slice(), 3));
const regolith = makeRegolithSet();
const terrainMat = new THREE.MeshStandardMaterial({
  map: regolith.map, normalMap: regolith.normalMap, roughnessMap: regolith.roughnessMap,
  normalScale: new THREE.Vector2(0.06, 0.06), vertexColors: true, roughness: 1.0, metalness: 0.0,
});
const terrain = new THREE.Mesh(geo, terrainMat);
terrainMat.side = THREE.DoubleSide;
terrain.frustumCulled = false;
scene.add(terrain);

// skirt so edges don't show void
{
  const skirtMat = new THREE.MeshStandardMaterial({ color: 0x6f6c66, roughness: 1 });
  const mk = (ax: 'x' | 'z', sign: number) => {
    const n = ax === 'x' ? ROWS : COLS;
    const g = new THREE.BufferGeometry();
    const p: number[] = [], idx: number[] = [];
    for (let i = 0; i < n; i++) {
      const r = ax === 'x' ? i : sign > 0 ? ROWS - 1 : 0;
      const c = ax === 'x' ? (sign > 0 ? COLS - 1 : 0) : i;
      const x = -HALF_X + c * CELL, z = -HALF_Z + r * CELL, y = elev[r * COLS + c] - E0;
      p.push(x, y, z, x, y - 25, z);
      if (i < n - 1) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, skirtMat); m.material.side = THREE.DoubleSide; scene.add(m);
  };
  mk('x', 1); mk('x', -1); mk('z', 1); mk('z', -1);
}

let overlayOn = false;
function applyOverlay() {
  const col = geo.attributes.color as THREE.BufferAttribute;
  for (let i = 0; i < col.count; i++) {
    let r = baseColors[i * 3], g = baseColors[i * 3 + 1], b = baseColors[i * 3 + 2];
    if (overlayOn) {
      const s = vslope[i];
      if (s > NOGO) { r = r * 0.35 + 0.85; g = g * 0.3 + 0.05; b = b * 0.3 + 0.05; }
      else if (s > CAUTION) { r = r * 0.45 + 0.6; g = g * 0.45 + 0.42; b = b * 0.4; }
      else { r = r * 0.55; g = g * 0.55 + 0.38; b = b * 0.55 + 0.05; }
    }
    col.setXYZ(i, r, g, b);
  }
  col.needsUpdate = true;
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
{
  let seed = 777;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const rockMat = new THREE.MeshStandardMaterial({ map: makeRockTexture(), vertexColors: true, roughness: 0.95, metalness: 0.0, color: 0xffffff });
  const variants = [makeLunarRock(11, 3, 1.0, 2), makeLunarRock(23, 3, 0.8, 3), makeLunarRock(37, 3, 1.2, 1), makeLunarRock(51, 2, 0.9, 2)];
  const counts = [120, 110, 100, 260];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  variants.forEach((g, vi) => {
    const cobble = vi === 3;
    const mesh = new THREE.InstancedMesh(g, rockMat, counts[vi]);
    let n = 0, tries = 0;
    while (n < counts[vi] && tries < 20000) {
      tries++;
      let x: number, z: number;
      if (cobble && rnd() < 0.55) {
        const a = rnd() * Math.PI * 2, d = 3 + Math.sqrt(rnd()) * 40;
        x = Math.cos(a) * d; z = Math.sin(a) * d;
      } else { x = (rnd() * 2 - 1) * (HALF_X - 2); z = (rnd() * 2 - 1) * (HALF_Z - 2); }
      if (Math.hypot(x, z) < (cobble ? 2.5 : 6)) continue;
      const s = cobble ? 0.06 + Math.pow(rnd(), 2) * 0.16 : 0.28 + Math.pow(rnd(), 2.2) * 0.95;
      const sy = s * (0.65 + rnd() * 0.35);
      p.set(x, heightAt(x, z) + sy * 0.22, z); // sunk ~25% (geometry half-height ~0.75)
      e.set((rnd() - 0.5) * 0.5, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.5); q.setFromEuler(e);
      sc.set(s * (0.85 + rnd() * 0.4), sy, s * (0.85 + rnd() * 0.4));
      m.compose(p, q, sc); mesh.setMatrixAt(n++, m);
    }
    mesh.count = n;
    scene.add(mesh);
  });
}

// ---------- sky: stars, sun, earth ----------
{
  let seed = 42;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pts: number[] = [];
  for (let i = 0; i < 1400; i++) {
    const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, rr = Math.sqrt(1 - u * u), R = 3000;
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
// South Pole sun ~2 deg elevation, placed toward the north so long shadows fall toward the viewer side
const sunAz = THREE.MathUtils.degToRad(8), sunEl = THREE.MathUtils.degToRad(2.2); // toward north, where the horizon dips below 0 deg
const sunDir = new THREE.Vector3(Math.sin(sunAz) * Math.cos(sunEl), Math.sin(sunEl), -Math.cos(sunAz) * Math.cos(sunEl));
{
  const sun = new THREE.Sprite(new THREE.SpriteMaterial({
    map: discTexture((ctx, S) => {
      const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
      g.addColorStop(0, 'rgba(255,255,250,1)'); g.addColorStop(0.18, 'rgba(255,250,230,1)');
      g.addColorStop(0.3, 'rgba(255,240,200,0.35)'); g.addColorStop(1, 'rgba(255,240,200,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    }), depthWrite: false,
  }));
  sun.position.copy(sunDir).multiplyScalar(2800);
  sun.scale.setScalar(260);
  scene.add(sun);
}
{
  // Earth low above the horizon, roughly opposite the sun
  const earthDir = new THREE.Vector3(Math.sin(sunAz - 0.75), Math.sin(THREE.MathUtils.degToRad(6)), -Math.cos(sunAz - 0.75)).normalize();
  const earth = new THREE.Sprite(new THREE.SpriteMaterial({
    map: discTexture((ctx, S) => {
      const c = S / 2, R = S * 0.42;
      ctx.save(); ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2); ctx.clip();
      const g = ctx.createRadialGradient(c - R * 0.3, c - R * 0.3, R * 0.1, c, c, R);
      g.addColorStop(0, '#6fb3ff'); g.addColorStop(0.7, '#1f5fc4'); g.addColorStop(1, '#0b2a66');
      ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
      ctx.fillStyle = 'rgba(235,240,255,0.85)';
      const blob = (x: number, y: number, rx: number, ry: number, rot: number) => { ctx.beginPath(); ctx.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); ctx.fill(); };
      blob(c - 30, c - 20, 34, 14, 0.4); blob(c + 25, c + 10, 26, 10, -0.6); blob(c - 5, c + 40, 30, 8, 0.1); blob(c + 40, c - 45, 18, 7, 0.3);
      ctx.fillStyle = 'rgba(120,200,120,0.55)';
      blob(c - 40, c + 25, 22, 16, 0.2); blob(c + 30, c - 15, 18, 22, -0.3); blob(c + 5, c + 5, 12, 18, 0.5);
      ctx.restore();
      const rim = ctx.createRadialGradient(c, c, R * 0.9, c, c, R * 1.15);
      rim.addColorStop(0, 'rgba(120,180,255,0.35)'); rim.addColorStop(1, 'rgba(120,180,255,0)');
      ctx.fillStyle = rim; ctx.fillRect(0, 0, S, S);
    }), depthWrite: false,
  }));
  earth.position.copy(earthDir).multiplyScalar(2800);
  earth.scale.setScalar(150);
  scene.add(earth);
}

const sunLight = new THREE.DirectionalLight(0xfff6e6, 3.2);
sunLight.position.copy(sunDir).multiplyScalar(400);
scene.add(sunLight);
scene.add(new THREE.HemisphereLight(0x3a4258, 0x4a4640, 0.9));
scene.add(new THREE.AmbientLight(0x505050, 0.6));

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
let viewIdx = 0;
let lookYaw = 0, lookPitch = -0.12;
function applyView() {
  if (viewIdx === 0) { cameraRig.position.set(0, 1.25, 0.55); }        // cockpit: behind/above hood
  else if (viewIdx === 1) { cameraRig.position.set(0, 2.2, -0.1); }    // mast
  else { cameraRig.position.set(0, 2.0, 4.5); }                        // chase
  document.getElementById('bView')!.textContent = 'View: ' + VIEWS[viewIdx];
}
applyView();

// cockpit dash + HUD (children of rig so they follow the view)
const dash = new THREE.Group();
cameraRig.add(dash);
const hudCanvas = document.createElement('canvas');
hudCanvas.width = 1024; hudCanvas.height = 512;
const hudCtx = hudCanvas.getContext('2d')!;
const hudTex = new THREE.CanvasTexture(hudCanvas);
hudTex.colorSpace = THREE.SRGBColorSpace;
hudTex.anisotropy = 4;
const hudPanel = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 0.95), new THREE.MeshBasicMaterial({ map: hudTex, transparent: true, depthWrite: false, depthTest: false }));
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
    const target = viewIdx === 0 ? 1.35 : viewIdx === 1 ? 2.2 : 2.0;
    const baseY = viewIdx === 0 ? 0.55 : viewIdx === 1 ? -0.1 : 4.5;
    cameraRig.position.set(0, target - localHeadY, baseY); // absolute, non-accumulating
    hudPanel.position.set(0, localHeadY + 0.38, -2.6);
    hudPanel.rotation.set(-0.14, 0, 0);
  } else {
    hudPanel.position.set(0, 0.5, -2.8);
    hudPanel.rotation.set(-0.1, 0, 0);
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

function reset() {
  rx = spawn.x; rz = spawn.z; heading = 0; distance = 0; lookYaw = 0; lookPitch = -0.12; blocked = false;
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
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));

let dragging = false, lastX = 0, lastY = 0;
renderer.domElement.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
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
renderer.xr.addEventListener('sessionstart', () => { styleVR(); document.getElementById('ui')!.style.display = 'none'; });
renderer.xr.addEventListener('sessionend', () => { applyView(); styleVR(); document.getElementById('ui')!.style.display = 'flex'; });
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
function pollXR(dt: number): { throttle: number; steer: number } {
  let throttle = 0, steer = 0;
  const session = renderer.xr.getSession();
  if (!session) return { throttle, steer };
  const pads: { id: XRHandedness; gp: Gamepad }[] = [];
  for (const src of session.inputSources) if (src.gamepad) pads.push({ id: src.handedness, gp: src.gamepad });
  const hasLeft = pads.some((p) => p.id === 'left');
  const hands = pads.map((p) => p.id === 'left' ? 'L' : p.id === 'right' ? 'R' : '?');
  ctrlInfo = pads.length === 0 ? 'CTRL: NONE' : 'CTRL: ' + hands.join('+');
  rawT = 0; rawS = 0;
  for (const { id, gp } of pads) {
    if (id !== 'right' || !hasLeft) { const [ax, ay] = stickAxes(gp); rawS = -ax; rawT = -ay; }
    const [sx, sy] = stickAxes(gp);
    const x = dz(sx), y = dz(sy);
    const drives = id !== 'right' || !hasLeft;
    if (drives) { throttle += -y; steer += -x; }
    if (id === 'right' && hasLeft) {
      if (snapCooldown > 0) snapCooldown -= dt;
      if (Math.abs(x) > 0.7 && snapCooldown <= 0) { lookYaw -= Math.sign(x) * THREE.MathUtils.degToRad(30); snapCooldown = 0.35; }
      if (Math.abs(x) < 0.3) snapCooldown = 0;
      lookPitch = THREE.MathUtils.clamp(lookPitch - y * dt * 1.2, -1.2, 1.0);
    }
    const b = gp.buttons;
    const trig = !!b[0]?.pressed;
    const squeeze = !!b[1]?.pressed;
    const bA = !!b[4]?.pressed;
    const bB = !!b[5]?.pressed;
    if (edge(id + 't', 0, trig) || edge(id, 4, bA)) toggleOverlay();
    if (edge(id, 5, bB)) cycleSpeed();
    if (edge(id + 's', 1, squeeze)) cycleView();
  }
  return { throttle: THREE.MathUtils.clamp(throttle, -1, 1), steer: THREE.MathUtils.clamp(steer, -1, 1) };
}

// ---------- HUD ----------
let hudTimer = 0;
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
let turnState = 0;
function drawHUD(fps: number) {
  const ctx = hudCtx, W = hudCanvas.width, H = hudCanvas.height;
  const s = slopeAt(rx, rz);
  const status = s > NOGO ? 'NO-GO' : s > CAUTION ? 'CAUTION' : 'GO';
  const col = s > NOGO ? '#ff4a4a' : s > CAUTION ? '#ffc040' : '#3dff78';
  const hdg = ((THREE.MathUtils.radToDeg(-heading) % 360) + 360) % 360;
  const card = COMPASS[Math.round(hdg / 22.5) % 16];
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(4, 12, 28, 0.42)';
  ctx.beginPath(); ctx.roundRect(4, 4, W - 8, H - 8, 22); ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(80, 220, 255, 0.9)';
  ctx.shadowColor = 'rgba(60, 200, 255, 0.8)'; ctx.shadowBlur = 10;
  ctx.stroke();
  ctx.shadowBlur = 0;

  const tapeTop = 14, tapeH = 92, cx = W / 2, pxPerDeg = 5.2;
  ctx.save();
  ctx.beginPath(); ctx.rect(20, tapeTop, W - 40, tapeH); ctx.clip();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const base = Math.round(hdg / 5) * 5;
  for (let d = -110; d <= 110; d += 5) {
    const raw = base + d;
    const deg = ((raw % 360) + 360) % 360;
    const x = cx + (raw - hdg) * pxPerDeg;
    if (x < 10 || x > W - 10) continue;
    const major = deg % 45 === 0, mid = deg % 15 === 0;
    ctx.strokeStyle = 'rgba(140, 230, 255, 0.95)'; ctx.lineWidth = major ? 3 : 2;
    ctx.beginPath(); ctx.moveTo(x, tapeTop + tapeH - 6); ctx.lineTo(x, tapeTop + tapeH - (major ? 30 : mid ? 22 : 14)); ctx.stroke();
    if (major) { ctx.fillStyle = '#ffffff'; ctx.font = 'bold 34px system-ui, sans-serif'; ctx.fillText(COMPASS[(deg / 22.5) % 16], x, tapeTop + 26); }
    else if (mid) { ctx.fillStyle = '#bfefff'; ctx.font = '22px system-ui, sans-serif'; ctx.fillText(String(deg), x, tapeTop + 28); }
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(80, 220, 255, 0.6)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(20, tapeTop + tapeH); ctx.lineTo(W - 20, tapeTop + tapeH); ctx.stroke();
  ctx.fillStyle = '#ffe45c';
  ctx.beginPath(); ctx.moveTo(cx, tapeTop + tapeH - 2); ctx.lineTo(cx - 14, tapeTop + tapeH + 18); ctx.lineTo(cx + 14, tapeTop + tapeH + 18); ctx.closePath(); ctx.fill();
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.font = 'bold 34px system-ui, sans-serif'; ctx.fillStyle = '#ffe45c';
  ctx.fillText(hdg.toFixed(0).padStart(3, '0') + '° ' + card, cx, tapeTop + tapeH + 20);

  let banner: string, bcol = '#ffffff';
  const spd = Math.abs(curSpeed);
  if (blocked) { banner = 'HOLD — NO-GO SLOPE AHEAD'; bcol = '#ff4a4a'; }
  else if (spd < 0.03 && Math.abs(turnState) > 0.2) banner = turnState > 0 ? 'TURNING LEFT' : 'TURNING RIGHT';
  else if (spd < 0.03) { banner = 'STOPPED · READY'; bcol = '#bfefff'; }
  else if (curSpeed < 0) banner = 'REVERSING · ' + spd.toFixed(1) + ' m/s · HDG ' + card;
  else banner = 'DRIVING ' + card + ' (' + hdg.toFixed(0).padStart(3, '0') + '°) · ' + spd.toFixed(1) + ' m/s';
  if (!blocked && spd >= 0.03 && Math.abs(turnState) > 0.2) banner += turnState > 0 ? ' · TURNING LEFT' : ' · TURNING RIGHT';
  ctx.font = 'bold 44px system-ui, sans-serif'; ctx.fillStyle = bcol;
  ctx.shadowColor = 'rgba(0,0,0,0.9)'; ctx.shadowBlur = 6;
  ctx.fillText(banner, cx, 166);

  ctx.textAlign = 'left';
  const stats: [string, string, string][] = [
    ['STATUS', status + (s > NOGO ? ' >15°' : s > CAUTION ? ' 12–15°' : ' ≤15°'), col],
    ['SLOPE', s.toFixed(1) + '°', '#ffffff'],
    ['PITCH / ROLL', THREE.MathUtils.radToDeg(chassisPitch).toFixed(1) + '° / ' + THREE.MathUtils.radToDeg(chassisRoll).toFixed(1) + '°', '#ffffff'],
    ['ELEVATION', (heightAt(rx, rz) + E0).toFixed(1) + ' m', '#ffffff'],
    ['FROM TOUCHDOWN', Math.hypot(rx - spawn.x, rz - spawn.z).toFixed(1) + ' m', '#ffffff'],
    ['SPEED LIMIT', SPEEDS[speedIdx].toFixed(1) + ' m/s', '#ffffff'],
  ];
  stats.forEach(([k, v, c], i) => {
    const colX = 40 + (i % 3) * 330, y = 240 + Math.floor(i / 3) * 100;
    ctx.font = '24px system-ui, sans-serif'; ctx.fillStyle = '#8fe6ff'; ctx.fillText(k, colX, y);
    ctx.font = 'bold 40px system-ui, sans-serif'; ctx.fillStyle = c; ctx.fillText(v, colX, y + 30);
  });
  ctx.font = '22px system-ui, sans-serif'; ctx.fillStyle = '#bfefff';
  ctx.font = '20px system-ui, sans-serif'; ctx.fillText('L-stick drive · R-stick look · Trigger/A overlay · B/Y speed · Grip view', 40, H - 42);
  ctx.textAlign = 'right'; ctx.font = 'bold 26px system-ui, sans-serif'; ctx.fillStyle = '#ffe45c';
  ctx.fillText(ctrlInfo + '  T:' + rawT.toFixed(1) + ' S:' + rawS.toFixed(1), W - 40, H - 44); ctx.textAlign = 'left';
  ctx.font = 'bold 30px system-ui, sans-serif'; ctx.fillStyle = '#ffe45c';
  ctx.fillText('v4 · ' + (overlayOn ? 'OVERLAY ON' : 'OVERLAY OFF'), W - 250, 118);
  ctx.shadowBlur = 0;
  void fps;
  hudTex.needsUpdate = true;
}

// ---------- loop ----------
let curSpeed = 0;
const clock = new THREE.Clock();
let fpsAvg = 72;
conform(1);
reset();

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  fpsAvg += ((1 / Math.max(dt, 1e-3)) - fpsAvg) * 0.05;

  // keyboard
  let throttle = 0, steer = 0;
  if (keys.has('w') || keys.has('arrowup')) throttle += 1;
  if (keys.has('s') || keys.has('arrowdown')) throttle -= 1;
  if (keys.has('a') || keys.has('arrowleft')) steer += 1;
  if (keys.has('d') || keys.has('arrowright')) steer -= 1;
  if (!renderer.xr.isPresenting) {
    if (keys.has('q')) lookYaw += dt * 1.2;
    if (keys.has('e')) lookYaw -= dt * 1.2;
  }
  const xr = pollXR(dt);
  throttle = THREE.MathUtils.clamp(throttle + xr.throttle, -1, 1);
  steer = THREE.MathUtils.clamp(steer + xr.steer, -1, 1);

  const target = throttle * SPEEDS[speedIdx];
  curSpeed += (target - curSpeed) * (1 - Math.exp(-dt * 4));
  if (Math.abs(curSpeed) < 0.005 && throttle === 0) curSpeed = 0;

  // steering: yaw rate scales with speed sign; allow pivot when nearly stopped
  const turn = steer * dt * (Math.abs(curSpeed) > 0.05 ? 0.9 * Math.sign(curSpeed || 1) : 0.8);
  heading += turn;
  turnState = steer;

  blocked = false;
  if (curSpeed !== 0) {
    const nx = rx - Math.sin(heading) * curSpeed * dt;
    const nz = rz - Math.cos(heading) * curSpeed * dt;
    const sHere = slopeAt(rx, rz), sNext = slopeAt(nx, nz);
    const climbingIntoNogo = sNext > NOGO && sNext >= sHere - 0.05;
    if (!inBounds(nx, nz)) { blocked = true; curSpeed = 0; }
    else if (climbingIntoNogo && sHere <= NOGO + 0.5) { blocked = true; curSpeed = 0; }
    else {
      distance += Math.hypot(nx - rx, nz - rz);
      rx = nx; rz = nz;
    }
  }
  conform(dt);
  for (const w of wheels) w.rotation.x += (curSpeed * dt) / 0.2286;

  // look offsets: in VR the headset supplies orientation; apply right-stick/drag yaw offset to rig
  if (renderer.xr.isPresenting) {
    headYaw.rotation.set(0, lookYaw, 0);
    camera.rotation.set(0, 0, 0);
  } else {
    headYaw.rotation.set(0, 0, 0);
    camera.rotation.set(lookPitch, lookYaw, 0, 'YXZ');
  }
  dash.visible = false;

  hudTimer += dt;
  if (hudTimer > 0.1) { hudTimer = 0; drawHUD(fpsAvg); }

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
  state: () => ({ rx, rz, heading, curSpeed, blocked, slope: slopeAt(rx, rz), overlayOn, viewIdx, speedIdx, fps: fpsAvg }),
};
