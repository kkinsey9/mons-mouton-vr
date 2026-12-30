// Camera-attached VR Comfort Vignette (1 draw call, zero post-processing overhead for Quest 2 72 fps)
// Gently narrows peripheral FOV during yaw rotation or high-speed motion; fades cleanly to 0 at rest.
import * as THREE from 'three';

export class VRComfortVignette {
  public readonly mesh: THREE.Mesh;
  public enabled = true;
  private intensity = 0;
  private readonly uniforms = {
    uIntensity: { value: 0.0 },
  };

  constructor() {
    const geo = new THREE.PlaneGeometry(2, 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      fog: false,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv * 2.0 - 1.0;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uIntensity;
        varying vec2 vUv;
        void main() {
          float r = length(vUv);
          // Smooth tunnel edge that only closes in on the outer 35% of FOV
          float inner = mix(1.05, 0.56, uIntensity);
          float outer = mix(1.35, 1.02, uIntensity);
          float alpha = smoothstep(inner, outer, r) * uIntensity * 0.86;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(0.0, 0.0, 0.0, alpha);
        }
      `,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'vrComfortVignette';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 999;
    this.mesh.visible = false;
  }

  public update(omegaRadS: number, speedMs: number, inCockpitOrVR: boolean, dt: number): void {
    const target =
      this.enabled && inCockpitOrVR
        ? Math.min(1.0, Math.abs(omegaRadS) * 0.72 + Math.max(0, Math.abs(speedMs) - 1.2) * 0.14)
        : 0.0;
    const rate = target > this.intensity ? 7.5 : 4.0;
    this.intensity += (target - this.intensity) * (1 - Math.exp(-dt * rate));
    this.uniforms.uIntensity.value = this.intensity;
    this.mesh.visible = this.intensity > 0.008;
  }
}
