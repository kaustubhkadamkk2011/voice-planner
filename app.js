/* Voice Planner dashboard */
(() => {
  const { parse, ymd, addDays, day0 } = window.VoiceParser;
  const $ = (s) => document.querySelector(s);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const DEFAULT_SETTINGS = { urgentDays: 2, lang: 'en-IN', remindMins: 30, autoAdd: true };
  let state = { tasks: [], events: [], plans: [], templates: [], settings: { ...DEFAULT_SETTINGS } };
  let view = { month: day0(new Date()), selected: ymd(new Date()), upMode: 'imp' };
  let editing = null;

  // Storage: chrome.storage.local inside the extension, localStorage when opened as a plain file
  const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  document.documentElement.classList.add(hasChrome ? 'ext' : 'web');
  if (!hasChrome && 'serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  const store = {
    async load() {
      if (hasChrome) return chrome.storage.local.get(['tasks', 'events', 'settings', 'plans', 'templates']);
      try { return JSON.parse(localStorage.getItem('voicePlanner') || '{}'); } catch { return {}; }
    },
    async save() {
      if (hasChrome) return chrome.storage.local.set(state);
      localStorage.setItem('voicePlanner', JSON.stringify(state));
    },
  };
  let selfWrite = false;
  let localVersion = 0;
  async function save(fromSync) {
    if (!fromSync) localVersion++;
    selfWrite = true; await store.save(); setTimeout(() => (selfWrite = false), 50); render();
    if (!fromSync) scheduleSync(1500);
  }

  // ---------- Cloud sync ----------
  const Cloud = window.Cloud;
  let syncTimer = null, syncing = false, lastSyncOk = null, lastSyncErr = '';
  function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(runSync, ms); }
  async function runSync() {
    if (!Cloud || !Cloud.configured() || syncing) return;
    if (!(await Cloud.user())) { renderSyncChip(); return; }
    syncing = true; renderSyncChip();
    const v = localVersion;
    try {
      const merged = await Cloud.sync(state);
      if (merged && v === localVersion) {
        state = { tasks: merged.tasks, events: merged.events, plans: merged.plans || [], templates: merged.templates || [], settings: { ...DEFAULT_SETTINGS, ...(merged.settings || {}) } };
        await save(true);
      } else if (merged) {
        scheduleSync(300); // edited while syncing: sync again with the newer local state
      }
      lastSyncOk = Date.now(); lastSyncErr = '';
    } catch (e) {
      lastSyncErr = String(e.message || e);
    } finally {
      syncing = false; renderSyncChip(); renderAccount();
    }
  }
  function ago(t) {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    return `${Math.round(s / 3600)} h ago`;
  }
  async function renderSyncChip() {
    const chip = $('#syncChip');
    if (!Cloud || !Cloud.configured()) { chip.hidden = true; return; }
    chip.hidden = false;
    const u = await Cloud.user();
    chip.className = 'sync-chip ' + (!u ? 'off' : syncing ? 'busy' : lastSyncErr ? 'err' : lastSyncOk ? 'ok' : '');
    chip.textContent = !u ? 'Sign in to sync' : syncing ? 'Syncing…' : lastSyncErr ? 'Sync error' : lastSyncOk ? `Synced ${ago(lastSyncOk)}` : 'Sync on';
    chip.title = lastSyncErr || (u ? `Signed in as ${u.email}` : 'Sync tasks and events with your phone');
  }
  async function renderAccount() {
    if (!Cloud) return;
    const u = Cloud.configured() ? await Cloud.user() : null;
    $('#acctOut').hidden = !!u || !Cloud.configured();
    $('#acctIn').hidden = !u;
    if (!Cloud.configured()) { acctMsg('Cloud sync is not set up in this copy yet.'); return; }
    if (u) {
      $('#acctEmail').textContent = u.email;
      $('#syncInfo').textContent = syncing ? 'Syncing…' : lastSyncErr ? `Last sync failed: ${lastSyncErr}` : lastSyncOk ? `Last synced ${ago(lastSyncOk)}` : '';
    }
  }
  function acctMsg(t, err) { const m = $('#acctMsg'); m.textContent = t || ''; m.classList.toggle('err', !!err); }
  async function doSignIn(create) {
    const email = $('#acctEmailIn').value.trim(), pass = $('#acctPass').value;
    if (!email || !pass) return acctMsg('Enter your email and a password.', true);
    acctMsg(create ? 'Creating account…' : 'Signing in…');
    try {
      await Cloud.signIn(email, pass, create);
      $('#acctPass').value = '';
      acctMsg(create ? 'Account created. Your planner now syncs.' : 'Signed in. Syncing…');
      await renderAccount(); await runSync();
      acctMsg('Signed in. Everything is synced.');
    } catch (e) { acctMsg(e.message, true); }
  }
  if (Cloud) {
    $('#acctPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSignIn(false); } });
    $('#acctEmailIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#acctPass').focus(); } });
    $('#signInBtn').addEventListener('click', () => doSignIn(false));
    $('#signUpBtn').addEventListener('click', () => doSignIn(true));
    $('#forgotBtn').addEventListener('click', async () => {
      const email = $('#acctEmailIn').value.trim();
      if (!email) return acctMsg('Type your email first, then click Forgot password.', true);
      try { await Cloud.resetPassword(email); acctMsg('Password reset email sent.'); } catch (e) { acctMsg(e.message, true); }
    });
    $('#syncNowBtn').addEventListener('click', () => runSync());
    $('#signOutBtn').addEventListener('click', async () => {
      await Cloud.signOut(); lastSyncOk = null; lastSyncErr = '';
      acctMsg('Signed out. Your items stay on this device.');
      renderAccount(); renderSyncChip();
    });
    $('#syncChip').addEventListener('click', () => $('#settingsBtn').click());
    setInterval(() => { if (!document.hidden) runSync(); else renderSyncChip(); }, 20000);
    // Sync as soon as the app is looked at again (iPhone home-screen apps fire visibilitychange, not focus),
    // when the page is restored from the back/forward cache, and when the network comes back.
    window.addEventListener('focus', () => scheduleSync(200));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleSync(200); });
    window.addEventListener('pageshow', () => scheduleSync(200));
    window.addEventListener('online', () => scheduleSync(200));
  }

  // ---------- Date helpers ----------
  const todayStr = () => ymd(new Date());
  const parseDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const daysUntil = (s) => Math.round((parseDate(s) - day0(new Date())) / 86400000);
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmtTime = (t) => {
    if (!t) return '';
    const [h, m] = t.split(':').map(Number);
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  };
  const fmtDate = (s) => { const d = parseDate(s); return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`; };
  function relDay(s) {
    const n = daysUntil(s);
    if (n === 0) return 'Today';
    if (n === 1) return 'Tomorrow';
    if (n === -1) return 'Yesterday';
    if (n > 1 && n < 7) return DOW[parseDate(s).getDay()];
    return fmtDate(s);
  }
  function countdown(s, t) {
    const n = daysUntil(s);
    if (n === 0) {
      if (!t) return 'today';
      const mins = Math.round((new Date(`${s}T${t}:00`) - new Date()) / 60000);
      if (mins < 0) return 'now';
      if (mins < 60) return `in ${mins} min`;
      return `in ${Math.round(mins / 60)} h`;
    }
    if (n === 1) return 'tomorrow';
    if (n < 14) return `in ${n} days`;
    return `in ${Math.round(n / 7)} weeks`;
  }

  // ---------- Classification ----------
  function quadrant(t) {
    const urgent = t.deadline != null && daysUntil(t.deadline) <= state.settings.urgentDays;
    if (urgent && t.important) return 1;
    if (!urgent && t.important) return 2;
    if (urgent) return 3;
    return 4;
  }
  const QNAME = { 1: 'Do first', 2: 'Schedule', 3: 'Do soon', 4: 'Later' };
  // Plan tasks only show once their stage has started (and while their plan is active); see plans.js visible()
  const planOf = (t) => (t.planId ? (state.plans || []).find((p) => p.id === t.planId) : null);
  const shown = (t) => !t.planId || !window.Plans || window.Plans.visible(t, planOf(t), todayStr());
  const isCarry = (t) => !t.done && t.deadline && daysUntil(t.deadline) < 0 && shown(t);

  // ---------- Rendering ----------
  function render() {
    renderHeader();
    renderCalendar();
    renderDay();
    renderMatrix();
    renderUpcoming();
    if (window.PlansUI) window.PlansUI.render();
  }

  function renderHeader() {
    const d = new Date();
    $('#todayDate').textContent = `${DOW[d.getDay()]}, ${d.getDate()} ${MON[d.getMonth()]}`;
    const t = todayStr();
    const evToday = state.events.filter((e) => e.date === t).length;
    const dueToday = state.tasks.filter((x) => !x.done && x.deadline === t && shown(x)).length;
    const carry = state.tasks.filter(isCarry).length;
    const bits = [`${evToday} event${evToday === 1 ? '' : 's'}`, `${dueToday} due`];
    if (carry) bits.push(`${carry} carried over`);
    $('#todaySub').textContent = bits.join(' · ');
    const u = state.settings.urgentDays;
    $('#urgentRule').textContent = u === 0 ? '(due today)' : `(due within ${u} day${u === 1 ? '' : 's'})`;
  }

  function renderCalendar() {
    const m = view.month;
    $('#calTitle').textContent = `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m.getMonth()]} ${m.getFullYear()}`;
    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const start = addDays(first, -((first.getDay() + 6) % 7)); // weeks start Monday
    const evDays = new Set(state.events.map((e) => e.date));
    const dlDays = new Set(state.tasks.filter((t) => !t.done && t.deadline && shown(t)).map((t) => t.deadline));
    const plDays = window.PlansUI ? window.PlansUI.markerDays() : new Map();
    const t = todayStr();
    let html = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="cal-dow">${d[0]}${d[1]}</div>`).join('');
    for (let i = 0; i < 42; i++) {
      const d = addDays(start, i);
      const s = ymd(d);
      const cls = ['cal-day'];
      if (d.getMonth() !== m.getMonth()) cls.push('other');
      if (s === t) cls.push('today');
      if (s === view.selected) cls.push('sel');
      const dots = (evDays.has(s) ? '<i class="dot ev"></i>' : '') + (dlDays.has(s) ? '<i class="dot dl"></i>' : '') + (plDays.has(s) ? `<i class="dot pl" title="${esc(plDays.get(s).join(', '))}"></i>` : '');
      html += `<button class="${cls.join(' ')}" data-date="${s}" title="${fmtDate(s)}">${d.getDate()}<span class="cal-dots">${dots}</span></button>`;
    }
    $('#calGrid').innerHTML = html;
  }

  function renderDay() {
    const s = view.selected;
    const t = todayStr();
    const rel = relDay(s);
    $('#dayTitle').textContent = (rel === 'Today' || rel === 'Tomorrow' || rel === 'Yesterday') ? `${rel} · ${fmtDate(s)}` : fmtDate(s);
    const now = new Date();
    const items = [
      ...state.events.filter((e) => e.date === s).map((e) => ({ kind: 'event', ...e })),
      ...state.tasks.filter((x) => x.deadline === s && shown(x)).map((x) => ({ kind: 'task', ...x, date: x.deadline })),
    ].sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
    if (!items.length) {
      $('#dayList').innerHTML = `<li class="empty">Nothing on ${s === t ? 'today' : 'this day'}. Click the mic and say something like "Meeting at 4pm ${s === t ? 'today' : 'on ' + fmtDate(s)}".</li>`;
      return;
    }
    $('#dayList').innerHTML = items.map((it) => {
      const past = it.kind === 'event' && it.time && new Date(`${it.date}T${it.time}:00`) < now;
      const sub = it.kind === 'task' ? (it.done ? 'Task · done' : `Deadline · ${QNAME[quadrant(it)]}`) : 'Event';
      return `<li class="${past || it.done ? 'past' : ''}" data-kind="${it.kind}" data-id="${it.id}">
        <span class="when">${it.time ? fmtTime(it.time) : it.kind === 'task' ? 'Due' : 'All day'}</span>
        <span class="bar ${it.kind === 'task' ? 'dl' : ''}"></span>
        <span class="what">${it.important ? '<span style="color:var(--star)">★</span> ' : ''}${esc(it.title)}<small>${sub}</small></span>
      </li>`;
    }).join('');
  }

  function taskHTML(t, carry) {
    const chips = [];
    if (t.deadline) {
      const n = daysUntil(t.deadline);
      const cls = n < 0 ? 'overdue' : n === 0 ? 'due-today' : '';
      const label = n < 0 ? `${-n} day${n === -1 ? '' : 's'} late · was ${relDay(t.deadline)}` : `Due ${relDay(t.deadline)}${t.time ? ' ' + fmtTime(t.time) : ''}`;
      chips.push(`<span class="chip ${cls}">${label}</span>`);
    }
    if (!carry && !t.done && !t.deadline) {
      const age = Math.round((day0(new Date()) - day0(new Date(t.createdAt))) / 86400000);
      if (age >= 1) chips.push(`<span class="chip age" title="Unfinished, carried over from ${fmtDate(ymd(new Date(t.createdAt)))}">↻ ${age}d</span>`);
    }
    const pl = planOf(t);
    if (pl && window.PlansUI) chips.push(`<span class="plan-badge" title="Part of the plan ${esc(pl.name)}">${esc(window.PlansUI.badge(t, pl))}</span>`);
    const next = carry && pl && window.PlansUI && window.PlansUI.hasNextStage(t, pl);
    const acts = carry ? `<div class="acts">
        <button class="mini" data-act="today">→ Today</button>
        <button class="mini" data-act="tomorrow">→ Tomorrow</button>
        ${next ? '<button class="mini" data-act="nextstage">→ Next stage</button>' : '<button class="mini" data-act="nodate">Remove date</button>'}
      </div>` : '';
    return `<li class="task ${t.done ? 'done' : ''}" data-id="${t.id}" draggable="${!t.done && !carry}">
      <input type="checkbox" ${t.done ? 'checked' : ''} aria-label="Mark done">
      <div class="t"><div class="title">${esc(t.title)}</div>${chips.length ? `<div class="meta">${chips.join('')}</div>` : ''}${acts}</div>
      <button class="star ${t.important ? 'on' : ''}" title="Important" aria-label="Toggle important">★</button>
    </li>`;
  }

  function sortTasks(a, b) {
    if (a.done !== b.done) return a.done ? 1 : -1;
    const da = a.deadline || '9999', db = b.deadline || '9999';
    if (da !== db) return da.localeCompare(db);
    return (a.time || '99').localeCompare(b.time || '99') || a.createdAt - b.createdAt;
  }

  function renderMatrix() {
    const t = todayStr();
    const visible = state.tasks.filter((x) => (!x.done || (x.doneAt && ymd(new Date(x.doneAt)) === t)) && shown(x));
    const carry = visible.filter(isCarry).sort(sortTasks);
    $('#carryPanel').hidden = carry.length === 0;
    $('#carryCount').textContent = carry.length;
    $('#carryList').innerHTML = carry.map((x) => taskHTML(x, true)).join('');

    const rest = visible.filter((x) => !isCarry(x));
    for (const q of [1, 2, 3, 4]) {
      const list = rest.filter((x) => quadrant(x) === q).sort(sortTasks);
      const open = list.filter((x) => !x.done).length;
      const h3 = document.querySelector(`.q${q} h3`);
      h3.innerHTML = `${QNAME[q]}<span class="n">${open || ''}</span>`;
      $(`#q${q}`).innerHTML = list.length ? list.map((x) => taskHTML(x, false)).join('') : `<li class="empty">${
        { 1: 'Important tasks due soon land here.', 2: 'Important tasks with time to spare.', 3: 'Due soon, but less important.', 4: 'No deadline, not important.' }[q]}</li>`;
    }
    const doneToday = state.tasks.filter((x) => x.done && x.doneAt && ymd(new Date(x.doneAt)) === t).length;
    $('#doneLine').textContent = doneToday ? `✓ ${doneToday} task${doneToday === 1 ? '' : 's'} completed today` : '';
  }

  function renderUpcoming() {
    document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.up === view.upMode));
    const now = new Date();
    const horizon = ymd(addDays(new Date(), 60));
    const t = todayStr();
    let items = [
      ...state.events.filter((e) => e.date >= t && e.date <= horizon && !(e.date === t && e.time && new Date(`${e.date}T${e.time}:00`) < now))
        .map((e) => ({ kind: 'event', ...e })),
      ...state.tasks.filter((x) => !x.done && x.deadline && x.deadline >= t && x.deadline <= horizon && shown(x))
        .map((x) => ({ kind: 'task', ...x, date: x.deadline })),
      ...(window.PlansUI ? window.PlansUI.upcomingItems(t, horizon) : []),
    ];
    if (view.upMode === 'imp') items = items.filter((i) => i.important);
    else items = items.filter((i) => i.kind === 'event' || i.important);
    items.sort((a, b) => (a.date + (a.time || '99')).localeCompare(b.date + (b.time || '99')));
    items = items.slice(0, 12);
    if (!items.length) {
      $('#upList').innerHTML = `<li class="empty">${view.upMode === 'imp' ? 'No important events coming up. Interviews, exams, deadlines and anything you say is "important" show here.' : 'No upcoming events.'}</li>`;
      return;
    }
    $('#upList').innerHTML = items.map((it) => {
      const d = parseDate(it.date);
      const cd = countdown(it.date, it.time);
      const soon = daysUntil(it.date) <= 1;
      return `<li data-kind="${it.kind}" data-id="${it.id}">
        <div class="datebox"><span>${MON[d.getMonth()]}</span><b>${d.getDate()}</b><span>${DOW[d.getDay()]}</span></div>
        <div class="what">${it.important ? '<span style="color:var(--star)">★</span> ' : ''}${esc(it.title)}
          <small>${it.kind === 'plan' ? esc(it.sub) : it.kind === 'task' ? 'Deadline' : 'Event'}${it.time ? ' · ' + fmtTime(it.time) : ''}</small></div>
        <span class="countdown ${soon ? 'soon' : ''}">${cd}</span>
      </li>`;
    }).join('');
  }

  // ---------- Capture (voice + text) ----------
  function previewHTML(p) {
    if (!p || !p.title) return '';
    const chips = [`<span class="chip type-${p.type}">${p.type === 'task' ? '☐ Task' : '◷ Event'}</span>`];
    if (p.date) chips.push(`<span class="chip">${p.type === 'task' ? 'Due ' : ''}${relDay(p.date)}</span>`);
    if (p.time) chips.push(`<span class="chip">${fmtTime(p.time)}</span>`);
    if (p.important) chips.push('<span class="chip imp">★ Important</span>');
    if (p.type === 'task') {
      const q = quadrant({ deadline: p.date, important: p.important });
      chips.push(`<span class="chip q${q}">→ ${QNAME[q]}</span>`);
    }
    chips.push(`<span class="chip">“${esc(p.title)}”</span>`);
    return chips.join('');
  }

  // Capture hooks: other modules (e.g. plan quick-add with a leading "+") can claim typed text before it
  // becomes a normal task or event. preview(text) returns chip HTML or null; add(text, fromVoice) returns true if handled.
  const captureHooks = [];
  function addFromText(text, fromVoice) {
    for (const h of captureHooks) {
      if (h.add && h.add(text, fromVoice)) { $('#textInput').value = ''; $('#preview').innerHTML = ''; return; }
    }
    const p = parse(text);
    if (!p.title) return;
    let item;
    if (p.type === 'task') {
      item = { id: uid(), title: p.title, deadline: p.date, time: p.time, important: p.important, done: false, createdAt: Date.now() };
      state.tasks.push(item);
    } else {
      item = { id: uid(), title: p.title, date: p.date, time: p.time, important: p.important, createdAt: Date.now() };
      state.events.push(item);
    }
    $('#textInput').value = '';
    $('#preview').innerHTML = '';
    save();
    const where = p.type === 'task'
      ? (isCarry(item) ? 'Carried over' : QNAME[quadrant(item)])
      : `calendar · ${relDay(p.date)}${p.time ? ' ' + fmtTime(p.time) : ''}`;
    toast(`${fromVoice ? '🎙 ' : ''}Added “${esc(p.title)}” to <b>${where}</b>`, [
      ['Undo', () => { removeItem(p.type, item.id); }],
      ['Edit', () => openEdit(p.type, item.id)],
    ]);
  }

  const input = $('#textInput');
  function capturePreview(text) {
    for (const h of captureHooks) { const html = h.preview && h.preview(text); if (html != null) return html; }
    return previewHTML(parse(text));
  }
  input.addEventListener('input', () => { $('#preview').innerHTML = input.value.trim() ? capturePreview(input.value) : ''; });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && input.value.trim()) addFromText(input.value, false);
    if (e.key === 'Escape') { input.value = ''; $('#preview').innerHTML = ''; input.blur(); }
  });
  $('#addBtn').addEventListener('click', () => { if (input.value.trim()) addFromText(input.value, false); else input.focus(); });

  // Speech recognition
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, listening = false, finalText = '', isBrave = false;
  const micBtn = $('#micBtn');
  const hint = (html) => { const h = $('#micHint'); h.innerHTML = html; h.hidden = !html; };
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const dictateTip = isIOS ? 'tap the text box and use the 🎤 key on your iPhone keyboard'
    : isAndroid ? 'tap the text box and use the 🎤 key on your keyboard'
    : /Mac/i.test(navigator.platform) ? 'press <kbd>Fn</kbd> twice (or <kbd>Globe</kbd>) to use macOS Dictation'
    : 'press <kbd>Win</kbd>+<kbd>H</kbd> to use Windows voice typing';

  (async () => { try { isBrave = !!(navigator.brave && await navigator.brave.isBrave()); } catch {} })();

  function startListening() {
    if (!SR) {
      hint(`This browser has no built-in speech recognition. Click the text box and ${dictateTip}, then press Enter.`);
      input.focus();
      return;
    }
    rec = new SR();
    rec.lang = state.settings.lang || 'en-IN';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    finalText = '';
    rec.onstart = () => { listening = true; micBtn.classList.add('listening'); input.placeholder = 'Listening…'; hint(''); };
    rec.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
      }
      input.value = (finalText + interim).trim();
      $('#preview').innerHTML = capturePreview(input.value);
    };
    rec.onerror = (ev) => {
      const msgs = {
        'not-allowed': isIOS || isAndroid
          ? `Microphone access was blocked. Allow it for this site in your browser settings, or ${dictateTip}.`
          : 'Microphone access was blocked. Click the 🔒/ⓘ icon at the left of the address bar, allow the Microphone, then try again.',
        'service-not-allowed': isIOS
          ? `Voice input isn’t available here. On iPhone it needs Siri turned on (Settings → Siri) and may not work from the home-screen app. Easiest: ${dictateTip}, then tap Add.`
          : 'Microphone access was blocked. Click the 🔒/ⓘ icon at the left of the address bar, allow the Microphone, then try again.',
        'no-speech': 'Didn’t hear anything. Click the mic and speak right away.',
        'audio-capture': 'No microphone found. Check that one is connected and selected in your system settings.',
        'network': isBrave
          ? `Brave turns off the Google speech service that built-in voice input needs. Click the text box and ${dictateTip} instead, or open this extension in Chrome.`
          : 'The speech service could not be reached. Check your internet connection (built-in voice input runs on Google’s servers).',
      };
      hint(msgs[ev.error] || `Voice input error: ${esc(ev.error)}`);
      if (ev.error === 'network' && isBrave) input.focus();
    };
    rec.onend = () => {
      listening = false;
      micBtn.classList.remove('listening');
      input.placeholder = 'Speak or type: "Submit report by Monday" · "Interview on Tuesday at 3pm"';
      const text = (finalText || '').trim();
      if (text) {
        if (state.settings.autoAdd) addFromText(text, true);
        else { input.value = text; $('#preview').innerHTML = capturePreview(text); input.focus(); }
      }
    };
    try { rec.start(); } catch (e) { hint('Could not start the microphone: ' + esc(e.message)); }
  }
  micBtn.addEventListener('click', () => { if (listening && rec) rec.stop(); else startListening(); });

  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || document.querySelector('dialog[open]');
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'v' || e.key === 'V') { e.preventDefault(); micBtn.click(); }
    if (e.key === '/') { e.preventDefault(); input.focus(); }
  });

  // ---------- Toast ----------
  let toastTimer;
  function toast(html, actions = []) {
    const el = $('#toast');
    el.innerHTML = `<span>${html}</span>` + actions.map((a, i) => `<button data-i="${i}">${a[0]}</button>`).join('');
    el.hidden = false;
    el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { actions[+b.dataset.i][1](); el.hidden = true; }));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 7000);
  }

  // ---------- Item actions ----------
  const findTask = (id) => state.tasks.find((t) => t.id === id);
  function removeItem(kind, id) {
    if (kind === 'task') state.tasks = state.tasks.filter((t) => t.id !== id);
    else state.events = state.events.filter((e) => e.id !== id);
    save();
  }

  function onTaskListClick(e) {
    const li = e.target.closest('.task');
    if (!li) return;
    const t = findTask(li.dataset.id);
    if (!t) return;
    if (e.target.matches('input[type="checkbox"]')) {
      t.done = e.target.checked;
      t.doneAt = t.done ? Date.now() : null;
      save();
      const handled = t.planId && window.PlansUI && window.PlansUI.afterToggle(t);
      if (t.done && !handled) toast(`Done: “${esc(t.title)}”`, [['Undo', () => { t.done = false; t.doneAt = null; save(); }]]);
    } else if (e.target.closest('.star')) {
      t.important = !t.important; save();
    } else if (e.target.dataset.act === 'nextstage' && window.PlansUI) {
      window.PlansUI.moveToNextStage(t);
    } else if (e.target.dataset.act) {
      const a = e.target.dataset.act;
      t.deadline = a === 'today' ? todayStr() : a === 'tomorrow' ? ymd(addDays(new Date(), 1)) : null;
      save();
    } else if (e.target.closest('.t')) {
      openEdit('task', t.id);
    }
  }
  document.querySelectorAll('.tasks').forEach((ul) => ul.addEventListener('click', onTaskListClick));
  ['#dayList', '#upList'].forEach((sel) => $(sel).addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (li && li.dataset.kind === 'plan') { if (window.PlansUI) window.PlansUI.focus(li.dataset.id); }
    else if (li) openEdit(li.dataset.kind, li.dataset.id);
  }));

  // Drag a task up/down between rows to change importance
  let dragId = null;
  document.addEventListener('dragstart', (e) => {
    const li = e.target.closest && e.target.closest('.task');
    if (li) { dragId = li.dataset.id; e.dataTransfer.effectAllowed = 'move'; }
  });
  document.querySelectorAll('.quad').forEach((q) => {
    q.addEventListener('dragover', (e) => { if (dragId) { e.preventDefault(); q.classList.add('drop'); } });
    q.addEventListener('dragleave', () => q.classList.remove('drop'));
    q.addEventListener('drop', (e) => {
      e.preventDefault(); q.classList.remove('drop');
      const t = findTask(dragId); dragId = null;
      if (!t) return;
      const target = +q.dataset.q;
      const from = quadrant(t);
      if (from === target) return;
      const wantImportant = target <= 2;
      const wantUrgent = target === 1 || target === 3;
      const isUrgent = from === 1 || from === 3;
      t.important = wantImportant;
      if (wantUrgent !== isUrgent) {
        if (wantUrgent) { t.deadline = todayStr(); toast(`Deadline set to today for “${esc(t.title)}”`, [['Edit', () => openEdit('task', t.id)]]); }
        else { t.deadline = null; toast(`Deadline removed for “${esc(t.title)}”`, [['Edit', () => openEdit('task', t.id)]]); }
      }
      save();
    });
  });

  // ---------- Edit dialog ----------
  const dlg = $('#editDlg'), form = $('#editForm');
  function openEdit(kind, id) {
    const it = kind === 'task' ? findTask(id) : state.events.find((e) => e.id === id);
    if (!it) return;
    editing = { kind, id };
    $('#editTitle').textContent = kind === 'task' ? 'Edit task' : 'Edit event';
    form.type.value = kind;
    form.title.value = it.title;
    form.date.value = (kind === 'task' ? it.deadline : it.date) || '';
    form.time.value = it.time || '';
    form.important.checked = !!it.important;
    $('#dateLabel').textContent = kind === 'task' ? 'Deadline' : 'Date';
    dlg.showModal();
    form.title.focus();
  }
  form.addEventListener('change', (e) => { if (e.target.name === 'type') $('#dateLabel').textContent = form.type.value === 'task' ? 'Deadline' : 'Date'; });
  form.addEventListener('submit', () => {
    if (!editing) return;
    const newKind = form.type.value;
    const data = { title: form.title.value.trim() || 'Untitled', time: form.time.value || null, important: form.important.checked };
    const date = form.date.value || null;
    const old = editing.kind === 'task' ? findTask(editing.id) : state.events.find((e) => e.id === editing.id);
    if (newKind === editing.kind) {
      Object.assign(old, data, newKind === 'task' ? { deadline: date } : { date: date || todayStr() });
    } else {
      removeItemSilently(editing.kind, editing.id);
      if (newKind === 'task') state.tasks.push({ id: old.id, ...data, deadline: date, done: false, createdAt: old.createdAt || Date.now() });
      else state.events.push({ id: old.id, ...data, date: date || todayStr(), createdAt: old.createdAt || Date.now() });
    }
    editing = null;
    save();
  });
  function removeItemSilently(kind, id) {
    if (kind === 'task') state.tasks = state.tasks.filter((t) => t.id !== id);
    else state.events = state.events.filter((e) => e.id !== id);
  }
  $('#cancelBtn').addEventListener('click', () => { editing = null; dlg.close(); });
  $('#delBtn').addEventListener('click', () => {
    if (!editing) return;
    const { kind, id } = editing;
    const backup = kind === 'task' ? { ...findTask(id) } : { ...state.events.find((e) => e.id === id) };
    removeItem(kind, id);
    editing = null; dlg.close();
    toast(`Deleted “${esc(backup.title)}”`, [['Undo', () => { (kind === 'task' ? state.tasks : state.events).push(backup); save(); }]]);
  });

  // ---------- Settings ----------
  const sdlg = $('#setDlg'), sform = $('#setForm');
  $('#settingsBtn').addEventListener('click', () => {
    const s = state.settings;
    sform.urgentDays.value = String(s.urgentDays);
    sform.lang.value = s.lang;
    sform.remindMins.value = String(s.remindMins);
    sform.autoAdd.checked = !!s.autoAdd;
    acctMsg('');
    renderAccount();
    sdlg.showModal();
  });
  sform.addEventListener('change', (e) => {
    if (e.target.closest('#acct')) return;
    state.settings = {
      ...state.settings,
      urgentDays: +sform.urgentDays.value,
      lang: sform.lang.value,
      remindMins: +sform.remindMins.value,
      autoAdd: sform.autoAdd.checked,
    };
    save();
  });
  $('#exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `voice-planner-backup-${todayStr()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!Array.isArray(data.tasks) || !Array.isArray(data.events)) throw new Error('not a Voice Planner backup');
      state = { tasks: data.tasks, events: data.events, plans: data.plans || [], templates: data.templates || [], settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) } };
      save();
      toast(`Imported ${state.tasks.length} tasks and ${state.events.length} events`);
    } catch (err) { toast('Import failed: ' + esc(err.message)); }
    e.target.value = '';
  });
  $('#clearDoneBtn').addEventListener('click', () => {
    const n = state.tasks.filter((t) => t.done).length;
    state.tasks = state.tasks.filter((t) => !t.done);
    save();
    toast(`Cleared ${n} completed task${n === 1 ? '' : 's'}`);
  });

  // ---------- Calendar + upcoming controls ----------
  $('#calGrid').addEventListener('click', (e) => {
    const b = e.target.closest('.cal-day');
    if (!b) return;
    view.selected = b.dataset.date;
    const d = parseDate(view.selected);
    if (d.getMonth() !== view.month.getMonth()) view.month = new Date(d.getFullYear(), d.getMonth(), 1);
    renderCalendar(); renderDay();
  });
  $('#calPrev').addEventListener('click', () => { view.month = new Date(view.month.getFullYear(), view.month.getMonth() - 1, 1); renderCalendar(); });
  $('#calNext').addEventListener('click', () => { view.month = new Date(view.month.getFullYear(), view.month.getMonth() + 1, 1); renderCalendar(); });
  $('#calToday').addEventListener('click', () => { view.month = day0(new Date()); view.selected = todayStr(); renderCalendar(); renderDay(); });
  document.querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => { view.upMode = b.dataset.up; renderUpcoming(); }));

  // ---------- Init ----------
  async function load() {
    const data = await store.load();
    state = {
      tasks: data.tasks || [],
      events: data.events || [],
      plans: data.plans || [],
      templates: data.templates || [],
      settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
    };
    // Drop completed tasks older than 30 days (plan tasks stay while their plan exists: progress needs them)
    // and events older than 90 days
    const cutoff = Date.now() - 30 * 86400000;
    const livePlans = new Set(state.plans.map((p) => p.id));
    state.tasks = state.tasks.filter((t) => !t.done || (t.doneAt || 0) > cutoff || (t.planId && livePlans.has(t.planId)));
    const evCut = ymd(addDays(new Date(), -90));
    state.events = state.events.filter((e) => e.date >= evCut);
    render();
    renderSyncChip();
  }
  if (hasChrome) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && !selfWrite) load();
    });
  }
  // Re-render at midnight / every minute so "today", countdowns and carryover stay current
  let lastDay = todayStr();
  setInterval(() => {
    if (todayStr() !== lastDay) { lastDay = todayStr(); view.selected = lastDay; view.month = day0(new Date()); }
    if (!document.querySelector('dialog[open]')) render();
  }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });

  // Small interface for plans-ui.js (Plans panel, editor and daily-list integration)
  window.App = {
    get state() { return state; },
    save: () => save(),
    render: () => render(),
    toast: (html, actions) => toast(html, actions),
    todayStr: () => todayStr(),
    esc, fmtDate, relDay, quadrant, QNAME,
    openEdit: (kind, id) => openEdit(kind, id),
    planOf,
    addCaptureHook: (h) => captureHooks.push(h),
  };

  load().then(() => runSync());
})();
