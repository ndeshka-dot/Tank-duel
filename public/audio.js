// Procedural 2009-style arcade sound effects via WebAudio (no external files)

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.noiseBuffer = null;
  }

  ensure() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      const len = this.ctx.sampleRate * 1.5;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  toggle() {
    this.muted = !this.muted;
    if (!this.muted) this.ensure();
    return this.muted;
  }

  noise(dur, gain, filterFreq, filterType = 'lowpass', attack = 0.002) {
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const flt = ctx.createBiquadFilter();
    flt.type = filterType;
    flt.frequency.setValueAtTime(filterFreq, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(flt).connect(g).connect(ctx.destination);
    src.start(t);
    src.stop(t + dur + 0.02);
    return { src, flt, g, t };
  }

  tone(freqFrom, freqTo, dur, gain, type = 'sine', delay = 0) {
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freqFrom, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqTo), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  fire(power = false) {
    this.noise(power ? 0.32 : 0.19, power ? 0.30 : 0.20, power ? 1100 : 1600);
    this.tone(power ? 150 : 190, power ? 38 : 48, power ? 0.30 : 0.19, power ? 0.30 : 0.20, 'triangle');
    if (power) this.tone(420, 90, 0.14, 0.09, 'sawtooth');
  }

  railgun(power = false, charge = 1) {
    const s = 0.4 + 0.6 * Math.min(1, Math.max(0, charge ?? 1));
    this.noise(0.30 * s, power ? 0.32 : 0.22, power ? 2600 : 1900, 'highpass');
    this.tone(power ? 1650 : 1250, 55, 0.30 * s, power ? 0.22 : 0.16, 'sawtooth');
    this.tone(95, 38, 0.32 * s, 0.18, 'square');
  }

  chargeTone(level = 0) {
    this.tone(240 + level * 720, 320 + level * 800, 0.09, 0.045, 'sine');
  }

  bounce() {
    this.tone(1300 + Math.random() * 400, 520, 0.09, 0.055, 'square');
    this.noise(0.06, 0.04, 3200, 'bandpass');
  }

  hit() {
    this.noise(0.14, 0.16, 900);
    this.tone(110, 45, 0.14, 0.16, 'square');
  }

  explosion(big = false) {
    this.noise(big ? 0.85 : 0.48, big ? 0.38 : 0.24, big ? 750 : 1000);
    this.tone(big ? 95 : 120, 26, big ? 0.75 : 0.42, big ? 0.36 : 0.22, 'sawtooth');
    if (big) this.tone(60, 22, 0.9, 0.28, 'sine');
  }

  pickup(kind) {
    const base = kind === 'repair' ? 520 : kind === 'energy' ? 660 : 780;
    this.tone(base, base * 1.25, 0.09, 0.09, 'triangle', 0);
    this.tone(base * 1.25, base * 1.6, 0.11, 0.09, 'triangle', 0.08);
    this.tone(base * 1.6, base * 2, 0.14, 0.07, 'triangle', 0.17);
  }

  click() { this.tone(660, 440, 0.05, 0.06, 'square'); }
  countdown(final = false) { this.tone(final ? 880 : 440, final ? 1100 : 440, final ? 0.22 : 0.10, 0.09, 'triangle'); }
  win() {
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, f, 0.22, 0.1, 'triangle', i * 0.11));
  }
  lose() {
    [392, 330, 262, 196].forEach((f, i) => this.tone(f, f * 0.96, 0.26, 0.09, 'sawtooth', i * 0.13));
  }
}
