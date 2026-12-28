// Saved projects. They live in this browser (IndexedDB): one record per
// project, with the audio in its own store so autosaving a small change
// doesn't rewrite the whole sample. A project can also be a file (.sfproj).
(function (SF) {
  'use strict';

  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      const r = indexedDB.open('sample-flipper', 1);
      r.onupgradeneeded = function () {
        r.result.createObjectStore('projects', { keyPath: 'id' });
        r.result.createObjectStore('audio', { keyPath: 'id' });
      };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
    dbp.catch(function () { dbp = null; });
    return dbp;
  }

  // Runs fn(projects, audio) in one transaction; resolves with fn's request result.
  function tx(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        const t = db.transaction(['projects', 'audio'], mode);
        const req = fn(t.objectStore('projects'), t.objectStore('audio'));
        t.oncomplete = function () { resolve(req && req.result); };
        t.onerror = t.onabort = function () { reject(t.error || new Error('storage failed')); };
      });
    });
  }

  function packAudio(buffer) {
    const chans = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c).slice());
    return { rate: buffer.sampleRate, length: buffer.length, chans: chans };
  }

  function unpackAudio(a) {
    const b = new AudioBuffer({ numberOfChannels: a.chans.length, length: a.length, sampleRate: a.rate });
    a.chans.forEach(function (d, c) { b.copyToChannel(d, c); });
    return b;
  }

  const KEEP_RECENT = 5; // sessions that were never named

  SF.Store = {
    list: function () {
      return tx('readonly', function (p) { return p.getAll(); }).then(function (all) {
        return all.sort(function (a, b) { return b.savedAt - a.savedAt; });
      });
    },

    // buffer: pass it only when the audio is new (audioId not stored yet).
    save: function (project, buffer) {
      return tx('readwrite', function (p, a) {
        if (buffer) a.put(Object.assign({ id: project.audioId }, packAudio(buffer)));
        p.put(project);
      }).then(SF.Store.tidy);
    },

    // Drops the oldest unnamed sessions, then any audio no project uses.
    tidy: function () {
      return tx('readwrite', function (p, a) {
        const all = p.getAll();
        all.onsuccess = function () {
          const list = all.result.sort(function (x, y) { return y.savedAt - x.savedAt; });
          let recent = 0;
          const used = new Set();
          list.forEach(function (x) {
            if (!x.named && ++recent > KEEP_RECENT) p.delete(x.id);
            else used.add(x.audioId);
          });
          const keys = a.getAllKeys();
          keys.onsuccess = function () {
            keys.result.forEach(function (k) { if (!used.has(k)) a.delete(k); });
          };
        };
      });
    },

    load: function (id) {
      let project;
      return tx('readonly', function (p) { return p.get(id); }).then(function (x) {
        if (!x) throw new Error('project not found');
        project = x;
        return tx('readonly', function (p, a) { return a.get(x.audioId); });
      }).then(function (a) {
        if (!a) throw new Error('the project\'s audio is missing');
        return { project: project, buffer: unpackAudio(a) };
      });
    },

    remove: function (id) {
      return tx('readwrite', function (p) { p.delete(id); }).then(SF.Store.tidy);
    },

    // File: "SFPROJ1\n", length of the JSON (uint32), the JSON, then each
    // channel as 32-bit floats, so nothing is lost.
    toFile: function (project, buffer) {
      const json = new TextEncoder().encode(JSON.stringify(Object.assign({}, project, {
        audio: { rate: buffer.sampleRate, length: buffer.length, channels: buffer.numberOfChannels },
      })));
      const len = new Uint8Array(4);
      new DataView(len.buffer).setUint32(0, json.length, true);
      const parts = ['SFPROJ1\n', len, json];
      for (let c = 0; c < buffer.numberOfChannels; c++) parts.push(buffer.getChannelData(c));
      return new Blob(parts, { type: 'application/octet-stream' });
    },

    isFile: function (ab) {
      return ab.byteLength > 12 && new TextDecoder().decode(new Uint8Array(ab, 0, 8)) === 'SFPROJ1\n';
    },

    fromFile: function (ab) {
      const n = new DataView(ab).getUint32(8, true);
      if (12 + n > ab.byteLength) throw new Error('the file is cut short');
      const project = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 12, n)));
      const a = project.audio;
      const chans = [];
      for (let c = 0, o = 12 + n; c < a.channels; c++, o += a.length * 4) {
        if (o + a.length * 4 > ab.byteLength) throw new Error('the file is cut short');
        chans.push(new Float32Array(ab.slice(o, o + a.length * 4)));
      }
      delete project.audio;
      return { project: project, buffer: unpackAudio({ rate: a.rate, length: a.length, chans: chans }) };
    },
  };
})(window.SF = window.SF || {});
