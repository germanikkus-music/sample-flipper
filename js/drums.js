// Your own drum sounds for the bottom-left pads: one loop cut into pads, or
// one file per pad. A set is { id, name, buffer, slices: [{ name, a, b }] }:
// every pad is a piece (in samples) of one buffer. Which pads play on which
// step is kept as hits: per step, null or { pad: volume }.
(function (SF) {
  'use strict';

  const MAX = 16;
  const EDGE = 0.002; // fade on a piece's end, so it doesn't click

  // The cuts MPC software leaves in a WAV when you slice it (an "atem" chunk
  // holding JSON): [{ a, b }], or [] when there are none.
  function mpcSlices(ab) {
    try {
      const v = new DataView(ab);
      const tag = function (o) { return String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3)); };
      if (tag(0) !== 'RIFF') return [];
      for (let o = 12; o + 8 <= ab.byteLength;) {
        const size = v.getUint32(o + 4, true);
        if (tag(o) === 'atem') {
          const info = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, o + 8, size)).replace(/\0+$/, '')).value0;
          const out = [];
          for (let k = 0; k < info['Num slices']; k++) {
            const s = info['Slice ' + k];
            if (s && s.End > s.Start) out.push({ a: s.Start, b: s.End });
          }
          return out;
        }
        o += 8 + size + (size & 1);
      }
    } catch (e) { /* not something we can read: cut it evenly instead */ }
    return [];
  }

  function plainName(n) { return n.replace(/\.[^.]+$/, ''); }

  function equal(length, n) {
    return Array.from({ length: n }, function (_, k) {
      return { name: String(k + 1), a: Math.round(length * k / n), b: Math.round(length * (k + 1) / n) };
    });
  }

  function resample(b, rate) {
    if (b.sampleRate === rate) return Promise.resolve(b);
    const oc = new OfflineAudioContext(b.numberOfChannels, Math.ceil(b.duration * rate), rate);
    const s = oc.createBufferSource();
    s.buffer = b;
    s.connect(oc.destination);
    s.start();
    return oc.startRendering();
  }

  // files: [{ name, ab }]. One long file is a loop: it's cut where the MPC cut
  // it, or into 8. Several files go on the pads in name order.
  // Resolves to a set (without id), with `mpc` (its MPC cuts) and `left` (how
  // many sounds didn't fit).
  async function make(files) {
    files = files.slice().sort(function (x, y) { return x.name.localeCompare(y.name, undefined, { numeric: true }); });
    if (files.length === 1) {
      const cuts = mpcSlices(files[0].ab); // before decoding, which empties ab
      const b = await SF.decode(files[0].ab);
      const mpc = cuts.filter(function (c) { return c.a < b.length; }).map(function (c, k) {
        return { name: String(k + 1), a: c.a, b: Math.min(c.b, b.length) };
      });
      const loop = mpc.length > 1 || b.duration > 1.5;
      return {
        name: plainName(files[0].name), buffer: b, loop: loop, mpc: mpc.length > 1 ? mpc.slice(0, MAX) : [],
        slices: mpc.length > 1 ? mpc.slice(0, MAX) : loop ? equal(b.length, 8) : [{ name: plainName(files[0].name), a: 0, b: b.length }],
        left: Math.max(0, mpc.length - MAX),
      };
    }
    const use = files.slice(0, MAX);
    const bufs = [];
    for (const f of use) bufs.push(await SF.decode(f.ab));
    const rate = bufs[0].sampleRate;
    for (let k = 0; k < bufs.length; k++) bufs[k] = await resample(bufs[k], rate);
    const total = bufs.reduce(function (s, b) { return s + b.length; }, 0);
    const out = new AudioBuffer({ numberOfChannels: 2, length: total, sampleRate: rate });
    const slices = [];
    let o = 0;
    bufs.forEach(function (b, k) {
      for (let c = 0; c < 2; c++) out.copyToChannel(b.getChannelData(Math.min(c, b.numberOfChannels - 1)), c, o);
      slices.push({ name: plainName(use[k].name), a: o, b: o + b.length });
      o += b.length;
    });
    return { name: plainName(use[0].name) + ' + ' + (use.length - 1), buffer: out, loop: false, mpc: [], slices: slices, left: files.length - use.length };
  }

  // A pad hit again cuts its own last hit, like a mono pad on the MPC.
  function play(ctx, dest, set, pad, when, vel, voices) {
    const s = set.slices[pad];
    if (!s) return;
    const dur = (s.b - s.a) / set.buffer.sampleRate;
    voices.forEach(function (v) { if (v.pad === pad && v.start <= when && v.end > when) stop(v, when); });
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = set.buffer;
    src.connect(gain);
    gain.connect(dest);
    gain.gain.setValueAtTime(vel, when);
    gain.gain.setValueAtTime(vel, Math.max(when, when + dur - EDGE));
    gain.gain.linearRampToValueAtTime(0, when + dur);
    src.start(when, s.a / set.buffer.sampleRate, dur);
    voices.push({ pad: pad, src: src, gain: gain, vel: vel, start: when, end: when + dur });
    for (let k = voices.length - 1; k >= 0; k--) if (voices[k].end < when - 1) voices.splice(k, 1);
  }

  function stop(v, when) {
    const g = v.gain.gain;
    g.cancelScheduledValues(when);
    g.setValueAtTime(v.vel, when);
    g.linearRampToValueAtTime(0, when + 0.005);
    try { v.src.stop(when + 0.006); } catch (e) { /* already stopped */ }
    v.end = when + 0.006;
  }

  // One pad as its own AudioBuffer, for export.
  function padBuffer(set, pad) {
    const s = set.slices[pad];
    const n = s.b - s.a;
    const out = new AudioBuffer({ numberOfChannels: set.buffer.numberOfChannels, length: n, sampleRate: set.buffer.sampleRate });
    const fade = Math.min(n, Math.round(EDGE * set.buffer.sampleRate));
    for (let c = 0; c < out.numberOfChannels; c++) {
      const d = set.buffer.getChannelData(c).slice(s.a, s.b);
      for (let i = 0; i < fade; i++) d[n - 1 - i] *= i / fade;
      out.copyToChannel(d, c);
    }
    return out;
  }

  // Hits repeated or cut to `total` steps, as a copy.
  function fit(hits, total) {
    return Array.from({ length: total }, function (_, s) {
      const h = hits.length ? hits[s % hits.length] : null;
      return h ? Object.assign({}, h) : null;
    });
  }

  function any(hits) { return hits.some(Boolean); }

  SF.Drums = { MAX: MAX, make: make, equal: equal, play: play, stop: stop, padBuffer: padBuffer, fit: fit, any: any, mpcSlices: mpcSlices };
})(window.SF = window.SF || {});
