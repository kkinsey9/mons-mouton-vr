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

// ---------- terrain mesh ----------
function makeRegolithTexture(): THREE.CanvasTexture {
  const S = 512, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < S * S; i++) {
    const n = 118 + (rnd() - 0.5) * 46 + (rnd() > 0.985 ? 40 : 0);
    img.data[i * 4] = n; img.data[i * 4 + 1] = n * 0.98; img.data[i * 4 + 2] = n * 0.94; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  for (let k = 0; k < 90; k++) { // small pits
    const x = rnd() * S, y = rnd() * S, rr = 2 + rnd() * 7;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rr);
    g.addColorStop(0, 'rgba(40,38,36,0.55)'); g.addColorStop(0.8, 'rgba(90,88,84,0.15)'); g.addColorStop(1, 'rgba(150,148,142,0.25)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, rr, 0, Math.PI * 2); ctx.fill();
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(150, 150); // ~2 m per tile
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  return t;
}

const geo = new THREE.PlaneGeometry((COLS - 1) * CELL, (ROWS - 1) * CELL, COLS - 1, ROWS - 1);
geo.rotateX(-Math.PI / 2);
{
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setY(i, elev[i] - E0);
  geo.computeVertexNormals();
}
const baseColors = new Float32Array(geo.attributes.position.count * 3);
{
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < nrm.count; i++) {
    // subtle albedo variation with slope: steeper faces slightly brighter/fresher
    const s = slope[i] / 25;
    const v = 0.86 + 0.14 * Math.min(1, s) + 0.04 * nrm.getY(i);
    baseColors[i * 3] = v; baseColors[i * 3 + 1] = v * 0.99; baseColors[i * 3 + 2] = v * 0.96;
  }
}
geo.setAttribute('color', new THREE.BufferAttribute(baseColors.slice(), 3));
const terrainMat = new THREE.MeshStandardMaterial({ map: makeRegolithTexture(), vertexColors: true, roughness: 1.0, metalness: 0.0 });
const terrain = new THREE.Mesh(geo, terrainMat);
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
      const s = slope[i];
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

// ---------- boulders (instanced, deterministic) ----------
{
  let seed = 777;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const rockGeo = new THREE.DodecahedronGeometry(1, 0);
  const rocks = new THREE.InstancedMesh(rockGeo, new THREE.MeshStandardMaterial({ color: 0x8d8a84, roughness: 1, flatShading: true }), 380);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  let n = 0, tries = 0;
  while (n < 380 && tries < 5000) {
    tries++;
    const x = (rnd() * 2 - 1) * (HALF_X - 2), z = (rnd() * 2 - 1) * (HALF_Z - 2);
    if (Math.hypot(x, z) < 6) continue; // keep touchdown clear
    const s = 0.12 + Math.pow(rnd(), 3) * 0.75;
    p.set(x, heightAt(x, z) + s * 0.35, z);
    e.set(rnd() * 3, rnd() * 3, rnd() * 3); q.setFromEuler(e);
    sc.set(s * (0.8 + rnd() * 0.5), s * (0.6 + rnd() * 0.4), s * (0.8 + rnd() * 0.5));
    m.compose(p, q, sc); rocks.setMatrixAt(n++, m);
  }
  rocks.count = n;
  scene.add(rocks);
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
const hudPanel = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.31), new THREE.MeshBasicMaterial({ map: hudTex, transparent: true }));
hudPanel.position.set(0, -0.33, -0.95);
hudPanel.rotation.x = -0.42;
dash.add(hudPanel);
{
  const dashBody = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.03, 0.36), new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.9, metalness: 0.1 }));
  dashBody.position.set(0, -0.50, -0.95); dashBody.rotation.x = -0.42;
  dash.add(dashBody);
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
renderer.xr.addEventListener('sessionend', () => { styleVR(); document.getElementById('ui')!.style.display = 'flex'; });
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
function pollXR(dt: number): { throttle: number; steer: number } {
  let throttle = 0, steer = 0;
  const session = renderer.xr.getSession();
  if (!session) return { throttle, steer };
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp) continue;
    const id = src.handedness;
    const ax = gp.axes.length >= 4 ? 2 : 0, ay = gp.axes.length >= 4 ? 3 : 1;
    const x = dz(gp.axes[ax] ?? 0), y = dz(gp.axes[ay] ?? 0);
    if (id === 'left') { throttle += -y; steer += -x; }
    if (id === 'right') {
      if (snapCooldown > 0) snapCooldown -= dt;
      if (Math.abs(x) > 0.7 && snapCooldown <= 0) { lookYaw -= Math.sign(x) * THREE.MathUtils.degToRad(30); snapCooldown = 0.35; }
      if (Math.abs(x) < 0.3) snapCooldown = 0;
      lookPitch = THREE.MathUtils.clamp(lookPitch - y * dt * 1.2, -1.2, 1.0);
    }
    const b = gp.buttons;
    const trig = !!b[0]?.pressed;
    const squeeze = !!b[1]?.pressed;
    const bA = !!b[4]?.pressed; // A / X
    const bB = !!b[5]?.pressed; // B / Y
    if (edge(id + 't', 0, trig) || (id === 'right' && edge(id, 4, bA))) toggleOverlay();
    if (id === 'left' && edge(id, 4, bA)) toggleOverlay();
    if (edge(id, 5, bB)) cycleSpeed();
    if (edge(id + 's', 1, squeeze)) cycleView();
  }
  return { throttle: THREE.MathUtils.clamp(throttle, -1, 1), steer: THREE.MathUtils.clamp(steer, -1, 1) };
}

// ---------- HUD ----------
let hudTimer = 0;
function drawHUD(fps: number) {
  const ctx = hudCtx, W = hudCanvas.width, H = hudCanvas.height;
  const s = slopeAt(rx, rz);
  const status = s > NOGO ? 'NO-GO' : s > CAUTION ? 'CAUTION' : 'GO';
  const col = s > NOGO ? '#ff3b3b' : s > CAUTION ? '#ffb020' : '#39e06a';
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(4,10,24,0.88)';
  ctx.beginPath(); ctx.roundRect(4, 4, W - 8, H - 8, 26); ctx.fill();
  ctx.lineWidth = 6; ctx.strokeStyle = '#2f55e0'; ctx.stroke();
  ctx.textBaseline = 'top';
  ctx.font = 'bold 64px system-ui, sans-serif';
  ctx.fillStyle = col;
  ctx.fillText(status + (s > NOGO ? '  >15°' : s > CAUTION ? '  12–15°' : '  ≤15°'), 34, 22);
  if (blocked) { ctx.fillStyle = '#ff3b3b'; ctx.font = 'bold 40px system-ui, sans-serif'; ctx.fillText('HOLD — NO-GO AHEAD', 560, 36); }
  const hdg = ((THREE.MathUtils.radToDeg(-heading) % 360) + 360) % 360; // heading 0 = north, clockwise
  const rows: [string, string][] = [
    ['GROUND SLOPE', s.toFixed(1) + '°'],
    ['PITCH / ROLL', THREE.MathUtils.radToDeg(chassisPitch).toFixed(1) + '° / ' + THREE.MathUtils.radToDeg(chassisRoll).toFixed(1) + '°'],
    ['SPEED', (Math.abs(curSpeed)).toFixed(2) + ' m/s  (max ' + SPEEDS[speedIdx].toFixed(1) + ')'],
    ['HEADING', hdg.toFixed(0).padStart(3, '0') + '°'],
    ['ELEVATION', (heightAt(rx, rz) + E0).toFixed(1) + ' m MOON_ME'],
    ['FROM TOUCHDOWN', Math.hypot(rx - spawn.x, rz - spawn.z).toFixed(1) + ' m'],
  ];
  ctx.font = '38px system-ui, sans-serif';
  rows.forEach(([k, v], i) => {
    const y = 104 + i * 50;
    ctx.fillStyle = '#8fa6e6'; ctx.fillText(k, 34, y);
    ctx.fillStyle = '#ffffff'; ctx.fillText(v, 420, y);
  });
  ctx.font = '26px system-ui, sans-serif'; ctx.fillStyle = '#9fb2e8';
  ctx.fillText('L-stick drive · R-stick look · Trigger/A overlay · B/X speed · Grip view', 34, H - 44);
  ctx.fillStyle = overlayOn ? '#39e06a' : '#6677aa';
  ctx.fillText(overlayOn ? 'OVERLAY ON' : 'OVERLAY OFF', W - 210, 40);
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
  dash.visible = viewIdx === 0;
  if (viewIdx !== 0) {
    // show HUD low in non-cockpit views too
    dash.visible = true;
    hudPanel.position.set(0, viewIdx === 1 ? -0.62 : -0.62, viewIdx === 1 ? -1.3 : -1.7);
  } else hudPanel.position.set(0, -0.33, -0.95);

  hudTimer += dt;
  if (hudTimer > 0.1) { hudTimer = 0; drawHUD(fpsAvg); }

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
