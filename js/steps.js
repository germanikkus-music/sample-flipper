// What a step in the pattern can change about its chop, and the sound changes
// Flip it adds. A step is null (off) or:
//   vel   volume, 0.1 to 1
//   pitch semitones on top of the pad's own pitch
//   rev   play the chop the other way round
//   roll  hits in the step (1 = no roll)
//   len   how long it plays, in 16ths (0 = the whole chop)
(function (SF) {
  'use strict';

  const Step = SF.Step = {
    make: function (o) { return Object.assign({ vel: 1, pitch: 0, rev: false, roll: 1, len: 0 }, o); },
    copy: function (st) { return st ? Object.assign({}, st) : null; },
    copyPattern: function (p) { return p.map(function (r) { return r.map(Step.copy); }); },
    isPlain: function (st) { return st.vel === 1 && !st.pitch && !st.rev && st.roll === 1 && !st.len; },

    // The hits a step plays: { at, len } in 16ths from the step (len 0 = whole
    // chop). A roll spreads its hits over the step's length (one 16th if the
    // length is "whole chop") and each hit stops where the next one starts.
    hits: function (st) {
      const gap = (st.len || 1) / st.roll;
      const out = [];
      for (let k = 0; k < st.roll; k++) {
        out.push({ at: k * gap, len: k < st.roll - 1 || st.len ? gap : 0 });
      }
      return out;
    },

    label: function (st) {
      const t = [];
      if (st.rev) t.push('reversed');
      if (st.pitch) t.push((st.pitch > 0 ? '+' : '') + st.pitch + ' st');
      if (st.roll > 1) t.push('roll ×' + st.roll);
      if (st.len) t.push('length ' + st.len);
      if (st.vel < 1) t.push('volume ' + Math.round(st.vel * 100) + '%');
      return t.join(', ');
    },

    // Compact form for saving: only the steps that are on.
    pack: function (p) {
      const out = [];
      p.forEach(function (row, i) {
        row.forEach(function (st, s) {
          if (st) out.push(Step.isPlain(st) ? [i, s] : [i, s, st.vel, st.pitch, st.rev ? 1 : 0, st.roll, st.len]);
        });
      });
      return out;
    },
    unpack: function (list, chops, total) {
      const p = [];
      for (let i = 0; i < chops; i++) p.push(new Array(total).fill(null));
      list.forEach(function (a) {
        if (!p[a[0]] || a[1] >= total) return;
        p[a[0]][a[1]] = a.length < 7 ? Step.make() : Step.make({ vel: a[2], pitch: a[3], rev: !!a[4], roll: a[5], len: a[6] });
      });
      return p;
    },
  };

  function rnd(n) { return Math.floor(Math.random() * n); }
  function pick(a) { return a[rnd(a.length)]; }
  function chance(p) { return Math.random() < p; }

  // Turns a one-chop-per-step grid (-1 = rest) into steps with sound changes.
  //   amount   'off', 'some' or 'lots'
  //   lenOf(c) how long chop c lasts, in 16ths
  //   locked(s) true for steps to leave exactly as they are
  // Returns an array of { chop, step } or null.
  SF.flipSound = function (grid, amount, lenOf, locked) {
    const total = grid.length;
    const out = grid.map(function (c) { return c < 0 ? null : { chop: c, step: Step.make() }; });
    if (amount === 'off') return out;
    const lots = amount === 'lots';
    const free = function (s) { return !locked || !locked(s); };

    // Next hit after s (or the end of the pattern).
    const gapAfter = function (s) {
      for (let k = s + 1; k < total; k++) if (out[k]) return k - s;
      return total - s;
    };

    // A reversed chop that swells into a bar line and lands on its downbeat:
    // always into bar 1 (the loop point), and with "lots" into other bars too.
    for (let end = 16; end <= total; end += 16) {
      if (end < total && !(lots && chance(0.4))) continue;
      const next = out[end % total] || out.find(Boolean);
      if (!next) break;
      const n = Math.min(pick([2, 3, 4]), Math.max(2, Math.floor(lenOf(next.chop))));
      let ok = true;
      for (let s = end - n; s < end; s++) if (!free(s)) ok = false;
      if (!ok) continue;
      for (let s = end - n; s < end; s++) out[s] = null;
      out[end - n] = { chop: next.chop, step: Step.make({ rev: true, len: n, vel: 0.85 }) };
    }

    // A turnaround: one hit in the second half of the last bar changes pitch.
    const turn = [];
    for (let s = total - 8; s < total; s++) if (out[s] && !out[s].step.rev && free(s)) turn.push(s);
    if (turn.length) out[pick(turn)].step.pitch = pick([12, 12, 7, 5, -5, -12]);

    for (let s = 0; s < total; s++) {
      if (!out[s] || !free(s) || !Step.isPlain(out[s].step)) continue;
      const st = out[s].step;
      const gap = gapAfter(s);
      const r = Math.random();
      if (s % 16 === 0) {
        // Downbeats stay solid.
      } else if (r < (lots ? 0.12 : 0.04)) {
        st.roll = pick(s % 16 >= 12 ? [2, 3, 4] : [2, 3]);
        if (gap >= 2) st.len = 2;
      } else if (r < (lots ? 0.24 : 0.08)) {
        st.pitch = pick([12, 7, 5, -5, -12]);
      } else if (r < (lots ? 0.32 : 0.1)) {
        st.rev = true;
        st.len = Math.min(gap, 4);
      }
      // Cut some short to leave space before the next hit.
      if (!st.len && gap >= 2 && lenOf(out[s].chop) > 1.5 && chance(lots ? 0.4 : 0.2)) st.len = gap > 2 ? pick([1, 2]) : 1;
      // Hits off the beat sit back a little.
      if (s % 4 !== 0 && chance(0.5)) st.vel = pick([0.6, 0.7, 0.8]);
    }
    return out;
  };
})(window.SF = window.SF || {});
