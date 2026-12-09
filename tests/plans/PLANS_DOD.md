# Plans feature: definition of done

The feature is done when every test case below passes in automated tests
(unit: `node tests/plans/unit.test.js`, end-to-end: `python3 tests/plans/test_plans_e2e.py`)
and the live phone app passes the sync cases (S-1 to S-4) against the real Firebase account.

Spec: "Voice Planner: Plans feature spec" doc. Where this file is more precise than the spec, this file wins.

---------------------------------------------------------------------------------------------------
## 1. Contract

### 1.1 Module `voice-planner/plans.js`
Plain script. In the browser it sets `window.Plans`; in node `module.exports = Plans`.
Depends on `window.VoiceParser` / `require('../parser.js')` for date words (`parse`, `ymd`).
All dates are ISO strings `'YYYY-MM-DD'` (local calendar dates). `today` is always passed in as an ISO string.
Day counts are inclusive (10 Dec to 27 Dec = 18 days).

```
Plans.parse(text, today, opts?) -> {
  errors:   [{ line, msg }],            // line = 1-based line number in text
  warnings: [{ line, msg, code, fix? }],// code in: 'no-fit','stage-short','pin-outside','general-stage',
                                        //          'default-length','large-plan','long-plan'
                                        // fix (only for 'no-fit') = { squeeze: true, extendTarget: 'YYYY-MM-DD' }
  plan: null | {
    name, start, target,                // target = given target, else last stage end
    checkin: null | { weekday: 0-6 (Sun=0), time: 'HH:MM' },
    priority: null | 'high',
    stages: [{
      name, line, spec,                 // spec = raw text after '|' ('' if none)
      lengthDays: number|null,          // requested length, null if none / fixed range
      start, end, days,                 // scheduled, inclusive
      tasks: [{ title, line, important, pinned: ISO|null, estimate: number|null /* days */,
                weight, done, due }]    // weight = estimate || 1; due = soft due date (ISO)
    }]
  }
}
opts.fit: 'squeeze' (default) | 'extend'   // what to do when stages don't fit before target
opts.locked: { [stageName]: { start, end } }  // stages whose dates must not change (finished stages on edit)

Plans.toText(plan, tasks)     -> string   // round-trips: Plans.parse(Plans.toText(p,t)) yields same names,
                                          // stages, specs, task titles, flags, and [x] for done tasks
Plans.templateText(plan, tasks) -> string // toText minus Start:/Target: lines, '@pin' tokens and [x] marks
Plans.progress(plan, tasks, today) -> {
  pct,                                    // round(100 * doneWeight / totalWeight), 0 if no tasks
  status,                                 // 'on-track' | 'ahead' | 'behind' | 'paused' | 'done'
  currentStageId, tasksLeft, daysLeft,    // for the current stage; daysLeft = end - today + 1 (min 0)
  perDay,                                 // tasksLeft / max(daysLeft,1), 1 decimal
  slipped                                 // true when current stage end < today with open tasks,
                                          //   or open weight in current stage > daysLeft
}
Plans.quickAdd(input, plans, tasks, today) -> { ok:true, planId, stageId, title, important, pinned, estimate }
                                            | { ok:false, reason:'not-quick'|'no-plan'|'ambiguous-plan'|'no-stage'|'ambiguous-stage', matches? }
Plans.visible(task, plan, today) -> boolean // should a plan task show in matrix/carryover/calendar/agenda/upcoming
Plans.applySlip(plan, tasks, choice, today) -> { plan, tasks }   // choice: 'push'|'squeeze'|'move'|'later'
Plans.startNextNow(plan, tasks, today) -> { plan, tasks }
Plans.pause(plan, today) / Plans.resume(plan, tasks, today) -> { plan, tasks }
Plans.merge(oldPlan, oldTasks, newParsed, today) -> { plan, tasks, summary: { added, removed, moved:[stageName] } }
```

Stored shapes (in app state, synced):
- `state.plans[]`: `{ id, name, start, target, checkin, priority, status:'active'|'paused'|'archived'|'done',
   pausedAt, snoozedUntil, lastCheckin, createdAt, stages:[{ id, name, spec, lengthDays, start, end, startedEarly }] }`
- Plan tasks live in `state.tasks[]` as normal tasks plus `planId`, `stageId`, `pinned`, `estimate`, `weight`;
  their `deadline` = the soft due date.
- `state.templates[]`: `{ id, name, text }`.

### 1.2 DOM ids / classes (extension dashboard and phone app share them)
| Element | Selector |
|---|---|
| Plans panel | `#plansPanel` |
| New plan button | `#newPlanBtn` |
| Plan card | `.plan-card[data-plan-id]` |
| Card parts | `.plan-name`, `.plan-target`, `.plan-status`, `.plan-progress`, `.plan-pace`, `.plan-timeline` (segments `.plan-seg`, today marker `.plan-today`) |
| Card expand toggle | `.plan-card .plan-head` (click) → `.plan-detail` visible |
| Stage rows in detail | `.plan-stage[data-stage-id]`, task checkboxes `.plan-task input[type=checkbox]` |
| Card menu actions | `.plan-card button[data-act=edit|pause|resume|template|archive|restore|delete|start-stage]` |
| Slip banner | `.plan-banner` with `button[data-slip=push|squeeze|move|later]` |
| Check-in card | `.checkin-card` with `button[data-checkin=ok|adjust|fix]` |
| Archived list | `#plansArchived` |
| Editor dialog | `#planDlg` |
| Editor textarea | `#planText` |
| Preview | `#planPreview`; stage rows `.pv-stage`; messages `.pv-msg.error` / `.pv-msg.warning` (attr `data-line`) |
| Fix buttons in preview | `button[data-fix=squeeze|extend]` |
| Templates select | `#planTemplate` |
| Save / Cancel | `#planSaveBtn` (disabled while errors), `#planCancelBtn` |
| Delete confirm | `#planDelDlg`, checkbox `#planKeepTasks`, `#planDelConfirm` |
| Badge on matrix task | `.task .plan-badge` |
| Plan line in Today | `#planToday` |
| Next-stage button in Carried over | `button[data-act=nextstage]` |
| Calendar marker | `.cal-day .dot.pl` |

---------------------------------------------------------------------------------------------------
## 2. Test cases

Reference plan **P1** (used by many cases), today = **2026-12-10**:
```
Plan: Interview prep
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
- Behavioural stories (STAR)
```

### Parser (unit)
- **P-1** P1 parses with no errors; name "Interview prep"; 3 stages; 9 tasks; checkin {weekday:0, time:'19:00'}.
- **P-2** Only `Plan:` required: `"Plan: X\n# A\n- t"` parses; start = today.
- **P-3** Missing `Plan:` → error on line 1, `plan` may be null.
- **P-4** Unreadable date `Target: 31 Feb` → error on that line.
- **P-5** Target before start (`Start: 20 Dec`, `Target: 15 Dec`) → error.
- **P-6** Lengths: `| 3w`=21, `| 10d`=10, `| 2 weeks`=14, `| 1 month`=30.
- **P-7** Fixed range `| 15–31 Dec` and `| 15-31 Dec` → start 2026-12-15, end 2026-12-31; `| until 31 Dec` → ends 2026-12-31.
- **P-8** Task flags: `!` → important; `@3 Jan` → pinned 2027-01-03; `~2d` → estimate 2, weight 2; `~4h` → estimate 0.5; `[x] t` → done.
- **P-9** `// comment` lines and blank lines ignored; `##` headings, `*` bullets and `1.` numbered items accepted.
- **P-10** Task before first `#` → goes to stage "General" + warning `general-stage`.
- **P-11** `Priority: high` → every task important.
- **P-12** `- report by Friday` → pinned to the coming Friday (2026-12-11).
- **P-13** Year rollover: `Target: 15 Jan` with today 2026-12-10 → 2027-01-15.

### Scheduling (unit)
- **D-1** P1 doesn't fit (needs 42, available 37) → warning `no-fit` with fix.extendTarget = '2027-01-20'
  (start + 42 - 1) and default squeeze gives DSA 2026-12-10..2026-12-27 (18 d), System design 2026-12-28..2027-01-08 (12 d),
  Mock interviews 2027-01-09..2027-01-15 (7 d). (Squeeze = floor(L * avail / need), remainder to the LAST flexible stage.)
- **D-2** `opts.fit='extend'` on P1 → lengths kept (21/14/7), target 2027-01-20.
- **D-3** Fits with slack: stages run forward from start; plan target stays as given; last stage ends before target.
- **D-4** No target, no lengths, 2 stages → each 7 days, warning `default-length`, target = end of last stage.
- **D-5** Stages with no length share leftover days equally (remainder to the last).
- **D-6** Task spreading (unpinned, in order): due_i = start + ceil(cumWeight_i / totalWeight * days) - 1.
  DSA in D-1 (18 days, weights 1,1,2,1 → total 5): dues 2026-12-13, 12-17, 12-24, 12-27.
- **D-7** Pinned task keeps its date; warning `pin-outside` if outside its stage (task still pinned).
- **D-8** Squeezed stage below half its requested length → warning `stage-short`.
- **D-9** `opts.locked` stage keeps its dates; later stages scheduled after it.
- **D-10** Fixed-range stage never shrinks during squeeze.

### Round-trip & templates (unit)
- **R-1** `Plans.parse(Plans.toText(plan, tasks))` keeps names, stage specs, task titles, `!`, `@`, `~`, and `[x]` for done tasks.
- **R-2** `templateText` has no `Start:`, `Target:`, `@`, `[x]`; keeps stages, specs, `!`, `~`.

### Progress & status (unit)
- **S-U1** pct = done weight / total weight (P1 total weight 10; ticking "Trees & graphs ~2d" → 20%).
- **S-U2** status 'on-track' when done weight is within 1 of the weight due before today; 'behind' below; 'ahead' above.
- **S-U3** slipped = true when current stage end < today with open tasks.
- **S-U4** currentStage = first stage with open tasks whose start ≤ today (or the first stage if none started).
- **S-U5** paused plan → status 'paused'; all tasks done → 'done', pct 100.

### Visibility (unit)
- **V-1** Task in a stage whose start > today → not visible (unless stage.startedEarly).
- **V-2** Task in a paused or archived plan → not visible.
- **V-3** Task in the current stage, or an earlier unfinished stage → visible.

### Quick-add (unit)
- **Q-1** `+Interview prep / DSA: practice heaps !` → DSA stage, title "practice heaps", important.
- **Q-2** `+prep: revise OS` → current stage of the plan matching "prep".
- **Q-3** `+prep / mocks: mock with Rahul @18 Dec` → stage "Mock interviews", pinned 2026-12-18.
- **Q-4** Two plans match → `ambiguous-plan` with matches; no match → `no-plan`; text without leading `+` → `not-quick`.

### Slip, early start, pause (unit)
- **L-1** push: current stage end moves to today + openWeight - 1; every later stage and target shift by the same days.
- **L-2** squeeze: target unchanged; current stage extended as in push; later flexible stages shrink proportionally to fit.
- **L-3** move: open tasks of current stage move to the next stage (stageId changes), dues re-spread in the next stage.
- **L-4** later: plan.snoozedUntil set (next check-in date, or today + 7 if no check-in); banner hidden until then.
- **L-5** startNextNow: next stage start = today, later stages shift earlier by the saved days, target unchanged.
- **L-6** pause then resume N days later: unfinished stages, target and open task dues shift by N days.
- **L-7** merge: matching task lines keep id + done; new lines added; deleted lines removed; summary counts correct.

### UI end-to-end (extension in Chrome; clock fixed at 2026-12-10 09:00 Asia/Calcutta)
- **E-1** New plan → editor opens with grey starter text; typing P1 shows 3 `.pv-stage` rows with dates and a `no-fit` warning with two fix buttons.
- **E-2** Error text (no `Plan:`) → `.pv-msg.error` shown and `#planSaveBtn` disabled; fixing it enables Save.
- **E-3** Fix `extend` rewrites the `Target:` line in `#planText` to 20 Jan.
- **E-4** Save → card appears with name, target, status, progress 0%, timeline with 3 segments + today marker;
  DSA tasks appear in the matrix with `.plan-badge`; System design tasks do not; `#planToday` lists a DSA task.
- **E-5** Calendar shows `.dot.pl` on stage end days; Upcoming important lists "DSA ends".
- **E-6** Ticking a plan task in the matrix updates the card progress; untick restores it.
- **E-7** Quick-add `+prep / DSA: practice heaps !` adds a task to DSA (badge visible) and the preview chip shows "→ Interview prep · DSA".
- **E-8** Edit → `#planText` contains P1 lines plus the quick-added task and `[x]` for done tasks; deleting a line and saving removes that task; toast summarises changes.
- **E-9** Ticking every DSA task (via card detail) before 27 Dec → toast offers "Start System design now?"; accepting shows System design tasks in the matrix.
- **E-10** Slip (clock moved to 2026-12-29 with DSA tasks open) → status Behind, `.plan-banner` visible; `push` moves later stages; `later` hides the banner.
- **E-11** Pause → plan tasks leave the matrix and status shows Paused; Resume brings them back.
- **E-12** Archive → card moves to `#plansArchived`; Restore brings it back.
- **E-13** Delete with "Keep unfinished tasks" ticked → plan gone, its unfinished tasks remain without badges; Undo restores the plan.
- **E-14** Save as template → `#planTemplate` lists it; picking it fills `#planText` without Target/[x]/@.
- **E-15** Check-in due (clock at Sunday 2026-12-13 19:30) → `.checkin-card` shows done/slipped/next week; `ok` hides it.
- **E-16** No page errors during the whole run; layout has no sideways overflow at 1440, 1000, 700 and 390 px with a plan present.
- **E-17** Existing features still pass (the original 36 checks in tests/test_extension.py).

### Sync (live phone app, real account)
- **S-1** A plan created on one device appears on another after sync (plan + its tasks).
- **S-2** Ticking a plan task on device A while editing the plan text on device B keeps both.
- **S-3** Deleting a plan syncs (plan and tasks gone on the other device).
- **S-4** Templates sync.
