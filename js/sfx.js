/* Last Barrel — tiny WebAudio synth. No audio files; every sound is noise or an oscillator sweep. */
(function () {
  'use strict';
  const W = globalThis.WL;
  let ac = null, master = null, noiseBuf = null, muted = false;
  const last = {};
  // minimum milliseconds between two plays of the same sound, so 4x speed does not turn into a wall of noise
  const GAP = { shot: 55, flame: 120, boom: 70, bigboom: 110, die: 60, zap: 80, rail: 90, splat: 110, hiss: 140, thump: 80, lob: 120, pump: 110, eshot: 90, steal: 150, ko: 200, grab: 220, recover: 160 };

  function ctx() {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC();
      master = ac.createGain(); master.gain.value = 0.2; master.connect(ac.destination);
      noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  function env(vol, dur, t0) {
    const g = ac.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
    g.connect(master);
    return g;
  }
  function noise(dur, type, f0, f1, vol, at) {
    const t0 = ac.currentTime + (at || 0);
    const src = ac.createBufferSource(); src.buffer = noiseBuf;
    const flt = ac.createBiquadFilter(); flt.type = type;
    flt.frequency.setValueAtTime(f0, t0); flt.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t0 + dur);
    src.connect(flt); flt.connect(env(vol, dur, t0));
    src.start(t0, Math.random() * 0.5, dur + 0.02);
  }
  function tone(type, f0, f1, dur, vol, at) {
    const t0 = ac.currentTime + (at || 0);
    const o = ac.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t0); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    o.connect(env(vol, dur, t0));
    o.start(t0); o.stop(t0 + dur + 0.02);
  }
  const DEF = {
    shot() { noise(0.05, 'bandpass', 2200, 900, 0.35); },
    rail() { tone('sawtooth', 1400, 180, 0.22, 0.25); noise(0.12, 'highpass', 3000, 1200, 0.2); },
    thump() { tone('sine', 160, 50, 0.16, 0.5); noise(0.08, 'lowpass', 900, 200, 0.3); },
    lob() { tone('triangle', 90, 240, 0.2, 0.3); noise(0.14, 'lowpass', 500, 1400, 0.15); },
    pump() { noise(0.12, 'bandpass', 500, 1100, 0.22); },
    boom() { noise(0.32, 'lowpass', 1200, 90, 0.6); tone('sine', 110, 38, 0.3, 0.45); },
    bigboom() { noise(0.6, 'lowpass', 1500, 60, 0.85); tone('sine', 90, 28, 0.55, 0.6); },
    hiss() { noise(0.35, 'highpass', 2500, 5000, 0.12); },
    splat() { noise(0.14, 'lowpass', 700, 150, 0.3); },
    zap() { tone('sawtooth', 2200, 300, 0.12, 0.16); tone('square', 900, 2400, 0.08, 0.1); },
    flame() { noise(0.22, 'bandpass', 600, 300, 0.2); },
    die() { noise(0.08, 'lowpass', 600, 200, 0.2); },
    eshot() { tone('square', 500, 220, 0.07, 0.1); },
    ko() { noise(0.4, 'lowpass', 900, 80, 0.6); tone('square', 220, 55, 0.35, 0.2); },
    steal() { tone('square', 520, 260, 0.16, 0.22); tone('square', 390, 150, 0.22, 0.22, 0.14); },
    grab() { tone('square', 660, 660, 0.08, 0.2); tone('square', 495, 495, 0.08, 0.2, 0.1); tone('square', 660, 660, 0.08, 0.2, 0.2); },
    recover() { tone('triangle', 520, 1040, 0.16, 0.25); tone('triangle', 780, 1560, 0.2, 0.2, 0.1); },
    build() { tone('square', 180, 120, 0.06, 0.25); noise(0.07, 'highpass', 2500, 1500, 0.25, 0.04); },
    up() { tone('triangle', 520, 780, 0.09, 0.25); tone('triangle', 780, 1170, 0.1, 0.22, 0.07); },
    sell() { tone('triangle', 900, 1400, 0.06, 0.2); tone('triangle', 1400, 1800, 0.08, 0.18, 0.06); },
    deny() { tone('square', 150, 110, 0.12, 0.18); },
    horn() { tone('sawtooth', 110, 104, 0.7, 0.3); tone('sawtooth', 165, 156, 0.7, 0.22); tone('sawtooth', 82, 78, 0.9, 0.25, 0.25); },
    clear() { tone('triangle', 440, 440, 0.12, 0.25); tone('triangle', 554, 554, 0.12, 0.25, 0.11); tone('triangle', 659, 659, 0.25, 0.25, 0.22); },
    over() { tone('sawtooth', 220, 55, 1.4, 0.35); noise(1.2, 'lowpass', 800, 60, 0.5); },
  };

  W.Sfx = {
    armed: false, // set by the UI on the first user gesture (browsers block audio before that)
    play(name) {
      if (muted || !this.armed || !DEF[name]) return;
      const now = performance.now();
      if (now - (last[name] || 0) < (GAP[name] || 40)) return;
      last[name] = now;
      if (ctx()) DEF[name]();
    },
    setMuted(m) { muted = !!m; },
    get muted() { return muted; },
  };
})();
