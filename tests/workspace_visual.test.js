import { suite, test, assert, skip } from './lib/harness.js';
import { browserAvailable, withPage } from './lib/browser.js';

suite('workspace visual regression');

for (const [width, height, zoom] of [[900, 650, 1], [1280, 720, 1.25], [1366, 768, 1], [1920, 1080, 1]]) {
  test(`${width}x${height} at ${zoom * 100}%: key actions stay readable and reachable in both themes`, async () => {
    if (!browserAvailable()) skip('Chrome or Edge required');
    await withPage(async page => {
      for (const theme of ['light', 'dark']) {
        await page.setValue('#m-theme', theme);
        for (const [view, selectors] of [
          ['pinout', ['[data-start="tree"]', '[data-start="pin"]', '#generate']],
          ['clock', ['.ck-overview', '#ck-hse']],
          ['pm', ['.pm-links [data-section="problems"]', '#pm-name']],
          ['tools', ['.resource-dashboard']],
        ]) {
          await page.click(`.tab[data-view="${view}"]`);
          const issues = await page.eval(`
            const issues = [];
            if (document.documentElement.dataset.theme !== '${theme}') issues.push('wrong theme');
            const luminance = rgb => rgb.match(/\\d+/g).slice(0,3).reduce((sum, x, i) => {
              const v = Number(x) / 255;
              return sum + [0.2126,0.7152,0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
            }, 0);
            for (const s of ${JSON.stringify(selectors)}) {
              const el = document.querySelector(s);
              if (!el) { issues.push(s + ' missing'); continue; }
              if (!el.matches('button')) el.scrollIntoView({ block: 'center' });
              const r = el.getBoundingClientRect();
              const x = r.left + r.width / 2, y = (Math.max(0,r.top) + Math.min(innerHeight,r.bottom)) / 2;
              if (!r.width || !r.height || !el.contains(document.elementFromPoint(x,y))) issues.push(s + ' covered');
              if (el.matches('button')) {
                if (r.left < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight || r.top < 0 ||
                    el.scrollWidth > el.clientWidth + 1) issues.push(s + ' clipped');
                const cs = getComputedStyle(el);
                const a = luminance(cs.color), b = luminance(cs.backgroundColor);
                if ((Math.max(a,b)+.05)/(Math.min(a,b)+.05) < 4.5) issues.push(s + ' contrast below 4.5');
              }
            }
            return issues;`);
          assert.empty(issues, `${theme} ${view}: ${issues.join(', ')}`);
        }
      }
      assert.empty(page.problems(), 'browser errors');
    }, { width, height, zoom });
  });
}
