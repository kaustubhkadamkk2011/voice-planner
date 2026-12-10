/* Regression cases found after the definition of done (tests/plans/PLANS_DOD.md) was green.
 * Run: node tests/plans/regression.test.js
 * R-L1 (live test, 10 Dec 2026): "Target: in 3 weeks" was rejected because the "31 Feb" overflow
 *       check read "3 wee(ks)" as day 3 of a month. Relative targets must parse; overflow still errors.
 * R-L2: every built-in starter template in plans-ui.js parses with no errors.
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

console.log(`${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
