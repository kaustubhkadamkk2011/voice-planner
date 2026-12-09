#!/usr/bin/env node
// Unit tests for voice-planner/plans.js, written against tests/plans/PLANS_DOD.md (section 1.1 contract,
// cases P-*, D-*, R-*, S-U*, V-*, Q-*, L-*). Run from /home/claude:  node tests/plans/unit.test.js
// Only node built-ins. Each test builds its own data; nothing is shared or mutated across tests.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');

// ---------------------------------------------------------------------------------------------
// Load module under test
// ---------------------------------------------------------------------------------------------
// Works in the dev workspace (voice-planner/plans.js) and in the repo (plans.js at the root).
const PLANS_PATH = process.env.PLANS_PATH || [
  path.resolve(__dirname, '../../voice-planner/plans.js'),
  path.resolve(__dirname, '../../plans.js'),
].find((p) => require('node:fs').existsSync(p)) || path.resolve(__dirname, '../../plans.js');
let Plans;
try {
  Plans = require(PLANS_PATH);
  if (!Plans || typeof Plans !== 'object' && typeof Plans !== 'function') throw new Error('module.exports is empty');
} catch (e) {
  console.log(`FAIL load: cannot require ${PLANS_PATH}: ${e && e.message}`);
  console.log('0/0 passed');
  process.exit(1);
}

// ---------------------------------------------------------------------------------------------
// Tiny runner
// ---------------------------------------------------------------------------------------------
const cases = [];
function test(name, fn) { cases.push({ name, fn }); }

// ---------------------------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------------------------
const TODAY = '2026-12-10';

// Reference plan P1, verbatim from the DoD.
const P1 = `Plan: Interview prep
Target: 15 Jan
Check-in: Sunday 7pm

# DSA | 3w
- Arrays & strings
- Sliding window, two pointers
- Trees & graphs ~2d
- 50 LeetCode mediums !

# System design | 2w
- Load balancing, caching basics
- Design a URL shortener
- Design a chat app @3 Jan

# Mock interviews | 1w
- 3 mock interviews !
- Behavioural stories (STAR)`;

// ISO date arithmetic in UTC (timezone-independent).
function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function daysBetweenInclusive(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) + 1;
}

function parseOk(text, today = TODAY, opts) {
  const r = opts === undefined ? Plans.parse(text, today) : Plans.parse(text, today, opts);
  assert.ok(r && typeof r === 'object', 'parse returned nothing');
  assert.deepEqual(r.errors, [], 'unexpected errors: ' + JSON.stringify(r.errors));
  assert.ok(r.plan, 'plan is null');
  return r;
}
const allTasks = (plan) => plan.stages.flatMap((s) => s.tasks);
const stageByName = (plan, name) => {
  const s = plan.stages.find((x) => x.name === name);
  assert.ok(s, `stage "${name}" not found; have ${plan.stages.map((x) => x.name).join(', ')}`);
  return s;
};
const hasWarning = (r, code) => (r.warnings || []).some((w) => w.code === code);

/**
 * toStored(parsedPlan, today) -> { plan, tasks }
 * Converts Plans.parse(...).plan into the stored app-state shape of DoD 1.1 "Stored shapes".
 * ASSUMED SHAPE:
 *   plan  = { id:'plan-1', name, start, target, checkin, priority, status:'active', pausedAt:null,
 *             snoozedUntil:null, lastCheckin:null, createdAt:<ms>,
 *             stages:[{ id:'plan-1-s<i>', name, spec, lengthDays, start, end, startedEarly:false }] }
 *   tasks = [{ id:'plan-1-t<j>', title, planId, stageId, deadline:<parsed due>, done, weight,
 *              important, pinned, estimate, time:null, createdAt:<ms> }]   (j counts across stages, from 1)
 * Stage `days` and per-stage `tasks` are NOT kept on stored stages (tasks live in state.tasks).
 * `idPrefix` lets a test build a second plan with distinct ids.
 */
function toStored(parsedPlan, idPrefix = 'plan-1') {
  const plan = {
    id: idPrefix,
    name: parsedPlan.name,
    start: parsedPlan.start,
    target: parsedPlan.target,
    checkin: parsedPlan.checkin ? { ...parsedPlan.checkin } : null,
    priority: parsedPlan.priority || null,
    status: 'active',
    pausedAt: null,
    snoozedUntil: null,
    lastCheckin: null,
    createdAt: 1765324800000,
    stages: [],
  };
  const tasks = [];
  let j = 0;
  parsedPlan.stages.forEach((s, i) => {
    const stageId = `${idPrefix}-s${i + 1}`;
    plan.stages.push({ id: stageId, name: s.name, spec: s.spec, lengthDays: s.lengthDays,
      start: s.start, end: s.end, startedEarly: false });
    for (const t of s.tasks) {
      j += 1;
      tasks.push({ id: `${idPrefix}-t${j}`, title: t.title, planId: idPrefix, stageId, deadline: t.due,
        done: !!t.done, weight: t.weight, important: !!t.important, pinned: t.pinned || null,
        estimate: t.estimate == null ? null : t.estimate, time: null, createdAt: 1765324800000 });
    }
  });
  return { plan, tasks };
}

// Stored P1 (default squeeze schedule from D-1) with optional titles ticked done.
function storedP1(doneTitles = [], today = TODAY) {
  const st = toStored(parseOk(P1, today).plan);
  for (const t of st.tasks) if (doneTitles.includes(t.title)) t.done = true;
  return st;
}
const taskByTitle = (tasks, title) => {
  const t = tasks.find((x) => x.title === title);
  assert.ok(t, `task "${title}" not found; have ${tasks.map((x) => x.title).join(' | ')}`);
  return t;
};
const DSA_TITLES = ['Arrays & strings', 'Sliding window, two pointers', 'Trees & graphs', '50 LeetCode mediums'];
const ALL_P1_TITLES = [...DSA_TITLES, 'Load balancing, caching basics', 'Design a URL shortener',
  'Design a chat app', '3 mock interviews', 'Behavioural stories (STAR)'];

// ---------------------------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------------------------
test('P-1 P1 parses: name, 3 stages, 9 tasks, checkin Sunday 19:00', () => {
  const r = parseOk(P1);
  assert.equal(r.plan.name, 'Interview prep');
  assert.equal(r.plan.stages.length, 3);
  assert.deepEqual(r.plan.stages.map((s) => s.name), ['DSA', 'System design', 'Mock interviews']);
  assert.equal(allTasks(r.plan).length, 9);
  assert.deepEqual(r.plan.checkin, { weekday: 0, time: '19:00' });
});

test('P-2 only Plan: required; start = today', () => {
  const r = parseOk('Plan: X\n# A\n- t');
  assert.equal(r.plan.name, 'X');
  assert.equal(r.plan.start, TODAY);
  assert.equal(r.plan.stages.length, 1);
  assert.equal(allTasks(r.plan).length, 1);
});

test('P-3 missing Plan: -> error on line 1', () => {
  const r = Plans.parse('# A\n- t', TODAY);
  assert.ok(r.errors.length >= 1, 'expected an error');
  assert.ok(r.errors.some((e) => e.line === 1), 'no error on line 1: ' + JSON.stringify(r.errors));
});

test('P-4 unreadable date Target: 31 Feb -> error on that line', () => {
  const r = Plans.parse('Plan: X\nTarget: 31 Feb\n# A\n- t', TODAY);
  assert.ok(r.errors.some((e) => e.line === 2), 'no error on line 2: ' + JSON.stringify(r.errors));
});

test('P-5 target before start -> error', () => {
  const r = Plans.parse('Plan: X\nStart: 20 Dec\nTarget: 15 Dec\n# A\n- t', TODAY);
  assert.ok(r.errors.length >= 1, 'expected an error');
});

test('P-6 stage lengths: 3w=21, 10d=10, 2 weeks=14, 1 month=30', () => {
  for (const [spec, n] of [['3w', 21], ['10d', 10], ['2 weeks', 14], ['1 month', 30]]) {
    const r = parseOk(`Plan: X\n# A | ${spec}\n- t`);
    assert.equal(r.plan.stages[0].lengthDays, n, `| ${spec}`);
  }
});

test('P-7 fixed ranges 15–31 Dec / 15-31 Dec / until 31 Dec', () => {
  for (const spec of ['15–31 Dec', '15-31 Dec']) {
    const s = parseOk(`Plan: X\n# A | ${spec}\n- t`).plan.stages[0];
    assert.equal(s.start, '2026-12-15', `start for "${spec}"`);
    assert.equal(s.end, '2026-12-31', `end for "${spec}"`);
  }
  const u = parseOk('Plan: X\n# A | until 31 Dec\n- t').plan.stages[0];
  assert.equal(u.end, '2026-12-31');
});

test('P-8 task flags ! @ ~d ~h [x]', () => {
  const r = parseOk('Plan: X\nTarget: 31 Jan\n# A | 4w\n- a !\n- b @3 Jan\n- c ~2d\n- d ~4h\n- [x] e');
  const [a, b, c, d, e] = allTasks(r.plan);
  assert.equal(a.important, true, '! -> important');
  assert.equal(b.pinned, '2027-01-03', '@3 Jan -> pinned');
  assert.equal(c.estimate, 2, '~2d estimate');
  assert.equal(c.weight, 2, '~2d weight');
  assert.equal(d.estimate, 0.5, '~4h estimate');
  assert.equal(e.done, true, '[x] -> done');
  assert.ok(!b.important && !c.done, 'flags leak onto other tasks');
});

test('P-9 comments/blank lines ignored; ##, *, 1. accepted', () => {
  const r = parseOk('Plan: X\n// comment\n\n## A\n* one\n\n1. two\n// another\n- three');
  assert.equal(r.plan.stages.length, 1);
  assert.equal(r.plan.stages[0].name, 'A');
  assert.deepEqual(r.plan.stages[0].tasks.map((t) => t.title), ['one', 'two', 'three']);
});

test('P-10 task before first # -> stage General + warning general-stage', () => {
  const r = parseOk('Plan: X\n- loose\n# A\n- t');
  const g = stageByName(r.plan, 'General');
  assert.deepEqual(g.tasks.map((t) => t.title), ['loose']);
  assert.ok(hasWarning(r, 'general-stage'), 'missing general-stage warning');
});

test('P-11 Priority: high -> every task important', () => {
  const r = parseOk('Plan: X\nPriority: high\n# A\n- a\n- b\n# B\n- c');
  assert.equal(r.plan.priority, 'high');
  for (const t of allTasks(r.plan)) assert.equal(t.important, true, t.title);
});

test('P-12 "- report by Friday" -> pinned to coming Friday 2026-12-11', () => {
  const r = parseOk('Plan: X\n# A | 2w\n- report by Friday');
  assert.equal(allTasks(r.plan)[0].pinned, '2026-12-11');
});

test('P-13 year rollover: Target: 15 Jan -> 2027-01-15', () => {
  const r = parseOk('Plan: X\nTarget: 15 Jan\n# A\n- t');
  assert.equal(r.plan.target, '2027-01-15');
});

// ---------------------------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------------------------
test('D-1 P1 no-fit warning with extendTarget 2027-01-20; default squeeze dates', () => {
  const r = parseOk(P1);
  const w = r.warnings.find((x) => x.code === 'no-fit');
  assert.ok(w, 'missing no-fit warning');
  assert.ok(w.fix, 'no-fit warning has no fix');
  assert.equal(w.fix.squeeze, true);
  assert.equal(w.fix.extendTarget, '2027-01-20');
  const exp = [['DSA', '2026-12-10', '2026-12-27', 18], ['System design', '2026-12-28', '2027-01-08', 12],
    ['Mock interviews', '2027-01-09', '2027-01-15', 7]];
  for (const [name, start, end, days] of exp) {
    const s = stageByName(r.plan, name);
    assert.deepEqual({ start: s.start, end: s.end, days: s.days }, { start, end, days }, name);
  }
  assert.equal(r.plan.target, '2027-01-15');
});

test('D-2 fit=extend keeps 21/14/7 and target 2027-01-20', () => {
  const r = parseOk(P1, TODAY, { fit: 'extend' });
  assert.deepEqual(r.plan.stages.map((s) => s.days), [21, 14, 7]);
  assert.equal(r.plan.target, '2027-01-20');
  assert.equal(r.plan.stages[0].start, '2026-12-10');
  assert.equal(r.plan.stages[2].end, '2027-01-20');
});

test('D-3 fits with slack: stages forward from start; target kept; last stage ends before target', () => {
  const r = parseOk('Plan: X\nTarget: 31 Jan\n# A | 1w\n- a\n# B | 1w\n- b');
  const [a, b] = r.plan.stages;
  assert.deepEqual([a.start, a.end, b.start, b.end], ['2026-12-10', '2026-12-16', '2026-12-17', '2026-12-23']);
  assert.equal(r.plan.target, '2027-01-31');
  assert.ok(b.end < r.plan.target);
  assert.ok(!hasWarning(r, 'no-fit'), 'unexpected no-fit');
});

test('D-4 no target, no lengths, 2 stages -> 7 days each, default-length, target = last end', () => {
  const r = parseOk('Plan: X\n# A\n- a\n# B\n- b');
  const [a, b] = r.plan.stages;
  assert.deepEqual([a.start, a.end, a.days], ['2026-12-10', '2026-12-16', 7]);
  assert.deepEqual([b.start, b.end, b.days], ['2026-12-17', '2026-12-23', 7]);
  assert.ok(hasWarning(r, 'default-length'), 'missing default-length warning');
  assert.equal(r.plan.target, '2026-12-23');
});

test('D-5 stages without length share leftover days equally, remainder to last', () => {
  // 10 Dec..19 Dec = 10 days, 3 stages -> 3,3,4
  const r = parseOk('Plan: X\nTarget: 19 Dec\n# A\n- a\n# B\n- b\n# C\n- c');
  assert.deepEqual(r.plan.stages.map((s) => [s.start, s.end]),
    [['2026-12-10', '2026-12-12'], ['2026-12-13', '2026-12-15'], ['2026-12-16', '2026-12-19']]);
  // with one fixed-length stage: A 4d, then 6 leftover days -> 3,3
  const m = parseOk('Plan: X\nTarget: 19 Dec\n# A | 4d\n- a\n# B\n- b\n# C\n- c');
  assert.deepEqual(m.plan.stages.map((s) => s.days), [4, 3, 3]);
  assert.equal(m.plan.stages[2].end, '2026-12-19');
});

test('D-6 task spreading in DSA: dues 12-13, 12-17, 12-24, 12-27', () => {
  const dsa = stageByName(parseOk(P1).plan, 'DSA');
  assert.deepEqual(dsa.tasks.map((t) => t.weight), [1, 1, 2, 1]);
  assert.deepEqual(dsa.tasks.map((t) => t.due), ['2026-12-13', '2026-12-17', '2026-12-24', '2026-12-27']);
});

test('D-7 pinned task keeps its date; pin-outside warning when outside its stage', () => {
  const r = parseOk(P1);
  const chat = stageByName(r.plan, 'System design').tasks.find((t) => t.pinned);
  assert.ok(chat, 'pinned task missing');
  assert.equal(chat.pinned, '2027-01-03');
  assert.equal(chat.due, '2027-01-03');
  assert.ok(!hasWarning(r, 'pin-outside'), 'P1 pin is inside its stage');
  const o = parseOk('Plan: X\nTarget: 31 Jan\n# A | 1w\n- t @25 Dec\n# B | 1w\n- u');
  const t = o.plan.stages[0].tasks[0];
  assert.equal(t.pinned, '2026-12-25');
  assert.equal(t.due, '2026-12-25');
  assert.ok(hasWarning(o, 'pin-outside'), 'missing pin-outside warning');
});

test('D-8 stage squeezed below half its length -> stage-short', () => {
  // 10 days available, needs 42: each stage gets ~5 of 21
  const r = parseOk('Plan: X\nTarget: 19 Dec\n# A | 3w\n- a\n# B | 3w\n- b');
  assert.ok(hasWarning(r, 'stage-short'), 'missing stage-short warning');
  assert.ok(!hasWarning(parseOk(P1), 'stage-short'), 'P1 (18/21, 12/14, 7/7) should not be stage-short');
});

test('D-9 opts.locked stage keeps its dates; later stages scheduled after it', () => {
  const r = parseOk(P1, TODAY, { locked: { DSA: { start: '2026-12-10', end: '2026-12-20' } } });
  const [dsa, sd, mock] = r.plan.stages;
  assert.equal(dsa.start, '2026-12-10');
  assert.equal(dsa.end, '2026-12-20');
  assert.equal(sd.start, '2026-12-21');
  assert.ok(mock.start > sd.end, 'Mock interviews must start after System design');
});

test('D-10 fixed-range stage never shrinks during squeeze', () => {
  const r = parseOk('Plan: X\nTarget: 20 Dec\n# A | 10-15 Dec\n- a\n# B | 2w\n- b');
  const [a, b] = r.plan.stages;
  assert.deepEqual([a.start, a.end, a.days], ['2026-12-10', '2026-12-15', 6]);
  assert.ok(b.start > a.end, 'B must start after A');
  assert.ok(b.end <= '2026-12-20', 'B must fit before target');
});

// ---------------------------------------------------------------------------------------------
// Round-trip & templates
// ---------------------------------------------------------------------------------------------
test('R-1 parse(toText(plan,tasks)) keeps names, specs, titles, !, @, ~, [x]', () => {
  const { plan, tasks } = storedP1(['Arrays & strings']);
  const text = Plans.toText(plan, tasks);
  assert.equal(typeof text, 'string');
  const r = parseOk(text);
  assert.equal(r.plan.name, 'Interview prep');
  assert.deepEqual(r.plan.stages.map((s) => s.name), plan.stages.map((s) => s.name));
  assert.deepEqual(r.plan.stages.map((s) => s.spec.trim()), plan.stages.map((s) => s.spec.trim()));
  const got = allTasks(r.plan).map((t) => ({ title: t.title, important: !!t.important, pinned: t.pinned || null,
    estimate: t.estimate == null ? null : t.estimate, done: !!t.done }));
  const want = tasks.map((t) => ({ title: t.title, important: t.important, pinned: t.pinned,
    estimate: t.estimate, done: t.done }));
  assert.deepEqual(got, want);
  assert.equal(got[0].done, true);
});

test('R-2 templateText: no Start:/Target:/@/[x]; keeps stages, specs, !, ~', () => {
  const { plan, tasks } = storedP1(['Arrays & strings']);
  const text = Plans.templateText(plan, tasks);
  assert.equal(typeof text, 'string');
  assert.ok(!/^\s*(Start|Target)\s*:/im.test(text), 'has Start:/Target: line');
  assert.ok(!text.includes('@'), 'has @');
  assert.ok(!/\[x\]/i.test(text), 'has [x]');
  assert.ok(text.includes('!'), 'lost !');
  assert.ok(text.includes('~2d'), 'lost ~2d');
  const r = parseOk(text);
  assert.deepEqual(r.plan.stages.map((s) => s.name), ['DSA', 'System design', 'Mock interviews']);
  assert.deepEqual(r.plan.stages.map((s) => s.spec.trim()), ['3w', '2w', '1w']);
  assert.equal(allTasks(r.plan).length, 9);
});

// ---------------------------------------------------------------------------------------------
// Progress & status
// ---------------------------------------------------------------------------------------------
test('S-U1 pct = done weight / total weight (tick Trees & graphs ~2d -> 20%)', () => {
  const a = storedP1();
  assert.equal(a.tasks.reduce((n, t) => n + t.weight, 0), 10, 'P1 total weight');
  assert.equal(Plans.progress(a.plan, a.tasks, TODAY).pct, 0);
  const b = storedP1(['Trees & graphs']);
  assert.equal(Plans.progress(b.plan, b.tasks, TODAY).pct, 20);
});

test('S-U2 status on-track / behind / ahead vs weight due before today', () => {
  // today 2026-12-18: DSA dues 12-13 (w1), 12-17 (w1) are before today -> 2 weight due
  const day = '2026-12-18';
  const on = storedP1(['Arrays & strings', 'Sliding window, two pointers']);        // done 2
  assert.equal(Plans.progress(on.plan, on.tasks, day).status, 'on-track');
  const onLow = storedP1(['Arrays & strings']);                                     // done 1 (within 1)
  assert.equal(Plans.progress(onLow.plan, onLow.tasks, day).status, 'on-track');
  const behind = storedP1([]);                                                       // done 0
  assert.equal(Plans.progress(behind.plan, behind.tasks, day).status, 'behind');
  const ahead = storedP1(['Arrays & strings', 'Sliding window, two pointers', 'Trees & graphs']); // done 4
  assert.equal(Plans.progress(ahead.plan, ahead.tasks, day).status, 'ahead');
});

test('S-U3 slipped when current stage end < today with open tasks', () => {
  const st = storedP1();
  const p = Plans.progress(st.plan, st.tasks, '2026-12-29');
  assert.equal(p.currentStageId, 'plan-1-s1');
  assert.equal(p.slipped, true);
  assert.equal(p.daysLeft, 0);
  assert.equal(Plans.progress(st.plan, st.tasks, TODAY).slipped, false, 'not slipped on day 1');
});

test('S-U4 current stage = first stage with open tasks whose start <= today', () => {
  const st = storedP1();
  const p = Plans.progress(st.plan, st.tasks, TODAY);
  assert.equal(p.currentStageId, 'plan-1-s1');
  assert.equal(p.daysLeft, 18);
  assert.equal(Plans.progress(st.plan, st.tasks, '2026-12-30').currentStageId, 'plan-1-s1', 'DSA still open');
  const d = storedP1(DSA_TITLES);
  assert.equal(Plans.progress(d.plan, d.tasks, '2026-12-30').currentStageId, 'plan-1-s2', 'DSA done');
});

test('S-U5 paused plan -> paused; all tasks done -> done, pct 100', () => {
  const st = storedP1();
  st.plan.status = 'paused';
  st.plan.pausedAt = TODAY;
  assert.equal(Plans.progress(st.plan, st.tasks, TODAY).status, 'paused');
  const all = storedP1(ALL_P1_TITLES);
  const p = Plans.progress(all.plan, all.tasks, TODAY);
  assert.equal(p.status, 'done');
  assert.equal(p.pct, 100);
});

// ---------------------------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------------------------
test('V-1 task in a not-yet-started stage hidden unless startedEarly', () => {
  const st = storedP1();
  const sdTask = taskByTitle(st.tasks, 'Design a URL shortener');
  assert.equal(Plans.visible(sdTask, st.plan, TODAY), false);
  st.plan.stages[1].startedEarly = true;
  assert.equal(Plans.visible(sdTask, st.plan, TODAY), true, 'startedEarly stage should show');
});

test('V-2 task in paused or archived plan hidden', () => {
  for (const status of ['paused', 'archived']) {
    const st = storedP1();
    st.plan.status = status;
    if (status === 'paused') st.plan.pausedAt = TODAY;
    assert.equal(Plans.visible(taskByTitle(st.tasks, 'Arrays & strings'), st.plan, TODAY), false, status);
  }
});

test('V-3 task in current stage or earlier unfinished stage visible', () => {
  const st = storedP1();
  assert.equal(Plans.visible(taskByTitle(st.tasks, 'Arrays & strings'), st.plan, TODAY), true, 'current stage');
  // 2026-12-29: System design has started; DSA (earlier) still has open tasks
  assert.equal(Plans.visible(taskByTitle(st.tasks, 'Sliding window, two pointers'), st.plan, '2026-12-29'), true,
    'earlier unfinished stage');
});

// ---------------------------------------------------------------------------------------------
// Quick-add
// ---------------------------------------------------------------------------------------------
test('Q-1 +Interview prep / DSA: practice heaps ! -> DSA, title, important', () => {
  const st = storedP1();
  const r = Plans.quickAdd('+Interview prep / DSA: practice heaps !', [st.plan], st.tasks, TODAY);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.planId, 'plan-1');
  assert.equal(r.stageId, 'plan-1-s1');
  assert.equal(r.title, 'practice heaps');
  assert.equal(r.important, true);
});

test('Q-2 +prep: revise OS -> current stage of plan matching "prep"', () => {
  const st = storedP1();
  const r = Plans.quickAdd('+prep: revise OS', [st.plan], st.tasks, TODAY);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.planId, 'plan-1');
  assert.equal(r.stageId, 'plan-1-s1');
  assert.equal(r.title, 'revise OS');
});

test('Q-3 +prep / mocks: mock with Rahul @18 Dec -> Mock interviews, pinned 2026-12-18', () => {
  const st = storedP1();
  const r = Plans.quickAdd('+prep / mocks: mock with Rahul @18 Dec', [st.plan], st.tasks, TODAY);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.stageId, 'plan-1-s3');
  assert.equal(r.pinned, '2026-12-18');
});

test('Q-4 ambiguous-plan with matches; no-plan; not-quick', () => {
  const a = storedP1();
  const b = toStored(parseOk('Plan: Meal prep\n# Shopping | 1w\n- buy oats').plan, 'plan-2');
  const plans = [a.plan, b.plan];
  const tasks = [...a.tasks, ...b.tasks];
  const amb = Plans.quickAdd('+prep: x', plans, tasks, TODAY);
  assert.equal(amb.ok, false);
  assert.equal(amb.reason, 'ambiguous-plan');
  assert.ok(Array.isArray(amb.matches) && amb.matches.length === 2, 'matches: ' + JSON.stringify(amb.matches));
  const none = Plans.quickAdd('+gardening: plant roses', plans, tasks, TODAY);
  assert.equal(none.ok, false);
  assert.equal(none.reason, 'no-plan');
  const nq = Plans.quickAdd('buy milk tomorrow', plans, tasks, TODAY);
  assert.equal(nq.ok, false);
  assert.equal(nq.reason, 'not-quick');
});

// ---------------------------------------------------------------------------------------------
// Slip, early start, pause, merge
// ---------------------------------------------------------------------------------------------
const SLIP_DAY = '2026-12-29'; // DSA (ends 12-27) has all 4 tasks open, open weight 5

test('L-1 push: current end = today+openWeight-1; later stages and target shift equally', () => {
  const st = storedP1();
  const { plan } = Plans.applySlip(st.plan, st.tasks, 'push', SLIP_DAY);
  const [dsa, sd, mock] = plan.stages;
  assert.equal(dsa.end, '2027-01-02');                 // 12-29 + 5 - 1
  const shift = 6;                                      // 12-27 -> 01-02
  assert.deepEqual([sd.start, sd.end], [addDays('2026-12-28', shift), addDays('2027-01-08', shift)]);
  assert.deepEqual([mock.start, mock.end], [addDays('2027-01-09', shift), addDays('2027-01-15', shift)]);
  assert.equal(plan.target, '2027-01-21');
});

test('L-2 squeeze: target unchanged; current extended; later stages shrink to fit', () => {
  const st = storedP1();
  const { plan } = Plans.applySlip(st.plan, st.tasks, 'squeeze', SLIP_DAY);
  const [dsa, sd, mock] = plan.stages;
  assert.equal(plan.target, '2027-01-15');
  assert.equal(dsa.end, '2027-01-02');
  assert.equal(sd.start, '2027-01-03');
  assert.equal(mock.end, '2027-01-15');
  assert.equal(mock.start, addDays(sd.end, 1));
  // 13 days left for 12+7 (or 14+7): floor-proportional -> 8 and 5
  assert.equal(daysBetweenInclusive(sd.start, sd.end), 8);
  assert.equal(daysBetweenInclusive(mock.start, mock.end), 5);
});

test('L-3 move: open tasks of current stage move to next stage, dues re-spread there', () => {
  const st = storedP1(['Arrays & strings']);
  const out = Plans.applySlip(st.plan, st.tasks, 'move', SLIP_DAY);
  const sd = out.plan.stages.find((s) => s.id === 'plan-1-s2');
  for (const title of DSA_TITLES.slice(1)) {
    const t = taskByTitle(out.tasks, title);
    assert.equal(t.stageId, 'plan-1-s2', `${title} stageId`);
    assert.ok(t.deadline >= sd.start && t.deadline <= sd.end, `${title} due ${t.deadline} outside ${sd.start}..${sd.end}`);
  }
  assert.equal(taskByTitle(out.tasks, 'Arrays & strings').stageId, 'plan-1-s1', 'done task stays');
});

test('L-4 later: snoozedUntil = next check-in date, or today+7 without check-in', () => {
  const st = storedP1();
  const r = Plans.applySlip(st.plan, st.tasks, 'later', TODAY);   // Thu 10 Dec -> Sun 13 Dec
  assert.equal(r.plan.snoozedUntil, '2026-12-13');
  const n = toStored(parseOk(P1.replace('Check-in: Sunday 7pm\n', '')).plan);
  assert.equal(n.plan.checkin, null);
  assert.equal(Plans.applySlip(n.plan, n.tasks, 'later', TODAY).plan.snoozedUntil, '2026-12-17');
});

test('L-5 startNextNow: next stage starts today, later stages shift earlier, target unchanged', () => {
  const st = storedP1(DSA_TITLES);
  const { plan } = Plans.startNextNow(st.plan, st.tasks, '2026-12-20');   // saves 8 days (12-28 -> 12-20)
  const sd = plan.stages.find((s) => s.id === 'plan-1-s2');
  const mock = plan.stages.find((s) => s.id === 'plan-1-s3');
  assert.equal(sd.start, '2026-12-20');
  assert.equal(sd.end, '2026-12-31');
  assert.deepEqual([mock.start, mock.end], ['2027-01-01', '2027-01-07']);
  assert.equal(plan.target, '2027-01-15');
});

test('L-6 pause then resume N days later shifts unfinished stages, target, open dues by N', () => {
  const st = storedP1(['Arrays & strings']);
  const paused = Plans.pause(st.plan, TODAY).plan;
  assert.equal(paused.status, 'paused');
  const N = 5;
  const res = Plans.resume(paused, st.tasks, addDays(TODAY, N));
  assert.notEqual(res.plan.status, 'paused');
  assert.deepEqual(res.plan.stages.map((s) => [s.start, s.end]),
    st.plan.stages.map((s) => [addDays(s.start, N), addDays(s.end, N)]));
  assert.equal(res.plan.target, addDays(st.plan.target, N));
  for (const title of ['Sliding window, two pointers', 'Trees & graphs', '50 LeetCode mediums',
    'Load balancing, caching basics', '3 mock interviews']) {
    const before = taskByTitle(st.tasks, title).deadline;
    assert.equal(taskByTitle(res.tasks, title).deadline, addDays(before, N), title);
  }
});

test('L-7 merge: matching lines keep id+done; new added; deleted removed; summary', () => {
  const old = storedP1(['Arrays & strings']);
  const newText = P1.replace('- 50 LeetCode mediums !', '- 50 LeetCode mediums !\n- Heaps')
    .replace('\n- Behavioural stories (STAR)', '');
  const parsed = parseOk(newText);
  const out = Plans.merge(old.plan, old.tasks, parsed.plan, TODAY);
  const arrays = taskByTitle(out.tasks, 'Arrays & strings');
  const oldArrays = taskByTitle(old.tasks, 'Arrays & strings');
  assert.equal(arrays.id, oldArrays.id);
  assert.equal(arrays.done, true);
  for (const t of old.tasks.filter((x) => x.title !== 'Behavioural stories (STAR)')) {
    assert.equal(taskByTitle(out.tasks, t.title).id, t.id, `${t.title} keeps id`);
  }
  const heaps = taskByTitle(out.tasks, 'Heaps');
  const dsa = out.plan.stages.find((s) => s.name === 'DSA');
  assert.equal(heaps.stageId, dsa.id);
  assert.ok(!out.tasks.some((t) => t.title === 'Behavioural stories (STAR)'), 'deleted line still present');
  assert.equal(out.tasks.length, 9);
  assert.equal(out.summary.added, 1);
  assert.equal(out.summary.removed, 1);
});

// ---------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------
let passed = 0;
for (const { name, fn } of cases) {
  const sp = name.indexOf(' ');
  const id = name.slice(0, sp);
  const desc = name.slice(sp + 1);
  try {
    fn();
    passed += 1;
    console.log(`PASS ${id} ${desc}`);
  } catch (e) {
    const reason = ((e && e.message) || String(e)).split('\n').slice(0, 6).join(' / ');
    console.log(`FAIL ${id} ${desc} : ${reason}`);
  }
}
console.log(`${passed}/${cases.length} passed`);
process.exit(passed === cases.length ? 0 : 1);
