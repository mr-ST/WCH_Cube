// The PIOC tab in a real browser: it renders only with layout (offsetParent), the same
// reason clock_ui.test.js is not a jsdom test.
import { suite, test, assert } from './lib/harness.js';
import { withPage, browserAvailable } from './lib/browser.js';

suite('PIOC tab (real browser)');

const NO_BROWSER = 'no Chrome or Edge on this machine — real-browser checks skipped';

test('CH32H417: the PIOC tab appears with PIOC, runs an example at 100 MHz and shows the program at a click', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES['CH32H417']); return 1;`);
    assert.ok(await page.eval(`return document.querySelector('.tab[data-view="pioc"]').hidden;`), 'the tab shows while PIOC is off');
    await page.eval(`setSetting('PIOC', 'Mode', 'Programmable IO'); renderAll(); return 1;`);
    await page.click('[data-view="pioc"]');
    await page.waitFor(`document.querySelector('#pioc .pio-checks')`);
    // the default clock is 25 MHz; the examples' host code assumes 100
    assert.ok(await page.eval(`return !!document.querySelector('#pioc [data-pio-hb]');`), 'no "Set HB to 100 MHz" offer at 25 MHz');
    assert.ok(await page.eval(`return document.querySelectorAll('#pioc .pio-checks tr.bad').length;`), 'RGB1W with the 100 MHz bit cycle passes at 25 MHz');
    await page.click('#pioc [data-pio-fit]');
    await page.waitFor(`[...document.querySelectorAll('#pioc .pio-checks caption')].some(c => c.textContent === 'Host constants')`);
    const fit = await page.eval(`return { cyc: document.querySelector('#pioc [data-pio-p="cycle"]').value, bad: document.querySelectorAll('#pioc .pio-checks tr.bad').length };`);
    assert.deep(fit, { cyc: '30', bad: 0 }, 'Fit at 25 MHz: a 31-clock (1.24 µs) bit and every check green');
    const tx = await page.eval(`
      U.pio.id = 'uart-tx'; renderPioc();
      document.querySelector('#pioc [data-pio-fit]').click();
      const a = document.querySelector('#pioc [data-pio-p="tx"]').value, s = document.querySelector('#pioc [data-pio-p="baud"]');
      s.value = '9600'; s.dispatchEvent(new Event('change', { bubbles: true }));
      return [a, document.querySelector('#pioc [data-pio-p="tx"]').value];`);
    assert.deep(tx, ['0x00722F27', ''], 'a new baud should drop the words fitted for the old one');
    await page.eval(`U.pio.raw = {}; U.pio.id = 'rgb1w'; return 1;`);
    await page.click('#pioc [data-pio-hb]');
    await page.waitFor(`!document.querySelector('#pioc [data-pio-hb]') && document.querySelector('#pioc .pio-checks')`);
    const r = await page.eval(`
      const rows = [...document.querySelectorAll('#pioc .pio-checks tr')];
      const svg = document.querySelector('#pioc .pio-plot svg'), b = svg.getBoundingClientRect();
      const at = { clientX: b.left + b.width / 2, clientY: b.top + 20, bubbles: true, button: 0 };
      svg.dispatchEvent(new MouseEvent('mousedown', at));
      window.dispatchEvent(new MouseEvent('mouseup', at));
      return { rows: rows.length, bad: rows.filter(x => x.classList.contains('bad')).map(x => x.textContent),
               paths: svg.querySelectorAll('.tw-sig').length, cur: !!document.querySelector('#pioc .pio-asm .cur'),
               mark: !!document.querySelector('#pioc .pio-marker') };`);
    assert.ok(r.rows > 0, 'no checks listed');
    assert.empty(r.bad, 'RGB1W at 100 MHz fails a check');
    assert.equal(r.paths, 2, 'IO0 and IO1 should each draw a waveform');
    assert.ok(r.mark && r.cur, 'a click on the plot should set a marker and highlight the PIOC instruction there');
  });
});
