import { suite, test, assert, skip } from './lib/harness.js';
import { boot } from './lib/app.js';
import { browserAvailable, withPage } from './lib/browser.js';

suite('pin navigation');

test('Calculated adds USART RX and TX on free channels with their own DMA defaults', async () => {
  if (!browserAvailable()) skip('Chrome or Edge required');
  await withPage(async page => {
    await page.eval(`openMcu(MCU_FILES.CH32H417); setSetting('USART1', 'Mode', 'Asynchronous'); selectPeripheral('USART1');`);
    const rx = '#cbody tr.calc button[data-dadd="USART1_RX"]';
    const tx = '#cbody tr.calc button[data-dadd="USART1_TX"]';
    await page.mouseClick(rx);
    assert.notOk(await page.eval(`return !!document.querySelector('${rx}')`), 'RX must be added on the first click');
    assert.equal(await page.eval(`return document.querySelector('${tx}').textContent`), 'Add DMA USART1_TX → channel 2');
    await page.mouseClick(tx);
    assert.deep(await page.eval('return dmaRequests().map(r => [r.request, r.channel, r.params.dir, r.params.psize])'), [
      ['USART1_RX', '1', 'Peripheral to memory', 'Byte'],
      ['USART1_TX', '2', 'Memory to peripheral', 'Byte'],
    ]);
    await page.click('#m-undo');
    assert.ok(await page.eval(`return !!document.querySelector('${tx}') && !document.querySelector('${rx}')`));
    assert.empty(page.problems());
  }, { width: 1280, height: 720 });
});

test('DMA rows work without other parameters and warn about occupied fixed channels', () => {
  const a = boot();
  try {
    a.ev("openMcu(MCU_FILES.CH32H417); selectPeripheral('DAC')");
    a.document.querySelector('#cbody tr.calc [data-dadd="DAC2"]').click();
    assert.equal(a.ev('dmaRequests()[0].request'), 'DAC2');
    a.ev("openMcu(MCU_FILES.CH32L103); addDmaRequest('ADC1'); selectPeripheral('USART4')");
    const tx = a.document.querySelector('#cbody tr.calc [data-dadd="USART4_TX"]');
    assert.equal(tx.dataset.dch, '1');
    assert.ok(tx.classList.contains('clash'));
    assert.includes(tx.closest('td').textContent, 'held by ADC1');
    assert.empty(a.problems());
  } finally { a.close(); }
});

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

test('auto pin assignment avoids occupied pins, dropdowns mark them, and Problems offers Reassign', () => {
  const a = boot();
  try {
    a.ev('openMcu(MCU_FILES.CH32H417)');
    a.ev("setSetting('USART3', 'Mode', 'Asynchronous'); setSetting('SDIO', 'Mode', 'SD 1-bit'); renderAll()");
    assert.equal(a.E.conflictList.length, 0, 'USART3 + SDIO 1-bit should avoid avoidable conflicts');
    assert.ok(a.S.periph.SDIO.afPins && Object.keys(a.S.periph.SDIO.afPins).length > 0,
      'resolved non-default SDIO pins should be persisted in afPins');

    // Dropdowns for SDIO signals should mark USART3 pins as in use.
    a.ev("S.sel = 'SDIO'; renderAll()");
    const optTexts = [...a.document.querySelectorAll('#mode select[data-afsig] option')].map(o => o.textContent);
    assert.ok(optTexts.some(t => t.includes('in use by USART3')),
      'pin dropdowns should label pins already occupied by USART3');

    // Force a conflict manually, then resolve it via the Problems Reassign button.
    const txPin = a.ev("signalPins('USART3').pins.TX");
    const cmdHasTx = a.ev(`signalPinOptions('SDIO', 'CMD').some(o => o.pin === ${JSON.stringify(txPin)})`);
    const forceSig = cmdHasTx ? 'CMD' : 'CK';
    const targetPin = cmdHasTx ? txPin : a.ev("signalPins('USART3').pins.RX");
    a.ev(`setSignalPin('SDIO', ${JSON.stringify(forceSig)}, ${JSON.stringify(targetPin)}); renderAll()`);
    assert.ok(a.E.conflictList.length > 0, 'forced conflict should register');
    const reassign = a.document.querySelector('#issues-pop button[data-iss-reassign-pid]');
    assert.ok(reassign, 'Problems should offer a one-click Move/Reassign button');
    reassign.click();
    assert.equal(a.E.conflictList.length, 0, 'clicking Reassign should resolve the conflict');

    // Reverse order: SDIO first, then USART3.
    a.ev('openMcu(MCU_FILES.CH32H417)');
    a.ev("setSetting('SDIO', 'Mode', 'SD 1-bit'); setSetting('USART3', 'Mode', 'Asynchronous'); renderAll()");
    assert.equal(a.E.conflictList.length, 0, 'SDIO 1-bit + USART3 (reverse order) should avoid avoidable conflicts');
    assert.empty(a.problems());
  } finally { a.close(); }
});

test('dock hides Close/Maximize when closed and #z-100 toggles readable zoom on dense packages', () => {
  const a = boot({ viewport: { width: 1280, height: 800 } });
  try {
    a.ev('openMcu(MCU_FILES.CH32H417)');
    assert.equal(a.document.getElementById('dock-close').hidden, true, 'Close should be hidden when dock is closed');
    assert.equal(a.document.getElementById('dock-expand').hidden, true, 'Maximize should be hidden when dock is closed');
    assert.equal(a.document.getElementById('dock-resize').hidden, true, 'Resize handle should be hidden when dock is closed');

    a.ev("showDock('problems')");
    assert.equal(a.document.getElementById('dock-close').hidden, false, 'Close should appear when dock opens');
    assert.equal(a.document.getElementById('dock-expand').hidden, false, 'Maximize should appear when dock opens');
    assert.equal(a.document.getElementById('dock-resize').hidden, false, 'Resize handle should appear when dock opens');
    a.ev("showDock('')");
    assert.equal(a.document.getElementById('dock-close').hidden, true, 'Close should hide again after closing dock');

    const zBtn = a.document.getElementById('z-100');
    assert.ok(zBtn, '#z-100 readable zoom button should exist');
    const fitZoom = a.S.zoom;
    assert.ok(zBtn.textContent.endsWith('%'), 'zoom readout should show percentage');
    zBtn.click();
    assert.ok(a.S.zoom >= 1.45, 'clicking #z-100 should zoom to readable 150%');
    zBtn.click();
    assert.ok(Math.abs(a.S.zoom - fitZoom) < 0.05, 'clicking #z-100 again should return to Fit');
    assert.empty(a.problems());
  } finally { a.close(); }
});

test('single pin conflict counts once, disabled edited peripheral is not active, and invalid param shows inline error', () => {
  const a = boot({ viewport: { width: 1280, height: 800 } });
  try {
    // 1. Force one pin conflict on CH32H417 and verify Problems reports 1 conflict (not 2).
    a.ev('openMcu(MCU_FILES.CH32H417)');
    a.ev("setSetting('USART1', 'Mode', 'Asynchronous'); setSignalPin('USART1', 'TX', 'PA9'); S.manual['PA9'] = 'GPIO_Output'; renderAll()");
    const issText = a.document.getElementById('issues-btn').textContent;
    assert.ok(issText.includes('1 conflict') && !issText.includes('2 conflict'),
      `expected single pin conflict to count once, got: ${issText}`);

    // 2. Disabled peripheral with modified param should not appear in Active peripherals,
    //    and empty / out-of-range input should show inline .perr with a clear message.
    a.ev('openMcu(MCU_FILES.CH32H417)');
    a.ev("selectPeripheral('USART1')");
    const baudInput = a.document.querySelector('#cbody input[data-pp="USART1"][data-pn="baud"]');
    assert.ok(baudInput, 'USART1 baud input should exist');
    baudInput.value = '9600';
    baudInput.dispatchEvent(new a.window.Event('change', { bubbles: true }));
    const activeRows = a.document.getElementById('active-rows').textContent;
    assert.ok(!activeRows.includes('USART1'), 'disabled USART1 with edited baud must not appear in Active peripherals');
    const resBar = a.document.querySelector('.resbar');
    if (resBar) assert.ok(!resBar.textContent.includes('shared-resource'), 'disabled-param warning must not be labeled shared-resource');

    // Empty number input -> "enter a value" inline error next to field.
    const baudInput2 = a.document.querySelector('#cbody input[data-pp="USART1"][data-pn="baud"]');
    baudInput2.value = '';
    baudInput2.dispatchEvent(new a.window.Event('change', { bubbles: true }));
    const perr = a.document.querySelector('#cbody .perr');
    assert.ok(perr, 'invalid input should render inline .perr');
    assert.ok(/enter a value/i.test(perr.textContent), `empty input should say "enter a value", got: ${perr.textContent}`);
    assert.empty(a.problems());
  } finally { a.close(); }
});

test('a11y landmarks/ARIA, menu separators, and Configuration-only controls stay disabled on Clocks', () => {
  const a = boot({ viewport: { width: 1280, height: 800 } });
  try {
    a.ev('openMcu(MCU_FILES.CH32H417)');
    assert.ok(a.document.querySelector('.view.active[role="main"]'), 'active view should carry role="main" landmark');
    assert.ok(a.document.querySelector('.menubar details .commands hr'), 'File/Project menus should include separators');
    const crumb = a.document.getElementById('crumb-mcu');
    a.document.querySelector('.tab[data-view="clock"]').click();
    assert.equal(crumb.hasAttribute('aria-selected'), false, '#crumb-mcu outside tablist must not carry aria-selected');
    assert.equal(a.document.getElementById('toggle-tree').disabled, true, 'Tree toggle should disable on Clocks');
    assert.equal(a.document.getElementById('workspace-layout').disabled, true, 'Workspace layout should disable on Clocks');
    a.document.querySelector('.tab[data-view="pinout"]').click();
    assert.equal(a.document.getElementById('toggle-tree').disabled, false, 'Tree toggle should re-enable on Configuration');
    assert.equal(a.document.getElementById('workspace-layout').disabled, false, 'Workspace layout should re-enable on Configuration');

    a.ev("selectPeripheral('USART1')");
    const grp = a.document.querySelector('#cbody tr.grp');
    if (grp) {
      assert.equal(grp.getAttribute('role'), 'button', 'collapsible parameter group row should expose role=button');
    }
    assert.empty(a.problems());
  } finally { a.close(); }
});
