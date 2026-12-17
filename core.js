// The iPhone app without its screens: the session, the copy of the company's data on this phone, the locks, and what the
// screens ask. The server decides everything that matters; the rules here only choose which buttons to show.
// `db` keeps things (IndexedDB on the phone, plain memory in the tests); `send` makes one request to the server.
const Core = (function () {
  const L = typeof Locks !== 'undefined' ? Locks : require('../locks.js');

  // What this version keeps. Money, documents and the archive rows aren't shown here, so they are never stored on the phone.
  const KINDS = ['Members', 'Projects', 'ProjectMembers', 'Tasks', 'Assignments', 'Messages', 'Files', 'DeviceKeys', 'KeyEpochs', 'KeyGrants', 'Notes',
    'Contacts', 'ContactProjects', 'Activities'];
  const FATAL_CALL = ['revoked', 'wrong_device', 'bad_signature'];
  const FATAL_REFRESH = ['bad_token', 'refresh_reused', 'expired', 'revoked', 'wrong_device', 'bad_request'];
  const NO_NEWS = ['sync', 'signOut', 'downloadFile', 'downloadVoice'];
  const RANK = { Owner: 3, FullAdmin: 2, ProjectAdmin: 1, Member: 0 };
  const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const yes = v => v === true || /^true$/i.test(String(v)); // the sheets sometimes answer "TRUE"
  const num = v => Number(v) || 0;
  const time = v => v ? Date.parse(v) || 0 : 0;

  // ---------- Tehran days and the Persian calendar ----------
  const DAY = 86400000;
  const part = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const persian = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
  const pick = (f, t) => Object.fromEntries(f.formatToParts(new Date(t)).map(p => [p.type, p.value]));
  /** The Tehran day of a moment, as a whole number of days (so days can be compared and added). */
  function tehran(ms) { const p = pick(part, ms); return { day: Date.UTC(+p.year, +p.month - 1, +p.day) / DAY, hour: +p.hour, minute: +p.minute }; }
  function jalali(day) { const p = pick(persian, day * DAY); return { y: parseInt(p.year, 10), m: +p.month, d: +p.day }; }
  /** 0 = Saturday … 6 = Friday. */
  const weekday = day => (new Date(day * DAY).getUTCDay() + 1) % 7;
  const monthStart = day => day - jalali(day).d + 1;
  function monthGrid(day) { const first = monthStart(day), from = first - weekday(first), m = jalali(first).m; return Array.from({ length: 42 }, (_, i) => ({ day: from + i, inMonth: jalali(from + i).m === m })); }

  class Stop extends Error { constructor(code) { super(code); this.code = code; } }

  function create({ db, send, locks = L, uuid = () => crypto.randomUUID(), wait = ms => new Promise(r => setTimeout(r, ms)), lockTab = (name, fn) => fn() }) {
    let session = null, deviceId = '', sinceVer = 0, auditHead = null, alarm = false, offset = 0, ring = null;
    const rows = Object.fromEntries(KINDS.map(k => [k, new Map()]));
    const words = new Map(); // opened texts, in memory only
    const listeners = new Set(), outs = new Set();
    const changed = () => listeners.forEach(f => f());
    const now = () => Date.now() + offset;
    const all = t => [...rows[t].values()];

    // ---------- start, sign in, sign out ----------
    async function start() {
      deviceId = await db.get('deviceId');
      if (!deviceId) await db.set('deviceId', deviceId = uuid());
      session = await db.get('session') || null;
      if (!session) return;
      if (await db.get('kinds') === KINDS.join()) { sinceVer = await db.get('sinceVer') || 0; auditHead = await db.get('auditHead') || null; } // a newer version of this page knows more kinds: fetch everything once
      alarm = !!await db.get('alarm');
      for (const { table, row } of await db.rows()) if (rows[table]) rows[table].set(row.id, row);
      aboutMe();
      ring = await db.get('ring') || null;
      if (ring && ring.memberId !== session.member.id) ring = null;
      await openWords();
    }

    async function post(action, payload, sync) {
      const before = Date.now();
      const r = await send({ action, deviceId, token: session && !['signIn', 'refresh', 'requestAccess'].includes(action) ? session.accessToken : null, payload, ...(sync ? { sync } : {}) });
      if (!r || typeof r !== 'object' || typeof r.ok !== 'boolean' || !r.serverTimeUtc) throw new Stop('offline');
      const server = Date.parse(r.serverTimeUtc);
      if (server) offset = server - (before + Date.now()) / 2;
      return r;
    }

    async function signIn(idToken) {
      const r = await post('signIn', { idToken });
      if (!r.ok) throw new Stop(r.error || 'failed');
      await forget(); // nothing of an earlier person stays
      session = { accessToken: r.data.accessToken, refreshToken: r.data.refreshToken, member: r.data.member };
      await db.set('session', session);
      changed();
    }
    const requestAccess = (name, email) => post('requestAccess', { name, email });

    /** Everything about the company leaves this phone. The device number stays, so the server knows it is the same phone. */
    async function forget() {
      session = null;
      await taking.catch(() => {}); // an answer being stored must not land after the wipe
      sinceVer = 0; auditHead = null; alarm = false; ring = null; words.clear();
      KINDS.forEach(k => rows[k].clear());
      await db.wipe(['deviceId']);
    }
    async function out(reason) { await forget(); outs.forEach(f => f(reason)); changed(); }
    async function signOut() {
      if (session) try { await Promise.race([post('signOut', {}), wait(10000)]); } catch { /* the phone forgets anyway */ }
      await out('');
    }

    // One renewal at a time, also between two open windows: using an old renewal token twice looks like theft to the server.
    let renewing = null;
    const renew = stale => renewing ||= lockTab('masdaco-renew', async () => {
      const kept = await db.get('session');
      if (kept && kept.accessToken !== stale) { session = kept; return null; }
      if (!kept) { await out(''); return 'signed_out'; }
      for (let n = 0; ; n++) {
        let r;
        try { r = await post('refresh', { refreshToken: kept.refreshToken }); }
        catch (e) { if (n >= 2) throw e; await wait(n ? 10000 : 3000); continue; } // the server repeats its answer only within a minute
        if (r.ok) { session = { accessToken: r.data.accessToken, refreshToken: r.data.refreshToken, member: r.data.member }; await db.set('session', session); return null; }
        if (FATAL_REFRESH.includes(r.error)) await out(r.error);
        return r.error || 'failed';
      }
    }).finally(() => { renewing = null; });

    /** One request, renewing the session when needed. Throws Stop with a code the screens can explain. */
    async function call(action, payload = {}) {
      if (!session) throw new Stop('signed_out');
      const who = session.member.id, news = () => NO_NEWS.includes(action) ? undefined : { sinceVer, knownAuditHead: auditHead };
      const used = session.accessToken;
      let r = await post(action, payload, news());
      if (!r.ok && r.error === 'expired') {
        const error = await renew(used);
        if (error) throw new Stop(error);
        r = await post(action, payload, news());
      }
      if (!r.ok) {
        if (FATAL_CALL.includes(r.error)) await out(r.error);
        throw new Stop(r.error || 'failed');
      }
      if (r.sync && session && session.member.id === who) await take(r.sync, r.auditHead);
      return r.data;
    }

    // ---------- the copy of the data ----------
    let taking = Promise.resolve();
    const take = (data, head, who = session.member.id) => taking = taking.catch(() => {}).then(() => apply(data, head, who));
    async function apply(data, head, who) {
      if (!session || session.member.id !== who || !data || !Array.isArray(data.changes)) return;
      const drops = [], puts = [];
      const drop = (table, test) => { for (const r of rows[table].values()) if (test(r)) { rows[table].delete(r.id); drops.push([table, r.id]); } };
      for (const id of data.removedProjectIds || []) {
        drop('Projects', r => r.id === id);
        for (const t of ['ProjectMembers', 'Tasks', 'Assignments', 'Messages', 'Files', 'ContactProjects']) drop(t, r => r.projectId === id);
      }
      for (const id of data.removedTaskIds || []) { drop('Tasks', r => r.id === id); drop('Assignments', r => r.taskId === id); drop('Messages', r => r.channel === 'task:' + id); }
      for (const id of data.removedContactIds || []) { drop('Contacts', r => r.id === id); drop('ContactProjects', r => r.contactId === id); drop('Activities', r => r.contactId === id); }
      for (const { table, row } of data.changes) {
        if (!Object.prototype.hasOwnProperty.call(rows, table) || !row || !GUID.test(row.id)) continue;
        if (table === 'Files' && row.kind === 'receipt') continue;
        const have = rows[table].get(row.id);
        if (have && num(have.ver) > num(row.ver)) continue; // two answers can arrive in the wrong order
        rows[table].set(row.id, row); puts.push([table, row]); words.delete(row.id);
      }
      sinceVer = Math.max(sinceVer, num(data.ver));
      if (data.auditOk === false) alarm = true; else if (head) auditHead = head;
      aboutMe();
      await db.commit(puts, drops, { sinceVer, auditHead, alarm, kinds: KINDS.join() });
      if (puts.length || drops.length) { await openWords(); changed(); }
    }

    /** My name, role and language as the kept rows have them: newer than what the sign-in said. */
    function aboutMe() {
      const me = rows.Members.get(session.member.id);
      if (me) session.member = { ...session.member, displayName: me.displayName, role: me.role, color: me.color, language: me.language };
    }

    let syncing = null;
    const sync = () => syncing ||= (async () => {
      const data = await callSync();
      if (session) await catchUp();
      return data;
    })().finally(() => { syncing = null; });
    async function callSync() {
      const used = session && session.accessToken;
      if (!used) throw new Stop('signed_out');
      const who = session.member.id, ask = () => post('sync', { sinceVer, knownAuditHead: auditHead });
      let r = await ask();
      if (!r.ok && r.error === 'expired') { const error = await renew(used); if (error) throw new Stop(error); r = await ask(); }
      if (!r.ok) { if (FATAL_CALL.includes(r.error)) await out(r.error); throw new Stop(r.error || 'failed'); }
      if (session && session.member.id === who) await take(r.data, r.auditHead);
    }

    // ---------- locks ----------
    const newestHere = () => ring ? Math.max(0, ...Object.keys(ring.keys).map(Number)) : 0;
    const newestThere = () => Math.max(0, ...all('KeyEpochs').map(e => num(e.epoch)));
    /** off: never turned on. waiting: this phone isn't approved yet. ready: reads and writes. */
    const lockState = () => { const here = newestHere(), there = newestThere(); return !here && !there ? 'off' : here && here >= there ? 'ready' : 'waiting'; };
    const myDevice = () => ring && session && all('DeviceKeys').find(d => d.memberId === session.member.id && d.deviceId === deviceId && d.publicKey === ring.publicKey && !yes(d.retired));

    let registerAfter = 0;
    /** After each sync: make this phone's key known once, and open the company keys it was given. Never throws. */
    async function catchUp() {
      try {
        const me = session.member.id;
        if (!ring) { const pair = await locks.newPair(); ring = { memberId: me, publicKey: pair.publicKey, privateKey: pair.privateKey, keys: {} }; await db.set('ring', ring); }
        if (!myDevice() && Date.now() >= registerAfter) { registerAfter = Date.now() + 60000; await call('registerDeviceKey', { publicKey: ring.publicKey }); }
        const mine = myDevice();
        if (!mine) return;
        let found = false;
        for (const g of all('KeyGrants').filter(g => g.deviceKeyId === mine.id && num(g.epoch) > 0 && !ring.keys[num(g.epoch)]).sort((a, b) => num(a.epoch) - num(b.epoch))) {
          const n = num(g.epoch);
          const raw = await locks.openKey(ring.publicKey, ring.privateKey, g.sealed, `grant|${mine.id}|${me}|${n}`);
          if (n > 1) { // a new key counts only if the previous one vouches for it
            const before = ring.keys[n - 1], e = all('KeyEpochs').find(x => num(x.epoch) === n);
            if (!before || !e || await locks.nextKeyProof(before.mac, n, raw) !== e.proof) break;
          }
          ring.keys[n] = await locks.holdKey(raw); found = true;
        }
        if (found && session && session.member.id === me) { await db.set('ring', ring); words.clear(); await openWords(); changed(); }
      } catch { /* the next round tries again */ }
    }

    async function read(place, writer, text) {
      const m = /^enc1:(\d+):/.exec(text || '');
      if (!m) return { text: text || '', plain: true };
      const key = ring && ring.keys[Number(m[1])];
      if (key) try { return { text: await locks.unlockText(key.aes, place, writer, text), plain: false }; } catch { /* changed or moved on the way */ }
      return { text: '🔒', locked: true, plain: false };
    }
    async function openWords() {
      const jobs = [];
      const open = (r, place, writer) => { if (!words.has(r.id)) jobs.push(read(place, writer, r.text).then(w => words.set(r.id, w))); };
      for (const m of rows.Messages.values()) if (!yes(m.deleted) && m.text) open(m, m.channel, m.authorId);
      for (const n of rows.Notes.values()) if (!yes(n.removed)) open(n, 'note', n.memberId);
      await Promise.all(jobs);
    }
    const textOf = r => words.get(r.id) || { text: '', plain: true };
    /** What may be sent for these words. Once this phone holds a company key it never sends readable text again, whatever the server says. */
    async function write(place, text) {
      const state = lockState();
      if (state === 'off') return text;
      if (state === 'waiting') throw new Stop('waiting');
      const n = newestHere();
      return locks.lockText(ring.keys[n].aes, n, place, session.member.id, text);
    }
    /** Sends words; if the key was changed meanwhile, fetches the new one and tries once more. */
    async function sendWords(action, place, text, payload) {
      for (let n = 0; ; n++) {
        try { return await call(action, { ...payload, text: await write(place, text) }); }
        catch (e) { if (n || !['old_key', 'encryption_needed'].includes(e.code)) throw e; await sync(); }
      }
    }

    // ---------- what people do ----------
    const message = (channel, text, clientId) => sendWords('postMessage', channel, text, { channel, clientId });
    const editMessage = (m, text) => sendWords('editMessage', m.channel, text, { messageId: m.id });
    const saveNote = (noteId, text, clientId) => sendWords('saveNote', 'note', text, { noteId: noteId || null, clientId });
    async function sendVoice(channel, seconds, sound, clientId) {
      if (lockState() !== 'ready') throw new Stop(lockState() === 'off' ? 'voice_needs_locks' : 'waiting');
      const n = newestHere(), box = await locks.lockVoice(ring.keys[n].aes, n, channel, session.member.id, sound);
      const sha256 = locks.hex(await crypto.subtle.digest('SHA-256', box));
      return call('postVoice', { channel, seconds, dataBase64: locks.b64(box), sha256, clientId });
    }
    async function openVoice(m) {
      const d = await call('downloadVoice', { messageId: m.id }), box = locks.bytes(d.dataBase64), key = ring && ring.keys[locks.voiceEpoch(box)];
      if (!key) throw new Stop('waiting');
      return locks.unlockVoice(key.aes, m.channel, m.authorId, box);
    }
    async function openFile(f) {
      const d = await call('downloadFile', { fileId: f.id }), b = locks.bytes(d.dataBase64);
      if (locks.hex(await crypto.subtle.digest('SHA-256', b)) !== f.sha256) throw new Stop('damaged');
      return b;
    }
    async function uploadPhoto(projectId, title, category, bytes, clientId) {
      return call('uploadPaper', { projectId, title, category, name: 'photo.jpg', mime: 'image/jpeg', dataBase64: locks.b64(bytes), sha256: locks.hex(await crypto.subtle.digest('SHA-256', bytes)), clientId });
    }

    // ---------- what the screens show ----------
    const me = () => session && session.member;
    const person = id => rows.Members.get(id);
    const projects = () => all('Projects').filter(p => !yes(p.removed) && !yes(p.archived)).sort((a, b) => a.name.localeCompare(b.name, 'fa'));
    const people = () => all('Members').filter(m => yes(m.active) && !yes(m.removed)).sort((a, b) => a.displayName.localeCompare(b.displayName, 'fa'));
    const onProject = (projectId, memberId) => all('ProjectMembers').some(p => p.projectId === projectId && p.memberId === memberId && yes(p.active));
    const peopleOn = taskId => all('Assignments').filter(a => a.taskId === taskId && yes(a.active));
    function tasks() {
      const open = new Set(projects().map(p => p.id)), by = new Map();
      for (const a of rows.Assignments.values()) if (yes(a.active)) (by.get(a.taskId) || by.set(a.taskId, []).get(a.taskId)).push(a);
      return all('Tasks').filter(t => t.state === 'Active' && open.has(t.projectId)).map(t => ({ ...t, people: by.get(t.id) || [] })).sort((a, b) => time(a.deadlineUtc) - time(b.deadlineUtc));
    }
    /** The same colours, in the same order, as Rules.displayColor on the server. */
    function color(t, a) {
      if (!a) {
        if (t.people.length && t.people.every(x => x.status === 'Done')) return 'Done';
        if (now() > time(t.deadlineUtc)) return 'Overdue';
        return ['Assigned', 'Seen'].find(s => t.people.some(x => x.status === s)) || (t.people.length ? 'Started' : 'Assigned'); // the person furthest behind
      }
      if (a.status === 'Done') return 'Done';
      if (now() > time(t.deadlineUtc)) return 'Overdue';
      if (t.kind === 'Individual' && t.people.some(o => o.memberId !== a.memberId && o.status === 'Done')) return 'OthersDone';
      return a.status;
    }
    const NEXT = { Assigned: ['markSeen', 'Seen'], Seen: ['markStarted', 'Started'], Started: ['markDone', 'Done'] };
    const nextStep = (t, a) => a && t.state === 'Active' && onProject(t.projectId, a.memberId) ? NEXT[a.status] || null : null;

    /** Words that came readable although encryption was already on: someone's old app, or something wrong. The screen says so. */
    function cameOpen(m) {
      const since = all('KeyEpochs').map(e => time(e.createdAt)).filter(Boolean);
      return !!m.text && !m.call && !yes(m.deleted) && textOf(m).plain && since.length > 0 && time(m.createdAt) > Math.min(...since) + 60000;
    }
    const messages = channel => all('Messages').filter(m => m.channel === channel).sort((a, b) => time(a.createdAt) - time(b.createdAt) || num(a.ver) - num(b.ver));
    const direct = id => 'dm:' + [me().id, id].sort().join(':');
    /** May I still change this message? The server has the last word. */
    const mayChange = m => !yes(m.deleted) && m.authorId === me().id && now() - time(m.createdAt) < 3600000;
    const mayDelete = m => !yes(m.deleted) && (me().role === 'Owner' || mayChange(m));
    const callLink = m => m.call && !m.callEnded && !yes(m.deleted) && /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(m.callUrl || '') ? m.callUrl : null;
    const notes = () => all('Notes').filter(n => !yes(n.removed) && n.memberId === me().id).sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
    const papers = projectId => all('Files').filter(f => f.projectId === projectId && !yes(f.hidden)).sort((a, b) => time(b.createdAt) - time(a.createdAt));
    const mayAddPaper = projectId => RANK[me().role] >= 2 || (me().role === 'ProjectAdmin' && onProject(projectId, me().id));
    const contacts = () => all('Contacts').filter(c => !yes(c.archived)).sort((a, b) => a.name.localeCompare(b.name, 'fa'));
    const activities = contactId => all('Activities').filter(a => a.contactId === contactId).sort((a, b) => time(b.at) - time(a.at));
    /** Newest message number per thread, for the "new" marks. */
    const newestIn = channel => all('Messages').reduce((n, m) => m.channel === channel && m.authorId !== me().id && !yes(m.deleted) ? Math.max(n, num(m.ver)) : n, 0);

    return {
      start, signIn, requestAccess, signOut, sync, call, message, editMessage, saveNote, sendVoice, openVoice, openFile, uploadPhoto, uuid,
      me, person, projects, people, peopleOn, onProject, tasks, color, nextStep, messages, cameOpen, direct, mayChange, mayDelete, callLink, notes, papers, mayAddPaper, contacts, activities, newestIn, textOf,
      project: id => rows.Projects.get(id), message1: id => rows.Messages.get(id), contact: id => rows.Contacts.get(id), now, lockState, myCode: () => ring ? locks.deviceCode(ring.publicKey) : Promise.resolve(''),
      get alarm() { return alarm; }, get synced() { return sinceVer > 0; }, get deviceId() { return deviceId; },
      onChange: f => listeners.add(f), onOut: f => outs.add(f),
    };
  }

  /** Keeps everything in memory: for the tests. Copies, like a real store would. */
  function memoryDb() {
    const kv = new Map(), store = new Map();
    return {
      get: async k => structuredClone(kv.get(k)), set: async (k, v) => { kv.set(k, structuredClone(v)); },
      rows: async () => structuredClone([...store.values()]),
      commit: async (puts, drops, values) => { drops.forEach(([t, id]) => store.delete(t + '/' + id)); puts.forEach(([table, row]) => store.set(table + '/' + row.id, structuredClone({ table, row }))); Object.entries(values).forEach(([k, v]) => kv.set(k, structuredClone(v))); },
      wipe: async keep => { store.clear(); [...kv.keys()].forEach(k => keep.includes(k) || kv.delete(k)); },
      dump: () => ({ kv, store }),
    };
  }

  return { create, memoryDb, Stop, KINDS, RANK, yes, num, time, tehran, jalali, weekday, monthStart, monthGrid, DAY };
})();
if (typeof module !== 'undefined') module.exports = Core;
