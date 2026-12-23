import { assert, fresh, jsyaml, read, test } from './_harness.js';

function v317Routing(pkg) {
  const e = fresh();
  const { packages } = jsyaml.load(read('data/sources/V317/Datasheets/CH32V317_pin_map.yaml'));
  const { peripherals, codegen } = jsyaml.load(read('data/sources/V317/CH32V317-routing.yaml'));
  const pins = Object.fromEntries(Object.values(packages).flatMap(p => Object.values(p)).flat()
    .map(pin => [pin, { type: /^P[A-E]\d+$/.test(pin) ? 'io' : 'sys' }]));
  const settings = { name: 'Mode', choices: [{ name: 'Disable' }, { name: 'Enable', signals: ['TX', 'RX'] }] };
  peripherals.USART1.settings = [settings];
  e.loadMcu({
    mcu: { name: 'V317 routing fixture', default_package: pkg }, packages, pins, peripherals,
    codegen: { ...codegen, header: 'ch32v30x.h',
      gpio_clock: { fn: 'RCC_APB2PeriphClockCmd', port: 'RCC_APB2Periph_GPIO$PORT', afio: 'RCC_APB2Periph_AFIO' } },
    gpio: { input_modes: [{ name: 'No pull', macro: 'GPIO_Mode_IN_FLOATING' }],
      speeds: [{ name: '2 MHz', macro: 'GPIO_Speed_2MHz' }] },
  });
  return e;
}

test('V317 GPIO remaps both HSE pads once on QFN68 but not on LQFP100', () => {
  for (const pkg of ['QFN68', 'LQFP100']) {
    const e = v317Routing(pkg);
    e.setSetting('RCC', 'High Speed Clock (HSE)', pkg === 'LQFP100' ? 'Crystal / ceramic resonator' : 'Disable');
    e.compute();
    assert.doesNotMatch(e.cSource(), /GPIO_PinRemapConfig\(GPIO_Remap_PD0PD1/);
    for (const pin of ['PD0', 'PD1']) e.assignSignal(pin, { gpio: 'GPIO_Input' });
    e.compute();
    assert.ok(!e.E.resourceIssues.some(r => r.kind === 'pin-remap'));
    const c = e.cSource();
    const switches = [...c.matchAll(/GPIO_PinRemapConfig\(GPIO_Remap_PD0PD1, ENABLE\);/g)];
    assert.equal(switches.length, pkg === 'QFN68' ? 1 : 0);
    if (switches.length) {
      assert.match(c, /RCC_APB2Periph_AFIO[\s\S]*GPIO_PinRemapConfig\(GPIO_Remap_PD0PD1, ENABLE\);[\s\S]*GPIO_Init\(GPIOD,/);
    }
  }
});

test('V317 HSE bypass on QFN68 prevents even the adjacent PD1 from being remapped', () => {
  const e = v317Routing('QFN68');
  e.setSetting('RCC', 'High Speed Clock (HSE)', 'BYPASS clock source');
  e.assignSignal('PD1', { gpio: 'GPIO_Input' });
  e.compute();
  assert.equal(e.E.conflictList.length, 0, 'OSC_IN and PD1 are on different pads');
  assert.ok(e.E.resourceIssues.some(r => r.kind === 'pin-remap' && r.text.includes('PD0/PD1')));
  const c = e.cSource();
  assert.doesNotMatch(c, /GPIO_PinRemapConfig\(GPIO_Remap_PD0PD1|GPIO_Init\(GPIOD,/);
  assert.ok(e.cComplaints().some(i => i.text.includes('PD0/PD1 cannot be remapped')));
});

function v317Profile() {
  const load = name => jsyaml.load(read(`data/sources/V317/${name}.yaml`));
  const model = load('CH32V317-core');
  const routing = load('CH32V317-routing');
  ({ packages: model.packages } = load('Datasheets/CH32V317_pin_map'));
  model.pins = Object.fromEntries(Object.values(model.packages).flatMap(p => Object.values(p)).flat()
    .map(pin => [pin, { type: /^P[A-E]\d+$/.test(pin) ? 'io' : 'sys' }]));
  for (const [pid, peripheral] of Object.entries(model.peripherals)) {
    if (routing.peripherals[pid]) peripheral.remaps = routing.peripherals[pid].remaps;
  }
  model.codegen.remap = routing.codegen.remap;
  return model;
}

test('V317 HSI profile generates USART1 TX/RX and the exact remap writes', () => {
  const model = v317Profile();
  const routes = [
    ['PA9', 'PA10', []],
    ['PB6', 'PB7', ['GPIO_Remap_USART1']],
    ['PB15', 'PA8', ['GPIO_Remap_USART1_HighBit']],
    ['PA6', 'PA7', ['GPIO_Remap_USART1', 'GPIO_Remap_USART1_HighBit']],
  ];
  for (const pkg of ['QFN68', 'LQFP100']) for (const [remap, [tx, rx, macros]] of routes.entries()) {
    const e = fresh();
    e.loadMcu(model);
    e.setPackage(pkg);
    e.setSetting('USART1', 'Mode', 'Asynchronous');
    e.setRemap('USART1', remap);
    e.compute();
    assert.equal(e.clockCalc().HCLK, 8);
    assert.deepEqual(e.signalPins('USART1').pins, { TX: tx, RX: rx });
    const modes = Object.fromEntries(e.gpioPlan().map(({ pin, mode }) => [pin, mode]));
    assert.deepEqual(modes, { [tx]: 'Alternate Function Push Pull', [rx]: 'Input' });
    assert.deepEqual(e.cComplaints(), []);
    const c = e.cSource();
    assert.deepEqual([...c.matchAll(/GPIO_PinRemapConfig\((GPIO_Remap_USART1\w*), ENABLE\);/g)]
      .map(([, macro]) => macro), macros);
    assert.match(c, /GPIO_Mode = GPIO_Mode_AF_PP;/);
    assert.match(c, /GPIO_Mode = GPIO_Mode_IN_FLOATING;/);
    assert.match(c, /RCC_APB2PeriphClockCmd\([^;]*RCC_APB2Periph_USART1[^;]*;[\s\S]*USART_BaudRate = 115200;[\s\S]*USART_Init\(USART1,[^;]*;[\s\S]*USART_Cmd\(USART1, ENABLE\);/);
  }
});

test('V317 crystal PLL programs both RCC registers on HSI before switching to 144 MHz', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setSetting('USART1', 'Mode', 'Asynchronous');
  e.setClock({ sys: 'PLLCLK' });
  e.compute();
  const { SYSCLK, HCLK, PB1, PB2 } = e.clockCalc();
  assert.deepEqual({ SYSCLK, HCLK, PB1, PB2 }, { SYSCLK: 144, HCLK: 144, PB1: 72, PB2: 144 });
  assert.deepEqual(e.signalPins('RCC').pins, { OSC_IN: 'OSC_IN', OSC_OUT: 'OSC_OUT' });
  assert.deepEqual(e.cComplaints(), []);
  const c = e.cSource();
  const steps = [
    'RCC_SWS, 0x00000000U, "switch to HSI"',
    'RCC_PLLRDY, 0U, "RCC_PLLRDY clear"',
    'RCC_HSEConfig(RCC_HSE_ON);',
    'if (!rccWait(&RCC->CTLR, RCC_HSERDY, RCC_HSERDY, "RCC_HSERDY set")) return;',
    'RCC->CFGR2 = (RCC->CFGR2 & ~0x0001000FU) | 0x00000000U;',
    'RCC->CFGR0 = (RCC->CFGR0 & ~0x003D3FF0U) | 0x00010400U;',
    'RCC->CTLR |= RCC_PLLON;',
    'if (!rccWait(&RCC->CTLR, RCC_PLLRDY, RCC_PLLRDY, "RCC_PLLRDY set")) return;',
    'RCC->CFGR0 = (RCC->CFGR0 & ~0x00000003U) | 0x00000002U;',
    'RCC_SWS, 0x00000008U, "switch to configured SYSCLK"',
    'SystemCoreClockUpdate();',
  ];
  let at = -1;
  for (const step of steps) {
    at = c.indexOf(step, at + 1);
    assert.ok(at >= 0, `missing or out of order: ${step}`);
  }
  assert.match(c, /WCHCube_RCC_Init\(\);\s*if \(WCHCube_RCC_Error\) return;\s*\w+\(\);/);
});

test('V317 clock generation rejects overclocked APB1 and a disabled crystal feeding PLL', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setClock({ sys: 'PLLCLK', pre: { PB1: 1 } });
  assert.match(e.cSource(), /#error "WCHCube RCC: PB1 is outside its clock limits"/);
  e.setClock({ pre: { PB1: 2 } });
  e.setSetting('RCC', 'High Speed Clock (HSE)', 'Disable');
  assert.match(e.cSource(), /#error "WCHCube RCC: HSE is required by the clock tree but disabled in RCC"/);
});

test('V317 TIM2 time base uses the doubled clock only when APB1 is prescaled', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setSetting('TIM2', 'Time base', 'Enabled (no pins)');
  e.setClock({ sys: 'HSI', pre: { PB1: 1 } });
  assert.equal(e.periphClockMhz('TIM2'), 8);
  assert.equal(e.timerFrequency('TIM2').hz, 1000);
  e.setClock({ sys: 'HSI', pre: { PB1: 2 } });
  assert.equal(e.periphClockMhz('TIM2'), 4);
  assert.equal(e.timerFrequency('TIM2').hz, 1000);
  e.setClock({ sys: 'PLLCLK' });
  assert.equal(e.periphClockMhz('TIM2'), 72);
  assert.equal(e.timerFrequency('TIM2').hz, 18000);
  e.compute();
  assert.deepEqual(e.gpioPlan(), []);
  const c = e.cSource();
  assert.match(c, /RCC_APB1PeriphClockCmd\(RCC_APB1Periph_TIM2, ENABLE\);[\s\S]*TIM_TimeBaseInit\(TIM2,/);
  assert.doesNotMatch(c, /TIM_OC[1-4]Init\(TIM2|TIM_Cmd\(TIM2, ENABLE\)/);
});

test('V317 TIM2 PWM claims remapped pins and configures all four channels before starting', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setRemap('TIM2', 2);
  for (const n of [1, 2, 3, 4]) e.setSetting('TIM2', `Channel${n}`, `PWM Generation CH${n}`);
  e.setChannelParam('TIM2', 3, 'pulse', 250);
  e.setParam('TIM2', 'start', 'Yes');
  e.compute();
  assert.deepEqual(e.signalPins('TIM2').pins, { CH1_ETR: 'PA0', CH2: 'PA1', CH3: 'PB10', CH4: 'PB11' });
  assert.equal(e.timerDuty('TIM2', 3), 25);
  assert.deepEqual(e.cComplaints(), []);
  const c = e.cSource();
  assert.match(c, /GPIO_PinRemapConfig\(GPIO_PartialRemap2_TIM2, ENABLE\);[\s\S]*GPIO_Init/);
  assert.deepEqual([...c.matchAll(/TIM_OC([1-4])Init\(TIM2,/g)].map(([, n]) => n), ['1', '2', '3', '4']);
  assert.match(c, /TIM_Pulse = 250;[^}]*TIM_OC3Init\(TIM2,[\s\S]*TIM_Cmd\(TIM2, ENABLE\);/);
});

test('V317 TIM2 channels switch between PWM and direct capture without changing their remap', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setRemap('TIM2', 2);
  e.setSetting('TIM2', 'Channel3', 'PWM Generation CH3');
  e.setSetting('TIM2', 'Channel4', 'PWM Generation CH4');
  e.compute();
  const mode = pin => e.gpioPlan().find(row => row.pin === pin)?.mode;
  assert.equal(mode('PB10'), 'Alternate Function Push Pull');

  e.setSetting('TIM2', 'Channel3', 'Input Capture direct mode');
  e.setChannelParam('TIM2', 3, 'icpolarity', 'Falling');
  e.setChannelParam('TIM2', 3, 'icprescaler', 'DIV4');
  e.setChannelParam('TIM2', 3, 'icfilter', 5);
  e.compute();
  assert.equal(mode('PB10'), 'Input');
  assert.equal(mode('PB11'), 'Alternate Function Push Pull');
  assert.deepEqual(e.cComplaints(), []);
  const c = e.cSource();
  assert.match(c, /GPIO_Pin = GPIO_Pin_10;[^}]*GPIO_Mode = GPIO_Mode_IN_FLOATING;/);
  assert.match(c, /GPIO_Pin = GPIO_Pin_11;[^}]*GPIO_Mode = GPIO_Mode_AF_PP;/);
  assert.match(c, /TIM_Channel = TIM_Channel_3;[^}]*TIM_ICInit\(TIM2,/);
  assert.match(c, /TIM_ICPolarity = TIM_ICPolarity_Falling;[^}]*TIM_ICSelection = TIM_ICSelection_DirectTI;[^}]*TIM_ICPrescaler = TIM_ICPSC_DIV4;[^}]*TIM_ICFilter = 5;/);
  assert.match(c, /TIM_OC4Init\(TIM2,/);
  assert.doesNotMatch(c, /TIM_OC3Init\(TIM2,/);

  e.setSetting('TIM2', 'Channel3', 'PWM Generation CH3');
  e.compute();
  assert.equal(mode('PB10'), 'Alternate Function Push Pull');
  assert.doesNotMatch(e.cSource(), /TIM_ICInit\(TIM2,/);
});

test('V317 TIM2 ETR replaces CH1 capture and leaves other channels available', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setClock({ sys: 'PLLCLK' });
  e.setRemap('TIM2', 3);
  e.setSetting('TIM2', 'Channel1', 'Input Capture direct mode');
  e.setSetting('TIM2', 'Channel3', 'PWM Generation CH3');
  e.setParam('TIM2', 'start', 'Yes');
  assert.match(e.cSource(), /TIM_ICInit\(TIM2,/);
  e.setSetting('TIM2', 'Channel1', 'External clock mode 2');
  e.setParam('TIM2', 'etr_prescaler', 'DIV4');
  e.setParam('TIM2', 'etr_polarity', 'Falling');
  e.setParam('TIM2', 'etr_filter', 7);
  e.compute();
  assert.equal(e.periphClockMhz('TIM2'), 72);
  assert.equal(e.timerFrequency('TIM2').hz, null);
  assert.match(e.timerFrequency('TIM2').clockNote, /ETR/);
  const modes = Object.fromEntries(e.gpioPlan().map(({ pin, mode }) => [pin, mode]));
  assert.deepEqual(modes, { PA15: 'Input', PB10: 'Alternate Function Push Pull' });
  assert.deepEqual(e.cComplaints(), []);
  const c = e.cSource();
  assert.match(c, /GPIO_PinRemapConfig\(GPIO_FullRemap_TIM2, ENABLE\);/);
  assert.match(c, /TIM_TimeBaseInit\(TIM2,[\s\S]*TIM_OC3Init\(TIM2,[\s\S]*TIM_ETRClockMode2Config\(TIM2, TIM_ExtTRGPSC_DIV4, TIM_ExtTRGPolarity_Inverted, 7\);[\s\S]*TIM_Cmd\(TIM2, ENABLE\);/);
  assert.doesNotMatch(c, /TIM_ICInit\(TIM2,|TIM_OC1Init\(TIM2,/);

  e.setSetting('TIM2', 'Channel1', 'PWM Generation CH1');
  assert.equal(e.timerFrequency('TIM2').clockMhz, 144);
  assert.doesNotMatch(e.cSource(), /TIM_ETRClockMode2Config\(TIM2,/);
});

test('V317 TIM2 encoder uses remapped CH1/CH2 inputs and leaves CH3/CH4 available', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setRemap('TIM2', 3);
  e.setSetting('TIM2', 'Encoder Mode', 'Encoder CH1/CH2');
  e.setSetting('TIM2', 'Channel3', 'PWM Generation CH3');
  e.setSetting('TIM2', 'Channel4', 'Input Capture direct mode');
  e.setParam('TIM2', 'start', 'Yes');
  e.compute();
  const modes = Object.fromEntries(e.gpioPlan().map(({ pin, mode }) => [pin, mode]));
  assert.deepEqual(modes, { PA15: 'Input', PB3: 'Input', PB10: 'Alternate Function Push Pull', PB11: 'Input' });
  assert.equal(e.timerFrequency('TIM2').hz, null);
  assert.match(e.timerFrequency('TIM2').clockNote, /encoder/);
  assert.deepEqual(e.cComplaints(), []);
  const c = e.cSource();
  assert.match(c, /TIM_TimeBaseInit\(TIM2,[\s\S]*TIM_EncoderInterfaceConfig\(TIM2, TIM_EncoderMode_TI12, TIM_ICPolarity_Rising, TIM_ICPolarity_Rising\);[\s\S]*TIM_Cmd\(TIM2, ENABLE\);/);
  assert.match(c, /TIM_OC3Init\(TIM2,/);
  assert.match(c, /TIM_Channel = TIM_Channel_4;[^}]*TIM_ICInit\(TIM2,/);

  e.setParam('TIM2', 'encoder', 'Mode 1: TI2 edges (x2)');
  assert.match(e.cSource(), /TIM_EncoderInterfaceConfig\(TIM2, TIM_EncoderMode_TI1,/);
  e.setParam('TIM2', 'encoder', 'Mode 2: TI1 edges (x2)');
  assert.match(e.cSource(), /TIM_EncoderInterfaceConfig\(TIM2, TIM_EncoderMode_TI2,/);
});

test('V317 TIM2 encoder conflicts block C generation until the shared channels are released', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setSetting('TIM2', 'Channel1', 'External clock mode 2');
  e.setSetting('TIM2', 'Encoder Mode', 'Encoder CH1/CH2');
  e.setSetting('TIM2', 'Channel2', 'PWM Generation CH2');
  e.compute();
  assert.equal(e.E.conflictList.length, 0, 'these claims share a peripheral, not just a pin');
  const conflicts = () => e.E.resourceIssues.filter(i => i.kind === 'mode' && i.owners.includes('TIM2'));
  assert.equal(conflicts().length, 2);
  for (const channel of [1, 2]) {
    assert.match(e.cSource(), new RegExp(`#error "WCHCube: TIM2: Encoder CH1/CH2 requires Channel${channel} to be disabled`));
  }
  e.setSetting('TIM2', 'Channel1', 'Disable');
  e.setSetting('TIM2', 'Channel2', 'Input Capture direct mode');
  e.compute();
  assert.equal(conflicts().length, 1);
  e.setSetting('TIM2', 'Encoder Mode', 'Disable');
  e.compute();
  assert.deepEqual(conflicts(), []);
  assert.match(e.cSource(), /TIM_Channel = TIM_Channel_2;[^}]*TIM_ICInit\(TIM2,/);
});

test('V317 TIM2 update and capture share vector 44 with the D8C priority layout', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setSetting('TIM2', 'Channel3', 'Input Capture direct mode');
  e.setParam('TIM2', 'start', 'Yes');
  e.compute();
  assert.doesNotMatch(e.cSource(), /TIM_ClearITPendingBit\(TIM2|TIM_ITConfig\(TIM2/);

  e.setParam('TIM2', 'it_update', 'Yes');
  e.setParam('TIM2', 'it_cc3', 'Yes');
  e.compute();
  const warning = e.E.resourceIssues.find(i => i.kind === 'nvic' && i.owners.includes('TIM2'));
  assert.match(warning.text, /Update\/CC3 interrupt.*TIM2 vector is off/);
  assert.deepEqual(warning.fix.args, ['TIM2', { enabled: true }]);
  e.setNvicVector('TIM2', { enabled: true, preempt: 2, sub: 1 });
  e.compute();
  const vec = e.nvicVectors().find(v => v.name === 'TIM2');
  assert.equal(vec.vector, 44);
  assert.equal(vec.handler, 'TIM2_IRQHandler');
  assert.deepEqual(e.nvicStartupMismatch(), []);
  assert.ok(!e.E.resourceIssues.some(i => i.kind === 'nvic' && i.owners.includes('TIM2')));
  const c = e.cSource();
  assert.match(c, /TIM_TimeBaseInit\(TIM2,[\s\S]*TIM_ClearITPendingBit\(TIM2, TIM_IT_Update\);[^\n]*\n\s*TIM_ITConfig\(TIM2, TIM_IT_Update, ENABLE\);/);
  assert.match(c, /TIM_ITConfig\(TIM2, TIM_IT_CC3, ENABLE\);[\s\S]*NVIC_SetPriority\(TIM2_IRQn, \(2 << 6\) \| \(1 << 5\)\);[^\n]*\n\s*NVIC_EnableIRQ\(TIM2_IRQn\);/);
  assert.match(c, /void WCHCube_Init\(void\)[\s\S]*WCHCube_NVIC_Init\(\);[\s\S]*TIM_Cmd\(TIM2, ENABLE\);/);
});

test('V317 TIM2 does not report or emit a saved CC interrupt after its channel is disabled', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setSetting('TIM2', 'Time base', 'Enabled (no pins)');
  e.setSetting('TIM2', 'Channel1', 'PWM Generation CH1');
  e.setParam('TIM2', 'it_cc1', 'Yes');
  e.setSetting('TIM2', 'Channel1', 'External clock mode 2');
  e.setNvicVector('TIM2', { enabled: true });
  e.compute();
  assert.doesNotMatch(e.cSource(), /TIM_ITConfig\(TIM2, TIM_IT_CC1|TIM_ClearITPendingBit\(TIM2/);
  assert.ok(e.E.resourceIssues.some(i => i.kind === 'nvic' && /TIM2 enables none of/.test(i.text)));
});

test('V317 GPIO EXTI routes to the individual and grouped D8C vectors', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  e.setPackage('LQFP100');
  for (const pin of ['PE0', 'PE5', 'PD9', 'PB10', 'PC15']) e.assignSignal(pin, { gpio: 'GPIO_EXTI' });
  e.setSetting('EXTI', 'Default EXTI edge', 'Both edges');
  e.compute();
  const needed = e.extiVectorsNeeded();
  assert.deepEqual(needed.map(({ vector, lines }) => [vector.name, vector.vector, lines]), [
    ['EXTI0', 22, [0]], ['EXTI9_5', 39, [5, 9]], ['EXTI15_10', 56, [10, 15]],
  ]);
  assert.ok(e.E.resourceIssues.some(i => i.kind === 'nvic' && i.fix?.args[0] === 'EXTI9_5'));
  for (const { vector } of needed) e.setNvicVector(vector.name, { enabled: true });
  e.compute();
  assert.deepEqual(e.cComplaints(), []);
  const c = e.cSource();
  assert.match(c, /GPIO_EXTILineConfig\(GPIO_PortSourceGPIOE, GPIO_PinSource0\);/);
  assert.match(c, /GPIO_EXTILineConfig\(GPIO_PortSourceGPIOD, GPIO_PinSource9\);/);
  assert.match(c, /EXTI_ClearITPendingBit\(EXTI_Line0 \| EXTI_Line5 \| EXTI_Line9 \| EXTI_Line10 \| EXTI_Line15\);[\s\S]*EXTI_Trigger = EXTI_Trigger_Rising_Falling;[\s\S]*EXTI_Init\(&exti\);/);
  for (const { vector, lines } of needed) {
    const bodies = [...c.matchAll(new RegExp(`void ${vector.handler}\\(void\\)\\n\\{([\\s\\S]*?)\\n\\}`, 'g'))];
    assert.equal(bodies.length, 1, vector.handler);
    for (const fn of ['EXTI_GetITStatus', 'EXTI_ClearITPendingBit']) {
      assert.deepEqual([...bodies[0][1].matchAll(new RegExp(`${fn}\\(EXTI_Line(\\d+)\\)`, 'g'))]
        .map(m => Number(m[1])), lines, vector.handler);
    }
  }
});

test('V317 EXTI refuses two ports on one line and omits the handler for HSE-blocked PD1', () => {
  const e = fresh();
  e.loadMcu(v317Profile());
  for (const pin of ['PA0', 'PB0']) e.assignSignal(pin, { gpio: 'GPIO_EXTI' });
  e.setNvicVector('EXTI0', { enabled: true });
  e.compute();
  assert.deepEqual(e.extiVectorsNeeded(), []);
  assert.match(e.cSource(), /#error "WCHCube: PA0 and PB0 both need EXTI0/);
  assert.doesNotMatch(e.cSource(), /GPIO_EXTILineConfig\(|void EXTI0_IRQHandler/);
  e.resetPin('PA0');
  e.resetPin('PB0');

  e.assignSignal('PD1', { gpio: 'GPIO_EXTI' });
  e.setNvicVector('EXTI1', { enabled: true });
  e.compute();
  const c = e.cSource();
  assert.match(c, /GPIO_PinRemapConfig\(GPIO_Remap_PD0PD1, ENABLE\);[\s\S]*GPIO_EXTILineConfig\(GPIO_PortSourceGPIOD, GPIO_PinSource1\);/);
  assert.match(c, /void EXTI1_IRQHandler\(void\)\n\{/);
  e.setClock({ sys: 'PLLCLK' });
  e.compute();
  assert.ok(e.E.resourceIssues.some(i => i.kind === 'pin-remap'));
  assert.deepEqual(e.extiVectorsNeeded(), []);
  assert.ok(!e.generatedIrqHandlers(e.nvicVectors()).has('EXTI1_IRQHandler'));
  assert.doesNotMatch(e.cSource(), /GPIO_EXTILineConfig\(|void EXTI1_IRQHandler/);
});
