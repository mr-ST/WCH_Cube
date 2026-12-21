import { test, assert, fresh } from './_harness.js';

function init(e, pid) {
  e.compute();
  const body = e.cSource().match(new RegExp(`void WCHCube_${pid}_Init\\(void\\)\\s*\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(body, `${e.M.mcu.name} ${pid}`);
  return body[1].replace(/\/\*[\s\S]*?\*\//g, '');
}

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

test('an unresolved setting reports a data error without executing its SDK call', () => {
  const e = fresh('CH32X035');
  e.M.peripherals.PWR.params = e.M.peripherals.PWR.params.map(d =>
    d.key === 'pvd_level' ? { ...d, when: { Missing: 'Enabled' } } : d);
  e.setSetting('PWR', 'Programmable Voltage Detector (PVD)', 'Enabled');
  assert.doesNotMatch(init(e, 'PWR'), /PWR_PVDLevelConfig/);
  assert.match(e.cSource(), /TODO: .*Missing/);
});
