// UI wiring: loading, chopping, pads, flips, sequencer and exports.
(function (SF) {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const STEPS = 16; // per bar
  const MAX_CHOPS = 64;
  // MPC layout: pad 1 bottom-left, pad 16 top-right. Keys mirror that shape.
  const PAD_KEYS = ['z', 'x', 'c', 'v', 'a', 's', 'd', 'f', 'q', 'w', 'e', 'r', '1', '2', '3', '4'];
  const DEFAULT_FLIP = { reverse: false, pitch: 0, gain: 0, fadeIn: 0, fadeOut: 5, choke: true };

  const S = {
    buffer: null,
    name: 'sample',
    markers: [],
    flips: [],      // per chop index
    cache: [],      // processed AudioBuffers per chop index
    pattern: [],    // pattern[chop] = Array(16 * bars) of steps (null = off, see steps.js)
    step: null,     // the step open in the step editor: { chop, s }
    bars: 4,        // pattern length (4 bars by default)
    selected: -1,
    bank: 0,
    bpm: 90,        // the sample's own tempo (Sample BPM)
    tempo: 90,      // what the beat and the pattern play at (Tempo)
    tempoSet: false, // true once you set the Tempo yourself; until then it follows Sample BPM
    warp: 'stretch', // how chops fit the Tempo: 'stretch' (keep pitch), 'repitch' or 'off'
    warped: [],     // time-stretched chops per chop index, for the current Tempo
    beatStyle: 'neosoul',
    beatLevel: 0.7,
    beatFills: true,
    beatWithPlay: true,
    swing: 0,
    voices: [],
    history: [],    // buffers before each Keep / Cut, for Undo
    audioId: '',    // changes whenever the audio does (for saving)
    launchpad: 'four', // which Launchpad pads play here: 'four' (every block, same 16 chops, right side pitched), 'left' (both left blocks), 'block' (bottom left), 'all' or 'user' (channel 16)
    lpShift: 12,    // semitones up (top right) and down (bottom right)
    fullLevel: false, // MIDI hits ignore how hard you play
    drums: null,    // your own drum sounds (js/drums.js), played by the Launchpad's bottom-left block
    drumsOn: true,
    drumLevel: 1,
    drumHits: [],   // per step: null or { pad: volume }
    drumVoices: [],
  };

  // ---------- helpers ----------

  function status(msg, kind) {
    const el = $('status');
    el.textContent = msg || '';
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  function padName(i) {
    return 'ABCDEFGH'[Math.floor(i / 16)] + String(i % 16 + 1).padStart(2, '0');
  }

  function chopColor(i) {
    const t = (i % 16) / 15;
    return 'hsl(' + Math.round(187 + 88 * t) + ' 95% ' + (62 - 6 * t) + '%)';
  }

  function chopColorInt(i) {
    const t = (i % 16) / 15;
    const a = [34, 229, 255], b = [163, 91, 255];
    const c = a.map(function (v, k) { return Math.round(v + (b[k] - v) * t); });
    return (c[0] << 16) | (c[1] << 8) | c[2];
  }

  function chopCount() { return S.markers.length; }

  function totalSteps() { return STEPS * S.bars; }

  function chopRange(i) {
    return [S.markers[i], i + 1 < S.markers.length ? S.markers[i + 1] : S.buffer.length];
  }

  function safeName(s) {
    return (s.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '_') || 'sample').slice(0, 32);
  }

  function fmtTime(sec) {
    return sec < 10 ? sec.toFixed(3) + 's' : sec.toFixed(2) + 's';
  }

  // rev: the other way round from how the pad is set.
  function chopBuffer(i, rev) {
    const c = S.cache[i] || (S.cache[i] = {});
    const key = rev ? 'rev' : 'fwd';
    if (!c[key]) {
      const r = chopRange(i);
      const f = S.flips[i];
      c[key] = SF.processChop(S.buffer, r[0], r[1], rev ? Object.assign({}, f, { reverse: !f.reverse }) : f);
    }
    return c[key];
  }

  // ---------- playback ----------

  function stepDur() { return 60 / S.tempo / 4; }

  // A step that plays its chop backwards and cuts it short plays the front of
  // the chop reversed, so it swells up into the hit instead of missing it.
  function playsTail(i, st) { return st.rev && !S.flips[i].reverse; }

  const EDGE = 0.004; // fade on a cut edge, so it doesn't click

  // Shared by live playback and offline rendering so both sound the same.
  // len: seconds to play (0 = the whole chop).
  function startVoice(ctx, dest, i, when, voices, st, len) {
    st = st || SF.Step.make();
    const f = S.flips[i];
    const vb = voiceBuffer(i, st.rev); // warped to the Tempo
    const buf = vb.buf;
    const rate = vb.rate * SF.rateFromSemis(st.pitch);
    if (f.choke) {
      for (const v of voices) {
        if (!v.choke || v.end - EDGE <= when || v.start > when) continue;
        cutVoice(v, when, 0.008);
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    src.connect(gain);
    gain.connect(dest);
    const full = buf.duration / rate;
    const v = { src: src, gain: gain, level: st.vel, choke: f.choke, start: when, end: when + full };
    gain.gain.setValueAtTime(st.vel, when);
    let offset = 0;
    if (len && len < full) {
      v.end = when + len;
      if (playsTail(i, st)) {
        offset = buf.duration - len * rate;
        gain.gain.setValueAtTime(0, when);
        gain.gain.linearRampToValueAtTime(st.vel, when + EDGE);
      }
      gain.gain.setValueAtTime(st.vel, Math.max(when + EDGE, v.end - EDGE));
      gain.gain.linearRampToValueAtTime(0, Math.max(when + 2 * EDGE, v.end));
      src.start(when, offset);
      src.stop(v.end + 0.01);
    } else {
      src.start(when);
    }
    voices.push(v);
    // Drop finished voices so the list stays short.
    for (let k = voices.length - 1; k >= 0; k--) if (voices[k].end < when - 1) voices.splice(k, 1);
    return v;
  }

  function cutVoice(v, when, fade) {
    const g = v.gain.gain;
    g.cancelScheduledValues(when);
    g.setValueAtTime(v.level, when);
    g.linearRampToValueAtTime(0, when + fade);
    try { v.src.stop(when + fade + 0.002); } catch (e) { /* already stopped */ }
    v.end = when + fade + 0.002;
  }

  // All the hits of one step (more than one for a roll).
  function startStep(ctx, dest, i, when, voices, st) {
    const d = stepDur();
    SF.Step.hits(st).forEach(function (h) {
      startVoice(ctx, dest, i, when + h.at * d, voices, st, h.len * d);
    });
  }

  function playChop(i, st) {
    if (!S.buffer || i < 0 || i >= chopCount()) return;
    const ctx = SF.getContext();
    stopSample();
    startStep(ctx, SF.chops, i, ctx.currentTime, S.voices, st || SF.Step.make());
    flashPad(i, 0);
  }

  function flashPad(i, delayMs) {
    if (Math.floor(i / 16) !== S.bank) return;
    const el = document.querySelector('.pad[data-chop="' + i + '"]');
    if (!el) return;
    setTimeout(function () {
      el.classList.add('hit');
      clearTimeout(el._t);
      el._t = setTimeout(function () { el.classList.remove('hit'); }, 110);
    }, Math.max(0, delayMs || 0));
  }

  // Whole-sample playback with a playhead (used for tap-chopping).
  let samplePlay = null;
  function playSample() {
    if (samplePlay) { stopSample(); return; }
    const ctx = SF.getContext();
    const src = ctx.createBufferSource();
    src.buffer = S.buffer;
    src.connect(SF.chops);
    // With a selection, play just that range so the trim can be heard first.
    const sel = wf.selection;
    const offset = sel ? sel.a / S.buffer.sampleRate : 0;
    if (sel) src.start(ctx.currentTime, offset, (sel.b - sel.a) / S.buffer.sampleRate);
    else src.start(ctx.currentTime, offset);
    samplePlay = { src: src, t0: ctx.currentTime, offset: offset };
    src.onended = function () { if (samplePlay && samplePlay.src === src) stopSample(); };
    $('playSample').textContent = '■ Stop';
    $('playSample').classList.add('on');
    const tick = function () {
      if (!samplePlay) return;
      wf.playhead = samplePos();
      wf.draw();
      requestAnimationFrame(tick);
    };
    tick();
  }
  function samplePos() {
    if (!samplePlay) return -1;
    const ctx = SF.getContext();
    return Math.round((samplePlay.offset + ctx.currentTime - samplePlay.t0) * S.buffer.sampleRate);
  }
  function stopSample() {
    if (!samplePlay) return;
    const s = samplePlay;
    samplePlay = null;
    try { s.src.stop(); } catch (e) { /* already stopped */ }
    $('playSample').textContent = '▶ Sample';
    $('playSample').classList.remove('on');
    wf.playhead = -1;
    wf.draw();
  }

  // ---------- markers / chops ----------

  function setMarkers(list, keepFlips) {
    const sorted = Array.from(new Set(list.map(function (m) { return Math.max(0, Math.round(m)); })))
      .filter(function (m) { return m < S.buffer.length - 32; })
      .sort(function (a, b) { return a - b; })
      .slice(0, MAX_CHOPS);
    S.markers = sorted;
    wf.markers = S.markers;
    syncChops(keepFlips);
  }

  // Keeps per-chop arrays the same length as the marker list.
  function syncChops(keepFlips) {
    const n = chopCount();
    if (!keepFlips) S.flips = [];
    S.flips.length = Math.min(S.flips.length, n);
    for (let i = 0; i < n; i++) if (!S.flips[i]) S.flips[i] = Object.assign({}, DEFAULT_FLIP);
    S.pattern.length = Math.min(S.pattern.length, n);
    for (let i = 0; i < n; i++) if (!S.pattern[i]) S.pattern[i] = new Array(totalSteps()).fill(null);
    S.cache = [];
    if (S.selected >= n) S.selected = n - 1;
    if (S.bank * 16 >= Math.max(16, n)) S.bank = 0;
    wf.selectedMarker = -1;
    wf.selectedChop = S.selected;
    $('delMarker').disabled = true;
    renderAll();
  }

  function addMarker(pos) {
    const p = SF.snapZero(S.buffer, Math.max(0, Math.min(S.buffer.length - 1, pos)));
    if (S.markers.some(function (m) { return Math.abs(m - p) < S.buffer.sampleRate * 0.01; })) return;
    if (chopCount() >= MAX_CHOPS) { status('Max ' + MAX_CHOPS + ' chops.', 'error'); return; }
    // Insert keeping flips and pattern rows attached to the chops they belong to.
    let idx = S.markers.findIndex(function (m) { return m > p; });
    if (idx < 0) idx = S.markers.length;
    S.markers.splice(idx, 0, p);
    const base = idx > 0 ? S.flips[idx - 1] : DEFAULT_FLIP;
    S.flips.splice(idx, 0, Object.assign({}, base));
    S.pattern.splice(idx, 0, new Array(totalSteps()).fill(null));
    S.selected = idx;
    syncChops(true);
  }

  function deleteMarker(i) {
    if (i < 0 || i >= chopCount()) return;
    S.markers.splice(i, 1);
    S.flips.splice(i, 1);
    S.pattern.splice(i, 1);
    if (S.selected >= i) S.selected = Math.max(0, S.selected - 1);
    if (!chopCount()) S.selected = -1;
    syncChops(true);
  }

  function autoChop() {
    if (!S.buffer) return;
    let list;
    if ($('chopMode').value === 'equal') {
      list = SF.equalSlices(S.buffer, parseInt($('slices').value, 10));
    } else {
      list = SF.detectTransients(S.buffer, $('sensitivity').value / 100, MAX_CHOPS, S.bpm);
    }
    S.selected = 0;
    S.bank = 0;
    S.pattern = [];
    setMarkers(list, false);
    patternOriginal();
    resetFlips();
    if ($('chopMode').value === 'transient' && chopCount() < 4) {
      // Chords, pads and full songstarters have few sharp hits.
      status('Only ' + chopCount() + ' hit' + (chopCount() === 1 ? '' : 's') + ' found: this sounds sustained. ' +
        'Switch to Equal slices, raise Sensitivity, or add markers by hand.', 'error');
    } else {
      status(chopCount() + ' chops.', 'ok');
    }
  }

  function selectChop(i, play) {
    if (i < 0 || i >= chopCount()) return;
    S.selected = i;
    wf.selectedChop = i;
    if (Math.floor(i / 16) !== S.bank) { S.bank = Math.floor(i / 16); renderPads(); renderSeq(); renderBanks(); }
    updatePadSelection();
    renderEdit();
    wf.draw();
    if (play) playChop(i);
  }

  // ---------- rendering ----------

  function renderAll() {
    renderBanks();
    renderPads();
    renderEdit();
    renderSeq();
    renderInfo();
    wf.draw();
    const has = !!S.buffer;
    const hasChops = chopCount() > 0;
    ['playSample', 'tapMark', 'markMode', 'chopMode', 'sensitivity', 'slices', 'chopBtn', 'clearMarkers',
      'zoomIn', 'zoomOut', 'zoomFit', 'bpmDetect', 'selMode'].forEach(function (id) { $(id).disabled = !has; });
    renderTrim();
    ['seqPlay', 'recBtn', 'takeBtn', 'patOriginal', 'patFlip', 'patClear', 'exportChops', 'exportPattern'].forEach(function (id) {
      $(id).disabled = !hasChops;
    });
  }

  function renderInfo() {
    if (!S.buffer) { $('info').textContent = ''; return; }
    const b = S.buffer;
    let txt = fmtTime(b.duration) + ' · ' + b.sampleRate + ' Hz · ' + (b.numberOfChannels > 1 ? 'stereo' : 'mono') +
      ' · ' + chopCount() + ' chop' + (chopCount() === 1 ? '' : 's');
    if (chopCount() > 16) txt += ' (banks A–' + 'ABCD'[Math.ceil(chopCount() / 16) - 1] + ')';
    const perBar = SF.Beat.steps(S.beatStyle) / 4;
    txt += ' · ' + (Math.round(b.duration / (60 * perBar / S.bpm) * 100) / 100) + ' bars at ' + S.bpm + ' BPM';
    const sel = wf.selection;
    if (sel) {
      const sec = (sel.b - sel.a) / b.sampleRate;
      const bars = sec / (240 / S.bpm);
      txt += ' · selection ' + fmtTime(sec) + ' = ' + (Math.round(bars * 100) / 100) + ' bar' + (bars === 1 ? '' : 's') +
        ' at ' + S.bpm + ' BPM';
    }
    $('info').textContent = txt;
  }

  function renderTrim() {
    const sel = !!wf.selection;
    $('keepSel').disabled = !sel;
    $('cutSel').disabled = !sel;
    $('undoEdit').disabled = !S.history.length;
  }

  function renderBanks() {
    const el = $('banks');
    el.innerHTML = '';
    const n = Math.ceil(chopCount() / 16);
    if (n < 2) return;
    for (let b = 0; b < n; b++) {
      const btn = document.createElement('button');
      btn.className = 'btn' + (b === S.bank ? ' on' : '');
      btn.textContent = 'Bank ' + 'ABCD'[b];
      btn.addEventListener('click', function () { S.bank = b; renderBanks(); renderPads(); renderSeq(); });
      el.appendChild(btn);
    }
  }

  function renderPads() {
    const el = $('pads');
    el.innerHTML = '';
    // Grid rows top to bottom: pads 13-16, 9-12, 5-8, 1-4.
    for (let row = 3; row >= 0; row--) {
      for (let col = 0; col < 4; col++) {
        const p = row * 4 + col;
        const i = S.bank * 16 + p;
        const btn = document.createElement('button');
        btn.className = 'pad';
        btn.dataset.chop = i;
        btn.style.setProperty('--c', chopColor(i));
        const has = i < chopCount();
        btn.classList.add(has ? 'has' : 'empty');
        let tags = '';
        let len = '';
        if (has) {
          const f = S.flips[i];
          const t = [];
          if (f.reverse) t.push('REV');
          if (f.pitch) t.push((f.pitch > 0 ? '+' : '') + f.pitch + 'st');
          if (f.gain) t.push((f.gain > 0 ? '+' : '') + f.gain + 'dB');
          tags = t.join(' ');
          const r = chopRange(i);
          len = fmtTime((r[1] - r[0]) / S.buffer.sampleRate / SF.rateFromSemis(f.pitch));
        }
        btn.innerHTML = '<span class="pnum">' + padName(i) + '</span><span class="pkey">' +
          PAD_KEYS[p].toUpperCase() + '</span><span class="ptags">' + tags + '</span><span class="plen">' + len + '</span>';
        if (has) {
          btn.addEventListener('pointerdown', function (e) {
            e.preventDefault();
            hitBoth(i, { vel: 1, ms: e.timeStamp });
          });
        }
        el.appendChild(btn);
      }
    }
    updatePadSelection();
  }

  function updatePadSelection() {
    document.querySelectorAll('.pad').forEach(function (el) {
      el.classList.toggle('selected', +el.dataset.chop === S.selected);
    });
  }

  function renderEdit() {
    const i = S.selected;
    const ok = S.buffer && i >= 0 && i < chopCount();
    $('edit').classList.toggle('disabled', !ok);
    $('auditionBtn').disabled = !ok;
    if (!ok) { $('editTitle').textContent = 'no chop'; return; }
    const f = S.flips[i];
    const r = chopRange(i);
    const sr = S.buffer.sampleRate;
    $('editTitle').textContent = padName(i) + ' · ' + fmtTime(r[0] / sr) + ' → ' + fmtTime(r[1] / sr);
    $('fReverse').checked = f.reverse;
    $('fChoke').checked = f.choke;
    $('fPitch').value = f.pitch;
    $('fGain').value = f.gain;
    $('fFadeIn').value = f.fadeIn;
    $('fFadeOut').value = f.fadeOut;
    renderEditOutputs(f);
  }

  function renderEditOutputs(f) {
    $('oPitch').textContent = (f.pitch > 0 ? '+' : '') + f.pitch + ' st';
    $('oGain').textContent = (f.gain > 0 ? '+' : '') + f.gain + ' dB';
    $('oFadeIn').textContent = f.fadeIn + ' ms';
    $('oFadeOut').textContent = f.fadeOut + ' ms';
  }

  function renderSeq() {
    const el = $('seq');
    el.innerHTML = '';
    const n = chopCount();
    renderStep();
    if (!n) {
      el.innerHTML = '<div class="seq-empty">Load and chop a sample to build a pattern.</div>';
      return;
    }
    // Every bar in one chart: column template set from the pattern length.
    const total = totalSteps();
    const cols = '44px repeat(' + total + ', minmax(0, 1fr))';
    el.dataset.bars = S.bars; // fewer bars = bigger cells (see style.css)
    el.style.minWidth = (44 + total * 11) + 'px';
    const head = document.createElement('div');
    head.className = 'seq-steps';
    head.style.gridTemplateColumns = cols;
    head.innerHTML = '<span></span>' + Array.from({ length: total }, function (_, s) {
      const label = s % STEPS === 0 ? 'Bar ' + (s / STEPS + 1) : (s % 4 === 0 ? String((s % STEPS) / 4 + 1) : '');
      return '<span data-step="' + s + '"' + (s % STEPS === 0 ? ' class="bar"' : '') + '>' + label + '</span>';
    }).join('');
    el.appendChild(head);
    const first = S.bank * 16;
    const last = Math.min(n, first + 16);
    for (let i = first; i < last; i++) {
      const row = document.createElement('div');
      row.className = 'seq-row';
      row.style.gridTemplateColumns = cols;
      row.style.setProperty('--c', chopColor(i));
      const label = document.createElement('div');
      label.className = 'seq-label';
      label.textContent = padName(i);
      label.addEventListener('click', function () { selectChop(i, true); });
      row.appendChild(label);
      for (let s = 0; s < total; s++) {
        const cell = document.createElement('button');
        cell.dataset.chop = i;
        cell.dataset.step = s;
        paintCell(cell, i, s);
        cell.addEventListener('click', function (e) { cellClick(i, s, e.shiftKey || editSteps); });
        cell.addEventListener('contextmenu', function (e) { e.preventDefault(); cellClick(i, s, true); });
        row.appendChild(cell);
      }
      el.appendChild(row);
    }
    if (S.drums) el.appendChild(drumRow(cols, total));
  }

  // One row for all your drums: a cell shows the pad that plays there. A click
  // clears the step, or adds the drum pad you hit last.
  function drumRow(cols, total) {
    const row = document.createElement('div');
    row.className = 'seq-row drums' + (S.drumsOn ? '' : ' off');
    row.style.gridTemplateColumns = cols;
    const label = document.createElement('div');
    label.className = 'seq-label';
    label.textContent = 'Drums';
    row.appendChild(label);
    for (let s = 0; s < total; s++) {
      const cell = document.createElement('button');
      cell.dataset.step = s;
      cell.dataset.drum = s;
      paintDrum(cell, s);
      cell.addEventListener('click', function () {
        if (S.drumHits[s]) S.drumHits[s] = null;
        else {
          S.drumHits[s] = { [lastDrum]: 1 };
          playDrum(lastDrum, 1);
        }
        paintDrum(cell, s);
      });
      row.appendChild(cell);
    }
    return row;
  }

  function paintDrum(cell, s) {
    if (!cell) return;
    const pads = Object.keys(S.drumHits[s] || {});
    const k = s % STEPS;
    cell.className = 'cell drum' + (k % 4 === 0 ? ' beat' : '') + (k === 0 && s ? ' bar' : '') + (pads.length ? ' on' : '') +
      (cell.classList.contains('now') ? ' now' : '');
    cell.textContent = pads.length > 1 ? '+' : pads.length ? String(+pads[0] + 1) : '';
    cell.title = pads.length ? 'Drum pad ' + pads.map(function (p) { return +p + 1; }).join(', ') : '';
    cell.setAttribute('aria-label', 'Drums bar ' + (Math.floor(s / STEPS) + 1) + ' step ' + (k + 1) + (cell.title ? ': ' + cell.title : ''));
  }

  function cellAt(i, s) {
    return document.querySelector('.cell[data-chop="' + i + '"][data-step="' + s + '"]');
  }

  function paintCell(cell, i, s) {
    if (!cell) return;
    const st = S.pattern[i][s];
    const k = s % STEPS;
    let mark = '';
    if (st) mark = st.rev ? '◀' : st.roll > 1 ? String(st.roll) : st.pitch > 0 ? '▲' : st.pitch < 0 ? '▼' : '';
    const now = cell.classList.contains('now');
    cell.className = 'cell' + (k % 4 === 0 ? ' beat' : '') + (k === 0 && s ? ' bar' : '') + (st ? ' on' : '') +
      (st && st.len ? ' short' : '') + (S.step && S.step.chop === i && S.step.s === s ? ' sel' : '') + (now ? ' now' : '');
    cell.textContent = mark;
    cell.style.setProperty('--v', st ? Math.round(35 + 65 * st.vel) + '%' : '');
    const name = padName(i) + ' bar ' + (Math.floor(s / STEPS) + 1) + ' step ' + (k + 1);
    const how = st ? SF.Step.label(st) : '';
    cell.setAttribute('aria-label', name + (how ? ': ' + how : ''));
    cell.title = how;
  }

  // A click turns a step on or off. With Edit steps on (or Shift-click, or
  // right-click) it opens the step in the step editor instead.
  let editSteps = false;
  function cellClick(i, s, edit) {
    const row = S.pattern[i];
    if (row[s] && !edit) {
      row[s] = null;
      if (S.step && S.step.chop === i && S.step.s === s) selectStep(-1);
      paintCell(cellAt(i, s), i, s);
      return;
    }
    if (!row[s]) row[s] = SF.Step.make();
    selectStep(i, s);
    if (!seq.playing) playChop(i, row[s]);
  }

  function selectStep(i, s) {
    const old = S.step;
    S.step = i >= 0 ? { chop: i, s: s } : null;
    if (old && S.pattern[old.chop]) paintCell(cellAt(old.chop, old.s), old.chop, old.s);
    renderStep();
  }

  function openStep() {
    const e = S.step;
    return e && S.pattern[e.chop] ? S.pattern[e.chop][e.s] || null : null;
  }

  function renderStep() {
    const st = openStep();
    if (!st) S.step = null;
    $('stepEdit').classList.toggle('off', !st);
    ['stRev', 'stPitch', 'stVel', 'stRoll', 'stLen', 'stReset'].forEach(function (id) { $(id).disabled = !st; });
    const e = S.step;
    $('stepName').textContent = st ? padName(e.chop) + ' · bar ' + (Math.floor(e.s / STEPS) + 1) + ' step ' + (e.s % STEPS + 1) : 'no step';
    const v = st || SF.Step.make();
    $('stRev').checked = v.rev;
    $('stPitch').value = v.pitch;
    $('stVel').value = Math.round(v.vel * 100);
    $('stRoll').value = String(v.roll);
    $('stLen').value = String(v.len);
    $('oStPitch').textContent = (v.pitch > 0 ? '+' : '') + v.pitch + ' st';
    $('oStVel').textContent = Math.round(v.vel * 100) + '%';
    if (st) paintCell(cellAt(e.chop, e.s), e.chop, e.s);
  }

  // Changing the length keeps what's there; a longer pattern repeats it.
  function setBars(n) {
    const old = totalSteps();
    S.bars = n;
    const total = totalSteps();
    S.pattern = S.pattern.map(function (row) {
      const out = new Array(total);
      for (let s = 0; s < total; s++) out[s] = SF.Step.copy(row[s % old]);
      return out;
    });
    S.drumHits = SF.Drums.fit(S.drumHits, total);
    $('seqLen').value = String(n);
    $('bars').value = String(n);
    if (seq.playing && seq.step >= total) seq.step = 0;
    if (S.step && S.step.s >= total) S.step = null;
    renderSeq();
  }

  // ---------- patterns ----------

  // The original groove as one chop per step (-1 = rest): each chop at the
  // step where it starts in the loop. A loop shorter than the pattern
  // repeats to fill it (a 1-bar loop plays 4 times in the default 4 bars).
  function originalGrid() {
    const stepDur = 60 / S.bpm / 4;
    const total = totalSteps();
    const grid = new Array(total).fill(-1);
    const loopSteps = Math.max(1, Math.round(S.buffer.duration / stepDur / STEPS) * STEPS);
    for (let i = 0; i < chopCount(); i++) {
      const st0 = Math.round(S.markers[i] / S.buffer.sampleRate / stepDur);
      for (let st = st0; st < total; st += loopSteps) {
        if (grid[st] < 0) grid[st] = i;
        if (loopSteps >= total) break;
      }
    }
    return grid;
  }

  // Writes a one-chop-per-step grid into the pattern (clearing everything else).
  // hits: from SF.flipSound, or left out for plain steps.
  function setPatternFromGrid(grid, hits) {
    hits = hits || SF.flipSound(grid, 'off');
    S.pattern = [];
    S.step = null;
    for (let i = 0; i < chopCount(); i++) S.pattern.push(new Array(totalSteps()).fill(null));
    hits.forEach(function (h, s) { if (h && h.chop < chopCount()) S.pattern[h.chop][s] = h.step; });
    renderSeq();
  }

  // Pressing Play first gives back (roughly) the source groove.
  function patternOriginal() {
    setPatternFromGrid(originalGrid());
  }

  // ---------- auto-flip ----------

  function rnd(n) { return Math.floor(Math.random() * n); }
  function chance(p) { return Math.random() < p; }

  function shuffled(a) {
    a = a.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const k = rnd(i + 1);
      const t = a[i]; a[i] = a[k]; a[k] = t;
    }
    return a;
  }

  // Each style turns the pool (the pads of the current bank, A01-A16) into a
  // one-chop-per-step grid. `orig` is the original groove.
  const FLIP_STYLES = {
    // A chop on most 8ths, the occasional 16th, each bar on a downbeat chop.
    random: function (pool, total) {
      const g = new Array(total).fill(-1);
      for (let s = 0; s < total; s++) {
        const r = Math.random();
        if (s % STEPS === 0 || (s % 2 === 0 && r < 0.75) || (s % 2 === 1 && r < 0.18)) {
          g[s] = s === 0 ? pool[0] : pool[rnd(pool.length)];
        }
      }
      return g;
    },
    // Same rhythm as the original, chops swapped around.
    shuffle: function (pool, total, orig) {
      const map = shuffled(pool);
      return orig.map(function (c) { return c < 0 ? -1 : map[poolIndex(pool, c)]; });
    },
    // Hits on the beats with gaps between, plus the odd pickup 16th.
    stab: function (pool, total) {
      const g = new Array(total).fill(-1);
      for (let s = 0; s < total; s++) {
        const k = s % 4;
        if ((k === 0 && (s % STEPS === 0 || chance(0.8))) || (k === 3 && chance(0.25)) || (k === 2 && chance(0.15))) {
          g[s] = pool[rnd(pool.length)];
        }
      }
      return g;
    },
    // A chop per beat; some beats roll it as 16ths or 8ths, more often at the end of a bar.
    stutter: function (pool, total) {
      const g = new Array(total).fill(-1);
      for (let b = 0; b < total; b += 4) {
        const c = pool[rnd(pool.length)];
        const r = Math.random();
        const lastBeat = b % STEPS === STEPS - 4;
        if (r < (lastBeat ? 0.65 : 0.3)) { for (let k = 0; k < 4; k++) g[b + k] = c; }
        else if (r < 0.55) { g[b] = c; g[b + 2] = c; }
        else { g[b] = c; if (chance(0.4)) g[b + 2] = pool[rnd(pool.length)]; }
      }
      return g;
    },
    // The original groove at half speed: every hit twice as far apart.
    half: function (pool, total, orig) {
      const g = new Array(total).fill(-1);
      for (let s = 0; s < total; s += 2) g[s] = orig[s / 2];
      return g;
    },
    // Same rhythm as the original, chops in reverse order (A16 where A01 was).
    reverse: function (pool, total, orig) {
      return orig.map(function (c) { return c < 0 ? -1 : pool[pool.length - 1 - poolIndex(pool, c)]; });
    },
    // Bars 1 and 3 keep the original, bars 2 and 4 answer with a flip.
    callresp: function (pool, total, orig) {
      const answer = FLIP_STYLES.random(pool, total);
      return orig.map(function (c, s) { return isCall(s, total) ? c : answer[s]; });
    },
  };
  const FLIP_NAMES = {
    random: 'Random', shuffle: 'Shuffle', stab: 'Chop & stab', stutter: 'Stutter',
    half: 'Half-time', reverse: 'Reverse order', callresp: 'Call & response',
    original: 'Original', edit: 'Your edit', clear: 'Cleared', take: 'Take',
  };

  // Call & response: bars 1 and 3 call. In a 1-bar pattern each is half a bar.
  function isCall(s, total) {
    return Math.floor(s / (total <= STEPS ? STEPS / 2 : STEPS)) % 2 === 0;
  }

  // How long a chop plays, in 16ths at the Tempo.
  function chopSteps(i) {
    const r = chopRange(i);
    const bpm = S.warp === 'off' ? S.tempo : S.bpm;
    return (r[1] - r[0]) / S.buffer.sampleRate / SF.rateFromSemis(S.flips[i].pitch) / (60 / bpm / 4);
  }

  // Chops from other banks map onto the pool by their pad number.
  function poolIndex(pool, c) {
    const k = pool.indexOf(c);
    return k >= 0 ? k : c % pool.length;
  }

  // The last flips, so a good one can be found again. `at` is the one showing.
  const flipHistory = { list: [], at: -1 };
  const MAX_FLIPS = 20;

  function patternFlip() {
    const first = S.bank * 16;
    const pool = [];
    for (let i = first; i < Math.min(chopCount(), first + 16); i++) pool.push(i);
    if (!pool.length) return;
    const style = $('flipStyle').value;
    const total = totalSteps();
    keepShowing();
    const grid = FLIP_STYLES[style](pool, total, originalGrid());
    // The calls in Call & response stay as they were recorded.
    const locked = style === 'callresp' ? function (s) { return isCall(s, total); } : null;
    setPatternFromGrid(grid, SF.flipSound(grid, $('flipSound').value, chopSteps, locked));
    addToHistory(style);
    prewarm(false);
    status('Flip ' + (flipHistory.at + 1) + ': ' + FLIP_NAMES[style] + '. Hit Play, Flip it again, or use ◀ ▶ to go back to an earlier flip.', 'ok');
  }

  // Before the pattern is replaced: keep the edits made to the flip that's
  // showing. With no flips yet, a pattern you built by hand becomes the first.
  function keepShowing() {
    setRecording(false);
    saveFlip();
    if (flipHistory.list.length || !(S.pattern.some(function (r) { return r.some(Boolean); }) || SF.Drums.any(S.drumHits))) return;
    const now = JSON.stringify(SF.Step.pack(S.pattern));
    const orig = [];
    originalGrid().forEach(function (c, s) { if (c >= 0) orig.push([c, s]); });
    orig.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    if (now !== JSON.stringify(orig) || SF.Drums.any(S.drumHits)) addToHistory('edit');
  }

  function addToHistory(style) {
    flipHistory.list = flipHistory.list.slice(0, flipHistory.at + 1);
    flipHistory.list.push({ style: style, pattern: copyPattern(), drums: SF.Drums.fit(S.drumHits, totalSteps()) });
    if (flipHistory.list.length > MAX_FLIPS) flipHistory.list.shift();
    flipHistory.at = flipHistory.list.length - 1;
    renderFlipNav();
  }

  function copyPattern() { return SF.Step.copyPattern(S.pattern); }

  function saveFlip() {
    const f = flipHistory.list[flipHistory.at];
    if (f && f.pattern.length === S.pattern.length) {
      f.pattern = copyPattern();
      f.drums = SF.Drums.fit(S.drumHits, totalSteps());
    }
  }

  function showFlip(at) {
    if (at < 0 || at >= flipHistory.list.length) return;
    setRecording(false);
    saveFlip();
    S.step = null;
    flipHistory.at = at;
    const f = flipHistory.list[at];
    // A flip made at another length is repeated or cut to fit, like Length does.
    const total = totalSteps();
    if (f.drums) S.drumHits = SF.Drums.fit(f.drums, total);
    // Chops added or deleted since then get empty rows or are dropped.
    S.pattern = [];
    for (let i = 0; i < chopCount(); i++) {
      const row = f.pattern[i];
      const out = new Array(total).fill(null);
      if (row) for (let s = 0; s < total; s++) out[s] = SF.Step.copy(row[s % row.length]);
      S.pattern.push(out);
    }
    renderSeq();
    renderFlipNav();
    status('Flip ' + (at + 1) + ' of ' + flipHistory.list.length + ': ' + FLIP_NAMES[f.style] + '.', 'ok');
  }

  function renderFlipNav() {
    const n = flipHistory.list.length;
    $('flipPrev').disabled = flipHistory.at <= 0;
    $('flipNext').disabled = flipHistory.at >= n - 1;
    $('flipCount').textContent = n ? (flipHistory.at + 1) + '/' + n : '';
  }

  function resetFlips() {
    flipHistory.list = [];
    flipHistory.at = -1;
    renderFlipNav();
  }

  // ---------- clock: the sequencer and the drum beat ----------
  //
  // One clock runs both, one 16th-note step at a time at the Tempo, so they
  // can't drift apart. Whichever starts second waits for bar 1 of the one
  // already playing. Each step's time is worked out from the tempo as it is
  // then, so changing the tempo or the style mid-play stays in time.
  // The chops are warped from the sample's own tempo (Sample BPM) to the Tempo.

  const seq = { playing: false, pending: false, step: 0, queue: [], withBeat: false };
  const beat = { on: false, pending: false, step: 0, bar: 0, ui: [], taps: [] };
  const clock = { running: false, next: 0, last: 0, timer: 0, count: 0 };

  // For the offline render (Pattern .wav): step k of a pattern starting at base.
  function stepTime(stepIndex, base) {
    const dur = 60 / S.tempo / 4;
    return base + stepIndex * dur + (stepIndex % 2 ? S.swing * dur * 0.5 : 0);
  }

  function clockStart() {
    if (clock.running) return;
    const ctx = SF.getContext();
    clock.running = true;
    clock.next = follower.run ? syncJoin(ctx) : ctx.currentTime + 0.06;
    // After a count-in, a hit just before bar 1 still counts as bar 1.
    if (clock.count) seq.anchor = { step: 0, t: clock.next + clock.count * stepDur() };
    seq.startT = seq.anchor ? seq.anchor.t : Infinity;
    clock.timer = setInterval(clockTick, 25);
    clockTick();
    requestAnimationFrame(clockDraw);
  }

  function clockCheck() {
    if (seq.playing || seq.pending || beat.on || beat.pending) return;
    clearInterval(clock.timer);
    clock.running = false;
    clock.count = 0;
  }

  // Schedules every step that falls in the next 120 ms.
  function clockTick() {
    const ctx = SF.getContext();
    // The MPC's clock keeps correcting when the next step falls.
    if (follower.run) clock.next = Math.max(syncTime(sync.step), clock.last + 0.02);
    while (clock.running && clock.next < ctx.currentTime + 0.12) clockStep(ctx, clock.next);
  }

  function clockStep(ctx, t) {
    if (clock.count) {
      if (clock.count % 4 === 0) countClick(ctx, t, clock.count / 4);
      clock.count--;
      clock.next = t + stepDur();
      return;
    }
    clock.last = t;
    if (follower.run) syncStep(t);
    // Newcomers come in on bar 1 of whatever is already playing.
    else if (beat.pending && (!seq.playing || seq.step % STEPS === 0)) {
      beat.pending = false; beat.on = true; beat.step = 0; beat.bar = 0;
    }
    if (!follower.run && seq.pending && (!beat.on || beat.step === 0)) {
      seq.pending = false; seq.playing = true; seq.step = 0; seq.startT = t; seq.skip = null;
    }
    if (beat.on) {
      const n = SF.Beat.steps(S.beatStyle);
      if (beat.step >= n) { beat.step = 0; beat.bar++; } // style changed to 3/4 mid-bar
      if (beat.step === 0 && !seq.playing) barLine(t);
      SF.Beat.playStep(S.beatStyle, beat.step, beat.bar,
        t + SF.Beat.swingOffset(S.beatStyle, beat.step, S.tempo), S.beatFills);
      beat.ui.push({ t: t, step: beat.step, bar: beat.bar });
      if (++beat.step >= n) { beat.step = 0; beat.bar++; }
    }
    if (seq.playing) {
      if (seq.step >= totalSteps()) seq.step = 0;
      const ts = t + (seq.step % 2 ? S.swing * (60 / S.tempo / 4) * 0.5 : 0);
      seq.anchor = { step: seq.step, t: t };
      if (seq.step % STEPS === 0) barLine(t);
      for (let i = 0; i < chopCount(); i++) {
        const st = S.pattern[i] && S.pattern[i][seq.step];
        if (!st) continue;
        // You just played this one a touch early: don't sound it twice.
        if (seq.skip && seq.skip.chop === i && seq.skip.s === seq.step) { seq.skip = null; continue; }
        startStep(ctx, SF.chops, i, Math.max(ts, ctx.currentTime), S.voices, st);
        flashPad(i, (ts - ctx.currentTime) * 1000);
      }
      if (S.drums && S.drumsOn && S.drumHits[seq.step]) {
        const hits = S.drumHits[seq.step];
        const played = seq.drumSkip && seq.drumSkip.s === seq.step ? seq.drumSkip.pads : {};
        Object.keys(hits).forEach(function (p) {
          if (!played[p]) SF.Drums.play(ctx, SF.drumBus, S.drums, +p, Math.max(ts, ctx.currentTime), hits[p], S.drumVoices);
        });
      }
      if (seq.drumSkip && seq.drumSkip.s === seq.step) seq.drumSkip = null;
      seq.queue.push({ step: seq.step, time: t });
      if (++seq.step >= totalSteps()) seq.step = 0;
    }
    if (follower.run) clock.next = syncTime(++sync.step);
    else clock.next = t + stepDur();
  }

  let shownTransport = '';
  function clockDraw() {
    const now = SF.getContext().currentTime;
    let cur = null;
    while (seq.queue.length && seq.queue[0].time <= now) cur = seq.queue.shift();
    if (cur) markStep(cur.step);
    let b = null;
    while (beat.ui.length && beat.ui[0].t <= now) b = beat.ui.shift();
    if (b) showBeat(b);
    const key = [seq.playing, seq.pending, beat.on, beat.pending].join();
    if (key !== shownTransport) renderTransport();
    if (clock.running) requestAnimationFrame(clockDraw);
  }

  // The four clicks before bar 1 when recording starts from a stop.
  function countClick(ctx, t, left) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = left * 4 === countSteps() ? 1600 : 1100;
    g.gain.setValueAtTime(0.35, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    o.connect(g); g.connect(SF.master);
    o.start(t); o.stop(t + 0.06);
    setTimeout(function () {
      if (rec.on && !seq.playing) $('recBtn').textContent = '● ' + left;
    }, Math.max(0, (t - ctx.currentTime) * 1000));
  }
  function countSteps() { return S.beatWithPlay ? SF.Beat.steps(S.beatStyle) : STEPS; }

  function seqStart(countIn) {
    if (!S.buffer || !chopCount()) return;
    SF.getContext();
    stopSample();
    seq.pending = true;
    seq.step = 0;
    seq.queue = [];
    // "Drums with ▶ Play": both start together on bar 1, and ■ Stop stops both.
    seq.withBeat = S.beatWithPlay && !beat.on && !beat.pending;
    if (seq.withBeat) beatArm();
    prewarm(true);
    seq.anchor = null;
    seq.skip = null;
    seq.drumSkip = null;
    clock.count = countIn && !clock.running && !follower.run ? countSteps() : 0;
    clockStart();
    renderTransport();
  }

  // keepBeat: leave drums that ▶ Play started running (used when loading or trimming).
  function seqStop(keepBeat) {
    seq.playing = false;
    seq.pending = false;
    const ctx = SF.getContext();
    setRecording(false);
    for (const v of S.voices) {
      try {
        v.gain.gain.cancelScheduledValues(0);
        v.gain.gain.setValueAtTime(v.start > ctx.currentTime ? 0 : v.gain.gain.value, ctx.currentTime);
        v.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.02);
        v.src.stop(ctx.currentTime + 0.03);
      } catch (e) { /* already stopped */ }
    }
    S.voices = [];
    hushDrums();
    seq.queue = [];
    markStep(-1);
    if (seq.withBeat && !keepBeat) beatStop();
    seq.withBeat = false;
    clockCheck();
    renderTransport();
  }

  function beatArm() {
    SF.Beat.bus(S.beatLevel);
    beat.pending = true;
    beat.ui = [];
  }

  function beatButton() {
    if (beat.on || beat.pending) return beatStop();
    beatArm();
    clockStart();
    renderTransport();
  }

  function beatStop() {
    beat.on = false;
    beat.pending = false;
    beat.ui = [];
    seq.withBeat = false;
    SF.Beat.silence();
    clockCheck();
    showBeat(null);
    renderTransport();
  }

  function renderTransport() {
    shownTransport = [seq.playing, seq.pending, beat.on, beat.pending].join();
    const p = $('seqPlay');
    p.textContent = seq.playing ? '■ Stop' : seq.pending ? '… bar 1' : '▶ Play';
    p.classList.toggle('on', seq.playing || seq.pending);
    if (!rec.on || seq.playing) $('recBtn').textContent = '● Rec';
    $('recBtn').classList.toggle('rec', rec.on);
    $('recBtn').setAttribute('aria-pressed', String(rec.on));
    const g = $('beatGo');
    g.textContent = beat.on ? '■ Beat' : beat.pending ? '… bar 1' : '▶ Beat';
    g.classList.toggle('on', beat.on || beat.pending);
    renderTempoInfo();
  }

  function showBeat(pos) {
    const n = SF.Beat.steps(S.beatStyle) / 4;
    const at = pos ? Math.floor(pos.step / 4) : -1;
    document.querySelectorAll('#beatDots i').forEach(function (d, i) {
      d.classList.toggle('on', beat.on && i === at);
      d.classList.toggle('one', i === 0);
      d.style.display = i < n ? '' : 'none';
    });
    const bar = $('beatBar');
    const fill = pos && S.beatFills && SF.Beat.BEATS[S.beatStyle].fill !== false && pos.bar % 4 === 3;
    bar.textContent = beat.on && pos ? 'Bar ' + (pos.bar + 1) + (fill ? ' · fill' : '') : '';
  }

  function markStep(s) {
    document.querySelectorAll('.cell.now, .seq-steps span.now').forEach(function (el) { el.classList.remove('now'); });
    if (s < 0) return;
    document.querySelectorAll('.cell[data-step="' + s + '"], .seq-steps span[data-step="' + s + '"]').forEach(function (el) {
      el.classList.add('now');
    });
  }

  // ---------- playing live and recording ----------

  const rec = { on: false, hits: 0 };

  // From a stop: a one-bar count-in, then the pattern (and the drums) start and
  // every pad you play lands in the grid. While playing: punches in and out.
  function recButton() {
    if (!S.buffer || !chopCount()) return;
    if (rec.on) {
      const n = rec.hits;
      setRecording(false);
      status('Take kept: ' + n + ' hit' + (n === 1 ? '' : 's') + '. ◀ goes back to how it was before.', 'ok');
      return;
    }
    keepShowing();
    // The pattern as it is now stays in the flip history; the take is a new one.
    if (!flipHistory.list.length && (S.pattern.some(function (r) { return r.some(Boolean); }) || SF.Drums.any(S.drumHits))) addToHistory('original');
    addToHistory('take');
    rec.on = true;
    rec.hits = 0;
    if (sync.on && !follower.run && !seq.playing && !seq.pending) {
      renderTransport();
      status('Ready to record. Press Play on the MPC and play your chops: recording starts with it.');
      return;
    }
    if (!seq.playing && !seq.pending) seqStart(true);
    renderTransport();
    status('Recording. Play the pads (screen, keys or MIDI) and each hit snaps to the nearest step, on top of what\'s there. ● Rec keeps it going without recording; ■ Stop ends it.');
  }

  function setRecording(on) {
    if (rec.on === on) return;
    rec.on = on;
    saveFlip();
    renderTransport();
  }

  // Which audio is leaving the speakers right now, or null when the browser's
  // answer is out of date (it can be just after the audio wakes up).
  function outputStamp(ctx) {
    const o = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    return o && o.contextTime > 0 && Math.abs(ctx.currentTime - o.contextTime) < 0.5 &&
      Math.abs(performance.now() - o.performanceTime) < 500 ? o : null;
  }

  // The audio-clock time of a hit as you heard it. ms: the event's timeStamp.
  function hitTime(ms) {
    const ctx = SF.getContext();
    const o = outputStamp(ctx);
    if (o) {
      return o.contextTime + (ms - o.performanceTime) / 1000;
    }
    return ctx.currentTime - (ctx.outputLatency || 0) - (ctx.baseLatency || 0) - (performance.now() - ms) / 1000;
  }

  // The step nearest to a time: { s, t }, or null when the pattern isn't running.
  function nearestStep(th) {
    const a = seq.anchor;
    if (!a || !(seq.playing || seq.pending)) return null;
    const d = stepDur();
    if (th < seq.startT - d / 2) return null; // still counting in
    const around = Math.round((th - a.t) / d);
    let best = null;
    for (let k = around - 1; k <= around + 1; k++) {
      const s = ((a.step + k) % totalSteps() + totalSteps()) % totalSteps();
      const t = a.t + k * d + (s % 2 ? S.swing * d * 0.5 : 0);
      if (t < seq.startT - 0.001) continue;
      if (!best || Math.abs(t - th) < Math.abs(best.t - th)) best = { s: s, t: t, straight: a.t + k * d };
    }
    return best;
  }

  // One hit on a pad, however it was played. o: { vel, pitch, ms }
  function hitPad(i, o) {
    if (!S.buffer || i < 0 || i >= chopCount()) return;
    o = o || {};
    const st = SF.Step.make({ vel: o.vel || 1, pitch: o.pitch || 0 });
    playChop(i, st); // sound first, screen after
    if (rec.on) {
      const n = nearestStep(hitTime(o.ms == null ? performance.now() : o.ms));
      if (n) {
        S.pattern[i][n.s] = st;
        rec.hits++;
        // The clock hasn't reached that step yet: it would play the hit again.
        if (n.straight >= clock.next - 0.001) seq.skip = { chop: i, s: n.s };
        paintCell(cellAt(i, n.s), i, n.s);
      }
    }
    if (S.selected !== i) selectChop(i, false);
  }

  // ---------- recording audio ----------

  // Saves what the chops sound like as you play them, with your own timing
  // (● Rec writes steps into the pattern instead).
  const take = { state: 'off', rec: null, bars: [], count: 0, t: 0, timer: 0 };
  const MAX_TAKE = 5 * 60; // seconds

  function barLine(t) {
    take.bars.push(t);
    if (take.state === 'off' && take.bars.length > 2) take.bars.shift();
  }

  function renderTake() {
    const on = take.state === 'on', b = $('takeBtn');
    const s = on ? Math.floor((performance.now() - take.t) / 1000) : 0;
    b.textContent = on ? '■ Save audio ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') : '● Record audio';
    b.classList.toggle('rec', on);
    b.setAttribute('aria-pressed', String(on));
    if (on && s >= MAX_TAKE) takeButton();
  }

  async function takeButton() {
    if (take.state === 'busy' || (take.state === 'off' && !chopCount())) return;
    const ctx = SF.getContext();
    if (take.state === 'off') {
      take.state = 'busy';
      try {
        take.rec = await SF.Take.start(ctx, [SF.chops, SF.drumBus]);
      } catch (e) {
        take.state = 'off';
        status('Could not record audio: ' + e.message, 'error');
        return;
      }
      take.state = 'on';
      take.t = performance.now();
      take.timer = setInterval(renderTake, 250);
      renderTake();
      status('Recording audio. Play your chops with your own timing, then press ■ Save audio (Y).');
      return;
    }
    take.state = 'busy';
    clearInterval(take.timer);
    const got = await take.rec.stop();
    const rg = SF.Take.range(got, take.bars, STEPS * stepDur());
    take.state = 'off';
    take.rec = null;
    take.bars = take.bars.slice(-2);
    renderTake();
    if (!rg) { status('Nothing was played, so there is no audio to save.', 'error'); return; }
    const base = S.name + '_take' + (++take.count) + (rg.onBar ? '_' + String(S.tempo).replace('.', '_') + 'bpm' : '');
    const parts = [{ name: base, buffer: SF.Take.cut(ctx, got, rg, 0) }, { name: base + '_drums', buffer: SF.Take.cut(ctx, got, rg, 1) }]
      .filter(function (p) { return p.buffer; });
    status(saveAudio(base, parts) + ' It starts ' + (rg.onBar ? 'on a bar line, so put it on a bar in the MPC.' : 'on your first hit.'), 'ok');
  }

  // ---------- your own drums ----------

  let lastDrum = 0;

  function hushDrums() {
    const now = SF.getContext().currentTime;
    S.drumVoices.forEach(function (v) { if (v.end > now) SF.Drums.stop(v, Math.max(v.start, now)); });
    S.drumVoices = [];
  }

  function playDrum(pad, vel) {
    const ctx = SF.getContext();
    SF.Drums.play(ctx, SF.drumBus, S.drums, pad, ctx.currentTime, vel, S.drumVoices);
  }

  // A chop with your drum on top, for every pad that isn't on a Launchpad.
  function hitBoth(i, o) {
    hitDrum(i % 16, o);
    hitPad(i, o);
  }

  let toldOff = false;
  function hitDrum(pad, o) {
    if (!S.drums || !S.drums.slices[pad]) return;
    if (!S.drumsOn) {
      if (!toldOff) status('Your drums are switched off, so you only hear the chops. Tick Drums on, next to Load drums.', 'error');
      toldOff = true;
      return;
    }
    playDrum(pad, o.vel);
    lastDrum = pad;
    if (!rec.on) return;
    const n = nearestStep(hitTime(o.ms));
    if (!n) return;
    S.drumHits[n.s] = Object.assign({}, S.drumHits[n.s], { [pad]: o.vel });
    rec.hits++;
    if (n.straight >= clock.next - 0.001) {
      if (!seq.drumSkip || seq.drumSkip.s !== n.s) seq.drumSkip = { s: n.s, pads: {} };
      seq.drumSkip.pads[pad] = true;
    }
    paintDrum(document.querySelector('.cell[data-drum="' + n.s + '"]'), n.s);
  }

  function renderDrums() {
    const d = S.drums;
    $('drumInfo').textContent = d ? d.name : 'none: add your own drums to the pads';
    $('drumInfo').title = d ? d.name + ' · ' + d.slices.length + ' pads' : '';
    ['drumCutWrap', 'drumOnWrap', 'drumLevelWrap'].forEach(function (id) { $(id).hidden = !d; });
    $('drumOn').checked = S.drumsOn;
    $('drumLevel').value = Math.round(S.drumLevel * 100);
    if (SF.drumBus) SF.drumBus.gain.value = S.drumLevel;
    if (!d) return;
    $('drumCutWrap').hidden = !d.loop;
    const mpc = d.mpc.length > 0;
    $('drumCut').options[0].hidden = $('drumCut').options[0].disabled = !mpc;
    const same = mpc && JSON.stringify(d.slices) === JSON.stringify(d.mpc);
    $('drumCut').value = same ? 'mpc' : String(d.slices.length);
  }

  function loadDrums(list) {
    const files = Array.from(list);
    if (!files.length) return;
    status('Loading drums…');
    return Promise.all(files.map(function (f) {
      return f.arrayBuffer().then(function (ab) { return { name: f.name, ab: ab }; });
    })).then(SF.Drums.make).then(function (set) {
      const left = set.left;
      delete set.left;
      set.id = newId();
      S.drums = set;
      S.drumsOn = true;
      lastDrum = 0;
      renderDrums();
      renderSeq();
      const n = set.slices.length;
      status('Drums loaded: ' + set.name + ' on pads A01' + (n > 1 ? '–' + padName(n - 1) : '') + (set.mpc.length ? ', cut like in the MPC' : '') +
        '. Hit a pad to play the chop and the drum together (on a Launchpad: the bottom-left block).' + (left ? ' ' + left + ' more did not fit on 16 pads.' : ''), 'ok');
    }).catch(function (err) {
      console.error(err);
      status('Could not load those drums (' + (err && err.message || err) + ').', 'error');
    });
  }
  SF.loadDrums = loadDrums;

  function drumsUsed() { return !!(S.drums && S.drumsOn && SF.Drums.any(S.drumHits)); }

  // Several .wav files go in one zip: Chrome can block a second download.
  // They share one volume change, so their balance stays as you heard it.
  // parts: [{ name, buffer }]. Returns what to tell the user.
  function saveAudio(base, parts) {
    const peak = Math.max.apply(null, parts.map(function (p) { return SF.peak(p.buffer); }));
    const scale = peak > 0.99 ? 0.98 / peak : 1;
    const wavs = parts.map(function (p) { return { name: p.name + '.wav', data: SF.encodeWav(p.buffer, bitDepth(), scale) }; });
    const file = parts.length > 1 ? base + '.zip' : wavs[0].name;
    SF.download(parts.length > 1 ? SF.makeZip(wavs) : new Blob([wavs[0].data], { type: 'audio/wav' }), file);
    return 'Saved ' + file + ' to your Downloads' + (parts.length > 1 ? ' (chops and drums as two .wav files that line up)' : '') + '.' +
      (scale < 1 ? ' Turned down ' + (-20 * Math.log10(scale)).toFixed(1) + ' dB to avoid clipping.' : '');
  }

  // Chrome plays nothing on a page until it has been clicked or typed on, and
  // hitting a MIDI pad doesn't count. Say so, or the pads just seem dead.
  let silent = false;
  function askForClick() {
    if (silent || SF.getContext().state === 'running') return;
    silent = true;
    status('Your controller works, but Chrome keeps this page silent until you click it. Click anywhere on this page once.', 'error');
  }
  function wakeAudio() {
    const ctx = SF.getContext();
    if (!silent) return;
    ctx.resume().then(function () {
      if (!silent || ctx.state !== 'running') return;
      silent = false;
      status('Sound is on. Hit a pad.', 'ok');
    });
  }
  window.addEventListener('pointerup', wakeAudio, true);
  window.addEventListener('keydown', wakeAudio, true);

  function onMidi(ev, ms) {
    if (ev.type === 'play') { if (sync.on) return; if (chopCount()) seq.playing || seq.pending ? seqStop() : seqStart(); return; }
    if (ev.type === 'rec') { recButton(); return; }
    askForClick();
    const vel = S.fullLevel ? 1 : Math.max(0.15, Math.round(ev.vel * 100) / 100);
    if (ev.lp) {
      // On a Launchpad only the bottom-left block has the drums, so the others
      // can play the chops on their own.
      if (ev.pad < 16 && (ev.ch === 16 || S.launchpad !== 'user')) hitDrum(ev.pad, { vel: vel, ms: ms });
      // Channel 16 means the Launchpad's User page was set up for this app.
      if (ev.ch === 16 && S.launchpad !== 'user') {
        setLaunchpad('user');
        status('Launchpad: the User page now plays your chops. Drums and Keys are left to the MPC.', 'ok');
      }
      if (S.launchpad === 'user') {
        if (ev.ch === 16) hitPad(ev.pad, { vel: vel, ms: ms });
        return;
      }
      if (S.launchpad === 'block' && ev.pad > 15) return;
      if (S.launchpad === 'left' || S.launchpad === 'four') {
        // Top left repeats the bottom left's chops. The MPC hears it as B01-B16,
        // so with that bank empty you get the flip without the track's A pads.
        // The right side plays them pitched: down at the bottom, up at the top.
        const block = ev.pad >> 4;
        if (block > 1 && S.launchpad === 'left') return;
        const pitch = block < 2 ? 0 : block === 2 ? -S.lpShift : S.lpShift;
        hitPad(S.bank * 16 + ev.pad % 16, { vel: vel, pitch: pitch, ms: ms });
        return;
      }
      // All 64: each block is always its own bank, whichever is on screen.
      if (S.launchpad === 'all') { hitPad(ev.pad, { vel: vel, ms: ms }); return; }
    }
    // 16 pads follow the bank on screen.
    if (ev.type === 'pad') hitBoth(ev.pad < 16 ? S.bank * 16 + ev.pad : ev.pad, { vel: vel, ms: ms });
    else hitPad(S.selected, { vel: vel, pitch: ev.semis, ms: ms });
  }

  function showLaunchpad() {
    $('launchpad').value = S.launchpad;
    $('lpShift').value = S.lpShift;
    $('lpShiftWrap').hidden = S.launchpad !== 'four';
  }

  function setLaunchpad(v) {
    S.launchpad = v;
    showLaunchpad();
    saveBeat();
  }

  function connectMidi() {
    if ($('midiInfo').textContent === 'off') $('midiInfo').textContent = 'waiting: click Allow if Chrome asks';
    return openMidi().then(function () {
      try { localStorage.setItem('sf.midi', '1'); } catch (e) { /* private mode */ }
    }, function (err) {
      $('midiInfo').textContent = 'off';
      throw err;
    });
  }

  function openMidi() {
    return SF.connectMidi(onMidi, function (names) {
      // One name per controller: most show up as several ports.
      const shown = names.map(SF.deviceName).filter(function (n, i, all) { return all.indexOf(n) === i; });
      $('midiInfo').title = names.join('\n');
      $('midiInfo').textContent = shown.length ? shown.join(', ') : 'no controller found: plug it in';
      $('midiBtn').classList.toggle('on', shown.length > 0);
      sync.iac = names.some(function (n) { return /\bIAC\b/i.test(n); });
      renderSync();
    }, onClock);
  }
  // ---------- following the MPC ----------
  //
  // With Follow MPC on, the MPC's MIDI clock replaces the app's own: its Play
  // starts the pattern, its Stop stops it, and every step is placed from its
  // ticks. The ticks also drive the scheduler, so it keeps time with the MPC's
  // window in front (browsers slow a hidden page's timers down).

  const sync = { on: false, step: 0, now: false, nudge: 0, off: null, iac: false, bpm: 0, shown: '' };
  const follower = new SF.ClockFollower();

  // The audio-clock time that comes out of the speakers at a page time (ms).
  function syncMap() {
    const ctx = SF.getContext();
    const o = outputStamp(ctx);
    const off = o
      ? o.contextTime - o.performanceTime / 1000
      : ctx.currentTime - (ctx.outputLatency || 0) - (ctx.baseLatency || 0) - performance.now() / 1000;
    if (sync.off === null || Math.abs(off - sync.off) > 0.03) sync.off = off;
    else sync.off += (off - sync.off) * 0.05;
  }

  function syncTime(k) { return follower.stepTime(k) / 1000 + sync.off + sync.nudge / 1000; }

  // Where to come in: the first step from the top, or the next one still ahead.
  function syncJoin(ctx) {
    if (!sync.now) {
      sync.step = Math.max(0, Math.floor(follower.n / 6));
      while (syncTime(sync.step) < ctx.currentTime) sync.step++;
    }
    clock.last = 0;
    return syncTime(sync.step);
  }

  // Puts the pattern and the drums where the MPC is.
  function syncStep(t) {
    const pos = Math.max(0, follower.pos + sync.step);
    const join = sync.now || pos % STEPS === 0;
    if (join && beat.pending) { beat.pending = false; beat.on = true; }
    if (join && seq.pending) { seq.pending = false; seq.playing = true; seq.startT = t; seq.skip = null; }
    sync.now = false;
    const n = SF.Beat.steps(S.beatStyle);
    if (beat.on) { beat.step = pos % n; beat.bar = Math.floor(pos / n); }
    if (seq.playing) seq.step = pos % totalSteps();
  }

  function onClock(data, ms, port) {
    if (!sync.on) return;
    const what = follower.message(data, ms, port, S.tempo);
    if (what === 'start') {
      sync.off = null;
      syncMap();
      syncStart();
    } else if (what === 'stop') {
      syncStop();
    } else if (what === 'tick') {
      syncMap();
      if (follower.ticks.length >= 24 && follower.n % 12 === 0) {
        sync.bpm = follower.bpm();
        if (sync.bpm >= 40 && sync.bpm <= 240 && Math.abs(sync.bpm - S.tempo) > 0.05) setTempo(sync.bpm, true);
      }
      if (follower.run && clock.running) clockTick();
    }
    renderSync();
  }

  function syncStart() {
    const armed = rec.on;
    if (seq.playing || seq.pending) seqStop();
    if (beat.on || beat.pending) beatStop();
    if (!S.buffer || !chopCount()) return;
    sync.step = 0;
    sync.now = true;
    seqStart();
    if (armed) { rec.on = true; renderTransport(); }
    askForClick();
  }

  function syncStop() {
    sync.now = false;
    if (seq.playing || seq.pending) seqStop();
    if (beat.on || beat.pending) beatStop();
    setRecording(false);
  }

  function setSync(on) {
    if (sync.on && !on && follower.run) syncStop();
    sync.on = on;
    sync.bpm = 0;
    Object.assign(follower, new SF.ClockFollower());
    $('mpcSync').checked = on;
    $('nudgeWrap').hidden = !on;
    renderSync();
  }

  function renderSync() {
    const txt = !sync.on ? ''
      : follower.run ? 'Playing with the MPC' + (sync.bpm ? ' at ' + sync.bpm + ' BPM' : '')
      : performance.now() - follower.last < 1500 && follower.last ? 'Hearing the MPC' + (sync.bpm ? ' at ' + sync.bpm + ' BPM' : '') + '. Press Play on it.'
      : sync.iac ? 'Ready. Press Play on the MPC.'
      : 'No IAC Driver yet: turn it on in Audio MIDI Setup (steps in the Guide).';
    if (txt === sync.shown) return;
    sync.shown = txt;
    $('syncInfo').textContent = txt;
    $('syncInfo').classList.toggle('live', follower.run);
    $('tempo').disabled = $('tempoTap').disabled = sync.on && follower.run;
  }

  setInterval(function () {
    if (!sync.on) return;
    if (follower.lost(performance.now())) {
      syncStop();
      status('The MPC\'s clock stopped coming, so the pattern stopped too.', 'error');
    }
    renderSync();
  }, 500);

  SF.onClock = onClock;
  SF.follower = follower;
  SF.onMidi = onMidi;
  SF.hitPad = hitPad;
  SF.nearestStep = nearestStep;

  // ---------- tempo and warp ----------

  // How much faster than its own tempo the sample plays (1 = as recorded).
  function warpRatio() {
    return S.buffer && S.bpm > 0 ? S.tempo / S.bpm : 1;
  }
  SF.warpRatio = warpRatio;

  // The buffer and playback rate a chop plays with at the current tempo.
  // Keep pitch: the chop is time-stretched (cached per tempo).
  // Repitch: it plays faster or slower, so the pitch moves too, like a record.
  // Off: as recorded; each chop still starts on its step.
  function voiceBuffer(i, rev) {
    const base = chopBuffer(i, rev);
    const pitch = SF.rateFromSemis(S.flips[i].pitch);
    const r = warpRatio();
    if (S.warp === 'off' || Math.abs(r - 1) < 0.002) return { buf: base, rate: pitch };
    if (S.warp === 'repitch') return { buf: base, rate: pitch * r };
    const factor = Math.round(1e4 / r) / 1e4;
    const key = i * 2 + (rev ? 1 : 0);
    const w = S.warped[key];
    if (w && w.src === base && w.factor === factor) return { buf: w.out, rate: pitch };
    const out = SF.stretch(base, factor);
    S.warped[key] = { src: base, factor: factor, out: out };
    return { buf: out, rate: pitch };
  }

  // Stretches the chops ahead of time so playback doesn't have to.
  // now: do the chops the pattern uses right away (before Play starts).
  let prewarmTimer = 0;
  function prewarm(now) {
    clearTimeout(prewarmTimer);
    if (!S.buffer || S.warp !== 'stretch' || Math.abs(warpRatio() - 1) < 0.002) return;
    const used = [], rest = [];
    for (let i = 0; i < chopCount(); i++) {
      const row = S.pattern[i] || [];
      const isUsed = row.some(function (st) { return st && !st.rev; });
      (isUsed ? used : rest).push([i, false]);
      if (row.some(function (st) { return st && st.rev; })) used.push([i, true]);
    }
    if (now) used.forEach(function (u) { voiceBuffer(u[0], u[1]); });
    const todo = now ? rest : used.concat(rest);
    const next = function () {
      const u = todo.shift();
      if (!u) return;
      if (u[0] < chopCount()) voiceBuffer(u[0], u[1]);
      prewarmTimer = setTimeout(next, 0);
    };
    prewarmTimer = setTimeout(next, now ? 0 : 150);
  }

  // Sample BPM: the sample's own tempo. Until you set the Tempo yourself
  // (type it, Tap it), the Tempo follows it, so nothing is warped.
  function setBpm(v, note) {
    v = Math.round(Math.max(40, Math.min(240, v)) * 10) / 10;
    if (!isFinite(v)) return;
    S.bpm = v;
    $('bpm').value = v;
    if (!S.tempoSet) setTempo(v);
    renderTempoInfo();
    renderInfo();
    prewarm(false);
    if (note) status(note, 'ok');
  }

  // Tempo: what the beat and the pattern play at.
  function setTempo(v, byUser) {
    v = Math.round(Math.max(40, Math.min(240, v)) * 10) / 10;
    if (!isFinite(v)) return;
    S.tempo = v;
    if (byUser) S.tempoSet = true;
    $('tempo').value = v;
    renderTempoInfo();
    prewarm(false);
    saveBeat();
  }

  function renderTempoInfo() {
    const el = $('tempoInfo');
    if (!S.buffer) { el.textContent = 'Load a sample: its chops play in time with the beat.'; return; }
    const r = warpRatio();
    let txt = 'Sample ' + S.bpm + ' BPM';
    if (Math.abs(r - 1) < 0.002) {
      txt += ' = Tempo, so it plays as recorded.';
    } else {
      const pct = Math.round(Math.abs(r - 1) * 100);
      const how = S.warp === 'stretch' ? 'stretched ' + pct + '% ' + (r > 1 ? 'faster' : 'slower') + ', same pitch'
        : S.warp === 'repitch' ? (r > 1 ? 'sped up ' : 'slowed down ') + pct + '%, pitch ' +
          (r > 1 ? '+' : '−') + Math.abs(12 * Math.log2(r)).toFixed(1) + ' st'
        : 'not warped: each chop starts on its step, ' + (r > 1 ? 'long ones get cut off' : 'with gaps between');
      txt += ' → plays at ' + S.tempo + ' (' + how + ').';
    }
    el.textContent = txt;
    $('matchBeat').disabled = Math.abs(r - 1) < 0.002;
  }

  function syncBeatControls() {
    $('beatStyle').value = S.beatStyle;
    $('beatLevel').value = S.beatLevel;
    $('beatFills').checked = S.beatFills;
    $('beatWithPlay').checked = S.beatWithPlay;
    $('warp').value = S.warp;
    $('tempo').value = S.tempo;
    showBeat(null);
  }

  function saveBeat() {
    try {
      localStorage.setItem('sf.beat', JSON.stringify({
        beatStyle: S.beatStyle, beatLevel: S.beatLevel, beatFills: S.beatFills, beatWithPlay: S.beatWithPlay,
        warp: S.warp, tempo: S.tempo, tempoSet: S.tempoSet, lpBlocks: S.launchpad, lpShift: S.lpShift, sync: sync.on, nudge: sync.nudge,
      }));
    } catch (e) { /* private mode */ }
  }

  function loadBeatPrefs() {
    let p = {};
    try { p = JSON.parse(localStorage.getItem('sf.beat') || '{}') || {}; } catch (e) { /* ignore */ }
    if (p.beatStyle && SF.Beat.BEATS[p.beatStyle]) S.beatStyle = p.beatStyle;
    if (typeof p.beatLevel === 'number') S.beatLevel = p.beatLevel;
    if (typeof p.beatFills === 'boolean') S.beatFills = p.beatFills;
    if (typeof p.beatWithPlay === 'boolean') S.beatWithPlay = p.beatWithPlay;
    if (['stretch', 'repitch', 'off'].indexOf(p.warp) >= 0) S.warp = p.warp;
    if ([1, 2, 3, 4, 5, 7, 12].indexOf(p.lpShift) >= 0) S.lpShift = p.lpShift;
    if (['four', 'left', 'block', 'all', 'user'].indexOf(p.lpBlocks) >= 0) S.launchpad = p.lpBlocks;
    // Saved by v1.7, where the two left blocks were the default.
    else if (['block', 'all', 'user'].indexOf(p.lpPads) >= 0) S.launchpad = p.lpPads;
    // Saved by v1.5 or v1.6, where bottom left was simply the default.
    else if (p.launchpad === 'keys' || p.launchpad === 'user') S.launchpad = 'user';
    else if (p.launchpad === 'all') S.launchpad = 'all';
    else if (p.padLock === false) S.launchpad = 'all';
    if (typeof p.nudge === 'number') sync.nudge = p.nudge;
    showLaunchpad();
    $('nudge').value = sync.nudge;
    setSync(!!p.sync);
    if (p.tempoSet && p.tempo >= 40 && p.tempo <= 240) { S.tempo = p.tempo; S.tempoSet = true; }
  }

  // "Loop is N bars": the sample's tempo from its length.
  function setLoopBars(n) {
    if (!S.buffer) return;
    if (!n) {
      const fromName = SF.bpmFromName(S.name);
      setBpm(fromName ? SF.bpmFromLength(S.buffer.duration, fromName) : SF.detectBPM(S.buffer));
      return;
    }
    const perBar = SF.Beat.steps(S.beatStyle) / 4; // beats in a bar (3 for the 3/4 styles)
    setBpm(60 * n * perBar / S.buffer.duration, 'Sample is ' + n + ' bar' + (n > 1 ? 's' : '') + ' long, so its tempo is ' +
      (Math.round(600 * n * perBar / S.buffer.duration) / 10) + ' BPM.');
  }

  // ---------- loading ----------

  function loadFile(file) {
    if (!file) return;
    status('Decoding ' + file.name + '…');
    file.arrayBuffer().then(function (ab) {
      return loadArrayBuffer(ab, file.name);
    }).catch(function (err) {
      decodeFailed(file.name, err);
    });
  }

  function decodeFailed(name, err) {
    console.error(err);
    const ext = (name.split('.').pop() || '').toLowerCase();
    let tip = 'Try converting it to WAV.';
    if (ext === 'mp4' || ext === 'm4a' || ext === 'mov') tip = 'This browser could not read the audio track. Chrome or Safari on a Mac read MP4/AAC; a video with no audio track, or HEVC/ALAC audio, may fail.';
    status('Could not decode "' + name + '". ' + tip, 'error');
  }

  function loadArrayBuffer(ab, name) {
    if (seq.playing || seq.pending) seqStop(true);
    stopSample();
    if (SF.Store.isFile(ab)) return openProjectFile(ab, name);
    return SF.decode(ab).then(function (buffer) {
      if (!buffer || !buffer.length) throw new Error('empty audio');
      return flushSave().then(function () { return buffer; });
    }).then(function (buffer) {
      startProject();
      S.name = safeName(name);
      S.fileName = name;
      S.history = [];
      $('fileName').textContent = name;
      $('waveEmpty').hidden = true;
      const fromName = SF.bpmFromName(name);
      if (fromName) {
        setBpm(SF.bpmFromLength(buffer.duration, fromName));
      } else {
        setBpm(SF.detectBPM(buffer));
      }
      useBuffer(buffer);
      status('Loaded ' + name + ' · ' + chopCount() + ' chops · ' + S.bpm + ' BPM' +
        (fromName ? ' (from file name)' : ' (detected)') + '.', 'ok');
    }).catch(function (err) { decodeFailed(name, err); });
  }
  SF.loadArrayBuffer = loadArrayBuffer;

  // Shows a buffer and chops it. Used on load and after every Keep / Cut / Undo.
  function useBuffer(buffer) {
    if (seq.playing || seq.pending) seqStop(true);
    stopSample();
    S.buffer = buffer;
    S.audioId = newId();
    S.warped = [];
    $('loopBars').value = '0';
    S.selected = -1;
    S.bank = 0;
    wf.setBuffer(buffer);
    // Every load starts on the default 4 bars; Length can shrink it.
    S.bars = 4;
    S.drumHits = SF.Drums.fit([], totalSteps());
    $('seqLen').value = String(S.bars);
    $('bars').value = String(S.bars);
    // Drums chop well on transients. Sustained material (chords, pads)
    // gives too few or too many, so slice it per bar instead.
    $('chopMode').value = 'transient';
    const hits = SF.detectTransients(buffer, $('sensitivity').value / 100, MAX_CHOPS, S.bpm).length;
    if (hits < 4 || hits > 32) {
      const bars = buffer.duration / (240 / S.bpm);
      const n = [4, 8, 16, 32].reduce(function (a, b) { return Math.abs(b - bars) < Math.abs(a - bars) ? b : a; });
      $('chopMode').value = 'equal';
      $('slices').value = String(n);
    }
    $('chopMode').dispatchEvent(new Event('change'));
    autoChop();
    selectChop(0, false);
    renderTempoInfo();
  }

  // ---------- trim ----------

  // Keep: trim the sample to the selection. Cut: remove the selection and
  // join the two sides. Either way the sample is chopped again from scratch.
  function editBuffer(kind) {
    const sel = wf.selection;
    if (!S.buffer || !sel) return;
    const src = S.buffer;
    // Land both edges on zero crossings so the new start, end or join doesn't click.
    const a = sel.a <= 0 ? 0 : SF.snapZero(src, sel.a);
    const b = sel.b >= src.length ? src.length : SF.snapZero(src, sel.b);
    const len = kind === 'keep' ? b - a : src.length - (b - a);
    if (len < src.sampleRate * 0.05) {
      status(kind === 'keep' ? 'Selection is too short to keep.' : 'That would cut almost everything. Use Keep instead.', 'error');
      return;
    }
    const out = new AudioBuffer({ numberOfChannels: src.numberOfChannels, length: len, sampleRate: src.sampleRate });
    for (let c = 0; c < src.numberOfChannels; c++) {
      const x = src.getChannelData(c);
      const y = out.getChannelData(c);
      if (kind === 'keep') {
        y.set(x.subarray(a, b));
      } else {
        y.set(x.subarray(0, a));
        y.set(x.subarray(b), a);
      }
    }
    S.history.push(src);
    if (S.history.length > 20) S.history.shift();
    useBuffer(out);
    const bars = out.duration / (240 / S.bpm);
    status((kind === 'keep' ? 'Trimmed to ' : 'Cut. Now ') + fmtTime(out.duration) + ' (' +
      (Math.round(bars * 100) / 100) + ' bars) · ' + chopCount() + ' chops. Undo puts it back.', 'ok');
  }

  function undoEdit() {
    if (!S.history.length) return;
    useBuffer(S.history.pop());
    status('Undone · ' + fmtTime(S.buffer.duration) + ' · ' + chopCount() + ' chops.', 'ok');
  }

  // Selection edges snap to the beat grid (counted from the start of the
  // sample) when Snap to beat is on.
  function snapToBeat(s) {
    if (!S.buffer || !$('snapBeat').checked) return s;
    const len = 60 / S.bpm * S.buffer.sampleRate;
    return Math.min(S.buffer.length, Math.round(s / len) * len);
  }

  // ---------- saved projects ----------
  //
  // Everything saves by itself to this browser a moment after it changes. A
  // sample you load starts a new session; naming it keeps it for good, and
  // only the last few unnamed ones are kept.

  const proj = { id: '', name: '', named: false, savedJson: '', savedAudio: '', savedDrums: '', busy: null, failed: false };

  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  function startProject() {
    proj.id = newId();
    proj.name = '';
    proj.named = false;
    proj.savedJson = '';
    proj.savedAudio = '';
    renderProject();
  }

  // The whole session except the audio itself.
  function snapshot() {
    return {
      fileName: S.fileName, name: S.name,
      markers: S.markers.slice(), flips: S.flips.map(function (f) { return Object.assign({}, f); }),
      pattern: SF.Step.pack(S.pattern), bars: S.bars, selected: S.selected, bank: S.bank,
      bpm: S.bpm, tempo: S.tempo, tempoSet: S.tempoSet, warp: S.warp, swing: S.swing,
      beatStyle: S.beatStyle, beatLevel: S.beatLevel, beatFills: S.beatFills, beatWithPlay: S.beatWithPlay,
      chopMode: $('chopMode').value, slices: $('slices').value, sensitivity: $('sensitivity').value,
      flipStyle: $('flipStyle').value, flipSound: $('flipSound').value,
      history: flipHistory.list.map(function (f) {
        return { style: f.style, steps: (f.pattern[0] || []).length, chops: f.pattern.length, pattern: SF.Step.pack(f.pattern), drums: f.drums };
      }),
      historyAt: flipHistory.at,
      drums: S.drums ? { id: S.drums.id, name: S.drums.name, loop: S.drums.loop, slices: S.drums.slices, mpc: S.drums.mpc } : null,
      drumsOn: S.drumsOn, drumLevel: S.drumLevel, drumHits: S.drumHits,
    };
  }

  function record() {
    return {
      id: proj.id, v: 1, title: proj.name || S.fileName || S.name, named: proj.named, savedAt: Date.now(),
      audioId: S.audioId, seconds: S.buffer.duration, chops: chopCount(), data: snapshot(),
    };
  }

  // Saves if anything changed since the last save.
  function flushSave() {
    if (proj.busy) return proj.busy.then(flushSave);
    if (!S.buffer || !proj.id) return Promise.resolve();
    const r = record();
    const json = JSON.stringify([r.title, r.named, r.audioId, r.data]);
    if (json === proj.savedJson) return Promise.resolve();
    const buffer = proj.savedAudio === r.audioId ? null : S.buffer;
    const drumId = S.drums ? S.drums.id : '';
    proj.busy = SF.Store.save(r, buffer, drumId && proj.savedDrums !== drumId ? S.drums.buffer : null).then(function () {
      if (proj.id === r.id) { proj.savedJson = json; proj.savedAudio = r.audioId; proj.savedDrums = drumId; }
      proj.failed = false;
    }, function (err) {
      console.error(err);
      if (!proj.failed) {
        status('This session could not be saved in the browser (' + (err && err.message || err) +
          '). Use Projects → Save to file to keep it.', 'error');
      }
      proj.failed = true;
    }).then(function () { proj.busy = null; renderProject(); });
    return proj.busy;
  }

  function applyProject(p, buffer, drums) {
    const d = p.data;
    if (seq.playing || seq.pending) seqStop(true);
    stopSample();
    clearTimeout(prewarmTimer);
    S.buffer = buffer;
    S.audioId = p.audioId;
    S.fileName = d.fileName;
    S.name = d.name;
    S.history = [];
    S.cache = [];
    S.warped = [];
    S.step = null;
    ['bars', 'bank', 'bpm', 'tempo', 'tempoSet', 'warp', 'swing', 'beatLevel', 'beatFills', 'beatWithPlay'].forEach(function (k) {
      S[k] = d[k];
    });
    if (SF.Beat.BEATS[d.beatStyle]) S.beatStyle = d.beatStyle;
    S.markers = d.markers.slice();
    S.flips = d.flips.map(function (f) { return Object.assign({}, DEFAULT_FLIP, f); });
    S.pattern = SF.Step.unpack(d.pattern, S.markers.length, totalSteps());
    // Projects saved before v2.0 say nothing about drums: keep the ones loaded.
    if (d.drums !== undefined) {
      S.drums = d.drums && drums ? Object.assign({}, d.drums, { buffer: drums }) : null;
      S.drumsOn = d.drumsOn;
      S.drumLevel = d.drumLevel;
    }
    S.drumHits = SF.Drums.fit(d.drumHits || [], totalSteps());
    S.selected = d.selected;
    flipHistory.list = d.history.map(function (f) {
      return { style: f.style, pattern: SF.Step.unpack(f.pattern, f.chops, f.steps), drums: f.drums };
    });
    flipHistory.at = d.historyAt;
    $('fileName').textContent = d.fileName;
    $('waveEmpty').hidden = true;
    ['chopMode', 'slices', 'sensitivity', 'flipStyle', 'flipSound'].forEach(function (id) { $(id).value = d[id]; });
    $('chopMode').dispatchEvent(new Event('change'));
    $('loopBars').value = '0';
    $('seqLen').value = $('bars').value = String(S.bars);
    $('bpm').value = S.bpm;
    $('swing').value = Math.round(S.swing * 100);
    $('oSwing').textContent = $('swing').value + '%';
    syncBeatControls();
    renderDrums();
    wf.setBuffer(buffer);
    wf.markers = S.markers;
    syncChops(true);
    renderFlipNav();
    renderTempoInfo();
    prewarm(false);
    proj.id = p.id;
    proj.name = p.named ? p.title : '';
    proj.named = p.named;
    proj.savedAudio = p.audioId;
    proj.savedDrums = d.drums && drums ? d.drums.id : '';
    proj.savedJson = JSON.stringify([p.title, p.named, p.audioId, snapshot()]);
    renderProject();
  }

  function openProject(id) {
    return flushSave().then(function () { return SF.Store.load(id); }).then(function (x) {
      applyProject(x.project, x.buffer, x.drums);
      status('Opened ' + x.project.title + '.', 'ok');
    }).catch(function (err) {
      console.error(err);
      status('Could not open that project: ' + (err && err.message || err) + '.', 'error');
    });
  }

  // A project file always opens as its own project, never over another one.
  function openProjectFile(ab, name) {
    return flushSave().then(function () {
      const x = SF.Store.fromFile(ab);
      x.project.id = newId();
      x.project.audioId = newId();
      if (x.project.data.drums) x.project.data.drums.id = newId();
      applyProject(x.project, x.buffer, x.drums);
      proj.savedAudio = proj.savedDrums = proj.savedJson = '';
      status('Opened ' + name + '.', 'ok');
      return flushSave();
    }).catch(function (err) {
      console.error(err);
      status('Could not open "' + name + '": ' + (err && err.message || err) + '.', 'error');
    });
  }

  function renderProject() {
    $('projBtn').textContent = proj.named ? 'Projects: ' + proj.name : 'Projects';
    $('projSave').disabled = $('projFile').disabled = !S.buffer;
    $('projCopy').hidden = !proj.named;
    $('projSave').textContent = proj.named ? 'Rename' : 'Save';
  }

  function renderProjectList() {
    const el = $('projList');
    return SF.Store.list().then(function (list) {
      el.innerHTML = '';
      if (!list.length) el.innerHTML = '<p class="dim">Nothing saved yet. Load a sample and it saves by itself.</p>';
      list.forEach(function (p) {
        const row = document.createElement('div');
        row.className = 'proj-row' + (p.id === proj.id ? ' open' : '');
        const info = document.createElement('div');
        info.className = 'proj-info';
        const b = document.createElement('b');
        b.textContent = p.title;
        const d = document.createElement('span');
        d.textContent = (p.named ? '' : 'Not named · ') + p.chops + ' chops · ' + p.data.tempo + ' BPM · ' +
          new Date(p.savedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        info.append(b, d);
        const open = document.createElement('button');
        open.className = 'btn';
        open.textContent = p.id === proj.id ? 'Open now' : 'Open';
        open.disabled = p.id === proj.id;
        open.addEventListener('click', function () { $('projDialog').close(); openProject(p.id); });
        const del = document.createElement('button');
        del.className = 'btn ghost';
        del.textContent = 'Delete';
        del.disabled = p.id === proj.id;
        del.title = del.disabled ? 'Open another project first' : 'Delete this project';
        del.addEventListener('click', function () {
          if (del.textContent === 'Delete') {
            del.textContent = 'Delete for good?';
            setTimeout(function () { del.textContent = 'Delete'; }, 4000);
            return;
          }
          SF.Store.remove(p.id).then(renderProjectList);
        });
        row.append(info, open, del);
        el.appendChild(row);
      });
    }).catch(function (err) {
      el.textContent = 'This browser is not letting the page save (' + (err && err.message || err) + '). Save to file still works.';
    });
  }

  function saveNamed(copy) {
    const name = $('projName').value.trim();
    if (!name) { $('projName').focus(); return; }
    flushSave().then(function () {
      if (copy) { proj.id = newId(); proj.savedJson = ''; }
      proj.name = name;
      proj.named = true;
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
      return flushSave();
    }).then(function () {
      renderProjectList();
      if (!proj.failed) status('Saved as ' + name + '. Changes from here on save by themselves.', 'ok');
    });
  }

  SF.projects = { flush: flushSave, open: openProject, record: record };

  // ---------- export ----------

  // st: a step with its own sound, or nothing for the pad as it is.
  async function renderChopForExport(i, st) {
    st = st || SF.Step.make();
    const b = await SF.renderAtRate(chopBuffer(i, st.rev), SF.rateFromSemis(S.flips[i].pitch + st.pitch));
    const len = Math.round(st.len * stepDur() * b.sampleRate);
    return len && len < b.length ? SF.cutBuffer(b, len, playsTail(i, st), EDGE) : b;
  }

  // The MPC plays a pad one way, so each step sound that differs from its pad
  // (pitch, reverse, length) gets a pad of its own, from the next free bank up.
  // Volume and rolls are written into the notes instead.
  function stepPads() {
    const map = new Map();
    const list = [];
    let pad = Math.ceil(chopCount() / 16) * 16;
    let missed = 0;
    S.pattern.forEach(function (row, i) {
      row.forEach(function (st) {
        if (!st) return;
        SF.Step.hits(st).forEach(function (h) {
          const key = soundKey(i, st, h.len);
          if (!key || map.has(key)) return;
          if (pad > 127) { missed++; map.set(key, i); return; }
          map.set(key, pad);
          list.push({ pad: pad++, chop: i, step: SF.Step.make({ pitch: st.pitch, rev: st.rev, len: h.len }) });
        });
      });
    });
    return { map: map, list: list, missed: missed };
  }

  // '' when the hit sounds just like its pad (a cut longer than the chop doesn't count).
  function soundKey(i, st, len) {
    const r = chopRange(i);
    const full = (r[1] - r[0]) / S.buffer.sampleRate / SF.rateFromSemis(S.flips[i].pitch + st.pitch) / stepDur();
    if (len >= full) len = 0;
    return st.pitch || st.rev || len ? [i, st.pitch, st.rev ? 1 : 0, len.toFixed(4)].join('|') : '';
  }

  function variantName(v) {
    const st = v.step;
    return S.name + '_' + String(v.chop + 1).padStart(2, '0') + (st.rev ? '_rev' : '') +
      (st.pitch ? (st.pitch > 0 ? '_up' : '_dn') + Math.abs(st.pitch) : '') + '_p' + String(v.pad + 1).padStart(3, '0');
  }

  function bitDepth() { return parseInt($('bitDepth').value, 10); }

  async function exportChops() {
    const n = chopCount();
    if (!n) return;
    status('Rendering ' + n + ' chops…');
    const name = S.name;
    const files = [];
    const pads = [];
    for (let i = 0; i < n; i++) {
      const b = await renderChopForExport(i);
      const sample = name + '_' + String(i + 1).padStart(2, '0');
      files.push({ name: name + '/' + sample + '.wav', data: SF.encodeWav(b, bitDepth()) });
      pads.push({ sampleName: sample, frames: b.length, choke: S.flips[i].choke, color: chopColorInt(i) });
    }
    const own = $('withPattern').checked ? stepPads() : { map: new Map(), list: [], missed: 0 };
    for (const v of own.list) {
      const b = await renderChopForExport(v.chop, v.step);
      const sample = variantName(v);
      files.push({ name: name + '/' + sample + '.wav', data: SF.encodeWav(b, bitDepth()) });
      pads[v.pad] = { sampleName: sample, frames: b.length, choke: S.flips[v.chop].choke, color: chopColorInt(v.chop) };
    }
    const extras = [];
    if ($('withXpm').checked) {
      files.push({ name: name + '/' + name + '.xpm', data: new TextEncoder().encode(SF.buildXpm(name, pads)) });
      extras.push(name + '.xpm');
    }
    const notes = patternNotes(parseInt($('bars').value, 10), own.map);
    if ($('withPattern').checked && notes.length) {
      const pname = name + ' ' + String(S.tempo).replace('.', '_') + 'bpm.mpcpattern';
      files.push({ name: name + '/' + pname, data: new TextEncoder().encode(SF.buildMpcPattern(notes)) });
      extras.push(pname);
    }
    if (S.drums && S.drumsOn) extras.push(drumKitFiles(files));
    SF.download(SF.makeZip(files), name + '_chops.zip');
    status('Exported ' + n + ' chops' + (own.list.length ? ' + ' + own.list.length + ' step sounds (from pad ' + padName(own.list[0].pad) + ')' : '') +
      (extras.length ? ' + ' + extras.join(' + ') : '') + '.' +
      (own.missed ? ' ' + own.missed + ' step sounds did not fit in 128 pads and use their plain chop.' : ''), own.missed ? 'error' : 'ok');
  }

  // The drums as a second MPC kit in the same zip, in a folder of its own, so
  // chops and drums load on two tracks. Adds to files, returns the kit's name.
  function drumKitFiles(files) {
    const kit = S.name + '_drums';
    const text = function (s) { return new TextEncoder().encode(s); };
    const pads = S.drums.slices.map(function (s, p) {
      const b = SF.Drums.padBuffer(S.drums, p);
      const sample = kit + '_' + String(p + 1).padStart(2, '0');
      files.push({ name: kit + '/' + sample + '.wav', data: SF.encodeWav(b, bitDepth(), S.drumLevel) });
      return { sampleName: sample, frames: b.length, choke: false, color: chopColorInt(p) };
    });
    if ($('withXpm').checked) files.push({ name: kit + '/' + kit + '.xpm', data: text(SF.buildXpm(kit, pads)) });
    const notes = drumNotes(parseInt($('bars').value, 10));
    if ($('withPattern').checked && notes.length) {
      files.push({ name: kit + '/' + kit + ' ' + String(S.tempo).replace('.', '_') + 'bpm.mpcpattern', data: text(SF.buildMpcPattern(notes)) });
    }
    return 'a drum kit (' + kit + ')';
  }

  function drumNotes(bars) {
    const notes = [];
    for (let k = 0; k < bars * STEPS; k++) {
      const hits = S.drumHits[k % totalSteps()] || {};
      Object.keys(hits).forEach(function (p) {
        notes.push({ tick: Math.round(k * 240 + (k % 2 ? S.swing * 120 : 0)), pad: +p, velocity: hits[p], len: 240 });
      });
    }
    return notes;
  }
  SF.drumNotes = drumNotes;

  function renderDrumPattern(bars) {
    const sr = S.buffer.sampleRate;
    const oc = new OfflineAudioContext(2, Math.ceil(bars * STEPS * 60 / S.tempo / 4 * sr), sr);
    const out = oc.createGain();
    out.gain.value = S.drumLevel;
    out.connect(oc.destination);
    const voices = [];
    for (let k = 0; k < bars * STEPS; k++) {
      const hits = S.drumHits[k % totalSteps()] || {};
      Object.keys(hits).forEach(function (p) { SF.Drums.play(oc, out, S.drums, +p, stepTime(k, 0), hits[p], voices); });
    }
    return oc.startRendering();
  }

  // The sequence as MPC notes: 960 ticks per quarter, 240 per 16th step.
  // pads: which pad plays each step sound (from stepPads).
  function patternNotes(bars, pads) {
    pads = pads || stepPads().map;
    // The pattern loops if more bars are asked for than it has.
    const notes = [];
    for (let k = 0; k < bars * STEPS; k++) {
      const s = k % totalSteps();
      const tick = k * 240 + (k % 2 ? S.swing * 120 : 0);
      for (let i = 0; i < Math.min(chopCount(), 128); i++) {
        const st = S.pattern[i] && S.pattern[i][s];
        if (!st) continue;
        SF.Step.hits(st).forEach(function (h) {
          const pad = pads.get(soundKey(i, st, h.len));
          notes.push({ tick: Math.round(tick + h.at * 240), pad: pad == null ? i : pad, velocity: st.vel, len: Math.round((h.len || 1) * 240) });
        });
      }
    }
    return notes;
  }
  SF.patternNotes = patternNotes;
  SF.stepPads = stepPads;

  async function exportOneChop() {
    const i = S.selected;
    if (i < 0) return;
    const b = await renderChopForExport(i);
    SF.download(new Blob([SF.encodeWav(b, bitDepth())], { type: 'audio/wav' }), S.name + '_' + padName(i) + '.wav');
  }

  async function renderPattern(bars) {
    const sr = S.buffer.sampleRate;
    const total = bars * STEPS * 60 / S.tempo / 4;
    const oc = new OfflineAudioContext(Math.max(2, S.buffer.numberOfChannels), Math.ceil(total * sr), sr);
    const voices = [];
    for (let k = 0; k < bars * STEPS; k++) {
      const s = k % totalSteps();
      const t = stepTime(k, 0);
      for (let i = 0; i < chopCount(); i++) {
        if (S.pattern[i] && S.pattern[i][s]) startStep(oc, oc.destination, i, t, voices, S.pattern[i][s]);
      }
    }
    return oc.startRendering();
  }
  SF.renderPattern = renderPattern;

  async function exportPattern() {
    const bars = parseInt($('bars').value, 10);
    const hasChops = S.pattern.some(function (r) { return r.some(Boolean); });
    if (!hasChops && !drumsUsed()) {
      status('The pattern is empty. Add some steps first.', 'error');
      return;
    }
    status('Rendering pattern…');
    const base = S.name + '_flip_' + String(S.tempo).replace('.', '_') + 'bpm_' + bars + 'bar';
    const parts = [];
    if (hasChops) parts.push({ name: base, buffer: await renderPattern(bars) });
    if (drumsUsed()) parts.push({ name: base + '_drums', buffer: await renderDrumPattern(bars) });
    status(saveAudio(base, parts), 'ok');
  }

  // ---------- wiring ----------

  const wf = new SF.Waveform($('wave'), $('overview'), {
    onChopClick: function (i) { if (i >= 0) selectChop(i, true); },
    onAddMarker: function (s) { addMarker(s); },
    onMarkerSelect: function (i) {
      $('delMarker').disabled = false;
      selectChop(i, false);
    },
    onMarkersChange: function () {
      S.cache = [];
      renderPads();
      renderEdit();
      if (S.selected >= 0) playChop(S.selected);
    },
    onDeleteMarker: function (i) { deleteMarker(i); },
    onSelectionChange: function () { renderTrim(); renderInfo(); },
  });
  wf.colorFor = chopColor;
  wf.snap = snapToBeat;

  $('file').addEventListener('change', function (e) { loadFile(e.target.files[0]); e.target.value = ''; });
  $('playSample').addEventListener('click', playSample);
  $('tapMark').addEventListener('click', function () {
    if (!samplePlay) { playSample(); status('Playing. Tap "Tap chop" (or press M) on each hit.'); return; }
    addMarker(samplePos());
  });
  // + Marker and Select both use clicks on the waveform, so only one is on at a time.
  function setMarkMode(on) {
    wf.markMode = on;
    $('markMode').setAttribute('aria-pressed', String(on));
    if (on) {
      setSelectMode(false);
      status('Click the waveform to add a chop there. Drag a marker to move it; right-click it to delete. Double-click also adds a chop in any mode.');
    }
  }
  function setSelectMode(on) {
    wf.selectMode = on;
    $('selMode').setAttribute('aria-pressed', String(on));
    if (on) {
      setMarkMode(false);
      status('Drag across the waveform to select. Drag the yellow edges to adjust. ▶ Sample plays the selection.');
    }
  }
  $('markMode').addEventListener('click', function () { setMarkMode(!wf.markMode); });
  $('delMarker').addEventListener('click', function () {
    if (wf.selectedMarker >= 0) deleteMarker(wf.selectedMarker);
  });
  $('chopMode').addEventListener('change', function () {
    const eq = $('chopMode').value === 'equal';
    $('sensWrap').hidden = eq;
    $('slices').hidden = !eq;
  });
  $('chopBtn').addEventListener('click', autoChop);
  $('sensitivity').addEventListener('change', autoChop);
  $('slices').addEventListener('change', autoChop);
  $('clearMarkers').addEventListener('click', function () {
    S.pattern = [];
    S.selected = -1;
    setMarkers([0], false);
    selectChop(0, false);
    status('Chops cleared: the whole sample is on A01. Press Chop to chop again, or turn on + Marker (or double-click the waveform) to add chops by hand.');
  });
  $('selMode').addEventListener('click', function () { setSelectMode(!wf.selectMode); });
  $('keepSel').addEventListener('click', function () { editBuffer('keep'); });
  $('cutSel').addEventListener('click', function () { editBuffer('cut'); });
  $('undoEdit').addEventListener('click', undoEdit);
  $('zoomIn').addEventListener('click', function () { wf.zoom(0.5); });
  $('zoomOut').addEventListener('click', function () { wf.zoom(2); });
  $('zoomFit').addEventListener('click', function () { wf.setView(0, S.buffer.length); });

  // Flip controls.
  function bindFlip(id, key, parse) {
    $(id).addEventListener('input', function (e) {
      const i = S.selected;
      if (i < 0) return;
      S.flips[i][key] = parse(e.target);
      S.cache[i] = null;
      renderEditOutputs(S.flips[i]);
    });
    $(id).addEventListener('change', function () {
      if (S.selected < 0) return;
      renderPads();
      playChop(S.selected);
    });
  }
  bindFlip('fReverse', 'reverse', function (el) { return el.checked; });
  bindFlip('fChoke', 'choke', function (el) { return el.checked; });
  bindFlip('fPitch', 'pitch', function (el) { return parseInt(el.value, 10); });
  bindFlip('fGain', 'gain', function (el) { return parseFloat(el.value); });
  bindFlip('fFadeIn', 'fadeIn', function (el) { return parseInt(el.value, 10); });
  bindFlip('fFadeOut', 'fadeOut', function (el) { return parseInt(el.value, 10); });
  $('resetFlip').addEventListener('click', function () {
    if (S.selected < 0) return;
    S.flips[S.selected] = Object.assign({}, DEFAULT_FLIP);
    S.cache[S.selected] = null;
    renderEdit();
    renderPads();
  });
  $('applyAll').addEventListener('click', function () {
    if (S.selected < 0) return;
    const f = S.flips[S.selected];
    for (let i = 0; i < chopCount(); i++) S.flips[i] = Object.assign({}, f);
    S.cache = [];
    renderPads();
    status('Copied ' + padName(S.selected) + ' flips to all chops.', 'ok');
  });
  $('auditionBtn').addEventListener('click', function () { playChop(S.selected); });
  $('exportChop').addEventListener('click', function () { exportOneChop().catch(exportFailed); });

  // Sequencer controls.
  $('seqPlay').addEventListener('click', function () { seq.playing || seq.pending ? seqStop() : seqStart(); });
  $('loopBars').addEventListener('change', function (e) { setLoopBars(parseInt(e.target.value, 10)); });

  // Beat controls.
  Object.keys(SF.Beat.BEATS).forEach(function (id) {
    const b = SF.Beat.BEATS[id];
    $('beatStyle').add(new Option(b.name + ' · ' + b.bpm, id));
  });
  $('beatGo').addEventListener('click', beatButton);
  $('beatStyle').addEventListener('change', function (e) {
    S.beatStyle = e.target.value; showBeat(null); renderInfo(); saveBeat(); e.target.blur();
  });
  $('tempo').addEventListener('change', function (e) { setTempo(parseFloat(e.target.value), true); });
  $('tempoTap').addEventListener('click', function () {
    const now = performance.now();
    beat.taps = beat.taps.filter(function (t) { return now - t < 2500; }).concat(now);
    if (beat.taps.length >= 2) {
      const gaps = beat.taps.slice(1).map(function (t, i) { return t - beat.taps[i]; });
      setTempo(Math.round(60000 / (gaps.reduce(function (a, b) { return a + b; }) / gaps.length)), true);
    }
  });
  $('beatLevel').addEventListener('input', function (e) { S.beatLevel = +e.target.value; SF.Beat.bus(S.beatLevel); saveBeat(); });
  $('beatFills').addEventListener('change', function (e) { S.beatFills = e.target.checked; saveBeat(); });
  $('beatWithPlay').addEventListener('change', function (e) { S.beatWithPlay = e.target.checked; saveBeat(); });
  $('warp').addEventListener('change', function (e) {
    S.warp = e.target.value; renderTempoInfo(); prewarm(false); saveBeat(); e.target.blur();
  });
  $('matchBeat').addEventListener('click', function () {
    S.tempoSet = false;
    setTempo(S.bpm);
    status('Tempo set to the sample\'s ' + S.bpm + ' BPM. It follows the sample again until you change it.', 'ok');
  });
  $('bpm').addEventListener('change', function (e) { setBpm(parseFloat(e.target.value)); });
  $('bpmDetect').addEventListener('click', function () {
    setBpm(SF.detectBPM(S.buffer), 'Detected tempo: ' + SF.detectBPM(S.buffer) + ' BPM. Use ½ or ×2 if it is off by an octave.');
  });
  $('bpmHalf').addEventListener('click', function () { setBpm(S.bpm / 2); });
  $('bpmDouble').addEventListener('click', function () { setBpm(S.bpm * 2); });
  const taps = [];
  $('tapTempo').addEventListener('click', function () {
    const now = performance.now();
    if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length > 8) taps.shift();
    if (taps.length >= 3) setBpm(60000 * (taps.length - 1) / (now - taps[0]));
  });
  $('swing').addEventListener('input', function (e) {
    S.swing = e.target.value / 100;
    $('oSwing').textContent = e.target.value + '%';
  });
  $('patOriginal').addEventListener('click', function () {
    if (flipHistory.list.length) keepShowing();
    patternOriginal();
    if (flipHistory.list.length) addToHistory('original');
  });

  // Step editor.
  function bindStep(id, key, parse) {
    $(id).addEventListener('input', function (e) {
      const st = openStep();
      if (!st) return;
      st[key] = parse(e.target);
      renderStep();
    });
    $(id).addEventListener('change', function (e) {
      const st = openStep();
      if (st && !seq.playing) playChop(S.step.chop, st);
      if (e.target.tagName === 'SELECT') e.target.blur();
    });
  }
  bindStep('stRev', 'rev', function (el) { return el.checked; });
  bindStep('stPitch', 'pitch', function (el) { return parseInt(el.value, 10); });
  bindStep('stVel', 'vel', function (el) { return parseInt(el.value, 10) / 100; });
  bindStep('stRoll', 'roll', function (el) { return parseInt(el.value, 10); });
  bindStep('stLen', 'len', function (el) { return parseFloat(el.value); });
  $('stReset').addEventListener('click', function () {
    if (!openStep()) return;
    S.pattern[S.step.chop][S.step.s] = SF.Step.make();
    renderStep();
  });
  $('editSteps').addEventListener('click', function () {
    editSteps = !editSteps;
    $('editSteps').setAttribute('aria-pressed', String(editSteps));
    $('seq').classList.toggle('editing', editSteps);
    if (editSteps) status('Click a step to change how it sounds: reverse, pitch, volume, roll or length. Shift-click or right-click does the same any time.');
  });

  // Playing live.
  $('drumFile').addEventListener('change', function (e) { loadDrums(e.target.files); e.target.value = ''; });
  $('drumOn').addEventListener('change', function (e) { S.drumsOn = e.target.checked; toldOff = false; e.target.blur(); if (!S.drumsOn) hushDrums(); renderSeq(); });
  $('drumLevel').addEventListener('input', function (e) { S.drumLevel = e.target.value / 100; SF.getContext(); SF.drumBus.gain.value = S.drumLevel; });
  $('drumCut').addEventListener('change', function (e) {
    const d = S.drums;
    d.slices = e.target.value === 'mpc' ? d.mpc : SF.Drums.equal(d.buffer.length, +e.target.value);
    e.target.blur();
    status('Drums cut into ' + d.slices.length + ' pads.', 'ok');
  });
  $('recBtn').addEventListener('click', recButton);
  $('takeBtn').addEventListener('click', function (e) { e.currentTarget.blur(); takeButton(); });
  $('lpShift').addEventListener('change', function (e) { S.lpShift = +e.target.value; saveBeat(); e.target.blur(); });
  $('launchpad').addEventListener('change', function (e) { setLaunchpad(e.target.value); e.target.blur(); });
  $('mpcSync').addEventListener('change', function (e) {
    setSync(e.target.checked);
    saveBeat();
    if (sync.on) connectMidi().catch(function (err) { status(err.message, 'error'); });
  });
  $('nudge').addEventListener('change', function (e) {
    sync.nudge = Math.max(-200, Math.min(200, parseInt(e.target.value, 10) || 0));
    e.target.value = sync.nudge;
    saveBeat();
  });
  $('fullLevel').addEventListener('change', function (e) { S.fullLevel = e.target.checked; });
  $('midiBtn').addEventListener('click', function () {
    connectMidi().then(function () {
      status('MIDI is on. Pads (notes 36 up) play the pads; keys play the selected pad at other pitches, with middle C as recorded.', 'ok');
    }).catch(function (err) { status(err.message, 'error'); });
  });
  // Used before: connect again after a reload, even when Chrome has to ask
  // (it forgets the answer for a page opened from a file, or allowed just once).
  let usedMidi = false;
  try { usedMidi = !!localStorage.getItem('sf.midi'); } catch (e) { /* private mode */ }
  // Chrome can ignore a request made before you touch the page, so the first
  // click or key tries once more.
  const retryMidi = function (e) {
    window.removeEventListener('pointerup', retryMidi, true);
    window.removeEventListener('keydown', retryMidi, true);
    if ((usedMidi || sync.on) && !SF.midiConnected() && e.target !== $('midiBtn')) connectMidi().catch(function () { /* the button still works */ });
  };
  window.addEventListener('pointerup', retryMidi, true);
  window.addEventListener('keydown', retryMidi, true);
  SF.midiAllowed().then(function (yes) { if (yes || usedMidi || sync.on) connectMidi().catch(function () { /* the button still works */ }); });

  // Projects.
  $('projBtn').addEventListener('click', function () {
    flushSave().then(function () {
      $('projName').value = proj.name || (S.buffer ? S.name.replace(/_/g, ' ') : '');
      renderProject();
      renderProjectList();
      $('projDialog').showModal();
    });
  });
  $('projClose').addEventListener('click', function () { $('projDialog').close(); });
  $('projDialog').addEventListener('click', function (e) { if (e.target === $('projDialog')) $('projDialog').close(); });
  $('projSave').addEventListener('click', function () { saveNamed(false); });
  $('projCopy').addEventListener('click', function () { saveNamed(true); });
  $('projName').addEventListener('keydown', function (e) { if (e.key === 'Enter' && S.buffer) { e.preventDefault(); saveNamed(false); } });
  $('projFile').addEventListener('click', function () {
    const r = record();
    if (!proj.named && $('projName').value.trim()) r.title = $('projName').value.trim();
    SF.download(SF.Store.toFile(r, S.buffer, S.drums && S.drums.buffer), safeName(r.title) + '.sfproj');
  });
  setInterval(flushSave, 2000);
  document.addEventListener('visibilitychange', function () { if (document.hidden) flushSave(); });
  window.addEventListener('pagehide', flushSave);
  $('seqLen').addEventListener('change', function (e) { setBars(parseInt(e.target.value, 10)); });
  $('patFlip').addEventListener('click', patternFlip);
  $('flipPrev').addEventListener('click', function () { showFlip(flipHistory.at - 1); });
  $('flipNext').addEventListener('click', function () { showFlip(flipHistory.at + 1); });
  $('patClear').addEventListener('click', function () {
    keepShowing();
    S.step = null;
    S.pattern = S.pattern.map(function () { return new Array(totalSteps()).fill(null); });
    S.drumHits = SF.Drums.fit([], totalSteps());
    renderSeq();
    if (flipHistory.list.length) addToHistory('clear');
  });

  function exportFailed(err) {
    console.error(err);
    status('Export failed: ' + (err && err.message ? err.message : err), 'error');
  }
  $('exportChops').addEventListener('click', function () { exportChops().catch(exportFailed); });
  $('exportPattern').addEventListener('click', function () { exportPattern().catch(exportFailed); });

  // Keyboard.
  document.addEventListener('keydown', function (e) {
    if ($('projDialog').open) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if ((tag === 'input' && e.target.type !== 'range' && e.target.type !== 'checkbox') || tag === 'select' || tag === 'textarea') return;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && S.history.length) {
      e.preventDefault();
      undoEdit();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const p = PAD_KEYS.indexOf(k);
    if (p >= 0) {
      if (!e.repeat) {
        const i = S.bank * 16 + p;
        hitBoth(i, { vel: 1, ms: e.timeStamp });
      }
      e.preventDefault();
      return;
    }
    if (k === 'b') {
      beatButton();
      return;
    }
    if (!S.buffer) return;
    if (k === 't') {
      if (!e.repeat) recButton();
    } else if (k === 'y') {
      if (!e.repeat) takeButton();
    } else if (k === ' ') {
      e.preventDefault();
      if (chopCount()) seq.playing || seq.pending ? seqStop() : seqStart();
    } else if (k === 'p') {
      playSample();
    } else if (k === 'm') {
      if (samplePlay) addMarker(samplePos());
    } else if (k === 'escape' && wf.selection) {
      wf.setSelection(null);
    } else if ((k === 'delete' || k === 'backspace') && wf.selectedMarker >= 0) {
      e.preventDefault();
      deleteMarker(wf.selectedMarker);
    }
  });

  // Drag and drop anywhere on the page.
  let dragDepth = 0;
  window.addEventListener('dragenter', function (e) { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', function () { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });

  SF.state = S;
  loadBeatPrefs();
  syncBeatControls();
  showBeat(null);
  renderTempoInfo();
  S.drumHits = SF.Drums.fit([], totalSteps());
  renderDrums();
  renderAll();
  renderProject();
  // Pick up where you left off.
  SF.ready = SF.Store.list().then(function (list) {
    if (!list.length || S.buffer) return;
    return SF.Store.load(list[0].id).then(function (x) {
      if (S.buffer) return; // a sample was loaded meanwhile
      applyProject(x.project, x.buffer, x.drums);
      status('Picked up where you left off: ' + x.project.title + '. Projects has the others, or load a new sample.', 'ok');
    });
  }).catch(function (err) { console.warn('Could not reopen the last session', err); });
})(window.SF = window.SF || {});
