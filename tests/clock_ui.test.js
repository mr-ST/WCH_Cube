// Clock Configuration, in a REAL browser.  (AGENT-4, round-2 P0.)
//
// The human reported "I cannot choose HSI vs HSE as the system clock source" and
// round-1's jsdom suite was green throughout, because jsdom has no layout engine:
// renderClock() bails at `if (!wrap.offsetParent)` there and never binds a handler,
// so every clock assertion in jsdom is really a statement about nothing.  These
// checks therefore run in Chrome/Edge over the DevTools protocol (tests/lib/browser.js).
//
// What they lock in, from agents_round2/00_PROJECT.md item 1 and WALKTHROUGH §4:
//   - every source in the data is offered by the mux, and NONE of them is disabled
//   - the muxes are actually reachable by a mouse (nothing painted over them)
//   - picking one changes the engine state and the numbers, not just the <select>
//   - picking HSE turns the RCC crystal on and claims XI/XO on the chip
//   - switching back to HSI leaves the crystal on, the way CubeMX does
import { suite, test, assert } from './lib/harness.js';
import { withPage, browserAvailable } from './lib/browser.js';

suite('clock configuration (real browser)');

const NO_BROWSER = 'no Chrome or Edge on this machine — real-browser checks skipped';

/** Open the app, switch to the clock tab, and let the deferred layout happen. */
async function onClockTab(page, mcu) {
  if (mcu) {
    await page.eval(`openMcu(MCU_FILES[${JSON.stringify(mcu)}]); return 1;`);
  }
  await page.click('[data-view="clock"]');
  await page.waitFor(`document.getElementById('ctreewrap') && document.getElementById('ctreewrap').offsetParent`);
  // the tree lays out from a MutationObserver, one tick after the tab turns active
  await page.waitFor(`!U.clockPending`);
  return page;
}

// Real parts only — and deliberately FOUR different clock SHAPES, because this sweep is
// the only thing that proves the clock tab is data-driven rather than CH32V006-driven:
//
//   CH32V006 / CH32V005  HSE plus a PLL. The original pair.
//   CH32X035             neither. One 48 MHz RC, SYSCLK divided down — the shape that
//                        catches code assuming `M.clock.pll` exists.
//   CH32L103             HSI/HSE/LSI/LSE with a PLL, the second family.
//   CH32H417             the richest clock tree in the repo and the opposite failure
//                        mode from CH32X035: FOUR oscillators, a six-source SYS PLL with a
//                        /1../64 input divider, 32 multipliers
//                        including half steps (8.5, 9.5 …), two prescalers in a row
//                        (HPRE, FPRE) and a run with a HOLE in it (HPRE has no /32). Nothing swept
//                        this part until 2026-09-12; a tab that renders the three small
//                        parts correctly proves nothing about the one whose muxes are
//                        long enough to lay out wrongly.
//
// Adding a part here is the cheap half of QA and it is where the dead-control defects have
// come from every round. If one of these goes red, the defect is in `app/` and belongs to
// AGENT-2 on the board — it is not fixed by shrinking this list.
const MCUS = ['CH32V006', 'CH32V005', 'CH32X035', 'CH32L103', 'CH32H417'];

test('MCO follows RCC and shows divided USBSS and UTMI outputs', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    assert.ok(await page.eval(`
      const sel = document.querySelector('#ctreewrap #ck-mco');
      if (sel.options.length !== 9 || sel.value !== 'Disable') return false;
      sel.value = 'USBSS_PLL/2';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const r = clockCalc(), g = clockGraph(M.clock, S.clock, r);
      return S.periph.RCC.settings['Master Clock Output (MCO)'] === 'USBSS_PLL/2'
        && document.querySelector('[data-id=MCO] .val').textContent.includes('62.5')
        && g.edges.some(e => e.from === 'pll:USBSS_PLL' && e.to === 'MCO' && e.active);
    `));
    assert.ok(await page.eval(`
      setSetting('RCC', 'Master Clock Output (MCO)', 'UTMI clock');
      renderAll();
      return document.querySelector('#ck-mco').value === 'UTMI clock'
        && document.querySelector('[data-id=MCO] .val').textContent === '60MHz'
        && document.querySelector('[data-id=MCO] .lim').textContent === '480 MHz / 8';
    `));
  });
});

test('RTC input follows the peripheral and flags missing external clocks', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    assert.ok(await page.eval(`
      const sel = document.querySelector('#ctreewrap #ck-rtc');
      if (sel.value !== 'Disable' || document.querySelector('[data-id=RTC] .val')) return false;
      sel.value = 'LSI';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return S.periph.RTC.settings['Clock source'] === 'LSI'
        && document.querySelector('[data-id=RTC] .val').textContent.includes('40')
        && !document.querySelector('[data-id=LSI]').classList.contains('off');
    `));
    assert.ok(await page.eval(`
      setSetting('RTC', 'Clock source', 'LSE');
      renderAll();
      return document.querySelector('[data-id=RTC] .ck-reason').textContent.includes('LSE')
        && !document.querySelector('[data-id=RTC] .val');
    `));
    assert.ok(await page.eval(`
      setSetting('RTC', 'Clock source', 'HSE/512');
      setSetting('RCC', 'High Speed Clock (HSE)', 'Crystal / ceramic resonator');
      renderAll();
      return document.querySelector('#ck-rtc').value === 'HSE/512'
        && document.querySelector('[data-id=RTC] .val').textContent.includes('48.828')
        && clockGraph(M.clock, S.clock, clockCalc()).edges.some(e => e.from === 'HSE' && e.to === 'RTC' && e.active);
    `));
  });
});

test('operating mode updates clock presets and reset restores normal limits', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    assert.ok(await page.eval(`
      const mode = document.querySelector('#ck-mode');
      if (mode.value !== 'normal') return false;
      mode.value = 'performance';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
      return document.querySelector('#ck-solve [value="max:CORE1"]').dataset.max === '500'
        && document.querySelector('#ck-solve [value="max:HB"]').dataset.max === '150'
        && document.querySelector('#clock [role=status]').textContent.includes('70')
        && document.querySelector('[data-ck-blocker=board]').textContent.includes('Board confirmation required');
    `));
    await page.click('#ck-confirm');
    assert.ok(await page.eval(`
      return S.clock.performanceConfirmed && !document.querySelector('#clock [role=status] .issues');
    `));
    await page.click('#ck-reset');
    assert.ok(await page.eval(`
      return !S.clock.performance && !S.clock.performanceConfirmed
        && document.querySelector('#ck-solve [value="max:CORE1"]').dataset.max === '400';
    `));
  });
});

test('CH32H417 Clock profiles set exact frequencies without confirming the board', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32V006');
    assert.ok(await page.eval(`return !document.querySelector('#ck-solve option[value^="profile:"]')`));
    await onClockTab(page, 'CH32H417');
    await page.setValue('#ck-hse', '24');
    await page.setValue('#ck-mco', 'UTMI clock');
    const snapshot = () => page.eval(`return JSON.stringify(S.clock)`);
    const activeClock = () => page.eval(`
      const r = clockCalc();
      return [r.CORE1, r.HCLK, S.clock.sys, !!S.clock.performance];`);
    await page.setValue('#ck-solve', 'profile:normal');
    assert.deep(await activeClock(), [400, 100, 'PLLCLK', false]);
    const normal = await snapshot();
    await page.setValue('#ck-solve', 'profile:performance');
    assert.deep(await activeClock(), [500, 125, 'PLLCLK', true]);
    assert.ok(await page.eval(`
      return S.clock.hse === 24 && document.querySelector('#ck-mco').value === 'UTMI clock'
        && !document.querySelector('#ck-confirm').checked
        && /Firmware blocked/.test(document.querySelector('#clock [role=status]').textContent);
    `));
    assert.equal(await page.eval(`runHistory(false); return JSON.stringify(S.clock)`), normal);
    await page.setValue('#ck-solve', 'profile:performance');
    await page.click('#ck-confirm');
    assert.ok(await page.eval(`return !document.querySelector('#clock [role=status] .issues');`));
    await page.setValue('#ck-solve', 'profile:hsi');
    assert.deep(await activeClock(), [25, 25, 'HSI', false]);
    assert.ok(await page.eval(`return !S.clock.performanceConfirmed`));
  });
});

test('Clock separates Flash and board blockers from clock specification issues', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    for (const performance of [false, true]) {
      assert.ok(await page.eval(`
        setClock({ performance: ${performance}, sys: 'PLLCLK', pllIn: 0, pllPre: 1,
          pllMul: 12.5, pre: { CORE1: 1, HB: 2 } });
        renderAll();
        return clockCalc().HCLK === 156.25
          && !document.querySelector('#ck-spec-issues')
          && document.querySelector('[data-ck-blocker=flash]').textContent.includes('150 MHz')
          && !!document.querySelector('[data-ck-blocker=board]') === ${performance};
      `), `156.25 MHz shows the Flash blocker and, in Performance, the board blocker (mode: ${performance})`);
      if (performance) {
        await page.click('#ck-confirm');
        assert.ok(await page.eval(`
          return !!document.querySelector('[data-ck-blocker=flash]') && !document.querySelector('[data-ck-blocker=board]');
        `), 'confirming the board clears only its blocker');
      }
      assert.ok(await page.eval(`
        setClock({ pllMul: 12 });
        renderAll();
        return clockCalc().HCLK === 150 && !document.querySelector('#clock [role=status] .issues');
      `), '150 MHz and confirmed board conditions clear the firmware blockers');
    }
    assert.ok(await page.eval(`
      setClock({ pllMul: 20 });
      renderAll();
      return clockCalc().HCLK === 250
        && document.querySelector('#ck-spec-issues').textContent.includes('HB (above maximum)')
        && document.querySelector('[data-ck-blocker=flash]').textContent.includes('150 MHz')
        && !document.querySelector('[data-ck-blocker=board]');
    `), '250 MHz is outside the clock specification and above the Flash read limit');
  });
});

test('clock references expand independently and survive a redraw', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    assert.equal(await page.eval(`return document.querySelectorAll('.cnote[open]').length`), 0);
    await page.eval(`document.querySelector('#ck-buses summary').click(); renderClock(); return 1;`);
    assert.ok(await page.eval(`
      const rows = [...document.querySelectorAll('#ck-buses dd')];
      return !document.querySelector('#ck-notes').open && rows.length === Object.keys(M.clock.buses).length
        && rows.every(row => row.offsetHeight && [...row.children].map(s => s.textContent).join(',')
          === M.clock.buses[row.previousElementSibling.textContent].join(','));
    `));
    assert.ok(await page.eval(`
      document.querySelector('#ck-notes summary').click();
      const paragraphs = [...document.querySelectorAll('#ck-notes p')];
      return paragraphs.length > 1 && paragraphs.map(p => p.innerText).join('\\n') === M.clock.notes.trim();
    `));
  });
});

test('clock overview: solver presets, compact paths and undoable reset', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const initial = await page.eval(`return JSON.stringify(S.clock)`);
    const pinned = await page.eval(`
      const view = document.getElementById('view-clock');
      view.scrollTop = view.scrollHeight;
      const delta = document.querySelector('#clock .ck-overview').getBoundingClientRect().top - view.getBoundingClientRect().top;
      const scrolled = view.scrollTop;
      view.scrollTop = 0;
      return scrolled > 0 && Math.abs(delta) < 3;`);
    assert.ok(pinned, 'overview stays at the top while scrolling through the tree');
    await page.setValue('#ck-solve', 'max:CORE1');
    const solved = await page.eval(`return {
      state: JSON.stringify(S.clock), summary: document.querySelector('.ck-overview output').textContent,
      core: clockCalc().CORE1, hclk: clockCalc().HCLK,
      active: document.querySelectorAll('.cedge.on').length
    }`);
    assert.equal(solved.core, 400);
    assert.includes(solved.summary, `CORE1 ${solved.core} MHz`);
    assert.includes(solved.summary, `HCLK ${solved.hclk} MHz`);
    await page.click('#ck-compact');
    assert.equal(await page.eval(`return document.querySelectorAll('.cedge').length`), solved.active);
    await page.click('#ck-reset');
    assert.equal(await page.eval(`return JSON.stringify(S.clock)`), initial);
    assert.equal(await page.eval(`runHistory(false); return JSON.stringify(S.clock)`), solved.state);
    await page.setValue('#ck-solve', 'HB');
    assert.ok(await page.eval(`return document.activeElement.matches('#clock input.tgtin')`));
    assert.empty(page.problems());
  });
});

test('invalid PLL reference: show only reachable HSE choices and jump to the offending card', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    await page.setValue('#ck-sys', 'USBSS_PLL_CLK');
    await page.setValue('#ck-hse', '26');
    await page.setValue('#ck-issues', 'pll:USBSS_PLL');
    const issue = await page.eval(`return {
      id: document.activeElement.dataset.id,
      card: document.activeElement.textContent,
      summary: document.querySelector('#clock .issues').textContent
    }`);
    assert.equal(issue.id, 'pll:USBSS_PLL');
    assert.includes(issue.card, 'invalid reference: 26 MHz');
    assert.includes(issue.card, '20, 24, 25, 30, 32 MHz');
    assert.notOk(/40|60|80/.test(issue.card));
    assert.match(issue.summary, /USBSS_PLL \(invalid reference/);
    await page.setValue('#ck-hse', '25');
    assert.notOk(await page.eval(`return !!document.querySelector('[data-id="pll:USBSS_PLL"] .ck-reason')`));
    assert.empty(page.problems());
  });
});

for (const mcu of MCUS) {
  test(`${mcu}: the SYSCLK mux offers every source in the data, none disabled`, async () => {
    if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
    await withPage(async page => {
      await onClockTab(page, mcu);
      const r = await page.eval(`
        const sel = document.getElementById('ck-sys');
        if (!sel) return { missing: true };
        return {
          data: M.clock.sysclk.sources.map(s => typeof s === 'string' ? s : s.name),
          offered: Array.from(sel.options).map(o => o.value),
          disabled: Array.from(sel.options).filter(o => o.disabled).map(o => o.value),
          selectDisabled: !!sel.disabled,
        };`);
      assert.notOk(r.missing, 'the clock tab has no #ck-sys system-clock mux');
      assert.deep(r.offered, r.data, 'the mux does not offer exactly what clock.sysclk.sources lists');
      assert.empty(r.disabled, `${mcu}: SYSCLK options are disabled — greying is for branches that do not FEED sysclk, never for sources the user may not pick`);
      assert.notOk(r.selectDisabled, 'the SYSCLK mux itself is disabled');
    });
  });

  test(`${mcu}: the PLL source mux offers every input in the data, none disabled`, async () => {
    if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
    await withPage(async page => {
      await onClockTab(page, mcu);
      const r = await page.eval(`
        const sel = document.getElementById('ck-pllin');
        if (!M.clock.pll) return { noPll: true };
        if (!sel) return { missing: true };
        return {
          inputs: M.clock.pll.inputs.length,
          offered: Array.from(sel.options).length,
          disabled: Array.from(sel.options).filter(o => o.disabled).map(o => o.textContent.trim()),
          selectDisabled: !!sel.disabled,
        };`);
      if (r.noPll) return assert.ok(true, `${mcu} has no PLL in its clock block`);
      assert.notOk(r.missing, 'the clock tab has no #ck-pllin PLL source mux');
      assert.equal(r.offered, r.inputs, 'the PLL mux does not offer every clock.pll.inputs entry');
      assert.empty(r.disabled, `${mcu}: PLL source options are disabled`);
      assert.notOk(r.selectDisabled, 'the PLL source mux itself is disabled');
    });
  });
}

test('every clock control is reachable by a mouse, not covered by the connector layer', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32V006');
    const bad = [];
    for (const sel of ['#ck-sys', '#ck-pllin', '#ck-pllmul', '#ck-hse', 'select[data-pre]']) {
      const h = await page.hitTest(sel);
      if (h.missing) { bad.push(`${sel}: not rendered at all`); continue; }
      if (h.zeroSized) { bad.push(`${sel}: zero-sized box`); continue; }
      if (h.disabled) bad.push(`${sel}: disabled`);
      if (!h.reachable) bad.push(`${sel}: a click at its centre lands on ${h.covering}`);
      if (h.pointerEvents === 'none') bad.push(`${sel}: pointer-events:none`);
      if (h.visibility === 'hidden') bad.push(`${sel}: visibility:hidden`);
    }
    assert.empty(bad, 'clock controls a user cannot actually click');
  });
});

test('picking HSE reaches the engine: state, SYSCLK and the project dirty flag', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32V006');
    const before = await page.eval(`return { sys: S.clock.sys, dirty: PROJECT.dirty }`);
    assert.equal(before.sys, 'HSI', 'CH32V006 should start on HSI');

    await page.setValue('#ck-sys', 'HSE');
    const afterMux = await page.eval(`return {
      sys: S.clock.sys,
      shown: document.getElementById('ck-sys').value,
      dirty: PROJECT.dirty,
    }`);
    assert.equal(afterMux.sys, 'HSE', 'choosing HSE did not reach S.clock.sys — the mux is a dead control');
    assert.equal(afterMux.shown, 'HSE', 'the mux shows a different source than the engine holds');
    assert.ok(afterMux.dirty, 'a clock change must mark the project dirty');

    // a different crystal must move the numbers, or "selecting HSE" proves nothing
    // on this part: its default HSE is 24 MHz, exactly the HSI rate.
    await page.setValue('#ck-hse', '8');
    const at8 = await page.eval(`return { hse: S.clock.hse, sysclk: clockCalc().SYSCLK, hclk: clockCalc().HCLK }`);
    assert.equal(at8.hse, 8, 'the HSE crystal frequency input is not wired to the engine');
    assert.equal(at8.sysclk, 8, 'SYSCLK did not follow the HSE crystal');

    // Out of datasheet range -> flagged, not silently accepted. The limit comes from
    // the MCU file, never from a number written here: the DS ceiling on this part was
    // corrected from 25 to 32 MHz mid-round, and QA must not red-light over that.
    const tooFast = await page.eval(`return M.clock.sources.HSE.max_mhz + 8`);
    await page.setValue('#ck-hse', String(tooFast));
    const over = await page.eval(`return {
      max: M.clock.sources.HSE.max_mhz,
      over: clockCalc().over,
      cls: document.querySelector('.cnode[data-id=HSE]').className,
    }`);
    assert.includes(over.over, 'HSE', `${tooFast} MHz is past the datasheet maximum of ${over.max} and must be reported out of spec`);
    assert.includes(over.cls, 'over', 'the HSE box must be drawn red when the crystal is out of spec');
  });
});

test('choosing HSE switches the RCC crystal on and claims XI/XO (CubeMX coupling)', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32V006');
    await page.setValue('#ck-sys', 'HSE');
    const r = await page.eval(`
      const hse = Object.keys(S.periph.RCC.settings).find(n => /HSE/i.test(n));
      return {
        setting: hse ? S.periph.RCC.settings[hse] : null,
        PA1: E.pins.PA1 ? E.pins.PA1.label : null,
        PA2: E.pins.PA2 ? E.pins.PA2.label : null,
      };`);
    assert.notEqual(r.setting, 'Disable',
      'SYSCLK is running from HSE while RCC still says the crystal is disabled — selecting HSE must enable it');
    assert.equal(r.PA1, 'RCC_XI', 'PA1 must carry RCC_XI once the crystal is on');
    assert.equal(r.PA2, 'RCC_XO', 'PA2 must carry RCC_XO once the crystal is on');
  });
});

test('HSE through the PLL enables the crystal too', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32V006');
    const hseIndex = await page.eval(`return M.clock.pll.inputs.findIndex(i => i.source === 'HSE')`);
    assert.notEqual(hseIndex, -1, 'CH32V006 PLL should accept HSE as an input');
    await page.setValue('#ck-pllin', String(hseIndex));
    await page.setValue('#ck-sys', 'PLLCLK');
    const r = await page.eval(`
      const hse = Object.keys(S.periph.RCC.settings).find(n => /HSE/i.test(n));
      return {
        pllIn: S.clock.pllIn, sys: S.clock.sys,
        pllclk: clockCalc().PLLCLK, sysclk: clockCalc().SYSCLK,
        setting: hse ? S.periph.RCC.settings[hse] : null,
        PA1: E.pins.PA1 ? E.pins.PA1.label : null,
      };`);
    assert.equal(r.pllIn, hseIndex, 'the PLL source mux is a dead control');
    assert.equal(r.sys, 'PLLCLK', 'the SYSCLK mux would not take PLLCLK');
    assert.equal(r.sysclk, r.pllclk, 'SYSCLK should equal PLLCLK once the mux points at the PLL');
    assert.notEqual(r.setting, 'Disable', 'the PLL is fed from HSE, so the crystal must be enabled');
    assert.equal(r.PA1, 'RCC_XI', 'PA1 must carry RCC_XI when the PLL runs from HSE');
  });
});

test('switching back to HSI leaves the RCC crystal exactly as the user left it', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32V006');
    await page.setValue('#ck-sys', 'HSE');
    const on = await page.eval(`
      const n = Object.keys(S.periph.RCC.settings).find(x => /HSE/i.test(x));
      return S.periph.RCC.settings[n];`);
    await page.setValue('#ck-sys', 'HSI');
    const after = await page.eval(`
      const n = Object.keys(S.periph.RCC.settings).find(x => /HSE/i.test(x));
      return { setting: S.periph.RCC.settings[n], sys: S.clock.sys, PA1: E.pins.PA1 ? E.pins.PA1.label : null };`);
    assert.equal(after.sys, 'HSI', 'the mux would not go back to HSI');
    assert.equal(after.setting, on,
      'moving the mux away from HSE must not switch the crystal off — that is the user\'s setting, not ours');
    assert.equal(after.PA1, 'RCC_XI', 'PA1 stays RCC_XI until the user disables the crystal in RCC');
  });
});

test('the clock tab never shows a value the engine does not hold', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32V006');
    await page.setValue('#ck-sys', 'PLLCLK');
    await page.setValue('#ck-hse', '12');
    // leave the tab and come back, the way a user does
    await page.click('[data-view="pinout"]');
    await page.click('[data-view="clock"]');
    const r = await page.eval(`return {
      stateSys: S.clock.sys, shownSys: document.getElementById('ck-sys').value,
      stateHse: String(S.clock.hse), shownHse: document.getElementById('ck-hse').value,
      statePll: String(S.clock.pllIn), shownPll: document.getElementById('ck-pllin').value,
    }`);
    const drift = [];
    if (r.stateSys !== r.shownSys) drift.push(`SYSCLK mux shows ${r.shownSys}, engine holds ${r.stateSys}`);
    if (r.stateHse !== r.shownHse) drift.push(`HSE input shows ${r.shownHse}, engine holds ${r.stateHse}`);
    if (r.statePll !== r.shownPll) drift.push(`PLL mux shows ${r.shownPll}, engine holds ${r.statePll}`);
    assert.empty(drift, 'the clock controls and the engine disagree');
  });
});

test('clock selections survive undo and redo', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32V006');
    await page.setValue('#ck-sys', 'HSE');
    const afterPick = await page.eval(`return S.clock.sys`);
    assert.equal(afterPick, 'HSE', 'nothing to undo — the mux never reached the engine');
    await page.eval(`runHistory(false); renderAll(); return 1;`);
    assert.equal(await page.eval(`return S.clock.sys`), 'HSI', 'undo did not take the clock change back');
    await page.eval(`runHistory(true); renderAll(); return 1;`);
    assert.equal(await page.eval(`return S.clock.sys`), 'HSE', 'redo did not put the clock change back');
  });
});

test('CH32H417: peripheral kernel-clock muxes sit in the card grid, live, and off the tree', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const r = await page.eval(`
      const tree = id => !!document.querySelector('#ctreewrap .cnode[data-id="' + id + '"]');
      const grid = id => !!document.querySelector('.cgrid .cnode[data-id="' + id + '"]');
      const sel = document.querySelector('.cgrid select[data-pre="USBFS"]');
      const pick = sel && Array.from(sel.options).map(o => o.value).find(v => v !== sel.value);
      if (pick) { sel.value = pick; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      return {
        usbfsGrid: grid('pre:USBFS'), usbfsTree: tree('pre:USBFS'),
        hbTree: tree('pre:HB'), hbGrid: grid('pre:HB'),
        pick, state: String(S.clock.pre.USBFS),
      };`);
    assert.ok(r.usbfsGrid, 'USBFS is not in the peripheral grid');
    assert.notOk(r.usbfsTree, 'USBFS is drawn in the bus tree as well as the grid');
    assert.ok(r.hbTree && !r.hbGrid, 'the HB bus prescaler must stay in the tree');
    assert.equal(r.state, r.pick, 'the USBFS divider in the grid is a dead control');

    await page.eval(`markSaved(savePoint()); return true;`);
    await onClockTab(page, 'CH32V006');
    assert.notOk(await page.eval(`return !!document.querySelector('.cgrid')`),
      'CH32V006 has no off-chain peripheral muxes, so it must have no grid');
  });
});

test('peripheral panel shows live clock badges, flags out-of-spec taps, and jumps to the clock node', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`
      openMcu(MCU_FILES['CH32H417']);
      [...document.querySelectorAll('.tree .item')]
        .find(el => el.textContent.trim().split(/\\s+/)[0] === 'USBFS').click();
      return 1;`);
    const initial = await page.eval(`
      return [...document.querySelectorAll('#mode .pi-clkbtn')].map(b => ({
        text: b.textContent.trim(),
        node: b.dataset.clockNode,
        over: b.classList.contains('over'),
      }));`);
    assert.equal(initial.length, 2);
    assert.ok(initial[0].text.includes('Kernel') && initial[0].text.includes('48 MHz') && !initial[0].over);
    assert.equal(initial[0].node, 'pre:USBFS');
    assert.equal(initial[1].node, 'pre:HB');

    await page.click('#mode .pi-clkbtn[data-clock-node="pre:USBFS"]');
    await page.waitFor(`!U.clockPending`);
    const jumped = await page.eval(`
      return {
        clockActive: document.getElementById('view-clock').classList.contains('active'),
        flashed: !!document.querySelector('#clock .cnode[data-id="pre:USBFS"].flash'),
      };`);
    assert.ok(jumped.clockActive && jumped.flashed, 'clicking a clock badge opens Clock Configuration and highlights its node');

    await page.eval(`
      const s = document.querySelector('#clock select[data-pre="USBFS"]');
      s.value = '8';
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return 1;`);
    await page.click('[data-view="pinout"]');
    const broken = await page.eval(`
      const b = document.querySelector('#mode .pi-clkbtn[data-clock-node="pre:USBFS"]');
      return { text: b.textContent.trim(), over: b.classList.contains('over') };`);
    assert.ok(broken.over && broken.text.includes('60 MHz'),
      `expected over-spec 60 MHz badge on USBFS /8, got ${JSON.stringify(broken)}`);
  });
});

test('the clock tab is silent: no console errors or warnings while configuring it', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    for (const mcu of MCUS) {
      await onClockTab(page, mcu);
      await page.eval(`
        const sys = document.getElementById('ck-sys');
        for (const o of sys.options) { sys.value = o.value; sys.dispatchEvent(new Event('change', { bubbles: true })); }
        document.querySelectorAll('select[data-pre]').forEach(s => {
          for (const o of s.options) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); }
        });
        return 1;`);
    }
    assert.empty(page.problems(), 'the clock tab wrote to the console');
  });
});

test('QSPI SCK badge reveals the prescaler and the timing preview follows command edits', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES.CH32H417); setSetting('QSPI1', 'Mode', 'Quad-SPI'); selectPeripheral('QSPI1');`);
    const badge = '#mode [data-focus-param="prescaler"]';
    assert.includes(await page.eval(`return document.querySelector('${badge}').textContent`), '25 MHz');
    await page.click('#cbody tr.grp');
    await page.click(badge);
    assert.equal(await page.eval('return document.activeElement.dataset.pn'), 'prescaler');
    await page.setValue('#cbody [data-pn="prescaler"]', '3');
    assert.includes(await page.eval(`return document.querySelector('${badge}').textContent`), '6.25 MHz');
    await page.setValue('#cbody [data-pn="ckmode"]', 'Mode 3');
    await page.setValue('#cbody [data-pn="com_imode"]', '1-wire');
    await page.setValue('#cbody [data-pn="com_dmode"]', '4-wire');
    assert.match(await page.eval(`return document.querySelector('.spidiag-svg').getAttribute('aria-label')`),
      /Mode 3, 10 SCK cycles, idle high/);
    assert.equal(await page.eval(`return document.querySelectorAll('.qspi-phases li').length`), 2);
    assert.empty(page.problems());
  });
});

test('SPI panel shows live SCK badge, live prescaler dividers (including HSCR), and reactive SVG timing diagram', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const r = await page.eval(`
      document.querySelector('.tab[data-view="pinout"]').click();
      setClock({ sys: 'PLLCLK', pllMul: 16, pre: { CORE1: 1, HB: 4 } }); // HCLK = 100 MHz
      setSetting('SPI1', 'Mode', 'Full-Duplex Master');
      const cat = [...document.querySelectorAll('.cat')].find(c => c.textContent.includes('Connectivity'));
      if (cat && cat.classList.contains('collapsed')) cat.querySelector('button').click();
      [...document.querySelectorAll('.item')].find(x => /\\bSPI1\\b/.test(x.textContent)).click();
      document.querySelector('#ctabs .ctab[data-ctab="param"]').click();

      const beforeOpts = [...document.querySelectorAll('#cbody select[data-pn="prescaler"] option')].map(o => o.textContent);
      const beforeBadge = [...document.querySelectorAll('#mode .pi-clkbtn')].map(b => b.textContent.trim());
      const beforeHd = document.querySelector('#cbody .spidiag-hd')?.textContent.trim();

      const hs = document.querySelector('#cbody select[data-pn="high_speed"]');
      hs.value = 'Mode 1 (HSRXEN)';
      hs.dispatchEvent(new Event('change', { bubbles: true }));
      const cp = document.querySelector('#cbody select[data-pn="cpol"]');
      cp.value = 'High';
      cp.dispatchEvent(new Event('change', { bubbles: true }));
      const ds = document.querySelector('#cbody select[data-pn="datasize"]');
      ds.value = '16 bits';
      ds.dispatchEvent(new Event('change', { bubbles: true }));

      const afterOpts = [...document.querySelectorAll('#cbody select[data-pn="prescaler"] option')].map(o => o.textContent);
      const afterBadge = [...document.querySelectorAll('#mode .pi-clkbtn')].map(b => b.textContent.trim());
      const afterHd = document.querySelector('#cbody .spidiag-hd')?.textContent.trim();
      const bitLabels = [...document.querySelectorAll('#cbody .spidiag-svg .sd-bit')].map(t => t.textContent);
      return { beforeOpts, beforeBadge, beforeHd, afterOpts, afterBadge, afterHd, bitLabels };
    `);
    assert.ok(r.beforeBadge.some(t => /SCK.*\/16.*6\.25 MHz/.test(t)), `expected SCK /16 — 6.25 MHz badge, got ${JSON.stringify(r.beforeBadge)}`);
    assert.equal(r.beforeOpts[0], '/2 — 50 MHz');
    assert.equal(r.beforeOpts[3], '/16 — 6.25 MHz');
    assert.match(r.beforeHd, /SPI Mode 0.*8-bit/);
    assert.equal(r.afterOpts[1], '/3 (HS) — 33.3333 MHz');
    assert.equal(r.afterOpts[3], '/5 (HS) — 20 MHz');
    assert.ok(r.afterBadge.some(t => /SCK.*\/5 HS.*20 MHz/.test(t)), `expected HS SCK badge, got ${JSON.stringify(r.afterBadge)}`);
    assert.match(r.afterHd, /SPI Mode 2.*16-bit/);
    assert.ok(r.bitLabels.includes('b15') && r.bitLabels.includes('b0'), `expected 16-bit labels, got ${JSON.stringify(r.bitLabels)}`);
    assert.empty(page.problems(), 'SPI parameter interactions wrote to the console');
  });
});

test('CH32H417: HSADC tile distinguishes mux input from the divided converter clock', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const r = await page.eval(`
      setClock({ preSrc: { HSADC: 'USBHS_PLL_CLK' } });
      setParam('HSADC', 'clkdiv', 4);
      const tile = clockGraph(M.clock, S.clock, clockCalc()).nodes.find(n => n.id === 'pre:HSADC');
      const rows = computedRows('HSADC');
      return { title: tile.title, source: tile.val, converter: tile.inp, rows };`);
    assert.match(r.title, /input clock/);
    assert.equal(r.source, 480);
    assert.equal(r.converter, 'converter: 96 MHz (/5)');
    assert.equal(r.rows.find(row => row.name === 'Steady-state conversion rate')?.value, 19.2);
  });
});

test('CH32H417: the LTDC tile flags the pin limit only when the output is enabled', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const r = await page.eval(`
      setClock({ preSrc: { LTDC: 'SERDES_PLL clock / 2' } });
      const tile = () => clockGraph(M.clock, S.clock, clockCalc()).nodes.find(n => n.id === 'pre:LTDC');
      const before = tile().over;
      setSetting('LTDC', 'Sync and clock', 'Enabled');
      const { over, lim } = tile();
      return { before, over, lim };`);
    assert.equal(r.before, false);
    assert.equal(r.over, true);
    assert.match(r.lim, /output max 200 MHz/);
  });
});

test('CH32H417: LSI shows its typical frequency and the datasheet range', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const text = await page.eval(`return document.querySelector('#clock [data-id="LSI"]').textContent;`);
    assert.match(text, /40\s*kHz typical/);
    assert.ok(text.includes('25\u201360 kHz'));
  });
});

test('CH32H417: choosing SERDES_PLL/2 connects the SerDes PLL to SYSCLK', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const r = await page.eval(`
      const sel = document.getElementById('ck-sys');
      sel.value = 'SERDES_PLL/2';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const result = clockCalc();
      const graph = clockGraph(M.clock, S.clock, result);
      return {
        sys: S.clock.sys,
        mhz: result.SYSCLK,
        edges: graph.edges.filter(e => e.to === 'SYSCLK' && e.active).map(e => e.from),
      };`);
    assert.equal(r.sys, 'SERDES_PLL/2');
    assert.equal(r.mhz, 312.5);
    assert.deep(r.edges, ['pll:SERDES_PLL']);
    assert.empty(page.problems(), 'choosing the divided source wrote to the console');
  });
});

test('CH32H417: typing a V5F target into the tree solves the clock in one undo step', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const r = await page.eval(`
      const type = (tap, v) => {
        document.querySelector('#clock button[data-target="' + tap + '"]').click();
        const inp = document.querySelector('#clock input.tgtin');
        inp.value = v;
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      };
      const targets = [...document.querySelectorAll('#clock button[data-target]')].map(b => b.dataset.target);
      type('CORE1', '400');
      const c = clockCalc();
      const note = document.querySelector('#clock .tnote')?.textContent;
      type('HB', '333');
      const hb = clockCalc().HB, note2 = document.querySelector('#clock .tnote')?.textContent;
      runHistory(false);
      const back = clockCalc();
      return { targets, core: c.CORE1, hclk: c.HCLK, over: c.over, note, hb, note2, backHb: back.HB, noteAfterUndo: document.querySelector('#clock .tnote')?.textContent };
    `);
    assert.deep(r.targets.sort(), ['CORE1', 'HB']);
    assert.equal(r.core, 400);
    assert.ok(r.hclk <= 160);
    assert.deep(r.over, []);
    assert.match(r.note, /target 400 MHz/);
    assert.equal(r.hb, 150, 'the solver stops at the firmware Flash limit');
    assert.match(r.note2, /target 333 \u2192 150 MHz/);
    assert.equal(r.backHb, 100, 'one undo returns to the 400/100 solution');
    assert.equal(r.noteAfterUndo, undefined, 'the note does not outlive the frequency it describes');
    assert.empty(page.problems(), 'typing a target wrote to the console');
  });
});

test('CH32H417: typing a timer frequency and a duty cycle sets PSC, ARR and the pulse', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const r = await page.eval(`
      document.querySelector('.tab[data-view="pinout"]').click();
      setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
      selectPeripheral('TIM1');
      document.querySelector('#ctabs .ctab[data-ctab="param"]').click();
      const type = (sel, v) => {
        document.querySelector('#cbody button' + sel).click();
        const inp = document.querySelector('#cbody input.tgtin');
        inp.value = v;
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      };
      type('[data-tt="duty"][data-tc="1"]', '20');
      type('[data-tt="hz"]', '20000');
      const hz = document.querySelector('#cbody button[data-tt="hz"]').textContent;
      const duty = document.querySelector('#cbody button[data-tt="duty"]').textContent;
      return { hz, duty, psc: paramValue('TIM1', 'prescaler'), arr: paramValue('TIM1', 'period'),
               pulse: channelParamValue('TIM1', 1, 'pulse'), undo: undoLabel() };
    `);
    assert.equal(r.hz, '20000');
    assert.equal(r.duty, '20', 'the duty cycle survives the new frequency');
    assert.equal(r.pulse, 250, '20 % of ARR + 1 = 1250');
    assert.equal(r.undo, 'TIM1 frequency', 'PSC, ARR and the pulse move as one undo step');
    assert.empty(page.problems(), 'typing a timer target wrote to the console');
  });
});

test('CH32X035: ADC1 Parameter Settings shows its clock, conversion time and a red rate over the datasheet', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32X035');
    const r = await page.eval(`
      document.querySelector('.tab[data-view="pinout"]').click();
      toggleSetting('ADC1', 'Channels', 'IN0');
      toggleSetting('ADC1', 'Channels', 'IN1');
      setParam('ADC1', 'prescaler', 'HCLK/4');
      selectPeripheral('ADC1');
      document.querySelector('#ctabs .ctab[data-ctab="param"]').click();
      const rows = {};
      for (const tr of document.querySelectorAll('#cbody tr.calc')) {
        rows[tr.cells[0].firstChild.textContent] = { v: tr.cells[1].textContent, warn: tr.classList.contains('warn') };
      }
      return rows;
    `);
    assert.equal(r['ADC clock'].v, '12 MHz');
    assert.ok(r['ADC clock'].warn, '12 MHz is over the 8 MHz datasheet maximum');
    assert.equal(r['Conversion time'].v, '2 µs', '(11 + 13) cycles at 12 MHz');
    assert.ok(r['Conversion rate'].warn, '500 kSPS is over 470');
    assert.equal(r['Sequence time'].v, '4 µs');
    // IN1 gets its own sampling time from its row in the per-channel group
    const p = await page.eval(`
      const sel = document.querySelector('#cbody select[data-cv="ADC1"][data-cs="IN1"]');
      if (!sel) return { missing: true };
      const before = sel.closest('tr').cells[0].textContent;
      sel.value = '5 cycles';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const seq = [...document.querySelectorAll('#cbody tr.calc')].find(tr => tr.cells[0].firstChild.textContent === 'Sequence time');
      const row = document.querySelector('#cbody select[data-cv="ADC1"][data-cs="IN1"]').closest('tr');
      return { before, after: row.cells[0].textContent, seq: seq.cells[1].textContent,
        c: cSource().includes('ADC_RegularChannelConfig(ADC1, ADC_Channel_1, 2, ADC_SampleTime_5Cycles);') };
    `);
    assert.notOk(p.missing, 'no per-channel sampling-time editor for IN1');
    assert.ok(p.before.includes('follows Sampling time'), p.before);
    assert.ok(p.after.includes('1.5 µs') && !p.after.includes('follows'), p.after);
    assert.equal(p.seq, '3.5 µs', '2 µs for IN0 + 1.5 µs for IN1');
    assert.ok(p.c, 'the generated call carries IN1 its own sample time');
    // ↑ on IN1 makes it rank 1, and the generated sequence follows
    const m = await page.eval(`
      document.querySelector('#cbody button[data-co="ADC1"][data-cs="IN1"][data-cd="-1"]').click();
      const first = document.querySelector('#cbody select[data-cv="ADC1"]').closest('tr').cells[0].textContent;
      return { first, up: document.querySelector('#cbody button[data-co="ADC1"][data-cs="IN1"][data-cd="-1"]').disabled,
        c: cSource().includes('ADC_RegularChannelConfig(ADC1, ADC_Channel_1, 1, ADC_SampleTime_5Cycles);') };
    `);
    assert.ok(m.first.startsWith('Rank 1: IN1'), m.first);
    assert.ok(m.up, 'the first rank cannot move earlier');
    assert.ok(m.c, 'IN1 is rank 1 in the generated C');
    assert.empty(page.problems(), 'the ADC rows wrote to the console');
  });
});

test('CH32X035: ADC1 Parameter Settings shows the pin of each rank, the timer trigger rate and a no-DMA hint', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32X035');
    const r = await page.eval(`
      document.querySelector('.tab[data-view="pinout"]').click();
      toggleSetting('ADC1', 'Channels', 'IN0');
      toggleSetting('ADC1', 'Channels', 'IN1');
      setParam('ADC1', 'trig', 'TIM1 TRGO');
      selectPeripheral('ADC1');
      document.querySelector('#ctabs .ctab[data-ctab="param"]').click();
      const calc = name => [...document.querySelectorAll('#cbody tr.calc')].find(tr => tr.cells[0].firstChild.textContent === name);
      const out = {
        ranks: [...document.querySelectorAll('#cbody select[data-cv="ADC1"]')].map(s => s.closest('tr').cells[0].textContent),
        trig: calc('Trigger rate') && calc('Trigger rate').cells[0].textContent,
        seq: calc('Sequence time').cells[0].textContent,
      };
      out.btnText = calc('Sequence time').querySelector('button[data-dadd]').textContent;
      calc('Sequence time').querySelector('button[data-dadd]').click();
      out.dma = engineDmaRequests().map(x => x.request + '@' + x.channel);
      out.seqDma = calc('Sequence time').cells[0].textContent;
      out.btn = !!calc('Sequence time').querySelector('button[data-dadd]');
      return out;
    `);
    assert.ok(r.ranks[0].includes('PA0') && r.ranks[1].includes('PA1'), r.ranks.join(' | '));
    assert.ok(r.trig && r.trig.includes('TIM1'), r.trig || 'a timer trigger adds a Trigger rate row');
    assert.match(r.seq, /no DMA/);
    assert.equal(r.btnText, 'Add DMA ADC1 → channel 1');
    assert.deep(r.dma, ['ADC1@1'], 'the button books the ADC1 request');
    assert.match(r.seqDma, /ADC1 on DMA channel 1/);
    assert.notOk(r.btn, 'the button goes once ADC1 has a DMA request');
    assert.empty(page.problems(), 'the ADC rows wrote to the console');
  });
});

test('CH32L103: the Add DMA button names the request that already holds the only ADC1 channel', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32L103');
    const r = await page.eval(`
      document.querySelector('.tab[data-view="pinout"]').click();
      addDmaRequest('USART4_TX');
      toggleSetting('ADC1', 'Channels', 'IN0');
      toggleSetting('ADC1', 'Channels', 'IN1');
      selectPeripheral('ADC1');
      document.querySelector('#ctabs .ctab[data-ctab="param"]').click();
      const row = [...document.querySelectorAll('#cbody tr.calc')].find(tr => tr.cells[0].firstChild.textContent === 'Sequence time');
      const b = row.querySelector('button[data-dadd]');
      return { note: row.cells[0].textContent, clash: b.classList.contains('clash'), text: b.textContent };
    `);
    assert.match(r.note, /DMA channel 1 is held by USART4_TX/);
    assert.ok(r.clash, 'the button is marked as a clash');
    assert.equal(r.text, 'Add DMA ADC1 → channel 1');
    assert.empty(page.problems(), 'the ADC rows wrote to the console');
  });
});

test('CH32H417: one ADC channel gets a DMA row with the same one-click Add DMA', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const r = await page.eval(`
      document.querySelector('.tab[data-view="pinout"]').click();
      toggleSetting('ADC1', 'Channels', 'IN0');
      selectPeripheral('ADC1');
      document.querySelector('#ctabs .ctab[data-ctab="param"]').click();
      const calc = name => [...document.querySelectorAll('#cbody tr.calc')].find(tr => tr.cells[0].firstChild.textContent === name);
      const out = { seq: !!calc('Sequence time'), btn: calc('DMA').querySelector('button[data-dadd]').textContent };
      calc('DMA').querySelector('button[data-dadd]').click();
      out.val = calc('DMA').cells[1].textContent;
      return out;
    `);
    assert.notOk(r.seq, 'one channel has no sequence');
    assert.equal(r.btn, 'Add DMA ADC1 → channel 1');
    assert.equal(r.val, 'channel 1', 'the row names the channel after the click');
    assert.empty(page.problems(), 'the ADC rows wrote to the console');
  });
});

test('CH32H417: a focused peripheral clock card shows an arrow from its source; the ADC column does not cross', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await onClockTab(page, 'CH32H417');
    const r = await page.eval(`return (async () => {
      const q = id => [...document.querySelectorAll('#clock .cnode')].find(d => d.dataset.id === id);
      const state = () => ({ paths: document.querySelectorAll('#ck-srcarrow path').length,
        hl: [...document.querySelectorAll('#clock .cnode.srchl')].map(d => d.dataset.id) });
      const order = q('pre:ADC_PLL').offsetTop < q('pre:ADCPRE').offsetTop;
      // Where the arrow tip lands on the card: 'top' for a first-row card, 'left' below it.
      const entry = id => {
        q(id).focus();
        const [x, y] = document.querySelector('#ck-srcarrow path.head').getAttribute('d').slice(1).split(' ').map(Number);
        const o = document.getElementById('clock').getBoundingClientRect(), b = q(id).getBoundingClientRect();
        return Math.abs(y - (b.top - o.top)) < 1 && x > b.left - o.left ? 'top'
          : Math.abs(x - (b.left - o.left)) < 1 && y > b.top - o.top ? 'left' : 'none';
      };
      const ent = { USBFS: entry('pre:USBFS'), ETH1G: entry('pre:ETH1G') };
      q('pre:USBFS').focus();
      const on = state();
      const s = q('pre:USBFS').querySelector('select[data-presrc]');
      s.value = s.options[s.options.length - 1].value === s.value ? s.options[0].value : s.options[s.options.length - 1].value;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      const want = q('pre:USBFS').dataset.src;
      await new Promise(res => setTimeout(res, 20));
      const after = state();
      document.querySelector('#clock button[data-target]').focus();
      await new Promise(res => setTimeout(res, 20));
      return { order, ent, on, want, after, off: state() };
    })();`);
    assert.ok(r.order, 'ADC_PLL (fed from the top of the tree) sits above ADCPRE (fed from PPRE2)');
    assert.deep(r.ent, { USBFS: 'top', ETH1G: 'left' }, 'first-row cards are entered from the top, lower rows from the side');
    assert.deep(r.on, { paths: 2, hl: ['pll:USBHS_PLL'] });
    assert.deep(r.after, { paths: 2, hl: [r.want] }, 'the arrow follows a source change made inside the card');
    assert.deep(r.off, { paths: 0, hl: [] }, 'the arrow goes when focus leaves the card');
    assert.empty(page.problems(), 'the source arrow wrote to the console');
  });
});

// =============================================================================
//  THE PLANTED BREAK — the sweep above is green, and green is a claim about the app
//  that is worth exactly as much as the proof that it could have been red.
//
//  CH32H417 is why this is not ceremony. Its `#ck-pllin` carries 6 PLL sources
//  and its `#ck-sys` six sources; a renderer that quietly truncated either would
//  look completely normal on CH32V006 (2 PLL inputs, 3 sysclk sources) and on CH32X035
//  (no PLL at all). The two mutations below are that defect, applied to a COPY of
//  dist/index.html so nothing in the tree is touched, and each must be caught ON THE PART
//  WITH THE LONG LISTS. If a mutation ever stops being caught, the sweep has gone blind
//  and adding another part to MCUS will not bring it back.
//
//  This is the same shape as tools/coverage_selftest.py and tests/source_order.test.js:
//  mutate, watch it go red, restore. Here "restore" is free — the mutant is a temp file.
// =============================================================================
// The one-string dist mutation lives in tests/lib/mutant.js now (round 6), so every
// real-browser suite plants its breaks the same way. Same contract: `{ file }` or `{ error }`.
import { withMutantDist as mutantOf } from './lib/mutant.js';

// [anchor in dist/index.html, the truncation, which mux it cripples, what the sweep says]
const BREAKS = [
  ['sel.pllIn.map(i2 =>', 'sel.pllIn.slice(0, 2).map(i2 =>', 'ck-pllin',
   'the PLL source mux offers 2 of the 6 sources CH32H417 has'],
  ['sel.sys.map(s =>', 'sel.sys.slice(0, 1).map(s =>', 'ck-sys',
   'the SYSCLK mux offers 1 of the 6 sources CH32H417 has'],
];

for (const [find, replace, id, what] of BREAKS) {
  test(`planted break: a truncated #${id} is caught on CH32H417 (${what})`, async () => {
    if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
    const m = mutantOf(find, replace);
    assert.notOk(m.error, m.error || '');
    await withPage(async page => {
      await onClockTab(page, 'CH32H417');
      // Exactly the comparison the sweep makes, run against the crippled app.
      const r = await page.eval(`
        const sys = document.getElementById('ck-sys'), pll = document.getElementById('ck-pllin');
        return {
          sysData: M.clock.sysclk.sources.length,
          sysOffered: sys ? sys.options.length : -1,
          pllData: M.clock.pll.inputs.length,
          pllOffered: pll ? pll.options.length : -1,
        };`);
      const short = id === 'ck-sys'
        ? { data: r.sysData, offered: r.sysOffered }
        : { data: r.pllData, offered: r.pllOffered };
      assert.ok(short.offered < short.data,
        `the mutation did not take: #${id} still offers ${short.offered} of ${short.data} — `
        + `the anchor ${JSON.stringify(find)} is no longer the code that builds this mux, `
        + 'so the sweep above is no longer known to be able to fail');
      // ...and the OTHER mux is untouched, so a break that blanks the whole tab does not
      // read as a pass here.
      const other = id === 'ck-sys'
        ? { data: r.pllData, offered: r.pllOffered, name: 'ck-pllin' }
        : { data: r.sysData, offered: r.sysOffered, name: 'ck-sys' };
      assert.equal(other.offered, other.data,
        `#${other.name} should be unaffected by this mutation, but offers ${other.offered} of ${other.data}`);
    }, { url: m.file });
  });
}
