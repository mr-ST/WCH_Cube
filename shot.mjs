import { withPage } from './tests/lib/browser.js';
await withPage(async page => {
  await page.viewport?.(1400, 900);
  for (const theme of ['light', 'dark']) {
    await page.eval(`openMcu(MCU_FILES['CH32H417']);
      document.documentElement.dataset.theme = '${theme}';
      timerSetTrigger('TIM3', 'ITR1 (TIM2 TRGO)'); timerApplyFrequency('TIM2', 1000); timerApplyFrequency('TIM3', 5000);
      setSetting('TIM3','Channel1','PWM Generation CH1'); timerApplyDuty('TIM3',1,30);
      setParam('TIM3','trgo','OC2REF');
      setSetting('ADC1','Mode','Independent'); setParam('ADC1','trig','TIM3 TRGO');
      timerSetTrigger('TIM4', 'ITR0 (TIM1 TRGO)'); setSetting('TIM1','Time base','Disable');
      U.tmSel = 'TIM3'; renderAll(); return 1;`);
    await page.click('[data-view="timers"]');
    await page.screenshot(process.cwd() + `\\tm-${theme}.png`);
  }
  console.log(JSON.stringify(page.problems()));
});
