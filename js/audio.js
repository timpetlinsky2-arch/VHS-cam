// Web Audio "worn tape" chain. Output goes only into the recording (never the
// speaker), so there's no feedback loop while filming.

function saturationCurve(amount = 2.4, n = 2048) {
  const curve = new Float32Array(n);
  const norm = Math.tanh(amount);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(amount * x) / norm;
  }
  return curve;
}

function noiseBuffer(ctx, seconds = 3) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  // pinkish noise (Paul Kellet's economy filter) sounds more like tape than pure white
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
  }
  return buf;
}

export class TapeAudio {
  constructor(ctx) {
    this.ctx = ctx;
    this.dest = ctx.createMediaStreamDestination();
    this.enabled = true;
    this.wear = 0.45;
    this.source = null;

    // wet chain: band-limit -> saturate -> wow & flutter -> level
    this.input = ctx.createGain();
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 220; hp.Q.value = 0.6;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200; lp.Q.value = 0.5;
    const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1400; mid.gain.value = 4; mid.Q.value = 0.8;
    this.lp = lp;
    const drive = ctx.createGain(); drive.gain.value = 1.8;
    const shaper = ctx.createWaveShaper(); shaper.curve = saturationCurve(); shaper.oversample = '2x';
    const delay = ctx.createDelay(0.1); delay.delayTime.value = 0.025;
    this.wetOut = ctx.createGain(); this.wetOut.gain.value = 0.75;
    this.dropout = ctx.createGain(); this.dropout.gain.value = 1;

    this.input.connect(hp); hp.connect(lp); lp.connect(mid); mid.connect(drive);
    drive.connect(shaper); shaper.connect(delay); delay.connect(this.dropout);
    this.dropout.connect(this.wetOut); this.wetOut.connect(this.dest);

    // wow (slow pitch drift) and flutter (fast wobble) modulate the delay time
    const wow = ctx.createOscillator(); wow.frequency.value = 0.55;
    this.wowDepth = ctx.createGain();
    const flutter = ctx.createOscillator(); flutter.frequency.value = 8.5;
    this.flutterDepth = ctx.createGain();
    wow.connect(this.wowDepth); this.wowDepth.connect(delay.delayTime);
    flutter.connect(this.flutterDepth); this.flutterDepth.connect(delay.delayTime);
    wow.start(); flutter.start();

    // dry path for when the effect is off
    this.dryOut = ctx.createGain(); this.dryOut.gain.value = 0;
    this.input.connect(this.dryOut); this.dryOut.connect(this.dest);

    // tape hiss
    const hiss = ctx.createBufferSource(); hiss.buffer = noiseBuffer(ctx); hiss.loop = true;
    const hissHp = ctx.createBiquadFilter(); hissHp.type = 'highpass'; hissHp.frequency.value = 1800;
    this.hissGain = ctx.createGain();
    hiss.connect(hissHp); hissHp.connect(this.hissGain); this.hissGain.connect(this.dest);
    hiss.start();

    // mains hum (60 Hz + harmonic)
    this.humGain = ctx.createGain();
    for (const [f, g] of [[60, 1], [120, 0.5], [180, 0.25]]) {
      const o = ctx.createOscillator(); o.frequency.value = f;
      const og = ctx.createGain(); og.gain.value = g;
      o.connect(og); og.connect(this.humGain); o.start();
    }
    this.humGain.connect(this.dest);

    this.apply();
    this.scheduleDropout();
  }

  get stream() { return this.dest.stream; }

  setSource(mediaStream) {
    if (this.source) { try { this.source.disconnect(); } catch {} }
    this.source = null;
    if (mediaStream && mediaStream.getAudioTracks().length) {
      this.source = this.ctx.createMediaStreamSource(mediaStream);
      this.source.connect(this.input);
    }
  }

  setEnabled(on) { this.enabled = on; this.apply(); }
  setWear(w) { this.wear = w; this.apply(); }

  apply() {
    const t = this.ctx.currentTime;
    const on = this.enabled, w = this.wear;
    this.wetOut.gain.setTargetAtTime(on ? 0.8 : 0, t, 0.03);
    this.dryOut.gain.setTargetAtTime(on ? 0 : 1, t, 0.03);
    this.hissGain.gain.setTargetAtTime(on ? 0.035 + 0.07 * w : 0, t, 0.05);
    this.humGain.gain.setTargetAtTime(on ? 0.002 + 0.006 * w : 0, t, 0.05);
    this.wowDepth.gain.setTargetAtTime(0.0006 + 0.0022 * w, t, 0.05);
    this.flutterDepth.gain.setTargetAtTime(0.00008 + 0.00025 * w, t, 0.05);
    this.lp.frequency.setTargetAtTime(5200 - 2200 * w, t, 0.05);
  }

  // Brief signal dips, like a crinkled spot on the tape.
  scheduleDropout() {
    const wait = (9000 - 6000 * this.wear) * (0.5 + Math.random());
    setTimeout(() => {
      if (this.enabled && this.ctx.state === 'running') {
        const t = this.ctx.currentTime, g = this.dropout.gain;
        const len = 0.06 + Math.random() * 0.18;
        g.cancelScheduledValues(t);
        g.setValueAtTime(1, t);
        g.linearRampToValueAtTime(0.12 + Math.random() * 0.2, t + 0.015);
        g.setValueAtTime(0.15, t + len);
        g.linearRampToValueAtTime(1, t + len + 0.04);
      }
      this.scheduleDropout();
    }, wait);
  }
}
