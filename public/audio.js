// Procedural 2009-style arcade sound effects via WebAudio (no external files)

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.noiseBuffer = null;
    this.samples = {};
    this.sampleTried = {};
    this.master = null;
    this.engineOn = false;
    this.wasMoving = false;
    this.loopsStarted = false;
    this.idleGain = null; this.driveGain = null; this.turretGain = null;
    this.idleSrc = null; this.driveSrc = null; this.turretSrc = null;
    this.idleOsc = null; this.driveOsc = null; this.driveNoiseSrc = null;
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
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 1;
      this.master.connect(this.ctx.destination);
      this.loadSamples();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  out() {
    return this.master || (this.ctx && this.ctx.destination);
  }

  toggle() {
    this.muted = !this.muted;
    if (!this.muted) this.ensure();
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.03);
    }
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
    src.connect(flt).connect(g).connect(this.master || ctx.destination);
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
    osc.connect(g).connect(this.master || ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  fire(power = false) {
    this.noise(power ? 0.32 : 0.19, power ? 0.30 : 0.20, power ? 1100 : 1600);
    this.tone(power ? 150 : 190, power ? 38 : 48, power ? 0.30 : 0.19, power ? 0.30 : 0.20, 'triangle');
    if (power) this.tone(420, 90, 0.14, 0.09, 'sawtooth');
  }

  // Authentic Tanki recordings live in public/sounds/ (see README.txt there).
  // Anything missing falls back to synthesized sounds below.
  loadSamples() {
    const defs = {
      railgun: 'sounds/railgun-shot.mp3',      // выстрел рельсы
      idle: 'sounds/engine-idle.mp3',          // танк стоит на месте
      engineMove: 'sounds/engine-start-move.mp3', // танк начал ехать
      drive: 'sounds/engine-drive.mp3',        // танк едет (loop)
      engineStart: 'sounds/engine-start.mp3',  // двигатель запущен
      engineStop: 'sounds/engine-stop.mp3',    // двигатель остановлен
    };
    for (const [key, url] of Object.entries(defs)) this.loadSample(key, url);
  }

  loadSample(key, url) {
    if (this.samples[key] || this.sampleTried[key] || !this.ctx) return;
    this.sampleTried[key] = true;
    fetch(url)
      .then(r => { if (!r.ok) throw new Error('no sample ' + url); return r.arrayBuffer(); })
      .then(ab => this.ctx.decodeAudioData(ab))
      .then(buf => {
        this.samples[key] = buf;
        if (this.loopsStarted) this.startLoops(); // upgrade synth loops to recordings
      })
      .catch(() => {});
  }

  playOneShot(key, vol = 1, synth = null, opts = {}) {
    const ctx = this.ensure();
    if (!ctx) return false;
    const buf = this.samples[key];
    if (buf) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      const t0 = ctx.currentTime;
      if (opts.dur) {
        g.gain.setValueAtTime(vol, t0);
        g.gain.linearRampToValueAtTime(0.0001, t0 + opts.dur);
        src.connect(g).connect(this.out());
        src.start(t0, opts.offset || 0);
        src.stop(t0 + opts.dur + 0.05);
      } else {
        g.gain.value = vol;
        src.connect(g).connect(this.out());
        src.start(t0, opts.offset || 0);
      }
      return true;
    }
    if (synth) synth(vol);
    return false;
  }

  synthStarter(v = 1) {
    this.tone(38, 58, 0.55, 0.16 * v, 'square');
    this.noise(0.5, 0.08 * v, 300, 'lowpass');
    this.tone(95, 70, 0.18, 0.10 * v, 'triangle', 0.5);
  }

  synthRev(v = 1) {
    this.tone(68, 155, 0.45, 0.13 * v, 'sawtooth');
    this.noise(0.4, 0.06 * v, 900, 'lowpass');
  }

  synthStop(v = 1) {
    this.tone(125, 38, 0.55, 0.13 * v, 'sawtooth');
    this.noise(0.45, 0.06 * v, 500, 'lowpass');
  }

  startLoops() {
    if (!this.ctx) return;
    if (this.loopsStarted && this.idleGain) {
      // Loops already running: only upgrade a synth loop whose recording
      // has since loaded (samples decode async, engine may start earlier).
      const ctx = this.ctx;
      const loopBuffer = (key, gainNode) => {
        const src = ctx.createBufferSource();
        src.buffer = this.samples[key];
        src.loop = true;
        src.connect(gainNode);
        src.start();
        return src;
      };
      if (this.samples.idle && !this.idleSrc) {
        if (this.idleOsc) { try { this.idleOsc.stop(); this.idleOsc.disconnect(); } catch (e) {} this.idleOsc = null; }
        this.idleSrc = loopBuffer('idle', this.idleGain);
      }
      if (this.samples.drive && !this.driveSrc) {
        if (this.driveOsc) { try { this.driveOsc.stop(); this.driveOsc.disconnect(); } catch (e) {} this.driveOsc = null; }
        if (this.driveNoiseSrc) { try { this.driveNoiseSrc.stop(); this.driveNoiseSrc.disconnect(); } catch (e) {} this.driveNoiseSrc = null; }
        this.driveSrc = loopBuffer('drive', this.driveGain);
      }
      return;
    }
    this.loopsStarted = true;
    const ctx = this.ctx;
    const mkGain = () => {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.out());
      return g;
    };
    this.idleGain = mkGain();
    this.driveGain = mkGain();

    const loopBuffer = (key, gainNode) => {
      const src = ctx.createBufferSource();
      src.buffer = this.samples[key];
      src.loop = true;
      src.connect(gainNode);
      src.start();
      return src;
    };

    // Idle loop (or synthesized rumble)
    if (this.samples.idle) {
      this.idleSrc = loopBuffer('idle', this.idleGain);
    } else {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 52;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 220;
      o.connect(f).connect(this.idleGain);
      o.start();
      this.idleOsc = o;
    }

    // Driving loop (or synthesized engine + road noise)
    if (this.samples.drive) {
      this.driveSrc = loopBuffer('drive', this.driveGain);
    } else {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 84;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 540;
      o.connect(f).connect(this.driveGain);
      o.start();
      this.driveOsc = o;
      const n = ctx.createBufferSource();
      this.driveNoiseSrc = n;
      n.buffer = this.noiseBuffer;
      n.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 700;
      bp.Q.value = 0.7;
      const ng = ctx.createGain();
      ng.gain.value = 0.35;
      n.connect(bp).connect(ng).connect(this.driveGain);
      n.start();
    }

  }

  // Drives engine + turret loops from the own tank's live state.
  updateEngine(st) {
    const ctx = this.ensure();
    if (!ctx) return;
    const on = !!st.on;
    if (on && !this.engineOn) {
      this.engineOn = true;
      this.startLoops();
      this.playOneShot('engineStart', 0.9, v => this.synthStarter(v));
    } else if (!on && this.engineOn) {
      this.engineOn = false;
      this.wasMoving = false;
      this.playOneShot('engineStop', 0.8, v => this.synthStop(v));
    }
    if (!this.loopsStarted) return;
    const t = ctx.currentTime;
    const speed = Math.abs(st.speed || 0);
    if (on && speed > 1.1 && !this.wasMoving) {
      this.wasMoving = true;
      this.playOneShot('engineMove', 0.55, v => this.synthRev(v), { dur: 1.7 });
    } else if (speed < 0.35) {
      this.wasMoving = false;
    }
    const moving = this.wasMoving || speed > 0.6;
    this.idleGain.gain.setTargetAtTime(on && !moving ? 0.09 : 0, t, 0.15);
    this.driveGain.gain.setTargetAtTime(on && moving ? 0.11 : 0, t, 0.22);
    const sf = Math.min(1, speed / 9.6);
    if (this.driveSrc) this.driveSrc.playbackRate.setTargetAtTime(0.78 + sf * 0.55, t, 0.2);
    if (this.driveOsc) this.driveOsc.frequency.setTargetAtTime(72 + sf * 68, t, 0.2);
    if (this.idleOsc && on) this.idleOsc.frequency.setTargetAtTime(50 + sf * 10, t, 0.3);
  }

  // Rising charge whine while the barrel warms up (demasks the shooter).
  warmupRailgun(power = false, own = true) {
    // Full authentic sequence at original speed: the recording's charge
    // (~1.05s) flows straight into the bang — no truncation/cut-off. The sim
    // warmup is 1.05s, so the shot event lands exactly on the hit.
    if (this.playOneShot('railgun', own ? 0.9 : 0.35, null)) {
      this.chargeStartedAt = performance.now();
      return;
    }
    // Fallback (sample not loaded yet): smooth rising whine, soft attack.
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    const dur = 1.05;
    const vol = own ? 0.16 : 0.06;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.09);
    g.gain.setValueAtTime(vol, t + dur - 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.02);
    g.connect(this.out());
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(180, t);
    o.frequency.exponentialRampToValueAtTime(1100, t + dur);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 2600;
    o.connect(f).connect(g);
    o.start(t);
    o.stop(t + dur + 0.05);
    this.noise(dur, vol * 0.35, 3800, 'highpass', 0.06);
  }

  railgun(power = false, charge = 1) {
    // If the full clip already started at warmup press, its bang is sounding
    // right now — don't play it twice, just add the low thump layer.
    const sinceCharge = this.chargeStartedAt ? performance.now() - this.chargeStartedAt : Infinity;
    if (this.samples.railgun && sinceCharge < 1700) {
      this.tone(90, 34, 0.25, power ? 0.10 : 0.07, 'sine');
      return;
    }
    // Otherwise (no warmup clip heard): start at the bang (~0.98s in).
    if (this.playOneShot('railgun', power ? 1.0 : 0.85, null, { offset: 0.98 })) {
      this.tone(90, 34, 0.25, power ? 0.10 : 0.07, 'sine');
      return;
    }
    // Synthesized shot: sharp crack + descending zap + low thump.
    this.noise(0.34, power ? 0.34 : 0.26, power ? 2800 : 2100, 'highpass');
    this.noise(0.18, 0.20, 4200, 'bandpass');
    this.tone(power ? 1700 : 1350, 48, 0.34, power ? 0.24 : 0.18, 'sawtooth');
    this.tone(110, 34, 0.36, power ? 0.26 : 0.20, 'square');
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
