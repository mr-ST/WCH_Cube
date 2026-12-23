// clock.js — the clock tree maths (CH32V006: single HB domain, HSI 24 MHz, PLL x2).
import { test, assert, fresh, eng, read } from './_harness.js';

test('defaults come from the file: HSI 24 MHz straight through', () => {
  const e = fresh();
  const k = e.S.clock;
  assert.equal(k.sys, 'HSI');
  assert.equal(k.hse, 24);
  assert.equal(k.pllMul, 2);
  assert.deepEqual(k.pre, { HB: 1, ADC: 1 });
  const r = e.clockCalc();
  assert.equal(r.SYSCLK, 24);
  assert.equal(r.HCLK, 24);
  assert.equal(r.ADC, 24);
  assert.deepEqual(r.over, []);
});

test('the root prescaler is the one with no source (HB on V00x)', () => {
  const e = fresh();
  assert.equal(e.firstPre(e.M.clock), 'HB');
});

test('PLL x2 off HSI gives the full 48 MHz', () => {
  const e = fresh();
  e.S.clock.sys = 'PLLCLK';
  const r = e.clockCalc();
  assert.equal(r.pllIn, 24);
  assert.equal(r.PLLCLK, 48);
  assert.equal(r.SYSCLK, 48);
  assert.equal(r.HCLK, 48);
  assert.deepEqual(r.over, []);
});

test('PLL off HSE follows the crystal box', () => {
  const e = fresh();
  e.S.clock.pllIn = 1; e.S.clock.hse = 8; e.S.clock.sys = 'PLLCLK';
  const r = e.clockCalc();
  assert.equal(r.PLLCLK, 16);
  assert.equal(r.SYSCLK, 16);
});

test('SYSCLK over the datasheet maximum is flagged', () => {
  const e = fresh();
  e.S.clock.sys = 'HSE'; e.S.clock.hse = 25;          // legal crystal, legal SYSCLK
  assert.deepEqual(e.clockCalc().over, []);
  e.S.clock.pllIn = 1; e.S.clock.sys = 'PLLCLK';      // 25 x 2 = 50 MHz > 48
  const r = e.clockCalc();
  assert.equal(r.SYSCLK, 50);
  assert.ok(r.over.includes('SYSCLK'));
});

test('a crystal outside the HSE range is flagged', () => {
  const e = fresh();
  // read the limits from the file: the DS range is data, and it has been corrected once
  const { min_mhz, max_mhz } = e.M.clock.sources.HSE;
  e.S.clock.hse = max_mhz + 1;
  assert.ok(e.clockCalc().over.includes('HSE'), `${max_mhz + 1} MHz is above the ${max_mhz} MHz ceiling`);
  e.S.clock.hse = min_mhz - 1;
  assert.ok(e.clockCalc().over.includes('HSE'));
  e.S.clock.hse = min_mhz;
  assert.equal(e.clockCalc().over.includes('HSE'), false);
  e.S.clock.hse = max_mhz;
  assert.equal(e.clockCalc().over.includes('HSE'), false);
});

test('the HB prescaler divides SYSCLK into HCLK', () => {
  const e = fresh();
  e.S.clock.sys = 'PLLCLK'; e.S.clock.pre.HB = 4;
  const r = e.clockCalc();
  assert.equal(r.HCLK, 12);
  assert.equal(r.ADC, 12);
});

test('the ADC prescaler hangs off HB and has a minimum as well as a maximum', () => {
  const e = fresh();
  e.S.clock.sys = 'PLLCLK'; e.S.clock.pre.ADC = 4;    // 48 / 4 = 12 MHz, below the 16 MHz floor
  const r = e.clockCalc();
  assert.equal(r.ADC, 12);
  assert.ok(r.over.includes('ADC'));
  e.S.clock.pre.ADC = 2;                              // 24 MHz, in range
  assert.deepEqual(e.clockCalc().over, []);
});

test('derived taps are informational divisions of HCLK', () => {
  const e = fresh();
  e.S.clock.sys = 'PLLCLK';
  const r = e.clockCalc();
  assert.equal(r['Core SysTick'], 6);
  assert.equal(r['Flash time base'], 16);
});

test('every bundled MCU has a clock tree that computes without NaN', () => {
  const e = fresh();
  for (const name of Object.keys(e.MCU_FILES)) {
    e.loadMcu(e.MCU_FILES[name]);
    if (!e.M.clock) continue;
    for (const entry of e.M.clock.sysclk.sources) {
      const sys = typeof entry === 'string' ? entry : entry.name;
      e.S.clock.sys = sys;
      const r = e.clockCalc();
      assert.ok(Number.isFinite(r.SYSCLK), `${name} ${sys} SYSCLK is ${r.SYSCLK}`);
      assert.ok(Number.isFinite(r.HCLK), `${name} ${sys} HCLK is ${r.HCLK}`);
    }
  }
});

test('adcTiming turns the sampling parameter into a real conversion time', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  // 11.5 sampling + 12.5 conversion cycles (RM 9.2) at 24 MHz = 1 us
  const fast = e.adcTiming('ADC1');
  assert.ok(fast, 'CH32V006 ADC1 has a sampling-time parameter');
  assert.equal(fast.clockMhz, 24, 'the ADC prescaler output feeds it, not SYSCLK');
  assert.equal(fast.samplingCycles, 11.5);
  assert.equal(fast.totalCycles, 24);
  assert.equal(fast.us, 1);

  e.setParam('ADC1', 'sample', '239.5 cycles');
  const slow = e.adcTiming('ADC1');
  assert.equal(slow.totalCycles, 252);
  assert.equal(slow.us, 10.5);
  assert.ok(slow.ksps < fast.ksps, 'a longer sample means fewer samples per second');

  e.setParam('ADC1', 'sample', '11.5 cycles');
  e.setParam('ADC1', 'lowpower', true);
  assert.equal(e.adcTiming('ADC1').samplingCycles, 13.5, 'ADC_LP=1 reads code 010 as 13.5 cycles');
});

test('the ADC conversion time follows the ADC prescaler, not the core clock', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  const before = e.adcTiming('ADC1');
  e.setClock({ pre: { ADC: 2 } });
  const after = e.adcTiming('ADC1');
  assert.equal(after.clockMhz, before.clockMhz / 2);
  assert.ok(after.us > before.us, 'half the clock, twice the time');
});

test('a peripheral without a sampling parameter has no conversion time', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  assert.equal(e.adcTiming('USART1'), null);
});

test('adcTiming: in-ADC divider, sequence time and datasheet limits reach the Pinout issues', () => {
  const x = fresh('CH32X035');
  x.toggleSetting('ADC1', 'Channels', 'IN0');
  const t = x.adcTiming('ADC1');
  assert.equal(t.clockMhz, 8, 'CH32X035 ADCCLK is HCLK 48 MHz / the ADC_CTLR3 divider (6)');
  assert.deepEqual(t.warnings, []);
  x.setParam('ADC1', 'prescaler', 'HCLK/4');
  assert.match(x.adcTiming('ADC1').warnings.join(), /12 MHz is above the 8 MHz/);
  assert.match(x.adcTiming('ADC1').warnings.join(), /500 kSPS is above the 470 kSPS/, '(11 + 13) cycles at 12 MHz');
  assert.match(x.cSource(), /ADC_CLKConfig\(ADC1, ADC_CLK_Div4\)/);

  const l = fresh('CH32L103');
  for (const ch of ['IN0', 'IN1', 'IN2']) l.toggleSetting('ADC1', 'Channels', ch);
  l.compute();
  const issues = l.E.resourceIssues.filter(i => i.kind === 'adc').map(i => i.text).join('\n');
  assert.match(issues, /ADC clock 4 MHz is below the 14 MHz/, 'the default HSI 8 MHz / 2 is under the DS floor');
  assert.ok(!l.clockCalc().over.includes('ADC'), 'the floor is the ADC\'s, not a red Clock Config box');
  const s = l.adcTiming('ADC1');
  assert.equal(s.channels, 3);
  assert.equal(s.sequenceUs, Math.round(s.us * 3 * 1000) / 1000);

  const h = fresh('CH32H417');
  h.toggleSetting('ADC1', 'Channels', h.M.peripherals.ADC1.settings.find(g => g.name === 'Channels').choices[0].name);
  h.setParam('ADC1', 'pga', 'x4');
  assert.ok(!h.adcTiming('ADC1').warnings.some(w => w.startsWith('calibration')), 'PGA is inert with the buffer off');
  h.setParam('ADC1', 'buffer', 'Enabled');
  assert.match(h.adcTiming('ADC1').warnings.join(), /calibration runs at gain x4/);
});

// ---------------------------------------------------------------------------
//  Round 2 P0 — the source muxes. The human could not pick HSI vs HSE, so every
//  one of these is a regression guard: the engine must accept every source the
//  MCU file lists, whatever RCC currently says.
// ---------------------------------------------------------------------------

test('every SYSCLK source in the data is accepted, on every bundled MCU', () => {
  const e = fresh();
  for (const name of Object.keys(e.MCU_FILES)) {
    e.loadMcu(e.MCU_FILES[name]);
    if (!e.M.clock) continue;
    for (const entry of e.M.clock.sysclk.sources) {
      const sys = typeof entry === 'string' ? entry : entry.name;
      e.setClock({ sys });                                  // must never throw
      assert.equal(e.S.clock.sys, sys, `${name}: setClock({sys:'${sys}'}) did not stick`);
    }
    for (let i = 0; i < ((e.M.clock.pll || {}).inputs || []).length; i++) {
      e.setClock({ pllIn: i });
      assert.equal(e.S.clock.pllIn, i, `${name}: PLL input ${i} did not stick`);
    }
  }
});

test('clockCalc reports the full option lists, never filtered by state', () => {
  const e = fresh();
  e.setClock({ sys: 'HSI' });
  const r = e.clockCalc();
  assert.deepEqual(r.selectable.sys, ['HSI', 'HSE', 'PLLCLK'], 'the SYSCLK mux offers all three with HSI selected');
  assert.deepEqual(r.selectable.pllIn.map(i => i.source), ['HSI', 'HSE']);
  assert.deepEqual(r.selectable.pre.HB, e.M.clock.prescalers.HB.options);
  e.setClock({ sys: 'HSE' });
  assert.deepEqual(e.clockCalc().selectable.sys, ['HSI', 'HSE', 'PLLCLK'], 'and all three with HSE selected');
});

test('clockCalc carries the round-2 shape the clock UI binds to', () => {
  const e = fresh();
  e.setClock({ sys: 'PLLCLK', pllIn: 1, hse: 8 });
  const r = e.clockCalc();
  assert.equal(r.sysclk, r.SYSCLK);
  assert.equal(r.hclk, r.HCLK);
  assert.equal(r.sources.HSE.mhz, 8);
  assert.equal(r.sources.HSI.mhz, 24);
  assert.equal(r.sources.HSE.feeding, true, 'HSE feeds the PLL, which feeds SYSCLK');
  assert.equal(r.sources.HSI.feeding, false);
  assert.equal(r.sources.HSI.fixed, true);
  assert.equal(r.sources.HSE.editable, true);
  assert.equal(r.pll.in, 8);
  assert.equal(r.pll.out, 16);
  assert.equal(r.pll.source, 'HSE');
  assert.equal(r.pll.feeding, true);
  assert.equal(r.feeding['pre:HB'], true);
  assert.equal(r.feeding['drv:Core SysTick'], true);
  assert.deepEqual(r.under, []);
});

test('under is the too-slow subset of over, so a UI can word them differently', () => {
  const e = fresh();
  e.setClock({ sys: 'PLLCLK', pre: { ADC: 128 } });          // 48 / 128 = 0.375 MHz, floor is 16
  const r = e.clockCalc();
  assert.ok(r.over.includes('ADC'));
  assert.ok(r.under.includes('ADC'));
  e.setClock({ hse: e.M.clock.sources.HSE.max_mhz + 1 });    // above the datasheet ceiling
  const r2 = e.clockCalc();
  assert.ok(r2.over.includes('HSE'));
  assert.equal(r2.under.includes('HSE'), false, 'too fast is not "under"');
});

test('picking HSE turns the crystal on in RCC and claims XI/XO', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  assert.equal(e.S.periph.RCC.settings['High Speed Clock (HSE)'], 'Disable');
  const changed = e.setClock({ sys: 'HSE' });
  assert.equal(e.S.clock.sys, 'HSE');
  assert.equal(e.S.periph.RCC.settings['High Speed Clock (HSE)'], 'Crystal / ceramic resonator');
  assert.deepEqual(changed.hse.pins, ['PA1', 'PA2'], 'the toast can name the pins it just took');
  e.compute();
  assert.equal(e.E.pins.PA1.claims[0].signal, 'RCC_XI');
  assert.equal(e.E.pins.PA2.claims[0].signal, 'RCC_XO');
});

test('HSE as the PLL input counts as feeding SYSCLK, and enables the crystal too', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.setClock({ sys: 'PLLCLK' });                             // PLL is on HSI: no crystal yet
  assert.equal(e.S.periph.RCC.settings['High Speed Clock (HSE)'], 'Disable');
  e.setClock({ pllIn: 1 });                                  // now the PLL runs off HSE
  assert.equal(e.S.periph.RCC.settings['High Speed Clock (HSE)'], 'Crystal / ceramic resonator');
});

test('the crystal switching on is ONE undo step with the clock change', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.clearHistory();
  e.setClock({ sys: 'HSE' });
  assert.equal(e.historyDepth().undo, 1, 'one step, not two');
  assert.equal(e.undo(), 'Clock');
  assert.equal(e.S.clock.sys, 'HSI');
  assert.equal(e.S.periph.RCC.settings['High Speed Clock (HSE)'], 'Disable', 'undo puts RCC back too');
});

test('switching back to HSI leaves the crystal exactly as the user set it', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.setClock({ sys: 'HSE' });
  e.setClock({ sys: 'HSI' });
  assert.equal(e.S.clock.sys, 'HSI');
  assert.equal(e.S.periph.RCC.settings['High Speed Clock (HSE)'], 'Crystal / ceramic resonator',
    'CubeMX does not switch HSE off behind the user');
  e.compute();
  assert.equal(e.E.pins.PA1.state, 'set', 'and it still holds XI');
});

test('a crystal the user set to BYPASS is not overwritten by picking HSE', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.setSetting('RCC', 'High Speed Clock (HSE)', 'BYPASS clock source');
  const changed = e.setClock({ sys: 'HSE' });
  assert.equal(e.S.periph.RCC.settings['High Speed Clock (HSE)'], 'BYPASS clock source');
  assert.equal(changed.hse, undefined, 'nothing to report: it was already on');
});

test('HSE on remap 101 collides with SPI1_SCK on PA1, through the normal conflict engine', () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.setSetting('SPI1', 'Mode', 'Full-Duplex Master');
  e.setRemap('SPI1', 5);                                     // SPI1_RM=101: SCK on PA1
  e.setClock({ sys: 'HSE' });
  e.compute();
  const hit = e.E.conflictList.find(c => c.signals.includes('RCC_XI'));
  assert.ok(hit, 'PA1 is claimed twice: ' + JSON.stringify(e.E.conflicts));
  assert.deepEqual(hit.owners.slice().sort(), ['RCC', 'SPI1']);
});

test('setClock refuses what the data does not offer, and says what it does', () => {
  const e = fresh();
  assert.throws(() => e.setClock({ sys: 'LSI' }), /HSI, HSE, PLLCLK/);
  assert.throws(() => e.setClock({ pllIn: 7 }), /pllIn/);
  assert.throws(() => e.setClock({ pllMul: 9 }), /pllMul/);
  assert.throws(() => e.setClock({ pre: { HB: 5000 } }), /pre\.HB/);
  assert.throws(() => e.setClock({ pre: { AHB: 2 } }), /prescaler/);
  assert.throws(() => e.setClock({ nonsense: 1 }), /unknown field/);
  assert.throws(() => e.setClock({ hse: 0 }), /positive number/);
  assert.equal(e.S.clock.sys, 'HSI', 'a refused call changes nothing');
});

test('an out-of-datasheet crystal is accepted and shown red, not refused', () => {
  const e = fresh();
  const tooFast = e.M.clock.sources.HSE.max_mhz + 1;
  e.setClock({ hse: tooFast });
  assert.equal(e.S.clock.hse, tooFast, 'the engine takes the number and lets the UI redden it');
  assert.ok(e.clockCalc().over.includes('HSE'));
});

test('the coupling is read from the data, never hard-coded to RCC or to XI/XO', () => {
  const e = fresh();
  const h = e.hseSetting();
  assert.equal(h.pid, e.M.clock.hse_peripheral || 'RCC');
  assert.equal(h.setting, e.M.clock.hse_setting || 'High Speed Clock (HSE)');

  // the dummy part deliberately calls its crystal pins OSC_IN / OSC_OUT
  e.loadMcu(e.MCU_FILES['WCH-DUMMY32-C8']);
  const d = e.hseSetting();
  assert.deepEqual(d.signals, ['OSC_IN', 'OSC_OUT']);
  e.setClock({ sys: 'HSE' });
  assert.equal(e.S.periph[d.pid].settings[d.setting], d.crystal);
  e.compute();
  const held = Object.entries(e.E.pins).filter(([, v]) => v.claims.some(c => /OSC_(IN|OUT)/.test(c.signal)));
  assert.equal(held.length, 2, 'both crystal pins are claimed on the dummy part too');
});

// =============================================================================
//  Round 4 P0b — the engine reads the MCU file, or it has a CH32V006 assumption
// =============================================================================
//  CH32X035 is the first part that is not shaped like CH32V006: no HSE at all,
//  24-bit ports, a port with holes in it, different clock-domain names. Each test
//  here is a place where the engine could have baked one of those in, and the point
//  is that the answer is checkable rather than assumed.

test('a part with no HSE has no HSE anywhere - not in the state, the maths or the C', () => {
  const e = fresh();
  if (!eng.MCU_FILES.CH32X035) return;
  e.loadMcu('CH32X035');
  e.compute();

  assert.equal(e.M.clock.sources.HSE, undefined, 'setup: ch32x035_rcc.h mentions HSE zero times');
  assert.deepEqual(e.M.clock.sysclk.sources, ['HSI'], 'one source, and the data says which');

  // nothing throws, nothing warns, nothing is placed
  assert.equal(e.hseFeedsSysclk(), false);
  const r = e.clockCalc();
  assert.ok(Number.isFinite(r.SYSCLK) && r.SYSCLK > 0, `SYSCLK is a number (${r.SYSCLK})`);
  assert.deepEqual(r.over, [], 'and it is in specification');
  assert.deepEqual(r.selectable.sys, ['HSI'], 'the clock tab offers exactly what the data lists');
  assert.deepEqual(e.E.conflictList, []);
  assert.deepEqual(Object.values(e.E.issues).flat(), []);

  // asking for it is refused by name rather than half-applied
  assert.throws(() => e.setClock({ sys: 'HSE' }), /is not offered by CH32X035/);
  assert.deepEqual(e.clockCalc().selectable.sys, ['HSI'], 'and the refusal changed nothing');
});

test('the generated clock note names the sources this part actually has to start', () => {
  const withHse = fresh('CH32V006', 'TSSOP20');
  withHse.compute();
  assert.match(withHse.cSource(), /Starting HSE[\s\S]{0,40}waiting for it to lock/,
    'CH32V006 has an HSE and a PLL to start');

  const e = fresh();
  if (!eng.MCU_FILES.CH32X035) return;
  e.loadMcu('CH32X035');
  e.compute();
  const c = e.cSource();
  assert.equal(/HSE/.test(c), false,
    'a part with no HSE must not be told about one, not even in a comment');
  assert.match(c, /runs from reset, so there is nothing to start or wait for/);
});

test('the engine names no part and no peripheral', () => {
  // Round-4 DONE line, not a style note. Citations in comments are required by the
  // round rules and are not code, so only real code counts.
  const files = ['util', 'inherit', 'history', 'model', 'params', 'clock',
    'resources', 'engine', 'project', 'codegen', 'export'];
  const offenders = [];
  for (const name of files) {
    const src = read(`app/engine/${name}.js`);
    // Block comments are stripped from the WHOLE file first - a citation spans lines,
    // and the round rules require citations, so only real code counts.
    const lines = src.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).split(/\r?\n/);
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '');
      if (/CH32|x035|X035|V006|v00[0-9]/.test(code)) {
        offenders.push(`${name}.js:${i + 1}  ${src.split(/\r?\n/)[i].trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, [], 'a part name in engine CODE is a part the engine special-cases');
});

test('every bundled part computes a clock tree, whatever shape it is', () => {
  for (const name of Object.keys(eng.MCU_FILES)) {
    const e = fresh();
    e.loadMcu(name);
    e.compute();
    if (!e.M.clock) continue;
    const r = e.clockCalc();
    assert.ok(Number.isFinite(r.SYSCLK), `${name}: SYSCLK is ${r.SYSCLK}`);
    assert.ok(Number.isFinite(r.HCLK), `${name}: HCLK is ${r.HCLK}`);
    for (const [k, v] of Object.entries(r)) {
      if (k === 'over' || k === 'under' || k === 'selectable') continue;
      if (typeof v === 'number') assert.ok(Number.isFinite(v), `${name}: ${k} is ${v}`);
    }
    // and every source the data offers is selectable, on every part
    for (const entry of e.M.clock.sysclk.sources) {
      const src = typeof entry === 'string' ? entry : entry.name;
      assert.ok(r.selectable.sys.includes(src), `${name}: ${src} is listed but not selectable`);
    }
  }
});

test('a port is iterated as the pins the data lists, never as a range', () => {
  const e = fresh();
  if (!eng.MCU_FILES.CH32X035) return;
  e.loadMcu('CH32X035');
  e.setPackage('LQFP64M');
  e.compute();
  // PC has holes. Anything doing `for (i = 0; i <= max; i++)` over a port would produce
  // pins the datasheet never names, and they would silently reach the generated C.
  const pc = Object.keys(e.M.pins).filter(p => /^PC\d+$/.test(p)).map(p => +p.slice(2));
  const max = Math.max(...pc);
  const missing = [];
  for (let i = 0; i <= max; i++) if (!pc.includes(i)) missing.push(i);
  assert.ok(missing.length, `setup: PC really has holes (${missing.join(',')})`);

  for (const n of missing) {
    assert.equal(e.pinExists(`PC${n}`), false, `PC${n} is not a pin on this part`);
    assert.throws(() => e.assignSignal(`PC${n}`, { gpio: 'GPIO_Output' }),
      /./, `assigning PC${n} must fail rather than invent it`);
  }
  assert.deepEqual(e.gpioPlan().filter(r => r.port === 'C' && missing.includes(r.bit)), [],
    'and no hole ever reaches the plan');
});

// ---- direct coverage of clock.js's PLL/tap resolvers ------------------------
// `tapSetting()` (added this cycle) and `rccSection()`/`clockSummaryMarkdown()` both
// go through these; the mechanisms themselves were already proven end to end through
// those two callers, but nothing called pllList()/pllNode()/pllState()/tapSources()/
// tapSourceEntries()/tapSourceEntry()/tapMuxDiv() BY NAME, so a regression in one that
// both callers happened to route around identically would have nothing here to catch
// it (`tests/features.test.js`'s export-coverage sweep, main 2026-09-14).

test('pllList()/pllNode()/pllState() resolve every PLL on a part with more than one, sys and named alike', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.compute();
  const list = e.pllList(e.M.clock);
  const sys = list.find(p => p.sys);
  assert.ok(sys, 'the SYS PLL is always first-class, even under the plls: schema');
  assert.equal(e.pllNode(sys), 'PLL', 'the SYS PLL keeps its pre-plls: node id');
  const named = list.filter(p => !p.sys);
  assert.ok(named.length >= 2, 'setup: CH32H417 ships more than one named PLL');
  for (const p of named) {
    assert.equal(e.pllNode(p), 'pll:' + p.id, 'a named PLL node id cannot collide with an oscillator or a tap');
  }

  const sysSt = e.pllState(sys, e.S.clock);
  assert.ok('in' in sysSt && 'mul' in sysSt, 'the SYS PLL keeps its flat pllIn/pllMul state shape');
  const namedP = named[0];
  const namedSt = e.pllState(namedP, e.S.clock);
  assert.deepEqual(namedSt, e.S.clock.plls[namedP.id], "a named PLL's state is read straight off k.plls, keyed by id");

  // Documented edge cases (clock.js:34,63) - a part/config with nothing live never throws.
  assert.deepEqual(e.pllList(undefined), [], 'a part with no clock: block offers no PLL');
  assert.deepEqual(e.pllState(namedP, undefined), { in: 0 }, 'no live clock state falls back the same way for every PLL');
});

test('tapSources()/tapSourceEntries()/tapSourceEntry()/tapMuxDiv() resolve a real leg-divider mux (CH32H417 LTDC)', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.compute();
  const v = e.M.clock.prescalers.LTDC;
  const names = e.tapSources(v);
  assert.ok(Array.isArray(names) && names.includes('SERDES_PLL clock / 2'),
    "a leg with its own built-in divider is offered under its OWN display name, not the bare signal it divides");
  const entries = e.tapSourceEntries(v);
  const leg = entries.find(x => x.name === 'SERDES_PLL clock / 2');
  assert.deepEqual(leg, { name: 'SERDES_PLL clock / 2', source: 'SERDES_PLL_CLK', div: 2 },
    'the full {name,source,div} entry, normalised from data/mcus/CH32H417.yaml:11072');

  // LTDC's default_source is PLLCLK, a bare leg with no divider of its own.
  const before = e.tapSourceEntry(v, 'LTDC', e.S.clock);
  assert.equal(before.name, 'PLLCLK');
  assert.equal(e.tapMuxDiv(v, 'LTDC', e.S.clock), 1, 'a bare leg carries no divider of its own');

  e.setClock({ preSrc: { LTDC: 'SERDES_PLL clock / 2' } });
  e.compute();
  const chosen = e.tapSourceEntry(v, 'LTDC', e.S.clock);
  assert.equal(chosen.name, 'SERDES_PLL clock / 2');
  assert.equal(e.tapMuxDiv(v, 'LTDC', e.S.clock), 2,
    "the mux leg's OWN divider, independent of LTDC's own options: divider");
});

test("tapSources() is null and tapSourceEntry() falls back to the bare-source shape for a tap with no LIST source (CH32V006 ADC/HB)", () => {
  const e = fresh('CH32V006', 'TSSOP20');
  e.compute();
  const adc = e.M.clock.prescalers.ADC;      // { source: 'HB', ... } - a plain string, not a list
  assert.equal(e.tapSources(adc), null, 'a bare-string source is not a mux - every caller from before this existed sees exactly what it always did');
  assert.equal(e.tapSourceEntries(adc), null);
  const entry = e.tapSourceEntry(adc, 'ADC', e.S.clock);
  assert.deepEqual(entry, { name: 'HB', source: 'HB', div: 1 });
  assert.equal(e.tapMuxDiv(adc, 'ADC', e.S.clock), 1);

  const hb = e.M.clock.prescalers.HB;        // the root - no source: at all
  assert.equal(e.tapSourceEntry(hb, 'HB', e.S.clock), null, 'the root tap has no source to resolve at all');
});

// ---- CH32H417: SYSCLK -> HPRE -> V5F core -> FPRE -> HCLK (SDK RCC_GetClocksFreq) ----
const h417 = () => { const e = fresh('CH32H417', 'QFN128'); e.compute(); return e; };
const pllInIdx = (e, name) => e.M.clock.pll.inputs.findIndex(i => i.name === name);

test('CH32H417 defaults are in specification', () => {
  const r = h417().clockCalc();
  assert.deepEqual(r.over, []);
  assert.equal(r.HCLK, 25);
});

test('CH32H417 SDK preset 400/100: HPRE /1 feeds the V5F core, FPRE /4 gives HCLK', () => {
  const e = h417();
  e.setClock({ hse: 25, sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllPre: 1, pllMul: 16, pre: { CORE1: 1, HB: 4 } });
  const r = e.clockCalc();
  assert.equal(r.CORE1, 400);
  assert.equal(r.HCLK, 100);
  assert.equal(r.HB, 100);
  assert.equal(e.periphClockMhz('USART1'), 100, 'HB2 peripherals run at HCLK, PPRE2 is not a bus divider');
  assert.deepEqual(r.over, []);
  const c = e.cSource();
  assert.match(c, /CORE1 prescaler = 0000 \(bits 7:4\)/);
  assert.match(c, /HB prescaler = 10 \(bits 17:16\)/, 'FPRE /4 is written to FPRE, not to HPRE');
  assert.match(e.clockSummaryMarkdown(), /\| HB \(HCLK\) \| \/4 from CORE1 \| 100 MHz \|/);
});

test('CH32H417 SDK preset 480/240/120 is not an error, and HCLK above 160 is', () => {
  const e = h417();
  e.setClock({ sys: 'USBHS_PLL_CLK', pre: { CORE1: 2, HB: 2 } });
  let r = e.clockCalc();
  assert.equal(r.CORE1, 240);
  assert.equal(r.HCLK, 120);
  assert.deepEqual(r.over, []);
  e.setClock({ sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllMul: 16, pre: { CORE1: 1, HB: 1 } });
  r = e.clockCalc();
  assert.equal(r.HCLK, 400);
  assert.ok(r.over.includes('HB'), 'HCLK 400 MHz is above the 160 MHz limit');
});

test('CH32H417 SYSCLK uses the divided SERDES leg, not the raw PLL output', () => {
  const e = h417();
  const sys = 'SERDES_PLL/2';
  e.setClock({ sys, plls: { SERDES_PLL: { mul: 32 } }, pre: { CORE1: 1, HB: 4 } });
  assert.deepEqual(e.sysclkEntry(e.M.clock, sys), { name: sys, source: 'SERDES_PLL_CLK', div: 2 });
  const r = e.clockCalc();
  assert.deepEqual([r.SERDES_PLL_CLK, r.SYSCLK, r.CORE1, r.HCLK], [800, 400, 400, 100]);
  assert.equal(e.hseFeedsSysclk(), true);
  assert.ok(r.feeding.HSE && r.feeding['pll:SERDES_PLL']);
  const word = e.rccWords().find(w => w.register === 'RCC->PLLCFGR');
  assert.equal((word.value >>> 28) & 7, 6);
  assert.match(e.cSource(), /RCC_HSEConfig\(RCC_HSE_ON\);[\s\S]*RCC_HSERDY[\s\S]*System PLL source = 110[\s\S]*RCC->CTLR \|= RCC_SERDES_PLLON;[\s\S]*rccWait\(&RCC->CTLR, RCC_SERDES_PLLRDY, RCC_SERDES_PLLRDY,[\s\S]*RCC->PLLCFGR \|= RCC_SYSPLL_GATE;[\s\S]*RCC_SWS, 0x00000008U/);
  assert.deepEqual(e.cComplaints(), []);
  const saved = e.projectSerialize();
  e.setClock({ sys: 'HSI' });
  assert.deepEqual(e.projectApply(saved).warnings, []);
  assert.equal(e.S.clock.sys, sys);
  assert.equal(e.clockCalc().SYSCLK, 400);
  e.setClock({ plls: { SERDES_PLL: { mul: 25 } }, pre: { HB: 2 } });
  assert.equal(e.clockCalc().HCLK, 156.25);
  const solution = e.solveClock({ CORE1: 312.5, HB: 78.125 });
  assert.equal(solution.patch.sys, sys);
  assert.deepEqual(solution.got, { CORE1: 312.5, HB: 78.125 });
  e.setClock({ plls: { SERDES_PLL: { mul: 40 } } });
  assert.ok(e.clockCalc().over.includes('CORE1'));
  assert.match(e.cSource(), /#error "WCHCube RCC: CORE1 is outside its clock limits"/);
});

test('CH32H417 SYS PLL input divider is checked against the 5..32 MHz input range', () => {
  const e = h417();
  e.setClock({ sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllPre: 64, pllMul: 16 });
  const r = e.clockCalc();
  assert.equal(r.pllIn, 25 / 64);
  assert.ok(r.over.includes('PLL') && r.under.includes('PLL'));
  assert.throws(() => e.setClock({ pllPre: 65 }), /pllPre/);
});

test('CH32H417 HSE 32 MHz is a legal crystal, but not for ETH_PLL', () => {
  const e = h417();
  e.setClock({ hse: 32 });
  const r = e.clockCalc();
  assert.ok(!r.over.includes('HSE'));
  assert.ok(r.over.includes('ETH_PLL'), 'ETH_PLL makes 500 MHz only from 25 MHz, and ETH1G uses it');
});

test('CH32H417 USBHS_PLL from PLLCLK /N must land on a REFSEL frequency', () => {
  const e = h417();
  e.setClock({ sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllMul: 16 });
  const idx = n => e.M.clock.plls.USBHS_PLL.inputs.findIndex(i => i.name === `PLLCLK /${n}`);
  e.setClock({ plls: { USBHS_PLL: { in: idx(16) } } });
  assert.ok(!e.clockCalc().over.includes('USBHS_PLL'), '400 / 16 = 25 MHz');
  e.setClock({ plls: { USBHS_PLL: { in: idx(10) } } });
  assert.ok(e.clockCalc().over.includes('USBHS_PLL'), '400 / 10 = 40 MHz has no REFSEL code');
});

test('CH32H417 ADC clock: HCLK / PPRE2 / ADCPRE, or USBHS_PLL / (code + 5), max 80 MHz', () => {
  const e = h417();
  e.setClock({ sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllMul: 16, pre: { CORE1: 1, HB: 4, PPRE2: 1, ADCPRE: 2 } });
  assert.equal(e.clockCalc().ADC, 50);
  e.setClock({ preSrc: { ADC: 'ADC_PLL' }, pre: { ADC_PLL: 6 } });
  assert.equal(e.clockCalc().ADC, 80);
  e.setClock({ pre: { ADC_PLL: 5 } });
  assert.ok(e.clockCalc().over.includes('ADC'), '480 / 5 = 96 MHz');
});

test('periphClocks() resolves bus, kernel, oscillator, PLL and out-of-spec taps from data', () => {
  const e = h417();
  e.setClock({ hse: 25, sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllPre: 1, pllMul: 16, pre: { CORE1: 1, HB: 4 } });

  const u1 = e.periphClocks('USART1');
  assert.equal(u1.length, 1);
  assert.equal(u1[0].role, '');
  assert.equal(u1[0].freq, 100);
  assert.equal(u1[0].unit, 'MHz');
  assert.equal(u1[0].node, 'pre:HB');
  assert.equal(u1[0].label, 'HB2 · HCLK');

  const adc = e.periphClocks('ADC1');
  assert.deepEqual(adc.map(x => [x.role, x.freq, x.node, x.over]), [
    ['Kernel', 50, 'pre:ADC', false],
    ['Bus', 100, 'pre:HB', false],
  ]);

  const usb = e.periphClocks('USBFS');
  assert.deepEqual(usb.map(x => [x.role, x.freq, x.node, x.over]), [
    ['Kernel', 48, 'pre:USBFS', false],
    ['Bus', 100, 'pre:HB', false],
  ]);
  e.setClock({ pre: { USBFS: 8 } });
  assert.equal(e.periphClocks('USBFS')[0].freq, 60);
  assert.equal(e.periphClocks('USBFS')[0].over, true, 'USBFS /8 = 60 MHz is off its 48 MHz target');

  assert.equal(e.periphClocks('ETH')[0].freq, 125);
  assert.equal(e.periphClocks('USBHS')[0].freq, 60);
  assert.deepEqual(e.periphClocks('IWDG').map(x => [x.freq, x.unit, x.node]), [[40, 'kHz', 'LSI']]);
  assert.deepEqual(e.periphClocks('NVIC'), [], 'unclocked pseudo-peripherals do not guess HCLK');

  const l103 = fresh('CH32L103');
  l103.compute();
  assert.equal(l103.periphClocks('USART1')[0].node, 'pre:PB2');
  assert.equal(l103.periphClocks('GPIO')[0].node, 'pre:PB2');
  assert.equal(l103.periphClocks('USBFS')[0].node, 'drv:USB 48 MHz (USBPRE)');

  const v006 = fresh('CH32V006');
  v006.compute();
  assert.deepEqual(v006.periphClocks('IWDG').map(x => [x.freq, x.unit, x.node]), [[128, 'kHz', 'LSI']]);
});
test('CH32H417 project saved with the old tap names keeps HPRE in HPRE and FPRE in FPRE', () => {
  const e = h417();
  const old = e.projectObject();
  // Old shape: HB was HPRE, FPRE was FPRE, inputs 16..31 were "HSE /1".."HSE /64".
  old.clock = { ...old.clock, hse: 25, sys: 'PLLCLK', pllIn: 17, pllMul: 32, pre: { HB: 2, FPRE: 4, HB2: 1, ADC: 4 } };
  delete old.clock.pllPre;
  const res = e.projectApply(old);
  assert.deepEqual(res.warnings.filter(w => /Clock/.test(w)), []);
  assert.equal(e.S.clock.pllIn, pllInIdx(e, 'HSE'));
  assert.equal(e.S.clock.pllPre, 2);
  const r = e.clockCalc();
  assert.equal(r.CORE1, 200, '25 / 2 x 32 = 400, HPRE /2');
  assert.equal(r.HCLK, 50, 'FPRE /4');
  assert.equal(e.S.clock.pre.ADCPRE, 4);
});

test('QSPI clock uses the linear prescaler and fixes only enabled overclocked devices', () => {
  const e = h417();
  assert.equal(e.qspiClock('SPI1'), null);
  e.setClock({ hse: 25, sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllPre: 1, pllMul: 16, pre: { CORE1: 1, HB: 4 } });
  const warnings = () => e.compute().resourceIssues.filter(i => i.kind === 'clock' && i.owners.some(p => p.startsWith('QSPI')));
  assert.deepEqual(warnings(), []);
  e.setSetting('QSPI2', 'Mode', 'Quad-SPI');
  assert.equal(e.qspiClock('QSPI2').sckMhz, 100);
  const [issue] = warnings();
  assert.match(issue.text, /QSPI2.*exceeds 75 MHz/);
  e.applyFix(issue.fix);
  assert.equal(e.qspiClock('QSPI2').sckMhz, 50);
  assert.deepEqual(warnings(), []);
  e.setParam('QSPI2', 'prescaler', 255);
  assert.equal(e.qspiClock('QSPI2').sckMhz, 100 / 256);
});

test('QSPI preview counts each phase at its own width and keeps dual-flash command timing', () => {
  const e = h417();
  assert.deepEqual(e.qspiClock('QSPI1').phases, []);
  for (const [key, value] of Object.entries({
    prescaler: 2, csht: '3 cycles', fsize: 23, com_imode: '1-wire', com_ins: 235,
    com_admode: '4-wire', com_adsize: '24-bit', com_abmode: '2-wire', com_absize: '16-bit',
    com_dummy: 6, com_dmode: '4-wire', dflash: true,
  })) e.setParam('QSPI1', key, value);
  const q = e.qspiClock('QSPI1');
  assert.equal(q.periodLabel, '120 ns');
  assert.equal(q.csLabel, '360 ns');
  assert.equal(q.flashBytes, 16777216);
  assert.deepEqual(q.phases.map(p => p.cycles), [8, 6, 8, 6, 2]);
  assert.match(q.phases[0].name, /0xEB/);
  assert.match(q.phases[4].name, /2 bytes/);
});

test('spiClock() computes normal and HSCR dividers, datasheet limits, slave state, legacy Mode 0..7 migration, and HSCR codegen', () => {
  const e = h417();
  assert.equal(e.spiClock('USART1'), null);
  assert.equal(e.spiClock('TIM1'), null);

  e.setSetting('SPI1', 'Mode', 'Full-Duplex Master');
  e.setClock({ hse: 25, sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllPre: 1, pllMul: 16, pre: { CORE1: 1, HB: 4 } }); // HCLK = 100 MHz

  let sc = e.spiClock('SPI1');
  assert.equal(sc.clockMhz, 100);
  assert.equal(sc.div, 16);
  assert.equal(sc.sckMhz, 6.25);
  assert.equal(sc.spiMode, 0);
  assert.deepEqual(sc.options.map(o => o.div), [2, 4, 8, 16, 32, 64, 128, 256]);
  assert.deepEqual(sc.warnings, []);
  assert.equal(/SPI_HighSpeedMode_Config/.test(e.cSource()), false, 'sdk_skip omits HSCR call when Disabled');

  // Legacy "Mode 0..7" migrates cleanly via setParam and .wchproj JSON round-trip
  e.setParam('SPI1', 'prescaler', 'Mode 1');
  assert.equal(e.S.periph.SPI1.params.prescaler, '/4 (HS /3)');
  const snap = JSON.parse(JSON.stringify(e.projectObject()));
  snap.peripherals.SPI1.params.prescaler = 'Mode 6';
  assert.deepEqual(e.projectApply(snap).warnings, []);
  assert.equal(e.spiClock('SPI1').div, 128);

  // HSCR Mode 1 switches BR[2:0] to linear /2../9 and emits SPI_HighSpeedMode_Config
  e.setParam('SPI1', 'prescaler', '/16 (HS /5)');
  e.setParam('SPI1', 'high_speed', 'Mode 1 (HSRXEN)');
  sc = e.spiClock('SPI1');
  assert.deepEqual(sc.options.map(o => o.div), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(sc.div, 5);
  assert.equal(sc.sckMhz, 20);
  assert.deepEqual(sc.warnings, []);
  assert.match(e.cSource(), /SPI_HighSpeedMode_Config\(SPI1, SPI_HIGH_SPEED_MODE1, ENABLE\);/);

  // HSCR Mode 2 warns when SPI PCLK < 120 MHz, and clears at >= 120 MHz
  e.setParam('SPI1', 'high_speed', 'Mode 2 (HSRXEN + HSRXEN2)');
  assert.match(e.spiClock('SPI1').warnings.join(' '), /120 MHz/);
  e.setClock({ sys: 'USBHS_PLL_CLK', pre: { CORE1: 2, HB: 2 } }); // HCLK = 120 MHz
  assert.deepEqual(e.spiClock('SPI1').warnings, []);

  // Exceeding 75 MHz datasheet ceiling is flagged in Master mode, not in Slave mode
  e.setClock({ sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllPre: 1, pllMul: 13, pre: { CORE1: 1, HB: 2 } }); // 325 / 2 = 162.5 (>160) -> use 320 / 2 = 160 via HSI/HSE
  e.setClock({ hse: 16, sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSE'), pllPre: 1, pllMul: 20, pre: { CORE1: 1, HB: 2 } }); // HCLK = 160 MHz
  e.setParam('SPI1', 'high_speed', 'Disabled');
  e.setParam('SPI1', 'prescaler', '/2');
  sc = e.spiClock('SPI1');
  assert.equal(sc.sckMhz, 80);
  assert.equal(sc.over, true);
  assert.match(sc.warnings[0], /75 MHz/);

  e.setSetting('SPI1', 'Mode', 'Half-Duplex Slave');
  sc = e.spiClock('SPI1');
  assert.equal(sc.isSlave, true);
  assert.equal(sc.sckMhz, null);
  assert.equal(sc.over, false);
  assert.equal(sc.lines.length, 1);

  // CH32L103 uses data_size / first_bit / direction / nss keys and a 32 MHz ceiling
  const l = fresh('CH32L103');
  l.compute();
  l.setSetting('SPI1', 'Mode', 'Full-Duplex Master');
  l.setParam('SPI1', 'cpol', 'High');
  l.setParam('SPI1', 'cpha', '2 Edge');
  l.setParam('SPI1', 'data_size', '16 bits');
  l.setParam('SPI1', 'first_bit', 'LSB');
  l.setParam('SPI1', 'direction', '1 line TX');
  l.setParam('SPI1', 'nss', 'Hardware');
  const lsc = l.spiClock('SPI1');
  assert.equal(lsc.spiMode, 3);
  assert.equal(lsc.bits, 16);
  assert.equal(lsc.firstBit, 'LSB');
  assert.equal(lsc.nss.dashed, false);
  assert.equal(lsc.lines.length, 1);
  assert.equal(lsc.maxSckMhz, 32);
});


// ---- solveClock(): a typed target frequency becomes a clock patch ----
test('solveClock reaches V5F 400 from the HSI default and keeps HCLK in specification', () => {
  const e = h417();
  const res = e.solveClock({ CORE1: 400 });
  assert.ok(res && res.exact);
  assert.equal(res.patch.sys, 'PLLCLK');
  e.setClock(res.patch);
  const r = e.clockCalc();
  assert.equal(r.CORE1, 400);
  assert.ok(r.HCLK <= 160, 'FPRE moves too, or HCLK would be a new out-of-specification clock');
  assert.deepEqual(r.over, []);
});

test('solveClock: two targets at once, nearest below when exact is impossible, nothing above the limit', () => {
  const e = h417();
  let res = e.solveClock({ CORE1: 400, HB: 100 });
  assert.ok(res.exact);
  assert.deepEqual(res.got, { CORE1: 400, HB: 100 });
  res = e.solveClock({ CORE1: 1000 });
  assert.equal(res.got.CORE1, 400, 'the 400 MHz limit wins over the target');
  assert.equal(res.exact, false);
  res = e.solveClock({ CORE1: 333 });
  assert.ok(!res.exact && res.got.CORE1 <= 333 && res.got.CORE1 > 330);
});

test('solveClock keeps the clock source when a divider is enough', () => {
  const e = h417();
  e.setClock({ sys: 'PLLCLK', pllIn: pllInIdx(e, 'HSI'), pllMul: 16, pre: { CORE1: 1, HB: 4 } });
  const res = e.solveClock({ HB: 100 });
  assert.deepEqual(res.changes, [], 'HCLK is already 100 MHz');
  const res2 = e.solveClock({ HB: 50 });
  assert.ok(res2.exact);
  assert.ok(!res2.changes.some(c => /SYSCLK|PLL input/.test(c)), res2.changes.join(', '));
});

test('solveClock on CH32V006: the root tap is HCLK itself', () => {
  fresh('CH32V006');
  eng.compute();
  const res = eng.solveClock({ HB: 48 });
  assert.ok(res.exact);
  assert.equal(res.got.HB, 48);
  eng.setClock(res.patch);
  assert.equal(eng.clockCalc().HCLK, 48);
});

test('clockFix turns the one dial that brings a clock back into specification', () => {
  const e = fresh('CH32H417');
  e.setClock({ pre: { USBFS: 2 } });
  assert.ok(e.clockCalc().over.includes('USBFS'), 'USBFS must be 48 MHz');
  const fix = e.clockFix('USBFS');
  assert.equal(fix.label, 'USBFS /2 \u2192 /10', 'its own divider, not a clock other blocks share');
  e.setClock(fix.patch);
  assert.deepEqual(e.clockCalc().over, []);

  const v = fresh('CH32V006');
  v.setClock({ pre: { HB: 2 } });
  assert.deepEqual(v.clockCalc().over, ['ADC'], 'ADC needs 16 MHz and HCLK is 12');
  assert.equal(v.clockFix('ADC').label, 'HB /2 \u2192 /1', 'no ADC divider reaches 16 MHz from 12, so HB moves');
  v.setClock({ hse: 1 });
  assert.equal(v.clockFix('HSE'), null, 'the crystal is the board, not a setting');
  assert.equal(v.clockFix('SYSCLK'), null, 'only an entry of over has a fix');

  const w = fresh('CH32V006');
  w.setClock({ pre: { HB: 16, ADC: 8 } });
  assert.equal(w.clockFix('ADC'), null, 'HB /1 still leaves ADC /8 at 3 MHz; ADC /1 alone gives 1.5 MHz');
  const fix2 = w.clockFix('ADC', w.M, w.S, true);
  assert.equal(fix2.label, 'HB /16 \u2192 /1, ADC /8 \u2192 /1');
  w.setClock(fix2.patch);
  assert.deepEqual(w.clockCalc().over, []);
  assert.deepEqual(Object.keys(fix2.patch), ['pre'], 'no empty pll keys leak into the project');
});
