// Audio takes: records exactly what the chops sound like as you play them.
(function (SF) {
  'use strict';

  // Runs on the audio thread, so a busy page can't drop anything. Every source
  // is one input, recorded side by side so they line up exactly.
  const WORKLET = `registerProcessor('sf-take', class extends AudioWorkletProcessor {
    constructor(o) {
      super();
      this.k = o.numberOfInputs * 2;
      this.size = 4096; this.fresh(); this.first = -1; this.end = false;
      this.port.onmessage = () => { this.end = true; };
    }
    fresh() { this.d = Array.from({ length: this.k }, () => new Float32Array(this.size)); this.n = 0; }
    send(done) {
      const d = this.d.map((x) => x.slice(0, this.n));
      this.port.postMessage({ d, first: this.first, done }, d.map((x) => x.buffer));
      this.fresh();
    }
    process(inputs) {
      if (this.first < 0) this.first = currentFrame;
      inputs.forEach((a, i) => {
        if (a[0]) { this.d[i * 2].set(a[0], this.n); this.d[i * 2 + 1].set(a[1] || a[0], this.n); }
      });
      this.n += 128;
      if (this.end) { this.send(true); return false; }
      if (this.n >= this.size) this.send(false);
      return true;
    }
  });`;

  const FLOOR = 0.0001; // quieter than this is silence

  let loaded = null;
  function load(ctx) {
    if (!ctx.audioWorklet) return Promise.reject(new Error('this browser can\'t record audio (use Chrome)'));
    if (!loaded) {
      // A data: address, because Chrome blocks blob: ones when the app is opened as a file.
      const url = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(WORKLET);
      loaded = ctx.audioWorklet.addModule(url).catch(function (e) { loaded = null; throw e; });
    }
    return loaded;
  }

  // Resolves to { stop } once it is recording the sources. stop() resolves to
  // { ch, t0, rate }: left and right of each source in turn, and the time of
  // the first sample on ctx's clock.
  function start(ctx, sources) {
    return load(ctx).then(function () {
      const node = new AudioWorkletNode(ctx, 'sf-take', { numberOfInputs: sources.length, channelCount: 2, channelCountMode: 'explicit' });
      const parts = [];
      let first = 0, finish = null;
      node.port.onmessage = function (e) {
        parts.push(e.data);
        first = e.data.first;
        if (!e.data.done) return;
        sources.forEach(function (s) { s.disconnect(node); });
        node.disconnect();
        const n = parts.reduce(function (s, p) { return s + p.d[0].length; }, 0);
        const ch = parts[0].d.map(function () { return new Float32Array(n); });
        let o = 0;
        parts.forEach(function (p) { p.d.forEach(function (x, c) { ch[c].set(x, o); }); o += p.d[0].length; });
        finish({ ch: ch, t0: first / ctx.sampleRate, rate: ctx.sampleRate });
      };
      sources.forEach(function (s, k) { s.connect(node, 0, k); });
      node.connect(ctx.destination); // silent, but keeps it running
      return {
        stop: function () {
          return new Promise(function (resolve) { finish = resolve; node.port.postMessage('stop'); });
        }
      };
    });
  }

  // Where the file starts and ends, in samples of the take. It starts on the
  // bar line before the first sound (which can be before the recording began),
  // or at the first sound when nothing was running to give a bar.
  // Returns null if nothing sounded.
  function range(take, bars, barDur) {
    const n = take.ch[0].length;
    const loud = function (i) { return take.ch.some(function (d) { return Math.abs(d[i]) > FLOOR; }); };
    let a = 0, b = n - 1;
    while (a < n && !loud(a)) a++;
    if (a === n) return null;
    while (b > a && !loud(b)) b--;
    const t = take.t0 + a / take.rate;
    let bar = null;
    bars.forEach(function (x) { if (x <= t + 0.0005 && t - x < barDur * 1.05) bar = x; });
    if (bar === null) {
      // Played just ahead of the very first bar: count that as the bar before it.
      const next = bars.find(function (x) { return x > t && x - t < barDur; });
      if (next !== undefined) bar = next - barDur;
    }
    return {
      start: bar === null ? Math.max(0, a - Math.round(0.002 * take.rate)) : Math.round((bar - take.t0) * take.rate),
      end: b + 1,
      onBar: bar !== null
    };
  }

  // Source k's part of the take in `rg` as an AudioBuffer, ending without a
  // click, or null if that source was silent.
  function cut(ctx, take, rg, k) {
    const two = take.ch.slice(k * 2, k * 2 + 2);
    if (!two.some(function (d) { return d.some(function (x) { return Math.abs(x) > FLOOR; }); })) return null;
    const len = rg.end - rg.start;
    const out = ctx.createBuffer(2, len, take.rate);
    const fade = Math.min(len, Math.round(0.005 * take.rate));
    two.forEach(function (src, ch) {
      const d = out.getChannelData(ch);
      const from = Math.max(0, rg.start);
      d.set(src.subarray(from, rg.end), from - rg.start);
      for (let i = 0; i < fade; i++) d[len - 1 - i] *= i / fade;
    });
    return out;
  }

  SF.Take = { start: start, range: range, cut: cut };
})(window.SF = window.SF || {});
