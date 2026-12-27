// Meetings on the iPhone page (docs/meetings-design.md section 7 and the owner's iPhone answer of 2026-12-25): reading and
// listening (a meeting's files fetched in pieces, each checked, the whole checked against its row), and recording voice or
// video with Safari's MediaRecorder, kept chunk by chunk on the phone and sent in pieces through the same server actions
// as the app (saveMeeting, startMeetingMedia, putSiteMediaPiece). No screens here: app.js draws them.
// Every right is the role book's switch with the project scope (Core.inScope); nothing here reads a role's name.
const Meet = (function () {
  const C = typeof Core !== 'undefined' ? Core : require('./core.js');
  const Stop = C.Stop;
  const MB = 1048576, PIECE = 4 * MB;
  const MAX = { sound: 1024 * MB, video: 512 * MB, transcript: 5 * MB }; // the server's caps per kind (startMeetingMedia)
  const MIME = { sound: 'audio/mp4', video: 'video/mp4', transcript: 'application/json' };
  const CAPS = { marks: 200, pauses: 500, parts: 400, partIndex: 9999 }; // the server's caps on a meeting row
  const PART_MS = 300000, PART_BYTES = 400 * MB, DAY_MS = 86400000;
  const SOUND_SLICE = 10000, VIDEO_SLICE = 5000; // a chunk is written to the phone at least this often (ms)
  const TITLE_MAX = 100;
  const pad = (n, w) => String(n).padStart(w, '0');

  // ---------- fingerprints, read in parts so a long recording never sits in memory twice ----------
  /** One hash over 64-byte blocks: update() as often as needed, then hex(). */
  function hasher(state, block, out, bigEndian) {
    const buf = new Uint8Array(64);
    let used = 0, total = 0;
    const self = {
      update(bytes) {
        total += bytes.length;
        let i = 0;
        if (used) {
          const take = Math.min(64 - used, bytes.length);
          buf.set(bytes.subarray(0, take), used); used += take; i = take;
          if (used < 64) return self;
          block(state, buf, 0); used = 0;
        }
        for (; i + 64 <= bytes.length; i += 64) block(state, bytes, i);
        if (i < bytes.length) { buf.set(bytes.subarray(i), 0); used = bytes.length - i; }
        return self;
      },
      hex() {
        const bits = new Uint8Array(8), lo = (total % 0x20000000) * 8, hi = Math.floor(total / 0x20000000);
        for (let k = 0; k < 4; k++) { bits[bigEndian ? 7 - k : k] = (lo >>> (8 * k)) & 255; bits[bigEndian ? 3 - k : 4 + k] = (hi >>> (8 * k)) & 255; }
        const fill = new Uint8Array((used < 56 ? 56 : 120) - used); fill[0] = 0x80;
        self.update(fill); self.update(bits);
        return out(state);
      },
    };
    return self;
  }
  const word = (b, at, big) => big ? ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) : (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24));

  const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0);
  /** MD5 of the whole file: the server compares it with Drive's own once the last piece is in. */
  function md5() {
    const M = new Int32Array(16);
    return hasher([0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476], (h, b, at) => {
      for (let i = 0; i < 16; i++) M[i] = word(b, at + 4 * i, false);
      let [A, B, Cc, D] = h;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & Cc) | (~B & D); g = i; } else if (i < 32) { F = (D & B) | (~D & Cc); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ Cc ^ D; g = (3 * i + 5) % 16; } else { F = Cc ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + MD5_K[i] + M[g]) | 0;
        const s = MD5_S[(i >> 4) * 4 + (i % 4)];
        A = D; D = Cc; Cc = B; B = (B + ((F << s) | (F >>> (32 - s)))) | 0;
      }
      h[0] = (h[0] + A) | 0; h[1] = (h[1] + B) | 0; h[2] = (h[2] + Cc) | 0; h[3] = (h[3] + D) | 0;
    }, h => h.map(x => Array.from({ length: 4 }, (_, k) => pad(((x >>> (8 * k)) & 255).toString(16), 2)).join('')).join(''), false);
  }

  const SHA_K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2].map(x => x | 0);
  /** SHA-256, the file's fingerprint everywhere (Safari's crypto.subtle can't take a file in parts). */
  function sha256() {
    const W = new Int32Array(64), rot = (x, n) => (x >>> n) | (x << (32 - n));
    return hasher([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19].map(x => x | 0), (h, b, at) => {
      for (let i = 0; i < 16; i++) W[i] = word(b, at + 4 * i, true);
      for (let i = 16; i < 64; i++) {
        const s0 = rot(W[i - 15], 7) ^ rot(W[i - 15], 18) ^ (W[i - 15] >>> 3), s1 = rot(W[i - 2], 17) ^ rot(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
      }
      let [a, bb, c, d, e, f, g, hh] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (hh + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K[i] + W[i]) | 0;
        const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      [a, bb, c, d, e, f, g, hh].forEach((x, i) => { h[i] = (h[i] + x) | 0; });
    }, h => h.map(x => pad((x >>> 0).toString(16), 8)).join(''), true);
  }

  /** { size, sha256, md5 } of a blob, read 4 MB at a time. */
  async function fingerprint(blob) {
    const s = sha256(), m = md5();
    for (let at = 0; at < blob.size; at += PIECE) {
      const b = new Uint8Array(await blob.slice(at, Math.min(at + PIECE, blob.size)).arrayBuffer());
      s.update(b); m.update(b);
    }
    return { size: blob.size, sha256: s.hex(), md5: m.hex() };
  }

  function toB64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    return btoa(s);
  }
  function fromB64(text) {
    if (typeof text !== 'string' || text.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new Stop('damaged');
    const s = atob(text), out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  // ---------- reading: one meeting file, in checked pieces (design section 7) ----------
  /**
   * The file of a MeetingFiles row as a Blob: 4 MB pieces through downloadSiteMedia, each piece's place, file and length
   * checked, then the whole file's SHA-256 against the row. Anything else is 'damaged'. onProgress(done, size).
   */
  async function fetchFile(call, row, onProgress) {
    const max = row && MAX[row.kind];
    if (!max || !Number.isSafeInteger(row.size) || row.size < 1 || row.size > max || !/^[0-9a-f]{64}$/.test(String(row.sha256))) throw new Stop('damaged');
    const h = sha256(), parts = [];
    for (let at = 0; at < row.size;) {
      const d = await call('downloadSiteMedia', { mediaId: row.id, offset: at, pieceBytes: PIECE }), want = Math.min(PIECE, row.size - at);
      if (!d || d.id !== row.id || d.offset !== at || d.size !== row.size || d.sha256 !== row.sha256) throw new Stop('damaged');
      const b = fromB64(d.dataBase64);
      if (b.length !== want) throw new Stop('damaged');
      h.update(b); parts.push(b); at += want;
      if (onProgress) onProgress(at, row.size);
    }
    if (h.hex() !== row.sha256) throw new Stop('damaged');
    return new Blob(parts, { type: MIME[row.kind] });
  }

  // ---------- the recording's time line ----------
  const cleanTitle = t => C.clean(String(t || '')).replace(/\s+/g, ' ').slice(0, TITLE_MAX).replace(/[\ud800-\udbff]$/, '').trim();

  /**
   * What a meeting row says of a recording, kept inside what the server takes: topics, pauses and picture parts inside the
   * sound, a part at least 1 ms long, an empty part (sizes[index] === 0) dropped, and the lists within their caps.
   */
  function fit({ durationMs, marks = [], pauses = [], parts = [], sizes }) {
    const d = Math.max(1, Math.min(DAY_MS, Math.round(durationMs)));
    const at = ms => Math.max(0, Math.min(d, Math.round(ms)));
    const videoParts = parts.filter(p => p.durationMs != null && at(p.startMs) < d && (!sizes || sizes[p.index] !== 0))
      .slice(0, CAPS.parts).map(p => ({ index: p.index, startMs: at(p.startMs), durationMs: Math.max(1, Math.min(Math.round(p.durationMs), d - at(p.startMs))) }));
    return { durationMs: d, marks: marks.slice(0, CAPS.marks).map(k => ({ atMs: at(k.atMs), title: cleanTitle(k.title) })),
      pauses: pauses.slice(0, CAPS.pauses).map(k => ({ atMs: at(k.atMs), wallAt: k.wallAt })), videoParts };
  }

  /** Recording time from t0, standing still while paused. Topics and pauses land at recording time, as in the app (2.5). */
  function timeline(t0) {
    let acc = 0, since = t0, running = true, open = null, next = 0;
    const marks = [], pauses = [], parts = [];
    const elapsed = now => acc + (running ? Math.max(0, now - since) : 0);
    return {
      elapsed,
      get running() { return running; },
      pause(now, wallAt) { if (!running) return; acc = elapsed(now); running = false; if (pauses.length < CAPS.pauses) pauses.push({ atMs: acc, wallAt }); },
      resume(now) { if (running) return; since = now; running = true; },
      canMark: () => marks.length < CAPS.marks,
      mark(now, title) { if (marks.length >= CAPS.marks) return false; marks.push({ atMs: elapsed(now), title: cleanTitle(title) }); return true; },
      /** A new picture part from now: its index, or null once the parts are used up. */
      openPart(now) {
        if (open || next > CAPS.partIndex || parts.length >= CAPS.parts) return null;
        open = { index: next++, startMs: elapsed(now), durationMs: null };
        return open.index;
      },
      closePart(now) { if (!open) return null; open.durationMs = elapsed(now) - open.startMs; parts.push(open); const i = open.index; open = null; return i; },
      openPart_: () => open,
      lists: () => ({ marks: marks.slice(), pauses: pauses.slice(), parts: parts.slice() }),
      result: (durationMs, sizes) => fit({ durationMs, marks, pauses, parts, sizes }),
    };
  }

  // ---------- the recorder: Safari's MediaRecorder, a chunk kept on the phone as it comes ----------
  /**
   * store: { get, all, put, del, blob, putBlob, delBlob, blobKeys(prefix) } (IndexedDB on the phone, memory in the tests).
   * The sound runs for the whole meeting; a video meeting films picture-only parts beside it (as the app does, design
   * 2.9): a new part every 5 minutes or past 400 MB, closed by Pause, opened again by Resume.
   */
  function recorder({ store, Recorder, now = () => Date.now(), wall = () => new Date().toISOString(), uuid }) {
    let cur = null;
    const write = (c, fn) => { c.q = c.q.then(fn).catch(e => { c.failed = c.failed || e; }); return c.q; };
    const save = c => write(c, () => { const l = c.t.lists(); Object.assign(c.rec, { marks: l.marks, pauses: l.pauses, state: c.t.running ? 'recording' : 'paused' }); return store.put(c.rec); });
    const ended = mr => new Promise(r => { mr.onstop = () => r(); });

    function openPart(c) {
      if (!c.video || c.part || c.pictureFull) return;
      const at = now(), index = c.t.openPart(at);
      if (index === null) { c.pictureFull = true; return; }
      let mr;
      try { mr = new Recorder(c.video, { mimeType: 'video/mp4', videoBitsPerSecond: 2000000 }); }
      catch { c.t.closePart(at); c.pictureLost = true; return; }
      const part = c.part = { mr, index, n: 0, bytes: 0, end: ended(mr) };
      c.rec.parts.push({ index, startMs: c.t.openPart_().startMs, durationMs: null });
      mr.ondataavailable = e => {
        if (!e.data || !e.data.size) return;
        const n = part.n++; part.bytes += e.data.size;
        write(c, () => store.putBlob(`${c.rec.id}/v/${pad(index, 4)}/${pad(n, 6)}`, e.data));
        if (part.bytes > PART_BYTES && c.part === part) { closePart(c); openPart(c); }
      };
      mr.onerror = () => { if (c.part === part) { closePart(c); c.pictureLost = true; } };
      mr.start(VIDEO_SLICE);
      save(c);
    }
    function closePart(c) {
      const part = c.part;
      if (!part) return;
      c.part = null;
      const index = c.t.closePart(now()), kept = c.rec.parts.find(p => p.index === index), closed = c.t.lists().parts.find(p => p.index === index);
      if (kept && closed) kept.durationMs = closed.durationMs;
      c.ends.push(part.end);
      try { if (part.mr.state !== 'inactive') part.mr.stop(); } catch { /* it ended by itself */ }
      save(c);
    }

    /** Joins the kept chunks into the meeting's files and makes the record 'stopped'. null if no sound was kept. */
    async function finish(rec, durationMs) {
      const keys = await store.blobKeys(rec.id + '/'), of = prefix => keys.filter(k => k.startsWith(prefix)).sort();
      const soundKeys = of(rec.id + '/s/');
      if (!soundKeys.length) { await drop(rec.id); return null; }
      const join = async (list, type) => new Blob(await Promise.all(list.map(k => store.blob(k))), { type });
      const sound = await join(soundKeys, MIME.sound), sizes = {}, partBlobs = {};
      for (const p of rec.parts.filter(x => x.durationMs != null)) {
        const pk = of(`${rec.id}/v/${pad(p.index, 4)}/`);
        sizes[p.index] = 0;
        if (pk.length) { partBlobs[p.index] = await join(pk, MIME.video); sizes[p.index] = partBlobs[p.index].size; }
      }
      const facts = fit({ durationMs, marks: rec.marks, pauses: rec.pauses, parts: rec.parts, sizes });
      const files = [{ key: rec.id + '/sound', kind: 'sound', partIndex: null, size: sound.size }];
      await store.putBlob(files[0].key, sound);
      for (const p of facts.videoParts) {
        const f = { key: `${rec.id}/v${p.index}`, kind: 'video', partIndex: p.index, size: partBlobs[p.index].size };
        await store.putBlob(f.key, partBlobs[p.index]); files.push(f);
      }
      const done = { id: rec.id, state: 'stopped', kind: rec.kind, projectId: rec.projectId || '', startedAt: rec.startedAt, ...facts, files };
      if (done.kind === 'video' && !facts.videoParts.length) done.kind = 'voice'; // no picture was kept: a voice meeting
      await store.put(done);
      for (const k of keys) await store.delBlob(k); // the chunks, now joined
      return done;
    }
    async function drop(id) {
      for (const k of await store.blobKeys(id + '/')) await store.delBlob(k);
      await store.del(id);
    }

    return {
      get active() { return cur ? { id: cur.rec.id, kind: cur.rec.kind, projectId: cur.rec.projectId, running: cur.t.running, picture: !!cur.part,
        pictureFull: !!cur.pictureFull, pictureLost: !!cur.pictureLost, elapsed: cur.t.elapsed(now()), canMark: cur.t.canMark(), marks: cur.t.lists().marks } : null; },
      /** audio (and video for a video meeting): the streams to record, already split by kind. Throws busy or unsupported. */
      async start({ audio, video, kind, projectId }) {
        if (cur) throw new Stop('recording_busy');
        const ok = t => typeof Recorder === 'function' && typeof Recorder.isTypeSupported === 'function' && Recorder.isTypeSupported(t);
        if (!ok(MIME.sound) || (kind === 'video' && !ok(MIME.video))) throw new Stop('unsupported');
        const id = uuid(), rec = { id, state: 'recording', kind: kind === 'video' ? 'video' : 'voice', projectId: projectId || '', startedAt: wall(),
          savedMs: 0, marks: [], pauses: [], parts: [] };
        await store.put(rec);
        const c = cur = { rec, t: timeline(now()), q: Promise.resolve(), ends: [], video: kind === 'video' ? video : null, part: null };
        let mr;
        try { mr = new Recorder(audio, { mimeType: MIME.sound, audioBitsPerSecond: 48000 }); }
        catch { cur = null; await drop(id); throw new Stop('unsupported'); }
        let n = 0;
        c.sound = { mr, end: ended(mr) };
        mr.ondataavailable = e => {
          if (!e.data || !e.data.size) return;
          const k = n++, ms = c.t.elapsed(now());
          write(c, async () => { await store.putBlob(`${id}/s/${pad(k, 6)}`, e.data); rec.savedMs = Math.max(rec.savedMs, ms); await store.put(rec); });
        };
        mr.onerror = () => { c.soundLost = true; };
        mr.start(SOUND_SLICE);
        openPart(c);
        return id;
      },
      /** Once a second or so: a new picture part every 5 minutes, and the 24-hour end. */
      async tick() {
        const c = cur;
        if (!c || !c.t.running) return null;
        if (c.t.elapsed(now()) >= DAY_MS) return this.stop();
        const o = c.t.openPart_();
        if (c.part && o && c.t.elapsed(now()) - o.startMs >= PART_MS) { closePart(c); openPart(c); }
        if (c.video && !c.part && !c.pictureFull && c.pictureLost) { c.pictureLost = false; openPart(c); } // tried again
        return null;
      },
      async pause() {
        const c = cur;
        if (!c || !c.t.running) return;
        closePart(c);
        try { c.sound.mr.pause(); } catch { /* Safari without pause: the gap stays in the sound */ }
        c.t.pause(now(), wall());
        await save(c);
      },
      async resume() {
        const c = cur;
        if (!c || c.t.running) return;
        try { c.sound.mr.resume(); } catch { /* as above */ }
        c.t.resume(now());
        openPart(c);
        await save(c);
      },
      mark(title) { const c = cur; if (!c || !c.t.mark(now(), title)) return false; save(c); return true; },
      /** Ends the recording and joins its files: the stopped record, or null when nothing was kept. */
      async stop() {
        const c = cur;
        if (!c) return null;
        closePart(c);
        const durationMs = c.t.elapsed(now());
        try { if (c.sound.mr.state !== 'inactive') c.sound.mr.stop(); } catch { /* already ended */ }
        await Promise.all([c.sound.end, ...c.ends]);
        await c.q;
        cur = null;
        c.rec.parts = c.rec.parts.filter(p => p.durationMs != null);
        const l = c.t.lists();
        return finish({ ...c.rec, marks: l.marks, pauses: l.pauses }, durationMs);
      },
      /** At the page's start: a recording the page died in is kept up to its last saved chunk; the open picture part is dropped. */
      async recover() {
        if (cur) return [];
        const out = [];
        for (const rec of await store.all()) {
          if (rec.state !== 'recording' && rec.state !== 'paused') continue;
          const done = await finish({ ...rec, parts: (rec.parts || []).filter(p => p.durationMs != null) }, rec.savedMs || 0);
          if (done) out.push(done);
        }
        return out;
      },
    };
  }

  // ---------- sending: every save first, then every sound, then the video once the person says Wi-Fi ----------
  const WAIT = ['offline', 'busy', 'rate_limited', 'setup_missing', 'update_required', 'expired', 'unknown_action', 'signed_out', 'revoked', 'wrong_device', 'bad_signature', 'bad_token'];
  const MAX_TRIES = 5;
  class Pause extends Error { constructor(code) { super(code); this.code = code; } }

  /**
   * store as for recorder; call, sync and files(meetingId) from Core; uuid makes clientIds; epoch from Core moves on every
   * sign-out or Lost wipe. A round writes its records only while the epoch it began in lasts: an answer that comes back after
   * a wipe would otherwise put the meeting's title, people and project back on the phone (security check 2026-12-26).
   */
  function outbox({ store, call, sync, files, uuid, epoch = () => 0 }) {
    let running = null, began = epoch();
    const keep = async r => { if (epoch() !== began) throw new Pause('signed_out'); await store.put(r); };
    /** A refusal that only means "later" stops the round: a busy server or no network waits uncounted, a Drive hiccup
     *  ('failed') is counted on x and refused at the fifth. Anything else returns, to be refused. */
    async function settle(e, x, r) {
      if (WAIT.includes(e.code)) throw new Pause(e.code);
      if (e.code === 'failed' && (x.tries = (x.tries || 0) + 1) < MAX_TRIES) { await keep(r); throw new Pause(e.code); }
    }

    async function save(r) {
      try {
        const m = r.meeting, d = await call('saveMeeting', { clientId: r.clientId, projectId: m.projectId, title: m.title, kind: r.kind, startedAt: r.startedAt,
          durationMs: r.durationMs, attendees: m.attendees, marks: r.marks, pauses: r.pauses, videoParts: r.kind === 'video' ? r.videoParts : [] });
        if (!d || !d.id) throw new Pause('failed');
        r.meetingId = d.id; r.tries = 0;
      } catch (e) {
        if (e instanceof Pause) throw e;
        await settle(e, r, r);
        r.state = 'refused'; r.error = e.code || 'failed';
      }
      await keep(r);
    }

    /** The meeting already holds this very file (same kind, part and fingerprint): my own upload got in, only its answer was lost. */
    async function already(r, f) {
      const has = () => { const x = files(r.meetingId), list = f.kind === 'sound' ? [x.sound] : x.parts; return list.some(y => y && y.partIndex === f.partIndex && y.sha256 === f.sha256); };
      if (has()) return true;
      try { await sync(); } catch { return false; }
      return has();
    }

    async function send(r, f, restarted) {
      const blob = await store.blob(f.key);
      if (!blob || blob.size !== f.size) { r.state = 'refused'; r.error = 'file_missing'; await keep(r); return; }
      for (;;) {
        try {
          if (!f.mediaId) {
            const d = await call('startMeetingMedia', { clientId: f.clientId, meetingId: r.meetingId, kind: f.kind, ...(f.kind === 'video' ? { partIndex: f.partIndex } : {}),
              mime: MIME[f.kind], size: f.size, sha256: f.sha256, md5: f.md5, pieceBytes: PIECE });
            Object.assign(f, { mediaId: d.mediaId, pieceBytes: d.pieceBytes || PIECE, received: d.received || 0 });
            await keep(r);
          }
          if (f.received >= f.size) { f.mediaId = ''; f.received = 0; f.clientId = uuid(); continue; } // all sent, never told done: a new upload
          const bytes = new Uint8Array(await blob.slice(f.received, Math.min(f.received + f.pieceBytes, f.size)).arrayBuffer());
          const d = await call('putSiteMediaPiece', { mediaId: f.mediaId, offset: f.received, dataBase64: toB64(bytes), sha256: sha256().update(bytes).hex() });
          if (d && d.done) { f.done = true; f.received = f.size; f.tries = 0; await keep(r); return; }
          if (!d || !(d.received > f.received)) throw new Pause('failed'); // no headway: next round
          f.received = d.received; f.tries = 0;
          await keep(r);
        } catch (e) {
          if (e instanceof Pause) throw e;
          if (e.code === 'wrong_offset' && e.data && Number.isSafeInteger(e.data.received)) {
            if (e.data.received === f.received) throw new Pause('wrong_offset');
            f.received = e.data.received; await keep(r); continue;
          }
          if ((e.code === 'upload_expired' || (e.code === 'not_found' && f.mediaId)) && !restarted.has(f.key)) {
            restarted.add(f.key);
            Object.assign(f, { clientId: uuid(), mediaId: '', received: 0 }); await keep(r); continue;
          }
          if ((e.code === 'sound_exists' || e.code === 'part_exists') && await already(r, f)) { f.done = true; await keep(r); return; }
          await settle(e, f, r);
          r.state = 'refused'; r.error = e.code || 'failed';
          await keep(r);
          return;
        }
      }
    }

    async function drop(id) {
      for (const k of await store.blobKeys(id + '/')) await store.delBlob(k);
      await store.del(id);
    }

    async function round(video) {
      began = epoch();
      const recs = (await store.all()).filter(r => r.state === 'queued');
      const restarted = new Set();
      try {
        for (const r of recs) if (!r.meetingId) await save(r);
        for (const kind of video ? ['sound', 'video'] : ['sound'])
          for (const r of recs) for (const f of r.files) if (r.state === 'queued' && r.meetingId && f.kind === kind && !f.done) await send(r, f, restarted);
      } catch (e) { if (!(e instanceof Pause)) throw e; }
      if (epoch() !== began) return; // wiped meanwhile: nothing of it is left to drop
      for (const r of recs) if (r.state === 'queued' && r.meetingId && r.files.every(f => f.done)) await drop(r.id);
    }

    return {
      /** Queues a stopped (or refused, unsent) recording for this project: its files fingerprinted, new clientIds. */
      async share(id, { projectId, title, attendees }) {
        const r = await store.get(id);
        if (!r || !Array.isArray(r.files)) throw new Stop('gone');
        if (r.state === 'recording' || r.state === 'paused') throw new Stop('recording');
        if (r.meetingId) throw new Stop('shared');
        if (r.state === 'queued') throw new Stop('sending');
        for (const f of r.files) {
          const blob = await store.blob(f.key), fp = blob && await fingerprint(blob);
          if (!fp || fp.size !== f.size || fp.size > MAX[f.kind]) throw new Stop('file_problem');
          Object.assign(f, { sha256: fp.sha256, md5: fp.md5, clientId: uuid(), mediaId: '', received: 0, done: false, tries: 0 });
        }
        Object.assign(r, { state: 'queued', clientId: uuid(), meeting: { projectId, title: cleanTitle(title).slice(0, 200) || 'Meeting', attendees }, error: '', tries: 0 });
        await store.put(r);
      },
      /** Send again: a refused meeting already on the server goes back in the queue, its refused tries cleared. A live upload
       *  (mediaId, received) goes on where it stood; Drive dropping it meanwhile is handled as in any round. One not yet on the
       *  server needs share (another project) instead. */
      async resend(id) {
        const r = await store.get(id);
        if (!r || r.state !== 'refused' || !r.meetingId || !Array.isArray(r.files)) return;
        for (const f of r.files) if (!f.done) f.tries = 0;
        Object.assign(r, { state: 'queued', error: '', tries: 0 });
        await store.put(r);
      },
      /** One sending round; video only when the person said the phone is on Wi-Fi. Never throws for the network. */
      run({ video = false } = {}) { return running || (running = round(video).finally(() => { running = null; })); },
      /** What Waiting to send shows. */
      async lines() {
        return (await store.all()).filter(r => r.state === 'queued' || r.state === 'refused').map(r => {
          const all = r.files.reduce((s, f) => s + f.size, 0), sent = r.files.reduce((s, f) => s + (f.done ? f.size : f.received || 0), 0);
          const videoLeft = r.files.filter(f => f.kind === 'video' && !f.done), soundLeft = r.files.some(f => f.kind === 'sound' && !f.done);
          return { id: r.id, title: r.meeting ? r.meeting.title : '', projectId: r.meeting ? r.meeting.projectId : r.projectId, kind: r.kind, startedAt: r.startedAt,
            state: r.state === 'refused' ? 'refused' : r.meetingId && !soundLeft && videoLeft.length ? 'video_waiting' : 'waiting',
            shared: !!r.meetingId, error: r.error || '', percent: all ? Math.floor(sent * 100 / all) : 0, videoBytes: videoLeft.reduce((s, f) => s + f.size, 0), files: r.files };
        });
      },
      remove: drop,
    };
  }

  /**
   * Who stands behind the current transcript, as the apps say it: [meet.made_by, maker] while nobody has approved it (anyone
   * who sees a meeting may make its first one, the owner's ruling of 2026-12-26), [meet.approved_by, approver] once approved;
   * null with no transcript or no maker known.
   */
  function whoLine(m) {
    if (!m || !m.transcriptId) return null;
    if (m.approvedBy) return ['meet.approved_by', m.approvedBy];
    return m.transcriptBy ? ['meet.made_by', m.transcriptBy] : null;
  }

  /**
   * What a meeting with no transcript says on the iPhone page (follow-up f1): Safari can't run the model, so with its sound in,
   * an Android phone or laptop of the project makes it when someone presses Make transcript there. There is no button here.
   */
  function noTranscript(m) { return m && m.soundId && !m.transcriptId ? 'web.meet.wait_transcript' : 'meet.no_transcript'; }

  return { PIECE, MAX, MIME, PART_MS, md5, sha256, fingerprint, fetchFile, timeline, fit, recorder, outbox, toB64, fromB64, noTranscript, whoLine };
})();
if (typeof module !== 'undefined') module.exports = Meet;
