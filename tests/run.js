#!/usr/bin/env node
// WCHCube test runner —  node tests/run.js [filter] [--full]
//
// Discovers every *.test.js under app/tests/ (engine units, AGENT-2) and tests/
// (QA suites, AGENT-4), plus tests/smoke.js. Each file runs in its own process
// (`--one <file>`), several at once; WCHCUBE_JOBS sets how many. The two areas use
// different harnesses, so results are collected from both registries:
// app/tests/_harness.js (collected()) and tests/lib/harness.js (REG).
//
// `--full` also runs the slowTest()s: real PlatformIO builds (`npm run test:full`).
//
// Exit 0 = green. Anything else = do not merge.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const FULL = argv.includes('--full');
const ONE = argv.includes('--one') ? argv[argv.indexOf('--one') + 1] : null;
const filter = (argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--one') || '').toLowerCase();
const RESULT = '@@WCHCUBE-RESULT@@';

const tty = (process.stdout.isTTY || process.env.WCHCUBE_TTY === '1') && !process.env.NO_COLOR;
const C = tty
  ? { g: s => `\x1b[32m${s}\x1b[0m`, r: s => `\x1b[31m${s}\x1b[0m`, y: s => `\x1b[33m${s}\x1b[0m`, d: s => `\x1b[90m${s}\x1b[0m`, b: s => `\x1b[1m${s}\x1b[0m` }
  : { g: s => s, r: s => s, y: s => s, d: s => s, b: s => s };

const list = (dir, extra = []) => {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter(f => f.endsWith('.test.js') || extra.includes(f)).sort().map(f => path.join(dir, f));
};

// smoke.js last: it is the slowest and the most likely to be noisy.
const FILES = [
  ...list(path.join(ROOT, 'app', 'tests')),
  ...list(path.join(ROOT, 'tests')),
  ...list(path.join(ROOT, 'tests'), ['smoke.js']).filter(f => path.basename(f) === 'smoke.js'),
];
if (!FILES.length) { console.error('no tests found under app/tests/ or tests/'); process.exit(2); }

const imp = f => import(pathToFileURL(f).href);
const relOf = f => path.relative(ROOT, f).replace(/\\/g, '/');

// Four agents write this tree at once. If dist/index.html is rebuilt while the suite
// is running, tests read two different apps and fail for reasons nobody introduced.
// Stamp it so the report can say that instead of blaming the code.
const DIST = path.join(ROOT, 'dist', 'index.html');
const stampDist = () => {
  try { const s = fs.statSync(DIST); return `${s.size}:${s.mtimeMs}`; } catch { return 'missing'; }
};

if (!ONE) {
  // ------------------------------------------------------------ parent: the pool
  // Timing budgets measure this machine, so they run alone after the pool.
  const ALONE = ['tests/perf.test.js', 'app/tests/engine.test.js'];
  // shortcut: the longest files, measured once, start first so they do not finish last;
  // re-measure when the run's tail grows (the slowest files are printed below).
  const LONG = ['tests/desktop.test.js', 'tests/generated_project.test.js', 'tests/clock_ui.test.js', 'tests/check_dist_fresh.test.js',
    'tests/legibility.test.js', 'tests/sdk_names.test.js', 'tests/smoke.js', 'tests/layout_orientation.test.js',
    'app/tests/tree.test.js', 'tests/layout.test.js'];
  const rank = f => { const i = LONG.indexOf(relOf(f)); return i < 0 ? LONG.length : i; };
  const pooled = FILES.filter(f => !ALONE.includes(relOf(f))).sort((a, b) => rank(a) - rank(b));
  const alone = FILES.filter(f => ALONE.includes(relOf(f)));
  const jobs = Math.max(1, Number(process.env.WCHCUBE_JOBS) || Math.floor(os.availableParallelism() * 0.75));
  const CHILD_LIMIT_S = 300;   // the slowest file takes about 90 s

  const t0 = Date.now();
  const distAtStart = stampDist();
  const total = { pass: 0, filtered: 0, slow: 0, failures: [], skipped: [] };
  const times = [];

  const runChild = file => new Promise(resolve => {
    const start = Date.now();
    const args = [fileURLToPath(import.meta.url), '--one', file, ...(filter ? [filter] : []), ...(FULL ? ['--full'] : [])];
    const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, WCHCUBE_TTY: tty ? '1' : '' } });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += d; });
    // A hung file must not hang the run: kill it and report it as a crash below.
    // On Windows kill() is TerminateProcess: the file's exit hooks never run and its Chrome is orphaned.
    const kill = () => process.platform === 'win32' ? spawn('taskkill', ['/T', '/F', '/PID', String(p.pid)], { stdio: 'ignore' }) : p.kill();
    const killer = setTimeout(() => { out += `\n  (killed after ${CHILD_LIMIT_S} s)\n`; kill(); }, CHILD_LIMIT_S * 1000);
    p.on('close', code => {
      clearTimeout(killer);
      const at = out.lastIndexOf(RESULT);
      const text = at < 0 ? out : out.slice(0, at);
      if (text.trim()) process.stdout.write(text);
      let r = null;
      try { if (at >= 0) r = JSON.parse(out.slice(at + RESULT.length)); } catch { /* reported below */ }
      if (!r) {
        console.log('\n' + C.b(relOf(file)) + '\n  ' + C.r('CRASH') + ` the process exited ${code} without a result`);
        r = { pass: 0, filtered: 0, slow: 0, skipped: [], failures: [{ where: relOf(file), name: `(process exit ${code})` }] };
      }
      total.pass += r.pass; total.filtered += r.filtered; total.slow += r.slow;
      total.failures.push(...r.failures); total.skipped.push(...r.skipped);
      times.push([relOf(file), Date.now() - start]);
      resolve();
    });
  });

  const queue = [...pooled];
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    while (queue.length) await runChild(queue.shift());
  }));
  for (const f of alone) await runChild(f);

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log('\n' + '-'.repeat(64));
  const slowest = times.sort((a, b) => b[1] - a[1]).slice(0, 5).filter(([, ms]) => ms > 5000);
  if (slowest.length) console.log(C.d('slowest files: ' + slowest.map(([f, ms]) => `${f} ${(ms / 1000).toFixed(0)}s`).join(', ')));
  if (total.slow) console.log(C.d(`${total.slow} slow test(s) not run (PlatformIO builds) — npm run test:full`));
  // Say this BEFORE the verdict, on a green run as loudly as on a red one. A check
  // that did not run proves nothing, and a skip nobody reads is how "the generated
  // C compiles" was asserted for a whole round without anyone compiling it.
  if (total.skipped.length) {
    console.log(C.y(`${total.skipped.length} test(s) SKIPPED — they did not run and prove nothing:`));
    for (const s of total.skipped) console.log(C.y(`  - ${s.where}  ${s.name}`) + '\n' + C.d(`      ${s.reason.split('\n')[0]}`));
    console.log('');
  }
  if (total.failures.length) {
    console.log(C.r(`${total.failures.length} FAILED`) + `, ${total.pass} passed` + (total.filtered ? `, ${total.filtered} filtered out` : '') + `  (${secs}s)`);
    for (const f of total.failures) console.log('  ' + C.r('x') + ` ${f.where}  ${f.name}`);
    if (stampDist() !== distAtStart) {
      console.log('\n' + C.y('NOTE: dist/index.html was rebuilt while these tests ran.'));
      console.log(C.y('      Tests before and after the rebuild ran against different apps, so some of'));
      console.log(C.y('      these failures may not be real. Re-run when the tree is quiet:  npm test'));
    }
    process.exit(1);
  }
  console.log(C.g('ALL GREEN') + ` — ${total.pass} tests`
    + (total.skipped.length ? C.y(`, ${total.skipped.length} SKIPPED`) : '')
    + (total.filtered ? `, ${total.filtered} filtered out` : '') + `  (${secs}s)`);
  process.exit(0);
}

// -------------------------------------------------------------- child: one file

// Engine harness is optional: it only exists while AGENT-2 keeps app/tests/.
let collected = () => [];
const enginePath = path.join(ROOT, 'app', 'tests', '_harness.js');
if (fs.existsSync(enginePath)) {
  try { ({ collected } = await imp(enginePath)); }
  catch (e) { console.error(C.y('warning: app/tests/_harness.js failed to load — engine units skipped')); console.error('  ' + (e.message || e)); }
}
const { REG, AssertionError, SkipError } = await imp(path.join(ROOT, 'tests', 'lib', 'harness.js'));

let pass = 0, filtered = 0, slow = 0;
const failures = [];
const skipped = [];

for (const file of [path.resolve(ROOT, ONE)]) {
  const rel = relOf(file);
  const before = { engine: collected().length, qa: REG.length };
  try {
    await imp(file);
  } catch (e) {
    console.log('\n' + C.b(rel));
    console.log('  ' + C.r('LOAD FAIL') + ' ' + (e.stack || e));
    failures.push({ where: rel, name: '(module load)' });
    continue;
  }
  const found = [...collected().slice(before.engine), ...REG.slice(before.qa)];
  if (!found.length) continue;

  let header = false;
  for (const t of found) {
    const label = t.suite ? `${t.suite} › ${t.name}` : t.name;
    if (filter && !(`${rel} ${label}`.toLowerCase().includes(filter))) { filtered++; continue; }
    if (t.slow && !FULL) { slow++; continue; }
    if (!header) { console.log('\n' + C.b(rel)); header = true; }
    const start = Date.now();
    try {
      await t.fn();
      const ms = Date.now() - start;
      pass++;
      console.log(`  ${C.g('ok')}    ${label}${ms > 250 ? C.d(`  [${ms} ms]`) : ''}`);
    } catch (e) {
      if (e instanceof SkipError || e.name === 'SkipError') {
        skipped.push({ where: rel, name: label, reason: e.message });
        console.log(`  ${C.y('SKIP')}  ${label}`);
        console.log(`        ${C.y(e.message)}`);
        continue;
      }
      console.log(`  ${C.r('FAIL')}  ${label}`);
      const body = (e instanceof AssertionError || e.name === 'AssertionError')
        ? (e.message || String(e))
        : (e.stack || String(e));
      console.log(body.split('\n').slice(0, 45).map(l => '        ' + l).join('\n'));
      failures.push({ where: rel, name: label });
    }
  }
}

// Real-browser suites share one headless Chrome for the whole run (tests/lib/browser.js).
// Shut it down here: an open socket and a live child process would otherwise keep the
// event loop alive and the runner would never exit on a green run.
try { await (await imp(path.join(ROOT, 'tests', 'lib', 'browser.js'))).closeBrowser(); } catch { /* no browser suite ran */ }

// Exit only once the result is flushed: a pipe can drop output still queued at exit.
process.stdout.write('\n' + RESULT + JSON.stringify({ pass, filtered, slow, failures, skipped }) + '\n', () => process.exit(0));
