// Physically based lunar regolith reflectance: Lommel-Seeliger + Hapke Shadow-Hiding Opposition Surge (SHOE)
// Plus optional exact lunar spherical curvature drop (-d^2 / (2 * R_moon)) relative to rover XZ origin.
// Lightweight (~15 ALU ops in fragment shader) for Quest 2 72 fps.
import * as THREE from 'three';

export interface HapkeUniforms {
  uSunDir: { value: THREE.Vector3 };
  uCurvOrigin: { value: THREE.Vector2 };
  uCurvScale: { value: number }; // 1.0 = exact lunar curvature (R=1737.4 km), 0.0 = flat
  uOppositionStrength: { value: number }; // B0 ≈ 0.85 (Hapke 2012 highland regolith)
  uOppositionWidth: { value: number };    // h ≈ 0.065 rad (lunar porosity)
}

export function createHapkeUniforms(sunDir: THREE.Vector3): HapkeUniforms {
  return {
    uSunDir: { value: sunDir.clone().normalize() },
    uCurvOrigin: { value: new THREE.Vector2(0, 0) },
    uCurvScale: { value: 1.0 },
    uOppositionStrength: { value: 0.85 },
    uOppositionWidth: { value: 0.065 },
  };
}

/**
 * Patch a MeshStandardMaterial in-place with:
 * 1) Optional spherical lunar horizon curvature drop in vertex shader
 * 2) Lommel-Seeliger lunar phase law + Hapke Shadow-Hiding Opposition Surge (Heiligenschein) in fragment shader
 */
export function applyHapkeRegolithShader(
  mat: THREE.MeshStandardMaterial,
  uniforms: HapkeUniforms,
  opts: { applyCurvature?: boolean; tag?: string } = {}
): void {
  const applyCurv = opts.applyCurvature ?? false;
  mat.customProgramCacheKey = () => `hapke_lunar_v11_${applyCurv ? 'curv' : 'nocurv'}_${opts.tag || ''}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uCurvOrigin = uniforms.uCurvOrigin;
    shader.uniforms.uCurvScale = uniforms.uCurvScale;
    shader.uniforms.uOppositionStrength = uniforms.uOppositionStrength;
    shader.uniforms.uOppositionWidth = uniforms.uOppositionWidth;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec2 uCurvOrigin;
        uniform float uCurvScale;
        varying vec3 vHapkeWorldPos;
        `
      )
      .replace(
        '#include <project_vertex>',
        applyCurv
          ? `
        vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        vec4 hapkeWp = modelMatrix * mvPosition;
        vec2 curvD = hapkeWp.xz - uCurvOrigin;
        float curvDist2 = dot(curvD, curvD);
        // Exact lunar spherical curvature drop: dy = -d^2 / (2 * R_moon), R_moon = 1,737,400 m
        hapkeWp.y -= uCurvScale * curvDist2 / 3474800.0;
        vHapkeWorldPos = hapkeWp.xyz;
        mvPosition = viewMatrix * hapkeWp;
        gl_Position = projectionMatrix * mvPosition;
        `
          : `
        vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        vec4 hapkeWp = modelMatrix * mvPosition;
        vHapkeWorldPos = hapkeWp.xyz;
        mvPosition = viewMatrix * hapkeWp;
        gl_Position = projectionMatrix * mvPosition;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSunDir;
        uniform float uOppositionStrength;
        uniform float uOppositionWidth;
        varying vec3 vHapkeWorldPos;
        `
      )
      .replace(
        '#include <dithering_fragment>',
        `
        // Hapke / Lommel-Seeliger lunar regolith reflectance correction + Shadow-Hiding Opposition Surge (SHOE)
        {
          vec3 Vw = normalize(cameraPosition - vHapkeWorldPos);
          vec3 Lw = normalize(uSunDir);
          // Phase angle g between view vector and sun vector (0 = directly down-sun, opposition surge!)
          float cosG = clamp(dot(Vw, Lw), -1.0, 1.0);
          float g = acos(cosG);
          float halfTan = tan(min(g * 0.5, 1.52));
          // Hapke SHOE: B(g) = B0 / (1 + tan(g/2) / h)
          float shoe = uOppositionStrength / (1.0 + halfTan / max(uOppositionWidth, 0.01));
          // Lommel-Seeliger grazing lift: lunar dust stays brighter near terminator / grazing angles than Earth Lambertian
          float mu = max(Vw.y, 0.08);
          float mu0 = max(Lw.y, 0.02);
          float lsBoost = clamp(0.88 + 0.28 * (1.0 / (mu0 + mu + 0.45)), 0.85, 1.32);
          // Apply opposition surge & lunar backscatter only to lit pixels (preserves pitch-black lunar shadows)
          float litMask = smoothstep(0.015, 0.09, dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114)));
          gl_FragColor.rgb *= mix(1.0, lsBoost * (1.0 + 0.52 * shoe), litMask);
        }
        #include <dithering_fragment>
        `
      );
  };
  mat.needsUpdate = true;
}
