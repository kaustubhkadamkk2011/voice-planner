/* Regression cases found after the definition of done (tests/plans/PLANS_DOD.md) was green.
 * Run: node tests/plans/regression.test.js
 * R-L1 (live test, 10 Dec 2026): "Target: in 3 weeks" was rejected because the "31 Feb" overflow
 *       check read "3 wee(ks)" as day 3 of a month. Relative targets must parse; overflow still errors.
 * R-L2: every built-in starter template in plans-ui.js parses with no errors.
 * R-W1 (tutorial walkthrough): "Start: 1 Dec" written on 10 Dec meant 1 Dec next year, so the target was
 *       "before the start". A start without a year now means the nearest one (this 1 Dec).
 * R-W2 (tutorial walkthrough): editing a plan moved a stage that had already started early by a day.
 *       Stages under way keep their start (opts.starts); their length still follows the text.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = [path.join(__dirname, '../../voice-planner'), path.join(__dirname, '../..')]
  .find((d) => fs.existsSync(path.join(d, 'plans.js')));
const Plans = require(path.join(root, 'plans.js'));
const TODAY = '2026-12-10';
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ' : ' + e.message); }
}
const target = (t) => Plans.parse(`Plan: X\nTarget: ${t}\n# A\n- a`, TODAY);

test('R-L1 relative targets parse; month overflow still rejected', () => {
  assert.equal(target('in 3 weeks').plan.target, '2026-12-31');
  assert.equal(target('in 2 months').plan.target, '2027-02-10');
  assert.equal(target('in 10 days').plan.target, '2026-12-20');
  assert.equal(target('15 Jan').plan.target, '2027-01-15');
  assert.equal(target('31 Feb').errors.length, 1);
});

test('R-L2 built-in starter templates parse without errors', () => {
  const src = fs.readFileSync(path.join(root, 'plans-ui.js'), 'utf8');
  const texts = [...src.matchAll(/text: '(Plan:[^']+)'/g)].map((m) => m[1].replace(/\\n/g, '\n'));
  assert.ok(texts.length >= 3, 'found ' + texts.length + ' templates');
  for (const t of texts) {
    const r = Plans.parse(t, TODAY);
    assert.deepEqual(r.errors, [], t.split('\n')[0]);
  }
});

test('R-W1 a start date earlier this month stays in this year', () => {
  const r = Plans.parse('Plan: X\nStart: 1 Dec\nTarget: 31 Dec\n# A | 5d\n- a\n# B\n- b', TODAY);
  assert.deepEqual(r.errors, []);
  assert.equal(r.plan.start, '2026-12-01');
  assert.equal(r.plan.stages[0].end, '2026-12-05');
  assert.equal(Plans.parse('Plan: X\nStart: 15 Jan\n# A | 1w\n- a', TODAY).plan.start, '2027-01-15');
});

test('R-W2 editing keeps the start of a stage already under way', () => {
  const text = 'Plan: X\nTarget: 13 Jan\n# DSA | 3w\n- [x] a\n# System design | 2w\n- b\n# Mock | 1w\n- c';
  const r = Plans.parse(text, TODAY, { start: TODAY, locked: { DSA: { start: TODAY, end: TODAY } }, starts: { 'System design': TODAY } });
  assert.deepEqual(r.errors, []);
  const [dsa, sd, mock] = r.plan.stages;
  assert.deepEqual([dsa.start, dsa.end], [TODAY, TODAY]);
  assert.deepEqual([sd.start, sd.end], ['2026-12-10', '2026-12-23']);
  assert.equal(mock.start, '2026-12-24');
});

console.log(`${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
