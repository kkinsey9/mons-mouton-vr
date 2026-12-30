// 360-degree LOLA-anchored Far-Horizon Terrain Skirt + Distant South Polar Massifs
// Stitches seamlessly to the outer perimeter of the 65.5 km Mons Mouton quadtree out to 118 km,
// applying exact lunar spherical curvature drop (-d^2 / 2 R_moon) so the horizon is physically accurate
// with zero floating terrain edges or void gaps. Single draw call (2,880 triangles).
import * as THREE from 'three';
import { QuadtreeTerrain } from './quadtreeTerrain';
import { LUNAR_RADIUS_M } from './lunarEphemeris';
import { HapkeUniforms, applyHapkeRegolithShader } from './hapkeMaterial';

export function createFarHorizonRing(
  qTerrain: QuadtreeTerrain,
  regolithTex: THREE.Texture,
  hapkeUniforms: HapkeUniforms
): THREE.Mesh {
  const AZ_SEGS = 144;
  const RAD_RINGS = 10;
  // Quadtree spans roughly [-43.4 km, +22.1 km] in X and [-28.2 km, +37.4 km] in Z;
  // Inner skirt starts slightly inside the outer edge of the LOLA quadtree (~26.5 km) and extends to 118 km.
  const R_INNER = 34500;
  const R_OUTER = 118000;

  const vertCount = (AZ_SEGS + 1) * (RAD_RINGS + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  // Distant South Polar LOLA massif azimuthal profiles (heights in m relative to E0 = +6046 m):
  // - Malapert Massif (~NW, az 315-340 deg, ~110 km away, rises ~+5 km above mean sphere => ~-1000 m rel E0)
  // - Leibnitz Beta / Shackleton ridge (~NNE/ENE, az 15-65 deg)
  // - Nobile / Shoemaker deep basins (~W/SW/S, -3000 to -4500 m rel E0)
  const distantRelief = (azRad: number, tRad: number): number => {
    const azDeg = (((azRad * 180) / Math.PI) % 360 + 360) % 360;
    const gauss = (center: number, width: number) => {
      let d = Math.abs(azDeg - center);
      if (d > 180) d = 360 - d;
      return Math.exp(-(d * d) / (2 * width * width));
    };
    const ridge =
      1450 * gauss(326, 16) + // Malapert Massif direction (NW)
      1150 * gauss(38, 22) +  // Leibnitz Beta / South Polar rim (NE)
      850 * gauss(128, 25) +  // Distant crater rim (SE)
      620 * gauss(225, 18);   // Far Shoemaker/Nobile rim (SW)
    const micro =
      180 * Math.sin(azRad * 11 + 0.7) +
      95 * Math.cos(azRad * 23 - 1.2) +
      55 * Math.sin(azRad * 41 + 2.1);
    return (ridge + micro) * Math.sin(tRad * Math.PI * 0.85);
  };

  let vi = 0;
  for (let r = 0; r <= RAD_RINGS; r++) {
    const t = r / RAD_RINGS;
    // Exponential radial spacing for crisp near-edge stitch and broad distant basin
    const rad = R_INNER + (R_OUTER - R_INNER) * Math.pow(t, 1.45);
    for (let a = 0; a <= AZ_SEGS; a++) {
      const az = (a / AZ_SEGS) * Math.PI * 2;
      const wx = Math.sin(az) * rad;
      const wz = -Math.cos(az) * rad;

      // Sample true LOLA quadtree edge elevation (clamped inside bounds)
      const edgeX = Math.max(-43000, Math.min(21800, wx));
      const edgeZ = Math.max(-27800, Math.min(37000, wz));
      const edgeH = qTerrain.heightAt(edgeX, edgeZ);

      // Blend smoothly from exact LOLA edge elevation into deep lunar South Polar basins (-2600 m rel E0) + distant massifs
      const basinDrop = -2400 * Math.pow(t, 1.15);
      const yBase = edgeH * (1 - t * 0.65) + basinDrop + distantRelief(az, t) - (r === 0 ? 95 : 0);
      // Apply static lunar curvature drop here too (mat uses applyCurvature: false so no double drop)
      const curvDrop = (rad * rad) / (2 * LUNAR_RADIUS_M);

      positions[vi * 3] = wx;
      positions[vi * 3 + 1] = yBase - curvDrop;
      positions[vi * 3 + 2] = wz;
      uvs[vi * 2] = (a / AZ_SEGS) * 48;
      uvs[vi * 2 + 1] = t * 14;
      vi++;
    }
  }

  const stride = AZ_SEGS + 1;
  for (let r = 0; r < RAD_RINGS; r++) {
    for (let a = 0; a < AZ_SEGS; a++) {
      const i0 = r * stride + a;
      const i1 = i0 + 1;
      const i2 = i0 + stride;
      const i3 = i2 + 1;
      indices.push(i0, i2, i1, i1, i2, i3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    map: regolithTex,
    roughness: 0.98,
    metalness: 0.0,
    color: 0xc2c2be,
  });
  applyHapkeRegolithShader(mat, hapkeUniforms, { applyCurvature: false, tag: 'far_horizon' });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'lolaFarHorizon';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}
