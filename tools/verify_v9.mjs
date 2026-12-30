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
const url = `http://127.0.0.1:${port}/mons-mouton-vr/?v=9`;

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
await new Promise((r) => setTimeout(r, 800));

const s0 = await page.evaluate(() => window.__mmvr.state());
console.log('INITIAL STATE:', JSON.stringify({
  activeTiles: s0.activeTiles,
  terrainSource: s0.terrainSource,
  rockCounts: s0.rockCounts,
  calls: s0.calls,
  tris: s0.tris,
  glbRoverLoaded: s0.glbRoverLoaded,
  massCurb: s0.tel?.massCg?.curbMassKg,
}));

// Check v31 500kg @ Z=450mm parity
const v31 = await page.evaluate(() => {
  window.__mmvr.setPayload(500, 0.91);
  const st = window.__mmvr.state();
  const mc = st.tel.massCg;
  window.__mmvr.setPayload(0, 0.91);
  return { totalMassKg: mc.totalMassKg, cgTipZmm: +(mc.cgTipEnvelopeZ * 1000).toFixed(1), noseDeg: +mc.tip.noseDeg.toFixed(2), tailDeg: +mc.tip.tailDeg.toFixed(2), sideV31: +mc.tip.leftDeg.toFixed(2), sideWide: +mc.tip.sideWideDeg.toFixed(2), overRated: mc.overRated };
});
console.log('V31_500KG_CHECK:', JSON.stringify(v31));

// 1) Mesa Overview screenshot (elevated 3D mesa + Start/Goal Mesa Map modal open with pins!)
await page.evaluate(() => {
  window.__mmvr.setView(4); // Mesa Overview
  window.__mmvr.setStartGoal(0, 0, -4500, 4800);
  window.__mmvr.openMap(true);
});
await new Promise((r) => setTimeout(r, 600));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v9_mesa_overview.png' });

// 2) Far-field drive screenshot (6.5 km from Moon Base across the quadtree!)
const farSt = await page.evaluate(() => {
  window.__mmvr.openMap(false);
  window.__mmvr.setView(2); // Chase Cam
  window.__mmvr.setPose(-4500, 4800, 0.6);
  window.__mmvr.driveStep(0.35, 0, 0, 40);
  window.__mmvr.driveStep(0.65, 0, 0, 60);
  window.__mmvr.driveStep(0.95, 0, 0, 80);
  return window.__mmvr.state();
});
await new Promise((r) => setTimeout(r, 500));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v9_far_drive.png' });
console.log('FAR_DRIVE_STATE:', JSON.stringify({
  rx: +farSt.rx.toFixed(1), rz: +farSt.rz.toFixed(1),
  distKm: +(Math.hypot(farSt.rx, farSt.rz) / 1000).toFixed(2),
  slope: +farSt.slope.toFixed(2),
  activeTiles: farSt.activeTiles,
  terrainSource: farSt.terrainSource,
  calls: farSt.calls, tris: farSt.tris,
}));

// 3) 3-way Rock Split + Obstacle Challenge Mode (seed 42) + Perception-driven AutoNav + Run Log
const navRes = await page.evaluate(() => {
  window.__mmvr.setPose(-142, 412, 0.45); // right beside real orbital-mapped boulder [-156, 427]
  window.__mmvr.setChallenge(true, 42);
  window.__mmvr.startAutoNav(-142, 412, -172, 445);
  const stepOut = window.__mmvr.stepAutoNav(900); // ~15 s autonomous drive through challenge + orbital rocks
  const st = window.__mmvr.state();
  return {
    rockCounts: st.rockCounts,
    decision: stepOut.lastAutoRes?.decision,
    reason: stepOut.lastAutoRes?.reason,
    detCount: stepOut.lastAutoRes?.detections?.length ?? 0,
    log: stepOut.log,
    calls: st.calls,
    tris: st.tris,
  };
});
await new Promise((r) => setTimeout(r, 500));
await page.screenshot({ path: '/workspace/mons-mouton-vr/preview_v9_rocks_split.png' });
console.log('AUTONAV_CHALLENGE_RESULT:', JSON.stringify(navRes));
console.log('CONSOLE_ERRORS:', consoleErrs.length, consoleErrs);
console.log('PAGE_ERRORS:', pageErrs.length, pageErrs);

await browser.close();
server.close();
if (consoleErrs.length || pageErrs.length) process.exit(1);
