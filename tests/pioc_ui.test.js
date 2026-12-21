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
    const gen = await page.eval(`
      const q = s => document.querySelector('#pioc ' + s), out = [q('[data-pio-gen]').checked, q('.pio-gen-note').textContent];
      const x = q('[data-pio-ex]'); x.value = 'nec'; x.dispatchEvent(new Event('change', { bubbles: true }));
      out.push(q('[data-pio-gen]').checked, q('.pio-gen-note').textContent, /WCHCube_PIOC_Code/.test(cFiles()['wchcube_init.c']));
      q('[data-pio-gen]').click();
      out.push(q('.pio-gen-note').textContent, /WCHCube_PIOC_Code/.test(cFiles()['wchcube_init.c']), S.pioc.bench);
      return out;`);
    assert.deep(gen, [false, 'WCHCube_PIOC_Init loads no program', true, 'WCHCube_PIOC_Init loads PIOC_NEC.ASM', true,
      'WCHCube_PIOC_Init loads no program', false, 'nec'], 'choosing an example ticks "In generated code"; unticking keeps the example');
    await page.eval(`setPiocBench('rgb1w'); renderPioc(); return 1;`);
    // the default clock is 25 MHz; the examples' host code assumes 100
    assert.ok(await page.eval(`return !!document.querySelector('#pioc [data-pio-hb]');`), 'no "Set HB to 100 MHz" offer at 25 MHz');
    assert.ok(await page.eval(`return document.querySelectorAll('#pioc .pio-checks tr.bad').length;`), 'RGB1W with the 100 MHz bit cycle passes at 25 MHz');
    await page.click('#pioc [data-pio-fit]');
    await page.waitFor(`[...document.querySelectorAll('#pioc .pio-checks caption')].some(c => c.textContent === 'Host constants')`);
    const fit = await page.eval(`return { cyc: document.querySelector('#pioc [data-pio-p="cycle"]').value, bad: document.querySelectorAll('#pioc .pio-checks tr.bad').length };`);
    assert.deep(fit, { cyc: '30', bad: 0 }, 'Fit at 25 MHz: a 31-clock (1.24 µs) bit and every check green');
    const tx = await page.eval(`
      setPiocBench('uart-tx'); renderPioc();
      document.querySelector('#pioc [data-pio-fit]').click();
      const a = document.querySelector('#pioc [data-pio-p="tx"]').value, s = document.querySelector('#pioc [data-pio-p="baud"]');
      s.value = '9600'; s.dispatchEvent(new Event('change', { bubbles: true }));
      return [a, document.querySelector('#pioc [data-pio-p="tx"]').value, S.pioc.raw['uart-tx']];`);
    assert.deep(tx, ['0x00722F27', '', { baud: '9600' }], 'a new baud should drop the words fitted for the old one, in the project state too');
    await page.eval(`S.pioc.raw = {}; setPiocBench('rgb1w'); return 1;`);
    await page.click('#pioc [data-pio-hb]');
    await page.waitFor(`!document.querySelector('#pioc [data-pio-hb]') && document.querySelector('#pioc .pio-checks')`);
    const r = await page.eval(`
      const rows = [...document.querySelectorAll('#pioc .pio-checks tr')];
      const svg = document.querySelector('#pioc .pio-plot svg'), b = svg.getBoundingClientRect();
      const at = { clientX: b.left + b.width / 2, clientY: b.top + 20, bubbles: true, button: 0 };
      svg.dispatchEvent(new MouseEvent('mousedown', at));
      window.dispatchEvent(new MouseEvent('mouseup', at));
      document.querySelector('#pioc .pio-plot svg').dispatchEvent(new MouseEvent('mousemove', at));
      return { rows: rows.length, bad: rows.filter(x => x.classList.contains('bad')).map(x => x.textContent),
               paths: svg.querySelectorAll('.tw-sig').length, cur: !!document.querySelector('#pioc .pio-asm .cur'),
               mark: !!document.querySelector('#pioc .plot-mk.a'),
               vals: [...document.querySelectorAll('#pioc .plot-val')].map(v => v.textContent),
               read: document.querySelector('#pioc .plot-read').textContent };`);
    assert.ok(r.rows > 0, 'no checks listed');
    assert.empty(r.bad, 'RGB1W at 100 MHz fails a check');
    assert.equal(r.paths, 2, 'IO0 and IO1 should each draw a waveform');
    assert.ok(r.mark && r.cur, 'a click on the plot should set a marker and highlight the PIOC instruction there');
    const lv = r.vals.find(v => /^(high|low) /.test(v));
    assert.ok(lv && r.read.includes(`IO0 ${lv}`), `the cursor writes IO0's level beside the line, as the header does: ${r.vals.join(' | ')} / ${r.read}`);
    const ed = await page.eval(`
      const q = x => document.querySelector('#pioc ' + x), bad = () => document.querySelectorAll('#pioc .pio-checks tr.bad').length;
      const go = t => { const ta = q('[data-pio-src]'); ta.value = t; ta.dispatchEvent(new Event('input', { bubbles: true })); q('[data-pio-build]').click(); };
      const src = q('[data-pio-src]').value, out = {};
      out.source = [...document.querySelectorAll('#pioc .pio-code div')].some(d => d.textContent.includes(';'));
      go('  FOO 1\\n' + src);
      out.err = [...document.querySelectorAll('#pioc .pio-src .pio-err li')].map(li => li.textContent);
      q('.pio-src').open = true;
      const hgt = s => q(s).getBoundingClientRect().height;
      out.layers = q('.pio-hl').textContent === q('[data-pio-src]').value + '\\n\\n'
        && q('.pio-ln').textContent.trim().split('\\n').length === q('[data-pio-src]').value.split('\\n').length
        && hgt('[data-pio-src]') > 100 && hgt('.pio-hl') === hgt('[data-pio-src]') && hgt('.pio-ln') === hgt('[data-pio-src]');
      out.badOnErr = bad();
      go(src.replace(/HIGH BYTE\\s+BP2F/, m => m.replace('BP2F', ';BP2F')));
      out.badEdited = bad() > 0;
      out.title = q('.pio-src summary').textContent;
      markSaved(savePoint());
      if (!applyProjectFile(projectSerialize())) throw new Error('Project did not reopen');
      out.reopened = q('.pio-src summary').textContent === out.title && bad() > 0 && S.pioc.src[piocSourcePath(PIOC_BENCH[0])] !== undefined;
      q('[data-pio-revert]').click();
      out.badBack = bad();
      out.same = q('[data-pio-src]').value === src;
      out.hl = pioHl('L1: MOVA 0x1F ; c\\nN EQU N2+3\\n ORG 1');
      return out;`);
    assert.deep(ed, { source: true, err: ['line 1: unknown mnemonic FOO'], layers: true, badOnErr: 0, badEdited: true,
      title: 'Source RGB1W.ASM (edited)', reopened: true, badBack: 0, same: true,
      hl: '<span class="l">L1:</span> <span class="k">MOVA</span> <span class="n">0x1F</span> <span class="c">; c</span>\n'
        + '<span class="l">N</span> <span class="d">EQU</span> N2+<span class="n">3</span>\n <span class="d">ORG</span> <span class="n">1</span>\n\n' },
      'the marker shows source lines; a bad edit lists its error and keeps the last good program; the highlight and line numbers follow the edit; dropping the first bit of the high byte fails the checks and survives a save and reopen; Restore brings the shipped source back');
  });
});

test('CH32X035: the PIOC tab runs the X035 examples at 48 MHz and puts them in generated code', async () => {
  if (!browserAvailable()) return assert.ok(true, NO_BROWSER);
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES['CH32X035']); setSetting('PIOC', 'Mode', 'Activated'); renderAll(); return 1;`);
    await page.click('[data-view="pioc"]');
    await page.waitFor(`document.querySelector('#pioc .pio-checks')`);
    const head = await page.eval(`const q = s => document.querySelector('#pioc ' + s);
      return [!!q('[data-pio-gen]'), !!q('[data-pio-hb]'), document.querySelectorAll('#pioc .pio-checks tr.bad').length];`);
    assert.deep(head, [true, false, 0], 'the generate box; RGB1W passes at the default 48 MHz');
    await page.click('#pioc [data-pio-gen]');
    assert.deep(await page.eval(`return [/#include "PIOC_SFR.h"[^]*WCHCube_PIOC_Code/.test(cFiles()['wchcube_init.c']),
      document.querySelector('#pioc .pio-gen-note').textContent];`), [true, 'WCHCube_PIOC_Init loads RGB1W.ASM'], 'the embedded X035 source assembles');
    await page.eval(`clockSolve('HB', 24); renderPioc(); return 1;`);
    assert.equal(await page.eval(`return document.querySelector('#pioc [data-pio-hb]')?.textContent;`), 'Set HB to 48 MHz');
    await page.click('#pioc [data-pio-hb]');
    await page.waitFor(`!document.querySelector('#pioc [data-pio-hb]') && document.querySelector('#pioc .pio-checks')`);
    assert.equal(await page.eval(`return document.querySelectorAll('#pioc .pio-checks tr.bad').length;`), 0, 'back at 48 MHz RGB1W passes');
  });
});
