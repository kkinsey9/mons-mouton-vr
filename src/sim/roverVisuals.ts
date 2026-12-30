// Articulated Three.js Visual Assembly for 4th Rock Lunar Rover v8 Engineering Simulation
// - LowArms chassis + 7-DoF arms + sun-tracking solar boom (lowarms_body_v8.glb)
// - Structural 2.0 x 1.5 x 0.5 m SUS-6W-LAYOUT-v1 tub outriggers + center through-hole payload bay
// - Articulated Rocker L/R, Bogie L/R, and Transverse Differential Bar synced 1:1 to cannon-es rigid bodies
// - 6 Steering Knuckles/Forks + 6 18-inch (457 mm) Perseverance-Style Metal Wheels
//   (machined 7075-T6 aluminum rim, 6 curved titanium-style spring spokes, chevron grousers)

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GEOM, MitigationConfig, WHEEL_STATIONS } from './config';
import { RockerBogieSim, roverToLocal } from './rockerBogiePhysics';

/** Build a single 18" (457 mm) Perseverance-style metal wheel with curved Ti spokes & chevron grousers */
export function buildPerseveranceWheelGeometry(
  widthM: number,
  grouserHeightM: number,
  grouserCount: number,
): { rimAndGrousers: THREE.BufferGeometry; spokesAndHub: THREE.BufferGeometry } {
  const R = GEOM.wheelRadius; // 0.2286 m
  const rimThick = 0.014;
  const rInner = R - rimThick;
  const halfW = widthM / 2;

  const rimParts: THREE.BufferGeometry[] = [];
  const spokeParts: THREE.BufferGeometry[] = [];

  // 1. Machined outer aluminum rim (hollow cylinder approximated by outer + inner + side rings)
  const segs = 32;
  const outerRim = new THREE.CylinderGeometry(R, R, widthM, segs, 1, true);
  outerRim.rotateZ(Math.PI / 2); // wheel axle along local X
  rimParts.push(outerRim);

  const innerRim = new THREE.CylinderGeometry(rInner, rInner, widthM, segs, 1, true);
  innerRim.rotateZ(Math.PI / 2);
  // Flip inner normals inward
  const idx = innerRim.index!;
  for (let i = 0; i < idx.count; i += 3) {
    const b = idx.getX(i + 1);
    idx.setX(i + 1, idx.getX(i + 2));
    idx.setX(i + 2, b);
  }
  innerRim.computeVertexNormals();
  rimParts.push(innerRim);

  // Side rim lip rings (left & right faces)
  for (const side of [-1, 1]) {
    const ring = new THREE.RingGeometry(rInner, R, segs);
    ring.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
    ring.translate(side * halfW, 0, 0);
    rimParts.push(ring);
  }

  // 2. Chevron / curved grousers around circumference (Perseverance-style dual-angled cleats)
  const nG = Math.max(8, Math.round(grouserCount));
  const gH = Math.max(0.004, grouserHeightM);
  const gThick = 0.007;
  const chevronHalf = widthM * 0.46;
  const chevronSweep = 0.24; // rad chevron angle

  for (let i = 0; i < nG; i++) {
    const a = (i / nG) * Math.PI * 2;
    // Two angled half-bars forming a V-chevron cleat across the tread width
    for (const side of [-1, 1]) {
      const bar = new THREE.BoxGeometry(chevronHalf, gH, gThick);
      bar.rotateY(side * chevronSweep);
      bar.translate(side * (chevronHalf * 0.48), R + gH * 0.45, 0);
      bar.rotateX(a);
      rimParts.push(bar);
    }
  }

  // 3. Center planetary drive hub + flange
  const hubR = 0.068;
  const hub = new THREE.CylinderGeometry(hubR, hubR, widthM * 0.62, 16);
  hub.rotateZ(Math.PI / 2);
  spokeParts.push(hub);

  const hubCap = new THREE.CylinderGeometry(0.044, 0.048, widthM * 0.72, 12);
  hubCap.rotateZ(Math.PI / 2);
  spokeParts.push(hubCap);

  // 4. 6 Curved Titanium-Style Spring Spokes (iconic Perseverance flexure spokes!)
  const nSpokes = 6;
  for (let i = 0; i < nSpokes; i++) {
    const baseAngle = (i / nSpokes) * Math.PI * 2;
    // Curved 3-point flexure arc from hub to inner rim
    const pts: THREE.Vector3[] = [];
    const steps = 6;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const rad = hubR * 0.85 + t * (rInner - hubR * 0.85);
      // S-curve flexure twist in YZ plane
      const ang = baseAngle + Math.sin(t * Math.PI) * 0.42 + t * 0.22;
      pts.push(new THREE.Vector3(0, Math.cos(ang) * rad, Math.sin(ang) * rad));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.TubeGeometry(curve, 8, 0.011, 6, false);
    // Twin spoke ribs offset slightly in X for realistic flexure width
    const tL = tube.clone();
    tL.translate(-widthM * 0.16, 0, 0);
    const tR = tube.clone();
    tR.translate(+widthM * 0.16, 0, 0);
    spokeParts.push(tL, tR);
    tube.dispose();
  }

  // Normalize to non-indexed before merging
  const norm = (list: THREE.BufferGeometry[]) => {
    const clean = list.map((g) => {
      const ni = g.index ? g.toNonIndexed() : g;
      if (ni.attributes.uv) ni.deleteAttribute('uv');
      return ni;
    });
    const merged = mergeGeometries(clean, false);
    for (const g of clean) g.dispose();
    if (!merged) throw new Error('Failed to merge wheel geometry');
    return merged;
  };

  return {
    rimAndGrousers: norm(rimParts),
    spokesAndHub: norm(spokeParts),
  };
}

function makeBeam(a: THREE.Vector3, b: THREE.Vector3, radius: number, mat: THREE.Material): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(radius, radius, len, 10);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return mesh;
}

export class RoverVisualAssembly {
  public readonly root = new THREE.Group();
  public readonly chassisGroup = new THREE.Group();
  public readonly rockerLGroup = new THREE.Group();
  public readonly rockerRGroup = new THREE.Group();
  public readonly bogieLGroup = new THREE.Group();
  public readonly bogieRGroup = new THREE.Group();
  public readonly diffBarMesh: THREE.Mesh;
  public readonly payloadMesh: THREE.Mesh;

  private readonly steerPivots: THREE.Group[] = [];
  private readonly wheelSpinGroups: THREE.Group[] = [];
  private readonly wheelRimMeshes: THREE.Mesh[] = [];
  private readonly wheelSpokeMeshes: THREE.Mesh[] = [];

  private readonly matAlumRim: THREE.MeshStandardMaterial;
  private readonly matTiSpoke: THREE.MeshStandardMaterial;
  private readonly matSuspBeam: THREE.MeshStandardMaterial;
  private readonly matJointSteel: THREE.MeshStandardMaterial;
  private readonly matPayload: THREE.MeshStandardMaterial;

  private currentWidth = 0;
  private currentGrouserH = 0;
  private currentGrouserN = 0;

  constructor(cfg: MitigationConfig) {
    this.matAlumRim = new THREE.MeshStandardMaterial({
      color: 0xd0d6de,
      metalness: 0.85,
      roughness: 0.28,
    });
    this.matTiSpoke = new THREE.MeshStandardMaterial({
      color: 0x6f7680,
      metalness: 0.78,
      roughness: 0.36,
    });
    this.matSuspBeam = new THREE.MeshStandardMaterial({
      color: 0x3a404a,
      metalness: 0.72,
      roughness: 0.38,
    });
    this.matJointSteel = new THREE.MeshStandardMaterial({
      color: 0x9aa4b2,
      metalness: 0.85,
      roughness: 0.24,
    });
    this.matPayload = new THREE.MeshStandardMaterial({
      color: 0xe8a838,
      metalness: 0.35,
      roughness: 0.45,
      emissive: 0x331c00,
      emissiveIntensity: 0.25,
    });

    this.root.add(this.chassisGroup, this.rockerLGroup, this.rockerRGroup, this.bogieLGroup, this.bogieRGroup);

    // 1. Structural SUS-6W-LAYOUT-v1 tub outriggers & center through-hole payload bay on chassisGroup
    //    (chassisGroup origin is at rover Z = 0.560 m, matching cannon-es chassis body)
    const zC = GEOM.rockerPivot.z;
    const outriggerMat = new THREE.MeshStandardMaterial({ color: 0x454d59, metalness: 0.65, roughness: 0.42 });

    // Transverse rocker pivot axle tube connecting chassis to L/R rocker pivots at Y = ±0.810
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, GEOM.rockerPivot.y * 2, 14), this.matJointSteel);
    axle.rotation.z = Math.PI / 2;
    this.chassisGroup.add(axle);

    // Side structural frame rails at Y = ±0.73 (showing the 2.0 x 1.5 m wide box envelope)
    for (const s of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.08, 1.85), outriggerMat);
      rail.position.set(s * 0.73, -0.05, 0);
      this.chassisGroup.add(rail);
      // Cross struts to center tub
      for (const rz of [-0.62, 0.0, 0.62]) {
        const cross = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.05, 0.05), outriggerMat);
        cross.position.set(s * 0.52, -0.05, rz);
        this.chassisGroup.add(cross);
      }
    }

    // Center through-hole payload bay ring (0.60 x 0.60 m)
    const bayFrame = new THREE.Mesh(
      new THREE.BoxGeometry(0.64, 0.06, 0.64),
      new THREE.MeshStandardMaterial({ color: 0x262c34, metalness: 0.5, roughness: 0.6, wireframe: true }),
    );
    bayFrame.position.set(0, 0.24, 0); // top deck Z = 0.80
    this.chassisGroup.add(bayFrame);

    // Animated Payload Mass Block (scales with mass & drops vertically into center through-hole!)
    this.payloadMesh = new THREE.Mesh(new THREE.BoxGeometry(0.50, 0.34, 0.50), this.matPayload);
    this.payloadMesh.position.set(0, 0.0, 0);
    this.payloadMesh.visible = false;
    this.chassisGroup.add(this.payloadMesh);

    // Transverse Differential Bar (mounted on chassis top rear, rotates with rocker differential angle!)
    this.diffBarMesh = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.04, 0.05), this.matJointSteel);
    this.diffBarMesh.position.set(0, 0.28, 0.36); // rover X = -0.36, Z = 0.84
    const diffPivot = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.07, 12), this.matSuspBeam);
    diffPivot.position.set(0, 0.28, 0.36);
    this.chassisGroup.add(this.diffBarMesh, diffPivot);

    // 2. Rocker L/R and Bogie L/R tubular beams (exact SUS-6W-LAYOUT-v1 geometry)
    const toV3 = (rx: number, ry: number, rz: number) => {
      const c = roverToLocal(rx, ry, rz);
      return new THREE.Vector3(c.x, c.y, c.z);
    };

    for (const side of ['L', 'R'] as const) {
      const sy = side === 'L' ? 1 : -1;
      const rGroup = side === 'L' ? this.rockerLGroup : this.rockerRGroup;
      const bGroup = side === 'L' ? this.bogieLGroup : this.bogieRGroup;

      // Rocker hub collar
      const rHub = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.12, 14), this.matJointSteel);
      rHub.rotation.z = Math.PI / 2;
      rGroup.add(rHub);

      // Front wheel steer top point relative to rocker pivot
      const pFrontTop = toV3(
        GEOM.steerX.front - GEOM.rockerPivot.x,
        sy * (GEOM.steerY.corner - GEOM.rockerPivot.y),
        GEOM.wheelRadius + 0.28 - GEOM.rockerPivot.z,
      );
      const pBogieRel = toV3(
        GEOM.bogiePivot.x - GEOM.rockerPivot.x,
        sy * (GEOM.bogiePivot.y - GEOM.rockerPivot.y),
        GEOM.bogiePivot.z - GEOM.rockerPivot.z,
      );
      const pFrontKnee = new THREE.Vector3(pFrontTop.x * 0.65, 0.04, pFrontTop.z * 0.72);
      rGroup.add(
        makeBeam(new THREE.Vector3(0, 0, 0), pFrontKnee, 0.032, this.matSuspBeam),
        makeBeam(pFrontKnee, pFrontTop, 0.030, this.matSuspBeam),
        makeBeam(new THREE.Vector3(0, 0, 0), pBogieRel, 0.032, this.matSuspBeam),
      );

      // Bogie hub collar
      const bHub = new THREE.Mesh(new THREE.CylinderGeometry(0.050, 0.050, 0.11, 14), this.matJointSteel);
      bHub.rotation.z = Math.PI / 2;
      bGroup.add(bHub);

      // Mid & Rear wheel steer top points relative to bogie pivot
      const pMidTop = toV3(
        GEOM.steerX.mid - GEOM.bogiePivot.x,
        sy * (GEOM.steerY.mid - GEOM.bogiePivot.y),
        GEOM.wheelRadius + 0.28 - GEOM.bogiePivot.z,
      );
      const pRearTop = toV3(
        GEOM.steerX.rear - GEOM.bogiePivot.x,
        sy * (GEOM.steerY.corner - GEOM.bogiePivot.y),
        GEOM.wheelRadius + 0.28 - GEOM.bogiePivot.z,
      );
      bGroup.add(
        makeBeam(new THREE.Vector3(0, 0, 0), pMidTop, 0.028, this.matSuspBeam),
        makeBeam(new THREE.Vector3(0, 0, 0), pRearTop, 0.028, this.matSuspBeam),
      );
    }

    // 3. 6 Independent Steering Knuckles / Forks + 6 Perseverance-style Metal Wheels
    const parentGroups: Record<string, THREE.Group> = {
      rockerL: this.rockerLGroup,
      rockerR: this.rockerRGroup,
      bogieL: this.bogieLGroup,
      bogieR: this.bogieRGroup,
    };

    const initialGeo = buildPerseveranceWheelGeometry(cfg.wheelWidthM, cfg.grouserHeightM, cfg.grouserCount);
    this.currentWidth = cfg.wheelWidthM;
    this.currentGrouserH = cfg.grouserHeightM;
    this.currentGrouserN = cfg.grouserCount;

    for (let i = 0; i < WHEEL_STATIONS.length; i++) {
      const st = WHEEL_STATIONS[i];
      const orig =
        st.parent === 'rockerL'
          ? { x: GEOM.rockerPivot.x, y: +GEOM.rockerPivot.y, z: GEOM.rockerPivot.z }
          : st.parent === 'rockerR'
            ? { x: GEOM.rockerPivot.x, y: -GEOM.rockerPivot.y, z: GEOM.rockerPivot.z }
            : st.parent === 'bogieL'
              ? { x: GEOM.bogiePivot.x, y: +GEOM.bogiePivot.y, z: GEOM.bogiePivot.z }
              : { x: GEOM.bogiePivot.x, y: -GEOM.bogiePivot.y, z: GEOM.bogiePivot.z };

      const steerPivot = new THREE.Group();
      const loc = roverToLocal(st.x - orig.x, st.y - orig.y, st.z - orig.z);
      steerPivot.position.set(loc.x, loc.y, loc.z);

      // Steering actuator housing + C-fork above the wheel
      const steerAct = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.11, 12), this.matJointSteel);
      steerAct.position.set(0, 0.28, 0);
      const forkTop = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.036, 0.055), this.matSuspBeam);
      forkTop.position.set(0, 0.25, 0);
      const forkLegIn = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.27, 0.05), this.matSuspBeam);
      forkLegIn.position.set(st.side === 'L' ? +0.135 : -0.135, 0.125, 0);
      steerPivot.add(steerAct, forkTop, forkLegIn);

      const spinGroup = new THREE.Group();
      const rimMesh = new THREE.Mesh(initialGeo.rimAndGrousers, this.matAlumRim);
      const spokeMesh = new THREE.Mesh(initialGeo.spokesAndHub, this.matTiSpoke);
      spinGroup.add(rimMesh, spokeMesh);
      steerPivot.add(spinGroup);

      parentGroups[st.parent].add(steerPivot);
      this.steerPivots.push(steerPivot);
      this.wheelSpinGroups.push(spinGroup);
      this.wheelRimMeshes.push(rimMesh);
      this.wheelSpokeMeshes.push(spokeMesh);
    }
  }

  /** Attach loaded lowarms_body_v8.glb into chassisGroup (offset so GLB Z=0.56 sits at chassis origin) */
  public attachGlbBody(model: THREE.Group): void {
    model.rotation.y = Math.PI / 2; // Blender +X fwd -> Three -Z fwd
    model.position.set(0, -GEOM.rockerPivot.z, 0); // GLB origin is ground Z=0, chassisGroup origin is Z=0.56
    this.chassisGroup.add(model);
  }

  /** Rebuild shared Perseverance wheel geometries when mitigation width / grouser settings change */
  public updateWheelGeometryIfChanged(cfg: MitigationConfig): void {
    if (
      Math.abs(cfg.wheelWidthM - this.currentWidth) < 1e-4 &&
      Math.abs(cfg.grouserHeightM - this.currentGrouserH) < 1e-4 &&
      cfg.grouserCount === this.currentGrouserN
    ) {
      return;
    }
    const next = buildPerseveranceWheelGeometry(cfg.wheelWidthM, cfg.grouserHeightM, cfg.grouserCount);
    const oldRim = this.wheelRimMeshes[0]?.geometry;
    const oldSpoke = this.wheelSpokeMeshes[0]?.geometry;
    for (let i = 0; i < 6; i++) {
      this.wheelRimMeshes[i].geometry = next.rimAndGrousers;
      this.wheelSpokeMeshes[i].geometry = next.spokesAndHub;
    }
    oldRim?.dispose();
    oldSpoke?.dispose();
    this.currentWidth = cfg.wheelWidthM;
    this.currentGrouserH = cfg.grouserHeightM;
    this.currentGrouserN = cfg.grouserCount;
  }

  /** Sync all articulated Three.js transforms from the cannon-es simulation */
  public syncFromSim(sim: RockerBogieSim): void {
    const copyBody = (g: THREE.Group, b: typeof sim.chassis) => {
      g.position.set(b.position.x, b.position.y, b.position.z);
      g.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
    };
    copyBody(this.chassisGroup, sim.chassis);
    copyBody(this.rockerLGroup, sim.rockerL);
    copyBody(this.rockerRGroup, sim.rockerR);
    copyBody(this.bogieLGroup, sim.bogieL);
    copyBody(this.bogieRGroup, sim.bogieR);

    const tel = sim.getTelemetry();
    // Rotate transverse differential bar in yaw proportional to L/R rocker split
    this.diffBarMesh.rotation.y = ((tel.rockerLDeg - tel.rockerRDeg) * Math.PI) / 180 * 0.6;

    // Update payload mass block visibility, size & vertical depth inside center through-hole
    if (tel.massCg.payloadMassKg > 1) {
      this.payloadMesh.visible = true;
      const frac = tel.massCg.payloadMassKg / 500;
      const sc = 0.55 + 0.45 * Math.cbrt(frac);
      this.payloadMesh.scale.set(sc, 0.5 + 0.6 * frac, sc);
      this.payloadMesh.position.y = tel.massCg.payloadCgZ - GEOM.rockerPivot.z;
    } else {
      this.payloadMesh.visible = false;
    }

    // Update 6 steering knuckles + 6 spinning wheels
    for (let i = 0; i < 6; i++) {
      // Rover +steer is CCW around +Z (Three +Y), so rotation.y = +steerRad
      this.steerPivots[i].rotation.y = tel.wheels[i].steerRad;
      // Forward spin around local X (-X forward rolling -> -spinRad)
      this.wheelSpinGroups[i].rotation.x = -tel.wheels[i].spinRad;
    }
  }
}
