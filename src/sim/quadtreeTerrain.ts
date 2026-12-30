// Full-Mesa Adaptive Quadtree LOD Streaming Terrain (1,857.25 km^2 Mons Mouton Summit Mesa)
// Streams 65x65 Int16 height tiles from mesa_quadtree.bin (LOD 0 = 1024 m/px -> LOD 8 = 4.0 m/px native 3m NAC).
// Keeps Quest 2 frame budget (~20-28 active tiles, ~160k-220k tris, ~25 draw calls) and local 1/6 g physics queries.

import * as THREE from 'three';

export interface QuadTileMeta {
  k: string; // "lod_tx_tz"
  l: number; // lod 0..8
  x: number;
  z: number;
  o: number; // byte offset in mesa_quadtree.bin
  s: '3m_nac' | '5m_lola' | '10m_lola';
  mn: number;
  mx: number;
}

export interface MesaManifest {
  name: string;
  area_km2: number;
  origin_sps_m: { x: number; y: number; e0: number };
  centroid_latlon: { lat: number; lon: number };
  root_size_m: number;
  root_min_world: { x: number; z: number };
  grid_n: number;
  quant_m: number;
  counts_by_lod: Record<string, number>;
  tiles: QuadTileMeta[];
}

export interface TerrainSourceInfo {
  lod: number;
  resolutionM: number;
  source: '3m_nac' | '5m_lola' | '10m_lola';
}

const NOGO_DEG = 15.0;
const CAUTION_DEG = 12.0;

async function fetchBinaryWithBase64Fallback(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  const buf = await res.arrayBuffer();
  // Detect base64-encoded text copy on GitHub Pages text API (only ASCII base64 chars in first 64 bytes)
  const sample = new Uint8Array(buf, 0, Math.min(64, buf.byteLength));
  let isAsciiB64 = sample.length >= 16;
  for (let i = 0; i < sample.length; i++) {
    const c = sample[i];
    const ok = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47 || c === 61 || c === 10 || c === 13;
    if (!ok) { isAsciiB64 = false; break; }
  }
  if (!isAsciiB64) return buf;
  const txt = new TextDecoder().decode(buf).replace(/\s+/g, '');
  const bin = atob(txt);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8.buffer;
}

export class QuadtreeTerrain {
  public readonly group = new THREE.Group();
  public readonly manifest: MesaManifest;
  public readonly E0: number;
  public readonly rootSize: number;
  public readonly rootMinX: number;
  public readonly rootMinZ: number;
  public readonly gridN: number;

  private readonly binView: DataView;
  private readonly metaMap = new Map<string, QuadTileMeta>();
  private readonly heightCache = new Map<string, Float32Array>();
  private readonly meshCache = new Map<string, THREE.Mesh>();
  private readonly activeKeys = new Set<string>();
  private readonly matPlain: THREE.MeshStandardMaterial;
  private readonly matOverlay: THREE.MeshStandardMaterial;
  private overlayOn = true;
  private lastFocusX = 1e9;
  private lastFocusZ = 1e9;

  // Optional external height modifier (e.g. Obstacle Challenge small craters & steep pockets)
  public heightModifier: ((x: number, z: number) => number) | null = null;

  private constructor(manifest: MesaManifest, binBuf: ArrayBuffer, regolithTex: THREE.Texture) {
    this.manifest = manifest;
    this.E0 = manifest.origin_sps_m.e0;
    this.rootSize = manifest.root_size_m;
    this.rootMinX = manifest.root_min_world.x;
    this.rootMinZ = manifest.root_min_world.z;
    this.gridN = manifest.grid_n;
    this.binView = new DataView(binBuf);

    for (const t of manifest.tiles) this.metaMap.set(t.k, t);

    this.matPlain = new THREE.MeshStandardMaterial({
      map: regolithTex,
      roughness: 0.96,
      metalness: 0.0,
      color: 0xd8d8d6,
      side: THREE.DoubleSide,
    });
    this.matOverlay = new THREE.MeshStandardMaterial({
      map: regolithTex,
      vertexColors: true,
      roughness: 0.95,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
  }

  public static async load(baseUrl: string, regolithTex: THREE.Texture): Promise<QuadtreeTerrain> {
    const [manRes, binBuf] = await Promise.all([
      fetch(baseUrl + 'mesa_manifest.json').then((r) => {
        if (!r.ok) throw new Error('manifest http ' + r.status);
        return r.json() as Promise<MesaManifest>;
      }),
      Promise.all([0, 1, 2, 3].map((i) => fetchBinaryWithBase64Fallback(baseUrl + 'mesa_quadtree_' + i + '.bin'))).then((parts) => {
        const total = parts.reduce((acc, b) => acc + b.byteLength, 0);
        const merged = new Uint8Array(total);
        let off = 0;
        for (const b of parts) { merged.set(new Uint8Array(b), off); off += b.byteLength; }
        return merged.buffer;
      }),
    ]);
    return new QuadtreeTerrain(manRes, binBuf, regolithTex);
  }

  public getMaterials(): [THREE.MeshStandardMaterial, THREE.MeshStandardMaterial] {
    return [this.matPlain, this.matOverlay];
  }

  public setOverlay(on: boolean): void {
    this.overlayOn = on;
    const mat = on ? this.matOverlay : this.matPlain;
    for (const m of this.meshCache.values()) m.material = mat;
  }

  public inBounds(x: number, z: number, margin = 40): boolean {
    return (
      x >= this.rootMinX + margin &&
      x <= this.rootMinX + this.rootSize - margin &&
      z >= this.rootMinZ + margin &&
      z <= this.rootMinZ + this.rootSize - margin
    );
  }

  /** Decode a tile's 65x65 Int16 heights into a cached Float32Array (meters relative to E0) */
  private getHeights(meta: QuadTileMeta): Float32Array {
    let arr = this.heightCache.get(meta.k);
    if (arr) return arr;
    const count = this.gridN * this.gridN;
    arr = new Float32Array(count);
    const q = this.manifest.quant_m;
    let off = meta.o;
    for (let i = 0; i < count; i++, off += 2) {
      arr[i] = this.binView.getInt16(off, true) * q;
    }
    this.heightCache.set(meta.k, arr);
    return arr;
  }

  /** Find finest available tile in the quadtree covering world (x, z) */
  private findFinestTile(x: number, z: number): QuadTileMeta {
    const nx = Math.max(0, Math.min(0.999999, (x - this.rootMinX) / this.rootSize));
    const nz = Math.max(0, Math.min(0.999999, (z - this.rootMinZ) / this.rootSize));
    for (let lod = 8; lod >= 0; lod--) {
      const n = 1 << lod;
      const tx = Math.floor(nx * n);
      const tz = Math.floor(nz * n);
      const meta = this.metaMap.get(`${lod}_${tx}_${tz}`);
      if (meta) return meta;
    }
    return this.metaMap.get('0_0_0')!;
  }

  public sourceAt(x: number, z: number): TerrainSourceInfo {
    const meta = this.findFinestTile(x, z);
    const sz = this.rootSize / (1 << meta.l);
    return {
      lod: meta.l,
      resolutionM: sz / (this.gridN - 1),
      source: meta.s,
    };
  }

  /** Exact bilinear terrain height (meters relative to E0) from finest loaded quadtree tile + challenge modifier */
  public heightAt(x: number, z: number): number {
    const meta = this.findFinestTile(x, z);
    const hArr = this.getHeights(meta);
    const n = 1 << meta.l;
    const sz = this.rootSize / n;
    const x0 = this.rootMinX + meta.x * sz;
    const z0 = this.rootMinZ + meta.z * sz;
    const cells = this.gridN - 1;
    const fc = Math.max(0, Math.min(cells - 0.0001, ((x - x0) / sz) * cells));
    const fr = Math.max(0, Math.min(cells - 0.0001, ((z - z0) / sz) * cells));
    const c0 = Math.floor(fc), r0 = Math.floor(fr);
    const tx = fc - c0, tz = fr - r0;
    const N = this.gridN;
    const h00 = hArr[r0 * N + c0];
    const h10 = hArr[r0 * N + c0 + 1];
    const h01 = hArr[(r0 + 1) * N + c0];
    const h11 = hArr[(r0 + 1) * N + c0 + 1];
    const base = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
    return this.heightModifier ? base + this.heightModifier(x, z) : base;
  }

  public normalAt(x: number, z: number): { x: number; y: number; z: number } {
    const eps = 0.6;
    const dhx = (this.heightAt(x + eps, z) - this.heightAt(x - eps, z)) / (2 * eps);
    const dhz = (this.heightAt(x, z + eps) - this.heightAt(x, z - eps)) / (2 * eps);
    const len = Math.hypot(dhx, 1, dhz);
    return { x: -dhx / len, y: 1 / len, z: -dhz / len };
  }

  public slopeAt(x: number, z: number): number {
    const n = this.normalAt(x, z);
    return (Math.acos(Math.max(-1, Math.min(1, n.y))) * 180) / Math.PI;
  }

  /** Build Three.js mesh for a quadtree tile with GO/NO-GO slope vertex colors */
  private getOrBuildMesh(meta: QuadTileMeta): THREE.Mesh {
    let mesh = this.meshCache.get(meta.k);
    if (mesh) return mesh;

    const hArr = this.getHeights(meta);
    const N = this.gridN;
    const cells = N - 1;
    const n = 1 << meta.l;
    const sz = this.rootSize / n;
    const cellM = sz / cells;
    const x0 = this.rootMinX + meta.x * sz;
    const z0 = this.rootMinZ + meta.z * sz;

    const geo = new THREE.PlaneGeometry(sz, sz, cells, cells);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    // Repeat regolith texture at consistent world scale (~10 m per tile)
    const uvScale = Math.max(1, sz / 12);
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const i = r * N + c;
        const wx = x0 + c * cellM, wz = z0 + r * cellM;
        const dy = this.heightModifier ? this.heightModifier(wx, wz) : 0;
        pos.setY(i, hArr[i] + dy);
        uv.setXY(i, (c / cells) * uvScale, (r / cells) * uvScale);

        // Local slope for GO/NO-GO vertex color
        const cL = Math.max(0, c - 1), cR = Math.min(cells, c + 1);
        const rU = Math.max(0, r - 1), rD = Math.min(cells, r + 1);
        const dhx = (hArr[r * N + cR] - hArr[r * N + cL]) / ((cR - cL) * cellM);
        const dhz = (hArr[rD * N + c] - hArr[rU * N + c]) / ((rD - rU) * cellM);
        const sl = (Math.atan(Math.hypot(dhx, dhz)) * 180) / Math.PI;
        if (sl > NOGO_DEG) {
          colors[i * 3] = 0.96; colors[i * 3 + 1] = 0.34; colors[i * 3 + 2] = 0.28;
        } else if (sl > CAUTION_DEG) {
          colors[i * 3] = 0.95; colors[i * 3 + 1] = 0.78; colors[i * 3 + 2] = 0.34;
        } else {
          colors[i * 3] = 0.74; colors[i * 3 + 1] = 0.88; colors[i * 3 + 2] = 0.78;
        }
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    mesh = new THREE.Mesh(geo, this.overlayOn ? this.matOverlay : this.matPlain);
    mesh.position.set(x0 + sz / 2, 0, z0 + sz / 2);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = meta.l >= 6;
    this.meshCache.set(meta.k, mesh);
    return mesh;
  }

  /**
   * Adaptive quadtree LOD selection around (focusX, focusZ).
   * Splits a node if its 4 children exist and distance < 1.85 * tileSize.
   * Keeps active tile count around ~20-32 tiles (~160k-250k tris, Quest 2 safe).
   */
  public updateLOD(focusX: number, focusZ: number, force = false, vrMode = false): number {
    if (!force && Math.hypot(focusX - this.lastFocusX, focusZ - this.lastFocusZ) < 18) {
      return this.activeKeys.size;
    }
    this.lastFocusX = focusX;
    this.lastFocusZ = focusZ;

    const nextKeys = new Set<string>();

    const visit = (lod: number, tx: number, tz: number) => {
      const k = `${lod}_${tx}_${tz}`;
      const meta = this.metaMap.get(k);
      if (!meta) return;

      const sz = this.rootSize / (1 << lod);
      const cx = this.rootMinX + (tx + 0.5) * sz;
      const cz = this.rootMinZ + (tz + 0.5) * sz;
      const dist = Math.hypot(cx - focusX, cz - focusZ);

      // Check if we should subdivide (all 4 children present and close enough)
      const splitFactor = vrMode ? 0.78 : 0.92;
      if (lod < 8 && dist < sz * splitFactor) {
        const c00 = this.metaMap.has(`${lod + 1}_${tx * 2}_${tz * 2}`);
        const c10 = this.metaMap.has(`${lod + 1}_${tx * 2 + 1}_${tz * 2}`);
        const c01 = this.metaMap.has(`${lod + 1}_${tx * 2}_${tz * 2 + 1}`);
        const c11 = this.metaMap.has(`${lod + 1}_${tx * 2 + 1}_${tz * 2 + 1}`);
        if (c00 && c10 && c01 && c11) {
          visit(lod + 1, tx * 2, tz * 2);
          visit(lod + 1, tx * 2 + 1, tz * 2);
          visit(lod + 1, tx * 2, tz * 2 + 1);
          visit(lod + 1, tx * 2 + 1, tz * 2 + 1);
          return;
        }
      }
      nextKeys.add(k);
    };

    visit(0, 0, 0);

    // Hide deactivated tiles
    for (const oldK of this.activeKeys) {
      if (!nextKeys.has(oldK)) {
        const m = this.meshCache.get(oldK);
        if (m) m.visible = false;
      }
    }
    // Show/attach newly active tiles
    for (const newK of nextKeys) {
      const meta = this.metaMap.get(newK)!;
      const m = this.getOrBuildMesh(meta);
      if (!m.parent) this.group.add(m);
      m.visible = true;
    }

    this.activeKeys.clear();
    for (const k of nextKeys) this.activeKeys.add(k);

    // Evict distant unused meshes if cache grows beyond 72 tiles (keeps GPU RAM tiny on Quest 2)
    if (this.meshCache.size > 72) {
      for (const [k, m] of this.meshCache.entries()) {
        if (!this.activeKeys.has(k)) {
          this.group.remove(m);
          m.geometry.dispose();
          this.meshCache.delete(k);
          if (this.meshCache.size <= 56) break;
        }
      }
    }

    return this.activeKeys.size;
  }

  public rebuildActiveMeshes(): void {
    for (const k of this.activeKeys) {
      const m = this.meshCache.get(k);
      if (m) { this.group.remove(m); m.geometry.dispose(); this.meshCache.delete(k); }
    }
    this.updateLOD(this.lastFocusX, this.lastFocusZ, true);
  }

  public getActiveTileCount(): number {
    return this.activeKeys.size;
  }
}
