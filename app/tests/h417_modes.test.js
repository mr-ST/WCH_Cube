import { test, assert, fresh, jsyaml } from './_harness.js';

test('H417 DS 1.9 corrects AF codes without moving valid board defaults', () => {
  const e = fresh('CH32H417', 'QFN128');
  assert.equal(e.signalAf('LTDC', 'CLK', 'PE14'), 14);
  assert.equal(e.signalAf('FMC', 'A3', 'PE14'), 15);
  assert.equal(e.signalAf('FMC', 'DQM2', 'PC11'), 1);
  assert.equal(e.signalAf('FMC', 'DQM2', 'PE6'), 7);
  assert.equal(e.signalAf('FMC', 'DQM2', 'PB9'), null);
  assert.equal(e.defaultSignalPin('USART8', 'RTS'), 'PF8');
  assert.equal(e.defaultSignalPin('USART8', 'CTS'), 'PE10');
  assert.equal(e.defaultSignalPin('QSPI2', 'SIOX2'), 'PA0');
  assert.equal(e.defaultSignalPin('QSPI2', 'SIOX3'), 'PA1');
  e.setPackage('QFN88');
  assert.equal(e.defaultSignalPin('FMC', 'RAS_N'), 'PF3');
  assert.equal(e.signalAf('FMC', 'CKE0', 'PE5'), null);
  assert.equal(e.signalAf('FMC', 'CKE1', 'PE6'), null);
  e.setPackage('QFN68');
  assert.equal(e.defaultSignalPin('LPTIM2', 'CH2'), 'PD11');
  assert.equal(e.signalAf('LPTIM2', 'CH2', 'PB12'), 13);
  for (const [pin, oldSignal, newSignal] of [['PB13', 'SIOX0', 'SIOX2'], ['PB14', 'SIOX1', 'SIOX3']]) {
    assert.equal(e.signalAf('QSPI2', oldSignal, pin), null);
    assert.equal(e.signalAf('QSPI2', newSignal, pin), 11);
  }
});

test('H417 DFSDM filters share an input without coupling filter and channel indices', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setSetting('DFSDM', 'Channel 0', 'External clock');
  assert.doesNotMatch(initBody(e, 'DFSDM'), /DFSDM_FilterInit/);
  e.setParam('DFSDM', 'flt1_mode', 'Injected');
  e.compute();
  assert.match(e.cSource(), /#error .*DFSDM_FLT1.*channel 1/);
  e.setParam('DFSDM', 'flt1_channel', 0);
  e.setParam('DFSDM', 'flt0_mode', 'Continuous');
  const c = initBody(e, 'DFSDM');
  assert.deepEqual(e.dfsdmFilters().map(f => f.channel), [0, 0]);
  assert.match(c, /DFSDM_RcContinuousMode = ENABLE;[\s\S]*DFSDM_RcInit\(DFSDM_FLT0,/);
  assert.match(c, /DFSDM_JcChannelGroup = DFSDM_JC_Channel0;[\s\S]*DFSDM_JcInit\(DFSDM_FLT1,/);
  assert.equal(c.match(/DFSDM_ChannelCmd\(/g).length, 1);
  assert.match(c, /DFSDM_ChannelCmd[\s\S]*DFSDM_FilterCmd\(DFSDM_FLT1, ENABLE\);[\s\S]*DFSDM_Cmd\(ENABLE\);/);
  assert.doesNotMatch(c, /SoftStartConversion/);
  e.setParam('DFSDM', 'flt0_iosr', 0);
  e.compute();
  assert.match(e.cSource(), /#error .*IOSR/);
  e.setParam('DFSDM', 'flt0_mode', 'Regular');
  for (const [order, max] of [['Sinc4', 215], ['Sinc5', 73]]) {
    e.setParam('DFSDM', 'flt0_order', order);
    e.setParam('DFSDM', 'flt0_fosr', max + 1);
    e.compute();
    assert.match(e.cSource(), /#error .*oversampling/);
    e.setParam('DFSDM', 'flt0_fosr', max);
    assert.ok(initBody(e, 'DFSDM').includes(`DFSDM_FltOverSample = ${max};`));
    assert.ok(!e.E.issues.DFSDM);
  }
});

test('H417 CAN separates software predicates and hardware FIFO0 banks', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (const [pid, bank] of [['CAN1', 0], ['CAN2', 14], ['CAN3', 29]]) {
    e.setSetting(pid, 'Mode', 'Normal');
    assert.doesNotMatch(initBody(e, pid), /FCTLR/);
    e.setParam(pid, 'rx_filter', 'Software');
    e.setParam(pid, 'rx_std', 291);
    assert.match(initBody(e, pid), /FR2 = 0x00000000U/);
    assert.ok(e.cHeader().includes(`WCHCube_${pid}_Accept`));
    assert.match(e.cHeader(), /StdId \^ 0x00000123U\) & 0x000007FFU/);
    e.setParam(pid, 'rx_filter', 'Hardware');
    const body = initBody(e, pid);
    assert.ok(body.includes(`sFilterRegister[${bank}].FR1 = 0x24600000U`));
    assert.match(body, /FR2 = 0xFFE00004U/);
    assert.ok(e.E.resourceIssues.some(i => i.text.includes('Revision A')));
    assert.ok(!e.cHeader().includes(`WCHCube_${pid}_Accept`));
    if (pid === 'CAN3') assert.match(body, /FSCFGR_CAN3 \|= 0x00000002U/);
    e.setParam(pid, 'rx_format', 'Extended');
    e.setParam(pid, 'rx_ext', 536870911);
    e.setParam(pid, 'rx_ext_mask', 0);
    assert.match(initBody(e, pid), /FR1 = 0xFFFFFFFCU;[\s\S]*FR2 = 0x00000004U/);
  }
});

test('H417 performance limits apply to solving and project reload without changing normal limits', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setClock({ sys: 'ETH_PLL_CLK', pre: { CORE1: 1, HB: 4 } });
  assert.ok(e.clockCalc().over.includes('CORE1'));
  e.setClock({ performance: true });
  assert.ok(!e.clockCalc().over.includes('CORE1'));
  const active = e.clockForMode(e.M.clock, e.S.clock);
  assert.equal(active.prescalers[e.hclkTap(active)].max_mhz, 200);
  assert.equal(e.clockTargetMax(active, 'HB'), 150);
  assert.equal(e.M.clock.prescalers[e.hclkTap(active)].max_mhz, 160);
  e.setClock({ pre: { HB: 2 } });
  assert.ok(e.clockCalc().over.includes('HB'));
  const saved = e.projectSerialize();
  e.setClock({ performance: false });
  e.projectApply(saved);
  assert.equal(e.S.clock.performance, true);
  const choice = e.solveClock({ CORE1: 400, HB: 200 });
  assert.ok(choice && !choice.exact);
  e.setClock(choice.patch);
  assert.ok(e.clockCalc().HCLK <= 150);
  e.setClock({ performance: false });
  const normal = e.solveClock({ HB: 160 });
  assert.equal(normal.got.HB, 150);
  assert.ok(!e.solveClock({ CORE1: 500 })?.exact);
});

test('H417 performance startup requires board confirmation and configures VDDK on HSI', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setClock({ performance: true });
  const solution = e.solveClock({ CORE1: 500 });
  assert.ok(solution?.exact);
  e.setClock(solution.patch);
  assert.equal(e.clockCalc().HCLK, 125);
  assert.match(initBody(e, 'RCC'), /#error .*Confirm the internal VDDK/);
  assert.throws(() => e.setClock({ performanceConfirmed: 'true' }));
  e.setClock({ performanceConfirmed: true });
  e.projectApply(e.projectSerialize());
  const body = initBody(e, 'RCC');
  assert.doesNotMatch(body, /#error/);
  assert.match(body, /RCC_SWS[\s\S]*SYS_CFGR0_BASE[\s\S]*\*sysCfg = \(\*sysCfg & ~0x00000070U\) \| 0x00000050U;[\s\S]*RCC->CTLR \|= RCC_ETH_PLLON[\s\S]*FLASH_ACTLR_LATENCY_HCLK_DIV2[\s\S]*RCC_SWS/);
  e.setClock({ sys: 'PLLCLK', pllMul: 16, pllPre: 1, pre: { HB: 2 } });
  assert.equal(e.clockCalc().HCLK, 200);
  assert.match(e.rccStartupIssue(e.clockCalc()), /150 MHz/);
  assert.match(e.clockSummaryMarkdown(), /Firmware blocked: .*150 MHz/);
  assert.match(initBody(e, 'RCC'), /#error .*Flash reads/);
  e.setClock({ performance: false, sys: 'HSI' });
  assert.doesNotMatch(initBody(e, 'RCC'), /SYS_CFGR0_BASE|#error/);
  e.setClock({ performance: true });
  assert.match(initBody(e, 'RCC'), /#error .*Confirm/);
});

test('H417 RCC timeout reports the failed stage and stops peripheral initialization', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setClock({ sys: 'HSE', performance: true, performanceConfirmed: true });
  const rcc = initBody(e, 'RCC');
  assert.doesNotMatch(rcc, /\bwhile\b/);
  assert.match(rcc, /if \(!rccWait\(&RCC->CTLR, RCC_HSERDY, RCC_HSERDY, "RCC_HSERDY set"\)\) return;/);
  assert.match(rcc, /if \(!rccWait\(sysCfg, [^;\n]+, "VDDK readback"\)\) return;/);
  const source = e.cSource();
  assert.match(source, /for \(uint32_t polls = 0; polls < [1-9]\d*U; \+\+polls\)[\s\S]*WCHCube_RCC_Error = stage;\s*return 0;/);
  assert.match(source, /WCHCube_RCC_Init\(\);\s*if \(WCHCube_RCC_Error\) return;\s*WCHCube_GPIO_Init\(\);/);
  assert.match(e.cHeader(), /extern const char \*volatile WCHCube_RCC_Error/);
});

test('H417 Normal and Performance startup share the 150 MHz Flash read ceiling', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (const performance of [false, true]) {
    e.setClock({ performance, sys: 'PLLCLK', pllIn: 0, pllPre: 1, pllMul: 12.5,
      pre: { CORE1: 1, HB: 2 } });
    if (performance) e.setClock({ performanceConfirmed: true });
    assert.equal(e.clockCalc().HCLK, 156.25);
    assert.ok(!e.clockCalc().over.includes('HB')); // planning keeps the electrical limits
    assert.match(initBody(e, 'RCC'), /#error .*150 MHz.*Flash reads/);
    assert.match(e.clockSummaryMarkdown(), /Firmware blocked: .*150 MHz/);
    e.setClock({ pllMul: 12 });
    assert.equal(e.clockCalc().HCLK, 150);
    assert.doesNotMatch(initBody(e, 'RCC'), /#error/);
    assert.match(initBody(e, 'RCC'), /FLASH_ACTLR_LATENCY_HCLK_DIV2/);
    assert.doesNotMatch(e.clockSummaryMarkdown(), /Firmware blocked:/);
  }
});

test('H417 SerDes controller divides the raw PLL by 40 independently of MCO', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setSetting('RCC', 'Master Clock Output (MCO)', 'SERDES_PLL/16');
  for (const [mul, mhz] of [[50, 31.25], [56, 35]]) {
    e.setClock({ hse: 25, plls: { SERDES_PLL: { mul } } });
    const r = e.clockCalc();
    const [kernel, bus] = e.periphClocks('SERDES');
    assert.equal(kernel.freq, mhz);
    assert.equal(bus.freq, r.HCLK);
    assert.equal(r.SERDES_PLL_CLK, 25 * mul);
    assert.equal(r.MCO, 25 * mul / 16);
  }
});

test('H417 MCO drives PB0 AF0, starts the selected source and preserves ADC selection', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setClock({ preSrc: { ADC: 'ADC_PLL' } });
  const choices = ['SYSCLK', 'HSI', 'HSE', 'PLLCLK/2', 'UTMI clock', 'USBSS_PLL/2', 'ETH_PLL/8', 'SERDES_PLL/16'];
  const ready = [null, null, 'HSERDY', 'PLLRDY', 'USBHS_PLLRDY', 'USBSS_PLLRDY', 'ETH_PLLRDY', 'SERDES_PLLRDY'];
  for (const [index, choice] of choices.entries()) {
    e.setSetting('RCC', 'Master Clock Output (MCO)', choice);
    const c = initBody(e, 'RCC');
    const word = e.rccWord();
    assert.equal(word.value >>> 24 & 15, index + 4, choice);
    assert.equal(word.value >>> 31, 1);
    assert.equal(word.value >>> 23 & 1, choice === 'UTMI clock' ? 1 : 0);
    assert.ok(c.includes(`| 0x${word.value.toString(16).toUpperCase()}U;`), choice);
    if (ready[index]) assert.ok(c.includes(`rccWait(&RCC->CTLR, RCC_${ready[index]}, RCC_${ready[index]},`), choice);
    const gpio = initBody(e, 'GPIO');
    assert.ok(gpio.includes('GPIO_PinAFConfig(GPIOB, GPIO_PinSource0, GPIO_AF0);'));
    assert.ok(gpio.includes('GPIO_Mode_AF_PP') && gpio.includes('GPIO_Speed_Very_High'));
  }
  e.setGpioField('PB0', 'speed', 'High');
  assert.ok(initBody(e, 'GPIO').includes('GPIO_Speed_High'));
  e.setSetting('RCC', 'Master Clock Output (MCO)', 'Disable');
  assert.ok(!initBody(e, 'GPIO').includes('GPIO_PinAFConfig(GPIOB, GPIO_PinSource0'));
  assert.equal(e.rccWord().value >>> 24 & 15, 0);
});

test('H417 USART diagnostics follow HCLK and the EVT intermediate divider precision', () => {
  const e = fresh('CH32H417');
  for (const pid of ['USART1', 'USART8']) {
    e.setSetting(pid, 'Mode', 'Asynchronous');
    e.setParam(pid, 'baud', 1350000);
    assert.equal(e.usartBaud(pid).brr, 18); // EVT: 1.15 * 16, not round(25 MHz / 1.35 MBd)
    e.setParam(pid, 'baud', 1562500);
    assert.equal(e.usartBaud(pid).actual, 1562500);
    e.setParam(pid, 'baud', 1562501);
    e.compute();
    assert.equal(e.usartBaud(pid).actual, null);
    assert.ok(e.E.issues[pid].some(m => m.includes('HCLK/16 = 1562500 Bd')));
    e.setClock({ sys: 'PLLCLK' });
    e.compute();
    assert.ok(!e.E.issues[pid]?.some(m => m.includes('sampling limit')));
    e.setClock({ sys: 'HSI' });
    e.setSetting(pid, 'Mode', 'Disable');
    e.compute();
    assert.ok(!e.E.issues[pid]?.some(m => m.includes('sampling limit')));
  }
});

test('H417 USART preview rejects rates that overflow the 16-bit BRR', () => {
  const e = fresh('CH32H417');
  for (const pid of ['USART1', 'USART8']) {
    e.setSetting(pid, 'Mode', 'Asynchronous');
    e.setParam(pid, 'baud', 381);
    e.compute();
    const invalid = e.usartBaud(pid);
    assert.equal(invalid.requested, 381);
    assert.equal(invalid.brr, null);
    assert.equal(invalid.actual, null);
    assert.equal(invalid.errorPct, null);
    assert.match(invalid.note, /BRR .* exceeds 16-bit maximum/);
    assert.equal(e.paramValue(pid, 'baud'), 381);
    assert.ok(e.E.issues[pid].some(m => m.includes('exceeds 16-bit maximum')));

    e.setParam(pid, 'baud', 382);
    e.compute();
    assert.equal(e.usartBaud(pid).brr, 0xFFA5);
    assert.equal(e.usartBaud(pid).actual, 382);
    assert.ok(!e.E.issues[pid]?.some(m => m.includes('exceeds 16-bit maximum')));
  }
});

test('H417 restricts the encoded PPRE2 bits on both ADC paths only for active TIM1/8/9/10', () => {
  const e = fresh('CH32H417', 'QFN128');
  const blocked = () => {
    e.compute();
    const problem = e.E.issues.RCC?.some(m => m.includes('PPRE2=')) || false;
    assert.equal(/#error .*PPRE2=/.test(e.cSource()), problem);
    return problem;
  };
  for (const pid of ['TIM1', 'TIM8', 'TIM9', 'TIM10', 'TIM2']) {
    e.loadMcu('CH32H417');
    e.setSetting(pid, 'Channel1', 'PWM Generation CH1');
    for (const div of [1, 2, 4, 8, 16]) {
      e.setClock({ pre: { PPRE2: div } });
      assert.equal(blocked(), pid !== 'TIM2' && div > 2, `${pid} /${div}`);
    }
    e.setSetting(pid, 'Channel1', 'Disable');
    assert.equal(blocked(), false);
  }
  e.setSetting('TIM1', 'Channel1', 'PWM Generation CH1');
  e.setClock({ preSrc: { ADC: 'ADC_PLL' } });
  for (const div of [9, 10, 11, 12, 13, 36]) {
    e.setClock({ pre: { ADC_PLL: div } });
    assert.equal(blocked(), [10, 11, 12, 36].includes(div));
  }
});

test('H417 shares one handler per enabled EXTI group and acknowledges only assigned lines', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (const pin of ['PB0', 'PA7', 'PA8']) e.assignSignal(pin, { gpio: 'GPIO_EXTI' });
  e.setNvicVector('EXTI7_0', { enabled: true });
  e.compute();
  const c = e.cSource();
  assert.equal(c.split('void EXTI7_0_IRQHandler(void)\n{').length, 2);
  assert.ok(!c.includes('void EXTI15_8_IRQHandler('));
  for (const line of [0, 7]) {
    const check = c.indexOf(`EXTI_GetITStatus(EXTI_Line${line})`);
    const clear = c.indexOf(`EXTI_ClearITPendingBit(EXTI_Line${line});`);
    assert.ok(check >= 0 && clear > check && c.indexOf(`USER CODE BEGIN EXTI_Line${line}`) > clear);
  }
  assert.equal(c.split('EXTI_GetITStatus(').length, 3);
  e.setNvicVector('EXTI15_8', { enabled: true });
  e.assignSignal('PA0', { gpio: 'GPIO_EXTI' });
  e.compute();
  const handlers = e.generatedIrqHandlers(e.nvicVectors());
  assert.deepEqual([...handlers.get('EXTI7_0_IRQHandler').flags.keys()], ['EXTI_Line7']);
  assert.ok(e.cSource().includes('EXTI_GetITStatus(EXTI_Line8)'));
  const doc = e.projectFiles().find(f => f.path === 'README.md').text;
  assert.ok(doc.includes('-DWCHCUBE_EXTERNAL_EXTI15_8_IRQHandler'));
  assert.ok(!doc.includes('Provide EXTI7_0_IRQHandler'));
});

test('H417 routes unique EXTI inputs after enabling AFIO and applies the selected edge', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.assignSignal('PA8', { gpio: 'GPIO_EXTI' });
  e.assignSignal('PB0', { gpio: 'GPIO_EXTI' });
  const macros = { 'Rising edge': 'Rising', 'Falling edge': 'Falling', 'Both edges': 'Rising_Falling' };
  assert.deepEqual(e.extiEdgeChoices().sort(), Object.keys(macros).sort());
  for (const [edge, macro] of Object.entries(macros)) {
    e.setSetting('EXTI', 'EXTI trigger edge', edge);
    assert.equal(e.extiDefaultEdge(), edge);
    const c = initBody(e, 'GPIO');
    assert.match(c, /RCC_HB2Periph_AFIO[\s\S]*GPIO_EXTILineConfig\(GPIO_PortSourceGPIOB, GPIO_PinSource0\);/);
    assert.ok(c.includes('GPIO_EXTILineConfig(GPIO_PortSourceGPIOA, GPIO_PinSource8);'));
    assert.ok(c.includes('exti.EXTI_Line = EXTI_Line0 | EXTI_Line8;'));
    assert.ok(c.includes(`exti.EXTI_Trigger = EXTI_Trigger_${macro};`));
    assert.match(c, /EXTI_LineCmd = ENABLE;\s*EXTI_Init\(&exti\);/);
  }
  e.assignSignal('PA0', { gpio: 'GPIO_EXTI' });
  assert.deepEqual(e.extiRoutes(), [{ bit: 8, pin: 'PA8' }]);
  assert.ok(!initBody(e, 'GPIO').includes('GPIO_PinSource0'));
});

test('H417 shares each EXTI line across ports and separates the two vector groups', () => {
  const e = fresh('CH32H417', 'QFN128');
  const groups = () => {
    e.compute();
    return e.nvicVectors().filter(v => v.lines && v.available).map(v => v.name).sort();
  };
  e.assignSignal('PA7', { gpio: 'GPIO_EXTI' });
  assert.deepEqual(groups(), ['EXTI7_0']);
  e.assignSignal('PB7', { gpio: 'GPIO_EXTI' });
  e.assignSignal('PA8', { gpio: 'GPIO_EXTI' });
  assert.deepEqual(groups(), ['EXTI15_8']);
  assert.ok(e.E.resourceIssues.some(i => i.kind === 'exti' && i.line === 'EXTI7'));
  assert.deepEqual(e.extiVectorsNeeded().map(r => r.vector.name), ['EXTI15_8']);
  assert.ok(!e.E.resourceIssues.some(i => i.kind === 'nvic' && i.text.includes('EXTI7_0')));
  e.resetPin('PA7');
  e.resetPin('PB7');
  assert.deepEqual(groups(), ['EXTI15_8']);
  assert.ok(!e.E.resourceIssues.some(i => i.kind === 'exti'));
});

test('H417 EXTI edges group identical masks, keep overrides across save, and inherit on reset', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (const pin of ['PB0', 'PA7', 'PA8']) e.assignSignal(pin, { gpio: 'GPIO_EXTI' });
  e.setSetting('EXTI', 'EXTI trigger edge', 'Both edges');
  for (const pin of ['PB0', 'PA7']) e.setGpioField(pin, 'exti_edge', 'Falling edge');
  assert.throws(() => e.setGpioField('PA8', 'exti_edge', 'Invalid'), /Unknown EXTI edge/);

  const groups = () => [...initBody(e, 'GPIO').matchAll(/EXTI_Line = ([^;]+);[\s\S]*?EXTI_Trigger = ([^;]+);/g)]
    .map(([, lines, edge]) => [lines, edge]);
  const falling = ['EXTI_Line0 | EXTI_Line7', 'EXTI_Trigger_Falling'];
  assert.deepEqual(groups(), [falling, ['EXTI_Line8', 'EXTI_Trigger_Rising_Falling']]);
  const saved = e.projectSerialize();
  e.loadMcu('CH32V003');
  e.projectApply(saved);
  e.setSetting('EXTI', 'EXTI trigger edge', 'Rising edge');
  assert.deepEqual(groups(), [falling, ['EXTI_Line8', 'EXTI_Trigger_Rising']]);
  e.setGpioField('PB0', 'exti_edge', '');
  assert.deepEqual(groups(), [
    ['EXTI_Line0 | EXTI_Line8', 'EXTI_Trigger_Rising'], ['EXTI_Line7', 'EXTI_Trigger_Falling'],
  ]);
  const invalid = jsyaml.load(e.projectSerialize());
  invalid.gpio_settings.PA7.exti_edge = 'Invalid';
  const imported = e.projectApply(jsyaml.dump(invalid));
  assert.ok(imported.warnings.some(w => w.includes('PA7: EXTI edge "Invalid"')));
  assert.equal(jsyaml.load(e.projectSerialize()).gpio_settings.PA7.exti_edge, undefined);
  assert.deepEqual(groups(), [['EXTI_Line0 | EXTI_Line7 | EXTI_Line8', 'EXTI_Trigger_Rising']]);
});

test('H417 EXTI status follows routed pins, not the default edge setting', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setSetting('EXTI', 'EXTI trigger edge', 'Both edges');
  e.compute();
  assert.equal(e.E.status.EXTI, '');
  e.setSetting('EXTI', 'EXTI trigger edge', 'Rising edge');
  e.assignSignal('PB0', { gpio: 'GPIO_EXTI' });
  e.setNvicVector('EXTI7_0', { enabled: true });
  e.compute();
  assert.equal(e.E.status.EXTI, 'ok');
});

test('H417 project round trip keeps EXTI inputs, trigger and both interrupt groups', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (const pin of ['PB0', 'PA8']) e.assignSignal(pin, { gpio: 'GPIO_EXTI' });
  e.setSetting('EXTI', 'EXTI trigger edge', 'Both edges');
  for (const name of ['EXTI7_0', 'EXTI15_8']) e.setNvicVector(name, { enabled: true });
  const saved = e.projectSerialize();
  e.loadMcu('CH32V003');
  e.projectApply(saved);
  assert.deepEqual(e.gpioPlan().filter(p => p.signal === 'GPIO_EXTI').map(p => [p.pin, p.mode]),
    [['PA8', 'Input'], ['PB0', 'Input']]);
  assert.equal(e.S.periph.EXTI.settings['EXTI trigger edge'], 'Both edges');
  assert.deepEqual(e.nvicVectors().filter(v => v.lines && v.enabled).map(v => v.name).sort(),
    ['EXTI15_8', 'EXTI7_0']);
});

function initBody(e, pid) {
  e.compute();
  const source = e.cSource().replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  const match = source.match(new RegExp(`void WCHCube_${pid}_Init\\(void\\)\\s*\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(match, `missing ${pid} initialization`);
  return match[1];
}

function checkModes(e, pid, setting, cases) {
  for (const [choice, fields] of Object.entries(cases)) {
    e.setSetting(pid, setting, choice);
    const body = initBody(e, pid);
    for (const [member, expected] of Object.entries(fields)) {
      const assignments = [...body.matchAll(new RegExp(`\\.${member}\\s*=\\s*([^;]+);`, 'g'))];
      assert.deepEqual(assignments.map(m => m[1].trim()), [expected], `${pid} ${choice}: ${member}`);
    }
  }
}

test('H417 CAN modes select BTIMR bits and refuse contradictory saved parameters', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (const pid of ['CAN1', 'CAN2', 'CAN3']) {
    checkModes(e, pid, 'Mode', {
      Silent: { CAN_Mode: 'CAN_Mode_Silent' },
      'Loopback and Silent': { CAN_Mode: 'CAN_Mode_Silent_LoopBack' },
      Loopback: { CAN_Mode: 'CAN_Mode_LoopBack' },
      Normal: { CAN_Mode: 'CAN_Mode_Normal' },
    });
    e.setSetting(pid, 'Mode', 'Disable');
  }
  e.setSetting('CAN1', 'Mode', 'Silent');
  e.setParam('CAN1', 'mode', 'Normal');
  e.projectApply(e.projectSerialize());
  e.compute();
  assert.match(e.cSource(), /#error .*CAN1.*Silent.*Normal/);
});

test('H417 PWM selects only the requested outputs and restores both bits on undo', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (const pid of ['TIM1', 'TIM8']) {
    checkModes(e, pid, 'Channel1', {
      'PWM Generation CH1 CH1N': { TIM_OutputState: 'TIM_OutputState_Enable', TIM_OutputNState: 'TIM_OutputNState_Enable' },
      'PWM Generation CH1': { TIM_OutputState: 'TIM_OutputState_Enable', TIM_OutputNState: 'TIM_OutputNState_Disable' },
    });
    e.undo();
    assert.match(initBody(e, pid), /\.TIM_OutputNState = TIM_OutputNState_Enable;/);
  }
  checkModes(e, 'TIM1', 'Channel1', {
    'PWM Generation CH1N only': { TIM_OutputState: 'TIM_OutputState_Disable', TIM_OutputNState: 'TIM_OutputNState_Enable' },
  });
});

test('H417 USART directions, clock and handshake follow the selected mode', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (let i = 1; i <= 8; i++) {
    const pid = `USART${i}`;
    checkModes(e, pid, 'Mode', {
      Asynchronous: { USART_Mode: 'USART_Mode_Rx | USART_Mode_Tx' },
      'Transmit only': { USART_Mode: 'USART_Mode_Tx' },
      'Receive only': { USART_Mode: 'USART_Mode_Rx' },
      Synchronous: { USART_Clock: 'USART_Clock_Enable' },
    });
    e.setSetting(pid, 'Hardware Flow Control', 'CTS/RTS');
    assert.match(initBody(e, pid), /USART_HardwareFlowControl_RTS_CTS/);
    e.setSetting(pid, 'Mode', 'Disable');
  }
});

test('H417 SPI role, direction and NSS do not inherit zeroed slave defaults', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (const pid of ['SPI1', 'SPI2', 'SPI3', 'SPI4']) {
    checkModes(e, pid, 'Mode', {
      'Full-Duplex Master': { SPI_Mode: 'SPI_Mode_Master', SPI_NSS: 'SPI_NSS_Soft' },
      'Half-Duplex Slave': { SPI_Mode: 'SPI_Mode_Slave', SPI_Direction: 'SPI_Direction_1Line_Rx' },
      [Number(pid.at(-1)) < 3 ? 'Receive Only Master' : 'Receive only Master']: { SPI_Direction: 'SPI_Direction_2Lines_RxOnly' },
    });
    e.setSetting(pid, 'Hardware NSS Signal', 'Hardware NSS Output');
    assert.ok(initBody(e, pid).includes(`SPI_SSOutputCmd(${pid}, ENABLE);`));
    e.setSetting(pid, 'Mode', 'Disable');
  }
});

test('H417 SMBus requires a role instead of silently producing I2C', () => {
  const e = fresh('CH32H417', 'QFN128');
  for (const pid of ['I2C1', 'I2C2', 'I2C3', 'I2C4']) {
    e.setSetting(pid, 'Mode', 'SMBus');
    assert.match(initBody(e, pid), /#error .*SMBus Device or SMBus Host/);
    assert.ok(e.E.resourceIssues.some(i => i.owners.includes(pid) && i.severity === 'conflict' && /SMBus Host/.test(i.text)));
    checkModes(e, pid, 'Mode', {
      'SMBus Device': { I2C_Mode: 'I2C_Mode_SMBusDevice' },
      'SMBus Host': { I2C_Mode: 'I2C_Mode_SMBusHost' },
      I2C: { I2C_Mode: 'I2C_Mode_I2C' },
    });
    e.setSetting(pid, 'Mode', 'Disable');
  }
});

test('H417 HSADC uses CLKDIV + 1 and separates steady-state timing from first conversion setup', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setClock({ sys: 'SERDES_PLL/2', plls: { SERDES_PLL: { mul: 32 } }, pre: { CORE1: 1, HB: 4 } });
  e.setSetting('HSADC', 'Mode', 'Enabled');
  e.setParam('HSADC', 'firstcycle', '11');
  e.setParam('HSADC', 'clkdiv', 3);
  const issues = () => e.compute().resourceIssues.filter(i => i.owners.includes('HSADC') && /typical operating/.test(i.text));
  assert.deepEqual(e.hsadcTiming(), { inputMhz: 400, div: 4, clockMhz: 100, conversionNs: 50, msps: 20, warning: null });
  assert.deepEqual(issues(), []);
  assert.match(e.clockSummaryMarkdown(), /\| HSADC steady-state conversion \| 5 converter clocks \| 50 ns \(20 MSPS\) \|/);
  assert.match(initBody(e, 'HSADC'), /HSADC_ClockDivision = 3;/);

  e.setClock({ preSrc: { HSADC: 'ETH_PLL_CLK' } });
  assert.equal(e.hsadcTiming().clockMhz, 125);
  assert.ok(issues().some(i => i.severity === 'warning'));
  assert.doesNotMatch(e.cSource(), /#error.*HSADC converter clock/);
  e.setClock({ preSrc: { HSADC: 'USBHS_PLL_CLK' } });
  e.setParam('HSADC', 'clkdiv', 4);
  assert.equal(e.hsadcTiming().clockMhz, 96);
  assert.deepEqual(issues(), []);
  assert.match(e.cSource(), /RCC->CTLR \|= RCC_USBHS_PLLON;[\s\S]*RCC_USBHS_PLLRDY[\s\S]*HSADC_ClockDivision = 4;/);
  e.setParam('HSADC', 'clkdiv', 63);
  assert.equal(e.hsadcTiming().clockMhz, 7.5);
  e.setParam('HSADC', 'clkdiv', 0);
  assert.equal(e.hsadcTiming().clockMhz, 480);
  e.setSetting('HSADC', 'Mode', 'Disable');
  assert.deepEqual(issues(), []);
});

test('H417 GPHA configures HB dead time without borrowing the LTDC pixel clock', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setSetting('GPHA', 'Mode', 'Enabled');
  const sys = 'SERDES_PLL/2';
  e.setClock({ sys, plls: { SERDES_PLL: { mul: 32 } }, pre: { CORE1: 1, HB: 4, LTDC: 16 },
    preSrc: { LTDC: 'SERDES_PLL clock / 2' } });
  assert.equal(e.periphClockMhz('GPHA'), 100);
  assert.equal(e.clockCalc().LTDC, 25);
  assert.doesNotMatch(initBody(e, 'GPHA'), /GPHA_DeadTimeConfig/);
  e.setParam('GPHA', 'hb_deadtime', 'Enabled');
  e.setParam('GPHA', 'hb_deadtime_cycles', 255);
  assert.match(initBody(e, 'GPHA'), /RCC_HB2PeriphClockCmd\(RCC_HB2Periph_GPHA, ENABLE\);[\s\S]*GPHA_DeadTimeConfig\(255, ENABLE\);/);
  assert.match(e.clockSummaryMarkdown(), /\| GPHA HB master dead time \| 255 HCLK cycles \| 2550 ns \|/);
  e.setClock({ pre: { CORE1: 2 } });
  assert.match(e.clockSummaryMarkdown(), /\| GPHA HB master dead time \| 255 HCLK cycles \| 5100 ns \|/);
});

test('H417 LTDC output checks pixel frequency after both dividers and only with the CLK pin enabled', () => {
  const e = fresh('CH32H417', 'QFN128');
  const issues = () => e.compute().resourceIssues.filter(i => i.kind === 'clock' && i.owners.includes('LTDC'));
  e.setClock({ plls: { SERDES_PLL: { mul: 32 } }, preSrc: { LTDC: 'SERDES_PLL clock / 2' }, pre: { LTDC: 1 } });
  assert.deepEqual(issues(), []);
  e.setSetting('LTDC', 'Sync and clock', 'Enabled');
  assert.equal(e.clockCalc().LTDC, 400);
  assert.equal(e.ltdcOutputIssue().severity, 'conflict');
  assert.ok(issues().some(i => i.severity === 'conflict' && /200 MHz/.test(i.text)));
  assert.match(e.cSource(), /#error "WCHCube: LTDC pixel clock exceeds/);
  assert.match(e.clockSummaryMarkdown(), /Out of specification:.*LTDC output/);
  e.setClock({ pre: { LTDC: 2 } });
  assert.equal(e.clockCalc().LTDC, 200);
  assert.ok(issues().some(i => i.severity === 'warning' && /supply and load/.test(i.text)));
  assert.doesNotMatch(e.cSource(), /#error "WCHCube: LTDC/);
  e.setClock({ hse: 27.5, pre: { LTDC: 8 } });
  assert.equal(e.clockCalc().LTDC, 55);
  assert.deepEqual(issues(), []);
  assert.match(e.cSource(), /RCC->CTLR \|= RCC_SERDES_PLLON;[\s\S]*RCC_SERDES_PLLRDY[\s\S]*RCC_HB2PeriphClockCmd\(RCC_HB2Periph_LTDC, ENABLE\)/);
});

test('H417 RTC gates both interfaces, synchronizes writes and preserves a retained domain', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setSetting('RTC', 'Wakeup', 'Output on RTC pin');
  const body = initBody(e, 'RTC');
  assert.match(body, /RCC_HB1PeriphClockCmd\(RCC_HB1Periph_PWR \| RCC_HB1Periph_BKP, ENABLE\);/);
  assert.match(body, /source != RCC_RTCSEL_NOCLOCK && source != RCC_RTCCLKSource_LSI\) return;/);
  assert.match(body, /PWR_BackupAccessCmd\(ENABLE\);[\s\S]*LSIRDY[\s\S]*RCC_RTCCLKConfig[\s\S]*RCC_RTCCLKCmd[\s\S]*RTC_WaitForSynchro/);
  assert.match(body, /if \(source == RCC_RTCSEL_NOCLOCK\) \{\s*RTC_SetPrescaler\(40000\);\s*RTC_WaitForLastTask\(\);\s*RTC_SetAlarm\(0\);\s*RTC_WaitForLastTask\(\);\s*\}/);
  assert.doesNotMatch(body, /BackupReset|BKP_DeInit|RTC_SetCounter/);
});

test('H417 RTC clock selections use the documented sources and require external clocks in RCC', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setSetting('RTC', 'Clock source', 'HSE/512');
  e.compute();
  assert.match(e.rtcClockIssue(), /High Speed Clock/);
  assert.ok(e.E.resourceIssues.some(i => i.severity === 'conflict' && i.owners.includes('RTC') && /High Speed Clock/.test(i.text)));
  assert.match(initBody(e, 'RTC'), /#error "WCHCube RTC:/);
  e.setSetting('RCC', 'High Speed Clock (HSE)', 'Crystal / ceramic resonator');
  assert.equal(e.rtcClock().div, 512);
  assert.equal(e.periphClocks('RTC')[0].freq, 25 / 512);
  assert.match(initBody(e, 'RTC'), /RCC_FLAG_HSERDY[\s\S]*RCC_RTCCLKConfig\(RCC_RTCCLKSource_HSE_Div512\)/);
  assert.doesNotMatch(initBody(e, 'RTC'), /RCC_[HL]S[EI]Config|RCC_LSICmd|BackupReset/);

  e.setSetting('RTC', 'Clock source', 'LSE');
  assert.match(e.rtcClockIssue(), /Low Speed Clock/);
  e.setSetting('RCC', 'Low Speed Clock (LSE)', 'BYPASS clock source');
  e.setParam('RTC', 'prescaler', 32767);
  assert.equal(e.periphClocks('RTC')[0].freq, 32.768);
  assert.match(initBody(e, 'RTC'), /RCC_LSEConfig\(RCC_LSE_Bypass\)[\s\S]*RCC_FLAG_LSERDY[\s\S]*RCC_RTCCLKConfig\(RCC_RTCCLKSource_LSE\)[\s\S]*RTC_SetPrescaler\(32767\)/);
  assert.match(e.clockSummaryMarkdown(), /\| RTCCLK \| LSE \| 32\.768 kHz \|/);
  const saved = e.projectSerialize();
  e.setSetting('RTC', 'Clock source', 'Disable');
  assert.deepEqual(e.projectApply(saved).warnings, []);
  assert.equal(e.S.periph.RTC.settings['Clock source'], 'LSE');

  e.setSetting('RTC', 'Clock source', 'LSI');
  for (const pid of ['RTC', 'IWDG']) {
    const clk = e.periphClocks(pid)[0];
    assert.equal(clk.freq, 40);
    assert.equal(clk.unit, 'kHz');
    assert.match(clk.detail, /typical; 25.60 kHz/);
  }
  assert.match(e.clockSummaryMarkdown(), /\| LSI \| 25.60 kHz \| 40 kHz typical \|/);
});

test('H417 manual integration survives export without strict errors and excludes NAND from NORSRAM', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setProject({ variant: 'CH32H417QEU6' });
  e.setSetting('USBFS', 'Mode', 'Device (FS)');
  e.compute();
  assert.match(e.projectFiles().find(f => f.path === 'README.md').text, /Manual firmware steps[\s\S]*USBFS:.*pull-up/);
  assert.equal(e.cComplaints().length, 0);
  e.setSetting('USBFS', 'Mode', 'Disable');
  e.toggleSetting('FMC', 'Chip select', 'NCE2 (NAND)', true);
  e.compute();
  assert.ok(!e.E.resourceIssues.some(i => i.kind === 'manual'));
  e.toggleSetting('FMC', 'Chip select', 'NE2', true);
  e.compute();
  assert.ok(e.E.resourceIssues.some(i => i.kind === 'manual' && /NE1.*NE2/.test(i.text)));
  e.setParam('FMC', 'bank', 'NE2');
  e.compute();
  assert.ok(!e.E.resourceIssues.some(i => i.kind === 'manual'));
});

test('H417 FMC presets select the NORSRAM bank and bus width together', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setSetting('FMC', 'Bus mode', '8080 LCD, 16-bit on CS2 (NE2)');
  const body = initBody(e, 'FMC');
  assert.match(body, /\.FMC_Bank = FMC_Bank1_NORSRAM2;/);
  assert.match(body, /\.FMC_MemoryDataWidth = FMC_MemoryDataWidth_16b;/);
  e.setSetting('FMC', 'Bus mode', 'Memory bus, 32-bit (D0-D31)');
  assert.match(initBody(e, 'FMC'), /\.FMC_MemoryDataWidth = FMC_MemoryDataWidth_32b;/);
});

test('H417 instance modes preserve compatible overrides and do not leak to adjacent channels', () => {
  const e = fresh('CH32H417', 'QFN128');
  e.setSetting('DFSDM', 'Channel 0', 'Internal clock');
  assert.match(initBody(e, 'DFSDM'), /DFSDM_InternalClkOut/);
  e.setChannelParam('DFSDM', 0, 'spiclksrc', 'Internal, falling');
  e.setSetting('DFSDM', 'Channel 1', 'External clock');
  e.projectApply(e.projectSerialize());
  assert.match(initBody(e, 'DFSDM'), /DFSDM_InternalHalfFall[\s\S]*DFSDM_ExternalClkIn/);
  checkModes(e, 'SAI', 'Block B', { Synchronous: { SAI_Synchro: 'SAI_Synchronous' } });
  checkModes(e, 'TIM5', 'Channel1', {
    'Output Compare CH1': { TIM_OCMode: 'TIM_OCMode_Timing' },
    'PWM Generation CH1': { TIM_OCMode: 'TIM_OCMode_PWM1' },
  });
});

test('H417 SDMMC width follows the selected bus through changes and reload', () => {
  const e = fresh('CH32H417', 'QFN128');
  checkModes(e, 'SDMMC', 'Mode', {
    'SD 4-bit': { SDMMC_BusWidth: 'SDMMC_BusWidth_4' },
    'SD 8-bit': { SDMMC_BusWidth: 'SDMMC_BusWidth_8' },
    'SD 1-bit': { SDMMC_BusWidth: 'SDMMC_BusWidth_1' },
  });
  e.undo();
  e.projectApply(e.projectSerialize());
  assert.match(initBody(e, 'SDMMC'), /\.SDMMC_BusWidth = SDMMC_BusWidth_8;/);
});
