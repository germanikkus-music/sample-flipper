// MIDI input: pads play chops, keys play the selected chop at other pitches.
(function (SF) {
  'use strict';

  let access = null;
  let last = { key: '', port: '', t: 0 };

  // Pads: notes on MIDI channel 10, or anything from a Launchpad. Note 36 is
  // pad A01, like the MPC. Every other channel is a keyboard.
  // Returns null, { type: 'pad', pad, vel, lp (a Launchpad), ch }, { type: 'key', semis, vel } or
  // { type: 'play' | 'rec' }.
  SF.parseMidi = function (data, portName) {
    const kind = data[0] & 0xF0, ch = (data[0] & 0x0F) + 1;
    if (kind === 0x90 && data[2] > 0) {
      const vel = data[2] / 127;
      const lp = /launchpad|lpmini/i.test(portName);
      if (ch === 10 || lp) {
        return data[1] >= 36 && data[1] < 100 ? { type: 'pad', pad: data[1] - 36, vel: vel, lp: lp, ch: ch } : null;
      }
      const semis = data[1] - 60; // middle C = as recorded
      return Math.abs(semis) <= 24 ? { type: 'key', semis: semis, vel: vel } : null;
    }
    // MPK mini Plus transport buttons (sent on press only, value 127).
    if (kind === 0xB0 && data[2] === 127 && /mpk/i.test(portName)) {
      if (data[1] === 76) return { type: 'play' };
      if (data[1] === 77) return { type: 'rec' };
    }
    return null;
  };

  // "MPK mini Plus II DAW Port" and "Launchpad Mini MK3 LPMiniMK3 MIDI Out"
  // become "MPK mini Plus II" and "Launchpad Mini MK3".
  SF.deviceName = function (port) {
    return String(port || 'MIDI').replace(/\s+(LP\w+\s+)?(MIDI|DAW|Plugin)\s+(Port|Out|In)$/i, '');
  };

  // The MPK mini Plus sends its pads on two ports at once: drop the copy.
  SF.isMidiCopy = function (data, port, t) {
    const key = Array.from(data).join();
    const copy = key === last.key && port !== last.port && t - last.t < 15;
    if (!copy) last = { key: key, port: port, t: t };
    return copy;
  };

  // onEvent(event, timeStamp); onPorts(array of input names);
  // onClock(data, timeStamp, port id) gets MIDI clock messages.
  SF.connectMidi = function (onEvent, onPorts, onClock) {
    if (!navigator.requestMIDIAccess) return Promise.reject(new Error('This browser has no MIDI. Use Chrome.'));
    if (access) return Promise.resolve();
    return navigator.requestMIDIAccess().then(function (a) {
      access = a;
      const refresh = function () {
        const names = [];
        a.inputs.forEach(function (port) {
          names.push(port.name);
          port.onmidimessage = function (e) {
            const b = e.data[0];
            if (b >= 0xF8 || b === 0xF2) { onClock(e.data, e.timeStamp, port.id); return; }
            // The IAC Driver joins apps on this Mac. It brings the MPC's clock;
            // notes the MPC's tracks send there aren't you playing pads.
            if (/\bIAC\b/i.test(port.name || '')) return;
            const ev = SF.parseMidi(e.data, port.name || '');
            if (ev && !SF.isMidiCopy(e.data, port.id, e.timeStamp)) onEvent(ev, e.timeStamp);
          };
        });
        onPorts(names);
      };
      a.onstatechange = refresh;
      refresh();
    }, function () { throw new Error('MIDI is blocked. Allow MIDI for this page in Chrome.'); });
  };

  SF.midiConnected = function () { return !!access; };

  // True when the page was already allowed to use MIDI, so it can connect by itself.
  SF.midiAllowed = function () {
    if (!navigator.requestMIDIAccess || !navigator.permissions) return Promise.resolve(false);
    return navigator.permissions.query({ name: 'midi' }).then(function (p) { return p.state === 'granted'; },
      function () { return false; });
  };
})(window.SF = window.SF || {});
