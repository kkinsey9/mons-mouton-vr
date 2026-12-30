// Lunar wheel tracks (chevron-grouser soil impressions) & vacuum ballistic regolith dust roostertails
// Total GPU cost: 2 draw calls (1 InstancedMesh for 600 tracks + 1 Points for 360 ballistic dust particles).
import * as THREE from 'three';
import { LUNAR_GRAVITY } from './config';

export interface WheelSample {
  x: number;
  y: number;
  z: number;
  headingRad: number;
  speedMs: number;
  slip: number;
  inContact: boolean;
}

const MAX_TRACKS = 600;
const MAX_DUST = 360;

function makeGrouserTrackTexture(): THREE.CanvasTexture {
  const W = 128, H = 128;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);

  // Darkened disturbed regolith trough (lunar regolith darkens ~15-25% when disturbed by wheels!)
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0.0, 'rgba(20,20,18,0.0)');
  grad.addColorStop(0.14, 'rgba(30,29,27,0.72)');
  grad.addColorStop(0.5, 'rgba(24,23,21,0.80)');
  grad.addColorStop(0.86, 'rgba(30,29,27,0.72)');
  grad.addColorStop(1.0, 'rgba(20,20,18,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Pressed chevron grouser ridges + bright sunlit lip edges
  for (let row = 8; row < H; row += 22) {
    ctx.strokeStyle = 'rgba(10,10,9,0.78)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(16, row + 7);
    ctx.lineTo(W * 0.5, row);
    ctx.lineTo(W - 16, row + 7);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(180,178,170,0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(16, row + 11);
    ctx.lineTo(W * 0.5, row + 4);
    ctx.lineTo(W - 16, row + 11);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class LunarWheelEffects {
  public readonly group = new THREE.Group();
  private readonly trackMesh: THREE.InstancedMesh;
  private trackCursor = 0;
  private trackCount = 0;
  private readonly lastWheelPos: { x: number; z: number; init: boolean }[] = Array.from({ length: 6 }, () => ({ x: 0, z: 0, init: false }));

  // Ballistic vacuum dust particle pool
  private readonly dustPoints: THREE.Points;
  private readonly dustPos = new Float32Array(MAX_DUST * 3);
  private readonly dustVel = new Float32Array(MAX_DUST * 3);
  private readonly dustLife = new Float32Array(MAX_DUST);
  private readonly dustMaxLife = new Float32Array(MAX_DUST);
  private dustCursor = 0;
  private dustEmitAccum = 0;

  private readonly tmpObj = new THREE.Object3D();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpNorm = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpYawQ = new THREE.Quaternion();

  constructor() {
    this.group.name = 'lunarWheelEffects';

    // 1. Wheel tracks InstancedMesh (1 draw call)
    const trackGeo = new THREE.PlaneGeometry(0.24, 0.34);
    trackGeo.rotateX(-Math.PI / 2);
    const trackMat = new THREE.MeshStandardMaterial({
      map: makeGrouserTrackTexture(),
      transparent: true,
      opacity: 0.85,
      roughness: 0.98,
      metalness: 0.0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.trackMesh = new THREE.InstancedMesh(trackGeo, trackMat, MAX_TRACKS);
    this.trackMesh.count = 0;
    this.trackMesh.frustumCulled = false;
    this.trackMesh.receiveShadow = true;
    this.trackMesh.castShadow = false;
    this.group.add(this.trackMesh);

    // 2. Vacuum ballistic dust Points (1 draw call)
    for (let i = 0; i < MAX_DUST; i++) {
      this.dustPos[i * 3 + 1] = -9999;
      this.dustLife[i] = 0;
      this.dustMaxLife[i] = 1;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(this.dustPos, 3));

    const dustCv = document.createElement('canvas');
    dustCv.width = dustCv.height = 32;
    const dctx = dustCv.getContext('2d')!;
    const dg = dctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    dg.addColorStop(0, 'rgba(218,215,208,0.85)');
    dg.addColorStop(0.55, 'rgba(175,172,165,0.45)');
    dg.addColorStop(1, 'rgba(140,138,132,0.0)');
    dctx.fillStyle = dg;
    dctx.fillRect(0, 0, 32, 32);
    const dustTex = new THREE.CanvasTexture(dustCv);
    dustTex.colorSpace = THREE.SRGBColorSpace;

    const dustMat = new THREE.PointsMaterial({
      map: dustTex,
      color: 0xdad7cf,
      size: 0.14,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.dustPoints.frustumCulled = false;
    this.group.add(this.dustPoints);
  }

  public reset(): void {
    this.trackCursor = 0;
    this.trackCount = 0;
    this.trackMesh.count = 0;
    for (const lp of this.lastWheelPos) lp.init = false;
    for (let i = 0; i < MAX_DUST; i++) {
      this.dustPos[i * 3 + 1] = -9999;
      this.dustLife[i] = 0;
    }
    (this.dustPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public update(
    wheels: WheelSample[],
    dt: number,
    heightAt: (x: number, z: number) => number,
    normalAt: (x: number, z: number) => { x: number; y: number; z: number }
  ): void {
    let tracksDirty = false;
    let dustDirty = false;

    for (let i = 0; i < Math.min(wheels.length, 6); i++) {
      const w = wheels[i];
      if (!w.inContact) continue;
      const lp = this.lastWheelPos[i];
      if (!lp.init) {
        lp.x = w.x; lp.z = w.z; lp.init = true;
        continue;
      }
      const dist = Math.hypot(w.x - lp.x, w.z - lp.z);
      if (dist >= 0.24) {
        const travelYaw = Math.atan2(w.x - lp.x, w.z - lp.z);
        const n = normalAt(w.x, w.z);
        this.tmpNorm.set(n.x, n.y, n.z).normalize();
        const groundY = heightAt(w.x, w.z);

        this.tmpQuat.setFromUnitVectors(this.tmpUp, this.tmpNorm);
        this.tmpYawQ.setFromAxisAngle(this.tmpUp, travelYaw);
        this.tmpObj.position.set(w.x, groundY + 0.014, w.z);
        this.tmpObj.quaternion.copy(this.tmpQuat).multiply(this.tmpYawQ);
        this.tmpObj.scale.set(1, 1, Math.min(1.4, Math.max(0.85, dist / 0.26)));
        this.tmpObj.updateMatrix();

        this.trackMesh.setMatrixAt(this.trackCursor, this.tmpObj.matrix);
        this.trackCursor = (this.trackCursor + 1) % MAX_TRACKS;
        if (this.trackCount < MAX_TRACKS) this.trackCount++;
        tracksDirty = true;

        lp.x = w.x;
        lp.z = w.z;
      }

      // Emit vacuum ballistic dust roostertails proportional to wheel speed + slip
      const spd = Math.abs(w.speedMs);
      if (spd > 0.22) {
        const emitRate = (spd * 12 + Math.abs(w.slip) * 24) * dt;
        this.dustEmitAccum += emitRate;
        while (this.dustEmitAccum >= 1.0) {
          this.dustEmitAccum -= 1.0;
          const idx = this.dustCursor;
          this.dustCursor = (this.dustCursor + 1) % MAX_DUST;
          // Launch backward & upward from wheel trailing edge (airless ballistic roostertail)
          const backX = Math.sin(w.headingRad);
          const backZ = Math.cos(w.headingRad);
          const jitterX = (Math.random() - 0.5) * 0.22;
          const jitterZ = (Math.random() - 0.5) * 0.22;
          const vKick = Math.min(3.4, 0.55 + spd * 0.65 + Math.abs(w.slip) * 1.1);
          const gy = heightAt(w.x, w.z);
          this.dustPos[idx * 3] = w.x + backX * 0.14 + jitterX * 0.4;
          this.dustPos[idx * 3 + 1] = gy + 0.05 + Math.random() * 0.06;
          this.dustPos[idx * 3 + 2] = w.z + backZ * 0.14 + jitterZ * 0.4;
          this.dustVel[idx * 3] = backX * vKick * 0.7 + jitterX * vKick * 0.65;
          this.dustVel[idx * 3 + 1] = (0.45 + Math.random() * 0.55) * vKick * 0.72;
          this.dustVel[idx * 3 + 2] = backZ * vKick * 0.7 + jitterZ * vKick * 0.65;
          const maxL = 0.6 + Math.random() * 0.9;
          this.dustLife[idx] = maxL;
          this.dustMaxLife[idx] = maxL;
          dustDirty = true;
        }
      }
    }

    if (tracksDirty) {
      this.trackMesh.count = this.trackCount;
      this.trackMesh.instanceMatrix.needsUpdate = true;
    }

    // Integrate vacuum ballistic trajectories (g = 1.62 m/s^2, ZERO air drag!)
    for (let i = 0; i < MAX_DUST; i++) {
      if (this.dustLife[i] <= 0) continue;
      this.dustLife[i] -= dt;
      this.dustVel[i * 3 + 1] -= LUNAR_GRAVITY * dt;
      this.dustPos[i * 3] += this.dustVel[i * 3] * dt;
      this.dustPos[i * 3 + 1] += this.dustVel[i * 3 + 1] * dt;
      this.dustPos[i * 3 + 2] += this.dustVel[i * 3 + 2] * dt;
      if (this.dustLife[i] <= 0) {
        this.dustPos[i * 3 + 1] = -9999;
      }
      dustDirty = true;
    }

    if (dustDirty) {
      (this.dustPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }
}
