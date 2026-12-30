// Analytical selenocentric Sun & Earth ephemeris for Mons Mouton (Meeus Ch. 25, 47, 53)
// Site: Mons Mouton Summit Mesa, lat = -84.7517 deg (84.7517 S), lon = +32.8136 deg E, E0 = +6046.3 m
// World coordinate frame: +X East, +Y Up, -Z North (matching LROC/LOLA SPS tangent plane)
import * as THREE from 'three';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
export const LUNAR_RADIUS_M = 1_737_400; // IAU mean lunar radius (m)
export const MONS_MOUTON_LAT = -84.7517;
export const MONS_MOUTON_LON = 32.8136;

// Default sunlit Mons Mouton morning epoch (2027-01-15T18:00:00Z):
// Real lunar morning: Sun Az 51.0 deg, El +4.00 deg (14.3x long shadows), Earth Az 319.0 deg, El +10.11 deg (51% sunlit)
export const DEFAULT_SUNLIT_EPOCH_MS = Date.UTC(2027, 0, 15, 18, 0, 0);

export interface LunarSkyState {
  date: Date;
  isoUtc: string;
  jd: number;
  sunAzDeg: number;
  sunElDeg: number;
  sunDir: THREE.Vector3;
  sunAboveHorizon: boolean;
  earthAzDeg: number;
  earthElDeg: number;
  earthDir: THREE.Vector3;
  earthDistKm: number;
  earthAngDiamDeg: number;
  earthSunlitFrac: number;
  subSolarLatDeg: number;
  subSolarLonDeg: number;
  subEarthLatDeg: number;
  subEarthLonDeg: number;
}

function normDeg(a: number): number {
  return ((a % 360) + 360) % 360;
}

function azElToWorldDir(azDeg: number, elDeg: number): THREE.Vector3 {
  const az = azDeg * DEG;
  const el = elDeg * DEG;
  const cEl = Math.cos(el);
  // +X = East (sin az), +Y = Up (sin el), -Z = North (-cos az)
  return new THREE.Vector3(Math.sin(az) * cEl, Math.sin(el), -Math.cos(az) * cEl).normalize();
}

export function computeLunarEphemeris(
  date: Date,
  latDeg = MONS_MOUTON_LAT,
  lonDeg = MONS_MOUTON_LON
): LunarSkyState {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const T = (jd - 2451545.0) / 36525.0;

  // Solar geocentric ecliptic longitude (Meeus Ch. 25)
  const L0 = normDeg(280.46646 + 36000.76983 * T);
  const M = normDeg(357.52911 + 35999.05029 * T);
  const C =
    (1.914602 - 0.004817 * T) * Math.sin(M * DEG) +
    0.019993 * Math.sin(2 * M * DEG);
  const sunLon = normDeg(L0 + C);

  // Lunar mean elements (Meeus Ch. 47)
  const Lp = normDeg(218.3164477 + 481267.88123421 * T);
  const D = normDeg(297.8501921 + 445267.1114034 * T);
  const Mp = normDeg(134.9633964 + 477198.8675055 * T);
  const F = normDeg(93.2720950 + 483202.0175233 * T);
  const Om = normDeg(125.0445479 - 1934.1362891 * T);

  const moonLon = normDeg(
    Lp +
      6.289 * Math.sin(Mp * DEG) +
      1.274 * Math.sin((2 * D - Mp) * DEG) +
      0.658 * Math.sin(2 * D * DEG) +
      0.214 * Math.sin(2 * Mp * DEG) -
      0.186 * Math.sin(M * DEG) -
      0.114 * Math.sin(2 * F * DEG)
  );
  const moonLat =
    5.128 * Math.sin(F * DEG) +
    0.280 * Math.sin((Mp + F) * DEG) +
    0.277 * Math.sin((Mp - F) * DEG) +
    0.173 * Math.sin((2 * D - F) * DEG);

  const earthDistKm =
    385000.56 -
    20905.355 * Math.cos(Mp * DEG) -
    3699.111 * Math.cos((2 * D - Mp) * DEG) -
    2955.968 * Math.cos(2 * D * DEG);

  // Inclination of lunar equator to ecliptic (I = 1.54242 deg)
  const I = 1.54242 * DEG;

  // Sub-Earth selenographic coordinates (optical libration, Meeus Ch. 53)
  const W = (moonLon - Om) * DEG;
  const bRad = moonLat * DEG;
  const A = Math.atan2(
    Math.sin(W) * Math.cos(bRad) * Math.cos(I) - Math.sin(bRad) * Math.sin(I),
    Math.cos(W) * Math.cos(bRad)
  );
  const subEarthLonDeg = normDeg(A * RAD - F + 180) - 180;
  const subEarthLatDeg =
    Math.asin(Math.max(-1, Math.min(1, -Math.sin(W) * Math.cos(bRad) * Math.sin(I) - Math.sin(bRad) * Math.cos(I)))) * RAD;

  // Sub-solar selenographic coordinates (Meeus Ch. 53)
  const sunSelenLonEcl = normDeg(sunLon + 180);
  const Ws = (sunSelenLonEcl - Om) * DEG;
  const As = Math.atan2(Math.sin(Ws) * Math.cos(I), Math.cos(Ws));
  const subSolarLonDeg = normDeg(As * RAD - F + 180) - 180;
  const subSolarLatDeg = Math.asin(Math.max(-1, Math.min(1, -Math.sin(Ws) * Math.sin(I)))) * RAD;

  const toAzEl = (latB: number, lonB: number) => {
    const phi = latDeg * DEG;
    const phiB = latB * DEG;
    const dLon = (lonB - lonDeg) * DEG;
    const sinEl = Math.sin(phi) * Math.sin(phiB) + Math.cos(phi) * Math.cos(phiB) * Math.cos(dLon);
    const el = Math.asin(Math.max(-1, Math.min(1, sinEl))) * RAD;
    const y = Math.sin(dLon) * Math.cos(phiB);
    const x = Math.cos(phi) * Math.sin(phiB) - Math.sin(phi) * Math.cos(phiB) * Math.cos(dLon);
    const az = normDeg(Math.atan2(y, x) * RAD);
    return { az, el };
  };

  const sun = toAzEl(subSolarLatDeg, subSolarLonDeg);
  const earth = toAzEl(subEarthLatDeg, subEarthLonDeg);
  const earthAngDiamDeg = 2 * Math.asin(6371.0 / earthDistKm) * RAD;
  const elongation = normDeg(moonLon - sunLon);
  const earthSunlitFrac = 0.5 * (1 + Math.cos(elongation * DEG));

  return {
    date,
    isoUtc: date.toISOString().slice(0, 16).replace('T', ' ') + 'Z',
    jd,
    sunAzDeg: sun.az,
    sunElDeg: sun.el,
    sunDir: azElToWorldDir(sun.az, sun.el),
    sunAboveHorizon: sun.el > -0.8, // Mons Mouton +6 km summit sees slightly below geometric 0 deg
    earthAzDeg: earth.az,
    earthElDeg: earth.el,
    earthDir: azElToWorldDir(earth.az, earth.el),
    earthDistKm,
    earthAngDiamDeg,
    earthSunlitFrac,
    subSolarLatDeg,
    subSolarLonDeg,
    subEarthLatDeg,
    subEarthLonDeg,
  };
}

/** Build a physically phased 3D Earth sphere (1 draw call) with continents, oceans, clouds & Rayleigh limb glow */
export function createPhasedEarthMesh(): {
  mesh: THREE.Mesh;
  uniforms: { uSunDir: { value: THREE.Vector3 } };
} {
  const S = 512;
  const cv = document.createElement('canvas');
  cv.width = S;
  cv.height = S / 2;
  const ctx = cv.getContext('2d')!;
  // Deep ocean base
  ctx.fillStyle = '#0e3c82';
  ctx.fillRect(0, 0, S, S / 2);
  // Subtle ocean depth variation
  const og = ctx.createLinearGradient(0, 0, 0, S / 2);
  og.addColorStop(0, '#c8d9ee');
  og.addColorStop(0.12, '#164b9a');
  og.addColorStop(0.5, '#0c3576');
  og.addColorStop(0.88, '#164b9a');
  og.addColorStop(1, '#dce8f7');
  ctx.fillStyle = og;
  ctx.fillRect(0, 0, S, S / 2);

  // Stylized macro continents (Americas, Eurasia/Africa, Antarctica/Greenland)
  const drawLand = (pts: [number, number][], col: string) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x * S, y * (S / 2)) : ctx.lineTo(x * S, y * (S / 2))));
    ctx.closePath();
    ctx.fill();
  };
  // Americas
  drawLand([[0.16,0.18],[0.26,0.16],[0.30,0.34],[0.24,0.46],[0.28,0.52],[0.35,0.62],[0.31,0.82],[0.26,0.78],[0.23,0.56],[0.19,0.40]], '#3c7a48');
  // Europe + Africa
  drawLand([[0.48,0.18],[0.60,0.16],[0.62,0.34],[0.54,0.38],[0.61,0.46],[0.60,0.72],[0.54,0.78],[0.48,0.60],[0.46,0.40]], '#6b7e4a');
  // Sahara desert tint
  drawLand([[0.47,0.37],[0.60,0.37],[0.59,0.48],[0.47,0.47]], '#b89f6d');
  // Asia + Australia
  drawLand([[0.60,0.16],[0.84,0.18],[0.88,0.38],[0.78,0.48],[0.66,0.46],[0.61,0.32]], '#4d7a47');
  drawLand([[0.78,0.62],[0.87,0.62],[0.88,0.74],[0.79,0.75]], '#a67b51');

  // Swirling synoptic cloud bands
  let seed = 1337;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 65; i++) {
    const cx = rnd() * S;
    const cy = (0.1 + rnd() * 0.8) * (S / 2);
    const rx = 14 + rnd() * 48;
    const ry = 3 + rnd() * 11;
    ctx.fillStyle = `rgba(242,248,255,${(0.28 + rnd() * 0.48).toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, (rnd() - 0.5) * 0.4, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;

  const uniforms = {
    uMap: { value: tex },
    uSunDir: { value: new THREE.Vector3(1, 0, 0) },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    depthWrite: false,
    fog: false,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndl = dot(N, L);
        float day = smoothstep(-0.08, 0.14, ndl);
        vec3 albedo = texture2D(uMap, vUv).rgb;
        // Rayleigh blue atmospheric scattering rim on sunlit limb
        float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        vec3 atmo = vec3(0.38, 0.68, 1.0) * rim * (0.18 + 1.15 * max(ndl + 0.12, 0.0));
        // Subtle sunlit diffuse + crisp earthlight brightness (Earth albedo ~0.37 vs Moon 0.12 -> pops clearly)
        vec3 col = albedo * (day * (0.35 + 1.45 * max(ndl, 0.0)) + 0.015) + atmo;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 20), mat);
  mesh.name = 'earth';
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}
