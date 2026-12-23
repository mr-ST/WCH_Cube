// params.js — peripheral parameter settings, and the numbers they imply.
//
// No shipped MCU file carries `params:` yet (AGENT-1 has the schema in
// app/assets/params.stub.yaml), so these derive a part that does. Deriving with
// inherits keeps the fixture honest: it is CH32V006 plus exactly the block under test.
import { test, assert, fresh, mcuNames } from './_harness.js';

const PARAMS = `
mcu:
  name: CH32V006-PARAMS
  inherits: CH32V006
peripherals:
  USART1:
    params:
      - { key: baud, name: Baud rate, type: int, default: 115200, min: 110, max: 4500000, unit: Bd, when: { Mode: Asynchronous } }
      - { key: parity, name: Parity, type: enum, default: None, options: [None, Even, Odd] }
      - { key: invert, name: Invert TX, type: bool, default: false }
      - { key: trim, name: Fine trim, type: number, default: 1.5, min: 0, max: 3 }
  TIM1:
    params:
      - { key: prescaler, name: Prescaler, type: int, default: 0, min: 0, max: 65535 }
      - { key: period, name: Period, type: int, default: 999, min: 0, max: 65535 }
`;

const withParams = () => {
  const e = fresh();
  e.registerMcuFile(PARAMS);
  e.loadMcu('CH32V006-PARAMS');
  e.compute();
  return e;
};

test('a fresh part starts at the defaults from its file', () => {
  const e = withParams();
  assert.deepEqual(e.S.periph.USART1.params, { baud: 115200, parity: 'None', invert: false, trim: 1.5 });
  assert.equal(e.paramValue('USART1', 'baud'), 115200);
});

test('a peripheral with no params block simply has none', () => {
  const e = withParams();
  // WWDG carries no params: in the data file; if that ever changes, pick another.
  const bare = Object.keys(e.M.peripherals).find(pid => !(e.M.peripherals[pid].params || []).length);
  assert.ok(bare, 'every peripheral now has params - this test needs a new subject');
  assert.deepEqual(e.paramDefs(bare), []);
  assert.deepEqual(e.getParams(bare), []);
  assert.throws(() => e.setParam(bare, 'baud', 9600), /has no parameter "baud" \(it has none\)/);
});

test('getParams hands the UI everything it needs, in file order', () => {
  const e = withParams();
  const p = e.getParams('USART1');
  assert.deepEqual(p.map(x => x.key), ['baud', 'parity', 'invert', 'trim'],
    "a child params: list replaces the parent's wholesale, it never merges");
  assert.equal(p[0].unit, 'Bd');
  assert.equal(p[0].min, 110);
  // options normalise to { name, value } whether the file writes strings or objects
  assert.deepEqual(p[1].options.map(o => o.name), ['None', 'Even', 'Odd']);
  assert.equal(p[2].type, 'bool');
});

test('`when` marks a parameter inapplicable instead of hiding it', () => {
  const e = withParams();
  assert.equal(e.getParams('USART1')[0].applicable, false, 'USART1 starts disabled, so baud does not apply');
  e.setSetting('USART1', 'Mode', 'Asynchronous');
  assert.equal(e.getParams('USART1')[0].applicable, true);
  assert.equal(e.getParams('USART1')[1].applicable, true, 'a param with no `when` always applies');
});

test('values are coerced and range-checked, with a sentence a user can act on', () => {
  const e = withParams();
  assert.equal(e.setParam('USART1', 'baud', '9600'), 9600, 'a numeric string is accepted as a number');
  assert.equal(e.setParam('USART1', 'invert', 'true'), true);
  assert.equal(e.setParam('USART1', 'trim', 2.25), 2.25, 'type number allows fractions');

  assert.throws(() => e.setParam('USART1', 'baud', 5), /below the minimum 110 Bd/);
  assert.throws(() => e.setParam('USART1', 'baud', 9e9), /above the maximum/);
  assert.throws(() => e.setParam('USART1', 'baud', 1.5), /must be a whole number/);
  assert.throws(() => e.setParam('USART1', 'baud', 'fast'), /is not a number/);
  assert.throws(() => e.setParam('USART1', 'parity', 'Mark'), /is not one of None, Even, Odd/);
  assert.throws(() => e.setParam('USART1', 'nope', 1), /has no parameter "nope" \(has: baud, parity, invert, trim\)/);
  assert.throws(() => e.setParam('NOSUCH', 'baud', 1), /No such peripheral/);

  assert.equal(e.paramValue('USART1', 'baud'), 9600, 'a rejected write leaves the old value alone');
});

test('one parameter change is one undo step', () => {
  const e = withParams();
  e.setParam('USART1', 'baud', 9600);
  e.setParam('USART1', 'parity', 'Even');
  assert.equal(e.undoLabel(), 'USART1 Parity');
  e.undo();
  assert.equal(e.paramValue('USART1', 'parity'), 'None');
  assert.equal(e.paramValue('USART1', 'baud'), 9600, 'only the last step came back');
  e.undo();
  assert.equal(e.paramValue('USART1', 'baud'), 115200);
  e.redo();
  assert.equal(e.paramValue('USART1', 'baud'), 9600);
});

test('resetParams puts the whole block back in one step', () => {
  const e = withParams();
  e.setParam('USART1', 'baud', 9600);
  e.setParam('USART1', 'parity', 'Odd');
  e.resetParams('USART1');
  assert.deepEqual(e.S.periph.USART1.params, { baud: 115200, parity: 'None', invert: false, trim: 1.5 });
  e.undo();
  assert.equal(e.paramValue('USART1', 'parity'), 'Odd', 'the reset was a single step');
});

test('parameters round-trip through a .wchproj', () => {
  const e = withParams();
  e.setSetting('USART1', 'Mode', 'Asynchronous');
  e.setParam('USART1', 'baud', 19200);
  e.setParam('USART1', 'parity', 'Even');
  e.setParam('TIM1', 'period', 1234);
  const yaml = e.projectSerialize();
  assert.match(yaml, /baud: 19200/);

  e.loadMcu('CH32V006-PARAMS');                 // wipe back to defaults
  assert.equal(e.paramValue('USART1', 'baud'), 115200);
  e.projectApply(yaml);
  assert.equal(e.paramValue('USART1', 'baud'), 19200);
  assert.equal(e.paramValue('USART1', 'parity'), 'Even');
  assert.equal(e.paramValue('TIM1', 'period'), 1234);
  assert.deepEqual(e.PROJECT.warnings, [], 'nothing should have been dropped');
});

test('a project written against an older file drops what no longer fits, and says so', () => {
  const e = withParams();
  const obj = e.projectObject();
  obj.peripherals.USART1.params = { baud: 19200, gone: 42, parity: 'Mark' };
  const yaml = e.yamlDump(obj);
  e.projectApply(yaml);
  assert.equal(e.paramValue('USART1', 'baud'), 19200, 'the valid one still applies');
  assert.equal(e.paramValue('USART1', 'parity'), 'None', 'the invalid one is left at its default');
  assert.equal(e.PROJECT.warnings.length, 2);
  assert.match(e.PROJECT.warnings.join('\n'), /no such parameter any more/);
  assert.match(e.PROJECT.warnings.join('\n'), /is not one of/);
});

// ---------------------------------------------------------------- derived numbers

test('periphClockMhz finds the bus the MCU file puts the peripheral on', () => {
  const e = withParams();
  // CH32V006 has a single HB domain; HCLK is 24 MHz from HSI out of reset
  assert.equal(e.periphClockMhz('USART1'), 24);
  assert.equal(e.periphClockMhz('TIM1'), 24);
});

test('the USART baud readout is BRR = round(fCK / baud), with the real error', () => {
  const e = withParams();
  e.setSetting('USART1', 'Mode', 'Asynchronous');

  // 24 MHz / 115200 = 208.33 -> 208 -> 115384.6 Bd, +0.16%
  const b = e.usartBaud('USART1');
  assert.equal(b.clockMhz, 24);
  assert.equal(b.brr, 208);
  assert.equal(b.actual, 115384.62);
  assert.ok(Math.abs(b.errorPct - 0.16) < 0.005, `error was ${b.errorPct}`);
  assert.equal(b.mantissa, 13);
  assert.equal(b.fraction, 0);
  assert.equal(b.note, '', '0.16% needs no warning');

  // 9600 divides exactly
  e.setParam('USART1', 'baud', 9600);
  const exact = e.usartBaud('USART1');
  assert.equal(exact.brr, 2500);
  assert.equal(exact.actual, 9600);
  assert.equal(exact.errorPct, 0);
});

test('a baud rate the clock cannot reach is called out, not silently rounded', () => {
  const e = withParams();
  e.setSetting('USART1', 'Mode', 'Asynchronous');
  e.setParam('USART1', 'baud', 4000000);        // 24 MHz / 4 MBd = 6
  const b = e.usartBaud('USART1');
  assert.equal(b.brr, 6);
  assert.equal(b.actual, 4000000);

  e.setParam('USART1', 'baud', 4400000);        // 24/4.4 = 5.45 -> 5 -> 4.8 MBd, +9.1%
  const off = e.usartBaud('USART1');
  assert.equal(off.brr, 5);
  assert.equal(off.actual, 4800000);
  assert.ok(Math.abs(off.errorPct) > 2.5, `expected a big error, got ${off.errorPct}`);
  assert.match(off.note, /most receivers need better than 2\.5%/);

  // a value a stale project could carry: faster than the clock can divide to at all
  e.S.periph.USART1.params.baud = 60000000;     // 24/60 = 0.4 -> BRR 0
  const impossible = e.usartBaud('USART1');
  assert.equal(impossible.brr, null);
  assert.equal(impossible.actual, null);
  assert.match(impossible.note, /faster than this clock can divide down to/);
});

test('the baud readout follows the clock tree', () => {
  const e = withParams();
  e.setSetting('USART1', 'Mode', 'Asynchronous');
  e.setClock({ sys: 'PLLCLK' });                 // 48 MHz
  assert.equal(e.periphClockMhz('USART1'), 48);
  const b = e.usartBaud('USART1');
  assert.equal(b.clockMhz, 48);
  assert.equal(b.brr, Math.round(48e6 / 115200));
});

test('a peripheral with no baud parameter has no baud readout', () => {
  const e = withParams();
  assert.equal(e.usartBaud('SPI1'), null);
  assert.equal(e.timerFrequency('SPI1'), null);
});

test('timerFrequency turns prescaler and period into a real frequency', () => {
  const e = withParams();
  e.setParam('TIM1', 'prescaler', 23);           // 24 MHz / 24 = 1 MHz
  e.setParam('TIM1', 'period', 999);             // / 1000 = 1 kHz
  const t = e.timerFrequency('TIM1');
  assert.equal(t.hz, 1000);
  assert.equal(t.periodUs, 1000);
});

test('timerSolve picks the exact pair with the largest ARR, and says when a target is out of reach', () => {
  const e = fresh('CH32H417');                   // TIM1 on HCLK, 25 MHz at reset
  assert.deepEqual(e.timerSolve('TIM1', 20000), { psc: 0, arr: 1249, hz: 20000, errPct: 0 });
  assert.deepEqual(e.timerSolve('TIM1', 1), { psc: 399, arr: 62499, hz: 1, errPct: 0 });
  assert.equal(e.timerSolve('TIM1', 0.001), null, '16-bit PSC x 16-bit ARR cannot count that long');
  assert.equal(e.timerSolve('TIM9', 0.01).psc, 0, 'TIM9 has a 32-bit ARR');
  assert.equal(e.timerSolve('TIM1', 1e9), null, 'faster than ARR = 1 allows');
  assert.deepEqual(e.timerBits('TIM1'), { counter: 16, prescaler: 16 });
  assert.deepEqual(e.timerBits('TIM9'), { counter: 32, prescaler: 16 });
  assert.equal(e.timerBits('SPI1'), null);
  const r = e.timerSolve('TIM1', 7000);
  assert.ok(Math.abs(r.errPct) < 0.02 && r.errPct !== 0, `inexact target keeps a small error, got ${r.errPct}`);
});

test('center-aligned counting halves the frequency and RCR thins the update events', () => {
  const e = fresh('CH32H417');
  e.setParam('TIM1', 'period', 12500);
  e.setParam('TIM1', 'counter', 'Center aligned 1');
  e.setParam('TIM1', 'rcr', 3);
  const f = e.timerFrequency('TIM1');
  assert.equal(f.hz, 1000);                      // 25 MHz / (2 x 12500)
  assert.equal(f.updateHz, 500);                 // two updates per cycle / (3 + 1)
  assert.deepEqual(e.timerSolve('TIM1', 1000), { psc: 0, arr: 12500, hz: 1000, errPct: 0 });
});

test('duty cycle follows the PWM mode and the counter direction, and survives a new frequency', () => {
  const e = fresh('CH32H417');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  e.setParam('TIM1', 'period', 99);
  e.setChannelParam('TIM1', 1, 'pulse', 25);
  assert.equal(e.timerDuty('TIM1', 1), 25);
  e.setChannelParam('TIM1', 1, 'ocmode', 'PWM mode 2');
  assert.equal(e.timerDuty('TIM1', 1), 75);
  e.setParam('TIM1', 'counter', 'Down');
  assert.equal(e.timerDuty('TIM1', 1), 74, 'counting down, CNT <= CCR is active: (25 + 1) / 100, inverted');
  assert.equal(e.timerApplyDuty('TIM1', 1, 40), 40);
  e.setParam('TIM1', 'counter', 'Up');
  e.setChannelParam('TIM1', 1, 'ocmode', 'PWM mode 1');
  e.setChannelParam('TIM1', 1, 'pulse', 30);
  e.timerApplyFrequency('TIM1', 20000);
  assert.equal(e.paramValue('TIM1', 'period'), 1249);
  assert.equal(e.channelParamValue('TIM1', 1, 'pulse'), 375, '30 % of 1250');
  e.undo();
  assert.equal(e.paramValue('TIM1', 'period'), 99, 'one undo step');
  assert.equal(e.channelParamValue('TIM1', 1, 'pulse'), 30);
  e.setChannelParam('TIM1', 1, 'ocmode', 'Toggle');
  assert.equal(e.timerDuty('TIM1', 1), null, 'no duty cycle outside PWM');
});

test('a slave in external clock mode 1 counts its master\'s TRGO, and a loop or a dead master gives no rate', () => {
  const e = fresh('CH32H417');                   // TIM3 ITR1 = TIM2 TRGO (RM Table 15-2)
  e.setSetting('TIM2', 'Time base', 'Enabled (no pins)');
  e.setParam('TIM2', 'prescaler', 24);
  e.setParam('TIM2', 'period', 999);             // 25 MHz / 25 / 1000 = 1 kHz
  e.setParam('TIM3', 'smode', 'External clock mode 1');
  e.setParam('TIM3', 'ts', 'ITR1 (TIM2 TRGO)');
  e.setParam('TIM3', 'period', 9);
  assert.equal(e.timerFrequency('TIM3').hz, null);
  assert.match(e.timerFrequency('TIM3').clockNote, /TIM2 TRGO is Reset/);
  e.setParam('TIM2', 'trgo', 'Update');
  const f = e.timerFrequency('TIM3');
  assert.equal(f.hz, 100);
  assert.equal(f.clockSrc, 'TIM2 TRGO (Update)');
  assert.deepEqual(e.timerSolve('TIM3', 50), { psc: 0, arr: 19, hz: 50, errPct: 0 });

  e.setParam('TIM2', 'smode', 'External clock mode 1');
  e.setParam('TIM2', 'ts', 'ITR2 (TIM3 TRGO)');
  e.setSetting('TIM3', 'Time base', 'Enabled (no pins)');
  e.setParam('TIM3', 'trgo', 'Update');
  assert.match(e.timerFrequency('TIM3').clockNote, /loop/);
  e.setParam('TIM2', 'smode', 'Disable');
  e.setSetting('TIM2', 'Time base', 'Disable');
  assert.match(e.timerFrequency('TIM3').clockNote, /TIM2 is not enabled/);

  e.setSetting('TIM5', 'Encoder Mode', 'Encoder CH1/CH2');
  assert.match(e.timerFrequency('TIM5').clockNote, /encoder/);
});

test('master/slave and encoder parameters generate their SDK calls, trigger input before slave mode', () => {
  const e = fresh('CH32H417');
  const calls = pid => e.initPlan(pid).calls.map(c => c.text);
  assert.ok(!calls('TIM1').some(t => /TRGO|Slave|InputTrigger/.test(t)), 'reset values emit nothing');
  e.setParam('TIM3', 'trgo', 'Update');
  e.setParam('TIM3', 'smode', 'Gated');
  e.setParam('TIM3', 'ts', 'ITR1 (TIM2 TRGO)');
  e.setParam('TIM3', 'msm', 'Enable');
  const c = calls('TIM3');
  assert.ok(c.includes('TIM_SelectOutputTrigger(TIM3, TIM_TRGOSource_Update);'));
  assert.ok(c.indexOf('TIM_SelectInputTrigger(TIM3, TIM_TS_ITR1);') < c.indexOf('TIM_SelectSlaveMode(TIM3, TIM_SlaveMode_Gated);'));
  assert.ok(c.includes('TIM_SelectMasterSlaveMode(TIM3, TIM_MasterSlaveMode_Enable);'));
  e.setSetting('TIM3', 'Encoder Mode', 'Encoder CH1/CH2');
  assert.deepEqual(calls('TIM3').filter(t => /Slave|Encoder|InputTrigger/.test(t)),
    ['TIM_EncoderInterfaceConfig(TIM3, TIM_EncoderMode_TI12, TIM_ICPolarity_Rising, TIM_ICPolarity_Rising);'],
    'the encoder owns SMS, so the slave-mode rows step aside');
});

test('CH32H417 timer ARR zero stops the counter but still allows solving a new frequency', () => {
  const e = fresh('CH32H417');
  for (const pid of ['TIM1', 'TIM2', 'TIM6', 'TIM9']) {
    e.timerEnable(pid);
    e.setParam(pid, 'period', 0);
    const f = e.timerFrequency(pid);
    assert.equal(f.clockMhz, 25);
    assert.equal(f.hz, null);
    assert.equal(f.updateHzExact, null);
    assert.match(f.clockNote, /ARR = 0 stops/);
    assert.equal(e.timerApplyFrequency(pid, 1000).hz, 1000);
    assert.equal(e.timerFrequency(pid).hz, 1000);
  }
});

test('CH32H417 Compare pulse uses the same CMS direction for ITR, ADC and waveforms', () => {
  const e = fresh('CH32H417');
  e.timerEnable('TIM3');
  e.setSetting('TIM3', 'Channel1', 'PWM Generation CH1');
  e.setParam('TIM3', 'period', 1000);
  e.setChannelParam('TIM3', 1, 'pulse', 500);
  e.timerSetTrigger('TIM4', 'ITR2 (TIM3 TRGO)');
  e.setParam('TIM4', 'smode', 'External clock mode 1');
  e.setSetting('ADC1', 'Mode', 'Independent');
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.setParam('TIM3', 'trgo', 'Compare pulse');
  const T = 1 / 12500;
  for (const [mode, phases] of [[1, [0.75]], [2, [0.25]], [3, [0.25, 0.75]]]) {
    e.setParam('TIM3', 'counter', `Center aligned ${mode}`);
    assert.equal(e.timerClock('TIM4').hz, 12500 * phases.length);
    assert.equal(e.adcTrigger('ADC1').hz, 12500 * phases.length);
    const master = e.timerTimeline(T).timers.find(t => t.pid === 'TIM3');
    assert.deepEqual(master.sim.trgo.edges.map(x => x / T), phases);
  }
});

test('CH32H417 unconfigured or constant OC1REF does not clock a slave or ADC', () => {
  const e = fresh('CH32H417');
  e.timerSetTrigger('TIM4', 'ITR2 (TIM3 TRGO)');
  e.setParam('TIM4', 'smode', 'External clock mode 1');
  e.setSetting('ADC1', 'Mode', 'Independent');
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.setParam('TIM3', 'trgo', 'OC1REF');
  assert.equal(e.timerClock('TIM4').hz, null);
  assert.equal(e.adcTrigger('ADC1').hz, null);
  assert.match(e.adcTrigger('ADC1').why, /CH1 is not configured/);
  e.setSetting('TIM3', 'Channel1', 'PWM Generation CH1');
  e.timerApplyDuty('TIM3', 1, 0);
  assert.equal(e.timerClock('TIM4').hz, null);
  assert.match(e.adcTrigger('ADC1').why, /0% duty/);
  e.timerApplyDuty('TIM3', 1, 50);
  assert.equal(e.timerClock('TIM4').hz, 1000);
  assert.equal(e.adcTrigger('ADC1').hz, 1000);
});

test('timer timeline: a Reset-mode slave restarts on each master TRGO, and that restart is an update', () => {
  const e = fresh('CH32H417');
  e.setSetting('TIM2', 'Time base', 'Enabled (no pins)');
  e.setParam('TIM2', 'prescaler', 24);
  e.setParam('TIM2', 'period', 999);             // 1 kHz
  e.setParam('TIM2', 'trgo', 'Update');
  e.setSetting('TIM3', 'Time base', 'Enabled (no pins)');
  e.setParam('TIM3', 'prescaler', 24);
  e.setParam('TIM3', 'period', 299);             // 3.33 kHz, so a reset cuts a period short
  e.setParam('TIM3', 'smode', 'Reset');
  e.setParam('TIM3', 'ts', 'ITR1 (TIM2 TRGO)');
  const tl = e.timerTimeline(2.5e-3);
  assert.deepEqual(tl.links.map(l => [l.kind, l.from, l.to, l.warn]), [['itr', 'TIM2', 'TIM3', '']]);
  const t3 = tl.timers.find(t => t.pid === 'TIM3').sim;
  assert.deepEqual(t3.segs.map(s => s[0].toFixed(6)), ['0.000000', '0.001000', '0.002000']);
  assert.deepEqual(t3.updates.map(u => Math.round(u * 1e5)), [30, 60, 90, 100, 130, 160, 190, 200, 230], 'every 300 µs, plus each reset');
  assert.deepEqual([t3.cntAt(150.5e-6), t3.cntAt(1.0505e-3)], [150, 50], 'CNT counts 1 µs ticks and restarts at the reset');
});

test('timer timeline: dead time delays both rising edges of a complementary pair', () => {
  const e = fresh('CH32H417');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1 CH1N');
  e.setChannelParam('TIM1', 1, 'outputnstate', 'Enable');
  e.timerApplyFrequency('TIM1', 10000);
  e.timerApplyDuty('TIM1', 1, 30);
  e.setParam('TIM1', 'deadtime', 100);           // DTG < 128: 100 × tDTS
  const t1 = e.timerOverview().timers.find(t => t.pid === 'TIM1');
  assert.ok(Math.abs(t1.deadtimeNs - 1e5 / t1.f.clockMhz) < 1e-6, `${t1.deadtimeNs} ns`);
  const [ch, chn] = e.timerTimeline(2e-4).timers.find(t => t.pid === 'TIM1').sim.channels[0].outs;
  const dt = t1.deadtimeNs * 1e-9;
  assert.deepEqual([ch.sig, chn.sig], ['CH1', 'CH1N']);
  assert.ok(Math.abs(ch.high[0][1] - 30e-6) < 1e-9, 'CH1 falls at 30 % of 100 µs');
  assert.ok(Math.abs(chn.high[0][0] - (30e-6 + dt)) < 1e-9, 'CH1N rises one dead time later');
  assert.ok(Math.abs(ch.high[1][0] - (100e-6 + dt)) < 1e-9, 'and CH1 rises one dead time after CH1N falls');
});

test('timer overview: an ADC or DAC trigger names its timer, and says why it carries nothing', () => {
  const e = fresh('CH32H417');
  e.setSetting('ADC1', 'Mode', 'Independent');
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.setSetting('DAC', 'Channel 1', 'Output on pin');
  e.setChannelParam('DAC', 1, 'trigger', 'TIM2 TRGO');
  const links = () => e.timerOverview().links.map(l => `${l.from}>${l.to}:${l.warn}`);
  assert.deepEqual(links(), ['TIM3>ADC1:TIM3 is not enabled', 'TIM2>DAC ch1:TIM2 is not enabled']);
  e.setSetting('TIM3', 'Time base', 'Enabled (no pins)');
  e.setSetting('TIM2', 'Time base', 'Enabled (no pins)');
  e.setParam('TIM2', 'trgo', 'Update');
  assert.deepEqual(links(), ['TIM3>ADC1:TIM3 TRGO is Reset, so it sends nothing', 'TIM2>DAC ch1:']);
});

test('timer links: one call wires a chain, one undo takes it back, and unlink reverses it', () => {
  const e = fresh('CH32H417');
  e.setSetting('ADC1', 'Mode', 'Independent');
  const links = () => e.timerOverview().links.map(l => `${l.from}>${l.to}:${l.warn}`);
  e.timerSetTrigger('TIM3', 'ITR1 (TIM2 TRGO)');            // both timers off before
  assert.deepEqual([e.isEnabled('TIM2'), e.isEnabled('TIM3'), e.paramValue('TIM3', 'smode'), e.paramValue('TIM2', 'trgo')],
    [true, true, 'Trigger', 'Update']);
  assert.deepEqual([e.timerFrequency('TIM2').hz, e.timerFrequency('TIM3').hz], [1000, 1000], 'a timer it switches on starts at 1 kHz');
  assert.deepEqual(links(), ['TIM2>TIM3:']);
  e.undo();
  assert.deepEqual([e.isEnabled('TIM2'), e.isEnabled('TIM3')], [false, false], 'one undo step');
  assert.equal(Number(e.paramValue('TIM2', 'prescaler')), 0, 'undo takes the rate back too');
  e.setParam('TIM4', 'prescaler', 7);
  e.timerEnable('TIM4');
  assert.equal(Number(e.paramValue('TIM4', 'prescaler')), 7, 'a PSC the user set is kept');

  e.timerEnable('TIM3');
  const adc = e.timerDriveTargets('TIM3').find(t => t.label === 'ADC1 ← TIM3 TRGO');
  assert.ok(e.timerDriveTargets('TIM3').some(t => t.kind === 'itr' && t.to === 'TIM4'), 'TIM4 lists TIM3 on an ITR');
  e.timerDrive('TIM3', adc);
  assert.deepEqual(links(), ['TIM3>ADC1:']);
  e.timerUnlink(e.timerOverview().links[0]);
  assert.equal(e.paramValue('ADC1', 'trig'), 'Software trigger (SWSTART)');

  e.setSetting('TIM4', 'Encoder Mode', 'Encoder CH1/CH2');
  assert.throws(() => e.timerSetTrigger('TIM4', 'ITR2 (TIM3 TRGO)'), /encoder/);
});

test('timer links: a dead OCxREF or CCn, and a loop, each say why', () => {
  const e = fresh('CH32H417');
  e.setSetting('ADC1', 'Mode', 'Independent');
  const warns = () => e.timerOverview().links.map(l => l.warn);
  e.timerSetTrigger('TIM3', 'ITR1 (TIM2 TRGO)');
  e.setParam('TIM2', 'trgo', 'OC1REF');
  assert.deepEqual(warns(), ['TIM2 TRGO is OC1REF but CH1 is not configured, so it never toggles']);
  e.setSetting('TIM2', 'Channel1', 'PWM Generation CH1');
  e.timerApplyDuty('TIM2', 1, 0);
  assert.deepEqual(warns(), ['TIM2 TRGO is OC1REF at 0% duty, so it never toggles']);
  e.timerApplyDuty('TIM2', 1, 50);
  assert.deepEqual(warns(), ['']);

  e.setParam('ADC1', 'trig', 'TIM1 CC1');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  e.setParam('TIM1', 'period', 999);
  e.setChannelParam('TIM1', 1, 'pulse', 1000);
  assert.equal(warns()[1], 'TIM1 CH1 pulse 1000 is above ARR 999, so CC1 never matches');

  e.timerSetTrigger('TIM2', 'ITR2 (TIM3 TRGO)');
  assert.deepEqual(warns().slice(0, 2), ['TIM2 → TIM3 → TIM2 is a loop, check that it is intended', 'TIM3 → TIM2 → TIM3 is a loop, check that it is intended']);
  e.compute();
  assert.ok(e.E.resourceIssues.some(i => i.kind === 'timer' && /TIM1 → ADC1: TIM1 CH1 pulse/.test(i.text)), 'Pinout sees it too');
});

test('ADC Mode follows the channels: a ticked channel lifts it off Disable, Disable or the last channel turns both off', () => {
  const e = fresh('CH32L103');
  const mode = () => e.S.periph.ADC1.settings.Mode, chans = () => [...e.S.periph.ADC1.settings.Channels];
  e.toggleSetting('ADC1', 'Channels', 'IN0', true);
  assert.equal(mode(), 'Independent');
  e.toggleSetting('ADC1', 'Channels', 'IN0', false);
  assert.deepEqual([mode(), e.isEnabled('ADC1')], ['Disable', false]);
  e.assignSignal('PA1', { periph: 'ADC1', signal: 'IN1', remap: 0 });
  assert.deepEqual([mode(), chans()], ['Independent', ['IN1']], 'a click on the pin turns the ADC on too');
  e.compute();
  e.resetPin('PA1');
  assert.equal(mode(), 'Disable');
  e.toggleSetting('ADC1', 'Channels', 'IN2', true);
  e.setSetting('ADC1', 'Mode', 'Disable');
  assert.deepEqual([chans(), e.isEnabled('ADC1')], [[], false]);
  e.undo();
  assert.deepEqual([mode(), chans()], ['Independent', ['IN2']], 'one undo step brings both back');

  const obj = e.projectObject();
  obj.peripherals.ADC1.settings.Mode = 'Disable';       // saved before Mode followed the channels
  e.projectApply(e.yamlDump(obj));
  assert.deepEqual([mode(), chans(), e.PROJECT.dirty], ['Independent', ['IN2'], true]);
  assert.match(e.PROJECT.warnings.join(), /ADC1: Mode was Disable with channels ticked, now Independent/);
  e.projectApply(e.projectSerialize());
  assert.deepEqual([e.PROJECT.warnings, e.PROJECT.dirty], [[], false], 'a consistent file opens unchanged');
});

test('H417 dual ADC: Dual moves both ADCs, one DUALMOD for the pair, and each RM 11.2.7 rule warns', () => {
  const e = fresh('CH32H417');
  const DUAL = 'Dual (with the other ADC)', modes = () => [e.S.periph.ADC1.settings.Mode, e.S.periph.ADC2.settings.Mode];
  const dual = re => { e.compute(); return e.E.resourceIssues.filter(i => i.owners.length === 2 && i.owners.includes('ADC2') && re.test(i.text)).length; };
  e.toggleSetting('ADC1', 'Channels', 'IN1', true);
  e.setSetting('ADC1', 'Mode', DUAL);
  assert.deepEqual(modes(), [DUAL, DUAL]);
  assert.equal(dual(/add DMA ADC1/), 1);
  e.setParam('ADC1', 'mode_dual', 'Fast interleaved');
  assert.equal(e.paramValue('ADC2', 'mode_dual'), 'Fast interleaved', 'ADC_Init(ADC2) writes the same mode');
  assert.equal(dual(/same single channel/), 1);
  e.toggleSetting('ADC2', 'Channels', 'IN1', true);
  assert.deepEqual([dual(/same single channel/), dual(/keep sampling under 7 cycles/)], [0, 2]);
  e.setParam('ADC1', 'sample', '1.5 cycles');
  e.setParam('ADC2', 'sample', '1.5 cycles');
  assert.equal(dual(/keep sampling/), 0);
  e.addDmaRequest('ADC1');
  e.setDmaParam('ADC1', 'psize', 'Half Word');
  assert.equal(dual(/set the peripheral width to Word/), 1);
  e.setDmaParam('ADC1', 'psize', 'Word');
  e.setParam('ADC2', 'trig', 'TIM3 TRGO');
  assert.equal(dual(/must be Software \(SWSTART\)/), 1);
  e.setParam('ADC2', 'trig', 'Software trigger (SWSTART)');
  assert.equal(dual(/./), 0, 'a correct fast-interleaved pair is quiet');
  e.setParam('ADC1', 'mode_dual', 'Regular simultaneous');
  assert.equal(dual(/both convert IN1 at the same rank/), 1);
  e.setSetting('ADC2', 'Mode', 'Independent');
  assert.deepEqual(modes(), ['Independent', 'Independent'], 'leaving Dual on one ADC leaves it on both');
  e.undo();
  assert.deepEqual(modes(), [DUAL, DUAL], 'one undo step');
  const obj = e.projectObject();
  obj.peripherals.ADC2.settings.Mode = 'Independent';
  e.projectApply(e.yamlDump(obj));
  assert.deepEqual([modes(), dual(/ADC1 is Dual .* but ADC2 is Independent/)], [[DUAL, 'Independent'], 1], 'a mixed file is reported, not repaired');
  e.applyFix(e.E.resourceIssues.find(i => /but ADC2 is Independent/.test(i.text)).fix);
  assert.deepEqual(modes(), [DUAL, DUAL], 'until the user clicks its fix');
});

test('H417 dual ADC: each one-click fix clears its own warning', () => {
  const e = fresh('CH32H417');
  const issue = re => { e.compute(); return e.E.resourceIssues.find(i => i.kind === 'adc' && re.test(i.text)); };
  e.toggleSetting('ADC1', 'Channels', 'IN1', true);
  e.setSetting('ADC1', 'Mode', 'Dual (with the other ADC)');
  e.applyFix(issue(/add DMA ADC1/).fix);
  assert.equal(e.dmaParamValue('ADC1', 'psize'), 'Word');
  assert.equal(issue(/add DMA ADC1|width to Word/), undefined);
  e.undo();
  assert.equal(e.dmaRequests().length, 0, 'adding the request and its width is one undo step');
  e.addDmaRequest('ADC1');
  e.applyFix(issue(/width to Word/).fix);
  assert.equal(e.dmaParamValue('ADC1', 'psize'), 'Word');
  e.setParam('ADC2', 'trig', 'TIM3 TRGO');
  e.applyFix(issue(/must be Software/).fix);
  assert.equal(e.paramValue('ADC2', 'trig'), 'Software trigger (SWSTART)');
  e.addDmaRequest('ADC2');
  e.applyFix(issue(/only ADC1 has DMA/).fix);
  assert.equal(e.dmaRequests().some(r => r.owner === 'ADC2'), false);
});

test('ADC SCAN without DMA: EOC per sequence loses all but the last rank, the fix adds the request', () => {
  const e = fresh('CH32V003');
  const scan = () => { e.compute(); return e.E.resourceIssues.find(i => i.kind === 'adc' && /has no DMA — EOC comes once per sequence/.test(i.text)); };
  const ch = e.M.peripherals.ADC1.settings.find(s => s.name === 'Channels').choices.map(x => x.name);
  e.toggleSetting('ADC1', 'Channels', ch[0], true);
  assert.equal(scan(), undefined, 'one channel: RDATAR is not overwritten');
  e.toggleSetting('ADC1', 'Channels', ch[1], true);
  const w = scan();
  assert.match(w.text, /scans 2 regular channels/);
  e.applyFix(w.fix);
  assert.deepEqual([e.dmaRequests().map(r => r.owner), scan()], [['ADC1'], undefined]);

  const h = fresh('CH32H417');
  const hs = pid => { h.compute(); return h.E.resourceIssues.some(i => i.owners.includes(pid) && /has no DMA — EOC/.test(i.text)); };
  for (const p of ['ADC1', 'ADC2']) for (const c of ['IN1', 'IN2']) h.toggleSetting(p, 'Channels', c, true);
  assert.deepEqual([hs('ADC1'), hs('ADC2')], [true, true]);
  h.setSetting('ADC1', 'Mode', 'Dual (with the other ADC)');
  assert.deepEqual([hs('ADC1'), hs('ADC2')], [false, false], 'a dual pair reads through the master DMA - adcDualWarnings owns that');
});

test('ADC trigger: its rate comes from the timer, and a sequence longer than the gap between triggers warns', () => {
  const e = fresh('CH32H417');
  const box = e.M.peripherals.ADC1.settings.find(s => s.type === 'checkboxes').name;
  e.toggleSetting('ADC1', box, 'IN0', true);
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  assert.equal(e.adcTrigger('ADC1').why, 'TIM3 is not enabled');
  e.timerEnable('TIM3');
  e.setParam('TIM3', 'trgo', 'Update');
  assert.equal(e.adcTrigger('ADC1').hz, 1000);
  e.setParam('TIM3', 'trgo', 'Enable');
  assert.deepEqual([e.adcTrigger('ADC1').hz, e.adcTrigger('ADC1').why], [null, 'TIM3 TRGO is Enable, which is not a periodic event']);

  const overrun = () => { e.compute(); return e.E.resourceIssues.filter(i => /between TIM3 TRGO triggers/.test(i.text)).length; };
  e.setParam('TIM3', 'trgo', 'Update');
  assert.equal(overrun(), 0, 'one conversion in 1 ms');
  e.setParam('TIM3', 'prescaler', 0);
  e.setParam('TIM3', 'period', 9);
  assert.equal(overrun(), 1, 'triggers far faster than one conversion');
  e.setParam('ADC1', 'trig', 'Software trigger (SWSTART)');
  assert.equal(e.adcTrigger('ADC1'), null);
  assert.equal(overrun(), 0);
});

test('H417 ADC trigger: EXTI11 and TIM8 share EXTSEL but route independently', () => {
  const e = fresh('CH32H417');
  e.setSetting('ADC1', 'Mode', 'Independent');
  e.setSetting('ADC2', 'Mode', 'Independent');
  const obj = e.projectObject();
  obj.peripherals.ADC1.params.trig = 'EXTI line 11 / TIM8 TRGO';
  e.projectApply(e.yamlDump(obj));
  assert.deepEqual(e.PROJECT.warnings, []);
  assert.equal(e.paramValue('ADC1', 'trig'), 'EXTI line 11', 'keep the old firmware routing');
  assert.equal(e.adcTrigger('ADC1'), null);
  assert.ok(!e.timerLinks().some(l => l.from === 'TIM8' && l.to === 'ADC1'));
  assert.doesNotMatch(e.cSource(), /GPIO_Remap_ADC[12]_ETRGREG/);

  e.timerEnable('TIM8');
  e.setParam('TIM8', 'start', 'Yes');
  for (const [adc, exti] of [['ADC2', 'ADC1'], ['ADC1', 'ADC2']]) {
    e.setParam(exti, 'trig', 'EXTI line 11');
    const t = e.timerDriveTargets('TIM8').find(t => t.to === adc && t.value === 'TIM8 TRGO');
    assert.ok(t, 'timer wiring offers the explicit TIM8 option');
    e.timerDrive('TIM8', t);
    assert.equal(e.adcTrigger(adc).timer, 'TIM8');
    assert.ok(e.adcTrigger(adc).hz > 0);
    assert.equal(e.adcTrigger(exti), null);
    assert.deepEqual(e.timerLinks().filter(l => l.from === 'TIM8' && /^ADC/.test(l.to)).map(l => l.to), [adc]);
    assert.deepEqual([e.paramRegisterValue(adc, 'trig'), e.paramRegisterValue(exti, 'trig')], [6, 6]);

    const c = e.cSource();
    assert.equal((c.match(/ADC_ExternalTrigConv = ADC_ExternalTrigConv_Ext_IT11_TIM8_TRGO;/g) || []).length, 2);
    const remap = c.indexOf(`GPIO_PinRemapConfig(GPIO_Remap_${adc}_ETRGREG, ENABLE);`);
    const afio = c.indexOf('RCC_HB2PeriphClockCmd(RCC_HB2Periph_AFIO, ENABLE);');
    const arm = c.indexOf(`ADC_ExternalTrigConvCmd(${adc}, ENABLE);`);
    assert.ok(afio >= 0 && afio < remap && remap < arm && arm < c.indexOf('TIM_Cmd(TIM8, ENABLE);'),
      'clock AFIO, route the intended ADC, then arm it before starting TIM8');
    assert.ok(!c.includes(`GPIO_Remap_${exti}_ETRGREG`), 'EXTI11 keeps the reset routing');
  }
});

test('ADC lane: each trigger starts the sequence, one that lands mid-sequence is drawn as lost, continuous runs on', () => {
  const e = fresh('CH32H417');
  for (const c of ['IN0', 'IN1']) e.toggleSetting('ADC1', 'Channels', c, true);
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.timerEnable('TIM3');
  e.setParam('TIM3', 'trgo', 'Update');
  e.setParam('TIM3', 'prescaler', 0);
  const lane = W => e.timerTimeline(W).adcs.find(a => a.pid === 'ADC1');
  const clk = e.timerFrequency('TIM3').clockMhz * 1e6, seq = e.adcTiming('ADC1').sequenceUs * 1e-6;

  e.setParam('TIM3', 'period', Math.ceil(seq * 2 * clk));        // two sequences fit in a period
  let a = lane(3.5 / e.timerFrequency('TIM3').hzExact);
  assert.deepEqual([a.triggers.length, a.missed.length, a.convs.length, a.ends.length], [3, 0, 6, 3]);
  assert.deepEqual(a.convs.slice(0, 2).map(c => c[3]), ['IN0', 'IN1'], 'rank order');
  assert.equal(a.convs[0][0], a.triggers[0], 'sampling starts on the trigger');
  assert.ok(Math.abs(a.ends[0] - a.triggers[0] - seq) < 1e-9, 'one sequence takes sequenceUs');

  e.setParam('TIM3', 'period', Math.floor(seq * 0.6 * clk));     // a trigger every 0.6 sequence
  a = lane(10 * seq);
  assert.ok(a.missed.length > 0 && a.missed.every(m => a.triggers.some(t => m > t && m < t + seq)), 'missed triggers fall inside a sequence');

  e.setParam('ADC1', 'cont', true);
  a = lane(10 * seq);
  assert.deepEqual([a.triggers.length, a.missed.length, a.cont], [1, 0, true], 'continuous: started once, then back to back');
  assert.ok(a.ends.length >= 8);

  e.setParam('ADC1', 'trig', 'Software trigger (SWSTART)');
  a = lane(10 * seq);
  assert.deepEqual([a.trigger, a.triggers.length, a.cont], ['software start', 0, true], 'SWSTART + CONT runs continuously from t = 0');
  assert.ok(a.ends.length >= 8);

  e.setParam('ADC1', 'cont', false);
  assert.equal(e.timerTimeline(seq).adcs.length, 0, 'a single-shot software start has no place on this time axis');
});

test('ADC lane: an injected trigger resets the regular conversion, JAUTO follows each sequence', () => {
  const e = fresh('CH32H417');
  for (const c of ['IN0', 'IN1']) e.toggleSetting('ADC1', 'Channels', c, true);
  e.toggleSetting('ADC1', 'Injected channels', 'IN2', true);
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.setParam('ADC1', 'cont', true);
  for (const t of ['TIM3', 'TIM4']) { e.timerEnable(t); e.setParam(t, 'trgo', 'Update'); e.setParam(t, 'prescaler', 0); }
  e.setParam('ADC1', 'jtrig', 'TIM4 TRGO');
  const seq = e.adcTiming('ADC1').sequenceUs * 1e-6, clk = e.timerFrequency('TIM4').clockMhz * 1e6;
  e.setParam('TIM4', 'period', Math.round(seq * 2.3 * clk));
  e.setParam('TIM3', 'period', Math.round(seq * clk));
  const lane = () => e.timerTimeline(20 * seq).adcs.find(a => a.pid === 'ADC1');
  let a = lane();
  assert.equal(a.jtrigger, 'TIM4 TRGO');
  assert.ok(a.jtriggers.length >= 5 && a.jconvs.length === a.jtriggers.length, 'one IN2 conversion per injected trigger');
  assert.ok(a.jconvs.every(c => c[3] === 'IN2'));
  const cuts = a.convs.filter(c => c[4]);
  assert.ok(cuts.length >= 4, 'continuous regular: injected triggers land mid-conversion');
  for (const c of cuts) {
    const j = a.jconvs.find(x => x[0] === c[2]);
    assert.ok(j, 'the cut ends where the injected sequence starts');
    assert.equal(a.convs.find(x => x[0] === j[2])[3], c[3], 'the reset channel is converted again after it');
  }
  const ok = a.convs.filter(c => !c[4]);
  assert.ok(a.jconvs.every(j => ok.every(c => c[2] <= j[0] || c[0] >= j[2])), 'the groups never overlap');
  e.addDmaRequest('ADC1');
  assert.deepEqual(e.timerTimeline(20 * seq).dmas[0].xfers, ok.map(c => c[2]).filter(t => t < 20 * seq), 'a reset conversion transfers nothing');

  e.setParam('ADC1', 'trig', 'Software trigger (SWSTART)');
  e.setParam('ADC1', 'cont', false);
  a = lane();
  assert.deepEqual([a.trigger, a.convs.length, a.jconvs.length > 0], ['software start', 0, true], 'an injected-only lane');

  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.setParam('ADC1', 'cont', false);
  e.setParam('ADC1', 'jtrig', 'Software trigger (JSWSTART)');
  e.setParam('ADC1', 'jauto', true);
  e.setParam('TIM3', 'period', Math.round(seq * 3 * e.timerFrequency('TIM3').clockMhz * 1e6));
  a = lane();
  assert.deepEqual([a.jtrigger, a.jtriggers.length, a.convs.some(c => c[4])], ['JAUTO', 0, false]);
  assert.deepEqual(a.jconvs.map(c => c[0]), a.ends, 'JAUTO: the injected sequence starts as each regular sequence ends');

  e.setParam('ADC1', 'jauto', false);
  a = lane();
  assert.deepEqual([a.jtrigger, a.jconvs.length], [null, 0], 'JSWSTART alone has no place on the time axis');

  e.toggleSetting('ADC1', 'Channels', 'IN3', true);
  e.setParam('ADC1', 'disc', 'Yes');
  e.setParam('ADC1', 'discnum', 2);
  a = lane();
  assert.deepEqual(a.convs.slice(0, 5).map(c => c[3]), ['IN0', 'IN1', 'IN3', 'IN0', 'IN1'], 'DISCEN: 2 ranks, then the short last subgroup, then over');
  assert.equal(a.convs[2][0], a.triggers[1], 'each trigger starts the next subgroup');
  assert.deepEqual(a.ends.slice(0, 2), [a.convs[2][2], a.convs[5][2]], 'EOC only after the last rank');
  assert.equal(a.disc, 'discontinuous ×2');

  e.setParam('ADC1', 'disc', 'No');
  e.toggleSetting('ADC1', 'Injected channels', 'IN4', true);
  e.setParam('ADC1', 'jtrig', 'TIM4 TRGO');
  e.setParam('ADC1', 'jdisc', 'Yes');
  a = lane();
  assert.equal(a.jconvs.length, a.jtriggers.length, 'JDISCEN: one injected rank per trigger');
  assert.deepEqual(a.jconvs.slice(0, 3).map(c => c[3]), ['IN2', 'IN4', 'IN2']);
});

test('Dual ADC lanes: ADC2 follows ADC1\'s trigger, interleaved modes offset ADC1 by 7 or 14 ADC clocks', () => {
  const e = fresh('CH32H417');
  e.toggleSetting('ADC1', 'Channels', 'IN1', true);
  e.toggleSetting('ADC2', 'Channels', 'IN1', true);
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.timerEnable('TIM3');
  e.setParam('TIM3', 'trgo', 'Update');
  e.setSetting('ADC1', 'Mode', 'Dual (with the other ADC)');
  const lanes = () => Object.fromEntries(e.timerTimeline(0.0035).adcs.map(a => [a.pid, a]));
  let l = lanes();
  assert.equal(l.ADC2.trigger, 'TIM3 TRGO via ADC1', 'the SWSTART slave converts on the master trigger');
  assert.deepEqual(l.ADC2.triggers, l.ADC1.triggers);
  assert.equal(l.ADC1.convs[0][0], l.ADC2.convs[0][0], 'regular simultaneous: both start together');
  const clk = e.adcTiming('ADC1').clockMhz * 1e6;
  e.setParam('ADC1', 'mode_dual', 'Fast interleaved');
  l = lanes();
  assert.ok(Math.abs(l.ADC1.convs[0][0] - l.ADC2.convs[0][0] - 7 / clk) < 1e-12, 'ADC1 starts 7 ADC clocks later');
  assert.equal(l.ADC1.pairHz, 2 * l.ADC1.hz, 'one sample from each ADC per trigger');
  e.compute();
  assert.deepEqual(e.E.conflicts, [], 'ADC1_IN1 and ADC2_IN1 share PA1 as inputs, which interleaving needs');
  e.assignSignal('PA1', { gpio: 'GPIO_Output' });
  e.compute();
  assert.equal(e.E.conflicts.length, 1, 'a non-ADC claim on the same pad still conflicts');
  e.undo();
  e.setParam('ADC1', 'mode_dual', 'Slow interleaved');
  l = lanes();
  assert.ok(Math.abs(l.ADC1.convs[0][0] - l.ADC2.convs[0][0] - 14 / clk) < 1e-12);
  assert.ok(Math.abs(l.ADC2.convs[1][0] - l.ADC2.convs[0][0] - 28 / clk) < 1e-12, 'each ADC restarts every 28 clocks without CONT');
  assert.equal(l.ADC1.pairHz, clk / 14);
  e.setParam('ADC1', 'mode_dual', 'Injected simultaneous');
  assert.deepEqual(Object.keys(lanes()), ['ADC1'], 'an injected-only mode leaves the regular groups independent');
});

test('Dual ADC lanes: injected simultaneous starts both groups, alternate trigger takes turns', () => {
  const e = fresh('CH32H417');
  e.toggleSetting('ADC1', 'Injected channels', 'IN2', true);
  e.toggleSetting('ADC2', 'Injected channels', 'IN3', true);
  e.timerEnable('TIM4');
  e.setParam('TIM4', 'trgo', 'Update');
  e.setParam('TIM4', 'prescaler', 0);
  e.setParam('TIM4', 'period', Math.round(1e-5 * e.timerFrequency('TIM4').clockMhz * 1e6));
  e.setParam('ADC1', 'jtrig', 'TIM4 TRGO');
  e.setSetting('ADC1', 'Mode', 'Dual (with the other ADC)');
  e.setParam('ADC1', 'mode_dual', 'Injected simultaneous');
  const lanes = () => Object.fromEntries(e.timerTimeline(1e-4).adcs.map(a => [a.pid, a]));
  let l = lanes();
  assert.equal(l.ADC2.jtrigger, 'TIM4 TRGO via ADC1', 'the JSWSTART slave converts on the master injected trigger');
  assert.ok(l.ADC1.jtriggers.length >= 8);
  assert.deepEqual(l.ADC2.jtriggers, l.ADC1.jtriggers);
  assert.deepEqual([l.ADC1.jconvs[0][3], l.ADC2.jconvs[0][3], l.ADC2.jconvs[0][0]], ['IN2', 'IN3', l.ADC1.jconvs[0][0]]);

  const issue = re => { e.compute(); return e.E.resourceIssues.find(i => i.kind === 'adc' && re.test(i.text)); };
  e.setParam('ADC2', 'jtrig', 'TIM4 TRGO');
  e.applyFix(issue(/injected trigger must be Software \(JSWSTART\)/).fix);
  assert.equal(e.paramValue('ADC2', 'jtrig'), 'Software trigger (JSWSTART)');

  e.setParam('ADC1', 'mode_dual', 'Alternate trigger');
  l = lanes();
  const all = [...l.ADC1.jtriggers, ...l.ADC2.jtriggers].sort((a, b) => a - b);
  assert.deepEqual([l.ADC1.jtriggers, l.ADC2.jtriggers], [all.filter((_, i) => i % 2 === 0), all.filter((_, i) => i % 2)], 'ADC1 takes the 1st, 3rd... trigger, ADC2 the 2nd, 4th...');

  for (const p of ['ADC1', 'ADC2']) { e.toggleSetting(p, 'Channels', 'IN0', true); e.setParam(p, 'cont', true); }
  e.timerEnable('TIM3');
  e.setParam('TIM3', 'trgo', 'Update');
  e.setParam('TIM3', 'prescaler', 0);
  e.setParam('TIM3', 'period', Math.round(2e-6 * e.timerFrequency('TIM3').clockMhz * 1e6));
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.setParam('ADC1', 'mode_dual', 'Regular simultaneous + alternate trigger');
  l = lanes();
  assert.ok(l.ADC2.jtriggers.length >= 4);
  assert.ok(l.ADC2.jtriggers.every(j => l.ADC1.convs.some(c => c[4] && c[2] === j)), 'ADC2\'s injected sequence stops ADC1\'s regular group too');
  assert.ok(l.ADC2.jtriggers.every(j => !l.ADC1.jconvs.some(c => c[0] === j)), 'but ADC1 converts no injected rank then');
});

test('DAC lane: a triangle counter steps once per TRGO, up to the amplitude and back', () => {
  const e = fresh('CH32H417');
  e.setSetting('DAC', 'Channel 1', 'Output on pin');
  e.setChannelParam('DAC', 1, 'trigger', 'TIM6 TRGO');
  e.setChannelParam('DAC', 1, 'wave', 'Triangle');
  e.setChannelParam('DAC', 1, 'lfsr_mask', 'Bits 1:0 / amplitude 3');
  const lane = W => e.timerTimeline(W).dacs.find(a => a.pid === 'DAC ch1');
  assert.equal(lane(1e-3).note, 'TIM6 is not enabled');
  e.timerEnable('TIM6');
  e.setParam('TIM6', 'trgo', 'Update');
  const T = 1 / e.timerFrequency('TIM6').updateHzExact;
  const a = lane(8.5 * T);
  assert.deepEqual(a.steps.map(s => s[1]), [1, 2, 3, 2, 1, 0, 1, 2], 'one wave is 2 x amplitude triggers');
  assert.ok(Math.abs(a.waveHz * 6 * T - 1) < 1e-9);
  e.setChannelParam('DAC', 1, 'trigger', 'Software');
  assert.equal(e.timerTimeline(T).dacs.length, 0, 'a software trigger has no lane');
});

test('DMA lane: a transfer per conversion; Buffer length gives HT and TC, and Normal mode stops at TC', () => {
  const e = fresh('CH32H417');
  for (const c of ['IN0', 'IN1']) e.toggleSetting('ADC1', 'Channels', c, true);
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.timerEnable('TIM3');
  e.setParam('TIM3', 'trgo', 'Update');
  const id = e.addDmaRequest('ADC1');
  const T = 1 / e.timerFrequency('TIM3').updateHzExact;
  const tl = () => e.timerTimeline(10.5 * T);
  let d = tl().dmas[0];
  assert.deepEqual(d.xfers, tl().adcs[0].convs.map(c => c[2]), 'one transfer at the end of each of 10 x 2 conversions');
  assert.deepEqual([d.xfers.length, d.ht.length, d.tc.length], [20, 0, 0], 'no Buffer length, no HT/TC');
  assert.ok(Math.abs(d.rate * T - 2) < 1e-9, 'two channels per trigger');
  e.setDmaParam(id, 'count', 8);
  e.setDmaParam(id, 'mode', 'Circular');
  d = tl().dmas[0];
  assert.deepEqual([d.ht, d.tc], [[3, 11, 19].map(i => d.xfers[i]), [7, 15].map(i => d.xfers[i])]);
  e.setDmaParam(id, 'mode', 'Normal');
  d = tl().dmas[0];
  assert.deepEqual([d.xfers.length, d.stop, d.after], [8, d.xfers[7], 12], 'the channel stops; 12 results are not moved');
});

test('IRQ lane: EOC, JEOC and DMA HT/TC on their vectors; the ISR time gives runs, load and lost requests', () => {
  const e = fresh('CH32H417');
  for (const c of ['IN0', 'IN1']) e.toggleSetting('ADC1', 'Channels', c, true);
  e.toggleSetting('ADC2', 'Channels', 'IN0', true);
  e.timerEnable('TIM3');
  e.setParam('TIM3', 'trgo', 'Update');
  for (const p of ['ADC1', 'ADC2']) { e.setParam(p, 'trig', 'TIM3 TRGO'); e.setParam(p, 'eocie', 'Yes'); }
  const T = 1 / e.timerFrequency('TIM3').updateHzExact, W = 10.5 * T;
  const irq = name => e.timerTimeline(W).irqs.find(q => q.name === name);
  assert.deepEqual(e.timerTimeline(W).irqs, [], 'a vector that is off has no lane');
  e.setNvicVector('ADC1_2', { enabled: true });
  let q = irq('ADC1_2');
  assert.deepEqual([q.src, q.events.length, q.isr, q.runs.length], [['ADC1 EOC', 'ADC2 EOC'], 20, null, 0], 'one shared vector; requests only until the ISR time is set');
  e.setNvicVector('ADC1_2', { isr_us: 0.1 * T * 1e6 });
  q = irq('ADC1_2');
  assert.deepEqual([q.runs.length, q.lost.length], [20, 0]);
  assert.equal(q.runs[1][0], q.runs[0][1], 'ADC1 EOC arrives while the ADC2 run is on, so it runs right after');
  assert.ok(Math.abs(q.load - 20 * 0.1 * T / W) < 1e-9);
  e.setNvicVector('ADC1_2', { isr_us: 2.5 * T * 1e6 });
  q = irq('ADC1_2');
  assert.ok(q.lost.length > 0 && q.load > 0.9, 'a handler longer than the trigger period loses requests');
  assert.ok(q.lost.every(([t]) => q.runs.some(([a, b]) => a <= t && t < b)), 'only a request during a run is lost');
  assert.ok(q.runs.every((r, i) => !i || r[0] >= q.runs[i - 1][1]), 'runs never overlap');
  assert.throws(() => e.setNvicVector('ADC1_2', { isr_us: -1 }), /must be a positive number/);
  const obj = e.projectObject();
  assert.equal(obj.nvic.vectors.ADC1_2.isr_us, 2.5 * T * 1e6, 'the ISR time is saved');
  e.projectApply(e.projectSerialize());
  assert.equal(e.nvicVectors().find(v => v.name === 'ADC1_2').isr_us, 2.5 * T * 1e6, 'and loaded back');
  e.setNvicVector('ADC1_2', { isr_us: null });

  e.toggleSetting('ADC1', 'Injected channels', 'IN2', true);
  e.setParam('ADC1', 'jauto', true);
  e.setParam('ADC1', 'jeocie', 'Yes');
  const a = e.timerTimeline(W).adcs.find(x => x.pid === 'ADC1');
  assert.deepEqual(a.jends, a.jconvs.map(c => c[2]), 'JEOC after each injected sequence');
  assert.ok(irq('ADC1_2').src.includes('ADC1 JEOC'));

  const id = e.addDmaRequest('ADC1');
  e.setDmaParam(id, 'count', 8);
  e.setDmaParam(id, 'mode', 'Circular');
  const ch = e.dmaRequests()[0].channel, v = e.dmaVector(ch);
  assert.equal(e.dmaVector('9').name, 'DMA2_Channel1', 'global mux channel 9 is DMA2 channel 1');
  const dmaIt = re => { e.compute(); return e.E.resourceIssues.filter(i => i.kind === 'dma' && re.test(i.text)); };
  e.setNvicVector(v.name, { enabled: true });
  assert.equal(irq(v.name), undefined, 'no TCIE/HTIE: the vector has no source');
  const [none] = dmaIt(/enables no channel interrupt/);
  e.applyFix(none.fix);
  assert.equal(e.dmaParamValue(id, 'tcie'), true, 'the fix turns TCIE on');
  e.setDmaParam(id, 'htie', true);
  q = irq(v.name);
  const d = e.timerTimeline(W).dmas[0];
  assert.deepEqual([q.src, q.events.length], [['ADC1 HT', 'ADC1 TC'], d.ht.length + d.tc.length]);
  e.setDmaParam(id, 'htie', false);
  assert.deepEqual(irq(v.name).src, ['ADC1 TC'], 'HT only with HTIE');
  assert.deepEqual(dmaIt(/./), []);
  e.setNvicVector(v.name, { enabled: false });
  const [off] = dmaIt(/enables TCIE but the .* vector is off/);
  e.applyFix(off.fix);
  assert.equal(e.nvicVectors().find(x => x.name === v.name).enabled, true, 'the fix turns the vector on');
});

test('DMA lane from a timer: TIMx_UP moves on each update, TIMx_CHn on each CCn match (or update with CCDS); CCR above ARR says why it is empty', () => {
  const e = fresh('CH32H417');
  e.timerEnable('TIM3');
  e.addDmaRequest('TIM3_UP');
  e.addDmaRequest('TIM3_CH2');
  e.setChannelParam('TIM3', 2, 'pulse', 1000);
  const f = e.timerFrequency('TIM3'), T = 1 / f.updateHzExact;
  let tl = e.timerTimeline(3.5 * T);
  const lane = req => tl.dmas.find(d => d.request === req), sim = tl.timers.find(t => t.pid === 'TIM3').sim;
  assert.deepEqual([lane('TIM3_UP').xfers, lane('TIM3_UP').rate], [sim.updates, f.updateHzExact], 'one transfer per update event');
  assert.deepEqual([lane('TIM3_CH2').xfers, lane('TIM3_CH2').rate], [sim.ccAt(2), f.hzExact], 'one transfer per CC2 match');
  assert.equal(lane('TIM3_CH2').xfers.length, 4, 'CC2 at 1000 ticks into each of 4 periods');
  e.setChannelParam('TIM3', 2, 'pulse', f.period + 1);
  tl = e.timerTimeline(3.5 * T);
  assert.deepEqual([lane('TIM3_CH2').xfers, lane('TIM3_CH2').note], [[], 'TIM3 CC2: CCR2 is above ARR, so CC2 never fires']);
  e.setParam('TIM3', 'ccds', 'Update event');
  tl = e.timerTimeline(3.5 * T);
  assert.deepEqual([lane('TIM3_CH2').xfers, lane('TIM3_CH2').rate], [sim.updates, f.updateHzExact], 'CCDS = 1: the CH2 request fires on update, CCR does not matter');
});

test('timer start: one end of a link started, or outputs started with MOE off, each warn', () => {
  const e = fresh('CH32H417');
  const timerIssues = () => { e.compute(); return e.E.resourceIssues.filter(i => i.kind === 'timer').map(i => i.text); };
  e.timerSetTrigger('TIM3', 'ITR1 (TIM2 TRGO)');
  e.setParam('TIM3', 'smode', 'Reset');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  assert.deepEqual(timerIssues(), [], 'nothing started by the generated code: no warning');
  e.setParam('TIM2', 'start', 'Yes');
  assert.deepEqual(timerIssues(), ['TIM2 → TIM3: TIM2 starts after init but TIM3 does not, so TIM3 does not count until your code starts it']);
  e.setParam('TIM2', 'start', 'No');
  e.setParam('TIM3', 'start', 'Yes');
  assert.match(timerIssues()[0], /TIM3 starts after init but TIM2 does not, so no TRGO arrives/);
  e.setParam('TIM3', 'smode', 'Trigger');
  assert.deepEqual(timerIssues(), [], 'a Trigger slave waits for its master by design');

  e.setParam('TIM1', 'start', 'Yes');
  assert.deepEqual(timerIssues(), ['TIM1 starts after init with MOE off, so its output pins stay idle until your code calls TIM_CtrlPWMOutputs']);
  e.applyFix(e.E.resourceIssues.find(i => i.kind === 'timer').fix);
  assert.deepEqual([e.paramValue('TIM1', 'moe'), timerIssues()], ['Yes', []]);
  e.setParam('TIM1', 'moe', 'No');
  e.setSetting('TIM1', 'Channel1', 'Input Capture');
  assert.deepEqual(timerIssues(), [], 'an input needs no MOE');
});

test('timer start all: starts every timer, opens MOE only where there are outputs, one undo step', () => {
  const e = fresh('CH32H417');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  e.timerEnable('TIM8');
  e.timerSetTrigger('TIM3', 'ITR1 (TIM2 TRGO)');
  const state = () => ['TIM1', 'TIM8', 'TIM2', 'TIM3'].map(p => e.timerOverview().timers.find(t => t.pid === p)).map(t => [t.pid, t.start ?? '-', t.moe ?? '-'].join(' '));
  assert.ok(e.timerOverview().timers.some(e.timerStartPending));
  e.timerStartAll();
  assert.deepEqual(state(), ['TIM1 Yes Yes', 'TIM8 Yes No', 'TIM2 Yes -', 'TIM3 - -'], 'TIM8 has no outputs; TIM3 is a Trigger slave');
  assert.equal(e.timerOverview().timers.some(e.timerStartPending), false, 'nothing left: the button goes away');
  assert.equal(e.undoLabel(), 'Start all timers');
  e.undo();
  assert.deepEqual(state(), ['TIM1 No No', 'TIM8 No No', 'TIM2 No -', 'TIM3 - -']);
});

test('timer links: an L103 "TIM1_CC1" ADC trigger is a link as well', () => {
  const e = fresh('CH32L103');
  e.setSetting('ADC1', Object.keys(e.S.periph.ADC1.settings)[0], e.M.peripherals.ADC1.settings[0].choices[1].name);
  const t = e.timerDriveTargets('TIM1').find(x => x.value === 'TIM1_CC1');
  e.timerDrive('TIM1', t);
  assert.deepEqual(e.timerOverview().links.map(l => `${l.from}>${l.to}:${l.event}`), ['TIM1>ADC1:CC1']);
});

test('timer links: the smaller parts chain timers too, each from its own ITR table', () => {
  for (const [part, slave, ts, master] of [['CH32L103', 'TIM3', 'ITR3 (TIM4 TRGO)', 'TIM4'], ['CH32V003', 'TIM1', 'ITR1 (TIM2 TRGO)', 'TIM2'],
    ['CH32V006', 'TIM2', 'ITR0 (TIM1 TRGO)', 'TIM1'], ['CH32X035', 'TIM2', 'ITR0 (TIM1 TRGO)', 'TIM1']]) {
    const e = fresh(part);
    assert.ok(e.timerSwitchable().includes(slave), `${part}: ${slave} can be switched on without pins`);
    e.timerSetTrigger(slave, ts);
    assert.deepEqual([e.isEnabled(master), e.paramValue(master, 'trgo'), e.timerOverview().links.map(l => `${l.from}>${l.to}:${l.warn}`)],
      [true, 'Update', [`${master}>${slave}:`]], part);
  }
});

// ---------------------------------------------------------------- the shipped data
// These run against data/mcus/CH32V006.yaml itself, so a schema drift in the data
// file fails here instead of quietly emptying the Parameter Settings tab.

test('the shipped CH32V006 exposes its parameters through the engine', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  const withParams = Object.keys(e.M.peripherals).filter(pid => e.getParams(pid).length);
  assert.ok(withParams.length >= 5, `only ${withParams.length} peripherals expose params`);

  for (const pid of withParams) {
    for (const p of e.getParams(pid)) {
      assert.ok(p.key, `${pid}: a parameter with no key`);
      assert.ok(['int', 'number', 'enum', 'bool', 'text'].includes(p.type), `${pid}.${p.key}: odd type ${p.type}`);
      assert.notEqual(p.value, undefined, `${pid}.${p.key} has no value`);
      if (p.type === 'enum') {
        assert.ok(p.options && p.options.length, `${pid}.${p.key} is an enum with no options`);
        assert.ok(p.options.some(o => String(o.name) === String(p.value)),
          `${pid}.${p.key} defaults to "${p.value}", which is not one of its options`);
      }
      if (p.type === 'int' || p.type === 'number') {
        if (p.min !== undefined) assert.ok(p.value >= p.min, `${pid}.${p.key} default is below its own minimum`);
        if (p.max !== undefined) assert.ok(p.value <= p.max, `${pid}.${p.key} default is above its own maximum`);
      }
    }
  }
});

test('the shipped USART carries a baud rate the readout can use', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  assert.notEqual(e.paramValue('USART1', 'baud'), undefined, 'USART1 should have a baud parameter');
  const b = e.usartBaud('USART1');
  assert.ok(b, 'usartBaud should return a readout for the shipped part');
  assert.equal(b.clockMhz, 24);
  assert.ok(b.brr > 0);
  assert.ok(Math.abs(b.errorPct) < 1, `115200 on 24 MHz should be close, got ${b.errorPct}%`);
});

test('every shipped parameter survives a project round trip', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.setParam('USART1', 'baud', 9600);
  e.setParam('SPI1', 'prescaler', '64');
  const before = JSON.parse(JSON.stringify(Object.fromEntries(
    Object.keys(e.M.peripherals).map(pid => [pid, e.S.periph[pid].params]))));
  const yaml = e.projectSerialize();
  e.loadMcu('CH32V006');
  e.projectApply(yaml);
  const after = Object.fromEntries(Object.keys(e.M.peripherals).map(pid => [pid, e.S.periph[pid].params]));
  assert.deepEqual(after, before);
  assert.deepEqual(e.PROJECT.warnings, []);
});

// ---------------------------------------------------------------- direct API surface
// The pieces above exercise these through setParam/projectApply; these call them by
// name, so the coverage check can see them and a signature change breaks a test.

test('paramKey, paramDefaults and paramsObject are the identity and default helpers', () => {
  const e = withParams();
  assert.equal(e.paramKey({ key: 'baud', name: 'Baud rate' }), 'baud', 'an explicit key wins');
  assert.equal(e.paramKey({ name: 'Baud rate' }), 'Baud rate', 'otherwise the display name is the identity');
  assert.deepEqual(e.paramDefaults(e.M.peripherals.TIM1), { prescaler: 0, period: 999 });
  assert.deepEqual(e.paramDefaults({}), {}, 'a peripheral with no params has no defaults');

  e.setParam('TIM1', 'period', 42);
  assert.deepEqual(e.paramsObject('TIM1'), { prescaler: 0, period: 42 });
});

test('validateParam is the single gate every value passes', () => {
  const e = withParams();
  const [baud, parity, invert] = e.paramDefs('USART1');
  assert.equal(e.validateParam(baud, '9600'), 9600);
  assert.equal(e.validateParam(parity, 'Even'), 'Even');
  assert.equal(e.validateParam(invert, 'yes'), true);
  assert.throws(() => e.validateParam(baud, 1), /below the minimum/);
  assert.throws(() => e.validateParam(invert, 'maybe'), /expected true or false/);
});

test('paramApplies answers the dependency question on its own', () => {
  const e = withParams();
  const baud = e.paramDefs('USART1').find(d => d.key === 'baud');
  assert.equal(e.paramApplies('USART1', baud), false, 'USART1 is disabled out of reset');
  e.setSetting('USART1', 'Mode', 'Asynchronous');
  assert.equal(e.paramApplies('USART1', baud), true);
});

// A `when:` is a lookup keyed by a setting's NAME with one of its CHOICES as the value,
// and both halves are free text the data author types. `paramApplies()` deliberately
// treats an unresolvable dependency as applicable, so a typo cannot hide a field - which
// leaves the typo silent in the other direction: the field appears when it must not, or
// never appears at all. `depProblems()` is the check with no failure mode of its own, and
// it is fed through the real file so the parse and the check are tested together.
const WHEN = when => `
mcu:
  name: CH32V006-WHEN
  inherits: CH32V006
peripherals:
  USART1:
    params:
      - { key: baud, name: Baud rate, type: int, default: 115200, when: ${when} }
`;
const withWhen = when => {
  const e = fresh();
  e.registerMcuFile(WHEN(when));
  e.loadMcu('CH32V006-WHEN');
  e.compute();
  return e;
};
const probsOf = e => e.depProblems('USART1', e.paramDefs('USART1')[0]);

test('depProblems is silent for a when: that resolves', () => {
  assert.deepEqual(probsOf(withWhen('{ Mode: Asynchronous }')), []);
  // and for the parameter form, which is spelled with depends_on rather than when
  const e = withWhen('{ Mode: Asynchronous }');
  const d = e.paramDefs('USART1')[0];
  assert.deepEqual(e.depProblems('USART1', { ...d, when: undefined, deps: [{ kind: 'param', name: 'baud', op: 'equals', value: 115200 }] }), []);
});

test('depProblems names a when: that points at a setting that does not exist', () => {
  // This is the one that emits a struct the user's choices do not ask for: the gate
  // never closes, so the field is always applicable.
  const [p] = probsOf(withWhen('{ Modee: Asynchronous }'));
  assert.match(p, /Modee/);
  assert.match(p, /neither a setting nor a parameter/);
});

test('depProblems names a when: whose value is not one of the choices', () => {
  // This is the one that emits nothing when something was required.
  const [p] = probsOf(withWhen('{ Mode: Asynchrnous }'));
  assert.match(p, /Asynchrnous/);
  assert.match(p, /not one of its choices/);
  assert.match(p, /Asynchronous/, 'and it lists the choices that do exist');
});

// The prose-shaped `when: { setting: X, is: Y }` reads correctly and is not the schema.
// It shipped once, so it is pinned: both keys are reported, by name.
test('depProblems catches a when: written as prose', () => {
  const found = probsOf(withWhen('{ setting: Mode, is: Asynchronous }'));
  assert.equal(found.length, 2);
  assert.ok(found.some(p => /"setting"/.test(p)));
  assert.ok(found.some(p => /"is"/.test(p)));
});

// A `when:` key that names a parameter looks like it gates the field and does not: the
// lookup is against the settings store, so the field is applicable for ever. The two
// repairs differ, so the message has to say which case it is.
test('depProblems points a parameter-shaped when: at depends_on', () => {
  const [p] = probsOf(withWhen('{ baud: 115200 }'));
  assert.match(p, /"baud"/);
  assert.match(p, /is a parameter of USART1, not a setting/);
  assert.match(p, /depends_on: \{ param: baud \}/);
});

test('depProblems does not guess at an equality against something unenumerated', () => {
  // A numeric parameter has no list of choices to be a member of, so a value that is
  // out of range is a job for validateParam, not for this check.
  const e = withWhen('{ Mode: Asynchronous }');
  const d = e.paramDefs('USART1')[0];
  const dep = { kind: 'param', name: 'baud', op: 'equals', value: 999999 };
  assert.deepEqual(e.depProblems('USART1', { ...d, when: undefined, deps: [dep] }), []);
});

// ---- `const:` — a member fixed by WHICH INSTANCE this is ------------------------
// OPA and CMP begin their init struct with a `*_NUM` and the SDK branches on it
// (`ch32x035_opa.c:117`), so a struct that leaves it unset configures whichever instance
// the uninitialised field happens to name. It cannot be an editable choice - offering
// OPA1 a choice of "OPA2" offers a choice the silicon lacks - and it cannot be
// `readonly:`, which codegen filters out of the init plan ENTIRELY, dropping the member
// instead of filling it.
const CONST_PARAM = `
mcu:
  name: CH32V006-CONST
  inherits: CH32V006
peripherals:
  USART1:
    params:
      - { key: num, name: Which one, const: USART1, struct: USART_InitTypeDef, sdk_field: USART_NUM }
      - { key: baud, name: Baud rate, type: int, default: 115200, min: 110, max: 4500000 }
`;
const withConst = () => {
  const e = fresh();
  e.registerMcuFile(CONST_PARAM);
  e.loadMcu('CH32V006-CONST');
  e.compute();
  return e;
};

test('a const: member has a value without ever entering the store', () => {
  const e = withConst();
  assert.equal(e.paramValue('USART1', 'num'), 'USART1', 'the value is the literal in the file');
  assert.deepEqual(e.S.periph.USART1.params, { baud: 115200 },
    'and nothing is stored for it - only the two keys a user can change');
  assert.equal('num' in e.S.periph.USART1.params, false);
});

test('a const: member is never drawn as a control', () => {
  const e = withConst();
  const shown = e.getParams('USART1').map(p => p.key);
  assert.deepEqual(shown, ['baud'], 'the list the UI renders has no const member in it');
  // but it is still a parameter as far as the definition list is concerned, because
  // codegen reads the same list to decide what the struct contains
  assert.deepEqual(e.paramDefs('USART1').map(p => p.key), ['num', 'baud']);
});

test('isConstParam() is exactly what tells a const: member from an ordinary one', () => {
  // getParams()'s own const-exclusion (above) and its later const:+sdk_manual: carve-out
  // both read this function; nothing calls it directly by name, so a regression either
  // caller happened to route around would have nothing here to catch it
  // (tests/features.test.js's export-coverage sweep, main 2026-09-14).
  const e = withConst();
  const [num, baud] = e.paramDefs('USART1');
  assert.equal(e.isConstParam(num), true, 'num carries const: USART1');
  assert.equal(e.isConstParam(baud), false, 'baud is an ordinary editable parameter');
  assert.equal(e.isConstParam(undefined), false, 'no definition at all is never mistaken for a const one');
  assert.equal(e.isConstParam({ const: false }), true, "const: false is still a const - util.js's own definition checks presence (const !== undefined), not truthiness");
});

test('a const: member cannot be set, by a control or by a file', () => {
  const e = withConst();
  assert.throws(() => e.setParam('USART1', 'num', 'USART2'), /fixed at USART1 by the MCU file/);
  assert.equal(e.paramValue('USART1', 'num'), 'USART1', 'and the refusal did not change it');
  const dropped = e.applyParams('USART1', { num: 'USART2', baud: 9600 });
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /fixed at USART1 by the MCU file, not settable/);
  assert.equal(e.paramValue('USART1', 'baud'), 9600, 'the settable one beside it still applied');
});

// ---- sdk_manual: + const: - main's render check on CH32H417 USBFS/USBHS/USBSS/USBPD --
// `getParams()`'s const-exclusion was written for a struct-field literal (OPA_NUM: a
// register value codegen writes, the UI has nothing useful to draw). USBHS/USBSS/USBPD's
// "Device bring-up" is a DIFFERENT use of `const:`: no `struct:`, no `sdk_field:` - the
// const string IS the row's fixed display value for a pure `sdk_manual:` note, and the
// old filter dropped it from the Parameter Settings tab entirely, which is why three
// peripherals' tab read as if they had nothing to configure while their generated C
// carried load-bearing bring-up instructions. USBFS's own two params are the OTHER
// shape - `sdk_manual:` with no `const:` at all, a real editable choice whose value the
// generator cannot itself apply - and both shapes need to keep working.
const MANUAL_PARAM = `
mcu:
  name: CH32V006-SDK-MANUAL
  inherits: CH32V006
peripherals:
  USART1:
    params:
      - key: bringup
        name: Device bring-up
        const: "fixed register sequence, see sdk_note"
        sdk_manual: true
        sdk_note: "USART_Cmd(USART1, ENABLE) [driver.c:42]"
      - key: lowspeed
        name: Low speed mode
        sdk_manual: true
        type: bool
        default: false
        sdk_note: "R8_USB_CTRL.LOW_SPEED (0x40) [usb.h:1006]"
`;
const withManual = () => {
  const e = fresh();
  e.registerMcuFile(MANUAL_PARAM);
  e.loadMcu('CH32V006-SDK-MANUAL');
  e.compute();
  return e;
};

test('a const: + sdk_manual: row is drawn, read-only, at its const value - not silently dropped', () => {
  const e = withManual();
  const rows = e.getParams('USART1');
  const bringup = rows.find(r => r.key === 'bringup');
  assert.ok(bringup, 'the const row must still reach the UI - this is the exact bug main found');
  assert.equal(bringup.readonly, true, 'a const value is not a user choice, even under sdk_manual:');
  assert.equal(bringup.value, 'fixed register sequence, see sdk_note', 'its value is the const literal, not undefined');
  assert.equal(bringup.sdk_manual, true);
  assert.equal(bringup.sdk_note, 'USART_Cmd(USART1, ENABLE) [driver.c:42]',
    'sdk_note must reach the row the UI renders, not only the one codegen reads');
});

test('a plain sdk_manual: row (no const:) stays editable - the OTHER shape, USBFS\'s own', () => {
  const e = withManual();
  const lowspeed = e.getParams('USART1').find(r => r.key === 'lowspeed');
  assert.ok(lowspeed);
  assert.equal(lowspeed.readonly, false, 'a real per-project choice, not fixed by the silicon');
  assert.equal(lowspeed.value, false, 'the ordinary default, not a const literal');
});

test('a const: member with no sdk_manual: is still excluded - the fix is additive, not a wider door', () => {
  const e = withConst();
  assert.deepEqual(e.getParams('USART1').map(p => p.key), ['baud'],
    'OPA_NUM-style const still has nothing useful to draw and is still hidden');
});

test('manualNoteText is the one function codegen and the UI both call - no room for two wordings', () => {
  const e = withManual();
  const bringup = e.paramDefs('USART1').find(d => d.key === 'bringup');
  assert.equal(e.manualNoteText('sdk_manual', bringup),
    'set by firmware: USART_Cmd(USART1, ENABLE) [driver.c:42]');
  assert.equal(e.manualNoteText('sdk_none', bringup),
    'the SDK exposes nothing for it: USART_Cmd(USART1, ENABLE) [driver.c:42]');
  assert.equal(e.manualNoteText('sdk_manual', { sdk_note: '' }), 'set by firmware',
    'no sdk_note: still a real, if shorter, note - never an empty string');
});

// The predicate lives in util.js precisely because `initState()` (model.js) and
// `paramDefaults()` (params.js) both need it and params.js imports model.js, so
// model.js cannot import it back. This is the assertion that keeps the two honest: the
// store `initState()` builds must have exactly the keys `paramDefaults()` returns.
//
// It runs over the REAL files first, and that loop is vacuous until DATA writes its
// first `const:` member - measured, not assumed: removing the guard from initState() left
// this test green while the store grew a `num: undefined`. The synthetic part at the end
// is what makes the test able to fail, and it is what a real part will exercise later.
test('the two places that seed the parameter store agree about const: members', () => {
  const check = (label, e) => {
    for (const pid of Object.keys(e.M.peripherals)) {
      assert.deepEqual(Object.keys(e.S.periph[pid].params).sort(),
        Object.keys(e.paramDefaults(e.M.peripherals[pid])).sort(),
        `${label} ${pid}: initState() and paramDefaults() disagreed`);
    }
  };
  for (const name of mcuNames()) check(name, fresh(name));
  const synthetic = fresh();
  synthetic.registerMcuFile(CONST_PARAM);
  synthetic.loadMcu('CH32V006-CONST');
  check('the synthetic const: part', synthetic);
  // and the synthetic part really does carry one, or the line above is the same kind of
  // green tick as the real-file loop
  assert.equal(synthetic.paramDefs('USART1').some(d => d.const !== undefined), true,
    'setup: the synthetic part has a const: member for the two to disagree about');
});

test('paramRegisterValue hands codegen the encoding behind the choice', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  const sample = e.getParams('ADC1').find(p => p.type === 'enum');
  assert.ok(sample, 'ADC1 should have an enum parameter');
  const encoded = e.paramRegisterValue('ADC1', sample.key);
  assert.notEqual(encoded, undefined);
  // plain-string options encode as themselves; { name, value } options give the number
  const opt = sample.options.find(o => String(o.name) === String(sample.value));
  assert.equal(String(encoded), String(opt.value));
});

test('applyParams reports rather than throws when a stored value no longer fits', () => {
  const e = withParams();
  const dropped = e.applyParams('USART1', { baud: 19200, parity: 'Mark', ghost: 1 });
  assert.equal(e.paramValue('USART1', 'baud'), 19200);
  assert.equal(dropped.length, 2);
  assert.deepEqual(e.applyParams('USART1', null), [], 'nothing to apply is not an error');
});

// ---------------------------------------------------------------- comparisons
// AGENT-1, 11:20Z: I2C fast-mode duty only matters above 100 kHz, which equality
// cannot express.

const COMPARE = `
mcu: { name: CH32V006-CMP, inherits: CH32V006 }
peripherals:
  I2C1:
    params:
      - { key: speed, name: Clock speed, type: int, default: 100000, min: 1000, max: 400000 }
      - key: duty
        name: Fast-mode duty
        type: enum
        default: "2:1"
        options: ["2:1", "16:9"]
        depends_on: { param: speed, gt: 100000 }
      - key: slow
        name: Only below 50 kHz
        type: bool
        default: false
        depends_on: { param: speed, lt: 50000 }
      - key: listed
        name: Only at a listed speed
        type: bool
        default: false
        depends_on: { param: speed, in: [100000, 400000] }
      - key: notstandard
        name: Not at 100 kHz
        type: bool
        default: false
        depends_on: { param: speed, ne: 100000 }
`;

const compare = () => {
  const e = fresh();
  e.registerMcuFile(COMPARE);
  e.loadMcu('CH32V006-CMP');
  return e;
};
const applies = (e, key) => e.getParams('I2C1').find(p => p.key === key).applicable;

test('a dependency can compare numerically, not just match', () => {
  const e = compare();
  assert.equal(applies(e, 'duty'), false, '100 kHz is not ABOVE 100 kHz');
  e.setParam('I2C1', 'speed', 100001);
  assert.equal(applies(e, 'duty'), true);
  e.setParam('I2C1', 'speed', 400000);
  assert.equal(applies(e, 'duty'), true);
});

test('lt, ne and in all work the same way', () => {
  const e = compare();
  assert.equal(applies(e, 'slow'), false);
  assert.equal(applies(e, 'listed'), true, '100000 is in the list');
  assert.equal(applies(e, 'notstandard'), false, 'it is exactly 100 kHz');

  e.setParam('I2C1', 'speed', 40000);
  assert.equal(applies(e, 'slow'), true);
  assert.equal(applies(e, 'listed'), false);
  assert.equal(applies(e, 'notstandard'), true);
});

test('equality stays the default, so files written before this keep their meaning', () => {
  const e = withParams();
  e.setSetting('USART1', 'Mode', 'Asynchronous');
  const baud = e.paramDefs('USART1').find(d => d.key === 'baud');
  assert.deepEqual(baud.deps, [{ kind: 'setting', name: 'Mode', op: 'equals', value: 'Asynchronous' }]);
  assert.equal(e.paramApplies('USART1', baud), true);
});

// =============================================================================
//  Per-channel parameters — TIM_OCInitTypeDef is filled once per CHANNEL
// =============================================================================

test('a peripheral with channel_params exposes its definitions like any other params', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  const defs = e.channelParamDefs('TIM1');
  assert.ok(defs.length, 'TIM1 has a per-channel struct');
  assert.deepEqual(e.channelNumbers('TIM1'), [1, 2, 3, 4]);
  assert.ok(defs.every(d => d.key && d.name), 'the same normalised shape as params:');
  const oc = defs.find(d => d.key === 'ocmode');
  assert.ok(oc && oc.options.some(o => o.sdk === 'TIM_OCMode_PWM1'), 'options carry their sdk macro');
  // TIM2 has six members, TIM1 eight: the Idle-state members are TIM1-only in the header
  assert.ok(e.channelParamDefs('TIM1').length > e.channelParamDefs('TIM2').length,
    'a member the peripheral does not have is absent, not offered');
  assert.deepEqual(e.channelParamDefs('USART1'), [], 'a peripheral without the block has none');
});

test('per-channel values are stored per channel, validated and undoable', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  e.setChannelParam('TIM1', 1, 'pulse', 1000);
  e.setChannelParam('TIM1', 2, 'pulse', 2000);
  assert.equal(e.channelParamValue('TIM1', 1, 'pulse'), 1000);
  assert.equal(e.channelParamValue('TIM1', 2, 'pulse'), 2000, 'channels do not share a value');
  assert.equal(e.channelParamValue('TIM1', 3, 'pulse'), 0, 'and an untouched one is the default');

  e.setChannelParam('TIM1', 1, 'ocmode', 'PWM mode 2');
  assert.equal(e.channelParamRegisterValue('TIM1', 1, 'ocmode'), 7, 'TIMx_CHCTLRn OCxM');
  e.undo();
  assert.equal(e.channelParamValue('TIM1', 1, 'ocmode'), 'PWM mode 1', 'one undo step');
});

test('a channel or a parameter the part does not have is refused by name', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  assert.throws(() => e.setChannelParam('TIM1', 5, 'pulse', 1), /has no channel 5 \(it has 1, 2, 3, 4\)/);
  assert.throws(() => e.setChannelParam('TIM1', 1, 'nope', 1), /channel 1 has no parameter "nope"/);
  assert.throws(() => e.setChannelParam('TIM1', 1, 'pulse', 70000), /above the maximum 65535/);
  assert.throws(() => e.setChannelParam('USART1', 1, 'pulse', 1), /USART1 has no per-channel parameters/);
  assert.throws(() => e.setChannelParam('NOPE1', 1, 'pulse', 1), /No such peripheral: NOPE1/);
  assert.equal(e.channelParamValue('TIM1', 1, 'pulse'), 0, 'no rejected write stuck');
});

test('per-channel values round-trip through .wchproj', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  e.setChannelParam('TIM1', 1, 'pulse', 1234);
  e.setChannelParam('TIM1', 1, 'ocmode', 'Toggle');
  e.setChannelParam('TIM1', 3, 'pulse', 99);
  const text = e.projectSerialize();
  assert.match(text, /channel_params:/);

  e.loadMcu(e.MCU_FILES.CH32V006);
  assert.equal(e.channelParamValue('TIM1', 1, 'pulse'), 0, 'setup: wiped');
  e.projectApply(text);
  assert.deepEqual(e.PROJECT.warnings, []);
  assert.equal(e.channelParamValue('TIM1', 1, 'pulse'), 1234);
  assert.equal(e.channelParamValue('TIM1', 1, 'ocmode'), 'Toggle');
  assert.equal(e.channelParamValue('TIM1', 3, 'pulse'), 99);
});

test('a saved channel value the part no longer has is dropped and reported', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.setChannelParam('TIM1', 1, 'pulse', 5);
  const text = e.projectSerialize().replace('pulse: 5', 'pulse: 5\n        gone_key: 7');
  e.projectApply(text);
  assert.equal(e.channelParamValue('TIM1', 1, 'pulse'), 5, 'what still exists still applies');
  assert.ok(e.PROJECT.warnings.some(w => /gone_key/.test(w)),
    'and the rest is said out loud: ' + JSON.stringify(e.PROJECT.warnings));
});

test('the channels a peripheral actually has configured, or why that is not knowable', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  e.compute();
  const { channels } = e.activeChannels('TIM1');
  const plan = e.activeInstances('TIM1');
  if (plan.note) {
    // The data still names no setting for any channel (E2 on TASKS.md). The only other
    // way to link channel 1 to the setting called "Channel1" is to read the display name
    // and take the digit, which is deriving structure from a label. It is a NOTE and not
    // a `missing`, because before the per-instance emitter existed the generated C said
    // nothing at all about this struct - see activeInstances() for the whole argument.
    assert.deepEqual(channels, []);
    assert.equal(plan.missing, null, 'a wholly undescribed block is a note, not a TODO');
    assert.match(plan.note, /names no setting for any channel/);
    assert.match(plan.note, /TASKS\.md E2/, 'and it names where the gap is tracked');
  } else {
    assert.ok(channels.includes(1), 'the map landed, so channel 1 is live');
  }
  assert.deepEqual(e.activeChannels('USART1'), { channels: [], missing: null },
    'a peripheral with no per-channel struct has nothing to say either way');
});

// The shape proposed to AGENT-1 on the board at 16:44Z, proved before they commit to it.
const TIM_WITH_CHANNELS = `
mcu:
  name: CH32V006-TIMCHAN
  inherits: CH32V006
  remove: [codegen.mode_bindings.TIM1]
peripherals:
  TIM1:
    channel_params:
      struct: TIM_OCInitTypeDef
      applies_per: channel
      sdk_calls: { 1: TIM_OC1Init, 2: TIM_OC2Init, 3: TIM_OC3Init, 4: TIM_OC4Init }
      channels:
        1: { setting: Channel1, output_choices: [PWM Generation CH1, PWM Generation CH1 CH1N] }
        2: { setting: Channel2, output_choices: [PWM Generation CH2] }
        3: { setting: Channel3, output_choices: [PWM Generation CH3] }
        4: { setting: Channel4, output_choices: [PWM Generation CH4] }
      params:
        - key: ocmode
          name: Output compare mode
          sdk_field: TIM_OCMode
          type: enum
          default: PWM mode 1
          options:
            - { name: PWM mode 1, value: 6, sdk: TIM_OCMode_PWM1 }
            - { name: Toggle,     value: 3, sdk: TIM_OCMode_Toggle }
`;

test('with a channels: map, only the configured output-compare channels are live', () => {
  const e = fresh();
  e.registerMcuFile(TIM_WITH_CHANNELS);
  e.loadMcu('CH32V006-TIMCHAN');
  e.setPackage('TSSOP20');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  e.setSetting('TIM1', 'Channel3', 'PWM Generation CH3');
  e.compute();
  assert.deepEqual(e.activeChannels('TIM1'), { channels: [1, 3], missing: null });
});

test('input capture is not an output compare, so its channel is not live', () => {
  const e = fresh();
  e.registerMcuFile(TIM_WITH_CHANNELS);
  e.loadMcu('CH32V006-TIMCHAN');
  e.setPackage('TSSOP20');
  e.setSetting('TIM1', 'Channel1', 'Input Capture');
  e.compute();
  assert.deepEqual(e.activeChannels('TIM1').channels, [],
    'Input Capture fills TIM_ICInitTypeDef, a different struct, so treating it as an '
    + 'output compare would configure the wrong unit');
});

// A PWM choice outside channel_params emits no TIM_OCxInit and the Waveforms tab shows no
// channel for it - L103 TIM1-4 shipped like that.
// LPTIM is left out: it has no TIM_OCxInit. WCH-DUMMY32-C8 is a test-only part.
test('every TIMx PWM Generation choice on a real part is an output_choice of its timer', () => {
  const missing = [];
  for (const name of mcuNames().filter(n => !n.startsWith('WCH-DUMMY'))) {
    const e = fresh(name);
    for (const [pid, p] of Object.entries(e.M.peripherals)) {
      if (!/^TIM\d+$/.test(pid)) continue;
      const cp = Array.isArray(p.channel_params) ? p.channel_params[0] : p.channel_params;
      const listed = new Set(Object.values(cp?.channels || {}).flatMap(c => c.output_choices || []));
      for (const s of p.settings || []) for (const c of s.choices || []) {
        if (/^PWM Generation/.test(c.name) && !listed.has(c.name)) missing.push(`${name} ${pid} "${c.name}"`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('ADC: scan and channel count follow the ticked channels and cannot be set', () => {
  const e = fresh('CH32V003');
  const row = k => e.getParams('ADC1').find(r => r.key === k);
  e.toggleSetting('ADC1', 'Channels', e.M.peripherals.ADC1.settings.find(s => s.type === 'checkboxes').choices[0].name);
  assert.deepEqual([row('nbr').value, row('scan').value, row('scan').readonly], [1, false, true]);
  e.toggleSetting('ADC1', 'Channels', e.M.peripherals.ADC1.settings.find(s => s.type === 'checkboxes').choices[1].name);
  assert.deepEqual([row('nbr').value, row('scan').value], [2, true]);
  assert.throws(() => e.setParam('ADC1', 'nbr', 5), /follows from the ticked channels/);
  assert.match(e.applyParams('ADC1', { scan: false })[0], /follows from the ticked channels/);
  const c = e.cSource();
  assert.match(c, /ADC_NbrOfChannel = 2;/);
  assert.match(c, /ADC_ScanConvMode = ENABLE;/);
});

test('ADC bring-up: DMA, power, buffer-off calibration, TSVREFE, EXTTRIG, before timers start', () => {
  const e = fresh('CH32H417');
  e.setSetting('ADC1', 'Mode', 'Independent');
  e.toggleSetting('ADC1', 'Channels', 'IN3');
  e.toggleSetting('ADC1', 'Channels', 'IN16 (temperature sensor, internal)');
  e.setParam('ADC1', 'trig', 'TIM1 CC1');
  e.setParam('ADC1', 'buffer', 'Enabled');
  e.addDmaRequest('ADC1');
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  e.setParam('TIM1', 'start', 'Yes');
  const c = e.cSource();
  const at = s => { const i = c.indexOf(s); assert.ok(i >= 0, `missing ${s}`); return i; };
  const seq = ['ADC_DMACmd(ADC1, ENABLE)', 'ADC_Cmd(ADC1, ENABLE)', 'ADC_BufferCmd(ADC1, DISABLE)',
    'ADC_ResetCalibration(ADC1); while (ADC_GetResetCalibrationStatus(ADC1));',
    'ADC_StartCalibration(ADC1); while (ADC_GetCalibrationStatus(ADC1));',
    'ADC_BufferCmd(ADC1, ENABLE)', 'ADC_TempSensorVrefintCmd(ENABLE)', 'ADC_ExternalTrigConvCmd(ADC1, ENABLE)',
    'TIM_Cmd(TIM1, ENABLE)'].map(at);
  assert.deepEqual(seq, [...seq].sort((a, b) => a - b), 'in bring-up order');

  e.toggleSetting('ADC1', 'Channels', 'IN16 (temperature sensor, internal)');
  e.setParam('ADC1', 'trig', 'Software trigger (SWSTART)');
  e.setParam('ADC1', 'buffer', 'Disabled');
  const d = e.cSource();
  for (const s of ['ADC_BufferCmd', 'ADC_TempSensorVrefintCmd', 'ADC_ExternalTrigConvCmd']) assert.ok(!d.includes(s), `${s} only when needed`);
});

test('ADC warnings: no channel ticked, trigger pin vs trigger source', () => {
  const e = fresh('CH32V003');
  const adc = () => { e.compute(); return e.E.resourceIssues.filter(i => i.kind === 'adc').map(i => i.text); };
  const pinRow = e.M.peripherals.ADC1.settings.find(s => s.name === 'Regular group external trigger');
  e.setSetting('ADC1', pinRow.name, pinRow.choices[1].name);
  assert.deepEqual(adc(), ['ADC1 is on but no channel is ticked — rank 1 stays at IN0 and the sequence converts nothing you chose',
    'ADC1 routes an external trigger pin but its trigger is Software trigger (SWSTART) — the pin starts nothing']);
  e.applyFix(e.E.resourceIssues.find(i => /routes an external trigger pin/.test(i.text)).fix);
  assert.equal(e.S.periph.ADC1.settings[pinRow.name], 'Disable', 'the fix switches the unused pin row off');
  e.setSetting('ADC1', pinRow.name, pinRow.choices[1].name);
  e.toggleSetting('ADC1', 'Channels', e.M.peripherals.ADC1.settings.find(s => s.type === 'checkboxes').choices[0].name);
  e.setParam('ADC1', 'trig', 'External pin (Regular group external trigger row)');
  assert.deepEqual(adc(), []);
  e.setSetting('ADC1', pinRow.name, 'Disable');
  assert.match(adc()[0], /waits for the external trigger pin/);
});

test('ADC injected group: its own sequence, length first, sample time from the channel', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.toggleSetting('ADC1', 'Channels', 'IN0', true);
  for (const ch of ['IN3', 'IN5']) e.toggleSetting('ADC1', 'Injected channels', ch, true);
  e.setParam('ADC1', 'sample', '55.5 cycles');
  e.setChannelValue('ADC1', 'sample', 'IN5', '239.5 cycles');
  e.compute();
  const c = e.cSource();
  const calls = re => [...c.matchAll(re)].map(m => m[1]);
  assert.deepEqual(calls(/ADC_RegularChannelConfig\((.*?)\);/g), ['ADC1, ADC_Channel_0, 1, ADC_SampleTime_CyclesMode5'], 'injected channels stay out of the regular sequence');
  assert.deepEqual(calls(/ADC_InjectedChannelConfig\((.*?)\);/g), [
    'ADC1, ADC_Channel_3, 1, ADC_SampleTime_CyclesMode5',
    'ADC1, ADC_Channel_5, 2, ADC_SampleTime_CyclesMode7',
  ]);
  assert.ok(c.indexOf('ADC_InjectedSequencerLengthConfig(ADC1, 2);') < c.indexOf('ADC_InjectedChannelConfig('), 'JL is written before the channels that read it');
  assert.match(c, /ADC_NbrOfChannel = 1;/);
  assert.match(c, /ADC_ScanConvMode = ENABLE;/, 'two injected channels need SCAN too');
  assert.ok(c.includes('ADC_ExternalTrigInjectedConvConfig(ADC1, ADC_ExternalTrigInjecConv_None);'));
  assert.ok(c.includes('ADC_AutoInjectedConvCmd(ADC1, DISABLE);'));
  assert.ok(!c.includes('ADC_ExternalTrigInjectedConvCmd'), 'JSWSTART needs no JEXTTRIG');
  assert.deepEqual(e.projectObject().peripherals.ADC1.channel_values, { sample: { IN5: '239.5 cycles' } }, 'an injected-only override is saved');

  e.setParam('ADC1', 'jtrig', 'TIM1 CC4');
  e.compute();
  assert.ok(e.cSource().includes('ADC_ExternalTrigInjectedConvCmd(ADC1, ENABLE);'));
  assert.equal(e.adcTrigger('ADC1'), null, 'the injected trigger does not start the regular sequence');

  for (const ch of ['IN3', 'IN5']) e.toggleSetting('ADC1', 'Injected channels', ch, false);
  e.compute();
  assert.ok(!/Injected/.test(e.cSource()), 'no injected channel, no injected call - JEXTTRIG follows jtrig, which follows the group');
});

test('ADC injected group: switches the ADC on, reaches TSVREFE, TIM8 remap, warnings', () => {
  const h = fresh('CH32H417');
  h.toggleSetting('ADC1', 'Injected channels', 'IN16 (temperature sensor, internal)', true);
  assert.equal(h.S.periph.ADC1.settings.Mode, 'Independent', 'one injected channel is enough to turn the ADC on');
  h.setParam('ADC1', 'jtrig', 'TIM8 CC4');
  h.compute();
  const c = h.cSource();
  assert.ok(c.includes('ADC_TempSensorVrefintCmd(ENABLE);'), 'channels_any looks at both groups');
  assert.ok(c.includes('GPIO_PinRemapConfig(GPIO_Remap_ADC1_ETRGINJ, ENABLE);'));
  assert.ok(!h.E.resourceIssues.some(i => /no channel is ticked/.test(i.text)));

  const e = fresh('CH32V003');
  const adc = () => { e.compute(); return e.E.resourceIssues.filter(i => i.kind === 'adc').map(i => i.text); };
  const all = e.M.peripherals.ADC1.settings.find(s => s.name === 'Injected channels').choices.map(x => x.name);
  for (const ch of all.slice(0, 5)) e.toggleSetting('ADC1', 'Injected channels', ch, true);
  assert.match(adc().join('\n'), /5 injected channels ticked, but the injected sequence holds 4/);
  e.toggleSetting('ADC1', 'Injected channels', all[4], false);
  e.setParam('ADC1', 'jtrig', 'TIM1 CC4');
  e.setParam('ADC1', 'jauto', true);
  const ja = () => e.E.resourceIssues.find(i => /auto-injection/.test(i.text));
  adc();
  e.applyFix(ja().fix);
  assert.equal(e.paramValue('ADC1', 'jtrig'), 'Software trigger (JSWSTART)', 'the fix puts the injected trigger back to software');
  adc();
  assert.equal(ja(), undefined);
  const pinRow = e.M.peripherals.ADC1.settings.find(s => s.name === 'Injected group external trigger');
  e.setSetting('ADC1', pinRow.name, pinRow.choices[1].name);
  assert.match(adc().join('\n'), /routes an external injected trigger pin but its injected trigger is Software trigger \(JSWSTART\)/);
});

test('ADC JOFR / DISCEN / JDISCEN / EOCIE: codegen, RM exclusions, NVIC both ways', () => {
  const e = fresh('CH32V003');
  const all = e.M.peripherals.ADC1.settings.find(s => s.name === 'Injected channels').choices.map(x => x.name);
  for (const ch of all.slice(0, 2)) e.toggleSetting('ADC1', 'Injected channels', ch, true);
  e.compute();
  let c = e.cSource();
  assert.ok(!/DiscMode|ADC_ITConfig/.test(c), 'No is sdk_skip - an untouched ADC gets no extra calls');
  assert.ok(c.includes('ADC_SetInjectedOffset(ADC1, ADC_InjectedChannel_1, 0);') && c.includes('ADC_SetInjectedOffset(ADC1, ADC_InjectedChannel_2, 0);'), '$RANK inside the macro name');
  e.setChannelValue('ADC1', 'joffset', all[1], 100);
  e.setParam('ADC1', 'disc', 'Yes');
  e.setParam('ADC1', 'discnum', 3);
  e.setParam('ADC1', 'eocie', 'Yes');
  e.compute();
  c = e.cSource();
  for (const s of ['ADC_SetInjectedOffset(ADC1, ADC_InjectedChannel_2, 100);', 'ADC_DiscModeCmd(ADC1, ENABLE);',
    'ADC_DiscModeChannelCountConfig(ADC1, 3);', 'ADC_ITConfig(ADC1, ADC_IT_EOC, ENABLE);']) assert.ok(c.includes(s), s);
  assert.deepEqual(e.projectObject().peripherals.ADC1.channel_values.joffset, { [all[1]]: 100 }, 'the offset is saved per injected channel');

  const adc = () => { e.compute(); return e.E.resourceIssues.filter(i => i.kind === 'adc'); };
  const find = re => adc().find(i => re.test(i.text));
  e.applyFix(find(/vector is off in NVIC/).fix);
  assert.equal(e.nvicVectors().find(v => v.name === 'ADC').enabled, true, 'the fix switches the ADC vector on');
  assert.equal(find(/vector is off in NVIC/), undefined);
  e.setParam('ADC1', 'eocie', 'No');
  assert.ok(find(/interrupt is on but no ADC on it sets EOCIE, JEOCIE or AWDIE/), 'a vector nobody raises');
  e.setParam('ADC1', 'jeocie', 'Yes');
  assert.equal(find(/no ADC on it sets/), undefined, 'JEOCIE is enough');

  e.setParam('ADC1', 'jdisc', 'Yes');
  e.applyFix(find(/both DISCEN and JDISCEN/).fix);
  assert.equal(e.paramValue('ADC1', 'jdisc'), 'No');
  e.setParam('ADC1', 'jauto', true);
  e.applyFix(find(/JAUTO\) cannot run with discontinuous/).fix);
  assert.equal(e.paramValue('ADC1', 'disc'), 'No');
  assert.equal(find(/discontinuous|DISCEN/), undefined);

  const h = fresh('CH32H417');
  h.toggleSetting('ADC2', 'Channels', h.M.peripherals.ADC2.settings.find(s => s.name === 'Channels').choices[0].name, true);
  h.setParam('ADC2', 'eocie', 'Yes');
  h.compute();
  const w = h.E.resourceIssues.find(i => /ADC2 raises/.test(i.text));
  assert.ok(w && /ADC1_2 vector/.test(w.text), 'ADC2 shares the ADC1_2 vector');
});

test('family-specific ADC SDK options emit the right calls on H417, V003, V006, and L103', () => {
  const h = fresh('CH32H417');
  h.toggleSetting('ADC1', 'Channels', 'IN0', true);
  h.setParam('ADC1', 'low_power', 'Yes');
  h.setParam('ADC1', 'to_dfsdm', 'Yes');
  h.setParam('ADC1', 'sw_pre', 'Yes');
  h.setParam('ADC1', 'hd_cal', 'Yes');
  h.compute();
  for (const s of [
    'ADC_LowPowerModeCmd(ADC1, ENABLE);',
    'ADC_TO_DFSDM_Cmd(ADC1, ENABLE);',
    'ADC_SW_PRE_Cmd(ADC1, ENABLE);',
    'ADC_HD_CalibrationCmd(ADC1, ENABLE);',
  ]) assert.ok(h.cSource().includes(s), s);

  const v3 = fresh('CH32V003');
  v3.toggleSetting('ADC1', 'Channels', 'IN0', true);
  v3.setParam('ADC1', 'cal_vol', '75% VREF');
  v3.compute();
  assert.ok(v3.cSource().includes('ADC_Calibration_Vol(ADC1, ADC_CALVOL_75PERCENT);'));

  const v6 = fresh('CH32V006');
  v6.toggleSetting('ADC1', 'Channels', 'IN0', true);
  v6.setParam('ADC1', 'sample_mode', 'Up to 1 Msps');
  v6.setParam('ADC1', 'duty_delay', 'Yes');
  v6.compute();
  assert.ok(v6.cSource().includes('ADC_Sample_ModeConfig(ADC1, ADC_Sample_NoOver_1M_Mode);'));
  assert.ok(v6.cSource().includes('ADC_DutyDelayCmd(ADC1, ENABLE);'));

  const l1 = fresh('CH32L103');
  l1.toggleSetting('ADC1', 'Channels', 'IN0', true);
  l1.setParam('ADC1', 'sample_mode', 'Over 1 Msps');
  l1.setParam('ADC1', 'duty_delay', 'Yes');
  l1.setParam('ADC1', 'fifo', 'Yes');
  l1.compute();
  assert.ok(l1.cSource().includes('ADC_Sample_ModeConfig(ADC1, ADC_Sample_Over_1M_Mode);'));
  assert.ok(l1.cSource().includes('ADC_DutyDelayCmd(ADC1, ENABLE);'));
  assert.ok(l1.cSource().includes('ADC_FIFO_Cmd(ADC1, ENABLE);'));
});

test('Dual ADC modes 6/7/8 draw independent injected groups alongside coupled regular conversions', () => {
  const e = fresh('CH32H417');
  e.toggleSetting('ADC1', 'Channels', 'IN0', true);
  e.toggleSetting('ADC2', 'Channels', 'IN1', true);
  e.toggleSetting('ADC1', 'Injected channels', 'IN2', true);
  e.toggleSetting('ADC2', 'Injected channels', 'IN3', true);
  e.setSetting('ADC1', 'Mode', 'Dual (with the other ADC)');
  e.setParam('ADC1', 'mode_dual', 'Regular simultaneous');
  for (const t of ['TIM3', 'TIM4']) { e.timerEnable(t); e.setParam(t, 'trgo', 'Update'); e.setParam(t, 'prescaler', 0); }
  const seq = e.adcTiming('ADC1').sequenceUs * 1e-6, clk = e.timerFrequency('TIM3').clockMhz * 1e6;
  e.setParam('TIM3', 'period', Math.round(seq * 4 * clk));
  e.setParam('TIM4', 'period', Math.round(seq * 5 * clk));
  e.setParam('ADC1', 'trig', 'TIM3 TRGO');
  e.setParam('ADC1', 'jtrig', 'TIM4 TRGO');
  e.setParam('ADC2', 'jauto', true);
  const tl = e.timerTimeline(15 * seq);
  const a1 = tl.adcs.find(a => a.pid === 'ADC1'), a2 = tl.adcs.find(a => a.pid === 'ADC2');
  assert.equal(a1.jtrigger, 'TIM4 TRGO');
  assert.ok(a1.jconvs.length > 0 && a1.jconvs.every(c => c[3] === 'IN2'));
  assert.equal(a2.jtrigger, 'JAUTO');
  assert.ok(a2.jconvs.length > 0 && a2.jconvs.every(c => c[3] === 'IN3'));
});
