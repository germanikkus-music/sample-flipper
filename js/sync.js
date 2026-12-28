// Follows a MIDI clock (24 ticks per beat, plus start / stop / continue and
// song position), such as the one MPC Desktop sends. Ticks arrive with a few
// milliseconds of jitter, so step times come from a straight line fitted
// through the last beats instead of from single ticks. All times are in ms.
(function (SF) {
  'use strict';

  const WINDOW = 96; // ticks in the fit: 4 beats

  SF.ClockFollower = function () {
    this.run = false;
    this.armed = false; // got a start, waiting for its first tick
    this.pos = 0;       // song position of tick 0, in 16ths
    this.n = -1;        // last tick since the start
    this.last = 0;      // when it came
    this.period = 0;    // ms per tick
    this.known = false; // measured over a beat or more, not a guess
    this.ticks = [];    // [n, time]
    this.port = null;
  };

  const F = SF.ClockFollower.prototype;

  F.isClock = function (data) {
    return data[0] === 0xF8 || data[0] === 0xFA || data[0] === 0xFB || data[0] === 0xFC || data[0] === 0xF2;
  };

  // Returns 'start', 'stop', 'jump', 'tick' or null. guess: the tempo to
  // assume until enough ticks have come to measure it.
  F.message = function (data, t, port, guess) {
    if (!this.known && this.ticks.length < 2) this.period = 2500 / (guess || 90);
    const kind = data[0];
    // Stay with one source; switch only when it has gone quiet.
    if (this.port !== port) {
      if (this.port !== null && t - this.last < 1000) return null;
      this.port = port;
      this.ticks = [];
    }
    if (kind === 0xFA || kind === 0xFB) {
      if (kind === 0xFA) this.pos = 0;
      else if (this.run) return null;
      this.armed = true;
      this.last = t;
      return null;
    }
    if (kind === 0xFC) {
      const was = this.run || this.armed;
      if (this.run) this.pos += Math.floor((this.n + 1) / 6); // where Continue picks up
      this.run = this.armed = false;
      this.ticks = [];
      this.n = -1;
      return was ? 'stop' : null;
    }
    if (kind === 0xF2) {
      const p = data[1] | (data[2] << 7);
      if (!this.run) { this.pos = p; return null; }
      const at = Math.round((this.n + 1) / 6);
      if (this.pos + at === p) return null;
      this.pos = p - at;
      return 'jump';
    }
    if (kind !== 0xF8) return null;
    let type = 'tick';
    if (this.armed) {
      this.armed = false;
      this.run = true;
      this.n = -1;
      this.ticks = [];
      type = 'start';
    } else if (this.last && t - this.last > 1000) {
      this.ticks = [];
    }
    this.n++;
    this.last = t;
    this.ticks.push([this.n, t]);
    if (this.ticks.length > WINDOW) this.ticks.shift();
    this.fit();
    return type;
  };

  F.fit = function () {
    const k = this.ticks;
    // Four ticks in a row off the line the same way: the tempo changed.
    if (k.length > 12) {
      let up = 0, down = 0;
      for (let i = k.length - 4; i < k.length; i++) {
        const e = k[i][1] - this.tickTime(k[i][0]);
        if (e > 8) up++;
        if (e < -8) down++;
      }
      if (up === 4 || down === 4) this.ticks = k.slice(-5);
    }
    const a = this.ticks, m = a.length;
    if (m < 3) {
      // Too few to fit: keep the known period and sit on the newest tick.
      this.n0 = a[m - 1][0];
      this.t0 = a[m - 1][1];
      return;
    }
    let sn = 0, st = 0;
    a.forEach(function (x) { sn += x[0]; st += x[1]; });
    const mn = sn / m, mt = st / m;
    let num = 0, den = 0;
    a.forEach(function (x) { num += (x[0] - mn) * (x[1] - mt); den += (x[0] - mn) * (x[0] - mn); });
    const p = num / den;
    if (m >= 24) this.known = true;
    // The first few ticks can't measure a tempo well: keep the known one and
    // average where they fall, unless they clearly run at another tempo.
    if (!this.known || m >= 12 || (m >= 5 && Math.abs(p / this.period - 1) > 0.1)) this.period = p;
    this.n0 = mn;
    this.t0 = mt;
  };

  F.tickTime = function (n) { return this.t0 + (n - this.n0) * this.period; };

  // When the k-th 16th since the start falls.
  F.stepTime = function (k) { return this.tickTime(k * 6); };

  // Tempo once there is a beat to measure, else 0. Lands on a whole number
  // when it is that close, so the chops aren't stretched again for nothing.
  F.bpm = function () {
    if (this.ticks.length < 24) return 0;
    const b = 2500 / this.period;
    return Math.abs(b - Math.round(b)) < 0.15 ? Math.round(b) : Math.round(b * 10) / 10;
  };

  // The clock stopped coming without a stop message.
  F.lost = function (t) {
    if (!this.run || t - this.last < 700) return false;
    this.run = false;
    this.ticks = [];
    this.port = null;
    return true;
  };
})(window.SF = window.SF || {});
