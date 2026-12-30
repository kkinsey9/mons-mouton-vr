import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const DIST = '/workspace/mons-mouton-vr/dist';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
};

const server = http.createServer((req, res) => {
  let u = (req.url || '/').split('?')[0];
  if (u.startsWith('/mons-mouton-vr')) u = u.slice('/mons-mouton-vr'.length) || '/';
  if (u === '/') u = '/index.html';
  const fp = path.join(DIST, u);
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); res.end('404 ' + u); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/mons-mouton-vr/?v=11`;

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: [
    '--no-sandbox', '--disable-setuid-sandbox',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--window-size=1280,720',
  ],
});

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
const consoleErrs = [], pageErrs = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrs.push(m.text()); });
page.on('pageerror', (e) => pageErrs.push(String(e)));

await page.goto(url, { waitUntil: 'networkidle0', timeout: 60000 });
await page.waitForFunction(() => Boolean(window.__mmvr && window.__mmvr.state().activeTiles > 0), { timeout: 30000 });
await new Promise((r) => setTimeout(r, 900));

const s0 = await page.evaluate(() => window.__mmvr.state());
console.log('INITIAL V11 STATE:', JSON.stringify({
  activeTiles: s0.activeTiles,
  terrainSource: s0.terrainSource,
  rockCounts: s0.rockCounts,
  calls: s0.calls,
  tris: s0.tris,
  glbRoverLoaded: s0.glbRoverLoaded,
  v11: s0.v11,
}));

// 1) Seated Cockpit View (viewIdx = 0, true 1.48 m eye height, looking toward NW phased Earth + Moon Base + VR HUD)
await page.evaluate(() => {
  window.__mmvr.setView(0);
  window.__mmvr.setPose(0, 0, 0.35); // heading ~340 deg NNW so phased Earth (Az 319°, El 10.1°) is framed in upper-left sky!
});
await new Promise((r) => setTimeout(r, 600));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v11_cockpit_vr.png' });

// 2) Drive forward 14 m to lay persistent chevron-grouser wheel tracks & kick up vacuum ballistic dust in 3/4 Chase View
const driveSt = await page.evaluate(() => {
  window.__mmvr.setView(2);
  window.__mmvr.setPose(0, 0, 0.25);
  // Drive 12 m via AutoNav so persistent chevron wheel tracks & vacuum ballistic dust show clearly
  window.__mmvr.startAutoNav(0, 0, -4, -18);
  window.__mmvr.stepAutoNav(480);
  window.__mmvr.stopAutoNav();
  return window.__mmvr.state();
});
await new Promise((r) => setTimeout(r, 450));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v11_shadows_tracks_dust.png' });
console.log('DRIVE_V11:', JSON.stringify({
  rx: +driveSt.rx.toFixed(2),
  rz: +driveSt.rz.toFixed(2),
  calls: driveSt.calls,
  tris: driveSt.tris,
  activeTiles: driveSt.activeTiles,
}));

// 3) Pure Lunar Regolith (slope overlay OFF) showing Hapke reflectance, long low-angle shadows, phased 3D Earth & LOLA far horizon
await page.evaluate(() => {
  document.getElementById('bOverlay')?.click(); // toggle slope overlay OFF for pure Apollo/LROC look
  window.__mmvr.setView(1); // 2.2 m Mast Cam looking toward Earth & far LOLA horizon
  window.__mmvr.setPose(-12, -28, 0.55); // facing ~328 deg NW toward Earth (Az 319°, El 10.1°) & distant Malapert horizon
});
await new Promise((r) => setTimeout(r, 550));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v11_earth_horizon.png' });

// 4) Orbital-Shadow Boulders + Live AutoNav + Rock Provenance Legend (slope overlay back ON)
const shJson = JSON.parse(fs.readFileSync('/workspace/mons-mouton-vr/public/orbital_shadow_boulders.json', 'utf8'));
const targetB = shJson.boulders[0];
const navRes = await page.evaluate(([bx, bz]) => {
  document.getElementById('bOverlay')?.click(); // slope overlay back ON
  window.__mmvr.setView(2);
  const sx = bx + 16, sz = bz + 16;
  const gx = bx - 22, gz = bz - 22;
  window.__mmvr.setPose(sx, sz, 0.78);
  window.__mmvr.startAutoNav(sx, sz, gx, gz);
  const stepOut = window.__mmvr.stepAutoNav(480);
  const st = window.__mmvr.state();
  return {
    decision: stepOut.lastAutoRes?.decision,
    reason: stepOut.lastAutoRes?.reason,
    log: stepOut.log,
    calls: st.calls,
    tris: st.tris,
    liveUtcTest: window.__mmvr.setLiveUtc().isoUtc,
  };
}, [targetB[0], targetB[1]]);
await page.evaluate(() => { window.__mmvr.setLunarEpoch('2027-01-15T18:00:00Z'); });
await new Promise((r) => setTimeout(r, 450));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v11_autonav_mesa.png' });
console.log('AUTONAV_V11:', JSON.stringify(navRes));

console.log('ERRORS:', JSON.stringify({ consoleErrs, pageErrs }));
await browser.close();
server.close();
if (consoleErrs.length > 0 || pageErrs.length > 0) process.exit(1);
