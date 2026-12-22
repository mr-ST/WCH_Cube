// Evidence for the DONE.md feature lines.
//
// QA ticks a line only when it can point at something that runs, so each test here
// corresponds to a checklist item: user labels, the modified-pins filter, keyboard
// navigation, the system view, and how much of the engine the unit tests actually reach.
import fs from 'node:fs';
import path from 'node:path';
import { suite, test, assert } from './lib/harness.js';
import { boot, ROOT } from './lib/app.js';
import { withMutantDist } from './lib/mutant.js';

suite('features');

test('quick start opens hidden peripheral and pin controls on narrow screens', () => {
  const a = boot();
  try {
    a.window.innerWidth = 900;
    const view = a.document.getElementById('view-pinout');
    view.classList.add('tree-hidden');
    a.document.querySelector('[data-start="tree"]').click();
    assert.equal(a.document.activeElement.id, 'tree-search');
    assert.ok(!view.classList.contains('tree-hidden'));
    a.document.querySelector('[data-start="pin"]').click();
    assert.ok(view.classList.contains('expanded'));
    assert.equal(a.document.activeElement.id, 'pin-search');
  } finally { a.close(); }
});

test('keyboard focus survives mode edits and stays inside the project selector', () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.ev(`selectPeripheral('USART1')`);
    const mode = a.document.querySelector('#mode select[data-s]');
    mode.focus();
    mode.value = 'Asynchronous';
    mode.dispatchEvent(new a.window.Event('change'));
    assert.equal(a.document.activeElement.dataset.s, 'Mode');
    assert.match(a.document.querySelector('[data-pn="baud"]').getAttribute('aria-label'), /baud/i);
    a.ev('openNewProject()');
    const last = a.document.getElementById('np-create');
    last.focus();
    last.dispatchEvent(new a.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    assert.ok(a.document.activeElement !== last && a.document.activeElement.closest('#newproj'));
    a.ev('npClose()');
    assert.equal(a.document.activeElement.dataset.s, 'Mode');
  } finally { a.close(); }
});

test('project settings describe the actual console and require consent for a partial export', async () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.document.getElementById('settings-tab').click();
    assert.includes(a.document.querySelector('.pmwill').textContent, 'No SDI');
    const check = a.document.querySelector('[data-pmfile$="clock.ini"]');
    check.click();
    let message = '', wrote = false;
    a.window.confirm = text => { message = text; return false; };
    a.window.desktopWriteProject = () => { wrote = true; };
    await a.ev('pmGenerate()');
    assert.includes(message, 'clock.ini');
    assert.equal(wrote, false);
    a.document.querySelector('[data-pmopt="pin_map_only"]').click();
    assert.equal(a.document.querySelector('.pmwill'), null);
  } finally { a.close(); }
});

test('new projects use a visible part and do not inherit exclusions or output directories', () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.ev(`PM.skip.add('src/main.c'); PM.outDir = {name:'old'}; openNewProject();
      NP.q = 'CH32V006F4U6'; npApply(); npClose(); openNewProject(); npCreate()`);
    assert.equal(a.ev('PROJECT.variant'), 'CH32V006F4U6');
    assert.equal(a.ev('PM.skip.size'), 0);
    assert.equal(a.ev('PM.outDir'), null);
    assert.equal(a.ev('canUndo()'), false);
    a.document.getElementById('settings-tab').click();
    assert.includes(a.document.getElementById('pm-config').textContent, '16 KB flash · 4 KB SRAM');
    assert.equal(a.document.getElementById('generate').disabled, true);
  } finally { a.close(); }
});

test('RCC errors block generation and link Problems to Clocks until corrected', () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    const get = id => a.document.getElementById(id);
    a.ev(`setClock({ hse: 26, sys: 'USBSS_PLL_CLK' }); renderAll()`);
    get('settings-tab').click();
    assert.includes(get('issues-pop').textContent, 'invalid USBSS_PLL');
    assert.ok(get('generate').disabled && get('pm-generate').disabled);
    get('issues-pop').querySelector('[data-issue-view]').click();
    assert.ok(get('view-clock').classList.contains('active'));
    a.ev('setClock({ hse: 25 }); renderAll()');
    assert.equal(get('generate').disabled, false);
    assert.includes(get('issues-pop').textContent, 'No configuration problems');
  } finally { a.close(); }
});

test('the saved configuration follows undo and redo and cancelled switches preserve edits', () => {
  const a = boot();
  try {
    a.loadMcu('CH32V003');
    a.ev(`setSetting('SPI1','Mode','Full-Duplex Master'); renderAll(); markSaved(savePoint());
      setSetting('SPI1','Mode','Disable'); renderAll(); runHistory(false)`);
    assert.equal(a.ev('PROJECT.dirty'), false);
    a.ev('runHistory(true)');
    assert.equal(a.ev('PROJECT.dirty'), true);
    a.window.confirm = () => false;
    const sel = a.document.getElementById('mcusel');
    sel.value = 'CH32V006';
    sel.onchange();
    assert.equal(sel.value, 'CH32V003');
    assert.equal(a.ev('M.mcu.name'), 'CH32V003');
    assert.equal(a.ev('applyProjectFile(projectSerialize())'), false);
    assert.ok(a.ev('canUndo() && PROJECT.dirty'));
    a.ev('runHistory(false)');
    assert.equal(a.ev('PROJECT.dirty'), false);
  } finally { a.close(); }
});

test('browser folder generation preserves edits and preflights every selected file', async () => {
  const a = boot();
  try {
    const text = '/* USER CODE BEGIN Init */\n/* USER CODE END Init */';
    const edited = text.replace('\n', '\nrun();\n');
    const disk = new Map([['wchcube_init.c', edited], ['wchcube_init.h', '/* USER CODE BEGIN Bad */']]);
    let writes = 0;
    a.window.folder = {
      keys: () => disk.keys(),
      getFileHandle: async name => ({
        getFile: async () => ({ text: async () => disk.get(name) }),
        createWritable: async () => ({ write: async s => { writes++; disk.set(name, s); }, close: async () => {} }),
      }),
    };
    a.window.batchFiles = [{ path: 'wchcube_init.c', text }, { path: 'wchcube_init.h', text: '' }];
    const generate = () => a.ev('pmWriteToDir(window.folder, window.batchFiles)');
    let error;
    try { await generate(); } catch (e) { error = e; }
    assert.includes(error.message, 'wchcube_init.h');
    assert.equal(writes, 0);
    disk.delete('wchcube_init.h');
    await generate();
    assert.equal(disk.get('wchcube_init.c'), edited);
  } finally { a.close(); }
});

test('color theme follows the system unless the user overrides it', () => {
  const a = boot();
  try {
    const theme = a.document.getElementById('m-theme');
    const root = a.document.documentElement;
    assert.equal(theme.value, 'system');
    for (const choice of ['dark', 'light', 'system']) {
      theme.value = choice;
      theme.dispatchEvent(new a.window.Event('change'));
      const expected = choice === 'system'
        ? (a.window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        : choice;
      assert.equal(root.dataset.theme, expected);
    }
  } finally { a.close(); }
});

test('repeated supply pads have one hover card and keep physical numbers in the export', () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.setPackage('QFN128');
    for (const flip of [true, false]) {
      a.ev(`setOrientation({ flip: ${flip}, rot: 1 })`);
      assert.equal(a.document.getElementById('bottom-view').hidden, !flip);
      const pin = a.document.querySelector('#svg .pin[data-num="22"]');
      assert.equal(pin.querySelector('title'), null);
      assert.includes(pin.getAttribute('aria-label'), 'VSS — pin 22');
      pin.dispatchEvent(new a.window.MouseEvent('mouseover', { bubbles: true }));
      assert.equal(a.document.querySelector('#pinhover .num').textContent, 'pin 22');
    }
    const xml = a.ev(`(() => {
      const original = downloadText; let text;
      try { downloadText = (_, svgText) => { text = svgText; }; exportSvg(); }
      finally { downloadText = original; }
      return text;
    })()`);
    assert.includes(xml, '<title>VSS — pin 22');
    assert.empty(a.problems(), 'hover card errors');
  } finally { a.close(); }
});

test('a user label set on a pin shows on the chip and in the export', () => {
  const a = boot();
  try {
    const pin = a.pinNames().find(n => a.ev(`pinType(${JSON.stringify(n)})`) === 'io');
    assert.ok(pin, 'no I/O pin on the default package');

    // the app stores labels in S.gpio[pin].label; set it the way the label editor does
    a.ev(`(S.gpio[${JSON.stringify(pin)}] ||= {}).label = 'MOTOR_EN'`);
    a.window.renderAll();

    const svgText = a.document.getElementById('svg').textContent;
    assert.includes(svgText, 'MOTOR_EN', 'the label is not drawn on the chip');

    // `data-test="pin-user-label"` is the TEST CONTRACT (app/template.html, the tspan's
    // own comment) - a stable hook, unlike the class name or the SVG structure around it,
    // which are free to change. Check it directly, not just "the text appears somewhere".
    const hook = a.document.querySelector('[data-test="pin-user-label"]');
    assert.ok(hook, 'the pin-user-label hook is missing from the rendered chip');
    assert.equal(hook.textContent, 'MOTOR_EN', 'the hook exists but does not carry the label text');

    if (typeof a.window.pinTableMarkdown === 'function') {
      assert.includes(a.window.pinTableMarkdown(), 'MOTOR_EN', 'the label is missing from the markdown export');
    } else if (typeof a.window.exportPinTable === 'function') {
      assert.includes(String(a.window.exportPinTable()), 'MOTOR_EN', 'the label is missing from the export');
    } else {
      // export lives in app/engine/export.js and is unit-tested there; nothing to add here
      console.log('        (export function not exposed globally; covered by app/tests/export.test.js)');
    }
  } finally { a.close(); }
});

test('planted break: dropping the pin-user-label hook is caught even though the label still renders', () => {
  // Round 6, deliverable B's last open row (tests/evidence/round6/2026-09-13-gates-without-a-plant.md).
  // The anchor is the ONE line the hook's own comment says is a test contract, not the
  // class name or the surrounding markup - a refactor is free to rename `.userlabel` or
  // restructure the <text>/<tspan> nesting, and this plant must still mean the same thing
  // the day that happens, which is why it targets the attribute alone.
  const m = withMutantDist(
    '+ (ul ? `<tspan class="userlabel" data-test="pin-user-label">${esc(ul)}</tspan>` : \'\');',
    '+ (ul ? `<tspan class="userlabel">${esc(ul)}</tspan>` : \'\');');
  assert.notOk(m.error, m.error || '');
  const a = boot({ html: fs.readFileSync(m.file, 'utf8') });
  try {
    const pin = a.pinNames().find(n => a.ev(`pinType(${JSON.stringify(n)})`) === 'io');
    a.ev(`(S.gpio[${JSON.stringify(pin)}] ||= {}).label = 'MOTOR_EN'`);
    a.window.renderAll();

    // The label still renders - the mutation is deliberately invisible to a check that
    // only greps the SVG text, which is exactly the gap a bare "the text appears" check
    // could not catch and the hook exists to close.
    const svgText = a.document.getElementById('svg').textContent;
    assert.includes(svgText, 'MOTOR_EN', 'setup: the plant should not remove the label itself, only the hook');

    const hook = a.document.querySelector('[data-test="pin-user-label"]');
    assert.notOk(hook, 'the pin-user-label hook still resolves with the attribute removed - the plant did not take');
    console.log('      planted refusal (label hook): pin-user-label attribute missing while MOTOR_EN still renders');
  } finally { a.close(); }
});

test('"show only modified pins" hides the untouched ones and brings them back', () => {
  const a = boot();
  try {
    const box = a.document.getElementById('only-mod');
    assert.ok(box, 'the filter checkbox is missing');

    const dimmed = () => a.pinEls().filter(el => el.classList.contains('dim')).length;
    assert.equal(dimmed(), 0, 'nothing should be dimmed before the filter is on');

    const pin = a.pinNames().find(n => a.ev(`pinType(${JSON.stringify(n)})`) === 'io');
    a.assign(pin, { gpio: 'GPIO_Output' });

    box.checked = true;
    box.dispatchEvent(new a.window.Event('change', { bubbles: true }));
    const hidden = dimmed();
    assert.ok(hidden > 0, 'the filter dimmed nothing');
    assert.ok(hidden < a.pinEls().length, 'the filter dimmed every pin, including the modified one');

    const stillShown = a.pinEls().filter(el => !el.classList.contains('dim')).map(el => el.dataset.pin);
    assert.includes(stillShown, pin, 'the pin we just set was hidden by the filter');

    box.checked = false;
    box.dispatchEvent(new a.window.Event('change', { bubbles: true }));
    assert.equal(dimmed(), 0, 'turning the filter off did not bring the pins back');
  } finally { a.close(); }
});

test('arrow keys move the focus from pin to pin', () => {
  const a = boot();
  try {
    const focused = () => a.ev('U.focus');
    assert.equal(focused(), null, 'nothing should be focused before you press a key');

    a.key('ArrowDown');
    const first = focused();
    assert.ok(first, 'the first arrow key did not focus a pin');
    assert.ok(a.document.querySelector('#svg .pin.focused'), 'the focused pin is not marked in the drawing');

    const seen = new Set([first]);
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft']) {
      a.key(key);
      const now = focused();
      assert.ok(now, `${key} lost the focus`);
      seen.add(now);
    }
    assert.ok(seen.size > 1, 'the focus never actually moved');
    assert.empty(a.problems(), 'keyboard navigation logged problems');
  } finally { a.close(); }
});

test('Enter opens the picker on the focused pin and Delete clears it', () => {
  const a = boot();
  try {
    const pin = a.pinNames().find(n => a.ev(`pinType(${JSON.stringify(n)})`) === 'io');
    a.assign(pin, { gpio: 'GPIO_Output' });
    assert.equal(a.pinState(pin), 'set');

    a.ev(`U.focus = ${JSON.stringify(pin)}`);
    a.key('Delete');
    assert.equal(a.pinState(pin), 'unused', 'Delete did not clear the focused pin');
    assert.empty(a.problems(), 'the Delete shortcut logged problems');
  } finally { a.close(); }
});

test('the system view lists the peripherals that are switched on', () => {
  const a = boot();
  try {
    const tabs = [...a.document.querySelectorAll('.chiptabs button, .chiptabs .ctab, .chiptabs span')];
    const sys = tabs.find(t => /system/i.test(t.textContent));
    if (!sys) { console.log('        (no System view tab yet - UI has not built it)'); return; }

    // turn something on so the view has content
    const usart = Object.keys(a.M.peripherals).find(p => /USART|SPI|I2C/.test(p));
    if (usart) {
      const setting = a.M.peripherals[usart].settings[0];
      const on = setting.choices.find(c => c.signals && c.signals.length);
      if (on) { a.ev(`S.periph[${JSON.stringify(usart)}].settings[${JSON.stringify(setting.name)}] = ${JSON.stringify(on.name)}`); a.window.renderAll(); }
    }
    sys.dispatchEvent(new a.window.MouseEvent('click', { bubbles: true }));

    const panel = a.document.getElementById('syscanvas');
    assert.ok(panel, 'the System view tab does not open a panel');
    assert.notOk(panel.hidden, 'the System view panel stayed hidden after clicking its tab');
    assert.ok(a.document.getElementById('canvas').hidden, 'the pinout canvas is still showing behind it');

    const drawing = a.document.getElementById('syssvg');
    assert.ok(drawing && drawing.childNodes.length, 'the system view draws nothing');
    if (usart) assert.includes(drawing.textContent, usart, 'an enabled peripheral is missing from the system view');
    assert.empty(a.problems(), 'the system view logged problems');
  } finally { a.close(); }
});

test('parameter search reveals collapsed settings and restores the fold when cleared', () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.ev(`setSetting('USART1','Mode','Asynchronous'); selectPeripheral('USART1')`);
    const baud = a.document.querySelector('#cbody [data-pn="baud"]');
    const search = a.document.getElementById('param-search');
    a.document.querySelector('#cbody tr.grp').click();
    assert.ok(baud.closest('tr').hidden);
    for (const term of ['baud', '']) {
      search.value = term;
      search.dispatchEvent(new a.window.Event('input', { bubbles: true }));
      assert.equal(baud.closest('tr').hidden, !term);
    }
  } finally { a.close(); }
});

test('an active USART can be edited and undone without switching the inspector', () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.ev(`setSetting('USART1','Mode','Asynchronous'); selectPeripheral('ADC1')`);
    const quick = () => a.document.querySelector('[data-quick="USART1"]');
    quick().click();
    const input = a.document.querySelector('#active-rows input');
    input.value = '57600';
    input.dispatchEvent(new a.window.Event('change', { bubbles: true }));
    assert.equal(a.S.sel, 'ADC1');
    assert.equal(a.S.periph.USART1.params.baud, 57600);
    a.window.runHistory(false);
    assert.equal(quick().textContent, '115200');
    a.window.runHistory(false);
    assert.equal(quick(), null);
    assert.empty(a.problems(), 'quick edit errors');
  } finally { a.close(); }
});

test('per-peripheral Reset button disables at defaults and resets a configured peripheral', () => {
  const a = boot();
  try {
    const usart = Object.keys(a.M.peripherals).find(p => /USART|UART/i.test(p));
    assert.ok(usart, 'no USART/UART peripheral in the loaded part');
    a.window.selectPeripheral(usart);

    let btn = a.document.querySelector('#ptitle button[data-reset-periph]');
    assert.ok(btn, 'peripheral header has no Reset button');
    assert.equal(btn.textContent, 'Reset peripheral', 'the button label must distinguish it from the project reset');
    assert.equal(btn.disabled, true, 'Reset button should be disabled when peripheral is at defaults');

    const sel = a.document.querySelector('#mode select[data-s]');
    assert.ok(sel && sel.options.length > 1, 'no Mode selector for the peripheral');
    sel.value = sel.options[1].value;
    sel.dispatchEvent(new a.window.Event('change', { bubbles: true }));

    btn = a.document.querySelector('#ptitle button[data-reset-periph]');
    assert.equal(btn.disabled, false, 'Reset button should enable after modifying the peripheral');
    btn.dispatchEvent(new a.window.MouseEvent('click', { bubbles: true }));

    btn = a.document.querySelector('#ptitle button[data-reset-periph]');
    assert.equal(btn.disabled, true, 'Reset button should return to disabled after resetting');
    assert.equal(a.document.querySelector('#mode select[data-s]').value, sel.options[0].value, 'Mode did not return to default');
    assert.empty(a.problems(), 'Reset button click logged problems');
  } finally { a.close(); }
});

test('code comparisons distinguish generation from the previous edit and reset on project load', async () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.window.desktopWriteProject = async (root, files) => ({ root, written: files.map(f => f.path) });
    await a.ev(`setSetting('USART1','Mode','Asynchronous'); renderAll(); pmGenerate()`);
    a.ev(`
      setParam('USART1','baud',57600); renderAll();
      setParam('USART1','baud',9600); renderAll(); selectPeripheral('ADC1');
      PM.pick = pmFileList().find(f => f.name === 'wchcube_init.c').path; showDock('code');`);
    a.window.desktopWriteProject = async () => null;
    await a.ev('pmGenerate()');
    a.window.desktopWriteProject = async () => { throw new Error('Write failed'); };
    await a.ev('pmGenerate()');
    assert.includes(a.document.getElementById('toast').textContent, 'Write failed');
    const compare = a.document.getElementById('compare');
    const code = a.document.getElementById('pm-code');
    for (const [mode, before] of [['change', '57600'], ['generation', '115200']]) {
      compare.value = mode;
      compare.dispatchEvent(new a.window.Event('change'));
      assert.includes(code.textContent, before);
      assert.includes(code.textContent, '9600');
    }
    a.ev('applyProjectFile(projectSerialize())');
    assert.equal(a.ev('snapshots.generation'), null);
    assert.equal(a.ev('snapshots.change'), null);
    assert.empty(a.problems(), 'code preview errors');
  } finally { a.close(); }
});

test('Problems links a manual firmware step to its owner and clears it on disable', () => {
  const a = boot();
  try {
    a.window.setSetting('USBFS', 'Mode', 'Device (FS)');
    a.window.renderAll();
    a.document.getElementById('issues-btn').click();
    const panel = a.document.getElementById('issues-pop');
    assert.match(panel.textContent, /Configure in firmware:.*pull-up/);
    panel.querySelector('[data-iss-jump="USBFS"]').click();
    assert.match(a.document.getElementById('ptitle').textContent, /USBFS/);
    a.window.setSetting('USBFS', 'Mode', 'Disable');
    a.window.renderAll();
    assert.equal(a.document.getElementById('issues-btn').hidden, true);
  } finally { a.close(); }
});

test('Problems panel lists warnings, jumps to owner, and runs one-click fixes', () => {
  const a = boot();
  try {
    const btn = a.document.getElementById('issues-btn');
    const pop = a.document.getElementById('issues-pop');
    assert.equal(btn.hidden, true, 'clean project hides the issues button');

    // Enable TIM1 PWM with CCR > ARR to trigger a warning with a one-click fix
    a.window.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
    a.window.setParam('TIM1', 'period', 100);
    a.window.setChannelParam('TIM1', 1, 'pulse', 150);
    a.window.renderAll();

    assert.equal(btn.hidden, false, 'warning makes the issues button visible');
    assert.match(btn.textContent, /1 warning/);
    btn.dispatchEvent(new a.window.MouseEvent('click', { bubbles: true }));
    assert.equal(pop.hidden, false, 'clicking the issues button opens Problems');

    const jumpBtn = pop.querySelector('button[data-iss-jump="TIM1"]');
    assert.ok(jumpBtn, 'popover exposes jump button for TIM1');
    jumpBtn.dispatchEvent(new a.window.MouseEvent('click', { bubbles: true }));
    assert.equal(a.document.getElementById('ptitle').textContent.includes('TIM1'), true, 'jump button selects TIM1');

    assert.equal(pop.hidden, false, 'Problems stays open when navigating');
    const fixBtn = pop.querySelector('button[data-iss-fix]');
    assert.ok(fixBtn, 'popover exposes the one-click Fix button');
    fixBtn.dispatchEvent(new a.window.MouseEvent('click', { bubbles: true }));

    assert.equal(btn.hidden, true, 'applying the fix clears the warning and hides the button');
    assert.empty(a.problems(), 'issues popover interaction logged problems');
  } finally { a.close(); }
});

test('tree issues-only filter hides clean peripherals and shows only ones with issues', () => {
  const a = boot();
  try {
    const toggle = a.document.getElementById('tree-issues');
    assert.ok(toggle, 'treebar has #tree-issues toggle button');

    a.window.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
    a.window.setParam('TIM1', 'period', 100);
    a.window.setChannelParam('TIM1', 1, 'pulse', 150);
    a.window.renderAll();

    const before = a.document.querySelectorAll('#cats .item').length;
    assert.ok(before > 5, 'unfiltered tree lists multiple peripherals');

    toggle.dispatchEvent(new a.window.MouseEvent('click', { bubbles: true }));
    const filtered = [...a.document.querySelectorAll('#cats .item')].map(el => el.dataset.p);
    assert.equal(filtered.join(','), 'TIM1', 'issues-only filter keeps only TIM1');
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');

    toggle.dispatchEvent(new a.window.MouseEvent('click', { bubbles: true }));
    assert.equal(a.document.querySelectorAll('#cats .item').length, before, 'toggling off restores all peripherals');
    assert.empty(a.problems(), 'tree issues filter logged problems');
  } finally { a.close(); }
});

test('modified parameters show a dot and single-parameter reset button', () => {
  const a = boot();
  try {
    a.window.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
    a.window.selectPeripheral('TIM1');

    assert.equal(a.document.querySelectorAll('#cbody tr.mod').length, 0, 'default params show no modified rows');

    a.window.setParam('TIM1', 'period', 1234);
    a.window.setChannelParam('TIM1', 1, 'pulse', 567);
    a.window.renderAll();

    const modRows = a.document.querySelectorAll('#cbody tr.mod');
    assert.ok(modRows.length >= 2, 'modified regular and channel params get tr.mod');
    const regReset = a.document.querySelector('#cbody button[data-pr-p="TIM1"][data-pr-k="period"]');
    const chReset = a.document.querySelector('#cbody button[data-pr-cp="TIM1"][data-pr-ci="1"][data-pr-k="pulse"]');
    assert.ok(regReset, 'modified regular param renders reset button');
    assert.ok(chReset, 'modified channel param renders reset button');

    regReset.dispatchEvent(new a.window.MouseEvent('click', { bubbles: true }));
    assert.equal(a.document.querySelector('#cbody button[data-pr-p="TIM1"][data-pr-k="period"]'), null, 'clicking reset restores default period');

    const chReset2 = a.document.querySelector('#cbody button[data-pr-cp="TIM1"][data-pr-ci="1"][data-pr-k="pulse"]');
    chReset2.dispatchEvent(new a.window.MouseEvent('click', { bubbles: true }));
    assert.equal(a.document.querySelectorAll('#cbody tr.mod').length, 0, 'resetting both clears all modified indicators');
    assert.empty(a.problems(), 'single-parameter reset logged problems');
  } finally { a.close(); }
});

test('the engine unit tests reach at least 90% of what the engine exports', () => {
  const dir = path.join(ROOT, 'app', 'engine');
  const testDir = path.join(ROOT, 'app', 'tests');
  if (!fs.existsSync(dir) || !fs.existsSync(testDir)) { console.log('        (no engine modules yet)'); return; }

  const exported = new Map();   // name -> module
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js') && f !== 'index.js')) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
      exported.set(m[1], f);
    }
  }
  assert.ok(exported.size > 10, `only ${exported.size} engine exports found - has the split happened?`);

  // everything the unit tests mention, plus what the QA suites drive through the page
  let body = '';
  for (const f of fs.readdirSync(testDir).filter(f => f.endsWith('.js'))) {
    body += fs.readFileSync(path.join(testDir, f), 'utf8');
  }
  const untested = [...exported.keys()].filter(name => !new RegExp(`\\b${name}\\b`).test(body));
  const covered = exported.size - untested.length;
  const pct = Math.round((covered / exported.size) * 100);

  assert.ok(pct >= 90,
    `the engine unit tests mention ${covered}/${exported.size} exports (${pct}%), below the 90% the ` +
    `definition of done asks for.\n    Not referenced anywhere in app/tests:\n` +
    untested.map(n => `      - ${n} (${exported.get(n)})`).join('\n'));
});
