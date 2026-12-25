// The iPhone app's screens. Everything people typed is put on the page as text, never as code.
(async function () {
  if (window.top !== window.self) return; // never inside somebody else's page
  const CFG = window.MASDACO, C = Core, root = document.getElementById('app');
  const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

  // ---------- what the phone keeps ----------
  const opened = new Promise((ok, no) => {
    const o = indexedDB.open('masdaco-app', 1);
    o.onupgradeneeded = () => { o.result.createObjectStore('kv'); o.result.createObjectStore('rows'); };
    o.onsuccess = () => ok(o.result); o.onerror = () => no(o.error);
  });
  opened.catch(() => {}); // said in words at the start, below
  const tx = async (stores, mode, act) => {
    const d = await opened;
    return new Promise((ok, no) => { const t = d.transaction(stores, mode), r = act(t); t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error); });
  };
  const db = {
    get: k => tx('kv', 'readonly', t => t.objectStore('kv').get(k)),
    set: (k, v) => tx('kv', 'readwrite', t => { t.objectStore('kv').put(v, k); }),
    rows: () => tx('rows', 'readonly', t => t.objectStore('rows').getAll()),
    commit: (puts, drops, values) => tx(['kv', 'rows'], 'readwrite', t => {
      const r = t.objectStore('rows'), k = t.objectStore('kv');
      drops.forEach(([table, id]) => r.delete(table + '/' + id));
      puts.forEach(([table, row]) => r.put({ table, row }, table + '/' + row.id));
      Object.entries(values).forEach(([key, v]) => k.put(v, key));
    }),
    wipe: keep => tx(['kv', 'rows'], 'readwrite', t => {
      t.objectStore('rows').clear();
      const k = t.objectStore('kv'), all = k.getAllKeys();
      all.onsuccess = () => all.result.forEach(x => keep.includes(x) || k.delete(x));
    }),
  };
  // Plain text, so the browser doesn't first ask for a permission Google can't answer.
  async function send(env) {
    const stop = new AbortController(), big = ['uploadPaper', 'downloadFile', 'postVoice', 'downloadVoice'].includes(env.action);
    const timer = setTimeout(() => stop.abort(), big ? 300000 : 45000);
    try {
      const r = await fetch(CFG.serverUrl, { method: 'POST', body: JSON.stringify(env), headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        credentials: 'omit', redirect: 'follow', referrerPolicy: 'no-referrer', cache: 'no-store', signal: stop.signal });
      return await r.json();
    } catch { throw new C.Stop('offline'); } finally { clearTimeout(timer); }
  }
  const lockTab = (name, fn) => navigator.locks ? navigator.locks.request(name, fn) : fn();

  // ---------- words ----------
  let lang = 'fa';
  const T = (fa, en) => lang === 'fa' ? fa : en;
  const digits = s => lang === 'fa' ? String(s).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]) : String(s);
  const MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
  const MONTHS_EN = ['Farvardin', 'Ordibehesht', 'Khordad', 'Tir', 'Mordad', 'Shahrivar', 'Mehr', 'Aban', 'Azar', 'Dey', 'Bahman', 'Esfand'];
  const DAYS = [['شنبه', 'Sat'], ['یکشنبه', 'Sun'], ['دوشنبه', 'Mon'], ['سه‌شنبه', 'Tue'], ['چهارشنبه', 'Wed'], ['پنجشنبه', 'Thu'], ['جمعه', 'Fri']];
  const month = j => T(MONTHS, MONTHS_EN)[j.m - 1];
  const dayText = day => { const j = C.jalali(day); return `${T(...DAYS[C.weekday(day)])} ${digits(j.d)} ${month(j)}`; };
  const clock = t => digits(String(t.hour).padStart(2, '0') + ':' + String(t.minute).padStart(2, '0'));
  const when = iso => { if (!iso || !Date.parse(iso)) return ''; const t = C.tehran(Date.parse(iso)); return `${dayText(t.day)}، ${clock(t)}`; };
  const dayOf = iso => Date.parse(iso) ? C.tehran(Date.parse(iso)).day : 0;
  const STATUS = { Assigned: ['واگذار شده', 'Assigned'], Seen: ['دیده شد', 'Seen'], Started: ['شروع شده', 'Started'], Done: ['انجام شد', 'Done'],
    OthersDone: ['دیگری انجام داد', 'Others are done'], Overdue: ['دیر شده', 'Late'] };
  const STEP = { Seen: ['دیدم', 'I’ve seen it'], Started: ['شروع کردم', 'I’ve started'], Done: ['انجام شد', 'It’s done'] };
  const ERRORS = {
    offline: ['اینترنت یا سرور پاسخ نداد. دوباره امتحان کنید.', 'No answer from the internet or the server. Try again.'],
    not_invited: ['این Gmail عضو شرکت نیست.', 'This Gmail is not a member of the company.'],
    deactivated: ['دسترسی شما قطع شده است.', 'Your access is turned off.'],
    device_in_use: ['همکار دیگری با این گوشی وارد شده است؛ اول او خارج شود.', 'Someone else is signed in on this phone; they must sign out first.'],
    rate_limited: ['کمی صبر کنید و دوباره بزنید.', 'Please wait a little and try again.'],
    busy: ['سرور مشغول است. دوباره بزنید.', 'The server is busy. Try again.'],
    waiting: ['این گوشی هنوز برای پیام‌های رمزگذاری‌شده تأیید نشده است.', 'This phone isn’t approved for encrypted messages yet.'],
    voice_needs_locks: ['پیام صوتی بعد از روشن شدن رمزگذاری کار می‌کند.', 'Voice messages work once encryption is on.'],
    too_late: ['زمان تغییر این پیام گذشته است (یک ساعت).', 'It’s too late to change this message (one hour).'],
    too_large: ['فایل بزرگ‌تر از حد مجاز است.', 'The file is larger than allowed.'],
    call_unavailable: ['گوگل الان تماس نساخت. کمی بعد دوباره امتحان کنید.', 'Google didn’t make a call just now. Try again in a moment.'],
    project_archived: ['این پروژه بایگانی شده است.', 'This project is archived.'],
    conversation_closed: ['این فرد دیگر در شرکت نیست؛ پیام فرستاده نشد.', 'This person has left; the message wasn’t sent.'],
    forbidden: ['اجازه این کار را ندارید.', 'You’re not allowed to do that.'],
    not_found: ['پیدا نشد؛ شاید تغییر کرده باشد.', 'Not found; it may have changed.'],
    not_on_project: ['شما روی این پروژه نیستید.', 'You’re not on this project.'],
    wrong_step: ['وضعیت شما جای دیگری تغییر کرده است.', 'Your status changed elsewhere.'],
    task_cancelled: ['این کار لغو شده است.', 'This task was cancelled.'],
    not_assignee: ['این کار دیگر با شما نیست.', 'You’re no longer on this task.'],
    too_many: ['تعداد یادداشت‌ها به سقف رسیده است (۳۰۰).', 'You have reached the limit of 300 notes.'],
    mic: ['میکروفون باز نشد. اجازه آن را در تنظیمات آیفون ببینید.', 'The microphone didn’t open. Check its permission in the iPhone’s settings.'],
    damaged: ['فایل سالم نرسید. دوباره امتحان کنید.', 'The file arrived damaged. Try again.'],
    google: ['ورود گوگل کامل نشد. دوباره امتحان کنید.', 'The Google sign-in didn’t finish. Try again.'],
    wrong_audience: ['سرور هنوز برای آیفون آماده نشده است. به مدیر خبر دهید.', 'The server isn’t ready for iPhones yet. Tell the manager.'],
  };
  const explain = e => T(...(e && Object.hasOwn(ERRORS, e.code) ? ERRORS[e.code] : ['نشد. دوباره امتحان کنید.', 'That didn’t work. Try again.']));

  // ---------- small helpers ----------
  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) if (v !== undefined && v !== null) { if (k.startsWith('aria-') || k === 'role') e.setAttribute(k, v); else e[k] = v; }
    e.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
    return e;
  }
  const ICONS = {
    calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', tasks: 'M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2', chat: 'M4 5h16v11H9l-5 4z',
    people: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c1-4 4-6 8-6s7 2 8 6', more: 'M5 7h14M5 12h14M5 17h14',
  };
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICONS[name]); s.append(p);
    return s;
  }
  const button = (text, act, cls, props) => el('button', { type: 'button', className: cls || '', textContent: text, onclick: act, ...props });
  const tag = c => el('span', { className: 'tag ' + c, textContent: T(...STATUS[c]) });
  const empty = (fa, en) => el('p', { className: 'small center', textContent: T(fa, en) });
  const card = (act, ...kids) => el('button', { type: 'button', className: 'card', onclick: act }, kids);

  let notice = null, working = 0;
  const say = (text, bad) => { notice = { text, bad }; drawBars(); };
  /** Runs one press: the button rests meanwhile, and a problem is said in words. */
  async function press(btn, act) {
    if (btn) btn.disabled = true;
    notice = null; working++; drawBars();
    try { return await act(); }
    catch (e) { notice = { text: explain(e), bad: true }; return undefined; }
    finally { working--; if (btn) btn.disabled = false; draw(); }
  }

  // ---------- moving around (the iPhone's swipe back works too) ----------
  const TABS = ['calendar', 'tasks', 'chat', 'people', 'more'];
  let stack = [{ name: 'calendar' }], selected = null, offline = false, ready = null;
  const view = () => stack[stack.length - 1];
  const go = v => { stack.push(v); history.pushState({ depth: stack.length }, ''); notice = null; draw(true); };
  const back = () => history.back();
  addEventListener('popstate', e => {
    const d = Math.max(1, (e.state && e.state.depth) || 1);
    if (d < stack.length) { stack.length = d; stopAll(); draw(true); }
  });
  const tab = name => { const n = stack.length - 1; stopAll(); stack = [{ name }]; if (n) history.go(-n); notice = null; draw(true); };

  const app = C.create({ db, send, lockTab });
  let seen = new Map();
  try { seen = new Map(Object.entries(JSON.parse(localStorage.getItem('masdaco-read') || '{}'))); } catch { /* start again */ }
  const isNew = ch => app.newestIn(ch) > (seen.get(ch) || 0);
  const markRead = ch => {
    const n = app.newestIn(ch);
    if (n > (seen.get(ch) || 0)) { seen.set(ch, n); localStorage.setItem('masdaco-read', JSON.stringify(Object.fromEntries(seen))); }
  };
  const myId = () => app.me().id;
  const mineOn = t => t.people.find(a => a.memberId === myId());
  const threads = () => ['company', ...app.projects().map(p => 'project:' + p.id), ...app.people().filter(m => m.id !== myId()).map(m => app.direct(m.id))];
  const nameOf = id => { const m = app.person(id); return m ? m.displayName : '—'; };
  function title(ch) {
    if (ch === 'company') return T('همه شرکت', 'The whole company');
    if (ch.startsWith('project:')) { const p = app.project(ch.slice(8)); return p ? p.name : '—'; }
    if (ch.startsWith('task:')) { const t = app.tasks().find(x => x.id === ch.slice(5)); return t ? t.title : T('گفتگوی کار', 'Task comments'); }
    return nameOf(ch.slice(3).split(':').find(x => x !== myId()));
  }

  // ---------- the frame ----------
  let body = null, bars = null, foot = null, footFor = '', drawn = '';
  function drawBars() {
    if (!bars) return;
    bars.replaceChildren(...[
      ready && el('div', { className: 'bar' }, el('span', { textContent: T('نسخه تازه آماده است.', 'A new version is ready.') }), button(T('به‌روز کن', 'Update'), () => ready.postMessage('use-now'), 'quiet')),
      app.alarm && el('div', { className: 'bar bad', textContent: T('تاریخچه سرور تغییر کرده است. به مدیر خبر دهید.', 'The server’s history was changed. Tell the manager.') }),
      offline && el('div', { className: 'bar', textContent: T('بدون اتصال؛ آخرین اطلاعات ذخیره‌شده را می‌بینید.', 'Offline; showing the last saved information.') }),
      working > 0 && el('div', { className: 'bar', role: 'status', textContent: T('لطفاً صبر کنید…', 'Please wait…') }),
      notice && el('div', { className: 'bar' + (notice.bad ? ' bad' : ''), role: 'alert', textContent: notice.text }),
    ].filter(Boolean));
  }
  function draw(fresh) {
    const me = app.me(), v = view(), screen = me ? SCREENS[v.name] : signInScreen;
    lang = me ? (me.language === 'en' ? 'en' : 'fa') : localStorage.getItem('masdaco-lang') || 'fa';
    document.documentElement.lang = lang; document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';
    const name = (me ? [v.name, v.id, v.channel].join('|') : 'signin') + '|' + lang;
    if (!fresh && drawn === name && screen.still) return drawBars(); // a form being filled in is left alone
    const s = screen(v), same = drawn === name, at = body ? body.scrollTop : 0, low = !body || body.scrollHeight - body.scrollTop - body.clientHeight < 80;
    drawn = name;
    bars = el('div'); body = el('main', { className: 'body' }, s.body);
    const keepFoot = same && s.foot && footFor === name && foot && foot.isConnected;
    if (!keepFoot) { foot = s.foot ? s.foot() : me && stack.length === 1 ? tabs(v.name) : null; footFor = s.foot ? name : ''; }
    const top = me && el('header', { className: 'top' }, stack.length > 1 ? button(T('→', '←'), back, '', { 'aria-label': T('بازگشت', 'Back') }) : null, el('h1', { textContent: s.title }), s.action);
    // The message box stays in the page while messages arrive, so the keyboard doesn't close.
    if (keepFoot) { [...root.children].forEach(c => c === foot || c.remove()); foot.before(...[top, bars, body].filter(Boolean)); }
    else root.replaceChildren(...[top, bars, body, foot].filter(Boolean));
    drawBars();
    body.scrollTop = s.bottom && (!same || low) ? body.scrollHeight : same ? at : 0;
  }
  function tabs(now) {
    const names = { calendar: ['تقویم', 'Calendar'], tasks: ['کارهای من', 'My tasks'], chat: ['پیام‌ها', 'Messages'], people: ['طرف‌حساب‌ها', 'Contacts'], more: ['بیشتر', 'More'] };
    return el('nav', { className: 'tabs' }, TABS.filter(t => t !== 'people' || C.isAdmin(app.me().role)).map(t =>
      el('button', { type: 'button', onclick: () => tab(t), 'aria-current': t === now ? 'page' : null }, icon(t), T(...names[t]),
        t === 'chat' && threads().some(isNew) ? el('span', { className: 'dot', role: 'img', 'aria-label': T('پیام تازه', 'New message') }) : null)));
  }

  // ---------- screens ----------
  function taskCard(t) {
    const p = app.project(t.projectId);
    return card(() => go({ name: 'task', id: t.id }), el('div', { className: 'row' }, el('h2', { textContent: t.title }), tag(app.color(t, mineOn(t)))),
      el('p', { className: 'small', textContent: `${p ? p.name : ''} · ${T('تا', 'until')} ${when(t.deadlineUtc)}` }));
  }
  function stepButton(t) {
    const next = app.nextStep(t, mineOn(t));
    return next && button(T(...STEP[next[1]]), e => press(e.currentTarget, () => app.call(next[0], { taskId: t.id })));
  }
  const gonePage = () => ({ title: '', body: [empty('پیدا نشد؛ شاید تغییر کرده باشد.', 'Not found; it may have changed.')] });
  const CATEGORIES = [['photo', 'عکس', 'Photo'], ['delivery', 'رسید تحویل', 'Delivery note'], ['permit', 'مجوز', 'Permit'], ['letter', 'نامه', 'Letter'], ['drawing', 'نقشه', 'Drawing'], ['other', 'دیگر', 'Other']];
  const categoryText = c => { const x = CATEGORIES.find(k => k[0] === c) || CATEGORIES[5]; return T(x[1], x[2]); };
  const KIND = { client: ['کارفرما', 'Client'], supplier: ['فروشنده', 'Supplier'], subcontractor: ['پیمانکار جزء', 'Subcontractor'], consultant: ['مشاور و مسئول', 'Consultant & official'],
    call: ['تماس', 'Call'], meeting: ['جلسه', 'Meeting'], visit: ['بازدید', 'Visit'], note: ['یادداشت', 'Note'] };
  const kindText = k => Object.hasOwn(KIND, k) ? T(...KIND[k]) : '';

  const SCREENS = {
    calendar() {
      const today = C.tehran(app.now()).day; selected ??= today;
      const byDay = new Map();
      for (const t of app.tasks()) { const d = dayOf(t.deadlineUtc); byDay.set(d, [...(byDay.get(d) || []), t]); }
      const on = d => byDay.get(d) || [], j = C.jalali(selected), first = C.monthStart(selected), list = on(selected);
      const running = app.projects().filter(p => p.startUtc || p.endUtc).filter(p => dayOf(p.startUtc || p.endUtc) <= selected && dayOf(p.endUtc || p.startUtc) >= selected);
      const move = d => { selected = d; draw(); };
      return {
        title: T('تقویم', 'Calendar'), action: button(T('امروز', 'Today'), () => move(today)),
        body: [
          el('div', { className: 'nav' }, button(T('→ ماه پیش', '← Before'), () => move(C.monthStart(first - 1)), 'quiet'), el('h2', { textContent: `${month(j)} ${digits(j.y)}` }),
            button(T('ماه بعد ←', 'Next →'), () => move(C.monthStart(first + 32)), 'quiet')),
          el('div', { className: 'grid' }, DAYS.map(d => el('span', { textContent: lang === 'fa' ? d[0][0] : d[1], 'aria-hidden': 'true' })),
            C.monthGrid(selected).map(({ day, inMonth }) => {
              const ts = on(day);
              return el('button', { type: 'button', className: (inMonth ? '' : 'out') + (day === today ? ' today' : ''), 'aria-pressed': String(day === selected),
                'aria-label': dayText(day) + (ts.length ? `، ${digits(ts.length)} ${T('کار', 'tasks')}` : ''), onclick: () => move(day) },
              digits(C.jalali(day).d), el('span', { className: 'marks' }, ts.slice(0, 4).map(t => el('i', { className: app.color(t, mineOn(t)) }))));
            })),
          el('h2', { textContent: dayText(selected) }),
          running.length ? el('p', { className: 'small', textContent: T('پروژه‌های جاری: ', 'Running projects: ') + running.map(p => p.name).join('، ') }) : null, el('p'),
          ...(list.length ? list.map(taskCard) : [app.synced ? empty('کاری با مهلت این روز نیست.', 'No task is due on this day.') : empty('در حال دریافت…', 'Loading…')]),
        ],
      };
    },
    tasks(v) {
      const mine = app.tasks().filter(mineOn), done = t => mineOn(t).status === 'Done', list = mine.filter(t => v.done || !done(t));
      return { title: T('کارهای من', 'My tasks'), body: [
        ...(list.length ? list.map(taskCard) : [empty('الان کاری ندارید.', 'You have no tasks right now.')]),
        mine.some(done) ? button(v.done ? T('انجام‌شده‌ها را پنهان کن', 'Hide finished ones') : T('انجام‌شده‌ها را نشان بده', 'Show finished ones'), () => { v.done = !v.done; draw(); }, 'quiet') : null] };
    },
    task(v) {
      const t = app.tasks().find(x => x.id === v.id);
      if (!t) return gonePage();
      const p = app.project(t.projectId), ch = 'task:' + t.id;
      return { title: p ? p.name : T('کار', 'Task'), body: [
        el('div', { className: 'card' }, el('h2', { textContent: t.title }), t.description ? el('p', { textContent: t.description }) : null,
          el('p', { className: 'small', textContent: `${T('شروع', 'Start')}: ${when(t.startUtc)}\n${T('مهلت', 'Deadline')}: ${when(t.deadlineUtc)}` }), stepButton(t)),
        el('div', { className: 'card' }, el('h2', { textContent: T('افراد', 'People') }), t.people.map(a => el('p', { className: 'row' }, el('span', { textContent: nameOf(a.memberId) }), tag(app.color(t, a))))),
        button(`${T('گفتگو', 'Comments')} (${digits(app.messages(ch).length)})`, () => go({ name: 'thread', channel: ch }), 'quiet')] };
    },
    chat() {
      const line = ch => {
        const ms = app.messages(ch), last = ms[ms.length - 1];
        return card(() => go({ name: 'thread', channel: ch }), el('div', { className: 'row' }, el('h2', { textContent: title(ch) }), isNew(ch) ? el('span', { className: 'new', role: 'img', 'aria-label': T('تازه', 'New') }) : null),
          last ? el('p', { className: 'small', textContent: `${nameOf(last.authorId)}: ${brief(last)}` }) : null);
      };
      const all = threads();
      return { title: T('پیام‌ها', 'Messages'), body: [line('company'), el('h2', { textContent: T('پروژه‌ها', 'Projects') }), ...all.filter(c => c.startsWith('project:')).map(line),
        el('h2', { textContent: T('همکاران', 'Colleagues') }), ...all.filter(c => c.startsWith('dm:')).map(line)] };
    },
    thread(v) {
      const ch = v.channel; markRead(ch);
      let day = 0;
      const items = app.messages(ch).flatMap(m => { const d = dayOf(m.createdAt), head = d !== day; day = d; return [head ? el('div', { className: 'day', textContent: dayText(d) }) : null, bubble(m)]; });
      return { title: title(ch), bottom: true, foot: () => writer(ch), body: items.length ? items : [empty('هنوز پیامی نیست.', 'No messages yet.')],
        action: button(T('تماس', 'Call'), e => {
          if (confirm(T('تماس تصویری با Google Meet شروع شود؟ لینک به همه این گفتگو می‌رسد.', 'Start a Google Meet video call? Everyone in this conversation gets the link.')))
            press(e.currentTarget, () => app.call('startCall', { channel: ch, kind: 'video', clientId: app.uuid() }));
        }) };
    },
    people() {
      const cs = app.contacts();
      return { title: T('طرف‌حساب‌ها', 'Contacts'), body: cs.length ? cs.map(c => card(() => go({ name: 'contact', id: c.id }), el('h2', { textContent: c.name }),
        el('p', { className: 'small', textContent: [kindText(c.kind), c.company].filter(Boolean).join(' · ') }))) : [empty('طرف‌حسابی نیست.', 'No contacts.')] };
    },
    contact(v) {
      const c = app.contact(v.id);
      if (!c) return gonePage();
      const phones = String(c.phones || '').split(/[,،;\n]+/).map(s => s.trim()).filter(Boolean);
      return { title: c.name, body: [
        el('div', { className: 'card' }, el('h2', { textContent: c.name }), c.company ? el('p', { textContent: c.company }) : null,
          phones.map(n => { const tel = n.replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[^\d+]/g, ''); return el('p', {}, tel ? el('a', { className: 'go ltr', href: 'tel:' + tel, textContent: n }) : n); }),
          c.email ? el('p', {}, el('span', { className: 'ltr', textContent: c.email })) : null, c.postal ? el('p', { textContent: c.postal }) : null, c.notes ? el('p', { className: 'small', textContent: c.notes }) : null),
        ...app.activities(c.id).map(a => el('div', { className: 'card' }, el('p', { className: 'small', textContent: [kindText(a.kind), when(a.at), nameOf(a.createdBy)].join(' · ') }), el('p', { textContent: a.text || '' }),
          a.followUpAt && !C.yes(a.followUpDone) ? el('p', { className: 'bad', textContent: T('پیگیری: ', 'Follow up: ') + when(a.followUpAt) }) : null))] };
    },
    more() {
      const owner = app.me().role === 'Owner';
      const lock = { off: ['رمزگذاری پیام‌ها هنوز روشن نشده است.', 'Message encryption isn’t on yet.'],
        ready: ['پیام‌ها رمزگذاری می‌شوند و این گوشی تأیید شده است.', 'Messages are encrypted and this phone is approved.'],
        waiting: owner ? ['این گوشی منتظر تأیید شماست. در برنامه اندروید یا ویندوز خودتان، تنظیمات، «پیام‌های رمزگذاری‌شده»، این کد را مقایسه و تأیید کنید. کلمه‌های رمز را هرگز در این صفحه ننویسید.',
          'This phone is waiting for you. In your own Android or Windows app: Settings, Encrypted messages; compare this code and approve. Never type the key words on this page.']
          : ['این گوشی منتظر تأیید خودکار از برنامه مدیر است؛ معمولاً چند دقیقه.', 'This phone is waiting for the manager’s app to approve it by itself; usually a few minutes.'] }[app.lockState()];
      const code = el('span', { className: 'ltr' }); app.myCode().then(c => { code.textContent = c; });
      const open = (name, fa, en) => card(() => go({ name }), el('h2', { textContent: T(fa, en) }));
      return { title: T('بیشتر', 'More'), body: [open('projects', 'پروژه‌ها و اسناد', 'Projects and papers'), open('notes', 'یادداشت‌های خصوصی', 'Private notes'),
        el('div', { className: 'card' }, el('h2', { textContent: T('رمزگذاری', 'Encryption') }), el('p', { textContent: T(...lock) }), el('p', { className: 'small' }, T('کد این گوشی: ', 'This phone’s code: '), code)),
        el('div', { className: 'card' }, el('h2', { textContent: app.me().displayName }), el('p', { className: 'small' }, T('نسخه آیفون ', 'iPhone version '), el('span', { className: 'ltr', textContent: CFG.version })),
          button(lang === 'fa' ? 'English' : 'فارسی', e => press(e.currentTarget, () => app.call('setMyLanguage', { lang: lang === 'fa' ? 'en' : 'fa' })), 'quiet'), ' ',
          button(T('خروج', 'Sign out'), e => {
            if (confirm(T('از حساب خارج می‌شوید و اطلاعات شرکت از این گوشی پاک می‌شود. ادامه؟', 'You will be signed out and the company’s data is removed from this phone. Continue?'))) press(e.currentTarget, () => app.signOut());
          }, 'quiet red')),
        el('p', { className: 'small', textContent: T('مدیریت، مالی، سندها و اکسل در برنامه اندروید و ویندوز هستند.', 'Managing, money, documents and Excel are in the Android and Windows apps.') })] };
    },
    projects: () => ({ title: T('پروژه‌ها', 'Projects'), body: app.projects().length ? app.projects().map(p => card(() => go({ name: 'project', id: p.id }), el('h2', { textContent: p.name }),
      p.endUtc ? el('p', { className: 'small', textContent: T('پایان: ', 'End: ') + when(p.endUtc) }) : null)) : [empty('پروژه‌ای نیست.', 'No projects.')] }),
    project(v) {
      const p = app.project(v.id);
      if (!p) return gonePage();
      const fs = app.papers(p.id), ts = app.tasks().filter(t => t.projectId === p.id);
      return { title: p.name, body: [button(T('گفتگوی پروژه', 'Project chat'), () => go({ name: 'thread', channel: 'project:' + p.id }), 'quiet'), el('p'),
        el('h2', { textContent: T('کارها', 'Tasks') }), ...(ts.length ? ts.map(taskCard) : [empty('کاری نیست.', 'No tasks.')]),
        el('h2', { textContent: T('اسناد', 'Papers') }), app.mayAddPaper(p.id) ? photoPick(p.id) : null, el('p'),
        ...(fs.length ? fs.map(f => card(() => go({ name: 'paper', id: f.id, project: p.id }), el('h2', { textContent: f.title || f.name }),
          el('p', { className: 'small', textContent: [categoryText(f.category), nameOf(f.createdBy), when(f.createdAt)].join(' · ') }))) : [empty('سندی نیست.', 'No papers.')])] };
    },
    paper(v) {
      const f = app.papers(v.project).find(x => x.id === v.id);
      if (!f) return gonePage();
      const mime = String(f.mime || ''), fetchIt = () => press(null, async () => {
        const b = await app.openFile(f);
        if (view() !== v) return;
        v.blob = new Blob([b], { type: mime }); v.url = keepUrl(v.blob);
      });
      if (!v.asked) { v.asked = true; setTimeout(fetchIt); }
      const file = v.blob && new File([v.blob], f.name, { type: mime }), share = file && navigator.canShare && navigator.canShare({ files: [file] });
      return { title: f.title || f.name, body: [el('p', { className: 'small' }, el('span', { className: 'ltr', textContent: f.name })),
        !v.blob ? button(T('گرفتن فایل', 'Fetch the file'), fetchIt, 'quiet', { disabled: working > 0 }) : mime.startsWith('image/') ? el('img', { className: 'full', src: v.url, alt: f.title || '' })
          : mime.startsWith('video/') ? el('video', { src: v.url, controls: true, playsInline: true }) : null,
        share ? button(T('باز کردن یا ذخیره', 'Open or save'), () => navigator.share({ files: [file] }).catch(() => {})) : file ? el('a', { className: 'go', href: v.url, download: f.name, textContent: T('ذخیره', 'Save') }) : null] };
    },
    photo: form(v => {
      const name = el('input', { type: 'text', maxLength: 120 }), id = app.uuid(), cat = el('select', {}, CATEGORIES.map(([k, fa, en]) => el('option', { value: k, textContent: T(fa, en) })));
      return { title: T('سند تازه', 'New paper'), body: [el('img', { className: 'full', src: v.url, alt: T('عکس سند', 'Photo of the paper') }), el('label', {}, T('نام سند', 'Name of the paper'), name), el('label', {}, T('نوع', 'Kind'), cat),
        button(T('فرستادن', 'Send'), e => {
          const text = name.value.trim(); if (!text) return say(T('یک نام بنویسید.', 'Write a name.'), true);
          press(e.currentTarget, async () => { await app.uploadPhoto(v.id, text, cat.value, v.bytes, id); if (view() === v) back(); });
        })] };
    }),
    notes: () => ({ title: T('یادداشت‌ها', 'Notes'), action: button(T('+ تازه', '+ New'), () => go({ name: 'note' })), body: [
      el('p', { className: 'small', textContent: T('در برنامه فقط خودتان این‌ها را می‌بینید.', 'In the app, only you see these.') }), el('p'),
      ...(app.notes().length ? app.notes().map(n => card(() => app.textOf(n).locked || go({ name: 'note', id: n.id }), el('p', { textContent: app.textOf(n).text.slice(0, 160) }), el('p', { className: 'small', textContent: when(n.updatedAt) })))
        : [empty('یادداشتی نیست.', 'No notes.')])] }),
    note: form(v => {
      const old = v.id && app.notes().find(n => n.id === v.id), id = app.uuid();
      const box = el('textarea', { rows: 12, maxLength: 4000, value: old ? app.textOf(old).text : '', 'aria-label': T('متن یادداشت', 'The note') });
      return { title: T('یادداشت', 'Note'), body: [box,
        button(T('ذخیره', 'Save'), e => { const text = box.value.trim(); if (text) press(e.currentTarget, async () => { await app.saveNote(v.id, text, id); if (view() === v) back(); }); }), ' ',
        old ? button(T('حذف', 'Delete'), e => { if (confirm(T('این یادداشت پاک شود؟', 'Delete this note?'))) press(e.currentTarget, async () => { await app.call('deleteNote', { noteId: v.id }); if (view() === v) back(); }); }, 'quiet red') : null] };
    }),
  };
  /** A screen being filled in: news from the server doesn't redraw it. */
  function form(screen) { screen.still = true; return screen; }

  // ---------- messages ----------
  function brief(m) {
    if (C.yes(m.deleted)) return T('پیام پاک شد', 'Message deleted');
    if (m.call) return T('تماس', 'Call');
    if (C.num(m.voice)) return T('پیام صوتی', 'Voice message');
    if (m.media === 'photo') return T('عکس', 'Picture');
    if (m.media === 'video') return T('فیلم', 'Video');
    const w = app.textOf(m);
    return w.locked ? T('🔒 پیام رمزگذاری‌شده', '🔒 Encrypted message') : w.text.slice(0, 90);
  }
  const blobs = C.blobUrls(b => URL.createObjectURL(b), u => URL.revokeObjectURL(u)), keepUrl = blobs.forScreen;
  function bubble(m) {
    const mine = m.authorId === myId(), gone = C.yes(m.deleted), w = app.textOf(m), link = app.callLink(m), secs = C.num(m.voice), box = el('div', { className: 'msg' + (mine ? ' mine' : '') });
    const add = (...kids) => box.append(...kids.filter(Boolean));
    if (!mine) add(el('div', { className: 'who', textContent: nameOf(m.authorId) }));
    if (gone) add(el('p', { className: 'small', textContent: T('این پیام پاک شد.', 'This message was deleted.') }));
    else if (m.call) add(el('p', { textContent: link ? T('تماس در جریان است', 'A call is running') : T('تماس پایان یافت', 'The call has ended') }),
      link && el('a', { className: 'go', href: link, target: '_blank', rel: 'noopener noreferrer', textContent: T('پیوستن', 'Join') }),
      link && (mine || app.me().role === 'Owner') && button(T('پایان تماس', 'End the call'), e => press(e.currentTarget, () => app.call('endCall', { messageId: m.id })), 'quiet red'));
    else if (secs) add(el('p', { textContent: `🎤 ${digits(secs)} ${T('ثانیه', 'seconds')}` }), blobs.get(m.id) ? el('audio', { controls: true, src: blobs.get(m.id) })
      : button(T('گرفتن صدا', 'Fetch the sound'), e => press(e.currentTarget, async () => { const b = await app.openVoice(m); blobs.keep(m.id, new Blob([b], { type: 'audio/mp4' })); }), 'quiet'));
    else if (m.media === 'photo' || m.media === 'video') {
      const video = m.media === 'video', shown = blobs.get(m.id);
      add(el('p', { textContent: video ? T('🎬 فیلم', '🎬 Video') : T('🖼 عکس', '🖼 Picture') }), shown
        ? (video ? el('video', { controls: true, playsInline: true, src: shown, className: 'media' }) : el('img', { src: shown, alt: T('عکس', 'Picture'), className: 'media' }))
        : button(video ? T('دیدن فیلم', 'Play the video') : T('دیدن عکس', 'See the picture'), e => press(e.currentTarget, async () => {
          const b = await app.openMedia(m);
          blobs.keep(m.id, new Blob([b], { type: video ? 'video/mp4' : 'image/jpeg' }), true); // goes with this screen
        }), 'quiet'));
    }
    else add(el('p', { textContent: w.locked ? T('🔒 این گوشی هنوز نمی‌تواند این پیام را باز کند.', '🔒 This phone can’t open this message yet.') : w.text }));
    const line = el('div', { className: 'row small' }, clock(C.tehran(C.time(m.createdAt))), m.editedAt && !gone ? T('ویرایش‌شده', 'edited') : null, app.cameOpen(m) ? T('رمزگذاری نشده', 'not encrypted') : null);
    if (!gone && !m.call && !secs && !m.media && !w.locked && app.mayChange(m)) line.append(button(T('ویرایش', 'Edit'), () => { editing = m; fill(w.text); }, 'more'));
    if (app.mayDelete(m)) line.append(button(T('پاک کردن', 'Delete'), e => { if (confirm(T('این پیام برای همه پاک شود؟', 'Delete this message for everyone?'))) press(e.currentTarget, () => app.call('deleteMessage', { messageId: m.id })); }, 'more'));
    add(line);
    return box;
  }
  const drafts = new Map();
  let editing = null, fill = () => {}, recorder = null;
  function writer(ch) {
    editing = null;
    let id = app.uuid(), sent = ''; // the same number again if the same words are sent after a lost answer, so nobody gets them twice
    const box = el('textarea', { rows: 1, maxLength: 2000, value: drafts.get(ch) || '', placeholder: T('پیام…', 'Message…'), 'aria-label': T('پیام', 'Message') });
    const fit = () => { box.style.height = 'auto'; box.style.height = Math.min(130, box.scrollHeight + 2) + 'px'; mic.hidden = !!box.value.trim() && !recorder; };
    const ok = button(T('بفرست', 'Send'), () => {
      const text = box.value.trim(), change = editing;
      if (!text) { editing = null; return; }
      if (text !== sent) { id = app.uuid(); sent = text; }
      press(ok, async () => {
        if (change) await app.editMessage(change, text); else await app.message(ch, text, id);
        if (editing === change) editing = null;
        if (box.value.trim() === text) { box.value = ''; drafts.delete(ch); }
        sent = ''; fit(); body.scrollTop = body.scrollHeight;
      });
    });
    const mic = button('🎤', () => recorder ? recorder.stop() : record(ch, mic), 'quiet', { 'aria-label': T('ضبط پیام صوتی', 'Record a voice message') });
    box.oninput = () => { if (!editing) drafts.set(ch, box.value); fit(); };
    fill = text => { box.value = text; fit(); box.focus(); };
    setTimeout(fit);
    return el('div', { className: 'write' }, box, mic, ok);
  }
  async function record(ch, mic) {
    const state = app.lockState();
    if (state !== 'ready') return say(explain({ code: state === 'off' ? 'voice_needs_locks' : 'waiting' }), true);
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream, { mimeType: 'audio/mp4', audioBitsPerSecond: 48000 }), parts = [], t0 = Date.now(), id = app.uuid();
      let keep = true, size = 0;
      const mine = recorder = { stop: () => { if (rec.state !== 'inactive') rec.stop(); }, cancel: () => { keep = false; mine.stop(); } };
      const timer = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); mic.textContent = `■ ${digits(s)}`; if (s >= 175) mine.stop(); }, 500);
      rec.ondataavailable = e => { parts.push(e.data); size += e.data.size; if (size > 1400000) mine.stop(); };
      rec.onstop = async () => {
        clearInterval(timer); recorder = null; mic.textContent = '🎤'; stream.getTracks().forEach(t => t.stop());
        const secs = Math.max(1, Math.min(180, Math.round((Date.now() - t0) / 1000)));
        if (!keep || !size || !confirm(T(`پیام صوتی ${digits(secs)} ثانیه‌ای فرستاده شود؟`, `Send this ${secs}-second voice message?`))) return;
        const sound = new Uint8Array(await new Blob(parts).arrayBuffer());
        press(mic, () => app.sendVoice(ch, secs, sound, id));
      };
      rec.start(1000); mic.textContent = '■';
    } catch { recorder = null; if (stream) stream.getTracks().forEach(t => t.stop()); say(explain({ code: 'mic' }), true); }
  }
  function stopAll() { if (recorder) recorder.cancel(); editing = null; blobs.leave(); }

  // ---------- photos: made smaller here, which also removes the place and time hidden in them ----------
  function photoPick(projectId) {
    const input = el('input', { type: 'file', accept: 'image/*', onchange: () => {
      const f = input.files[0]; input.value = '';
      if (f) press(null, async () => { const p = await smaller(f), bytes = new Uint8Array(await p.arrayBuffer()); go({ name: 'photo', id: projectId, url: keepUrl(p), bytes }); });
    } });
    return el('label', { className: 'pick' }, T('عکس سند', 'Photo of a paper'), input);
  }
  async function smaller(file) {
    const url = URL.createObjectURL(file), img = new Image();
    try {
      img.src = url;
      try { await img.decode(); } catch { throw new C.Stop('damaged'); }
      for (let side = 2200, q = 0.85; side > 600; side *= 0.8, q -= 0.05) {
        const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight)), c = el('canvas', { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const b = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
        if (!b) throw new C.Stop('damaged');
        if (b.size <= 1900000) return b;
      }
      throw new C.Stop('too_large');
    } finally { URL.revokeObjectURL(url); }
  }

  // ---------- signing in: a full Google page, as in DuoCal ----------
  const here = () => location.origin + location.pathname.replace(/index\.html$/, '');
  const random = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('');
  function google() {
    const state = random(), nonce = random();
    localStorage.setItem('masdaco-signin', JSON.stringify({ state, nonce, t: Date.now() }));
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: CFG.clientId, redirect_uri: here(), response_type: 'id_token',
      scope: 'openid email', state, nonce, prompt: 'select_account' }));
  }
  /** Google's answer is in the address. It counts only if this phone asked for it, just now. */
  function googleAnswer() {
    if (!/[#&](id_token|error)=/.test(location.hash)) return null;
    const h = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, '', here()); // out of the address at once
    try {
      const asked = JSON.parse(localStorage.getItem('masdaco-signin'));
      localStorage.removeItem('masdaco-signin');
      if (!asked || !asked.state || asked.state !== h.get('state') || Date.now() - asked.t > 600000) return { error: true };
      const token = h.get('id_token'), p = JSON.parse(new TextDecoder().decode(Locks.bytes(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))));
      return p.nonce === asked.nonce && p.aud === CFG.clientId ? { token, email: String(p.email || '') } : { error: true };
    } catch { return { error: true }; }
  }
  // Asking to join needs no Google sign-in: while ours is in test mode, Google turns away everybody who isn't on its list yet.
  let joining = null, anyway = false;
  function signInScreen() {
    const kids = [el('img', { className: 'logo', src: 'icon-512.png', alt: '' }), el('h1', { className: 'center', textContent: T('مسداکو', 'MasdaCo') })];
    if (iphone && !installed && !anyway && !joining) kids.push(el('div', { className: 'card' }, el('h2', { textContent: T('اول روی صفحه اصلی بگذارید', 'First, put it on the Home Screen') }),
      el('ol', {}, [['در Safari دکمه اشتراک‌گذاری (مربع با پیکان بالا) را بزنید.', 'In Safari, press the Share button (a square with an arrow).'], ['گزینه Add to Home Screen را انتخاب کنید.', 'Choose “Add to Home Screen”.'],
        ['مسداکو را از صفحه اصلی باز کنید و آنجا وارد شوید.', 'Open MasdaCo from the Home Screen and sign in there.']].map(t => el('li', { textContent: T(...t) }))),
      button(T('فعلاً همین‌جا ادامه بده', 'Continue here for now'), () => { anyway = true; draw(); }, 'quiet')));
    else if (joining) {
      const name = el('input', { type: 'text', maxLength: 60, autocomplete: 'name', value: joining.name, oninput: () => { joining.name = name.value; } });
      const mail = el('input', { type: 'email', maxLength: 254, autocomplete: 'email', dir: 'ltr', value: joining.email, oninput: () => { joining.email = mail.value; } });
      kids.push(el('div', { className: 'card' }, el('h2', { textContent: T('درخواست عضویت', 'Ask to join') }),
        el('p', { className: 'small', textContent: T('یک مدیر درخواست شما را می‌بیند. بعد از اضافه شدن، با همین Gmail وارد شوید.', 'A manager sees your request. Once you are added, sign in with this Gmail.') }),
        el('label', {}, T('نام شما', 'Your name'), name), el('label', {}, T('Gmail شما', 'Your Gmail'), mail),
        button(T('ارسال درخواست', 'Send request'), e => {
          const who = joining.name.trim(), email = joining.email.trim().toLowerCase();
          if (!who) return say(T('نام خود را بنویسید.', 'Please write your name.'), true);
          if (!/^[a-z0-9._%+-]+@(gmail|googlemail)\.com$/.test(email)) return say(T('یک نشانی Gmail بنویسید.', 'Please enter a Gmail address.'), true);
          press(e.currentTarget, async () => {
            const r = await app.requestAccess(who, email);
            if (!r.ok) throw new C.Stop(r.error);
            joining = null; notice = { text: T('فرستاده شد. یک مدیر شما را اضافه می‌کند؛ سپس با همین Gmail وارد شوید.', 'Sent. A manager will add you; then sign in with this Gmail.') };
          });
        }), ' ', button(T('بازگشت', 'Back'), () => { joining = null; notice = null; draw(); }, 'quiet')));
    } else kids.push(el('div', { className: 'center' }, el('p', { textContent: T('با Gmail ثبت‌شده در شرکت وارد شوید.', 'Sign in with the Gmail the company knows.') }), button(T('ورود با گوگل', 'Sign in with Google'), google)));
    if (!joining) kids.push(el('div', { className: 'center' }, button(T('هنوز عضو نیستید؟ درخواست دهید', 'Not a member yet? Ask to join'), () => { joining = { name: '', email: '' }; notice = null; draw(); }, 'quiet')));
    kids.push(el('div', { className: 'center' }, button(lang === 'fa' ? 'English' : 'فارسی', () => { localStorage.setItem('masdaco-lang', lang === 'fa' ? 'en' : 'fa'); draw(); }, 'quiet')));
    return { title: '', body: kids };
  }

  // ---------- running ----------
  let last = 0;
  async function round() {
    if (!app.me() || document.hidden) return;
    last = Date.now();
    try { await app.sync(); if (offline) { offline = false; drawBars(); } if (/^(calendar|tasks)\|/.test(drawn)) draw(); } // "late" appears by the clock alone
    catch (e) { if (app.me() && e.code === 'offline' && !offline) { offline = true; drawBars(); } }
  }
  app.onChange(() => draw());
  app.onOut(reason => {
    stopAll(); stack = [{ name: 'calendar' }]; selected = null; offline = false; seen.clear(); drafts.clear();
    blobs.clear(); localStorage.removeItem('masdaco-read');
    if (reason) notice = { text: T('دسترسی این گوشی پایان یافت. اگر عضو هستید، دوباره وارد شوید.', 'This phone’s access has ended. If you are a member, sign in again.'), bad: true };
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) round(); });
  addEventListener('online', round);
  setInterval(() => { if (Date.now() - last > 14000) round(); }, 5000);

  const answer = googleAnswer();
  history.replaceState({ depth: 1 }, '');
  let storage = true;
  try { await app.start(); } catch { storage = false; }
  draw(true);
  if (!storage) return say(T('حافظه این مرورگر باز نشد. در حالت خصوصی کار نمی‌کند.', 'This browser’s storage didn’t open. It doesn’t work in private mode.'), true);
  if (answer && answer.error) say(explain({ code: 'google' }), true);
  else if (answer) await press(null, async () => {
    try { await app.signIn(answer.token); } catch (e) { if (e.code === 'not_invited') joining = { name: '', email: answer.email }; throw e; }
  });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  round();
  if ('serviceWorker' in navigator) try {
    const had = !!navigator.serviceWorker.controller, reg = await navigator.serviceWorker.register('sw.js');
    const check = w => { if (!w || !had) return; const f = () => { if (w.state === 'installed') { ready = w; drawBars(); } }; w.addEventListener('statechange', f); f(); };
    check(reg.waiting); check(reg.installing); reg.addEventListener('updatefound', () => check(reg.installing));
    if (had) navigator.serviceWorker.addEventListener('controllerchange', () => location.reload());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  } catch { /* works without it, only not offline */ }
})();
