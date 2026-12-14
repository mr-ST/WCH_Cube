// =============================================================================
// The Waveforms tab edits the chain itself: "+ timer" switches one on and asks for a
// rate, "Drives → + add" links it, a click on an arrow removes the link, and every
// one of those is a single undo step.
// =============================================================================
import { suite, test, assert } from './lib/harness.js';
import { withPage, browserAvailable } from './lib/browser.js';

suite('waveforms tab (real browser)');

const NO_BROWSER = 'no headless browser here, so the Waveforms tab was not driven';

test('CH32H417: switch a timer on, set its rate, link it, then remove the link from the graph', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES['CH32H417']); return 1;`);
    await page.click('[data-view="timers"]');
    const pick = (sel, v) => page.eval(`
      const s = document.querySelector('#timers ${sel}');
      s.value = [...s.options].find(o => o.textContent.startsWith(${JSON.stringify(v)})).value;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return 1;`);

    await pick('select[data-tm-add]', 'TIM2');
    const asked = await page.eval(`
      const inp = document.querySelector('#timers .tmedit input.tgtin');
      if (!inp) return null;
      inp.value = '1000';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return { sel: U.tmSel, hz: timerFrequency('TIM2').hz };`);
    assert.deep(asked, { sel: 'TIM2', hz: 1000 }, '"+ timer" switches TIM2 on and opens its frequency target');

    await pick('select[data-tm-drive]', 'TIM3');
    const linked = await page.eval(`return {
      links: timerOverview().links.map(l => l.from + '>' + l.to + ':' + l.warn),
      smode: paramValue('TIM3', 'smode'), trgo: paramValue('TIM2', 'trgo'), undo: undoLabel(),
      arrows: document.querySelectorAll('#timers [data-tm-link]').length };`);
    assert.deep(linked, { links: ['TIM2>TIM3:'], smode: 'Trigger', trgo: 'Update', undo: 'TIM3 ← TIM2', arrows: 1 });

    await page.eval(`document.querySelector('#timers [data-tm-link="0"] .tm-edge').dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1;`);
    assert.equal(await page.eval(`return paramValue('TIM3', 'smode')`), 'Disable', 'a click on the arrow removes the link');
    await page.eval(`runHistory(false); renderAll(); return 1;`);
    assert.equal(await page.eval(`return document.querySelectorAll('#timers [data-tm-link]').length`), 1, 'undo puts it back');

    // a DMA request the timer raises is an arrow to its channel; the channel opens its controller
    const dma = await page.eval(`addDmaRequest('TIM2_UP'); renderAll();
      const n = document.querySelector('#timers .tm-node.dma');
      return { arrows: document.querySelectorAll('#timers .tm-dma').length,       label: n && [...n.querySelectorAll('text')].map(t => t.textContent).join(' / '), open: n && n.dataset.tmOpen };`);
          assert.deep(dma, { arrows: 1, label: 'DMA1 CH1 / DMA channel', open: 'DMA1' });
    await page.eval(`document.querySelector('#timers .tm-node.dma').dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1;`);
    assert.equal(await page.eval(`return S.sel`), 'DMA1', 'a click on the DMA channel opens its controller');

    // the card lists the timer's pins; a GPIO on one of them turns the line red; a click opens Pinout
    await page.click('[data-view="timers"]');
    const pins = () => page.eval(`const t = document.querySelector('#timers .tm-node[data-tm-pid="TIM2"] .tm-pins');
      return t && { text: t.textContent, warn: t.classList.contains('warn') };`);
    assert.deep(await pins(), { text: 'no pins', warn: false });
    const { pin, sig } = await page.eval(`setSetting('TIM2', 'Channel1', 'PWM Generation CH1'); renderAll();
      const pin = Object.keys(E.pins).find(p => E.pins[p].claims.some(c => c.who === 'TIM2'));
      return { pin, sig: E.pins[pin].claims[0].signal.replace('TIM2_', '') };`);
    assert.deep(await pins(), { text: `${sig}=${pin}`, warn: false });
    await page.eval(`assignSignal(${JSON.stringify(pin)}, { gpio: 'GPIO_Output' }); renderAll(); return 1;`);
    assert.deep(await pins(), { text: `${sig}=${pin}`, warn: true }, 'a pin clash shows on the card');
    await page.eval(`document.querySelector('#timers .tm-node[data-tm-pid="TIM2"] .tm-pins').dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1;`);
    assert.equal(await page.eval(`return S.sel`), 'TIM2', 'a click on the pins opens the timer in Pinout');

    // CHxN joins its CHx, and a list too long for one line wraps instead of being cut
    await page.click('[data-view="timers"]');
    const tim1 = await page.eval(`for (const n of [1, 2, 3]) setSetting('TIM1', 'Channel' + n, 'PWM Generation CH' + n + ' CH' + n + 'N');
      setSetting('TIM1', 'Channel4', 'PWM Generation CH4'); renderAll();
      const sig = s => Object.values(E.pins).flatMap(v => v.claims).find(c => c.who === 'TIM1' && c.signal === 'TIM1_' + s).via;
      return { lines: [...document.querySelectorAll('#timers .tm-node[data-tm-pid="TIM1"] .tm-pins')].map(t => t.textContent),
               want: ['CH1=' + sig('CH1') + '/' + sig('CH1N'), 'CH2=' + sig('CH2') + '/' + sig('CH2N'), 'CH3=' + sig('CH3') + '/' + sig('CH3N'), 'CH4=' + sig('CH4')] };`);
    assert.deep(tim1.lines.join(' ').split(' '), tim1.want, 'every pin is on the card');
    assert.ok(tim1.lines.length > 1 && !tim1.lines.some(l => l.includes('…')), `wrapped, not cut: ${tim1.lines.join(' | ')}`);

    // the run line says what WCHCube_Init does with the timer; a click on a word switches it
    const run = pid => page.eval(`const t = document.querySelector('#timers .tm-node[data-tm-pid="${pid}"] .tm-run'); return t && t.textContent;`);
    const tog = k => page.eval(`document.querySelector('#timers .tm-node[data-tm-pid="TIM1"] [data-tm-tog="${k}"]').dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1;`);
    assert.equal(await run('TIM1'), '■ stopped · MOE off');
    assert.equal(await run('TIM3'), '▶ on trigger', 'a Trigger slave has no Start switch');
    await tog('start');
    assert.equal(await page.eval(`return document.querySelector('#timers .tm-node[data-tm-pid="TIM1"] [data-tm-tog="moe"]').classList.contains('warn')`), true,
      'PWM started with MOE off turns "MOE off" red');
    assert.equal(await page.eval(`U.tmSel = 'TIM1'; renderAll(); const b = document.querySelector('#timers button[data-fix]'); return b && b.textContent;`),
      'Set TIM1 MOE on', 'the side panel offers the one-click fix, not bare text');
    await tog('moe');
    assert.deep(await page.eval(`return [paramValue('TIM1', 'start'), paramValue('TIM1', 'moe'), undoLabel()]`), ['Yes', 'Yes', 'TIM1 Main output enable (MOE)']);
    assert.equal(await run('TIM1'), '▶ starts · MOE on');

    // S / M on the focused card do the same, and the card keeps the focus
    const key = k => page.eval(`const g = document.querySelector('#timers .tm-node[data-tm-pid="TIM1"]'); g.focus();
      g.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }));
      return document.activeElement && document.activeElement.dataset.tmPid;`);
    assert.equal(await key('s'), 'TIM1', 'focus stays on the card');
    await key('m');
    assert.equal(await run('TIM1'), '■ stopped · MOE off');

    // "Start all" starts every timer in one step and then goes away
    await page.eval(`document.querySelector('#timers [data-tm-startall]').click(); return 1;`);
    assert.deep(await page.eval(`return { run: timerOverview().timers.map(t => t.pid + ' ' + t.start + ' ' + t.moe),
      button: !!document.querySelector('#timers [data-tm-startall]'), undo: undoLabel() }`),
    { run: ['TIM1 Yes Yes', 'TIM2 Yes undefined', 'TIM3 undefined undefined'], button: false, undo: 'Start all timers' });
    assert.empty(page.problems(), 'the Waveforms tab wrote to the console');
  });
});

test('CH32H417: a timer-triggered ADC gets a lane under the waveforms; a trigger mid-sequence shows a red ✕', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES['CH32H417']);
      for (const c of ['IN0', 'IN1']) toggleSetting('ADC1', 'Channels', c, true);
      setParam('ADC1', 'trig', 'TIM3 TRGO'); timerEnable('TIM3'); setParam('TIM3', 'trgo', 'Update');
      setParam('TIM3', 'prescaler', 0); setParam('TIM3', 'period', 999); U.tmWin = { pid: 'TIM3', n: 3 }; return 1;`);
    await page.click('[data-view="timers"]');
    const lane = () => page.eval(`const svg = document.querySelector('#timers .tmplot svg');
      return { name: [...svg.querySelectorAll('.tw-t')].map(t => t.textContent).includes('ADC1'),
        samp: svg.querySelectorAll('.tw-as').length, conv: svg.querySelectorAll('.tw-ac').length,
        miss: svg.querySelectorAll('.tw-miss').length, note: document.querySelector('#timers .tmnote').textContent.includes('ADC lanes') };`);
    assert.deep(await lane(), { name: true, samp: 4, conv: 4, miss: 0, note: true }, 'UEV at T and 2T (3T is the window edge), two channels each');
    await page.eval(`setParam('TIM3', 'period', Math.floor(adcTiming('ADC1').sequenceUs * 0.6 * timerFrequency('TIM3').clockMhz)); renderAll(); return 1;`);
    assert.ok((await lane()).miss > 0, 'a trigger faster than the sequence is marked');
    assert.empty(page.problems(), 'the ADC lane wrote to the console');
  });
});

test('CH32H417: a TIM6-triggered DAC triangle gets a lane with its wave frequency', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES['CH32H417']);
      setSetting('DAC', 'Channel 1', 'Output on pin');
      setChannelParam('DAC', 1, 'trigger', 'TIM6 TRGO'); setChannelParam('DAC', 1, 'wave', 'Triangle');
      setChannelParam('DAC', 1, 'lfsr_mask', 'Bits 1:0 / amplitude 3');
      timerEnable('TIM6'); setParam('TIM6', 'trgo', 'Update'); U.tmWin = { pid: 'TIM6', n: 10 }; return 1;`);
    await page.click('[data-view="timers"]');
    const r = await page.eval(`const svg = document.querySelector('#timers .tmplot svg');
      const texts = [...svg.querySelectorAll('text')].map(t => t.textContent);
      return { name: texts.includes('DAC ch1'), freq: texts.includes('triangle 0…3 · ' + tmHz(timerFrequency('TIM6').updateHzExact / 6)),
        wave: [...svg.querySelectorAll('path.tw-sig title')].some(t => t.textContent.includes('triangle counter')),
        note: document.querySelector('#timers .tmnote').textContent.includes('DAC lanes') };`);
    assert.deep(r, { name: true, freq: true, wave: true, note: true });
    assert.empty(page.problems(), 'the DAC lane wrote to the console');
  });
});

test('CH32H417: an ADC DMA request gets a lane with HT/TC marks and the half-buffer time', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES['CH32H417']);
      for (const c of ['IN0', 'IN1']) toggleSetting('ADC1', 'Channels', c, true);
      setParam('ADC1', 'trig', 'TIM3 TRGO'); timerEnable('TIM3'); setParam('TIM3', 'trgo', 'Update');
      const id = addDmaRequest('ADC1'); setDmaParam(id, 'count', 8); setDmaParam(id, 'mode', 'Circular');
      U.tmWin = { pid: 'TIM3', n: 10 }; return 1;`);
    await page.click('[data-view="timers"]');
    const r = await page.eval(`const svg = document.querySelector('#timers .tmplot svg');
      const texts = [...svg.querySelectorAll('text')].map(t => t.textContent);
      return { name: texts.includes('ADC1 DMA'), ht: svg.querySelectorAll('.tw-ht').length, tc: svg.querySelectorAll('.tw-tc').length,
        half: texts.some(t => t.includes('half-buffer ' + tmTime(4 / (2 * timerFrequency('TIM3').updateHzExact)))),
        note: document.querySelector('#timers .tmnote').textContent.includes('DMA lanes') };`);
    assert.deep(r, { name: true, ht: 2, tc: 2, half: true, note: true }, '18 transfers in 10 periods: HT at 4 and 12, TC at 8 and 16');
    assert.empty(page.problems(), 'the DMA lane wrote to the console');
  });
});

test('CH32H417: the waveforms zoom, and a click and a Shift+click set markers A and B on the nearest edge', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES['CH32H417']);
      timerEnable('TIM3'); setParam('TIM3', 'prescaler', 0); setParam('TIM3', 'period', 999); U.tmWin = { pid: 'TIM3', n: 3 }; return 1;`);
    await page.click('[data-view="timers"]');
    const r = await page.eval(`
      const T = 1 / timerFrequency('TIM3').updateHzExact, W = U.tmNav.W, el = document.getElementById('timers');
      // a click 3 px right of the update at time t, on the plot as drawn now
      const at = (t, shift) => {
        const svg = el.querySelector('.tmplot svg'), b = svg.getBoundingClientRect(), k = b.width / svg.viewBox.baseVal.width;
        const [v0, v1] = U.tmNav.view, x = b.left + (136 + (t - v0) / (v1 - v0) * (svg.viewBox.baseVal.width - 148) + 3) * k;
        const o = { clientX: x, clientY: b.top + 20, bubbles: true, button: 0, shiftKey: shift };
        svg.dispatchEvent(new MouseEvent('mousedown', o)); window.dispatchEvent(new MouseEvent('mouseup', o));
      };
      at(T, false); at(2 * T, true);
      const out = { a: U.tmNav.a === T, b: U.tmNav.b === 2 * T, lines: el.querySelectorAll('.tmplot .plot-mk').length,
        head: el.querySelector('.plot-ab').textContent.includes('Δt ' + tmTime(T) + ' · 1/Δt ' + tmHz(1 / T)) };
      el.querySelector('[data-plot-z="in"]').click();
      out.zoom = Math.abs(U.tmNav.view[1] - U.tmNav.view[0] - W / 2) < W * 1e-9;
      el.querySelector('.tmplot').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      out.cleared = U.tmNav.a === null && U.tmNav.b === null && !el.querySelector('.tmplot .plot-mk');
      el.querySelector('[data-plot-z="fit"]').click();
      out.fit = U.tmNav.view[0] === 0 && U.tmNav.view[1] === W;
      return out;`);
    assert.deep(r, { a: true, b: true, lines: 2, head: true, zoom: true, cleared: true, fit: true });
    assert.empty(page.problems(), 'the plot navigation wrote to the console');
  });
});
test('CH32H417: the cursor writes what each lane reads there: CNT, the ADC phase and the DMA CNTR', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES['CH32H417']);
      for (const c of ['IN0', 'IN1']) toggleSetting('ADC1', 'Channels', c, true);
      setParam('ADC1', 'trig', 'TIM3 TRGO'); timerEnable('TIM3'); setParam('TIM3', 'trgo', 'Update');
      setParam('TIM3', 'prescaler', 0); setParam('TIM3', 'period', 999);
      const id = addDmaRequest('ADC1'); setDmaParam(id, 'count', 8); setDmaParam(id, 'mode', 'Circular');
      U.tmWin = { pid: 'TIM3', n: 3 }; return 1;`);
    await page.click('[data-view="timers"]');
    const r = await page.eval(`
      const T = 1 / timerFrequency('TIM3').updateHzExact, el = document.getElementById('timers');
      // zoomed in around the second trigger so one pixel is far below one count; the cursor mid IN0 sampling
      const c = U.tmNav.tl.adcs[0].convs.find(c => c[0] >= 2 * T - 1e-12), t = (c[0] + c[1]) / 2;
      U.tmNav.view = [2 * T - T / 1000, c[2]]; tmDraw();
      const svg = el.querySelector('.tmplot svg'), b = svg.getBoundingClientRect(), k = b.width / svg.viewBox.baseVal.width, [v0, v1] = U.tmNav.view;
      const x = b.left + (136 + (t - v0) / (v1 - v0) * (svg.viewBox.baseVal.width - 148)) * k;
      svg.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: b.top + 20, bubbles: true }));
      const v = [...el.querySelectorAll('.plot-val')].map(t => t.textContent);
      return [Math.abs(+v[0].slice(4) - (t - 2 * T) / T * 1000) <= 1, c[3], v[1], v[2]];`);
    assert.deep(r, [true, 'IN0', 'IN0 sampling', '2 moved · CNTR 6'], 'just after the second trigger: TIM3 restarted, ADC1 samples IN0, two transfers made');
    assert.empty(page.problems(), 'the cursor values wrote to the console');
  });
});