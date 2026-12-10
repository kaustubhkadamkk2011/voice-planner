/* Voice Planner: Plans UI (panel, cards, editor, daily-list integration).
 * Uses window.Plans (pure logic in plans.js) and window.App (state, save, render, toast from app.js).
 * Later features plug in through PlansUI.ext so this file stays the single owner of the plans DOM.
 */
(function () {
  const P = window.Plans;
  if (!P || !window.App) return;
  const A = window.App;
  const { addDays, diffDays, spanDays, fmtShort, fmtDate } = P._d;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = A.esc;
  const today = () => A.todayStr();
  const plans = () => A.state.plans || (A.state.plans = []);
  const tasks = () => A.state.tasks;
  const active = () => plans().filter((p) => p.status === 'active' || p.status === 'paused');
  const byId = (id) => plans().find((p) => p.id === id);
  const STATUS = { 'on-track': 'On track', ahead: 'Ahead', behind: 'Behind', paused: 'Paused', done: 'Done' };

  // Extension points for later milestones (quick-add, slip handling, check-ins, templates ...)
  const ext = {
    extras: [],        // (plan, prog) => html shown under the card head (banners, check-in card)
    stageButtons: [],  // (plan, stage, prog) => html buttons on a stage row
    actionButtons: [], // (plan) => html buttons in the card's action row
    afterToggle: [],   // (task, plan) => true when the hook showed its own toast
    notices: [],       // () => html shown above the plan list
  };
  const actions = {};   // data-act name -> (plan, button) => void
  const openCards = new Set();

  // ---------- helpers used by app.js ----------
  const shortName = (s, n = 18) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  function badge(t, plan) {
    const st = plan.stages.find((s) => s.id === t.stageId);
    return `◆ ${shortName(plan.name)}${st ? ' · ' + shortName(st.name, 14) : ''}`;
  }
  function stageIndex(plan, stageId) { return plan.stages.findIndex((s) => s.id === stageId); }
  function hasNextStage(t, plan) { const i = stageIndex(plan, t.stageId); return i >= 0 && i < plan.stages.length - 1; }

  /** Carried-over plan task → next stage, spread into that stage's remaining days. */
  function moveToNextStage(t) {
    const plan = byId(t.planId);
    if (!plan || !hasNextStage(t, plan)) return;
    const next = plan.stages[stageIndex(plan, t.stageId) + 1];
    const prev = { stageId: t.stageId, deadline: t.deadline, order: t.order };
    t.stageId = next.id;
    t.order = Math.max(-1, ...P.stageTasks(plan, tasks(), next.id).map((x) => x.order ?? 0)) + 1;
    t.pinned = null;
    A.state.tasks = P.respread(plan, tasks(), next.id, today());
    A.save();
    A.toast(`Moved “${esc(t.title)}” to ${esc(next.name)}`, [['Undo', () => {
      const x = tasks().find((y) => y.id === t.id); if (x) Object.assign(x, prev); A.save();
    }]]);
  }

  /** Days with a plan marker on the calendar: stage ends and the target of active plans. */
  function markerDays() {
    const m = new Map();
    const add = (d, label) => { if (!m.has(d)) m.set(d, []); m.get(d).push(label); };
    plans().filter((p) => p.status === 'active').forEach((p) => {
      p.stages.forEach((s) => add(s.end, `${p.name}: ${s.name} ends`));
      add(p.target, `${p.name}: target`);
    });
    return m;
  }

  /** Stage ends (and targets) shown in "Upcoming important". */
  function upcomingItems(from, to) {
    const out = [];
    plans().filter((p) => p.status === 'active').forEach((p) => {
      const pts = tasks();
      p.stages.forEach((s, i) => {
        if (s.end < from || s.end > to) return;
        const left = P.stageTasks(p, pts, s.id).filter((t) => !t.done).length;
        if (!left && i < p.stages.length - 1) return; // finished stages don't need a reminder
        const last = i === p.stages.length - 1 && s.end === p.target;
        out.push({ kind: 'plan', id: p.id, title: last ? `${p.name} target` : `${s.name} ends`, sub: `${p.name}${left ? ` · ${left} left` : ''}`, date: s.end, time: null, important: true });
      });
      if (p.target >= from && p.target <= to && !p.stages.some((s) => s.end === p.target)) {
        out.push({ kind: 'plan', id: p.id, title: `${p.name} target`, sub: p.name, date: p.target, time: null, important: true });
      }
    });
    return out;
  }

  // ---------- panel ----------
  function timelineHTML(plan, prog) {
    const t = today();
    const first = plan.stages[0] ? plan.stages[0].start : plan.start;
    const lastEnd = plan.stages.reduce((a, s) => (s.end > a ? s.end : a), plan.target);
    const span = Math.max(1, spanDays(first, lastEnd));
    const segs = plan.stages.map((s) => {
      const cls = s.id === prog.currentStageId ? 'cur' : s.end < t ? 'past' : 'future';
      const open = P.stageTasks(plan, tasks(), s.id);
      const done = open.length && open.every((x) => x.done);
      return `<span class="plan-seg ${cls}${done ? ' done' : ''}" style="flex-grow:${spanDays(s.start, s.end)}" title="${esc(s.name)}: ${fmtShort(s.start)} – ${fmtShort(s.end)}"><em>${esc(s.name)}</em></span>`;
    }).join('');
    const pos = Math.min(100, Math.max(0, (diffDays(first, t) + 0.5) / span * 100));
    return `<div class="plan-timeline" aria-hidden="true">${segs}<i class="plan-today" style="left:${pos.toFixed(2)}%"></i></div>`;
  }

  function paceText(plan, prog) {
    if (plan.status === 'paused') return `Paused since ${fmtShort(plan.pausedAt || today())}`;
    if (prog.status === 'done') return 'All tasks done';
    if (!prog.currentStageName) return '';
    const cs = plan.stages.find((s) => s.id === prog.currentStageId);
    if (cs && cs.start > today() && !cs.startedEarly) return `${esc(cs.name)} starts ${fmtShort(cs.start)}`;
    if (cs && !prog.tasksLeft) {
      const next = plan.stages[plan.stages.indexOf(cs) + 1];
      return `${esc(cs.name)} done${next ? ` · ${esc(next.name)} starts ${fmtShort(next.start)}` : ''}`;
    }
    return `${esc(prog.currentStageName)}: ${prog.tasksLeft} task${prog.tasksLeft === 1 ? '' : 's'} left · ${prog.daysLeft} day${prog.daysLeft === 1 ? '' : 's'}`;
  }

  function stageHTML(plan, s, prog) {
    const list = P.stageTasks(plan, tasks(), s.id);
    const done = list.filter((t) => t.done).length;
    const btns = ext.stageButtons.map((f) => f(plan, s, prog) || '').join('');
    const rows = list.map((t) => `<li class="plan-task${t.done ? ' done' : ''}" data-id="${t.id}">
        <label><input type="checkbox" ${t.done ? 'checked' : ''} aria-label="Done: ${esc(t.title)}"> <span>${esc(t.title)}</span></label>
        <small>${t.important ? '★ ' : ''}${t.deadline ? (t.pinned ? '📌 ' : '') + fmtShort(t.deadline) : ''}</small>
      </li>`).join('') || '<li class="plan-task empty">No tasks</li>';
    return `<div class="plan-stage${s.id === prog.currentStageId ? ' cur' : ''}" data-stage-id="${s.id}">
        <div class="ps-head"><b>${esc(s.name)}</b><small>${fmtShort(s.start)} – ${fmtShort(s.end)} · ${done}/${list.length}</small>${btns}</div>
        <ul>${rows}</ul>
      </div>`;
  }

  function cardHTML(plan) {
    const t = today();
    const prog = P.progress(plan, tasks(), t);
    const open = openCards.has(plan.id);
    const extras = plan.status === 'archived' ? '' : ext.extras.map((f) => f(plan, prog) || '').join('');
    const acts = ext.actionButtons.map((f) => f(plan, prog) || '').join('');
    return `<div class="plan-card st-${prog.status} ${plan.status}" data-plan-id="${plan.id}">
      <div class="plan-head" role="button" tabindex="0" aria-expanded="${open}">
        <div class="plan-top">
          <span class="plan-name">${esc(plan.name)}</span>
          <span class="plan-target">by ${fmtShort(plan.target)}</span>
          <span class="plan-status">${STATUS[prog.status] || prog.status}</span>
        </div>
        ${timelineHTML(plan, prog)}
        <div class="plan-meta"><span class="plan-progress">${prog.pct}%</span><span class="plan-pace">${paceText(plan, prog)}</span></div>
      </div>
      ${extras}
      <div class="plan-detail"${open ? '' : ' hidden'}>
        ${plan.stages.map((s) => stageHTML(plan, s, prog)).join('')}
        ${acts ? `<div class="plan-actions">${acts}</div>` : ''}
      </div>
    </div>`;
  }

  function renderPanel() {
    const list = $('#plansList');
    if (!list) return;
    const act = active();
    $('#plansNotice').innerHTML = ext.notices.map((f) => f() || '').join('');
    list.innerHTML = act.length ? act.map(cardHTML).join('')
      : '<p class="empty plans-empty">No plans yet. Write a long-term goal (interview prep, a course, a side project) in stages and its tasks show up here day by day.</p>';
    const arch = plans().filter((p) => p.status === 'archived');
    $('#plansArchivedWrap').hidden = !arch.length;
    $('#plansArchivedCount').textContent = arch.length || '';
    $('#plansArchived').innerHTML = arch.map(cardHTML).join('');
  }

  function renderPlanToday() {
    const el = $('#planToday');
    if (!el) return;
    const t = today();
    const lines = plans().filter((p) => p.status === 'active').map((p) => {
      const prog = P.progress(p, tasks(), t);
      const cs = p.stages.find((s) => s.id === prog.currentStageId);
      if (!cs || prog.status === 'done') return '';
      const open = P.stageTasks(p, tasks(), cs.id).filter((x) => !x.done && (cs.start <= t || cs.startedEarly));
      if (!open.length) return '';
      const due = open.filter((x) => x.deadline && x.deadline <= t);
      const pick = due.length ? due : [open.slice().sort((a, b) => (a.deadline || '9').localeCompare(b.deadline || '9'))[0]];
      const what = pick.slice(0, 2).map((x) => `“${esc(x.title)}”`).join(', ') + (pick.length > 2 ? ` +${pick.length - 2}` : '');
      const when = due.length ? 'today' : `next, due ${fmtShort(pick[0].deadline)}`;
      return `<button class="pt-line" data-plan="${p.id}"><b>${esc(p.name)}</b> · ${esc(cs.name)}: ${what} <small>${when}</small></button>`;
    }).filter(Boolean);
    el.hidden = !lines.length;
    el.innerHTML = lines.length ? `<div class="pt-title">Plan today</div>${lines.join('')}` : '';
  }

  function render() { renderPanel(); renderPlanToday(); }

  function focus(planId) {
    const plan = byId(planId);
    if (!plan) return;
    if (plan.status === 'archived') $('#plansArchivedWrap').open = true;
    openCards.add(planId);
    renderPanel();
    const card = document.querySelector(`.plan-card[data-plan-id="${planId}"]`);
    if (card) { card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); card.classList.add('flash'); setTimeout(() => card.classList.remove('flash'), 1200); }
  }

  /** Called after a plan task is ticked anywhere. Returns true if a hook showed its own toast. */
  function afterToggle(t) {
    const plan = byId(t.planId);
    if (!plan) return false;
    let handled = false;
    for (const f of ext.afterToggle) handled = f(t, plan) || handled;
    return handled;
  }

  function onPanelClick(e) {
    const card = e.target.closest('.plan-card');
    if (!card) return;
    const plan = byId(card.dataset.planId);
    if (!plan) return;
    const btn = e.target.closest('button[data-act]');
    if (btn && actions[btn.dataset.act]) { e.preventDefault(); actions[btn.dataset.act](plan, btn); return; }
    if (e.target.closest('.plan-head')) {
      if (openCards.has(plan.id)) openCards.delete(plan.id); else openCards.add(plan.id);
      renderPanel();
    }
  }
  function onPanelChange(e) {
    const box = e.target.closest('.plan-task input[type=checkbox]');
    if (!box) return;
    const t = tasks().find((x) => x.id === box.closest('.plan-task').dataset.id);
    if (!t) return;
    t.done = box.checked;
    t.doneAt = t.done ? Date.now() : null;
    A.save();
    const handled = afterToggle(t);
    if (t.done && !handled) A.toast(`Done: “${esc(t.title)}”`, [['Undo', () => { t.done = false; t.doneAt = null; A.save(); }]]);
  }

  // ---------- editor ----------
  const editor = { mode: 'new', planId: null, baseline: '', fit: null, parsed: null, timer: null, confirmDiscard: false };

  function openEditor({ mode = 'new', planId = null, text = '', title } = {}) {
    Object.assign(editor, { mode, planId, baseline: text, fit: null, parsed: null, confirmDiscard: false });
    $('#planDlgTitle').textContent = title || (mode === 'edit' ? 'Edit plan' : 'New plan');
    $('#planText').value = text;
    $('#planCancelBtn').textContent = 'Cancel';
    $('#planDlgMsg').textContent = '';
    $('#planTemplate').value = '';
    if (PlansUI.fillTemplates) PlansUI.fillTemplates();
    $('#planTemplate').closest('.tpl-pick').hidden = mode === 'edit';
    updatePreview();
    const dlg = $('#planDlg');
    if (!dlg.open) dlg.showModal();
    $('#planText').focus();
  }

  function parseNow() {
    const opts = {};
    if (editor.fit) opts.fit = editor.fit;
    if (editor.mode === 'edit' && PlansUI.editOpts) Object.assign(opts, PlansUI.editOpts(byId(editor.planId)));
    return P.parse($('#planText').value, today(), opts);
  }

  function updatePreview() {
    const text = $('#planText').value;
    const out = $('#planPreview');
    if (!text.trim()) {
      out.innerHTML = '<p class="muted small">Start typing. The schedule appears here as you write.</p>';
      $('#planSaveBtn').disabled = true;
      editor.parsed = null;
      return;
    }
    const r = parseNow();
    editor.parsed = r;
    const msgs = [
      ...r.errors.map((m) => `<div class="pv-msg error" data-line="${m.line}">⚠ ${esc(m.msg)}</div>`),
      ...r.warnings.map((w) => {
        let fix = '';
        if (w.code === 'no-fit' && w.fix) {
          fix = ` <button type="button" class="mini" data-fix="squeeze"${editor.fit !== 'extend' ? ' aria-pressed="true"' : ''}>Squeeze stages to fit</button>`
              + ` <button type="button" class="mini" data-fix="extend" data-date="${w.fix.extendTarget}">Move target to ${fmtShort(w.fix.extendTarget)}</button>`;
        }
        return `<div class="pv-msg warning" data-line="${w.line}" data-code="${w.code}">${esc(w.msg)}${fix}</div>`;
      }),
    ].join('');
    let body = '';
    const p = r.plan;
    if (p && !p.rough) {
      const n = p.stages.reduce((a, s) => a + s.tasks.length, 0);
      body = `<div class="pv-sum"><b>${esc(p.name)}</b> · ${fmtShort(p.start)} → ${fmtShort(p.target)} · ${spanDays(p.start, p.target)} days · ${n} task${n === 1 ? '' : 's'}</div>`
        + p.stages.map((s) => `<div class="pv-stage"><b>${esc(s.name)}</b> <span>${fmtShort(s.start)} – ${fmtShort(s.end)} · ${s.days} day${s.days === 1 ? '' : 's'} · ${s.tasks.length} task${s.tasks.length === 1 ? '' : 's'}</span></div>`).join('');
    }
    if (PlansUI.previewExtra) body += PlansUI.previewExtra(r) || '';
    out.innerHTML = msgs + body;
    $('#planSaveBtn').disabled = !!r.errors.length || !p || !!p.rough;
  }

  function onPreviewClick(e) {
    const b = e.target.closest('button[data-fix]');
    if (!b) return;
    if (b.dataset.fix === 'extend') {
      const d = b.dataset.date;
      const label = Math.abs(diffDays(today(), d)) < 300 ? fmtShort(d) : fmtDate(d);
      const ta = $('#planText');
      if (/^\s*(target|by)\s*:.*$/im.test(ta.value)) ta.value = ta.value.replace(/^(\s*)(target|by)\s*:.*$/im, `$1Target: ${label}`);
      else ta.value = ta.value.replace(/^(\s*plan\s*:.*)$/im, `$1\nTarget: ${label}`);
      editor.fit = null;
    } else editor.fit = 'squeeze';
    updatePreview();
  }

  function closeEditor() { const d = $('#planDlg'); if (d.open) d.close(); }

  function onCancel() {
    const dirty = $('#planText').value.trim() && $('#planText').value !== editor.baseline;
    if (dirty && !editor.confirmDiscard) {
      editor.confirmDiscard = true;
      $('#planDlgMsg').textContent = 'Discard your changes?';
      $('#planCancelBtn').textContent = 'Discard';
      return;
    }
    closeEditor();
  }

  function saveNew(r) {
    const { plan, tasks: newTasks } = P.create(r.plan);
    plans().push(plan);
    A.state.tasks.push(...newTasks);
    openCards.add(plan.id);
    A.save();
    closeEditor();
    const cs = plan.stages[0];
    const n = cs ? newTasks.filter((t) => t.stageId === cs.id).length : 0;
    A.toast(`${esc(plan.name)} saved${cs ? ` · ${n} task${n === 1 ? '' : 's'} in ${esc(cs.name)} this stage` : ''}`, [['Undo', () => {
      A.state.plans = plans().filter((p) => p.id !== plan.id);
      A.state.tasks = tasks().filter((t) => t.planId !== plan.id);
      A.save();
    }]]);
  }

  function onSave() {
    updatePreview();
    const r = editor.parsed;
    if (!r || r.errors.length || !r.plan || r.plan.rough) return;
    if (editor.mode === 'edit' && PlansUI.saveEdit) PlansUI.saveEdit(byId(editor.planId), r);
    else saveNew(r);
  }

  // ---------- wiring ----------
  function wire() {
    $('#newPlanBtn').addEventListener('click', () => openEditor({ mode: 'new' }));
    $('#plansPanel').addEventListener('click', onPanelClick);
    $('#plansPanel').addEventListener('change', onPanelChange);
    $('#plansPanel').addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('plan-head')) { e.preventDefault(); e.target.click(); }
    });
    $('#planToday').addEventListener('click', (e) => { const b = e.target.closest('[data-plan]'); if (b) focus(b.dataset.plan); });
    $('#planText').addEventListener('input', () => {
      editor.confirmDiscard = false; $('#planCancelBtn').textContent = 'Cancel'; $('#planDlgMsg').textContent = '';
      clearTimeout(editor.timer); editor.timer = setTimeout(updatePreview, 120);
    });
    $('#planText').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSave(); }
      if (e.key === 'Tab' && !e.shiftKey && !e.altKey) { // indent instead of leaving the box
        e.preventDefault(); const ta = e.target; const s = ta.selectionStart;
        ta.setRangeText('  ', s, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input'));
      }
    });
    $('#planPreview').addEventListener('click', onPreviewClick);
    $('#planCancelBtn').addEventListener('click', onCancel);
    $('#planSaveBtn').addEventListener('click', onSave);
    $('#planDlg').addEventListener('cancel', (e) => { // Esc
      const dirty = $('#planText').value.trim() && $('#planText').value !== editor.baseline;
      if (dirty && !editor.confirmDiscard) { e.preventDefault(); onCancel(); }
    });
  }

  const PlansUI = {
    ext, actions, render, renderPanel, focus, badge, hasNextStage, moveToNextStage, markerDays, upcomingItems, afterToggle,
    openEditor, closeEditor, updatePreview, editor, openCards, byId, active, today,
  };
  window.PlansUI = PlansUI;

  // =====================================================================================
  // M3: quick-add, editing a plan (text merge), finishing a stage early
  // =====================================================================================
  const planTasksOf = (plan) => P.planTasks(plan, tasks());
  const stageOf = (plan, id) => plan.stages.find((s) => s.id === id);
  const snapshot = (plan) => ({ plan: JSON.parse(JSON.stringify(plan)), tasks: JSON.parse(JSON.stringify(planTasksOf(plan))) });
  function restore(snap) {
    A.state.plans = plans().map((p) => (p.id === snap.plan.id ? snap.plan : p));
    if (!byId(snap.plan.id)) A.state.plans.push(snap.plan);
    const ids = new Set(snap.tasks.map((t) => t.id)); // also drops detached copies (delete with "keep tasks")
    A.state.tasks = tasks().filter((t) => t.planId !== snap.plan.id && !ids.has(t.id)).concat(snap.tasks);
    A.save();
  }
  /** Replace a plan and all its tasks in app state. */
  function applyPlan(plan, planTasksNew) {
    A.state.plans = plans().map((p) => (p.id === plan.id ? plan : p));
    A.state.tasks = tasks().filter((t) => t.planId !== plan.id).concat(planTasksNew);
  }
  PlansUI.snapshot = snapshot; PlansUI.restore = restore; PlansUI.applyPlan = applyPlan;

  // ---- quick add ("+prep / DSA: practice heaps !") through the main capture box
  const QUICK_ERR = {
    'no-plan': (r) => `No plan matches “${esc(r.query)}”`,
    'ambiguous-plan': (r) => `Which plan? ${r.matches.map(esc).join(' or ')}`,
    'no-stage': (r) => `No stage “${esc(r.query || '')}”${r.matches && r.matches.length ? ` (stages: ${r.matches.map(esc).join(', ')})` : ''}`,
    'ambiguous-stage': (r) => `Which stage? ${r.matches.map(esc).join(' or ')}`,
    'bad-date': (r) => `Couldn’t read the date “${esc(r.query)}”`,
  };
  function quickPreview(text) {
    if (!/^\s*\+/.test(text)) return null;
    const r = P.quickAdd(text, plans(), tasks(), today());
    if (r.reason === 'not-quick') return '<span class="chip">Plan task: type “+plan: task” or “+plan / stage: task”</span>';
    if (!r.ok) return `<span class="chip overdue">${(QUICK_ERR[r.reason] || (() => 'Can’t add this'))(r)}</span>`;
    const st = stageOf(byId(r.planId), r.stageId);
    const chips = ['<span class="chip type-task">◆ Plan task</span>', `<span class="chip plan-chip">→ ${esc(r.planName)} · ${esc(r.stageName)}</span>`];
    if (r.pinned) chips.push(`<span class="chip">📌 ${fmtShort(r.pinned)}</span>`);
    else if (st && st.start > today() && !st.startedEarly) chips.push(`<span class="chip">from ${fmtShort(st.start)}</span>`);
    if (r.important) chips.push('<span class="chip imp">★ Important</span>');
    chips.push(`<span class="chip">“${esc(r.title)}”</span>`);
    return chips.join('');
  }
  function quickAdd(text) {
    if (!/^\s*\+/.test(text)) return false;
    const r = P.quickAdd(text, plans(), tasks(), today());
    if (!r.ok) {
      if (r.reason === 'not-quick') return false;
      A.toast((QUICK_ERR[r.reason] || (() => 'Can’t add this'))(r));
      setTimeout(() => { const i = $('#textInput'); i.value = text; i.dispatchEvent(new Event('input')); i.focus(); }, 0); // keep the text to fix
      return true;
    }
    const plan = byId(r.planId);
    const st = stageOf(plan, r.stageId);
    const order = Math.max(-1, ...P.stageTasks(plan, tasks(), st.id).map((x) => x.order ?? 0)) + 1;
    const t = P._d.taskFrom({ title: r.title, important: r.important, pinned: r.pinned, estimate: r.estimate, weight: r.estimate || 1, due: r.pinned || st.end }, plan, st.id, order, Date.now());
    A.state.tasks.push(t);
    if (!r.pinned) A.state.tasks = P.respread(plan, tasks(), st.id, today() > st.start ? today() : st.start);
    A.save();
    const later = st.start > today() && !st.startedEarly ? ` (shows from ${fmtShort(st.start)})` : '';
    A.toast(`Added “${esc(r.title)}” to <b>${esc(plan.name)} · ${esc(st.name)}</b>${later}`, [['Undo', () => {
      A.state.tasks = tasks().filter((x) => x.id !== t.id); A.save();
    }]]);
    return true;
  }
  if (A.addCaptureHook) A.addCaptureHook({ preview: quickPreview, add: quickAdd });

  // ---- edit plan text
  ext.actionButtons.push((plan) => (plan.status === 'archived' ? '' : '<button class="mini" data-act="edit">Edit text</button>'));
  actions.edit = (plan) => openEditor({ mode: 'edit', planId: plan.id, text: P.toText(plan, planTasksOf(plan)), title: `Edit ${plan.name}` });
  PlansUI.editOpts = (plan) => {
    if (!plan) return {};
    const t = today();
    const locked = {}, starts = {};
    plan.stages.forEach((s) => {
      const list = P.stageTasks(plan, tasks(), s.id);
      if (s.end < t || (list.length && list.every((x) => x.done) && s.start <= t)) locked[s.name] = { start: s.start, end: s.end };
      else if (s.start <= t || s.startedEarly) starts[s.name] = s.start; // under way: keep its start, length may change
    });
    return { start: plan.start, locked, starts };
  };
  PlansUI.saveEdit = (plan, r) => {
    if (!plan) return;
    const snap = snapshot(plan);
    const out = P.merge(plan, tasks(), r.plan, today());
    applyPlan(out.plan, out.tasks);
    A.save();
    closeEditor();
    const bits = [];
    if (out.summary.added) bits.push(`${out.summary.added} added`);
    if (out.summary.removed) bits.push(`${out.summary.removed} removed`);
    if (out.summary.moved.length) bits.push(`moved into ${out.summary.moved.map(esc).join(', ')}`);
    A.toast(`${esc(out.plan.name)} updated${bits.length ? ' · ' + bits.join(' · ') : ''}`, [['Undo', () => restore(snap)]]);
  };
  PlansUI.previewExtra = (r) => {
    if (editor.mode !== 'edit' || !r.plan || r.plan.rough) return '';
    const plan = byId(editor.planId);
    if (!plan) return '';
    const out = P.merge(plan, tasks(), r.plan, today());
    const { added, removed, moved } = out.summary;
    if (!added && !removed && !moved.length) return '<div class="pv-diff muted small">No task changes. Done tasks keep their ticks.</div>';
    return `<div class="pv-diff small">On save: ${[added && `${added} new`, removed && `${removed} removed`, moved.length && `moved into ${moved.map(esc).join(', ')}`].filter(Boolean).join(' · ')}</div>`;
  };

  // ---- finishing a stage early
  function startNext(plan) {
    const snap = snapshot(plan);
    const out = P.startNextNow(plan, tasks(), today());
    const st = out.plan.stages.find((s) => s.start === today() && s.startedEarly);
    applyPlan(out.plan, out.tasks.filter((t) => t.planId === plan.id));
    A.save();
    A.toast(`${st ? esc(st.name) + ' starts today' : 'Next stage started'} · target still ${fmtShort(out.plan.target)}`, [['Undo', () => restore(snap)]]);
  }
  actions['start-stage'] = (plan) => startNext(plan);
  ext.stageButtons.push((plan, s) => {
    if (plan.status !== 'active') return '';
    const first = plan.stages.find((x) => x.start > today() && !x.startedEarly);
    return first && first.id === s.id ? '<button class="mini" data-act="start-stage">Start now</button>' : '';
  });
  ext.afterToggle.push((t, plan) => {
    if (!t.done) return false;
    const st = stageOf(plan, t.stageId);
    if (!st) return false;
    const all = planTasksOf(plan);
    if (all.length && all.every((x) => x.done)) {
      A.toast(`🎉 Every task in <b>${esc(plan.name)}</b> is done!`, [['Undo', () => { t.done = false; t.doneAt = null; A.save(); }]]);
      return true;
    }
    if (!P.stageTasks(plan, tasks(), st.id).every((x) => x.done)) return false;
    const i = plan.stages.indexOf(st);
    const next = plan.stages[i + 1];
    if (next && next.start > today() && !next.startedEarly) {
      A.toast(`${esc(st.name)} done, ${P._d.diffDays(today(), st.end) + 1} days early. Start ${esc(next.name)} now?`, [
        ['Start now', () => startNext(byId(plan.id))],
        ['Later', () => {}],
      ]);
      return true;
    }
    A.toast(`${esc(st.name)} done ✓`);
    return true;
  });


  // =====================================================================================
  // M4: falling behind, weekly check-in, pause/resume, archive/restore/delete, templates
  // =====================================================================================
  function commit(plan, out, msg) {
    const snap = snapshot(plan);
    applyPlan(out.plan, (out.tasks || tasks()).filter((t) => t.planId === plan.id));
    A.save();
    if (msg) A.toast(msg, [['Undo', () => restore(snap)]]);
  }

  // ---- slip banner (Flow 6)
  const snoozed = (plan) => plan.snoozedUntil && plan.snoozedUntil > today();
  ext.extras.push((plan, prog) => {
    if (plan.status !== 'active' || !prog.slipped || snoozed(plan)) return '';
    const cs = stageOf(plan, prog.currentStageId);
    const next = cs && plan.stages[plan.stages.indexOf(cs) + 1];
    const late = cs && cs.end < today() ? `ended ${fmtShort(cs.end)}` : `${prog.daysLeft} day${prog.daysLeft === 1 ? '' : 's'} left`;
    return `<div class="plan-banner" role="alert">
      <div><b>${esc(cs ? cs.name : 'This stage')} is behind:</b> ${prog.tasksLeft} task${prog.tasksLeft === 1 ? '' : 's'} open, ${late}.</div>
      <div class="pb-btns">
        <button class="mini" data-slip="push" title="Give this stage the days it needs; later stages and the target move">Push dates</button>
        <button class="mini" data-slip="squeeze" title="Keep the target; later stages get shorter">Keep target</button>
        ${next ? `<button class="mini" data-slip="move" title="Carry the open tasks into ${esc(next.name)}">Move to ${esc(next.name)}</button>` : ''}
        <button class="mini" data-slip="later">Later</button>
      </div>
    </div>`;
  });
  const SLIP_MSG = {
    push: (o) => `Dates pushed · target now ${fmtShort(o.plan.target)}`,
    squeeze: (o) => `Later stages refitted · target stays ${fmtShort(o.plan.target)}`,
    move: () => 'Open tasks moved to the next stage',
    later: (o) => `OK, I’ll remind you ${fmtShort(o.plan.snoozedUntil)}`,
  };
  function onSlip(plan, choice) {
    const out = P.applySlip(plan, tasks(), choice, today());
    commit(plan, out, SLIP_MSG[choice](out));
  }

  // ---- weekly check-in (Flow 8)
  /** Most recent check-in moment (date) that has passed, or null. */
  function dueCheckin(plan) {
    if (!plan.checkin || plan.status !== 'active') return null;
    const t = today();
    const now = new Date();
    const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    let d = addDays(t, -((P._d.weekdayOf(t) - plan.checkin.weekday + 7) % 7));
    if (d === t && hm < plan.checkin.time) d = addDays(d, -7);
    const created = new Date(plan.createdAt || 0);
    const createdDay = `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}`;
    if (d <= createdDay) return null; // first check-in comes after the day the plan was made
    if (plan.lastCheckin && plan.lastCheckin >= d) return null;
    return d;
  }
  ext.extras.push((plan, prog) => {
    const d = dueCheckin(plan);
    if (!d) return '';
    const t = today();
    const mine = planTasksOf(plan);
    const weekAgo = addDays(t, -7);
    const dayOf = (ms) => { const x = new Date(ms); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
    const done = mine.filter((x) => x.done && x.doneAt && dayOf(x.doneAt) > weekAgo).length;
    const slipped = mine.filter((x) => !x.done && x.deadline && x.deadline < t && P.visible(x, plan, t)).length;
    const nextWeek = mine.filter((x) => !x.done && x.deadline && x.deadline >= t && x.deadline < addDays(t, 7)).length;
    return `<div class="checkin-card">
      <div class="ci-title">Weekly check-in</div>
      <div class="ci-stats"><span><b>${done}</b> done this week</span><span><b>${slipped}</b> slipped</span><span><b>${nextWeek}</b> due next week</span></div>
      <div class="pb-btns">
        <button class="mini" data-checkin="ok">Looks good</button>
        <button class="mini" data-checkin="adjust">Adjust plan</button>
        <button class="mini" data-checkin="fix"${slipped ? '' : ' disabled'} title="Re-spread overdue tasks from today">Fix slipped</button>
      </div>
    </div>`;
  });
  function onCheckin(plan, choice) {
    const stamped = { ...plan, lastCheckin: today() };
    if (choice === 'fix') {
      const cs = P.currentStage(plan, tasks(), today());
      let ts = tasks();
      if (cs) ts = P.respread(stamped, ts, cs.id, today());
      commit(plan, { plan: stamped, tasks: ts }, 'Overdue tasks re-spread from today');
      return;
    }
    applyPlan(stamped, planTasksOf(plan));
    A.save();
    if (choice === 'adjust') actions.edit(byId(plan.id));
  }

  // ---- pause / resume / archive / restore (Flow 9)
  ext.actionButtons.push((plan) => {
    if (plan.status === 'archived') return '<button class="mini" data-act="restore">Restore</button><button class="mini danger" data-act="delete">Delete</button>';
    return (plan.status === 'paused' ? '<button class="mini" data-act="resume">Resume</button>' : '<button class="mini" data-act="pause">Pause</button>')
      + '<button class="mini" data-act="template">Save as template</button>'
      + '<button class="mini" data-act="archive">Archive</button>'
      + '<button class="mini danger" data-act="delete">Delete</button>';
  });
  actions.pause = (plan) => commit(plan, P.pause(plan, today()), `${esc(plan.name)} paused · its tasks are hidden until you resume`);
  actions.resume = (plan) => {
    const out = P.resume(plan, tasks(), today());
    const n = plan.pausedAt ? P._d.diffDays(plan.pausedAt, today()) : 0;
    commit(plan, out, `${esc(plan.name)} resumed${n > 0 ? ` · dates moved ${n} day${n === 1 ? '' : 's'} later` : ''}`);
  };
  actions.archive = (plan) => {
    $('#plansArchivedWrap').open = true; // show where it went; Restore is one click away
    commit(plan, { plan: { ...plan, status: 'archived', archivedAt: today() } }, `${esc(plan.name)} archived`);
  };
  actions.restore = (plan) => {
    openCards.add(plan.id);
    commit(plan, { plan: { ...plan, status: 'active', archivedAt: null } }, `${esc(plan.name)} restored`);
  };

  // ---- delete with "keep unfinished tasks" (Flow 9)
  function ensureDelDialog() {
    let d = $('#planDelDlg');
    if (d) return d;
    d = document.createElement('dialog');
    d.id = 'planDelDlg';
    d.innerHTML = `<form method="dialog">
      <h2>Delete plan?</h2>
      <p class="muted small" id="planDelText"></p>
      <label class="check"><input type="checkbox" id="planKeepTasks"> Keep unfinished tasks as normal tasks</label>
      <div class="dlg-actions"><span class="spacer"></span>
        <button type="button" class="btn" id="planDelCancel">Cancel</button>
        <button type="button" class="btn danger" id="planDelConfirm">Delete plan</button>
      </div></form>`;
    document.body.appendChild(d);
    $('#planDelCancel').addEventListener('click', () => d.close());
    $('#planDelConfirm').addEventListener('click', () => {
      const plan = byId(d.dataset.planId);
      d.close();
      if (plan) deletePlan(plan, $('#planKeepTasks').checked);
    });
    return d;
  }
  function deletePlan(plan, keep) {
    const snap = snapshot(plan);
    const mine = planTasksOf(plan);
    const kept = keep ? mine.filter((t) => !t.done).map((t) => {
      const { planId, stageId, order, pinned, estimate, weight, ...rest } = t;
      return rest;
    }) : [];
    A.state.plans = plans().filter((p) => p.id !== plan.id);
    A.state.tasks = tasks().filter((t) => t.planId !== plan.id).concat(kept);
    openCards.delete(plan.id);
    A.save();
    A.toast(`${esc(plan.name)} deleted${kept.length ? ` · ${kept.length} task${kept.length === 1 ? '' : 's'} kept` : ''}`, [['Undo', () => restore(snap)]]);
  }
  actions.delete = (plan) => {
    const d = ensureDelDialog();
    d.dataset.planId = plan.id;
    const open = planTasksOf(plan).filter((t) => !t.done).length;
    $('#planDelText').textContent = `“${plan.name}” and its ${planTasksOf(plan).length} tasks will be removed (${open} unfinished).`;
    $('#planKeepTasks').checked = false;
    d.showModal();
  };

  // ---- templates (Flow 10)
  const BUILTIN = [
    { id: 'b-interview', name: 'Interview prep (starter)', text: 'Plan: Interview prep\nTarget: in 6 weeks\nCheck-in: Sunday 7pm\n\n# DSA | 3w\n- Arrays & strings\n- Trees & graphs ~2d\n- Dynamic programming ~2d\n- 50 LeetCode mediums !\n\n# System design | 2w\n- Load balancing, caching basics\n- Design a URL shortener\n- Design a chat app\n\n# Mock interviews | 1w\n- 3 mock interviews !\n- Behavioural stories (STAR)\n' },
    { id: 'b-course', name: 'Online course', text: 'Plan: Course name\nTarget: in 8 weeks\nCheck-in: Sunday 6pm\n\n# Basics | 2w\n- Watch modules 1-3\n- Notes and flashcards\n\n# Practice | 4w\n- Weekly assignments ~2d\n- Mini project ~4d !\n\n# Wrap up | 2w\n- Revise weak topics\n- Final exam !\n' },
    { id: 'b-project', name: 'Side project', text: 'Plan: Side project\nTarget: in 2 months\nCheck-in: Saturday 10am\n\n# Plan\n- Write the one-page spec\n- Pick the stack\n\n# Build\n- Core feature ~5d !\n- Second feature ~3d\n- Tests ~2d\n\n# Launch | 1w\n- Landing page\n- Share with 10 people !\n' },
  ];
  const templates = () => A.state.templates || (A.state.templates = []);
  PlansUI.fillTemplates = () => {
    const sel = $('#planTemplate');
    const saved = templates().map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
    sel.innerHTML = '<option value="">Blank</option>'
      + (saved ? `<optgroup label="Your templates">${saved}</optgroup>` : '')
      + `<optgroup label="Starters">${BUILTIN.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</optgroup>`;
  };
  function onTemplatePick() {
    const id = $('#planTemplate').value;
    const tpl = templates().find((t) => t.id === id) || BUILTIN.find((t) => t.id === id);
    const text = tpl ? tpl.text : '';
    $('#planText').value = text;
    editor.baseline = text; // loading a template isn't an edit worth guarding
    editor.confirmDiscard = false; $('#planCancelBtn').textContent = 'Cancel'; $('#planDlgMsg').textContent = '';
    updatePreview();
    $('#planText').focus();
  }
  actions.template = (plan) => {
    const text = P.templateText(plan, planTasksOf(plan));
    const list = templates();
    const old = list.find((t) => t.name.toLowerCase() === plan.name.toLowerCase());
    if (old) { old.text = text; old.updatedAt = Date.now(); } else list.push({ id: 'm' + P._d.uid(), name: plan.name, text, createdAt: Date.now() });
    A.save();
    A.toast(`Saved “${esc(plan.name)}” as a template · pick it under “Start from” in New plan`);
  };

  // ---- wiring for M4 controls
  $('#plansPanel').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-slip], button[data-checkin]');
    if (!b) return;
    const plan = byId(b.closest('.plan-card').dataset.planId);
    if (!plan) return;
    e.stopPropagation();
    if (b.dataset.slip) onSlip(plan, b.dataset.slip); else onCheckin(plan, b.dataset.checkin);
  }, true);
  $('#planTemplate').addEventListener('change', onTemplatePick);
  PlansUI.deletePlan = deletePlan; PlansUI.dueCheckin = dueCheckin;

  wire();
  A.render();
})();
