// The role book on the iPhone page: the same rules as the server's 40_Rules.js (docs/custom-roles-design.md sections 3.2
// and 4), so the page shows the buttons the server will allow. The server decides every right; the page only reads roles.
// The switch list is shared/roles.json: the tests read it from there, and build-app.js writes it into the line below.
const Roles = (function () {
  const SOURCE = {"listVersion":3,"roles":["Owner","FullAdmin","ProjectAdmin","SiteManager","Member"],"groups":["People","Projects","Tasks","SiteReports","ContactsAndMoney","PapersAndCompany","History","Meetings"],"switches":[{"name":"giveRoles","group":"People","scoped":false,"needs":[],"defaults":["FullAdmin"],"since":1},{"name":"invitePeople","group":"People","scoped":false,"needs":["giveRoles"],"defaults":["FullAdmin"],"since":1},{"name":"approveJoins","group":"People","scoped":false,"needs":["giveRoles","seeEmails"],"defaults":["FullAdmin"],"since":1},{"name":"deactivatePeople","group":"People","scoped":false,"needs":["giveRoles"],"defaults":["FullAdmin"],"since":1},{"name":"editRoles","group":"People","scoped":false,"needs":[],"defaults":["FullAdmin"],"since":1},{"name":"seeEmails","group":"People","scoped":false,"needs":[],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"seeAllProjects","group":"Projects","scoped":false,"needs":[],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"allProjects","group":"Projects","scoped":false,"needs":["seeAllProjects"],"defaults":["FullAdmin"],"since":1},{"name":"createProjects","group":"Projects","scoped":false,"needs":[],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"editProjects","group":"Projects","scoped":true,"needs":[],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"projectPeople","group":"Projects","scoped":true,"needs":[],"defaults":["FullAdmin"],"since":1},{"name":"deleteProjects","group":"Projects","scoped":false,"needs":[],"defaults":[],"since":1},{"name":"giveTasks","group":"Tasks","scoped":true,"needs":[],"defaults":["FullAdmin","ProjectAdmin","SiteManager"],"since":1},{"name":"giveTasksToPeers","group":"Tasks","scoped":true,"needs":["giveTasks"],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"reopenTasks","group":"Tasks","scoped":true,"needs":["giveTasks"],"defaults":["FullAdmin"],"since":1},{"name":"writeSiteReports","group":"SiteReports","scoped":true,"needs":[],"defaults":["FullAdmin","ProjectAdmin","SiteManager","Member"],"since":1},{"name":"runSiteReports","group":"SiteReports","scoped":true,"needs":["writeSiteReports"],"defaults":["FullAdmin","ProjectAdmin","SiteManager"],"since":1},{"name":"markReportsSeen","group":"SiteReports","scoped":true,"needs":[],"defaults":["FullAdmin","ProjectAdmin","SiteManager"],"since":1},{"name":"reviewOwnReports","group":"SiteReports","scoped":true,"needs":["markReportsSeen"],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"useContacts","group":"ContactsAndMoney","scoped":true,"needs":[],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"archiveContacts","group":"ContactsAndMoney","scoped":true,"needs":["useContacts"],"defaults":["FullAdmin"],"since":1},{"name":"recordPayments","group":"ContactsAndMoney","scoped":true,"needs":["useContacts"],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"manageMoney","group":"ContactsAndMoney","scoped":false,"needs":["recordPayments","allProjects"],"defaults":["FullAdmin"],"since":1},{"name":"addPapers","group":"PapersAndCompany","scoped":true,"needs":[],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"hidePapers","group":"PapersAndCompany","scoped":false,"needs":[],"defaults":[],"since":1},{"name":"editLetterhead","group":"PapersAndCompany","scoped":false,"needs":[],"defaults":[],"since":1},{"name":"seeHistory","group":"History","scoped":false,"needs":[],"defaults":["FullAdmin","ProjectAdmin"],"since":1},{"name":"shareMeetings","group":"Meetings","scoped":true,"needs":[],"defaults":["FullAdmin","ProjectAdmin","SiteManager","Member"],"since":2},{"name":"editMeetings","group":"Meetings","scoped":true,"needs":[],"defaults":["FullAdmin","ProjectAdmin","SiteManager"],"since":2},{"name":"approveMeetings","group":"Meetings","scoped":true,"needs":[],"defaults":["FullAdmin","ProjectAdmin"],"since":2}]};
  const { _about, ...LIST } = SOURCE;
  const LIST_VERSION = LIST.listVersion;
  const SWITCHES = LIST.switches;
  const NAMES = SWITCHES.map(s => s.name);
  const BUILT_IN = ['FullAdmin', 'ProjectAdmin', 'SiteManager', 'Member']; // the built-in roles that have a row and can be edited
  const GIVE_ORDER = ['Member', 'SiteManager', 'ProjectAdmin', 'FullAdmin']; // pickers: lowest first
  // Custom role keys are the row's own GUID, lower case.
  const CUSTOM_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
  const subset = (a, b) => a.every(x => b.indexOf(x) >= 0);
  const strictSubset = (a, b) => a.length < b.length && subset(a, b);
  const defaultsOf = (list, key, upTo) => list.switches.filter(s => s.defaults.indexOf(key) >= 0 && (upTo === undefined || s.since > upTo)).map(s => s.name);

  // A row's switches, or null when the row is bad (it then gets no switches: fails closed for that role only).
  // Unknown names are dropped; so is any switch newer than the list version the row was saved against.
  function rowPerms(r, list) {
    const lv = r.listVer;
    if (typeof lv !== 'number' || Math.floor(lv) !== lv || lv < 1 || lv > list.listVersion) return null;
    if (typeof r.perms !== 'string') return null;
    let arr;
    try { arr = JSON.parse(r.perms); } catch { return null; }
    if (!Array.isArray(arr) || arr.some(x => typeof x !== 'string')) return null;
    return list.switches.filter(s => s.since <= lv && arr.indexOf(s.name) >= 0).map(s => s.name);
  }

  // A custom row saved at an older list version keeps its place among the built-in roles: for each built-in role whose
  // defaults at the row's version it held, it gains that role's newer default switches (as the server's keepPlace_).
  function keepPlace(list, p, lv) {
    if (lv >= list.listVersion) return p;
    let gain = [];
    for (const k of BUILT_IN) {
      const had = list.switches.filter(s => s.since <= lv && s.defaults.indexOf(k) >= 0).map(s => s.name);
      if (subset(had, p)) gain = gain.concat(defaultsOf(list, k, lv));
    }
    return list.switches.map(s => s.name).filter(n => p.indexOf(n) >= 0 || gain.indexOf(n) >= 0);
  }

  const text = (r, k) => r && typeof r[k] === 'string' ? r[k] : '';
  function entryOf(key, perms, builtIn, r, conflict) {
    const fa = text(r, 'nameFa'), en = text(r, 'nameEn');
    return Object.freeze({
      key, perms: Object.freeze(perms.slice()), builtIn, conflict, nameFa: fa, nameEn: en, name: fa || en,
      ver: r && typeof r.ver === 'number' ? r.ver : 0, removed: !builtIn && !!r && r.removed === true,
    });
  }

  /** The role book: Roles rows in, each role's switches out (section 3.2). `list` is for tests of another list version. */
  function makeBook(rows, list = LIST) {
    const all = list.switches.map(s => s.name);
    const builtRows = Object.create(null), customRows = Object.create(null);
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r || typeof r !== 'object' || r.voided === true || typeof r.key !== 'string') continue;
      if (BUILT_IN.indexOf(r.key) >= 0) (builtRows[r.key] = builtRows[r.key] || []).push(r);
      else if (CUSTOM_KEY.test(r.key) && r.id === r.key) (customRows[r.key] = customRows[r.key] || []).push(r);
      // anything else (a row keyed Owner, a key that is not its own id, a hand-typed key) is ignored
    }
    const roles = Object.create(null);
    roles.Owner = entryOf('Owner', all, true, null, false);
    for (const key of BUILT_IN) {
      const rs = builtRows[key] || [];
      if (rs.length > 1) { roles[key] = entryOf(key, [], true, null, true); continue; }
      const r = rs[0];
      if (!r || r.followsDefaults === true) { roles[key] = entryOf(key, defaultsOf(list, key), true, r, false); continue; }
      let p = rowPerms(r, list);
      if (p) { const newer = defaultsOf(list, key, r.listVer), had = p; p = all.filter(n => had.indexOf(n) >= 0 || newer.indexOf(n) >= 0); }
      roles[key] = entryOf(key, p || [], true, r, false);
    }
    for (const key of Object.keys(customRows)) {
      // followsDefaults is for built-in rows only; on a custom row it marks a hand-edited row, so it fails closed
      const rs = customRows[key], bad = rs.length > 1 || rs[0].followsDefaults === true;
      const p = bad ? null : rowPerms(rs[0], list);
      roles[key] = entryOf(key, p ? keepPlace(list, p, rs[0].listVer) : [], false, rs[0], rs.length > 1);
    }
    return Object.freeze({ isRoleBook: true, listVersion: list.listVersion, list, roles: Object.freeze(roles) });
  }

  const DEFAULT_BOOK = makeBook([]);
  const defaultBook = () => DEFAULT_BOOK;

  /** The role's entry, or null for a key the book doesn't know. */
  const entry = (book, key) => own(book.roles, key) ? book.roles[key] : null;
  const perms = (book, key) => { const e = entry(book, key); return e ? e.perms.slice() : null; };

  /** The role holds the switch. A removed role holds nothing. */
  function has(book, key, name) {
    const e = entry(book, key);
    return !!e && !e.removed && typeof name === 'string' && e.perms.indexOf(name) >= 0;
  }

  /** The Owner is above every role; a key the book doesn't know fails closed both ways (section 4). */
  function atOrBelow(book, a, b) {
    if (b === 'Owner') return true;
    if (a === 'Owner') return false;
    const pa = perms(book, a), pb = perms(book, b);
    return !!pa && !!pb && subset(pa, pb);
  }
  function strictlyBelow(book, a, b) {
    if (a === 'Owner') return false;
    if (b === 'Owner') return true;
    const pa = perms(book, a), pb = perms(book, b);
    return !!pa && !!pb && strictSubset(pa, pb);
  }

  const live = (book, key) => { const e = entry(book, key); return !!e && !e.removed && key !== 'Owner'; };
  // The Full admin ceiling (section 4): for everyone but the Owner, a set must be strictly below his own and below Full admin's.
  function belowBoth(book, actor, set) {
    const mine = perms(book, actor), full = perms(book, 'FullAdmin');
    return !!mine && !!full && strictSubset(set, mine) && strictSubset(set, full);
  }

  function canGiveRole(book, actor, role) {
    if (!live(book, role)) return false;
    if (actor === 'Owner') return true;
    return has(book, actor, 'giveRoles') && belowBoth(book, actor, perms(book, role));
  }
  function canManagePerson(book, actor, target) {
    if (typeof target !== 'string') return false;
    if (actor === 'Owner') return target !== 'Owner';
    return has(book, actor, 'giveRoles') && strictlyBelow(book, target, actor);
  }
  const canChangeRole = (book, actor, current, next) => canManagePerson(book, actor, current) && canGiveRole(book, actor, next);

  function canSeeTask(book, viewer, people, on) {
    if (on) return true;
    if (viewer === 'Owner') return true;
    if (!entry(book, viewer)) return false;
    return people.every(r => atOrBelow(book, r, viewer));
  }

  // Who he may give tasks to: up to his own set with giveTasksToPeers, else no stronger than the Member role (cut to his own set).
  function taskLimit(book, actor) {
    const mine = perms(book, actor);
    if (!mine) return null;
    if (has(book, actor, 'giveTasksToPeers')) return mine;
    const member = perms(book, 'Member') || [];
    return mine.filter(x => member.indexOf(x) >= 0);
  }
  function withinLimit(book, limit, person) {
    const p = person === 'Owner' ? null : perms(book, person);
    return !!p && subset(p, limit);
  }
  function canAssign(book, actor, target, self) {
    if (self) return true;
    if (actor === 'Owner') return true;
    const limit = taskLimit(book, actor);
    return !!limit && withinLimit(book, limit, target);
  }
  function canChangeTask(book, actor, others) {
    if (actor === 'Owner') return true;
    const limit = taskLimit(book, actor);
    return !!limit && others.every(r => withinLimit(book, limit, r));
  }

  /** A perms list: null when fine, else 'bad_request' (shape) or 'missing_switch' (a "needs" not met). */
  function checkPerms(list) {
    if (!Array.isArray(list) || list.length > NAMES.length) return 'bad_request';
    for (let i = 0; i < list.length; i++) if (typeof list[i] !== 'string' || NAMES.indexOf(list[i]) < 0 || list.indexOf(list[i]) !== i) return 'bad_request';
    for (const n of list) for (const need of SWITCHES[NAMES.indexOf(n)].needs) if (list.indexOf(need) < 0) return 'missing_switch';
    return null;
  }

  /** Create (key null) or edit a role with these switches (section 4.1). The Owner role is never edited. */
  function canSaveRole(book, actor, key, newPerms) {
    if (!Array.isArray(newPerms)) return false;
    const next = NAMES.filter(n => newPerms.indexOf(n) >= 0);
    const creating = key === null || key === undefined;
    const e = creating ? null : entry(book, key);
    if (!creating && (!e || e.removed || key === 'Owner')) return false;
    if (actor === 'Owner') return true;
    if (!has(book, actor, 'editRoles') || key === 'FullAdmin') return false;
    if (e && !belowBoth(book, actor, e.perms)) return false;
    return belowBoth(book, actor, next) && (key !== 'Member' || memberReachOk(book, actor, next));
  }
  // The Member set is also the task reach of every role without giveTasksToPeers: a non-Owner moves it only where every
  // role whose reach would change is strictly below him and below Full admin (section 4.3).
  function memberReachOk(book, actor, next) {
    const cur = perms(book, 'Member') || [];
    const moved = NAMES.filter(n => (cur.indexOf(n) >= 0) !== (next.indexOf(n) >= 0));
    if (moved.length === 0) return true;
    return Object.keys(book.roles).every(k => {
      const e = book.roles[k];
      if (k === 'Owner' || e.removed || has(book, k, 'giveTasksToPeers')) return true;
      if (!moved.some(n => e.perms.indexOf(n) >= 0)) return true;
      return belowBoth(book, actor, e.perms);
    });
  }
  function canResetRole(book, actor, key) {
    if (BUILT_IN.indexOf(key) < 0) return false;
    if (actor === 'Owner') return true;
    if (!has(book, actor, 'editRoles') || key === 'FullAdmin') return false;
    const next = defaultsOf(book.list || LIST, key); // the defaults of the list the book was made with
    return belowBoth(book, actor, perms(book, key)) && belowBoth(book, actor, next) && (key !== 'Member' || memberReachOk(book, actor, next));
  }
  function canDeleteRole(book, actor, key) {
    const e = entry(book, key);
    if (!e || e.builtIn || e.removed) return false;
    if (actor === 'Owner') return true;
    return has(book, actor, 'editRoles') && belowBoth(book, actor, e.perms);
  }

  /** The roles he may give: built-ins lowest first, then live custom roles by name (code-unit order), then key. */
  function givableRoles(book, actor) {
    const custom = Object.keys(book.roles).filter(k => !book.roles[k].builtIn && !book.roles[k].removed);
    custom.sort((a, b) => { const x = book.roles[a].name, y = book.roles[b].name; return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0; });
    return GIVE_ORDER.concat(custom).filter(k => canGiveRole(book, actor, k));
  }

  // The five built-in roles in order, for the shared vectors only: no right is decided by it. A role the page doesn't know is 0.
  const RANK = { Owner: 4, FullAdmin: 3, ProjectAdmin: 2, SiteManager: 1, Member: 0 };
  const rank = role => own(RANK, role) ? RANK[role] : 0;

  return {
    LIST, LIST_VERSION, SWITCHES, NAMES, makeBook, defaultBook, entry, perms, has, atOrBelow, strictlyBelow,
    canGiveRole, canManagePerson, canChangeRole, canSeeTask, canAssign, canChangeTask, checkPerms,
    canSaveRole, canResetRole, canDeleteRole, givableRoles, rank,
  };
})();
if (typeof module !== 'undefined') module.exports = Roles;
