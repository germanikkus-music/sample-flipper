// Decoding, chop processing (flips), pitch rendering and WAV encoding.
(function (SF) {
  'use strict';

  const AC = window.AudioContext || window.webkitAudioContext;
  let ctx = null;

  SF.getContext = function () {
    if (!ctx) {
      ctx = new AC({ latencyHint: 'interactive' });
      SF.master = ctx.createGain();
      SF.master.gain.value = 0.9;
      SF.master.connect(ctx.destination);
      // Chops go through here, apart from the drums and clicks, so they can be recorded alone.
      SF.chops = ctx.createGain();
      SF.chops.connect(SF.master);
      SF.drumBus = ctx.createGain(); // your own drums (js/drums.js)
      SF.drumBus.connect(SF.master);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  // Sample rate from a WAV or AIFF header, 0 if unknown.
  SF.headerRate = function (ab) {
    if (ab.byteLength < 64) return 0;
    const v = new DataView(ab);
    const tag = function (o) { return String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3)); };
    if (tag(0) === 'RIFF' && tag(8) === 'WAVE') {
      for (let o = 12; o + 8 <= ab.byteLength;) {
        const size = v.getUint32(o + 4, true);
        if (tag(o) === 'fmt ') return v.getUint32(o + 12, true);
        o += 8 + size + (size & 1);
      }
    }
    if (tag(0) === 'FORM' && (tag(8) === 'AIFF' || tag(8) === 'AIFC')) {
      for (let o = 12; o + 8 <= ab.byteLength;) {
        const size = v.getUint32(o + 4);
        if (tag(o) === 'COMM') {
          // 80-bit extended float at offset 8 of the chunk body.
          const exp = (v.getUint16(o + 16) & 0x7FFF) - 16383;
          const mant = v.getUint32(o + 18);
          return Math.round(mant * Math.pow(2, exp - 31));
        }
        o += 8 + size + (size & 1);
      }
    }
    return 0;
  };

  // Decodes at the file's own rate (WAV/AIFF) or 44.1 kHz, the MPC's native
  // rate, instead of the sound card's rate, so exports don't get resampled.
  SF.decode = function (arrayBuffer) {
    SF.getContext();
    let rate = SF.headerRate(arrayBuffer);
    if (!(rate >= 8000 && rate <= 192000)) rate = 44100;
    let c;
    try {
      c = new OfflineAudioContext(2, 1, rate);
    } catch (e) {
      c = SF.getContext();
    }
    return new Promise(function (resolve, reject) {
      const p = c.decodeAudioData(arrayBuffer, resolve, function (err) {
        reject(err || new Error('decode failed'));
      });
      if (p && p.then) p.then(resolve, reject);
    });
  };

  SF.rateFromSemis = function (semis) {
    return Math.pow(2, semis / 12);
  };

  // Copies src[start, end) and applies reverse, gain and fades. Pitch is
  // applied at playback (playbackRate) or by renderAtRate for export.
  SF.processChop = function (src, start, end, f) {
    const c = SF.getContext();
    const len = Math.max(1, end - start);
    const sr = src.sampleRate;
    const out = c.createBuffer(src.numberOfChannels, len, sr);
    const gain = Math.pow(10, f.gain / 20);
    const fi = Math.min(len, Math.round(f.fadeIn / 1000 * sr));
    const fo = Math.min(len, Math.round(f.fadeOut / 1000 * sr));
    for (let ch = 0; ch < src.numberOfChannels; ch++) {
      const s = src.getChannelData(ch);
      const d = out.getChannelData(ch);
      if (f.reverse) {
        for (let i = 0; i < len; i++) d[i] = s[end - 1 - i] * gain;
      } else {
        for (let i = 0; i < len; i++) d[i] = s[start + i] * gain;
      }
      // Fades come after reverse so "fade in" is always the start of what you hear.
      for (let i = 0; i < fi; i++) d[i] *= i / fi;
      for (let i = 0; i < fo; i++) d[len - 1 - i] *= i / fo;
    }
    return out;
  };

  // Resamples a buffer by a playback rate (pitch + speed, like an MPC "tune").
  SF.renderAtRate = function (buffer, rate) {
    if (Math.abs(rate - 1) < 1e-6) return Promise.resolve(buffer);
    const len = Math.max(1, Math.ceil(buffer.length / rate));
    const oc = new OfflineAudioContext(buffer.numberOfChannels, len, buffer.sampleRate);
    const s = oc.createBufferSource();
    s.buffer = buffer;
    s.playbackRate.value = rate;
    s.connect(oc.destination);
    s.start(0);
    return oc.startRendering();
  };

  // Time-stretch without changing pitch (WSOLA). factor = new length / old
  // length, so 1.25 is 25% longer (slower). Short overlapping grains are laid
  // down at the new spacing; each one is nudged to the spot in the source
  // that lines up best with the last, so the waveform joins without phasing.
  // Works on plain channel arrays so it can run (and be tested) anywhere.
  SF.stretchChannels = function (chans, sr, factor) {
    const inLen = chans[0].length;
    const outLen = Math.max(1, Math.round(inLen * factor));
    const N = Math.max(256, Math.round(sr * 0.04) & ~1); // 40 ms grains
    const Hs = N / 2;                                  // output hop
    const Ha = Hs / factor;                            // input hop
    const tol = Math.round(N / 4);                     // how far a grain may move
    const out = chans.map(function () { return new Float32Array(outLen); });
    if (inLen < N * 2 || Math.abs(factor - 1) < 1e-4) {
      // Too short to stretch (a single hit): keep it as is, cut or padded.
      chans.forEach(function (c, k) { out[k].set(c.subarray(0, Math.min(inLen, outLen))); });
      return out;
    }
    const w = new Float32Array(N);
    for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / N);
    const norm = new Float32Array(outLen);
    // Mono guide for the alignment search.
    const mono = new Float32Array(inLen);
    chans.forEach(function (c) { for (let i = 0; i < inLen; i++) mono[i] += c[i]; });
    const maxPos = inLen - N;
    const STRIDE = 4;
    let prev = 0;
    for (let k = 0; k * Hs < outLen; k++) {
      const outPos = k * Hs;
      let best;
      if (k === 0) {
        best = 0;
      } else {
        const nominal = Math.round(k * Ha);
        const natural = prev + Hs; // where the last grain would carry on
        best = Math.min(maxPos, Math.max(0, nominal));
        if (natural <= maxPos) {
          let bestScore = -Infinity;
          const lo = Math.max(0, nominal - tol), hi = Math.min(maxPos, nominal + tol);
          for (let x = lo; x <= hi; x += 2) {
            let s = 0;
            for (let i = 0; i < Hs; i += STRIDE) s += mono[x + i] * mono[natural + i];
            if (s > bestScore) { bestScore = s; best = x; }
          }
        }
      }
      const n = Math.min(N, outLen - outPos);
      for (let c = 0; c < chans.length; c++) {
        const src = chans[c], dst = out[c];
        for (let i = 0; i < n; i++) dst[outPos + i] += src[best + i] * w[i];
      }
      for (let i = 0; i < n; i++) norm[outPos + i] += w[i];
      prev = best;
    }
    for (let c = 0; c < out.length; c++) {
      const d = out[c];
      for (let i = 0; i < outLen; i++) if (norm[i] > 1e-6) d[i] /= norm[i];
    }
    return out;
  };

  SF.stretch = function (buffer, factor) {
    const chans = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
    const res = SF.stretchChannels(chans, buffer.sampleRate, factor);
    const out = SF.getContext().createBuffer(buffer.numberOfChannels, res[0].length, buffer.sampleRate);
    res.forEach(function (d, c) { out.getChannelData(c).set(d); });
    return out;
  };

  // The first len frames of a buffer (or the last, with tail), with short fades
  // on the cut edges.
  SF.cutBuffer = function (buffer, len, tail, fadeSec) {
    const out = SF.getContext().createBuffer(buffer.numberOfChannels, len, buffer.sampleRate);
    const from = tail ? buffer.length - len : 0;
    const n = Math.min(len >> 1, Math.round(fadeSec * buffer.sampleRate));
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = out.getChannelData(c);
      d.set(buffer.getChannelData(c).subarray(from, from + len));
      for (let i = 0; i < n; i++) {
        d[len - 1 - i] *= i / n;
        if (tail) d[i] *= i / n;
      }
    }
    return out;
  };

  SF.peak = function (buffer) {
    let p = 0;
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const d = buffer.getChannelData(ch);
      for (let i = 0; i < d.length; i++) {
        const a = d[i] < 0 ? -d[i] : d[i];
        if (a > p) p = a;
      }
    }
    return p;
  };

  // PCM WAV, 16 or 24 bit. Returns Uint8Array.
  SF.encodeWav = function (buffer, bitDepth, scale) {
    const bytes = bitDepth === 24 ? 3 : 2;
    const chs = buffer.numberOfChannels;
    const n = buffer.length;
    const dataLen = n * chs * bytes;
    const out = new Uint8Array(44 + dataLen);
    const v = new DataView(out.buffer);
    const str = function (o, s) { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
    str(0, 'RIFF');
    v.setUint32(4, 36 + dataLen, true);
    str(8, 'WAVE');
    str(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, chs, true);
    v.setUint32(24, buffer.sampleRate, true);
    v.setUint32(28, buffer.sampleRate * chs * bytes, true);
    v.setUint16(32, chs * bytes, true);
    v.setUint16(34, bytes * 8, true);
    str(36, 'data');
    v.setUint32(40, dataLen, true);

    const data = [];
    for (let ch = 0; ch < chs; ch++) data.push(buffer.getChannelData(ch));
    const k = scale || 1;
    let o = 44;
    for (let i = 0; i < n; i++) {
      for (let ch = 0; ch < chs; ch++) {
        let x = data[ch][i] * k;
        x = x > 1 ? 1 : x < -1 ? -1 : x;
        if (bytes === 2) {
          v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7FFF, true);
          o += 2;
        } else {
          const s = Math.round(x < 0 ? x * 0x800000 : x * 0x7FFFFF);
          out[o] = s & 0xFF;
          out[o + 1] = (s >> 8) & 0xFF;
          out[o + 2] = (s >> 16) & 0xFF;
          o += 3;
        }
      }
    }
    return out;
  };

  SF.download = function (blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  };
})(window.SF = window.SF || {});
