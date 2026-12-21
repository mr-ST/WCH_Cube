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
