import { test, assert, fresh } from './_harness.js';

const parts = ['CH32V003', 'CH32V005', 'CH32V006', 'CH32L103', 'CH32X035'];

function init(e, pid) {
  e.compute();
  const body = e.cSource().match(new RegExp(`void WCHCube_${pid}_Init\\(void\\)\\s*\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(body, `${e.M.mcu.name} ${pid}`);
  return body[1].replace(/\/\*[\s\S]*?\*\//g, '');
}

test('USART emits both directions, hardware flow and clock before TX/RX where supported', () => {
  for (const part of parts) {
    const e = fresh(part);
    for (const pid of Object.keys(e.M.peripherals).filter(id => /^USART/.test(id))) {
      const [mode, flow] = e.M.peripherals[pid].settings;
      e.setSetting(pid, 'Mode', 'Asynchronous');
      e.setSetting(pid, flow.name, 'CTS/RTS');
      const asyncBody = init(e, pid);
      assert.match(asyncBody, /USART_Mode = USART_Mode_Rx \| USART_Mode_Tx;/);
      assert.match(asyncBody, /USART_HardwareFlowControl = USART_HardwareFlowControl_RTS_CTS;/);
      assert.doesNotMatch(asyncBody, /USART_ClockInit\(/);
      if (mode.choices.some(c => c.name === 'Synchronous')) {
        e.setSetting(pid, 'Mode', 'Synchronous');
        assert.match(init(e, pid), /USART_ClockInit\([\s\S]*USART_Init\(/);
      }
      if (part.startsWith('CH32V')) {
        e.setSetting(pid, 'Mode', 'Receive only');
        assert.match(init(e, pid), /USART_Mode = USART_Mode_Rx;/);
        e.setSetting(pid, 'Mode', 'LIN');
        assert.match(init(e, pid), /USART_LINCmd\(USART\d, ENABLE\)/);
      }
    }
  }
});

test('SPI uses the requested role, direction and NSS; L103 applies both secondary bus structs', () => {
  for (const part of parts) {
    const e = fresh(part);
    for (const pid of part === 'CH32L103' ? ['SPI1', 'SPI2'] : ['SPI1']) {
      const [mode, nss] = e.M.peripherals[pid].settings;
      for (const { name } of mode.choices.slice(1)) {
        e.setSetting(pid, 'Mode', name);
        const body = init(e, pid);
        const role = name.endsWith('Master') ? 'Master' : 'Slave';
        const direction = name.startsWith('Full') ? '2Lines_FullDuplex' : name.startsWith('Half') ? '1Line_Rx'
          : name.startsWith('Receive') ? '2Lines_RxOnly' : '1Line_Tx';
        assert.ok(body.includes(`SPI_Mode = SPI_Mode_${role};`));
        assert.ok(body.includes(`SPI_Direction = SPI_Direction_${direction};`));
        assert.ok(body.includes(`SPI_Init(${pid}, &SPI_InitStructure);`));
      }
      if (nss) {
        e.setSetting(pid, 'Mode', 'Full-Duplex Master');
        assert.match(init(e, pid), /SPI_NSS = SPI_NSS_Soft;/);
        e.setSetting(pid, nss.name, nss.choices.find(c => c.name.includes('Output')).name);
        assert.match(init(e, pid), /SPI_NSS = SPI_NSS_Hard;[\s\S]*SPI_SSOutputCmd\(SPI1, ENABLE\)/);
      }
    }
    if (part === 'CH32L103') {
      e.setSetting('I2C2', 'Mode', 'I2C');
      assert.match(init(e, 'I2C2'), /I2C_Init\(I2C2, &I2C_InitStructure\);/);
    }
  }
});

test('PWM selects the main, paired and N-only outputs on each advanced channel', () => {
  for (const part of parts) {
    const e = fresh(part);
    for (const pid of part === 'CH32X035' ? ['TIM1', 'TIM2'] : ['TIM1']) {
      for (const n of [1, 2, 3]) {
        const select = suffix => {
          e.setSetting(pid, `Channel${n}`, `PWM Generation ${suffix}`);
          return init(e, pid);
        };
        const pair = select(`CH${n} CH${n}N`);
        assert.match(pair, /TIM_OutputState = TIM_OutputState_Enable;/);
        assert.match(pair, /TIM_OutputNState = TIM_OutputNState_Enable;/);
        if (part.startsWith('CH32V')) {
          const only = select(`CH${n}N only`);
          assert.match(only, /TIM_OutputState = TIM_OutputState_Disable;/);
          assert.match(only, /TIM_OutputNState = TIM_OutputNState_Enable;/);
        }
        const main = select(`CH${n}`);
        assert.match(main, /TIM_OutputState = TIM_OutputState_Enable;/);
        assert.match(main, /TIM_OutputNState = TIM_OutputNState_Disable;/);
        e.setSetting(pid, `Channel${n}`, 'Disable');
      }
    }
  }
});

test('L103 selects the requested RTC oscillator without resetting a retained domain', () => {
  const e = fresh('CH32L103', 'LQFP48');
  e.setSetting('RTC', 'Mode', 'Enabled');
  const lsi = init(e, 'RTC');
  assert.match(lsi, /RCC_PB1Periph_PWR \| RCC_PB1Periph_BKP[\s\S]*PWR_BackupAccessCmd\(ENABLE\)[\s\S]*RCC_LSICmd/);
  assert.match(lsi, /source != 0u && source != RCC_RTCCLKSource_LSI\) return;/);
  assert.match(lsi, /RTC_WaitForSynchro\(\);[\s\S]*if \(source == 0u\) \{\s*RTC_SetPrescaler\(32767\);\s*RTC_WaitForLastTask\(\);\s*RTC_SetAlarm\(0\);\s*RTC_WaitForLastTask\(\);\s*\}/);
  e.setSetting('RCC', 'Low Speed Clock (LSE)', 'Crystal / ceramic resonator');
  e.setSetting('RTC', 'RTC output on PC13', 'Second pulse');
  const lse = init(e, 'RTC');
  assert.match(lse, /RCC_LSEON[\s\S]*RCC_FLAG_LSERDY[\s\S]*if \(!polls\)[\s\S]*PWR_BackupAccessCmd\(DISABLE\);\s*return;/);
  assert.match(lse, /RCC_RTCCLKConfig\(RCC_RTCCLKSource_LSE\)[\s\S]*BKP_RTCOutputConfig\(BKP_RTCOutputSource_Second\)[\s\S]*WCHCube_RTC_Ready = 1/);
  assert.doesNotMatch(lsi + lse, /BKP_DeInit|BackupReset|RTC_SetCounter/);
  assert.match(e.cHeader(), /extern uint8_t WCHCube_RTC_Ready;/);
});

test('L103 wake-up routing does not set the PVD threshold without the power interface', () => {
  const e = fresh('CH32L103', 'LQFP48');
  e.setSetting('PWR', 'Wake-up pin', 'WKUP enabled (input, pull-down)');
  const wake = init(e, 'PWR');
  assert.match(wake, /PWR_WakeUpPinCmd\(ENABLE\)/);
  assert.doesNotMatch(wake, /PVDLevelConfig/);
  e.setSetting('PWR', 'Mode', 'Power interface');
  assert.match(init(e, 'PWR'), /PWR_PVDLevelConfig\(PWR_PVDLevel_2\)/);
  assert.deepEqual(e.initPlan('PWR').problems, []);
});

test('X035 never enters STOP at startup and only sets a requested PVD threshold', () => {
  const e = fresh('CH32X035', 'LQFP64M');
  e.setSetting('PWR', 'Programmable Voltage Detector (PVD)', 'Enabled');
  for (const mode of ['None', 'Sleep', 'Stop', 'Standby']) {
    e.setSetting('PWR', 'Low power mode', mode);
    const body = init(e, 'PWR');
    assert.doesNotMatch(body, /PWR_Enter/);
    assert.match(body, /PWR_PVDLevelConfig\(/);
    assert.deepEqual(e.initPlan('PWR').problems, []);
    assert.equal(e.E.resourceIssues.some(i => i.text.includes('Stop mode entry')), mode === 'Stop');
  }
  e.setSetting('PWR', 'Programmable Voltage Detector (PVD)', 'Disable');
  assert.doesNotMatch(init(e, 'PWR'), /PWR_PVDLevelConfig/);
});

test('V00x sets PVD before enabling detection and reports applicable firmware steps', () => {
  for (const part of parts.filter(p => p.startsWith('CH32V'))) {
    const e = fresh(part);
    e.setSetting('PWR', 'Power voltage detector (PVD)', 'Enable');
    const body = init(e, 'PWR');
    assert.match(body, /PWR_PVDLevelConfig\([^)]+\);\s*PWR_PVDCmd\(ENABLE\);/);
    assert.ok(!e.E.resourceIssues.some(i => /Auto wake-up/.test(i.text)));
    const level = e.paramDefs('PWR').find(d => d.key === 'pvd_level').options.at(-1);
    e.setParam('PWR', 'pvd_level', level.name);
    assert.ok(init(e, 'PWR').includes(part === 'CH32V003' ? 'PWR_PVDLevel_MODE7' : 'PWR_PVDLevel_3'));
    e.setSetting('PWR', 'Power voltage detector (PVD)', 'Disable');
    e.setSetting('PWR', 'Auto wake-up (AWU)', 'Enable');
    assert.doesNotMatch(init(e, 'PWR'), /PWR_PVD/);
    assert.ok(e.E.resourceIssues.some(i => /Auto wake-up prescaler.*Auto wake-up window/.test(i.text)));
    const setting = e.M.peripherals.FLASH.settings[0];
    e.setSetting('FLASH', setting.name, setting.choices[1].name);
    e.compute();
    assert.ok(e.E.resourceIssues.some(i => i.kind === 'manual' && /FLASH:.*Wait states/.test(i.text)));
  }
});

test('an unresolved setting reports a data error without executing its SDK call', () => {
  const e = fresh('CH32X035');
  e.M.peripherals.PWR.params = e.M.peripherals.PWR.params.map(d =>
    d.key === 'pvd_level' ? { ...d, when: { Missing: 'Enabled' } } : d);
  e.setSetting('PWR', 'Programmable Voltage Detector (PVD)', 'Enabled');
  assert.doesNotMatch(init(e, 'PWR'), /PWR_PVDLevelConfig/);
  assert.match(e.cSource(), /TODO: .*Missing/);
});
