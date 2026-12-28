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

    // buffer, drums: pass them only when that audio is new (id not stored yet).
    save: function (project, buffer, drums) {
      return tx('readwrite', function (p, a) {
        if (buffer) a.put(Object.assign({ id: project.audioId }, packAudio(buffer)));
        if (drums) a.put(Object.assign({ id: project.data.drums.id }, packAudio(drums)));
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
            else { used.add(x.audioId); if (x.data.drums) used.add(x.data.drums.id); }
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
        return Promise.all([x.audioId, x.data.drums ? x.data.drums.id : ''].map(function (id) {
          return id ? tx('readonly', function (p, a) { return a.get(id); }) : null;
        }));
      }).then(function (a) {
        if (!a[0]) throw new Error('the project\'s audio is missing');
        return { project: project, buffer: unpackAudio(a[0]), drums: a[1] ? unpackAudio(a[1]) : null };
      });
    },

    remove: function (id) {
      return tx('readwrite', function (p) { p.delete(id); }).then(SF.Store.tidy);
    },

    // File: "SFPROJ1\n", length of the JSON (uint32), the JSON, then each
    // channel as 32-bit floats, so nothing is lost. The drums' channels, if
    // there are any, come after the sample's.
    toFile: function (project, buffer, drums) {
      const about = function (b) { return b ? { rate: b.sampleRate, length: b.length, channels: b.numberOfChannels } : undefined; };
      const json = new TextEncoder().encode(JSON.stringify(Object.assign({}, project, {
        audio: about(buffer), drumAudio: about(drums),
      })));
      const len = new Uint8Array(4);
      new DataView(len.buffer).setUint32(0, json.length, true);
      const parts = ['SFPROJ1\n', len, json];
      [buffer, drums].forEach(function (b) {
        for (let c = 0; b && c < b.numberOfChannels; c++) parts.push(b.getChannelData(c));
      });
      return new Blob(parts, { type: 'application/octet-stream' });
    },

    isFile: function (ab) {
      return ab.byteLength > 12 && new TextDecoder().decode(new Uint8Array(ab, 0, 8)) === 'SFPROJ1\n';
    },

    fromFile: function (ab) {
      const n = new DataView(ab).getUint32(8, true);
      if (12 + n > ab.byteLength) throw new Error('the file is cut short');
      const project = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 12, n)));
      let o = 12 + n;
      const read = function (a) {
        if (!a) return null;
        const chans = [];
        for (let c = 0; c < a.channels; c++, o += a.length * 4) {
          if (o + a.length * 4 > ab.byteLength) throw new Error('the file is cut short');
          chans.push(new Float32Array(ab.slice(o, o + a.length * 4)));
        }
        return unpackAudio({ rate: a.rate, length: a.length, chans: chans });
      };
      const buffer = read(project.audio);
      const drums = read(project.drumAudio);
      delete project.audio;
      delete project.drumAudio;
      return { project: project, buffer: buffer, drums: drums };
    },
  };
})(window.SF = window.SF || {});
