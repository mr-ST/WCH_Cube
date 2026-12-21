import { test, assert, fresh } from './_harness.js';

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
