// Structure-borne spatial audio for airless lunar rover (Web Audio API, zero external assets)
// On the Moon there is NO air -> zero wind, zero airborne sound. All sound is conducted through
// the rover chassis, wheels, and pressurized suit/seat:
//   1. 6-wheel BLDC traction motor harmonic whine (panned left/right, pitch follows RPM)
//   2. Swerve steer actuator servo hum
//   3. Structure-borne grouser-on-regolith crunch/rumble (modulated at 24 grousers/rev)
//   4. Suspension bump mechanical thud on wheel load spikes
//   5. Quiet cockpit avionics / pressurized-suit life-support hum
import { GEOM } from './config';

export class LunarRoverAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private motorOscL: OscillatorNode | null = null;
  private motorOscR: OscillatorNode | null = null;
  private motorGain: GainNode | null = null;
  private steerOsc: OscillatorNode | null = null;
  private steerGain: GainNode | null = null;
  private rumbleGain: GainNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private suitGain: GainNode | null = null;
  private muted = false;
  private initialized = false;
  private prevLoadSum = 0;
  private grouserPhase = 0;

  public get isMuted(): boolean {
    return this.muted;
  }

  public get isActive(): boolean {
    return this.initialized && !this.muted && this.ctx?.state === 'running';
  }

  public unlock(): void {
    if (typeof window === 'undefined') return;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;

    if (!this.initialized) {
      try {
        const ctx = new AC();
        this.ctx = ctx;
        const master = ctx.createGain();
        master.gain.value = this.muted ? 0 : 0.32;
        master.connect(ctx.destination);
        this.masterGain = master;

        // 1. Dual stereo-panned BLDC traction motor harmonic whine (left & right bogie banks)
        const motorGain = ctx.createGain();
        motorGain.gain.value = 0.0;
        const motorFilter = ctx.createBiquadFilter();
        motorFilter.type = 'bandpass';
        motorFilter.frequency.value = 420;
        motorFilter.Q.value = 2.5;
        motorGain.connect(motorFilter);
        motorFilter.connect(master);
        this.motorGain = motorGain;

        const panL = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        const panR = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        if (panL) { panL.pan.value = -0.45; panL.connect(motorGain); }
        if (panR) { panR.pan.value = +0.45; panR.connect(motorGain); }

        const oscL = ctx.createOscillator();
        oscL.type = 'triangle';
        oscL.frequency.value = 110;
        oscL.connect(panL || motorGain);
        oscL.start();
        this.motorOscL = oscL;

        const oscR = ctx.createOscillator();
        oscR.type = 'sawtooth';
        oscR.frequency.value = 113;
        const rAtt = ctx.createGain();
        rAtt.gain.value = 0.35;
        oscR.connect(rAtt);
        rAtt.connect(panR || motorGain);
        oscR.start();
        this.motorOscR = oscR;

        // 2. Steer actuator servo hum
        const steerOsc = ctx.createOscillator();
        steerOsc.type = 'sine';
        steerOsc.frequency.value = 290;
        const steerGain = ctx.createGain();
        steerGain.gain.value = 0.0;
        steerOsc.connect(steerGain);
        steerGain.connect(master);
        steerOsc.start();
        this.steerOsc = steerOsc;
        this.steerGain = steerGain;

        // 3. Structure-borne regolith grouser rumble (filtered white noise buffer)
        const bufLen = ctx.sampleRate * 2;
        const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
        const data = noiseBuf.getChannelData(0);
        for (let i = 0; i < bufLen; i++) data[i] = Math.random() * 2 - 1;
        const noiseSrc = ctx.createBufferSource();
        noiseSrc.buffer = noiseBuf;
        noiseSrc.loop = true;

        const rumbleFilter = ctx.createBiquadFilter();
        rumbleFilter.type = 'lowpass';
        rumbleFilter.frequency.value = 140;
        rumbleFilter.Q.value = 1.6;
        const rumbleGain = ctx.createGain();
        rumbleGain.gain.value = 0.0;
        noiseSrc.connect(rumbleFilter);
        rumbleFilter.connect(rumbleGain);
        rumbleGain.connect(master);
        noiseSrc.start();
        this.rumbleFilter = rumbleFilter;
        this.rumbleGain = rumbleGain;

        // 4. Subtle cockpit avionics / pressurized-suit life-support hum
        const suitOsc = ctx.createOscillator();
        suitOsc.type = 'sine';
        suitOsc.frequency.value = 118;
        const suitGain = ctx.createGain();
        suitGain.gain.value = 0.018;
        suitOsc.connect(suitGain);
        suitGain.connect(master);
        suitOsc.start();
        this.suitGain = suitGain;

        this.initialized = true;
      } catch {
        // Headless / restricted audio environments safely no-op
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.32, this.ctx.currentTime, 0.05);
    }
  }

  public toggleMute(): boolean {
    if (!this.initialized) this.unlock();
    this.setMuted(!this.muted);
    return this.muted;
  }

  private triggerSuspensionThud(strength: number): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(78 + Math.min(35, strength * 25), now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.14);
    g.gain.setValueAtTime(Math.min(0.28, strength * 0.16), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public update(speedMs: number, steerRateRadS: number, wheelLoadSumN: number, inContactCount: number, dt: number): void {
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const spd = Math.abs(speedMs);

    // Motor harmonic pitch & gain
    const rpm = (spd / (2 * Math.PI * GEOM.wheelRadius)) * 60;
    const baseFreq = 95 + rpm * 3.1;
    this.motorOscL?.frequency.setTargetAtTime(baseFreq, now, 0.06);
    this.motorOscR?.frequency.setTargetAtTime(baseFreq * 1.015, now, 0.06);
    const mGain = spd > 0.04 ? Math.min(0.18, 0.02 + spd * 0.045) : 0.0;
    this.motorGain?.gain.setTargetAtTime(mGain, now, 0.08);

    // Steer servo hum
    const sMag = Math.min(1, Math.abs(steerRateRadS) * 1.4);
    this.steerOsc?.frequency.setTargetAtTime(270 + sMag * 160, now, 0.05);
    this.steerGain?.gain.setTargetAtTime(sMag > 0.05 ? sMag * 0.055 : 0.0, now, 0.06);

    // Structure-borne grouser crunch modulated at 24 grousers/rev
    const grouserHz = (GEOM.baseGrouserCount * spd) / (2 * Math.PI * GEOM.wheelRadius);
    this.grouserPhase += grouserHz * dt * Math.PI * 2;
    const pulse = 0.72 + 0.28 * Math.sin(this.grouserPhase);
    const contactFactor = inContactCount / 6;
    const rGain = spd > 0.05 ? Math.min(0.26, spd * 0.085 * contactFactor) * pulse : 0.0;
    this.rumbleGain?.gain.setTargetAtTime(rGain, now, 0.05);
    this.rumbleFilter?.frequency.setTargetAtTime(95 + spd * 55, now, 0.08);

    // Suspension mechanical thud on sudden load spike
    const loadDelta = Math.abs(wheelLoadSumN - this.prevLoadSum);
    this.prevLoadSum = wheelLoadSumN;
    if (loadDelta > 160 && spd > 0.15) {
      this.triggerSuspensionThud((loadDelta - 160) / 300);
    }

    if (this.suitGain) {
      this.suitGain.gain.setTargetAtTime(0.016, now, 0.2);
    }
  }
}
