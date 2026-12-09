"""End-to-end tests (E-1..E-17) for the Voice Planner "Plans" feature, extension in real Chrome.

Run from /home/claude:  python3 tests/plans/test_plans_e2e.py
Selectors follow PLANS_DOD.md section 1.2. Clock: Playwright clock API (page.clock), fixed at
2026-12-10 09:00 Asia/Calcutta before navigation; moved with set_system_time + reload for E-15 / E-10.

Run order (ids are kept in check names): E-1..E-9, E-15 (13 Dec), E-10 (29/31 Dec), E-11, E-12, E-14,
E-13 (delete + undo), E-16, E-17. The order follows the calendar so the clock only moves forward.
"""
import asyncio, json, re, shutil, subprocess, sys, time
from playwright.async_api import async_playwright

import os as _os
HERE = _os.path.dirname(_os.path.abspath(__file__))
# Unpacked extension folder; override with VP_EXTENSION_DIR when running from another checkout.
EXT = _os.environ.get('VP_EXTENSION_DIR', '/home/claude/voice-planner')
PROFILE = '/tmp/vp-plans-e2e-profile'   # separate from tests/test_extension.py's profile
T = 3000                                 # short timeout for every wait/click
START = '2026-12-10T09:00:00+05:30'

P1 = """Plan: Interview prep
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
"""
DSA_TASKS = ['Arrays & strings', 'Sliding window', 'Trees & graphs', '50 LeetCode mediums']
SD_TASKS = ['Load balancing', 'Design a URL shortener', 'Design a chat app']
ACTIVE = '.plan-card:not(#plansArchived .plan-card)'
MATRIX = '#q1 .task, #q2 .task, #q3 .task, #q4 .task'

results = []

def check(name, ok, detail=''):
    ok = bool(ok)
    results.append((ok, name, detail))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{str(detail)[:300]}]' if detail and not ok else ''))


async def main():
    t0 = time.time()
    shutil.rmtree(PROFILE, ignore_errors=True)
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            PROFILE, executable_path='/usr/bin/google-chrome', headless=True,
            args=['--headless=new', f'--disable-extensions-except={EXT}', f'--load-extension={EXT}'],
            viewport={'width': 1440, 'height': 900}, timezone_id='Asia/Calcutta')
        for _ in range(20):
            if ctx.service_workers: break
            await asyncio.sleep(0.3)
        sw = ctx.service_workers[0]
        eid = sw.url.split('/')[2]
        pg = await ctx.new_page()
        pg.set_default_timeout(T)
        errors = []
        pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
        pg.on('console', lambda m: m.type == 'error' and errors.append(m.text))

        await pg.clock.install(time=START)   # before navigation
        await pg.goto(f'chrome-extension://{eid}/dashboard.html')
        await pg.wait_for_timeout(700)

        # ---------- helpers ----------
        async def S():
            return json.loads(await sw.evaluate(
                "chrome.storage.local.get(['tasks','events','settings','plans','templates']).then(r=>JSON.stringify(r))"))
        def plan_of(s):
            ps = [x for x in (s.get('plans') or []) if x.get('status') != 'deleted']
            return ps[0] if ps else None
        def task(s, prefix):
            return next((t for t in s.get('tasks', []) if t['title'].startswith(prefix)), None)
        async def txt(sel):
            loc = pg.locator(sel)
            return ' '.join([await loc.nth(i).inner_text() for i in range(await loc.count())])
        async def matrix_text(): return await txt('#q1, #q2, #q3, #q4')
        async def set_text(v):
            await pg.fill('#planText', v); await pg.wait_for_timeout(300)
        async def open_new():
            await pg.click('#newPlanBtn'); await pg.wait_for_selector('#planDlg', state='visible', timeout=T)
        async def reload_at(when):
            await pg.clock.set_system_time(when)
            await pg.reload(); await pg.wait_for_timeout(700)
        async def act(name, scope=ACTIVE):
            # Card menu actions (DoD: `.plan-card button[data-act=...]`). The DoD doesn't say whether the
            # buttons sit in the head, in .plan-detail, or in a popup menu: if not visible we expand the card
            # (.plan-head), then try an obvious menu toggle, then fall back to a DOM click.
            btn = pg.locator(f'{scope} button[data-act={name}]').first
            if not await btn.is_visible():
                head = pg.locator(f'{scope} .plan-head').first
                if await head.count():
                    await head.click(); await pg.wait_for_timeout(200)
            if not await btn.is_visible():
                for sel in ('button[data-act=menu]', '.plan-menu-btn', 'button[aria-haspopup]', 'summary'):
                    m = pg.locator(f'{scope} {sel}').first
                    if await m.count() and await m.is_visible():
                        await m.click(); await pg.wait_for_timeout(150); break
            if await btn.is_visible(): await btn.click()
            else: await btn.dispatch_event('click', timeout=T)
            await pg.wait_for_timeout(300)
        async def expand_detail():
            if not await pg.locator(f'{ACTIVE} .plan-detail').first.is_visible():
                await pg.locator(f'{ACTIVE} .plan-head').first.click(); await pg.wait_for_timeout(200)
            await pg.wait_for_selector(f'{ACTIVE} .plan-detail', state='visible', timeout=T)
        def detail_box(stage_text, title):
            return pg.locator(f'{ACTIVE} .plan-stage', has_text=stage_text).locator('.plan-task', has_text=title) \
                     .locator('input[type=checkbox]').first
        async def progress(): return await pg.inner_text(f'{ACTIVE} .plan-progress')
        async def toast_click(pattern):
            b = pg.locator('#toast button', has_text=re.compile(pattern, re.I)).first
            await b.click(); await pg.wait_for_timeout(300)

        async def case(cid, fn):
            try:
                await fn()
            except Exception as e:
                check(f'{cid} completed without exception', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
                try:  # close any open dialog so the next case starts clean
                    await pg.evaluate("document.querySelectorAll('dialog[open]').forEach(d=>d.close())")
                except Exception: pass

        # ---------- E-1 ----------
        async def e1():
            await open_new()
            check('E-1 New plan opens #planDlg', await pg.is_visible('#planDlg'))
            ph = await pg.get_attribute('#planText', 'placeholder') or ''
            val = await pg.input_value('#planText')
            # "grey starter text" = placeholder (assumption); a pre-filled value is also accepted
            check('E-1 editor shows grey starter text (placeholder)', ph.strip() or val.strip(), f'placeholder={ph!r}')
            await set_text(P1)
            n = await pg.locator('#planPreview .pv-stage').count()
            check('E-1 preview shows 3 .pv-stage rows', n == 3, f'{n} rows')
            rows = [await pg.locator('#planPreview .pv-stage').nth(i).inner_text() for i in range(n)]
            check('E-1 each stage row shows dates', n and all(re.search(r'\b\d{1,2}\b.*(Dec|Jan)|(Dec|Jan).*\b\d{1,2}\b', r) for r in rows), rows)
            check('E-1 DSA row shows squeezed end 27 Dec', rows and 'DSA' in rows[0] and '27' in rows[0], rows[:1])
            check('E-1 no-fit warning shown', await pg.locator('#planPreview .pv-msg.warning').count() >= 1)
            check('E-1 two fix buttons (squeeze, extend)',
                  await pg.locator('#planPreview button[data-fix=squeeze]').count() == 1 and
                  await pg.locator('#planPreview button[data-fix=extend]').count() == 1)
        await case('E-1', e1)

        # ---------- E-2 ----------
        async def e2():
            if not await pg.is_visible('#planDlg'): await open_new()
            await set_text('# DSA\n- Arrays')
            check('E-2 missing Plan: shows .pv-msg.error', await pg.locator('#planPreview .pv-msg.error').count() >= 1)
            check('E-2 error points at line 1', await pg.locator('#planPreview .pv-msg.error[data-line="1"]').count() >= 1)
            check('E-2 Save disabled while errors', await pg.is_disabled('#planSaveBtn'))
            await set_text(P1)
            check('E-2 fixing the text enables Save', await pg.is_enabled('#planSaveBtn')
                  and await pg.locator('#planPreview .pv-msg.error').count() == 0)
        await case('E-2', e2)

        # ---------- E-3 ----------
        async def e3():
            if not await pg.is_visible('#planDlg'): await open_new(); await set_text(P1)
            await pg.click('#planPreview button[data-fix=extend]'); await pg.wait_for_timeout(300)
            v = await pg.input_value('#planText')
            check('E-3 extend rewrites Target: line to 20 Jan', re.search(r'^Target:\s*20 Jan', v, re.M | re.I), v[:120])
            check('E-3 other lines untouched', 'Plan: Interview prep' in v and '# Mock interviews | 1w' in v)
        await case('E-3', e3)

        # ---------- E-4 ----------
        async def e4():
            if not await pg.is_visible('#planDlg'): await open_new()
            await set_text(P1)   # back to Target: 15 Jan (squeezed schedule is what later cases assume)
            await pg.click('#planSaveBtn'); await pg.wait_for_timeout(400)
            check('E-4 dialog closes on Save', not await pg.is_visible('#planDlg'))
            check('E-4 one plan card', await pg.locator(ACTIVE).count() == 1)
            check('E-4 card name', 'Interview prep' in await pg.inner_text(f'{ACTIVE} .plan-name'))
            check('E-4 card target 15 Jan', '15 Jan' in await pg.inner_text(f'{ACTIVE} .plan-target'),
                  await pg.inner_text(f'{ACTIVE} .plan-target'))
            check('E-4 card status shown', (await pg.inner_text(f'{ACTIVE} .plan-status')).strip())
            pr = await progress()
            check('E-4 progress 0%', re.search(r'\b0\s*%', pr), pr)
            segs = await pg.locator(f'{ACTIVE} .plan-timeline .plan-seg').count()
            check('E-4 timeline has 3 segments', segs == 3, f'{segs}')
            check('E-4 timeline has today marker', await pg.locator(f'{ACTIVE} .plan-timeline .plan-today').count() == 1)
            m = await matrix_text()
            check('E-4 DSA tasks in matrix', all(t in m for t in DSA_TASKS), m[:300])
            badges = [await pg.locator(MATRIX, has_text=t).locator('.plan-badge').count() for t in DSA_TASKS]
            check('E-4 DSA tasks carry .plan-badge', all(b >= 1 for b in badges), badges)
            check('E-4 System design tasks not in matrix', not any(t in m for t in SD_TASKS))
            pt = await pg.inner_text('#planToday')
            check('E-4 #planToday lists a DSA task', any(t in pt for t in DSA_TASKS), pt)
            s = await S(); pl = plan_of(s)
            check('E-4 stored plan has 3 stages, 9 tasks',
                  pl and len(pl['stages']) == 3 and sum(1 for t in s['tasks'] if t.get('planId') == pl['id']) == 9)
        await case('E-4', e4)

        # ---------- E-5 ----------
        async def e5():
            check('E-5 calendar .dot.pl on DSA end (27 Dec)',
                  await pg.locator('.cal-day[data-date="2026-12-27"] .dot.pl').count() >= 1)
            check('E-5 no .dot.pl on a mid-stage day (20 Dec)',
                  await pg.locator('.cal-day[data-date="2026-12-20"] .dot.pl').count() == 0)
            up = await pg.inner_text('#upList')
            check('E-5 Upcoming important lists "DSA ends"', 'DSA ends' in up, up[:200])
        await case('E-5', e5)

        # ---------- E-6 ----------
        async def e6():
            box = pg.locator(MATRIX, has_text='Arrays & strings').locator('input[type=checkbox]').first
            await box.click(); await pg.wait_for_timeout(300)
            pr = await progress()
            check('E-6 ticking a plan task updates progress (10%)', '10%' in pr.replace(' ', ''), pr)
            await pg.locator(MATRIX, has_text='Arrays & strings').locator('input[type=checkbox]').first.click()
            await pg.wait_for_timeout(300)
            pr = await progress()
            check('E-6 untick restores 0%', re.search(r'\b0\s*%', pr), pr)
        await case('E-6', e6)

        # ---------- E-7 ----------
        async def e7():
            await pg.fill('#textInput', '+prep / DSA: practice heaps !'); await pg.wait_for_timeout(300)
            prev = ' '.join((await pg.inner_text('#preview')).split())
            check('E-7 preview chip shows "→ Interview prep · DSA"', '→ Interview prep · DSA' in prev, prev)
            await pg.press('#textInput', 'Enter'); await pg.wait_for_timeout(300)
            s = await S(); pl = plan_of(s); t = task(s, 'practice heaps')
            dsa = next((x for x in (pl or {}).get('stages', []) if x['name'] == 'DSA'), None)
            check('E-7 task stored in plan stage DSA, important',
                  t and pl and dsa and t.get('planId') == pl['id'] and t.get('stageId') == dsa['id'] and t.get('important'),
                  json.dumps(t))
            check('E-7 matrix shows it with .plan-badge',
                  await pg.locator(MATRIX, has_text='practice heaps').locator('.plan-badge').count() >= 1)
        await case('E-7', e7)

        # ---------- E-8 ----------
        async def e8():
            # mark one task done first so [x] can be checked
            await pg.locator(MATRIX, has_text='Sliding window').locator('input[type=checkbox]').first.click()
            await pg.wait_for_timeout(300)
            await act('edit')
            await pg.wait_for_selector('#planDlg', state='visible', timeout=T)
            v = await pg.input_value('#planText')
            lines = [l.strip() for l in P1.splitlines() if l.strip().startswith('- ')]
            missing = [l for l in lines if l[2:].split(' ~')[0].split(' @')[0].rstrip(' !') not in v]
            check('E-8 editor contains P1 task lines', not missing, missing)
            check('E-8 editor contains quick-added task', 'practice heaps' in v)
            check('E-8 done task marked [x]', re.search(r'\[x\]\s*Sliding window', v, re.I), v[:400])
            new = '\n'.join(l for l in v.splitlines() if 'Behavioural stories' not in l)
            await set_text(new)
            await pg.click('#planSaveBtn'); await pg.wait_for_timeout(400)
            s = await S()
            check('E-8 deleted line removes that task', task(s, 'Behavioural stories') is None)
            check('E-8 done flag survives edit', (task(s, 'Sliding window') or {}).get('done') is True)
            tt = await pg.inner_text('#toast') if await pg.is_visible('#toast') else ''
            # "toast summarises changes": assume it mentions the removal (e.g. "1 removed")
            check('E-8 toast summarises changes (mentions removed)', re.search(r'remov', tt, re.I), tt)
        await case('E-8', e8)

        # ---------- E-9 ----------
        async def e9():
            await expand_detail()
            for t in DSA_TASKS + ['practice heaps']:
                b = detail_box('DSA', t)
                if not await b.is_checked():
                    await b.click(); await pg.wait_for_timeout(250)
            tt = await pg.inner_text('#toast') if await pg.is_visible('#toast') else ''
            check('E-9 toast offers "Start System design now?"', 'Start System design now?' in tt, tt)
            await toast_click(r'start|yes')
            m = await matrix_text()
            check('E-9 System design tasks now in matrix', all(t in m for t in SD_TASKS[:2]), m[:300])
            s = await S(); pl = plan_of(s)
            sd = next((x for x in (pl or {}).get('stages', []) if x['name'] == 'System design'), {})
            check('E-9 System design stage starts today', sd.get('start') == '2026-12-10', json.dumps(sd))
        await case('E-9', e9)

        # ---------- E-15 (before E-10 so the clock only moves forward) ----------
        async def e15():
            await reload_at('2026-12-13T19:30:00+05:30')
            check('E-15 page clock moved to 13 Dec', '13' in await pg.inner_text('#todayDate'), await pg.inner_text('#todayDate'))
            await pg.wait_for_selector('.checkin-card', state='visible', timeout=T)
            ct = await pg.inner_text('.checkin-card')
            # Assumption: the card labels its three parts with the words done / slipped / next week
            check('E-15 check-in card shows done / slipped / next week',
                  all(re.search(w, ct, re.I) for w in ('done', 'slip', 'next week')), ct)
            check('E-15 has ok/adjust/fix buttons',
                  all([await pg.locator(f'.checkin-card button[data-checkin={k}]').count() for k in ('ok', 'adjust', 'fix')]))
            await pg.click('.checkin-card button[data-checkin=ok]'); await pg.wait_for_timeout(300)
            check('E-15 ok hides the card', not await pg.locator('.checkin-card').first.is_visible())
            check('E-15 lastCheckin stored', (plan_of(await S()) or {}).get('lastCheckin'))
        await case('E-15', e15)

        # ---------- E-10 ----------
        async def e10():
            # reopen a DSA task so DSA has open work, then jump to 29 Dec
            await expand_detail()
            b = detail_box('DSA', '50 LeetCode mediums')
            if await b.is_checked(): await b.click(); await pg.wait_for_timeout(300)
            await reload_at('2026-12-29T09:00:00+05:30')
            st = await pg.inner_text(f'{ACTIVE} .plan-status')
            check('E-10 status Behind', 'behind' in st.lower(), st)
            check('E-10 .plan-banner visible', await pg.locator('.plan-banner').first.is_visible())
            before = plan_of(await S())
            await pg.click('.plan-banner button[data-slip=push]'); await pg.wait_for_timeout(400)
            after = plan_of(await S())
            bm = {x['name']: x for x in before['stages']}; am = {x['name']: x for x in after['stages']}
            check('E-10 push moves later stages',
                  am['Mock interviews']['start'] > bm['Mock interviews']['start'] and after['target'] > before['target'],
                  f"{bm['Mock interviews']} -> {am['Mock interviews']}, target {before['target']} -> {after['target']}")
            # make it slip again (push gave the open task until ~29 Dec), then choose "later"
            await reload_at('2026-12-31T09:00:00+05:30')
            await pg.wait_for_selector('.plan-banner', state='visible', timeout=T)
            await pg.click('.plan-banner button[data-slip=later]'); await pg.wait_for_timeout(300)
            check('E-10 later hides the banner', not await pg.locator('.plan-banner').first.is_visible())
            check('E-10 later sets snoozedUntil', (plan_of(await S()) or {}).get('snoozedUntil'))
            await pg.reload(); await pg.wait_for_timeout(600)
            check('E-10 banner stays hidden after reload', not await pg.locator('.plan-banner').first.is_visible())
        await case('E-10', e10)

        # ---------- E-11 ----------
        async def e11():
            check('E-11 plan tasks in matrix before pause', await pg.locator(f'{MATRIX.replace(".task", ".task .plan-badge")}').count() > 0)
            await act('pause')
            check('E-11 pause removes plan tasks from matrix', await pg.locator('.task .plan-badge').count() == 0)
            st = await pg.inner_text(f'{ACTIVE} .plan-status')
            check('E-11 status shows Paused', 'paused' in st.lower(), st)
            await act('resume')
            check('E-11 resume brings plan tasks back', await pg.locator('.task .plan-badge').count() > 0)
        await case('E-11', e11)

        # ---------- E-12 ----------
        async def e12():
            await act('archive')
            arch = await pg.locator('#plansArchived').text_content() or ''
            check('E-12 archive moves card to #plansArchived', 'Interview prep' in arch and await pg.locator(ACTIVE).count() == 0)
            await act('restore', scope='#plansArchived .plan-card')
            check('E-12 restore brings card back', await pg.locator(ACTIVE).count() == 1)
        await case('E-12', e12)

        # ---------- E-14 ----------
        async def e14():
            await act('template')
            await open_new()
            opts = await pg.eval_on_selector_all('#planTemplate option', 'os=>os.map(o=>({v:o.value,t:o.textContent}))')
            opt = next((o for o in opts if 'Interview prep' in o['t']), None)
            check('E-14 #planTemplate lists the template', opt, opts)
            await pg.select_option('#planTemplate', opt['v']); await pg.wait_for_timeout(300)
            v = await pg.input_value('#planText')
            check('E-14 template fills #planText with stages', '# DSA' in v and 'Arrays & strings' in v, v[:200])
            check('E-14 template text has no Target:/[x]/@',
                  not re.search(r'^\s*Target:', v, re.M | re.I) and '[x]' not in v.lower() and '@' not in v, v)
            await pg.click('#planCancelBtn'); await pg.wait_for_timeout(200)
            check('E-14 cancel closes editor without new plan', not await pg.is_visible('#planDlg')
                  and await pg.locator(ACTIVE).count() == 1)
        await case('E-14', e14)

        # ---------- E-13 ----------
        async def e13():
            await act('delete')
            await pg.wait_for_selector('#planDelDlg', state='visible', timeout=T)
            await pg.check('#planKeepTasks')
            await pg.click('#planDelConfirm'); await pg.wait_for_timeout(400)
            s = await S()
            check('E-13 plan gone', await pg.locator('.plan-card').count() == 0 and not plan_of(s), json.dumps(s.get('plans'))[:200])
            t = task(s, 'Load balancing')
            check('E-13 unfinished tasks kept, detached from plan', t and not t.get('planId'), json.dumps(t))
            check('E-13 no .plan-badge left', await pg.locator('.task .plan-badge').count() == 0)
            await toast_click(r'undo')
            s = await S()
            check('E-13 Undo restores plan', await pg.locator(ACTIVE).count() == 1 and plan_of(s))
            lb = [x for x in s['tasks'] if x['title'].startswith('Load balancing')]
            check('E-13 Undo re-links tasks without duplicates', len(lb) == 1 and lb[0].get('planId'), json.dumps(lb)[:200])
        await case('E-13', e13)

        # ---------- E-16 ----------
        async def e16():
            real = [e for e in errors if not ('Failed to load resource' in e and '403' in e)]
            check('E-16 no page errors during the run', not real, '; '.join(real[:3]))
            check('E-16 a plan is present for layout check', await pg.locator('.plan-card').count() >= 1)
            for w in (1440, 1000, 700, 390):
                await pg.set_viewport_size({'width': w, 'height': 900}); await pg.wait_for_timeout(150)
                ov = await pg.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
                check(f'E-16 no sideways overflow at {w}px', ov <= 1, f'overflow {ov}px')
            await pg.set_viewport_size({'width': 1440, 'height': 900})
            await pg.screenshot(path=_os.path.join(HERE, 'plans_e2e.png'), full_page=True)
        await case('E-16', e16)

        await ctx.close()

    # ---------- E-17 ----------
    try:
        r = subprocess.run([sys.executable, _os.environ.get('VP_EXTENSION_TEST', '/home/claude/tests/test_extension.py')], cwd=_os.path.dirname(HERE),
                           capture_output=True, text=True, timeout=150)
        out = r.stdout
        m = re.search(r'(\d+)/(\d+) passed', out)
        fails = [l for l in out.splitlines() if l.startswith('FAIL')]
        only_403 = all('403' in l for l in fails)   # known sandbox-only failure (Firebase blocked)
        ok = m and int(m.group(2)) >= 37 and (int(m.group(1)) == int(m.group(2)) or (int(m.group(2)) - int(m.group(1)) == 1 and len(fails) == 1 and only_403))
        print(f'  test_extension.py: {m.group(0) if m else "no summary"}' + ''.join('\n    ' + f for f in fails))
        check('E-17 existing extension tests pass (allowing the known 403-only failure)', ok,
              (m.group(0) if m else out[-300:] + r.stderr[-300:]))
    except Exception as e:
        check('E-17 existing extension tests pass', False, f'{type(e).__name__}: {e}')

    fails = [r for r in results if not r[0]]
    print(f'\n{len(results) - len(fails)}/{len(results)} passed  ({time.time() - t0:.0f}s)')
    sys.exit(1 if fails else 0)

asyncio.run(main())
