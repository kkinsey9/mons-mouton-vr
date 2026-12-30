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
const url = `http://127.0.0.1:${port}/mons-mouton-vr/?v=10`;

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
console.log('INITIAL V10 STATE:', JSON.stringify({
  activeTiles: s0.activeTiles,
  terrainSource: s0.terrainSource,
  rockCounts: s0.rockCounts,
  calls: s0.calls,
  tris: s0.tris,
  glbRoverLoaded: s0.glbRoverLoaded,
  massCurb: s0.tel?.massCg?.curbMassKg,
}));

// 1) Hero Showcase Demo Start View
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v10_hero_demo.png' });

// Read nearest orbital-shadow boulder so we position right in front of a real shadow-detected boulder!
const shJson = JSON.parse(fs.readFileSync('/workspace/mons-mouton-vr/public/orbital_shadow_boulders.json', 'utf8'));
const targetB = shJson.boulders[0]; // nearest to Moon Base [wx, wz, dia, hgt, conf]
console.log('Nearest orbital-shadow boulder:', targetB);

// 2) Orbital-Shadow Boulders + Challenge Mode + Live Limelight 4 Stereo AutoNav
const navRes = await page.evaluate(([bx, bz]) => {
  const sx = bx + 16, sz = bz + 16;
  const gx = bx - 22, gz = bz - 22;
  window.__mmvr.setPose(sx, sz, 0.78);
  window.__mmvr.setChallenge(true, 42);
  window.__mmvr.startAutoNav(sx, sz, gx, gz);
  const stepOut = window.__mmvr.stepAutoNav(600);
  const st = window.__mmvr.state();
  return {
    rockCounts: st.rockCounts,
    decision: stepOut.lastAutoRes?.decision,
    reason: stepOut.lastAutoRes?.reason,
    log: stepOut.log,
    calls: st.calls,
  };
}, [targetB[0], targetB[1]]);
await new Promise((r) => setTimeout(r, 500));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v10_orbital_shadow_rocks.png' });
console.log('AUTONAV_SHADOW_RESULT:', JSON.stringify(navRes));

// 3) Full Mesa Overview + Start/Goal Map Modal (hide legend so modal is uncluttered)
await page.evaluate(() => {
  window.__mmvr.stopAutoNav();
  window.__mmvr.setChallenge(false, 42);
  const lg = document.getElementById('rockLegend'); if (lg) lg.style.display = 'none';
  window.__mmvr.setView(4);
  window.__mmvr.setStartGoal(0, 0, -4500, 4800);
  window.__mmvr.openMap(true);
});
await new Promise((r) => setTimeout(r, 600));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v10_mesa_overview.png' });

// 4) Far-field drive 6.58 km away across quadtree (restore legend)
const farSt = await page.evaluate(() => {
  window.__mmvr.openMap(false);
  const lg = document.getElementById('rockLegend'); if (lg) lg.style.display = 'block';
  window.__mmvr.setView(2);
  window.__mmvr.setPose(-4500, 4800, 0.6);
  window.__mmvr.driveStep(0.6, 0, 0, 60);
  return window.__mmvr.state();
});
await new Promise((r) => setTimeout(r, 500));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v10_far_drive.png' });
console.log('FAR_DRIVE_V10:', JSON.stringify({
  distKm: +(Math.hypot(farSt.rx, farSt.rz) / 1000).toFixed(2),
  activeTiles: farSt.activeTiles,
  terrainSource: farSt.terrainSource,
  calls: farSt.calls,
}));

console.log('CONSOLE_ERRORS:', consoleErrs.length, consoleErrs);
console.log('PAGE_ERRORS:', pageErrs.length, pageErrs);

await browser.close();
server.close();
if (consoleErrs.length || pageErrs.length) process.exit(1);
