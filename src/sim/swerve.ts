// 6-Wheel Independent 360° Swerve Drive Kinematics
// Modes: Free Swerve, Crab, Spin in Place, Double-Ackermann

import { WHEEL_STATIONS } from './config';

export type SwerveMode = 'FREE' | 'CRAB' | 'SPIN' | 'ACKERMANN';

export const SWERVE_MODES: readonly SwerveMode[] = ['FREE', 'CRAB', 'SPIN', 'ACKERMANN'] as const;

export const SWERVE_MODE_LABELS: Record<SwerveMode, string> = {
  FREE: 'FREE SWERVE',
  CRAB: 'CRAB DRIVE',
  SPIN: 'SPIN IN PLACE',
  ACKERMANN: 'DBL-ACKERMANN',
};

export interface SwerveWheelCommand {
  steerRad: number;   // continuous 360° steer angle in rover frame (0 = +X forward, +CCW toward +Y left)
  speedMps: number;   // commanded wheel circumferential speed (m/s, signed)
}

function wrapPi(a: number): number {
  let r = (a + Math.PI) % (2 * Math.PI);
  if (r < 0) r += 2 * Math.PI;
  return r - Math.PI;
}

/**
 * Compute per-wheel 360° steer angle and speed for the 6 independent swerve modules.
 * Rover frame: vx (+forward), vy (+left), omega (+CCW yaw rad/s).
 */
export function computeSwerveCommands(
  mode: SwerveMode,
  vxCmd: number,
  vyCmd: number,
  omegaCmd: number,
  prevSteerRad: readonly number[],
): SwerveWheelCommand[] {
  let vx = vxCmd;
  let vy = vyCmd;
  let omega = omegaCmd;

  if (mode === 'CRAB') {
    omega = 0; // hold body yaw while translating at any heading
  } else if (mode === 'SPIN') {
    vx = 0;
    vy = 0;
    // Allow either yaw stick or strafe/steer stick to spin in place
    if (Math.abs(omega) < 0.02 && Math.abs(vyCmd) > 0.02) omega = vyCmd * 0.7;
  } else if (mode === 'ACKERMANN') {
    vy = 0; // classic curved Ackermann around ICR on Y axis
    // If user steers with A/D (vyCmd) when omega is 0, map vyCmd into curvature omega
    if (Math.abs(omega) < 0.02 && Math.abs(vyCmd) > 0.02) omega = vyCmd * 0.55;
  }

  const idle = Math.hypot(vx, vy) < 0.015 && Math.abs(omega) < 0.015;
  const out: SwerveWheelCommand[] = [];

  for (let i = 0; i < WHEEL_STATIONS.length; i++) {
    const st = WHEEL_STATIONS[i];
    const prev = prevSteerRad[i] ?? 0;

    if (idle) {
      if (mode === 'SPIN') {
        // Pre-align wheels tangent to spin circle so spin mode is visually unmistakable
        const target = Math.atan2(st.x, -st.y);
        out.push({ steerRad: target, speedMps: 0 });
      } else {
        out.push({ steerRad: prev, speedMps: 0 });
      }
      continue;
    }

    // Wheel ground velocity vector in rover frame: v_i = (vx - omega * y_i, vy + omega * x_i)
    const wvx = vx - omega * st.y;
    const wvy = vy + omega * st.x;
    let speed = Math.hypot(wvx, wvy);
    let angle = Math.atan2(wvy, wvx);

    // Continuous 360° shortest-path steer with drive reversal if flipping > 95° is faster
    const diff = wrapPi(angle - prev);
    if (Math.abs(diff) > (95 * Math.PI) / 180) {
      angle = wrapPi(angle + Math.PI);
      speed = -speed;
    }

    out.push({ steerRad: angle, speedMps: speed });
  }

  return out;
}
