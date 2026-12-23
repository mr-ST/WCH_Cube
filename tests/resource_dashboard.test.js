import { suite, test, assert } from './lib/harness.js';
import { boot } from './lib/app.js';

suite('Resource dashboard');

test('active claims, requests, IRQs, timers and clock nodes navigate without changing configuration', () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.ev(`setSetting('TIM2', 'Channel1', 'PWM Generation CH1');
      addDmaRequest('TIM2_UP'); setNvicVector('TIM2', { enabled: true }); renderAll()`);
    const key = a.ev('configurationKey()');
    const pin = Object.keys(a.E.pins).find(p => a.E.pins[p].claims.some(c => c.who === 'TIM2'));
    const open = (kind, target) => {
      a.document.getElementById('crumb-mcu').click();
      const button = a.document.querySelector(`#tools [data-resource="${kind}"][data-target="${target}"]`);
      assert.ok(button, `missing ${kind} ${target}`);
      button.click();
    };
    open('pin', pin);
    assert.equal(a.ev('U.focus'), pin);
    open('dma', 'DMA1');
    assert.equal(a.S.sel, 'DMA1');
    open('irq', 'TIM2');
    assert.equal(a.S.sel, 'NVIC');
    open('timer', 'TIM2');
    assert.equal(a.ev('U.tmSel'), 'TIM2');
    open('clock', 'SYSCLK');
    assert.ok(a.document.getElementById('view-clock').classList.contains('active'));
    assert.equal(a.ev('configurationKey()'), key);
  } finally { a.close(); }
});

test('EXTI stays visible at the default edge and NVIC points to GPIO for unrouted inputs', () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.ev(`assignSignal('PB0', { gpio: 'GPIO_EXTI' }); renderAll()`);
    assert.ok(a.ev(`activePeriph('EXTI')`));
    const enable = () => a.ev(`nvicEnableCell(nvicVectors().find(v => v.name === 'EXTI7_0'))`);
    assert.includes(enable(), 'type="checkbox"');
    a.ev(`assignSignal('PA0', { gpio: 'GPIO_EXTI' }); renderAll()`);
    assert.notOk(a.ev(`activePeriph('EXTI')`));
    assert.includes(enable(), 'data-goto="GPIO"');
    assert.includes(enable(), 'No routed EXTI input');
  } finally { a.close(); }
});

test('CH32H417 exposes a default EXTI edge and overrides only for interrupt inputs', () => {
  const a = boot();
  try {
    a.loadMcu('CH32H417');
    a.ev(`assignSignal('PB0', { gpio: 'GPIO_EXTI' });
      assignSignal('PA8', { gpio: 'GPIO_Input' }); selectPeripheral('GPIO')`);
    const edge = a.document.querySelector('#cbody select[data-k="exti_edge"][data-pin="PB0"]');
    assert.ok(edge);
    assert.notOk(a.document.querySelector('#cbody select[data-k="exti_edge"][data-pin="PA8"]'));
    assert.equal(edge.options[0].textContent, 'Default (Rising edge)');
    edge.value = 'Both edges';
    edge.dispatchEvent(new edge.ownerDocument.defaultView.Event('change', { bubbles: true }));
    assert.equal(a.S.gpio.PB0.exti_edge, 'Both edges');
    assert.equal(a.S.periph.EXTI.settings['EXTI trigger edge'], 'Rising edge');
    a.ev(`selectPeripheral('EXTI')`);
    const defaultEdge = a.document.querySelector('#mode select[aria-label="Default EXTI edge"]');
    assert.ok(defaultEdge);
    assert.equal(defaultEdge.previousElementSibling.textContent, 'Default EXTI edge');
    defaultEdge.value = 'Falling edge';
    defaultEdge.dispatchEvent(new defaultEdge.ownerDocument.defaultView.Event('change', { bubbles: true }));
    assert.equal(a.S.periph.EXTI.settings['EXTI trigger edge'], 'Falling edge');
  } finally { a.close(); }
});

test('masked words compare consecutive edits while hidden, not tab visits or different projects', () => {
  const a = boot();
  try {
    a.loadMcu('CH32V003');
    a.ev(`setClock({sys: 'HSI'}); renderAll();
      setClock({sys: 'HSE'}); renderAll()`);
    a.document.getElementById('crumb-mcu').click();
    const row = name => a.document.querySelector(`#tools [data-register="${name}"]`).textContent;
    assert.includes(row('RCC->CFGR0'), 'Changed bits: 0 · XOR 0x00000001');
    a.ev('renderAll()');
    assert.includes(row('RCC->CFGR0'), 'Changed bits: 0');
    a.ev(`setRemap('USART1', 1); renderAll()`);
    assert.includes(row('RCC->CFGR0'), 'No changed bits');
    assert.includes(row('AFIO->PCFR1'), 'Changed bits: 2 · XOR 0x00000004');
    for (const w of a.ev('[...rccWords(), remapWord()]')) {
      const hex = n => '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
      assert.includes(row(w.register), `Value ${hex(w.value)} · Mask ${hex(w.mask)}`);
    }
    a.ev('markSaved(savePoint())');
    a.loadMcu('CH32X035');
    a.document.getElementById('crumb-mcu').click();
    const dashboard = a.document.querySelector('#tools .resource-dashboard');
    assert.notOk(dashboard.querySelector('mark'));
    assert.includes(dashboard.textContent, 'CH32X035DS0.md');
  } finally { a.close(); }
});
