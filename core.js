// The iPhone app without its screens: the session, the copy of the company's data on this phone, the locks, and what the
// screens ask. The server decides everything that matters; the rules here only choose which buttons to show.
// `db` keeps things (IndexedDB on the phone, plain memory in the tests); `send` makes one request to the server.
const Core = (function () {
  const L = typeof Locks !== 'undefined' ? Locks : require('../locks.js');
  const R = typeof Roles !== 'undefined' ? Roles : require('./roles.js');

  // What this version keeps. Money, documents and the archive rows aren't shown here, so they are never stored on the phone.
  // Roles: every role's switches (custom roles design, section 1.6); the page only reads them.
  // Meetings and their finished files (MeetingFiles, docs/meetings-design.md section 7): a removed meeting arrives as its id only.
  const KINDS = ['Members', 'Projects', 'ProjectMembers', 'Tasks', 'Assignments', 'Messages', 'Files', 'DeviceKeys', 'KeyEpochs', 'KeyGrants', 'Notes',
    'Contacts', 'ContactProjects', 'Activities', 'Roles', 'Meetings', 'MeetingFiles'];
  const FATAL_CALL = ['revoked', 'wrong_device', 'bad_signature'];
  const FATAL_REFRESH = ['bad_token', 'refresh_reused', 'expired', 'revoked', 'wrong_device', 'bad_request'];
  const NO_NEWS = ['sync', 'signOut', 'downloadFile', 'downloadVoice', 'downloadSiteMedia', 'putSiteMediaPiece']; // pieces come many at a time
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

  // Which app is asking: the server lets only the newest Windows and Android builds work, never holding this one (it refreshes itself).
  const APP = { platform: 'Web', build: 1 };

  // ---------- words: the server's text cleaning (Check.text), for words the server only ever saw locked ----------
  const HARMFUL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff\ufff9-\ufffb\ufffe\uffff]/g;
  // Halves of broken emoji, found without a look back (older iPhones can't read one): whole pairs stay, lone halves go.
  const halves = t => t.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, m => m.length === 2 ? m : '');
  const MAX = { message: 2000, note: 4000 };
  const lines = t => String(t || '').replace(/\r\n?|[\u2028\u2029]/g, '\n');
  /** As the server keeps text: one kind of line end, nothing that shows nothing but does harm, no spaces at the ends. */
  const clean = t => halves(lines(t)).replace(HARMFUL, '').trim(); // halves first, so a removed control character never joins two halves
  /** Opened words: cleaned, then cut to the server's cap, never in the middle of an emoji (shared/vectors/unlocked-text.json). */
  function received(t, max) {
    let s = clean(t);
    if (s.length <= max) return s;
    s = s.slice(0, max);
    if (/[\ud800-\udbff]$/.test(s)) s = s.slice(0, -1);
    return s.trimEnd();
  }

  /** Blob addresses the page made. One for a screen goes when the screen goes, and so does a picture or video kept by
   *  message (opening it again fetches it again); a voice message stays until sign-out. */
  function blobUrls(make, free) {
    let screen = new Set();
    const byId = new Map();
    const made = (blob, short) => { const u = make(blob); if (short) screen.add(u); return u; };
    const leave = () => { for (const [id, u] of byId) if (screen.has(u)) byId.delete(id); screen.forEach(free); screen = new Set(); };
    return {
      forScreen: blob => made(blob, true),
      keep: (id, blob, short) => {
        const old = byId.get(id), u = made(blob, short);
        byId.set(id, u);
        if (old) { screen.delete(old); free(old); }
        return u;
      },
      get: id => byId.get(id),
      leave,
      clear: () => { leave(); byId.forEach(free); byId.clear(); },
    };
  }

  /** A refusal with the server's code, and what it said with it (wrong_offset says where the upload stands). */
  class Stop extends Error { constructor(code, data) { super(code); this.code = code; this.data = data; } }

  function create({ db, send, locks = L, uuid = () => crypto.randomUUID(), wait = ms => new Promise(r => setTimeout(r, ms)), lockTab = (name, fn) => fn() }) {
    let session = null, deviceId = '', sinceVer = 0, auditHead = null, alarm = false, offset = 0, ring = null, book = null;
    // Moves on every wipe: work begun before it (a meeting upload's answer still on its way) must not write after it.
    let epoch = 0;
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
      const r = await send({ action, deviceId, token: session && !['signIn', 'refresh', 'requestAccess'].includes(action) ? session.accessToken : null, payload, app: APP, ...(sync ? { sync } : {}) });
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
      session = null; epoch++;
      await taking.catch(() => {}); // an answer being stored must not land after the wipe
      sinceVer = 0; auditHead = null; alarm = false; ring = null; words.clear(); book = null;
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
        throw new Stop(r.error || 'failed', r.data || undefined);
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
        for (const t of ['ProjectMembers', 'Tasks', 'Assignments', 'Messages', 'Files', 'ContactProjects', 'Meetings', 'MeetingFiles']) drop(t, r => r.projectId === id);
      }
      for (const id of data.removedTaskIds || []) { drop('Tasks', r => r.id === id); drop('Assignments', r => r.taskId === id); drop('Messages', r => r.channel === 'task:' + id); }
      for (const id of data.removedContactIds || []) { drop('Contacts', r => r.id === id); drop('ContactProjects', r => r.contactId === id); drop('Activities', r => r.contactId === id); }
      for (let { table, row } of data.changes) {
        if (!Object.prototype.hasOwnProperty.call(rows, table) || !row || !GUID.test(row.id)) continue;
        if (table === 'Files' && row.kind === 'receipt') continue;
        const have = rows[table].get(row.id);
        if (have && num(have.ver) > num(row.ver)) continue; // two answers can arrive in the wrong order
        // A Tasks row sent again without sortOrder: its place didn't change, so the order key held here stays (2.3).
        if (table === 'Tasks' && have && (row.sortOrder === undefined || row.sortOrder === null)) row = { ...row, sortOrder: have.sortOrder };
        rows[table].set(row.id, row); puts.push([table, row]); words.delete(row.id);
      }
      // A meeting sent as its id only (removed, and no hidePapers): its file rows leave the phone with it, as in the app.
      for (const m of rows.Meetings.values()) if (yes(m.removed) && m.title === undefined) drop('MeetingFiles', f => f.meetingId === m.id);
      for (const [t, id] of drops) if (t === 'MeetingFiles') { const i = puts.findIndex(([x, r]) => x === t && r.id === id); if (i >= 0) puts.splice(i, 1); }
      sinceVer = Math.max(sinceVer, num(data.ver));
      if (puts.some(([t]) => t === 'Roles') || drops.some(([t]) => t === 'Roles')) book = null;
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
      if (key) try { return { text: received(await locks.unlockText(key.aes, place, writer, text), place === 'note' ? MAX.note : MAX.message), plain: false }; } catch { /* changed or moved on the way */ }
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
      text = clean(text); // the server can't clean what it can't read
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
    async function openMedia(m) {
      if (m.media !== 'photo' && m.media !== 'video') throw new Stop('damaged');
      const d = await call('downloadVoice', { messageId: m.id }), box = locks.bytes(d.dataBase64), key = ring && ring.keys[locks.voiceEpoch(box)];
      if (!key) throw new Stop('waiting');
      return locks.unlockMedia(key.aes, m.channel, m.authorId, m.media, box);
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
    /** Every role's switches, from the kept Roles rows (an empty sheet gives the built-in defaults). */
    const roleBook = () => book || (book = R.makeBook(all('Roles')));
    /** My role holds the switch. A role the book doesn't know holds none; a name that is not a switch is a mistake in this page. */
    function holds(name) {
      if (R.NAMES.indexOf(name) < 0) throw new Error('unknown_switch:' + name);
      return !!me() && R.has(roleBook(), me().role, name);
    }
    /** A scoped switch: I hold it, and either work on every project (allProjects) or am on this one (as the server's Roles.inScope). */
    const inScope = (name, projectId) => holds(name) && (holds('allProjects') || onProject(projectId, me().id));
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

    // ---------- the work breakdown, read only (docs/wbs-design.md 10.5) ----------
    /** One project's tree over the rows this phone holds: they come lifted (5.2), so a hidden item is simply not here. */
    function projectTree(projectId) {
      const by = new Map();
      for (const a of rows.Assignments.values()) if (yes(a.active)) (by.get(a.taskId) || by.set(a.taskId, []).get(a.taskId)).push(a);
      return tree(all('Tasks').filter(t => t.projectId === projectId).map(t => ({ ...t, assignments: by.get(t.id) || [] })));
    }
    /** The rows of a project's breakdown, as TreeViewModel draws them with its chip on All: each live item in tree order with its
     *  level, its mark (full, half, empty, or locked on a parent of mine that isn't ready), "n of m" and percent on parents.
     *  Cancelled branches are left out; the parts of an id in `folded` too. null for a project this phone doesn't hold open. */
    function breakdown(projectId, folded = new Set()) {
      if (!projects().some(p => p.id === projectId)) return null;
      const tr = projectTree(projectId), me = session ? session.member.id : null, out = [];
      const add = (t, level) => {
        const parts = tr.liveChildren(t.id), parent = parts.length > 0, ticked = tr.isTicked(t.id), ready = tr.ready(t.id);
        const people = t.assignments, up = tr.item(tr.parentOf(t.id)), shut = parent && folded.has(t.id);
        out.push({
          id: t.id, title: t.title, level, parent, folded: shut, ready, deadlineUtc: t.deadlineUtc,
          box: ticked ? 'full' : parent && people.some(a => a.memberId === me) && !ready ? 'locked' : people.some(a => a.status === 'Done') ? 'half' : 'empty',
          parts: parent ? tr.nOfM(t.id) : null, percent: parent ? tr.percent(t.id) : null,
          late: !ticked && now() > time(t.deadlineUtc), pastParent: !!up && time(t.deadlineUtc) > time(up.deadlineUtc), nobody: people.length === 0,
        });
        if (!shut) for (const c of parts) add(c, level + 1);
      };
      for (const r of tr.liveChildren(null)) add(r, 1);
      return { percent: tr.projectPercent(), roots: tr.nOfM(null), rows: out };
    }
    /** A parent's Done waits for its parts (2.2, 9.5): [ticked parts, parts] while my next step on it is Done and a live part isn't
     *  ticked; otherwise null. Seen and Started stay free. The server refuses such a Done anyway (children_not_done). */
    function doneLock(t) {
      const next = nextStep(t, t.people.find(a => session && a.memberId === session.member.id));
      if (!next || next[1] !== 'Done') return null;
      const tr = projectTree(t.projectId);
      return tr.liveChildren(t.id).length > 0 && !tr.ready(t.id) ? tr.nOfM(t.id) : null;
    }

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
    const mayAddPaper = projectId => inScope('addPapers', projectId);
    const contacts = () => all('Contacts').filter(c => !yes(c.archived)).sort((a, b) => a.name.localeCompare(b.name, 'fa'));
    const activities = contactId => all('Activities').filter(a => a.contactId === contactId).sort((a, b) => time(b.at) - time(a.at));
    /** Newest message number per thread, for the "new" marks. */
    const newestIn = channel => all('Messages').reduce((n, m) => m.channel === channel && m.authorId !== me().id && !yes(m.deleted) ? Math.max(n, num(m.ver)) : n, 0);

    // ---------- meetings (docs/meetings-design.md section 7): seen like the project's papers ----------
    const openProject = id => projects().some(p => p.id === id);
    /** The meetings of a project this phone holds open, newest first; no project: all of them. A removed one is not listed. */
    const meetings = projectId => all('Meetings').filter(m => !yes(m.removed) && m.title !== undefined && (projectId ? m.projectId === projectId : openProject(m.projectId)))
      .sort((a, b) => time(b.startedAt) - time(a.startedAt));
    const meeting = id => { const m = rows.Meetings.get(id); return m && !yes(m.removed) && m.title !== undefined ? m : null; };
    /** Its sound, current transcript and picture parts (in order), as synced. */
    function meetingFiles(id) {
      const m = meeting(id), fs = m ? all('MeetingFiles').filter(f => f.meetingId === id && f.projectId === m.projectId) : [];
      return { sound: fs.find(f => f.kind === 'sound') || null, transcript: fs.find(f => f.kind === 'transcript' && f.id === m.transcriptId) || null,
        parts: fs.filter(f => f.kind === 'video').sort((a, b) => num(a.partIndex) - num(b.partIndex)) };
    }
    /** May I record a meeting for this project: shareMeetings in its scope, on a project that isn't archived. */
    const mayRecord = projectId => openProject(projectId) && inScope('shareMeetings', projectId);
    const recordProjects = () => projects().filter(p => inScope('shareMeetings', p.id));

    return {
      start, signIn, requestAccess, signOut, sync, call, message,
      meetings, meeting, meetingFiles, mayRecord, recordProjects, meetStore: db.meet, unsentMeetings: async () => db.meet ? (await db.meet.all()).length : 0, editMessage, saveNote, sendVoice, openVoice, openMedia, openFile, uploadPhoto, uuid,
      me, can: holds, inScope, roleBook, person, projects, people, peopleOn, onProject, tasks, color, nextStep, breakdown, doneLock, messages, cameOpen, direct, mayChange, mayDelete, callLink, notes, papers, mayAddPaper, contacts, activities, newestIn, textOf,
      project: id => rows.Projects.get(id), message1: id => rows.Messages.get(id), contact: id => rows.Contacts.get(id), now, lockState, myCode: () => ring ? locks.deviceCode(ring.publicKey) : Promise.resolve(''),
      get alarm() { return alarm; }, get synced() { return sinceVer > 0; }, get deviceId() { return deviceId; },
      onChange: f => listeners.add(f), onOut: f => outs.add(f), epoch: () => epoch,
    };
  }

  /** Keeps everything in memory: for the tests. Copies, like a real store would. */
  function memoryDb() {
    const kv = new Map(), store = new Map(), recs = new Map(), blobs = new Map();
    return {
      // Recordings (Meet): records copied like the rest; a Blob never changes, so it is kept as it is.
      meet: {
        get: async id => structuredClone(recs.get(id)), all: async () => structuredClone([...recs.values()]),
        put: async r => { recs.set(r.id, structuredClone(r)); }, del: async id => { recs.delete(id); },
        blob: async k => blobs.get(k), putBlob: async (k, b) => { blobs.set(k, b); }, delBlob: async k => { blobs.delete(k); },
        blobKeys: async (prefix = '') => [...blobs.keys()].filter(k => k.startsWith(prefix)),
      },
      get: async k => structuredClone(kv.get(k)), set: async (k, v) => { kv.set(k, structuredClone(v)); },
      rows: async () => structuredClone([...store.values()]),
      commit: async (puts, drops, values) => { drops.forEach(([t, id]) => store.delete(t + '/' + id)); puts.forEach(([table, row]) => store.set(table + '/' + row.id, structuredClone({ table, row }))); Object.entries(values).forEach(([k, v]) => kv.set(k, structuredClone(v))); },
      wipe: async keep => { store.clear(); recs.clear(); blobs.clear(); [...kv.keys()].forEach(k => keep.includes(k) || kv.delete(k)); },
      dump: () => ({ kv, store }),
    };
  }

  // ---------- the projects board (docs/pmo-design.md, Part 1); the same rule as ProjectHealth.cs, same cases ----------
  const TEHRAN_MS = 3.5 * 3600000;
  /** A Tehran day as "yyyy-mm-dd". */
  const tehranDay = ms => new Date(ms + TEHRAN_MS).toISOString().slice(0, 10);
  /** Working days (not Friday) with no site report, from the day after the last one (or the start day) up to yesterday. */
  function missingReports({ now, start, hasSite, lastReportDay }) {
    if (!hasSite || !start || now < start) return 0;
    const today = tehranDay(now);
    let d = lastReportDay ? Date.parse(lastReportDay + 'T00:00:00Z') + DAY : Date.parse(tehranDay(start) + 'T00:00:00Z'), n = 0;
    for (; new Date(d).toISOString().slice(0, 10) < today; d += DAY) if (new Date(d).getUTCDay() !== 5) n++;
    return n;
  }
  /** { light: green|amber|red, reasons: worst first }. Times in ms; start and end may be null. */
  function health(h) {
    const reasons = [], late7 = h.overdueDays.some(d => d > 7);
    if (h.end && h.now >= h.end && h.percent < 100) reasons.push('past_end');
    const behind = h.start && h.end && h.end > h.start ? Math.min(100, Math.max(0, (h.now - h.start) / (h.end - h.start) * 100)) - h.percent : 0;
    if (behind > 20) reasons.push('behind_20');
    if (late7) reasons.push('task_late_7');
    if (behind > 10 && behind <= 20) reasons.push('behind_10');
    if (h.overdueDays.length && !late7) reasons.push('task_late');
    if (missingReports(h) >= 2) reasons.push('no_report');
    const light = reasons.some(r => ['past_end', 'behind_20', 'task_late_7'].includes(r)) ? 'red' : reasons.length ? 'amber' : 'green';
    return { light, reasons };
  }

  // ---------- "Sites today" and the safety alert (docs/pmo-design.md, Part 7); the same rule as SiteToday.cs, same cases ----------
  /** { state: missing|in|stopped, risk, alert }. Stopped and alert from 4 hours in all; a safety problem alerts too. */
  function siteTile(i) {
    const risk = String(i.tomorrowRisk || '').split(',').some(f => f.trim().length > 0);
    if (!i.hasReport) return { state: 'missing', risk, alert: false };
    const stopped = (Number(i.stopHoursWeather) || 0) + (Number(i.stopHoursOther) || 0) >= 4;
    return { state: stopped ? 'stopped' : 'in', risk, alert: stopped || (i.problemKinds || []).includes('safety') };
  }

  // ---------- the work breakdown (docs/wbs-design.md, sections 2, 5.2 and 6); the same rules as the server's Rules.tree and
  // TaskTree.cs, same cases (shared/vectors/tree.json) ----------
  const FULL = 1000000; // an item's value is in millionths, so nothing depends on rounding
  const ord = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  /** Siblings' order, the same everywhere: (sortOrder or 0, start, title, id); titles and ids by character code. */
  const compareItems = (a, b) => (num(a.sortOrder) - num(b.sortOrder)) || (time(a.startUtc) - time(b.startUtc))
    || ord(String(a.title || ''), String(b.title || '')) || ord(String(a.id), String(b.id));
  const floorDiv = (a, b) => (a - a % b) / b; // whole numbers, all far below 2^53

  /** The tree over items { id, parentId, sortOrder, startUtc, title, kind, state, taskWeight, assignments: [{ memberId,
   *  status, weight, active }] }. A parent the list doesn't hold, and items in a loop, read as roots. Live = not cancelled. */
  function tree(list) {
    const byId = new Map();
    for (const t of list || []) if (t && typeof t.id === 'string' && t.id !== '' && !byId.has(t.id)) byId.set(t.id, t);
    const raw = id => { const p = byId.get(id).parentId; return typeof p === 'string' && byId.has(p) ? p : null; };
    const looped = id => {
      const seen = new Set();
      for (let x = raw(id); x !== null; x = raw(x)) { if (x === id) return true; if (seen.has(x)) return false; seen.add(x); }
      return false;
    };
    const parent = new Map(), kids = new Map(), roots = [];
    for (const id of byId.keys()) { parent.set(id, looped(id) ? null : raw(id)); kids.set(id, []); }
    for (const [id, t] of byId) (parent.get(id) === null ? roots : kids.get(parent.get(id))).push(t);
    roots.sort(compareItems);
    for (const k of kids.values()) k.sort(compareItems);

    const has = id => typeof id === 'string' && byId.has(id);
    const children = id => id === null || id === undefined ? roots.slice() : has(id) ? kids.get(id).slice() : [];
    const liveChildren = id => children(id).filter(t => t.state !== 'Cancelled');
    const people = t => (t.assignments || []).filter(a => a.active === undefined || yes(a.active));
    const weight = t => num(t.taskWeight) > 0 ? num(t.taskWeight) : 1;
    const ticks = new Map(), values = new Map(), heights = new Map();
    /** Not cancelled, someone on it, everyone on it Done, and every live part ticked (section 2.2). */
    function isTicked(id) {
      if (!has(id)) return false;
      if (!ticks.has(id)) {
        const t = byId.get(id), p = people(t);
        ticks.set(id, t.state !== 'Cancelled' && p.length > 0 && p.every(a => a.status === 'Done') && liveChildren(id).every(c => isTicked(c.id)));
      }
      return ticks.get(id);
    }
    /** A parent to offer for ticking: not ticked and not cancelled, with live parts that are all ticked. */
    function ready(id) {
      if (!has(id) || byId.get(id).state === 'Cancelled' || isTicked(id)) return false;
      const c = liveChildren(id);
      return c.length > 0 && c.every(x => isTicked(x.id));
    }
    function weighted(nodes) {
      let sum = 0, total = 0;
      for (const c of nodes) { const w = weight(c); sum += w * value(c.id); total += w; }
      return total === 0 ? 0 : floorDiv(sum, total);
    }
    /** Today's 0 to 100 for one item's own people: Individual adds up the Done weights, Shared is all or nothing. */
    function completion(t) {
      const p = people(t);
      if (t.kind === 'Shared') return p.length > 0 && p.every(a => a.status === 'Done') ? 100 : 0;
      return p.filter(a => a.status === 'Done').reduce((s, a) => s + num(a.weight), 0);
    }
    /** 0 to 1,000,000 (section 6). A leaf: full if ticked, else today's completion. A parent: its parts, weighted. */
    function value(id) {
      if (!has(id) || byId.get(id).state === 'Cancelled') return 0;
      if (!values.has(id)) {
        const c = liveChildren(id);
        values.set(id, c.length === 0 ? (isTicked(id) ? FULL : completion(byId.get(id)) * 10000)
          : isTicked(id) ? weighted(c) : Math.min(weighted(c), FULL - 1));
      }
      return values.get(id);
    }
    const percent = id => floorDiv(value(id), 10000);
    /** [ticked live parts, live parts]; id null = the roots. */
    const nOfM = id => { const c = liveChildren(id); return [c.filter(x => isTicked(x.id)).length, c.length]; };
    /** The project's percent: the same formula over the live roots. */
    const projectPercent = () => floorDiv(weighted(liveChildren(null)), 10000);
    const parentOf = id => has(id) ? parent.get(id) : null;
    /** A root is level 1; cancelled items count, they stay in the tree. */
    function depth(id) { let n = 0; for (let x = has(id) ? id : null; x !== null; x = parent.get(x)) n++; return n; }
    /** Levels in the branch, 1 for a leaf. */
    function height(id) {
      if (!has(id)) return 0;
      if (!heights.has(id)) heights.set(id, 1 + kids.get(id).reduce((m, c) => Math.max(m, height(c.id)), 0));
      return heights.get(id);
    }
    /** Putting id under newParent would make a loop: newParent is id itself or anywhere under it. */
    function wouldLoop(id, newParent) {
      for (let x = has(newParent) ? newParent : null; x !== null; x = parent.get(x)) if (x === id) return true;
      return false;
    }
    /** For each visible id this tree holds: its nearest visible ancestor, or null (section 5.2). */
    function lift(visible) {
      const vis = new Set((visible || []).filter(has)), out = {};
      for (const id of vis) { let x = parent.get(id); while (x !== null && !vis.has(x)) x = parent.get(x); out[id] = x; }
      return out;
    }
    return { has, item: id => has(id) ? byId.get(id) : null, children, liveChildren, parentOf, isTicked, ready, value, percent, nOfM,
      projectPercent, depth, height, wouldLoop, lift };
  }

  // ---------- meeting transcripts (docs/meetings-design.md 5.1 to 5.5): read and laid out the same way as the app's
  // Transcript.cs, same cases (shared/vectors/meeting-transcript.json). The page only reads; any member who may edit can
  // upload a file, so nothing in it is trusted. ----------
  const transcript = (function () {
    const FORMAT = 'masdaco-transcript-v1', MAX = { lines: 20000, speakers: 60, sections: 300, text: 2000, name: 80, title: 200 };
    const DAY_MS = 86400000, GAP = 2000;
    const ID = /^[A-Za-z0-9_-]{1,40}$/, LANG = /^[a-z]{2,3}$/, VERSION = /^[0-9A-Za-z._-]{0,20}$/;
    const refuse = code => { throw { refused: code }; };
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const get = (o, k) => own(o, k) ? o[k] : undefined;
    const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    const obj = v => isObj(v) ? v : refuse('shape');
    const list = v => Array.isArray(v) ? v : refuse('shape');
    const str = v => typeof v === 'string' ? v : refuse('shape');
    const whole = v => Number.isSafeInteger(v) ? v : refuse('shape');
    const flag = v => v === undefined ? false : typeof v === 'boolean' ? v : refuse('shape');
    const id = v => ID.test(str(v)) ? v : refuse('shape');
    /** A text cleaned like the server's one-line fields (Check.line); far too long is refused before it is even cleaned. */
    function text(v, max) {
      if (str(v).length > 4 * max + 1000) refuse('limits');
      const t = clean(v).replace(/ *[\t\n][\t\n ]*/g, ' ');
      return t.length <= max ? t : refuse('limits');
    }
    const member = v => v === undefined || v === null ? null : GUID.test(str(v)) ? v.toLowerCase() : refuse('shape');

    function read(text0, meetingId, duration) {
      let root;
      try { root = JSON.parse(text0); } catch { refuse('not_json'); }
      if (!isObj(root)) refuse('not_json');
      if (get(root, 'format') !== FORMAT) refuse('format');
      const m = get(root, 'meetingId');
      if (typeof m !== 'string' || !GUID.test(m) || m.toLowerCase() !== String(meetingId).toLowerCase()) refuse('meeting');
      const durationMs = whole(get(root, 'durationMs'));
      if (durationMs < 0 || durationMs > DAY_MS) refuse('shape');
      const lang = str(get(root, 'lang')), modelVersion = str(get(root, 'modelVersion'));
      if (!LANG.test(lang) || !VERSION.test(modelVersion)) refuse('shape');
      const sp = list(get(root, 'speakers')), se = list(get(root, 'sections')), li = list(get(root, 'lines'));
      if (sp.length > MAX.speakers || se.length > MAX.sections || li.length > MAX.lines) refuse('limits');
      if (!sp.length || !se.length) refuse('shape');
      const speakers = sp.map(s => {
        obj(s);
        const n = whole(get(s, 'n'));
        if (n < 1 || n > MAX.speakers) refuse('shape');
        const name = text(get(s, 'name'), MAX.name);
        if (!name) refuse('shape');
        return Object.freeze({ n, name, memberId: member(get(s, 'memberId')) });
      });
      const sections = se.map(s => { obj(s); return Object.freeze({ id: id(get(s, 'id')), atMs: whole(get(s, 'atMs')), title: text(get(s, 'title'), MAX.title) }); });
      const lines = li.map(l => {
        obj(l);
        const line = { id: id(get(l, 'id')), startMs: whole(get(l, 'startMs')), endMs: whole(get(l, 'endMs')), speaker: whole(get(l, 'speaker')) };
        line.text = text(get(l, 'text'), MAX.text);
        line.unsure = flag(get(l, 'unsure'));
        line.action = flag(get(l, 'action'));
        return Object.freeze(line);
      });
      let before = 0;
      for (const l of lines) {
        if (l.startMs < before || l.startMs > l.endMs || l.endMs > duration) refuse('times');
        before = l.startMs;
      }
      if (sections[0].atMs !== 0) refuse('times');
      for (let i = 1; i < sections.length; i++) if (sections[i].atMs <= sections[i - 1].atMs || sections[i].atMs > duration) refuse('times');
      const numbers = new Set(speakers.map(s => s.n));
      if (numbers.size !== speakers.length || new Set(lines.map(l => l.id)).size !== lines.length ||
          new Set(sections.map(s => s.id)).size !== sections.length || lines.some(l => !numbers.has(l.speaker))) refuse('ids');
      return Object.freeze({ format: FORMAT, meetingId: m.toLowerCase(), lang, modelVersion, durationMs,
        speakers: Object.freeze(speakers), sections: Object.freeze(sections), lines: Object.freeze(lines) });
    }

    /** { transcript } if the text is a good transcript of this meeting, else { error }: not_json, format, meeting, limits,
     *  shape, times or ids. Times are checked against the meeting's own length. Never throws. */
    function parse(text0, meetingId, duration) {
      if (typeof text0 !== 'string') return { error: 'not_json' };
      try { return { transcript: read(text0, meetingId, duration) }; }
      catch (e) { return { error: e && e.refused ? e.refused : 'not_json' }; }
    }

    /** Sections with their range (to the next section, the last to the meeting's end) and turns: a new turn at a new
     *  section, a new speaker, or a gap of 2 seconds or more after the line before ended. */
    function layout(t, duration) {
      const out = [];
      let at = 0;
      t.sections.forEach((s, i) => {
        const next = t.sections[i + 1], turns = [];
        let prev = null, run = null;
        while (at < t.lines.length && (!next || t.lines[at].startMs < next.atMs)) {
          const l = t.lines[at++];
          if (!prev || l.speaker !== prev.speaker || l.startMs - prev.endMs >= GAP) turns.push({ speaker: l.speaker, atMs: l.startMs, lines: run = [] });
          run.push(l);
          prev = l;
        }
        out.push({ id: s.id, title: s.title, fromMs: s.atMs, toMs: next ? next.atMs : duration, turns });
      });
      return out;
    }

    const parts = ms => { const s = Math.floor(Math.max(0, ms) / 1000); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]; };
    const two = n => String(n).padStart(2, '0');
    const digits = (s, lang) => lang === 'fa' ? s.replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]) : s;
    /** A turn's time: hh:mm:ss, hours always two digits. */
    const stamp = (ms, lang) => { const [h, m, s] = parts(ms); return digits(`${two(h)}:${two(m)}:${two(s)}`, lang); };
    /** A meeting's length: h:mm:ss. */
    const length = (ms, lang) => { const [h, m, s] = parts(ms); return digits(`${h}:${two(m)}:${two(s)}`, lang); };
    return Object.freeze({ FORMAT, parse, layout, stamp, length });
  })();

  return { create, memoryDb, clean, received, blobUrls, Stop, KINDS, Roles: R, yes, num, time, tehran, jalali, weekday, monthStart, monthGrid, DAY, health, tehranDay, siteTile,
    tree, compareItems, transcript };
})();
if (typeof module !== 'undefined') module.exports = Core;
