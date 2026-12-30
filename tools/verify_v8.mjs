import http from 'http';
import fs from 'fs';
import path from 'path';
import puppeteer from 'puppeteer-core';

const distDir = path.resolve('dist');
const mime = {
  '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json',
  '.glb': 'model/gltf-binary', '.css': 'text/css', '.png': 'image/png', '.wasm': 'application/wasm',
};

const srv = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0].replace(/^\/mons-mouton-vr/, '') || '/';
  const fp = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
  if (!fs.existsSync(fp)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});

await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const baseUrl = `http://127.0.0.1:${port}/mons-mouton-vr/`;

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(baseUrl, { waitUntil: 'networkidle0', timeout: 60000 });
await page.waitForFunction(() => window.__mmvr && window.__mmvr.state().glbRoverLoaded === true, { timeout: 30000 });
await new Promise((r) => setTimeout(r, 600));

const waitFrames = async (n = 8) => {
  await page.evaluate((k) => new Promise((res) => {
    let c = 0;
    const f = () => { if (++c >= k) res(); else requestAnimationFrame(f); };
    requestAnimationFrame(f);
  }), n);
};

// Find a real climbable rock (0.14-0.25 m tall) on a slope so rocker-bogie visibly articulates over it
const slopeSpot = await page.evaluate(() => {
  const m = window.__mmvr;
  const rks = m.rocks();
  let best = { x: -58, z: 62, s: 12.5, score: 0 };
  for (let i = 0; i < rks.length; i += 4) {
    const rx = rks[i], rz = rks[i + 1], rh = rks[i + 3];
    if (rh < 0.14 || rh > 0.26) continue;
    // Place rover so FL wheel (rover +0.61, +1.04 -> Three x -1.04, z -0.61) sits right on the rock
    const px = rx + 1.04, pz = rz + 0.61;
    if (Math.abs(px) > 100 || Math.abs(pz) > 100) continue;
    m.setPose(px, pz, 0);
    const st = m.state();
    const artic = Math.abs(st.tel.rockerLDeg) + Math.abs(st.tel.rockerRDeg) + Math.abs(st.tel.bogieLDeg) + Math.abs(st.tel.bogieRDeg);
    const score = artic + st.slope * 0.4;
    if (st.slope >= 7 && score > best.score) best = { x: px, z: pz, s: st.slope, score };
  }
  return best;
});
console.log('Slope spot found:', slopeSpot);

// 1. Chase view on slope + rock showing real passive rocker-bogie articulation
await page.evaluate(({ x, z }) => {
  const m = window.__mmvr;
  m.setPayload(500, 0.9115);
  m.setSwerveMode('FREE');
  m.setPose(x, z, 0);
  m.setView(2);
  m.setLook(-0.55, -0.18);
}, slopeSpot);
await waitFrames(4);
const stSlope = await page.evaluate(() => window.__mmvr.state());
console.log('1) Slope artic:', {
  slope: +stSlope.slope.toFixed(1),
  rockerL: +stSlope.tel.rockerLDeg.toFixed(1),
  rockerR: +stSlope.tel.rockerRDeg.toFixed(1),
  bogieL: +stSlope.tel.bogieLDeg.toFixed(1),
  bogieR: +stSlope.tel.bogieRDeg.toFixed(1),
  maxSlip: +stSlope.tel.maxSlipPct.toFixed(1),
  maxSinkMm: +stSlope.tel.maxSinkageMm.toFixed(1),
  tris: stSlope.tris,
  calls: stSlope.calls,
});
await page.screenshot({ path: 'preview_v8_slope_artic.png' });

// 2. Wheel close-up showing 18" Perseverance-style metal wheel, curved Ti spokes, chevron grousers
await page.evaluate(() => {
  const m = window.__mmvr;
  m.setPose(0, 0, 0);
  m.setPayload(250, 0.9115);
  m.setMitigation({ wheelWidthM: 0.2159, grouserHeightM: 0.012, grouserCount: 24 });
  m.setHudMode(2); // hide HUD for crystal-clear wheel close-up
  document.getElementById('engPanel').style.display = 'none';
  m.setView(3); // Wheel Cam
  m.setLook(-1.42, -0.12);
});
await waitFrames(10);
await page.screenshot({ path: 'preview_v8_wheel_closeup.png' });

// 3. HUD with CG/tip panel + live slip/sinkage warning & Engineering Mitigation Panel
await page.evaluate(({ x, z }) => {
  const m = window.__mmvr;
  document.getElementById('engPanel').style.display = 'block';
  m.setHudMode(0);
  m.setView(2);
  m.setPayload(500, 0.9115);
  m.setSwerveMode('FREE');
  m.setPose(x, z, 0);
  m.setLook(0, -0.14);
  m.driveStep(1.6, 0, 0, 45);
}, slopeSpot);
await waitFrames(1);
const stHud = await page.evaluate(() => window.__mmvr.state());
console.log('3) HUD/CG/Tip:', {
  curbKg: +stHud.tel.massCg.curbMassKg.toFixed(3),
  totalKg: +stHud.tel.massCg.totalMassKg.toFixed(1),
  cgZ: +stHud.tel.massCg.cg.z.toFixed(3),
  tipMin: +stHud.tel.massCg.tip.minDeg.toFixed(1),
  margin: +stHud.tel.massCg.slopeMarginDeg.toFixed(1),
  slipWarn: stHud.tel.anySlipWarning,
  sinkWarn: stHud.tel.anySinkageWarning,
});
await page.screenshot({ path: 'preview_v8_hud_cg_tip.png' });

// 4. Crab-mode diagonal drive (body yaw holds while all 6 wheels steer 45 deg!)
await page.evaluate(() => {
  const m = window.__mmvr;
  m.setPose(0, 0, 0);
  m.setPayload(500, 0.9115);
  m.setMitigation({ wheelWidthM: 0.35, grouserHeightM: 0.028, grouserCount: 32, tractionControl: true, wheelWalking: false });
  m.setSwerveMode('CRAB');
  m.setHudMode(0);
  m.setView(2);
  m.driveStep(0.9, 0.9, 0, 90);
  m.setLook(0.35, -0.20);
});
await waitFrames(10);
const stCrab = await page.evaluate(() => window.__mmvr.state());
console.log('4) Crab drive:', {
  rx: +stCrab.rx.toFixed(2),
  rz: +stCrab.rz.toFixed(2),
  yawDeg: +(stCrab.heading * 180 / Math.PI).toFixed(2),
  steersDeg: stCrab.tel.wheels.map((w) => Math.round(w.steerRad * 180 / Math.PI)),
  tris: stCrab.tris,
  calls: stCrab.calls,
});
await page.screenshot({ path: 'preview_v8_crab_mode.png' });

console.log('Console/Page errors:', errors.length, errors);
await browser.close();
srv.close();
if (errors.length > 0) process.exit(1);
