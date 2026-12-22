import { suite, test, assert } from './lib/harness.js';
import { boot } from './lib/app.js';

suite('pin navigation');

test('search centres a rotated, mirrored pad and preserves a closer manual zoom', () => {
  const a = boot({ viewport: { width: 420, height: 360 } });
  try {
    a.ev(`openMcu(MCU_FILES.CH32H417); setOrientation({ rot: 1, flip: true })`);
    const input = a.document.getElementById('pin-search');
    const search = name => {
      input.value = name;
      input.dispatchEvent(new a.window.Event('input'));
      input.dispatchEvent(new a.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      assert.equal(a.ev('U.focus'), name);
      const canvas = a.document.getElementById('canvas');
      assert.equal(a.document.getElementById(canvas.getAttribute('aria-activedescendant')).dataset.pin, name);
      const p = a.ev('pinAt(U.focus)');
      assert.ok(Math.abs(a.S.panX + (p.x + p.w / 2) * a.S.zoom - 210) < 1);
      assert.ok(Math.abs(a.S.panY + (p.y + p.h / 2) * a.S.zoom - 180) < 1);
    };
    const fit = a.S.zoom;
    search('PB9');
    assert.ok(a.S.zoom > fit);
    a.ev('zoomAt(2, 210, 180)');
    const manual = a.S.zoom;
    search('PE2');
    assert.equal(a.S.zoom, manual);
    assert.empty(a.problems());
  } finally { a.close(); }
});

test('keyboard AF preview shows alternate pads; Inspect does not assign a signal', () => {
  const a = boot();
  try {
    a.ev('openMcu(MCU_FILES.CH32H417)');
    const before = a.E.pins.PB9.label;
    a.clickPin('PB9');
    const row = a.pickerOptions().find(o => o.data.periph === 'I2C1' && o.data.signal === 'SDA');
    assert.ok(row.text.includes('pin in use'));
    row.el.focus();
    assert.ok(a.document.querySelector('.pin.alternative[data-pin="PB7"]'));
    const select = a.picker().querySelector('select');
    select.value = 'I2C1';
    a.picker().querySelector('[data-inspect]').click();
    assert.equal(a.S.sel, 'I2C1');
    assert.equal(a.document.activeElement.id, 'ptitle');
    assert.notOk(a.document.querySelector('.pin.alternative'));
    assert.equal(a.E.pins.PB9.label, before);
    assert.empty(a.problems());
  } finally { a.close(); }
});

test('pinout lock blocks direct edits and resets until a new project is opened', () => {
  const a = boot();
  try {
    a.ev('openMcu(MCU_FILES.CH32H417)');
    a.assign('PB9', { gpio: 'GPIO_Output' });
    a.clickPin('PB9');
    a.picker().querySelector('[data-lock]').click();
    a.pick(o => o.data.reset);
    a.rightClickPin('PB9');
    a.document.querySelector('#ctxmenu [data-a="reset"]').click();
    a.key('Escape');
    a.key('Delete');
    assert.equal(a.S.manual.PB9, 'GPIO_Output');
    a.ev('openMcu(MCU_FILES.CH32H417)');
    a.clickPin('PB9');
    a.pick(o => o.data.gpio === 'GPIO_Output');
    assert.equal(a.S.manual.PB9, 'GPIO_Output');
    assert.empty(a.problems());
  } finally { a.close(); }
});

test('opening pin picker hides hover card and long peripheral notes collapse', () => {
  const a = boot();
  try {
    a.ev('openMcu(MCU_FILES.CH32H417)');
    const pad = a.document.querySelector('#svg .pin[data-pin="PB9"]');
    a.ev(`showPinHover(document.querySelector('#svg .pin[data-pin="PB9"]'), { clientX: 100, clientY: 100 })`);
    assert.equal(a.document.getElementById('pinhover').hidden, false, 'setup: hover card should be visible');
    a.clickPin('PB9');
    assert.ok(a.picker(), 'picker should open');
    assert.equal(a.document.getElementById('pinhover').hidden, true, 'openPicker must hide #pinhover');
    a.ev(`showPinHover(document.querySelector('#svg .pin[data-pin="PB9"]'), { clientX: 100, clientY: 100 })`);
    assert.equal(a.document.getElementById('pinhover').hidden, true, 'hover card must stay hidden while picker is open');

    a.ev("S.sel = 'FMC'; renderAll()");
    const details = a.document.querySelector('#mode .pi-notes-more');
    assert.ok(details && !details.open, 'long FMC notes should collapse by default');
    assert.notOk(/AGENT-\d|BOARD\.md|TASKS\.md|this cycle/i.test(details.textContent),
      'user-facing notes must not contain internal agent/tracker references');
    assert.empty(a.problems());
  } finally { a.close(); }
});
