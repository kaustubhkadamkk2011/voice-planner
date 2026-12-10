/* Voice Planner: Plans (long-term plans with stages).
 * Pure logic, no DOM. Browser: window.Plans. Node: module.exports.
 * Dates are ISO 'YYYY-MM-DD' strings; day counts are inclusive.
 */
(function (root) {
  const VP = root.VoiceParser || (typeof require !== 'undefined' ? require('./parser.js') : null);

  // ---------- date helpers (UTC arithmetic on ISO strings, no time-zone drift) ----------
  const toUTC = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  const fromUTC = (ms) => new Date(ms).toISOString().slice(0, 10);
  const addDays = (iso, n) => fromUTC(toUTC(iso) + n * 864e5);
  const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 864e5); // b - a
  const spanDays = (a, b) => diffDays(a, b) + 1; // inclusive
  const weekdayOf = (iso) => new Date(toUTC(iso)).getUTCDay();
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const fmtDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MON[m - 1]} ${y}`; };
  const fmtShort = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${d} ${MON[m - 1]}`; };
  const fmtTime = (hm) => { const [h, m] = hm.split(':').map(Number); return `${((h + 11) % 12) + 1}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`; };

  /** Read a date phrase ("15 Jan", "Monday", "in 2 weeks", "20/12") relative to today. Returns ISO or null. */
  function readDate(text, today) {
    if (!VP || !text) return null;
    const s = String(text).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const [y, m, d] = today.split('-').map(Number);
    const r = VP.parse(s, new Date(y, m - 1, d, 9, 0, 0));
    if (!r.date) return null;
    // reject overflowed dates such as "31 Feb" (JS rolls them into March)
    const dm = s.toLowerCase().match(/(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3})/) || s.toLowerCase().match(/([a-z]{3})[a-z]*\s+(\d{1,2})/);
    const isMonth = (w) => w && MON.some((mn) => mn.toLowerCase() === w.slice(0, 3));
    if (dm && isMonth(/\d/.test(dm[1]) ? dm[2] : dm[1])) { // only "15 Jan" / "Jan 15", not "3 weeks"
      const day = Number(/\d/.test(dm[1]) ? dm[1] : dm[2]);
      if (Number(r.date.slice(8)) !== day) return null;
    }
    // The phrase parser returns the raw text (or its tail, e.g. "2 weeks" for "in 2 weeks") as the title when it
    // consumed everything. Anything else left over means it wasn't purely a date ("15–" from "15–31 Dec").
    const t = (r.title || '').trim().toLowerCase();
    const consumed = !t || s.toLowerCase() === t || s.toLowerCase().endsWith(t);
    if (!consumed) return null;
    return r.date;
  }

  // ---------- parse ----------
  const LEN_RE = /^(\d+(?:\.\d+)?)\s*(d|day|days|w|wk|wks|week|weeks|m|mo|mos|month|months)$/i;
  function readLength(spec) {
    const m = spec.match(LEN_RE);
    if (!m) return null;
    const n = Number(m[1]); const u = m[2].toLowerCase();
    if (u.startsWith('d')) return Math.round(n);
    if (u.startsWith('w')) return Math.round(n * 7);
    return Math.round(n * 30);
  }
  function readRange(spec, today) {
    const until = spec.match(/^(?:until|till|to|by)\s+(.+)$/i);
    if (until) { const e = readDate(until[1], today); return e ? { start: null, end: e } : { error: true }; }
    const m = spec.match(/^(.+?)\s*[–—-]\s*(.+)$/);
    if (!m) return null;
    const end = readDate(m[2], today);
    if (!end) return { error: true };
    let start;
    if (/^\d{1,2}$/.test(m[1].trim())) start = `${end.slice(0, 8)}${String(Number(m[1])).padStart(2, '0')}`;
    else start = readDate(m[1], today);
    if (!start || start > end) return { error: true };
    return { start, end };
  }

  function parseTaskText(raw, today) {
    let s = raw.trim();
    let done = false;
    const cb = s.match(/^\[( |x|X)\]\s*/);
    if (cb) { done = cb[1].toLowerCase() === 'x'; s = s.slice(cb[0].length); }
    let important = false, pinned = null, estimate = null, badPin = null;
    s = s.replace(/(^|\s)!(?=\s|$)/g, () => { important = true; return ' '; });
    s = s.replace(/(^|\s)~(\d+(?:\.\d+)?)\s*(d|h|w)\b/i, (_, a, n, u) => {
      const v = Number(n); u = u.toLowerCase();
      estimate = u === 'd' ? v : u === 'w' ? v * 7 : v / 8;
      return ' ';
    });
    s = s.replace(/(^|\s)@([^!~@]+?)(?=\s+[!~]|$)/, (_, a, d) => {
      const iso = readDate(d, today);
      if (iso) pinned = iso; else badPin = d.trim();
      return ' ';
    });
    if (!pinned && !badPin) {
      const by = s.match(/\s(?:by|before|on)\s+(.+)$/i);
      if (by) { const iso = readDate(by[1], today); if (iso) { pinned = iso; s = s.slice(0, by.index); } }
    }
    const title = s.replace(/\s+/g, ' ').trim();
    return { title, important, pinned, estimate, done, badPin, box: cb ? cb[1].toLowerCase() : null };
  }

  function parse(text, today, opts = {}) {
    const errors = [], warnings = [];
    const lines = String(text || '').split('\n');
    const plan = { name: null, start: null, target: null, checkin: null, priority: null, startExplicit: false, targetExplicit: false, stages: [] };
    let cur = null;
    let sawPlan = false;
    const ensureGeneral = (ln) => {
      if (!cur) {
        cur = { name: 'General', line: ln, spec: '', lengthDays: null, range: null, tasks: [] };
        plan.stages.push(cur);
        warnings.push({ line: ln, code: 'general-stage', msg: `Line ${ln}: tasks before the first stage go into a stage called "General".` });
      }
    };
    lines.forEach((rawLine, i) => {
      const ln = i + 1;
      let line = rawLine.replace(/\s+\/\/.*$/, '').trim();
      if (!line || line.startsWith('//')) return;
      const hdr = line.match(/^(plan|target|by|start|check-?in|priority)\s*:\s*(.*)$/i);
      if (hdr && !cur) {
        const key = hdr[1].toLowerCase().replace('-', ''); const val = hdr[2].trim();
        if (key === 'plan') { plan.name = val || 'Untitled plan'; sawPlan = true; return; }
        if (key === 'target' || key === 'by') {
          const d = readDate(val, today);
          if (!d) errors.push({ line: ln, msg: `Line ${ln}: couldn't read '${val}'.` }); else { plan.target = d; plan.targetExplicit = true; }
          return;
        }
        if (key === 'start') {
          let d = readDate(val, today);
          // A start is usually recent: "1 Dec" written on 10 Dec means this 1 Dec, not next year's
          if (d && !/\d{4}/.test(val) && diffDays(today, d) > 180) d = `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;
          if (!d) errors.push({ line: ln, msg: `Line ${ln}: couldn't read '${val}'.` }); else { plan.start = d; plan.startExplicit = true; }
          return;
        }
        if (key === 'checkin') {
          const wd = DAYS.findIndex((d) => new RegExp('\\b' + d.slice(0, 3), 'i').test(val));
          const r = VP ? VP.parse(val, new Date(2026, 0, 1, 9)) : {};
          if (wd < 0) errors.push({ line: ln, msg: `Line ${ln}: check-in needs a weekday, e.g. "Sunday 7pm".` });
          else plan.checkin = { weekday: wd, time: (r && r.time) || '19:00' };
          return;
        }
        if (key === 'priority') { if (/high|important/i.test(val)) plan.priority = 'high'; return; }
      }
      const st = line.match(/^#{1,6}\s+(.+)$/);
      if (st) {
        const [namePart, ...rest] = st[1].split('|');
        const spec = rest.join('|').trim();
        cur = { name: namePart.trim() || `Stage ${plan.stages.length + 1}`, line: ln, spec, lengthDays: null, range: null, tasks: [] };
        if (spec) {
          const len = readLength(spec);
          if (len) cur.lengthDays = len;
          else {
            const rg = readRange(spec, today);
            if (!rg || rg.error) errors.push({ line: ln, msg: `Line ${ln}: couldn't read the stage length '${spec}'. Use 3w, 10d, 15–31 Dec or until 31 Dec.` });
            else cur.range = rg;
          }
        }
        plan.stages.push(cur);
        return;
      }
      const tk = line.match(/^(?:[-*+•]|\d+[.)])\s+(.*)$/);
      if (tk) {
        ensureGeneral(ln);
        const t = parseTaskText(tk[1], today);
        if (t.badPin) errors.push({ line: ln, msg: `Line ${ln}: couldn't read '${t.badPin}'.` });
        if (!t.title) return;
        cur.tasks.push({ title: t.title, line: ln, important: t.important || plan.priority === 'high', pinned: t.pinned, estimate: t.estimate, weight: t.estimate || 1, done: t.done, box: t.box });
        return;
      }
      if (!sawPlan && !cur) return; // stray text before Plan: is ignored (error below covers it)
      // any other line inside a stage is treated as a task, so pasted notes still work
      if (cur) {
        const t = parseTaskText(line, today);
        if (t.title) cur.tasks.push({ title: t.title, line: ln, important: t.important || plan.priority === 'high', pinned: t.pinned, estimate: t.estimate, weight: t.estimate || 1, done: t.done, box: t.box });
      }
    });
    if (!sawPlan) errors.push({ line: 1, msg: 'Line 1: start with `Plan: name`.' });
    if (plan.priority === 'high') plan.stages.forEach((s) => s.tasks.forEach((t) => (t.important = true)));
    if (!plan.start) plan.start = opts.start || today; // editing keeps the plan's original start
    if (plan.target && plan.target < plan.start) {
      errors.push({ line: lines.findIndex((l) => /^\s*(target|by)\s*:/i.test(l)) + 1 || 1, msg: `Target ${fmtShort(plan.target)} is before the start ${fmtShort(plan.start)}.` });
    }
    if (errors.length) return { errors, warnings, plan: sawPlan ? finish(plan, true) : null };
    schedule(plan, today, opts, warnings);
    return { errors, warnings, plan: finish(plan) };
  }

  function finish(plan, rough) {
    const out = {
      name: plan.name, start: plan.start, target: plan.target, checkin: plan.checkin, priority: plan.priority,
      startExplicit: plan.startExplicit, targetExplicit: plan.targetExplicit,
      stages: plan.stages.map((s) => ({
        name: s.name, line: s.line, spec: s.spec, lengthDays: s.lengthDays,
        start: s.start || null, end: s.end || null, days: s.start && s.end ? spanDays(s.start, s.end) : null,
        tasks: s.tasks.map((t) => ({ title: t.title, line: t.line, important: t.important, pinned: t.pinned, estimate: t.estimate, weight: t.weight, done: t.done, box: t.box || null, due: t.due || null })),
      })),
    };
    if (rough) out.rough = true;
    return out;
  }

  // ---------- scheduling ----------
  function schedule(plan, today, opts, warnings) {
    const locked = opts.locked || {};
    const starts = opts.starts || {};
    const stages = plan.stages;
    const isFixed = (s) => locked[s.name] || (s.range && s.range.start);
    const flex = stages.filter((s) => !isFixed(s));
    const fixedDays = stages.filter(isFixed).reduce((a, s) => {
      const r = locked[s.name] || s.range; return a + spanDays(r.start, r.end);
    }, 0);
    // stages with 'until X' have a fixed end: treat their length as "until X" when placed
    const needLen = (s) => (s.range && !s.range.start ? null : s.lengthDays);
    const noLen = flex.filter((s) => needLen(s) == null && !(s.range && !s.range.start));
    let len = new Map(flex.map((s) => [s, needLen(s)]));

    if (plan.target) {
      const available = spanDays(plan.start, plan.target) - fixedDays;
      const sumLen = flex.reduce((a, s) => a + (len.get(s) || 0), 0);
      if (noLen.length) {
        const leftover = available - sumLen;
        if (leftover >= noLen.length) {
          const each = Math.floor(leftover / noLen.length);
          noLen.forEach((s, i) => len.set(s, each + (i === noLen.length - 1 ? leftover - each * noLen.length : 0)));
        } else noLen.forEach((s) => len.set(s, 1));
      }
      const sized = flex.filter((s) => len.get(s) != null);
      const needed = sized.reduce((a, s) => a + len.get(s), 0);
      if (needed > available && sized.length) {
        const extendTarget = addDays(plan.start, needed + fixedDays - 1);
        warnings.push({ line: stages[0] ? stages[0].line : 1, code: 'no-fit', msg: `Stages need ${needed} days, ${available} available.`, fix: { squeeze: true, extendTarget } });
        if (opts.fit === 'extend') {
          plan.target = extendTarget;
        } else {
          const requested = new Map(sized.map((s) => [s, len.get(s)]));
          let total = 0;
          sized.forEach((s) => { const v = Math.max(1, Math.floor(len.get(s) * available / needed)); len.set(s, v); total += v; });
          const last = sized[sized.length - 1];
          len.set(last, Math.max(1, len.get(last) + (available - total)));
          sized.forEach((s) => {
            if (len.get(s) < requested.get(s) / 2) warnings.push({ line: s.line, code: 'stage-short', msg: `${s.name} drops from ${requested.get(s)} to ${len.get(s)} days.` });
          });
        }
      }
    } else if (noLen.length) {
      noLen.forEach((s) => len.set(s, 7));
      warnings.push({ line: noLen[0].line, code: 'default-length', msg: 'No target or stage lengths: each stage gets 1 week.' });
    }

    let cursor = plan.start;
    stages.forEach((s) => {
      if (locked[s.name]) { s.start = locked[s.name].start; s.end = locked[s.name].end; }
      else if (s.range && s.range.start) { s.start = s.range.start; s.end = s.range.end; }
      else if (s.range && !s.range.start) { s.start = cursor; s.end = s.range.end < cursor ? cursor : s.range.end; }
      else {
        // opts.starts: stages already under way keep their start date when the plan is edited
        if (starts[s.name]) cursor = starts[s.name];
        s.start = cursor; s.end = addDays(cursor, Math.max(1, len.get(s) || 7) - 1);
      }
      cursor = addDays(s.end, 1);
    });
    if (!plan.target) plan.target = stages.length ? stages[stages.length - 1].end : plan.start;

    stages.forEach((s) => spreadTasks(s, warnings));

    const count = stages.reduce((a, s) => a + s.tasks.length, 0);
    if (count > 200) warnings.push({ line: 1, code: 'large-plan', msg: 'Large plan. Consider splitting it.' });
    if (spanDays(plan.start, plan.target) > 366) warnings.push({ line: 1, code: 'long-plan', msg: 'This plan runs for more than a year.' });
  }

  /** Give each unpinned task a soft due date spaced by weight across the stage. */
  function spreadTasks(stage, warnings) {
    const days = spanDays(stage.start, stage.end);
    const free = stage.tasks.filter((t) => !t.pinned);
    const total = free.reduce((a, t) => a + (t.weight || 1), 0) || 1;
    let cum = 0;
    free.forEach((t) => { cum += t.weight || 1; t.due = addDays(stage.start, Math.max(1, Math.ceil(cum / total * days)) - 1); });
    stage.tasks.filter((t) => t.pinned).forEach((t) => {
      t.due = t.pinned;
      if (warnings && (t.pinned < stage.start || t.pinned > stage.end)) {
        warnings.push({ line: t.line, code: 'pin-outside', msg: `Line ${t.line}: ${fmtShort(t.pinned)} is outside ${stage.name} (${fmtShort(stage.start)}–${fmtShort(stage.end)}).` });
      }
    });
  }

  // ---------- stored form ----------
  let seq = 0;
  const uid = () => Date.now().toString(36) + (seq++).toString(36) + Math.random().toString(36).slice(2, 6);

  /** Turn a parsed plan into stored { plan, tasks }. */
  function create(parsed, now = Date.now()) {
    const planId = 'p' + uid();
    const plan = {
      id: planId, name: parsed.name, start: parsed.start, target: parsed.target, checkin: parsed.checkin, priority: parsed.priority,
      startExplicit: !!parsed.startExplicit, targetExplicit: !!parsed.targetExplicit,
      status: 'active', pausedAt: null, snoozedUntil: null, lastCheckin: null, createdAt: now,
      stages: parsed.stages.map((s) => ({ id: 's' + uid(), name: s.name, spec: s.spec, lengthDays: s.lengthDays, start: s.start, end: s.end, startedEarly: false })),
    };
    const tasks = [];
    parsed.stages.forEach((s, si) => s.tasks.forEach((t, ti) => tasks.push(taskFrom(t, plan, plan.stages[si].id, ti, now))));
    return { plan, tasks };
  }
  function taskFrom(t, plan, stageId, order, now) {
    return {
      id: 't' + uid(), title: t.title, deadline: t.due, time: null, important: !!t.important, done: !!t.done,
      doneAt: t.done ? now : null, createdAt: now, planId: plan.id, stageId, order,
      pinned: t.pinned || null, estimate: t.estimate == null ? null : t.estimate, weight: t.weight || 1,
    };
  }

  const planTasks = (plan, tasks) => tasks.filter((t) => t.planId === plan.id && !t.deleted);
  const stageTasks = (plan, tasks, stageId) => planTasks(plan, tasks).filter((t) => t.stageId === stageId).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  // ---------- text round-trip ----------
  function fmtEst(e) {
    if (e == null) return '';
    if (e >= 1 && Number.isInteger(e)) return ` ~${e}d`;
    if (e % 7 === 0) return ` ~${e / 7}w`;
    return ` ~${Math.round(e * 8 * 10) / 10}h`;
  }
  function toText(plan, tasks, { template = false } = {}) {
    const out = [`Plan: ${plan.name}`];
    if (!template && plan.startExplicit) out.push(`Start: ${fmtDate(plan.start)}`);
    if (!template && (plan.targetExplicit || plan.target) && plan.targetExplicit !== false) out.push(`Target: ${fmtDate(plan.target)}`);
    if (plan.checkin) out.push(`Check-in: ${DAYS[plan.checkin.weekday][0].toUpperCase() + DAYS[plan.checkin.weekday].slice(1)} ${fmtTime(plan.checkin.time)}`);
    if (plan.priority === 'high') out.push('Priority: high');
    plan.stages.forEach((s) => {
      out.push('');
      out.push(`# ${s.name}${s.spec ? ' | ' + s.spec : ''}`);
      stageTasks(plan, tasks, s.id).forEach((t) => {
        let line = '- ' + (!template && t.done ? '[x] ' : '') + t.title;
        if (t.important && plan.priority !== 'high') line += ' !';
        if (!template && t.pinned) line += ` @${fmtDate(t.pinned)}`;
        line += fmtEst(t.estimate);
        out.push(line);
      });
    });
    return out.join('\n') + '\n';
  }
  const templateText = (plan, tasks) => toText(plan, tasks, { template: true });

  // ---------- visibility & progress ----------
  function visible(task, plan, today) {
    if (!plan || !task.planId) return true;
    if (plan.status && plan.status !== 'active') return false;
    const st = plan.stages.find((s) => s.id === task.stageId);
    if (!st) return true;
    return st.start <= today || !!st.startedEarly;
  }

  function currentStage(plan, tasks, today) {
    const open = (s) => stageTasks(plan, tasks, s.id).some((t) => !t.done);
    const started = (s) => s.start <= today || s.startedEarly;
    return plan.stages.find((s) => started(s) && open(s))
      || plan.stages.find((s) => started(s) && s.end >= today)
      || plan.stages.find((s) => open(s))
      || plan.stages[plan.stages.length - 1] || null;
  }

  function progress(plan, tasks, today) {
    const pts = planTasks(plan, tasks);
    const total = pts.reduce((a, t) => a + (t.weight || 1), 0);
    const doneW = pts.filter((t) => t.done).reduce((a, t) => a + (t.weight || 1), 0);
    const pct = total ? Math.round(100 * doneW / total) : 0;
    const cs = currentStage(plan, tasks, today);
    const csTasks = cs ? stageTasks(plan, tasks, cs.id) : [];
    const openTasks = csTasks.filter((t) => !t.done);
    const openW = openTasks.reduce((a, t) => a + (t.weight || 1), 0);
    const daysLeft = cs ? Math.max(0, diffDays(today, cs.end) + 1) : 0;
    const csStarted = cs && (cs.start <= today || cs.startedEarly);
    const slipped = !!(cs && openTasks.length && csStarted && (cs.end < today || openW > daysLeft));
    const expected = pts.filter((t) => t.deadline && t.deadline < today).reduce((a, t) => a + (t.weight || 1), 0);
    const diff = doneW - expected;
    let status = diff < -1 ? 'behind' : diff > 1 ? 'ahead' : 'on-track';
    if (slipped) status = 'behind';
    if (total && doneW >= total) status = 'done';
    if (plan.status === 'paused') status = 'paused';
    return {
      pct, status, slipped,
      currentStageId: cs ? cs.id : null, currentStageName: cs ? cs.name : null,
      tasksLeft: openTasks.length, daysLeft,
      perDay: Math.round(openTasks.length / Math.max(daysLeft, 1) * 10) / 10,
      doneWeight: doneW, totalWeight: total,
    };
  }

  /** Re-spread the open, unpinned tasks of a stage across its dates (done tasks keep their dates). */
  function respread(plan, tasks, stageId, fromDate) {
    const st = plan.stages.find((s) => s.id === stageId);
    if (!st) return tasks;
    const start = fromDate && fromDate > st.start ? fromDate : st.start;
    const list = stageTasks(plan, tasks, stageId).filter((t) => !t.done && !t.pinned);
    const days = Math.max(1, spanDays(start, st.end < start ? start : st.end));
    const total = list.reduce((a, t) => a + (t.weight || 1), 0) || 1;
    let cum = 0;
    const dues = new Map();
    list.forEach((t) => { cum += t.weight || 1; dues.set(t.id, addDays(start, Math.max(1, Math.ceil(cum / total * days)) - 1)); });
    return tasks.map((t) => (dues.has(t.id) ? { ...t, deadline: dues.get(t.id) } : t));
  }

  // ---------- quick add: "+plan / stage: task" ----------
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const sing = (w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
  /** Does a typed short name match a full name? Exact, substring, or every typed word starts a word of the name. */
  function nameScore(query, name) {
    const q = norm(query), n = norm(name);
    if (!q) return 0;
    if (q === n) return 3;
    if (n.includes(q)) return 2;
    const nw = n.split(' ').map(sing);
    return q.split(' ').map(sing).every((w) => nw.some((x) => x.startsWith(w))) ? 1 : 0;
  }
  function bestMatches(query, list, nameOf) {
    const scored = list.map((x) => [x, nameScore(query, nameOf(x))]).filter(([, sc]) => sc > 0);
    if (!scored.length) return [];
    const top = Math.max(...scored.map(([, sc]) => sc));
    return scored.filter(([, sc]) => sc === top).map(([x]) => x);
  }

  function quickAdd(input, plans, tasks, today) {
    const m = String(input || '').trim().match(/^\+\s*([^:/]+?)\s*(?:\/\s*([^:]+?)\s*)?:\s*(.+)$/);
    if (!m) return { ok: false, reason: 'not-quick' };
    const live = (plans || []).filter((p) => p.status === 'active' || p.status === 'paused');
    const pm = bestMatches(m[1], live, (p) => p.name);
    if (!pm.length) return { ok: false, reason: 'no-plan', query: m[1] };
    if (pm.length > 1) return { ok: false, reason: 'ambiguous-plan', matches: pm.map((p) => p.name) };
    const plan = pm[0];
    let stage;
    if (m[2]) {
      const sm = bestMatches(m[2], plan.stages, (s) => s.name);
      if (!sm.length) return { ok: false, reason: 'no-stage', planId: plan.id, query: m[2], matches: plan.stages.map((s) => s.name) };
      if (sm.length > 1) return { ok: false, reason: 'ambiguous-stage', planId: plan.id, matches: sm.map((s) => s.name) };
      stage = sm[0];
    } else stage = currentStage(plan, tasks || [], today);
    if (!stage) return { ok: false, reason: 'no-stage', planId: plan.id, matches: [] };
    const t = parseTaskText(m[3], today);
    if (!t.title) return { ok: false, reason: 'not-quick' };
    if (t.badPin) return { ok: false, reason: 'bad-date', planId: plan.id, query: t.badPin };
    return {
      ok: true, planId: plan.id, stageId: stage.id, planName: plan.name, stageName: stage.name,
      title: t.title, important: t.important || plan.priority === 'high', pinned: t.pinned, estimate: t.estimate,
    };
  }

  // ---------- finishing a stage early ----------
  /** The next stage that hasn't started yet becomes current today. Later stages move earlier by the days saved;
   *  the target stays, so the saved days become slack at the end. */
  function startNextNow(plan, tasks, today) {
    const idx = plan.stages.findIndex((s) => s.start > today && !s.startedEarly);
    if (idx < 0) return { plan, tasks };
    const delta = diffDays(today, plan.stages[idx].start); // days saved
    const stages = plan.stages.map((s, i) => {
      if (i < idx - 1) return { ...s };
      if (i === idx - 1) {
        const end = addDays(today, -1);
        return { ...s, end: end >= s.start ? (end < s.end ? end : s.end) : s.start };
      }
      if (i === idx) return { ...s, start: today, end: addDays(s.end, -delta), startedEarly: true };
      return { ...s, start: addDays(s.start, -delta), end: addDays(s.end, -delta) };
    });
    const out = { ...plan, stages };
    const later = new Set(stages.slice(idx + 1).map((s) => s.id));
    let ts = tasks.map((t) => (t.planId === plan.id && later.has(t.stageId) && !t.done && !t.pinned && t.deadline
      ? { ...t, deadline: addDays(t.deadline, -delta) } : t));
    ts = respread(out, ts, stages[idx].id, today);
    return { plan: out, tasks: ts };
  }

  // ---------- editing: merge the edited text into the stored plan ----------
  /** Keeps task ids and done state for lines that still exist (matched by title), adds new lines, drops removed
   *  lines. Returns only this plan's tasks. */
  function merge(oldPlan, oldTasks, parsed, today, now = Date.now()) {
    const mine = planTasks(oldPlan, oldTasks);
    const used = new Set();
    const oldStageByName = new Map(oldPlan.stages.map((s) => [norm(s.name), s]));
    const stages = parsed.stages.map((s) => {
      const o = oldStageByName.get(norm(s.name));
      if (o) oldStageByName.delete(norm(s.name));
      return { id: o ? o.id : 's' + uid(), name: s.name, spec: s.spec, lengthDays: s.lengthDays, start: s.start, end: s.end,
        startedEarly: !!(o && o.startedEarly && s.start <= (o.start || s.start)) };
    });
    const plan = {
      ...oldPlan, name: parsed.name, start: parsed.start, target: parsed.target, checkin: parsed.checkin, priority: parsed.priority,
      startExplicit: !!parsed.startExplicit, targetExplicit: !!parsed.targetExplicit, stages,
    };
    const summary = { added: 0, removed: 0, moved: [] };
    const out = [];
    parsed.stages.forEach((ps, si) => {
      const stageId = stages[si].id;
      ps.tasks.forEach((pt, order) => {
        const key = norm(pt.title);
        const cands = mine.filter((t) => !used.has(t.id) && norm(t.title) === key);
        const old = cands.find((t) => t.stageId === stageId) || cands[0];
        if (old) {
          used.add(old.id);
          if (old.stageId !== stageId && !summary.moved.includes(ps.name)) summary.moved.push(ps.name);
          // [x] marks done, an explicit [ ] un-ticks, a bare line keeps whatever the task already was
          const done = pt.box === ' ' ? false : !!(pt.done || old.done);
          out.push({
            ...old, title: pt.title, important: !!pt.important, pinned: pt.pinned || null,
            estimate: pt.estimate == null ? null : pt.estimate, weight: pt.weight || 1, stageId, order,
            done, doneAt: done ? (old.done ? old.doneAt : now) : null,
            deadline: done && old.done ? old.deadline : pt.due,
          });
        } else {
          summary.added++;
          out.push(taskFrom(pt, plan, stageId, order, now));
        }
      });
    });
    summary.removed = mine.filter((t) => !used.has(t.id)).length;
    return { plan, tasks: out, summary };
  }

  // ---------- falling behind: slip choices ----------
  /** Next check-in date strictly after today, or null when the plan has no check-in. */
  function nextCheckin(plan, today) {
    if (!plan.checkin) return null;
    const d = (plan.checkin.weekday - weekdayOf(today) + 7) % 7 || 7;
    return addDays(today, d);
  }
  const shiftStage = (s, n) => ({ ...s, start: addDays(s.start, n), end: addDays(s.end, n) });
  /** Shift open, unpinned task dates of the given stages by n days. */
  function shiftTasks(plan, tasks, stageIds, n) {
    const ids = new Set(stageIds);
    return tasks.map((t) => (t.planId === plan.id && ids.has(t.stageId) && !t.done && !t.pinned && t.deadline
      ? { ...t, deadline: addDays(t.deadline, n) } : t));
  }

  /** choice: 'push' (move later stages and the target), 'squeeze' (keep the target, shrink later stages),
   *  'move' (carry the open tasks into the next stage), 'later' (hide the warning until the next check-in). */
  function applySlip(plan, tasks, choice, today) {
    if (choice === 'later') {
      return { plan: { ...plan, snoozedUntil: nextCheckin(plan, today) || addDays(today, 7) }, tasks };
    }
    const cs = currentStage(plan, tasks, today);
    if (!cs) return { plan, tasks };
    const idx = plan.stages.findIndex((s) => s.id === cs.id);
    const open = stageTasks(plan, tasks, cs.id).filter((t) => !t.done);
    const next = plan.stages[idx + 1];
    if (choice === 'move' && next) {
      const order0 = Math.max(-1, ...stageTasks(plan, tasks, next.id).map((t) => t.order ?? 0)) + 1;
      const moving = new Map(open.map((t, i) => [t.id, i]));
      let ts = tasks.map((t) => (moving.has(t.id) ? { ...t, stageId: next.id, order: order0 + moving.get(t.id), pinned: null } : t));
      const out = { ...plan, snoozedUntil: null };
      ts = respread(out, ts, next.id, today > next.start ? today : next.start);
      return { plan: out, tasks: ts };
    }
    const openW = open.reduce((a, t) => a + (t.weight || 1), 0);
    let newEnd = addDays(today, Math.max(1, openW) - 1);
    if (newEnd < cs.end) newEnd = cs.end;
    const shift = diffDays(cs.end, newEnd);
    const later = plan.stages.slice(idx + 1);
    let stages, target = plan.target;
    if (choice === 'squeeze' && later.length) {
      const avail = Math.max(later.length, diffDays(newEnd, plan.target));
      const need = later.reduce((a, s) => a + spanDays(s.start, s.end), 0);
      const lens = later.map((s) => Math.max(1, Math.floor(spanDays(s.start, s.end) * avail / need)));
      lens[lens.length - 1] = Math.max(1, lens[lens.length - 1] + avail - lens.reduce((a, b) => a + b, 0));
      let cursor = addDays(newEnd, 1);
      const squeezed = later.map((s, i) => { const st = { ...s, start: cursor, end: addDays(cursor, lens[i] - 1) }; cursor = addDays(st.end, 1); return st; });
      stages = [...plan.stages.slice(0, idx), { ...cs, end: newEnd }, ...squeezed];
      if (addDays(cursor, -1) > target) target = addDays(cursor, -1);
    } else {
      stages = [...plan.stages.slice(0, idx), { ...cs, end: newEnd }, ...later.map((s) => shiftStage(s, shift))];
      target = addDays(plan.target, shift);
    }
    const out = { ...plan, stages, target, snoozedUntil: null };
    let ts = tasks;
    if (choice === 'squeeze') stages.slice(idx + 1).forEach((s) => { ts = respread(out, ts, s.id); });
    else ts = shiftTasks(plan, ts, later.map((s) => s.id), shift);
    ts = respread(out, ts, cs.id, today);
    return { plan: out, tasks: ts };
  }

  // ---------- pause / resume ----------
  function pause(plan, today) {
    return { plan: { ...plan, status: 'paused', pausedAt: today } };
  }
  /** Unfinished stages, the target and open task dates move later by the days spent paused. */
  function resume(plan, tasks, today) {
    const n = plan.pausedAt ? Math.max(0, diffDays(plan.pausedAt, today)) : 0;
    const from = plan.pausedAt || today;
    const moved = plan.stages.filter((s) => s.end >= from).map((s) => s.id);
    const stages = plan.stages.map((s) => (moved.includes(s.id) ? shiftStage(s, n) : s));
    const out = { ...plan, status: 'active', pausedAt: null, stages, target: addDays(plan.target, n) };
    return { plan: out, tasks: n ? shiftTasks(plan, tasks, moved, n) : tasks };
  }

  const Plans = {
    parse, create, toText, templateText, visible, progress, currentStage, respread,
    planTasks, stageTasks, quickAdd, startNextNow, merge, nameScore, applySlip, pause, resume, nextCheckin,
    _d: { addDays, diffDays, spanDays, readDate, fmtShort, fmtDate, weekdayOf, uid, parseTaskText, taskFrom },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Plans;
  else root.Plans = Plans;
})(typeof window !== 'undefined' ? window : globalThis);
