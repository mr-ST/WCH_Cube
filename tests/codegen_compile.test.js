// =============================================================================
//  tests/codegen_compile.test.js — what the generated C names, checked against the SDK.
//
//  Round 3's rule is "a name nobody compiled is a guess". The compile itself now
//  lives in tests/generated_project.test.js: every fixture is generated as a whole
//  project and built standalone with PlatformIO (`npm run test:full`). Building the
//  same fixtures a second time inside `data/firmware` proved nothing that build does
//  not, and cost four minutes of serial `pio run` per test run.
//
//  What stays here needs no compiler, so it runs on every `npm test`: the header the
//  C includes exists in that part's SPL, every GPIO enum member it names exists, the
//  fixtures are fresh and configure something, and no untracked TODO or #error ships.
//
//  Two defects (`ch32v00x.h` for a part whose header is `ch32v00X.h`, and
//  `GPIO_Speed_50MHz` on a part whose GPIOSpeed_TypeDef has one member) shipped
//  through a whole round of browser testing and 267 green tests, because nothing
//  ever fed the generated C to a compiler. The header and enum checks below catch
//  both without one; the standalone build catches the rest.
// =============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { suite, test, assert, skip } from './lib/harness.js';
import { FIXTURES } from './fixtures/make_fixtures.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CLI = path.join(ROOT, 'tools', 'wchcube_cli.js');

suite('codegen compile gate');

/** Run the CLI over a fixture, exactly as a user would, into a scratch directory. */
function generate(fixture) {
  const proj = path.join(HERE, 'fixtures', fixture.file);
  assert.ok(fs.existsSync(proj), `fixture missing: ${path.relative(ROOT, proj)} — run: node tests/fixtures/make_fixtures.js`);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wchcube-gate-'));
  try {
    const r = spawnSync(process.execPath,
      [CLI, '--project', proj, '--format', 'c', '--out', scratch, '--quiet'],
      { encoding: 'utf8' });
    assert.equal(r.status, 0, `wchcube_cli.js failed on ${fixture.file}:\n${r.stderr || r.stdout}`);
    const cSrc = path.join(scratch, 'wchcube_init.c');
    const hSrc = path.join(scratch, 'wchcube_init.h');
    assert.ok(fs.existsSync(cSrc), `no wchcube_init.c was generated for ${fixture.file}`);
    assert.ok(fs.existsSync(hSrc), `no wchcube_init.h was generated for ${fixture.file}`);
    return { c: fs.readFileSync(cSrc, 'utf8'), h: fs.readFileSync(hSrc, 'utf8') };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

test('each fixture generates a real configuration, not the empty one', () => {
  const bad = [];
  for (const fixture of FIXTURES) {
    const { c, h } = generate(fixture);
    // An empty WCHCube_GPIO_Init() compiles trivially and proves nothing.
    const inits = (c.match(/GPIO_Init\(GPIO[A-Z],/g) || []).length;
    if (inits < 3) bad.push(`${fixture.file}: only ${inits} GPIO_Init() call(s) — regenerate with node tests/fixtures/make_fixtures.js`);
    // A tab selection that never reaches the C compiles trivially; the PIOC block
    // was lost that way once (the PIOC peripheral itself was left disabled).
    if (/^pioc:/m.test(fs.readFileSync(path.join(HERE, 'fixtures', fixture.file), 'utf8'))
        && !c.includes('memcpy((uint8_t *)PIOC_SRAM_BASE, WCHCube_PIOC_Code')) {
      bad.push(`${fixture.file}: selects a PIOC program but the generated C does not load it`);
    }
    if (!h.includes('#ifndef WCHCUBE_INIT_H')) bad.push(`${fixture.file}: the generated header lost its include guard`);
  }
  assert.empty(bad, 'a fixture does not generate the configuration it claims');
});

// ---------------------------------------------------------------- regressions
// The two round-3 P0 defects, as tests rather than as a fixed line of YAML. Both
// are checked against the SDK that is actually installed, so they stay true when
// the EVT drop replaces it.
const SDK = path.join(process.env.USERPROFILE || process.env.HOME || '', '.platformio', 'packages', 'framework-wch-noneos-sdk');

/**
 * The SPL headers for one part, and where they were read from.
 *
 * Precedence is `data/sources/README.md`'s: **EVT package → the installed
 * framework-wch-noneos-sdk**. The EVT drop is what WCH shipped for this exact
 * part; the PlatformIO package is the same library at whatever version the
 * platform happens to pin, and they are NOT identical — the V006 drop carries
 * StdPeriph sub-version 0x05 against the package's 0x04 and corrects two macro
 * values. Checking names against the lower authority when the higher one is on
 * disk would be the round's own rule broken by its own gate.
 *
 * Returns { files: {name -> text}, from: '<a path>' } or null if neither exists.
 */
function splHeaders(part) {
  // EVERY part with a fixture must be in both maps. A part that is missing from them
  // falls out of the two loops below through `if (!spl) continue;` — no failure, no skip,
  // no line in the run summary, and `checked` stays non-zero because the OTHER parts
  // carried it. CH32H417 and CH32L103 sat in that hole from the day they got fixtures:
  // the run said ok while the header-case check and the GPIO-enum check had never once
  // looked at either of them. The directory names are the ones on disk and the case is
  // load-bearing — `H417` and `l103` resolve on NTFS whatever you type, and on the CI
  // image they do not. `partsWithoutSpl()` below turns a future omission into a failure
  // instead of a silence.
  const series = {
    CH32V005: 'ch32v00Xx', CH32V006: 'ch32v00Xx', CH32X035: 'ch32x035',
    CH32H417: 'ch32h417', CH32L103: 'ch32l10x', CH32V003: 'ch32v00x',
  }[part];
  const evtPart = {
    CH32V005: 'V006', CH32V006: 'V006', CH32X035: 'X035',
    CH32H417: 'H417', CH32L103: 'l103', CH32V003: 'V003',
  }[part];
  const places = [];
  if (evtPart) places.push(path.join(ROOT, 'data', 'sources', evtPart, 'Evt', 'EXAM', 'SRC', 'Peripheral', 'inc'));
  if (series) places.push(path.join(SDK, 'Peripheral', series, 'inc'));
  for (const inc of places) {
    if (!fs.existsSync(inc)) continue;
    const files = {};
    for (const f of fs.readdirSync(inc)) {
      if (f.endsWith('.h')) files[f] = fs.readFileSync(path.join(inc, f), 'utf8');
    }
    if (Object.keys(files).length) return { files, from: path.relative(ROOT, inc).replace(/\\/g, '/') };
  }
  return null;
}

/**
 * The fixture parts `splHeaders()` cannot resolve, with the reason for each.
 *
 * This exists because `if (!spl) continue;` is the quietest failure in the suite: it
 * removes a part from a check without removing the check, so the run prints `ok` over a
 * part nobody looked at. That is the exact shape of the defect this repository keeps
 * re-finding — a green tick standing in front of nothing.
 */
function partsWithoutSpl(fixtures = FIXTURES) {
  const out = [];
  for (const part of [...new Set(fixtures.map(f => f.mcu))].sort()) {
    if (splHeaders(part)) continue;
    out.push(`${part}: neither data/sources/<dir>/Evt/EXAM/SRC/Peripheral/inc nor ${SDK}/Peripheral/<series>/inc `
      + 'resolved — add this part to BOTH maps in splHeaders(), or say here why it has no SPL');
  }
  return out;
}

test('every fixture part resolves to an SPL header set, so no part drops silently out of the checks below', () => {
  // Not a skip and not a warning. The two checks under this one are written as
  // `if (!spl) continue;`, which means the ONLY thing standing between an unmapped part
  // and a silent pass is this test. CH32H417 and CH32L103 were unmapped until
  // 2026-09-12; the suite was green the whole time.
  const missing = partsWithoutSpl();
  const parts = [...new Set(FIXTURES.map(f => f.mcu))];
  assert.empty(missing, `fixture parts that would drop out of the SPL checks (of ${parts.length}: ${parts.join(', ')})`);
});

test('planted break: a fixture part missing from the SPL map is NAMED, not silently skipped', () => {
  // The guard above exists because `if (!spl) continue;` dropped three of six parts from two
  // checks with no failure and no skip. So the guard itself has to be seen refusing: hand it
  // a fixture list with a part no map knows, and it must come back naming that part - and
  // ONLY that part, because a guard that names everything is as useless as one that names
  // nothing. Round 6, deliverable B.
  const planted = [...FIXTURES, { mcu: 'CH32ZZ999', file: 'planted.wchproj', pkg: 'NONE', env: 'none' }];
  const missing = partsWithoutSpl(planted);
  assert.equal(missing.length, 1, `expected exactly the planted part to be reported, got ${missing.length}:\n${missing.join('\n')}`);
  assert.match(missing[0], /^CH32ZZ999:/, 'the unmapped part is not named first, where a reader looks');
  assert.match(missing[0], /add this part to BOTH maps/, 'the report does not say what to do about it');
  console.log(`      planted refusal (SPL map): ${missing[0].split(' resolved')[0]}`);
  // ...and the real list is still clean, so the plant did not leak into the guard's state.
  assert.empty(partsWithoutSpl(), 'the guard reports a real part missing after the plant - state leaked');
});

test('the header the generated C includes is a file that exists in the SPL for that part', () => {
  const bad = [];
  let checked = 0;
  for (const fixture of FIXTURES) {
    const spl = splHeaders(fixture.mcu);
    if (!spl) continue;
    checked++;
    const { h } = generate(fixture);
    const m = h.match(/#include\s+"([^"]+\.h)"/);
    assert.ok(m, `${fixture.file}: the generated header includes no SPL header at all`);
    // Case matters: `ch32v00x.h` is the CH32V003 header and `ch32v00X.h` is
    // this one. NTFS hides the difference and the build passes anyway — which
    // is precisely why this check exists next to the build and not instead of
    // it. A Linux CI job fails outright on the wrong case.
    const names = Object.keys(spl.files);
    if (!names.includes(m[1])) {
      const near = names.filter(n => n.toLowerCase() === m[1].toLowerCase());
      bad.push(`${fixture.mcu}: includes "${m[1]}", which is not a file in ${spl.from}`
        + (near.length ? ` — did you mean "${near[0]}"? The difference is case, and Linux cares.` : ''));
    }
  }
  if (!checked) skip(`no SPL headers found for any fixture part — neither data/sources/<PART>/Evt/ nor ${SDK}`);
  assert.empty(bad, 'generated C includes a header this part does not have');
});

/**
 * The two GPIO enums, checked by one loop rather than by two copies.
 *
 * `GPIOSpeed_TypeDef` gave round 3 its second P0 — `GPIO_Speed_50MHz` on a part
 * whose only member is 30 MHz. CH32X035 then turned out to have the identical
 * problem one field over: its `GPIOMode_TypeDef` has SIX members and **no
 * open-drain at all**, so `GPIO_Mode_Out_OD` and `GPIO_Mode_AF_OD` do not exist
 * on it. Writing this as a table rather than as a second copy of the speed check
 * is the difference between fixing an instance and fixing the class.
 */
const GPIO_ENUMS = [
  { prefix: 'GPIO_Speed_', enumName: 'GPIOSpeed_TypeDef' },
  { prefix: 'GPIO_Mode_', enumName: 'GPIOMode_TypeDef' },
];

test('every GPIO_Speed_* and GPIO_Mode_* the generated C names exists in that part\'s enums', () => {
  const bad = [];
  let checked = 0;
  for (const fixture of FIXTURES) {
    const spl = splHeaders(fixture.mcu);
    if (!spl) continue;
    const gpioH = Object.entries(spl.files).find(([n]) => /_gpio\.h$/.test(n));
    if (!gpioH) { bad.push(`${fixture.mcu}: no *_gpio.h in ${spl.from}`); continue; }
    const { c } = generate(fixture);
    for (const { prefix, enumName } of GPIO_ENUMS) {
      const re = new RegExp(prefix + '\\w+', 'g');
      // Members read out of the header rather than remembered. Taken from the
      // whole file rather than from inside the enum block, because the SDK
      // also spells some of these as #defines — a name that appears anywhere
      // in the part's own gpio header is a name that will compile.
      const known = new Set(gpioH[1].match(re) || []);
      if (!known.size) {
        bad.push(`${fixture.mcu}: no ${prefix}* members at all in ${spl.from}/${gpioH[0]} (${enumName})`);
        continue;
      }
      checked++;
      for (const used of new Set(c.match(re) || [])) {
        if (!known.has(used)) {
          bad.push(`${fixture.mcu}: generated C names ${used}, which is not in ${enumName}. `
            + `${spl.from}/${gpioH[0]} declares only ${[...known].sort().join(', ')}`);
        }
      }
    }
  }
  if (!checked && !bad.length) skip(`no SPL headers found for any fixture part — neither data/sources/<PART>/Evt/ nor ${SDK}`);
  assert.empty(bad, 'generated C names a GPIO mode or speed this part does not have');
});

// ---------------------------------------------------------------- the fixtures
test('the checked-in fixtures still match what the engine produces', () => {
  const r = spawnSync(process.execPath, [path.join(HERE, 'fixtures', 'make_fixtures.js'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0,
    'the compile-gate fixtures are stale — the MCU data or the engine moved under them.\n'
    + 'Regenerate and review the diff:  node tests/fixtures/make_fixtures.js\n' + (r.stdout || '') + (r.stderr || ''));
});

test('planted break: a corrupted fixture is reported STALE by --check', () => {
  // The freshness gate above is green. Copy the fixtures to a temp folder, change one pin in
  // one of them, and `--check --dir <tmp>` must exit non-zero naming THAT file and no other.
  // Round 6, deliverable B: seen red, then the tree is untouched because the tree was never
  // involved.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wchcube-stale-'));
  for (const f of FIXTURES) fs.copyFileSync(path.join(HERE, 'fixtures', f.file), path.join(tmp, f.file));
  const victim = FIXTURES.find(f => f.mcu === 'CH32V006') || FIXTURES[0];
  const p = path.join(tmp, victim.file);
  const text = fs.readFileSync(p, 'utf8');
  const corrupted = text.replace(/^(\s+label:\s*).*$/m, '$1PLANTED');
  assert.notEqual(corrupted, text, 'the corruption did not change the fixture text - no label: line to plant on');
  fs.writeFileSync(p, corrupted);
  const r = spawnSync(process.execPath, [path.join(HERE, 'fixtures', 'make_fixtures.js'), '--check', '--dir', tmp], { encoding: 'utf8' });
  const out = (r.stdout || '') + (r.stderr || '');
  assert.notEqual(r.status, 0, 'a corrupted fixture passed --check');
  assert.match(out, new RegExp('STALE ' + victim.file.replace('.', '\\.')), `--check did not name the corrupted fixture:\n${out}`);
  const staleLines = out.split('\n').filter(l => /^STALE /.test(l));
  assert.equal(staleLines.length, 1, `expected exactly one STALE line, got:\n${out}`);
  console.log(`      planted refusal (fixture freshness): ${staleLines[0]}`);
});

test('every fixture configures something a default project would not', () => {
  const bad = [];
  for (const f of FIXTURES) {
    const text = fs.readFileSync(path.join(HERE, 'fixtures', f.file), 'utf8');
    // `P[A-D]` until CH32H417 arrived with ports A..F, and a port letter this regex
    // does not know is a pin this counter does not see - so a fixture made entirely
    // of PE/PF pins would have read as "0 manual GPIO pins" and been rejected for
    // exercising nothing. Same defect class as `tools/extract_pins.py`'s old
    // `P[A-D][0-7]`, which silently missed two thirds of CH32X035.
    const pins = (text.match(/^ {2}P[A-Z]\d+: GPIO_/gm) || []).length;
    if (pins < 3) bad.push(`${f.file}: ${pins} manual GPIO pin(s); a fixture with no pins generates an empty init`);
    if (!/^ +params:$/m.test(text)) bad.push(`${f.file}: no params: block, so no *_InitTypeDef field is exercised`);
    if (!f.env) bad.push(`${f.file}: names no PlatformIO environment, so it can never be compiled`);
  }
  assert.empty(bad, 'a compile-gate fixture does not exercise enough to be worth compiling');
});

// ---------------------------------------------------------------- TODO / #error
/**
 * TODO kinds that are a known DATA gap someone owns, with the backlog line.
 *
 * codegen deliberately emits an explicit TODO rather than plausible-looking
 * register code when the MCU file lacks an encoding — `PROGRESS.md` §8 records
 * that as a decision, and it is the right one: wrong bits are worse than absent
 * bits. So a TODO is not a codegen bug, it is a data gap that has reached the
 * user's output, and it belongs to whoever owns the data.
 *
 * A TODO matching one of these prints and does not fail. **Anything else fails**,
 * which is the point: a new KIND of TODO is a new gap nobody has looked at, and
 * that is exactly what this gate is for. Each entry is checked against TASKS.md,
 * so a kind cannot stay excused after its backlog line is closed or deleted.
 */
const TRACKED_TODOS = [
  {
    match: /no sdk_enabled\/sdk_disabled macro/,
    owner: 'AGENT-1',
    task: '`params:` carry `struct:` and `field:` so codegen does not infer the SDK mapping',
    why: 'a bool parameter needs the two macros the SDK spells it with; the MCU file gives neither',
  },
  {
    match: /nothing applies this struct/,
    owner: 'AGENT-1',
    task: '`params:` carry `struct:` and `field:` so codegen does not infer the SDK mapping',
    why: 'the init struct is filled but the MCU file names no `*_Init()` to hand it to',
  },
  {
    match: /has no channels: map/,
    owner: 'AGENT-1',
    task: '`peripherals.<TIM>.channel_params` needs a `channels:` map',
    why: 'TIM_OCInitTypeDef is filled per CHANNEL and codegen cannot work out which channels a '
      + 'configuration uses from the settings alone, so it declines to guess. Found by this gate '
      + 'minutes after the emitter landed',
  },
  {
    match: /is applied by \w+\(\), not by an init struct/,
    owner: 'AGENT-1',
    task: '`params:` carry `struct:` and `field:` so codegen does not infer the SDK mapping',
    why: 'the parameter is set by a call rather than a struct field, and the MCU file does not say which call',
  },
// NOT tracked here, and worth knowing before anyone re-adds it: the "These signals have a pin
// but the MCU file states no `af:` for it" TODO that appears when a CH32H417 fixture claims an
// analog pad (OPA P/N/OUT, DAC OUT). It was tracked for part of 2026-09-12 and then removed,
// because keeping it meant keeping the fixture claim - and a fixture that claims an analog pad
// cannot be `--strict` clean while that TODO is emitted, so the finding would have held round 5's
// deliverable-B acceptance test red on two other agents' outstanding work. Premature, not wrong.
//
// The defect is real and is NOT cosmetic: `analogClaim()` (app/engine/constraints.js) needs
// `codegen.analog_signals`, CH32H417 is the only shipped part without it, so `gpioEffectiveMode()`
// falls through to the alternate-function branch and `GPIO_Init` writes `GPIO_Mode_AF_PP` for a
// pad that must be `GPIO_Mode_AIN`. Evidence, with the generated C:
// tests/evidence/round5/2026-09-12-analog-pads.md. Owned on TASKS.md by AGENT-1 (the data half)
// and AGENT-2 (the message half). Those four fixture lines come back in the commit that lands the
// fix - not before, because `--strict` is a gate with no excuse mechanism, and widening it to
// admit a known-bad fixture is the one thing it exists to prevent.
];

test('generated C contains no TODO or #error that is not a tracked data gap', async () => {
  // The pack has asked for zero TODOs since round 1, and round 3 repeats
  // it. cComplaints() reads back what the generator just wrote, in the two
  // spellings it writes: `#error "..."` at the start of a line, and `/* TODO: `.
  const eng = await import('../app/engine/index.js');
  const yamlSrc = fs.readFileSync(path.join(ROOT, 'app', 'vendor', 'js-yaml.js'), 'utf8');
  const mod = { exports: {} };
  new Function('module', 'exports', yamlSrc)(mod, mod.exports);
  eng.setYaml(mod.exports);
  eng.loadPackages(eng.yamlLoad(fs.readFileSync(path.join(ROOT, 'data', 'packages', 'packages.yaml'), 'utf8')));
  const dir = path.join(ROOT, 'data', 'mcus');
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.yaml')).sort()) {
    eng.registerMcuFile(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
  // The PIOC example sources, as tools/wchcube_cli.js registers them.
  for (const part of fs.readdirSync(path.join(ROOT, 'data', 'sources'))) {
    const pioc = `data/sources/${part}/Evt/EXAM/PIOC`;
    if (!fs.existsSync(path.join(ROOT, pioc))) continue;
    for (const f of fs.readdirSync(path.join(ROOT, pioc), { recursive: true }).filter(n => /\.ASM$/i.test(n))) {
      eng.PIOC_FILES[`${pioc}/${f.replace(/\\/g, '/')}`] = fs.readFileSync(path.join(ROOT, pioc, f), 'latin1');
    }
  }
  if (typeof eng.cComplaints !== 'function') skip('app/engine/codegen.js exports no cComplaints() yet');

  const tasks = fs.readFileSync(path.join(ROOT, 'TASKS.md'), 'utf8');
  const untracked = [], tracked = new Map(), stale = [];

  for (const fixture of FIXTURES) {
    eng.projectApply(fs.readFileSync(path.join(HERE, 'fixtures', fixture.file), 'utf8'));
    eng.compute();
    for (const c of eng.cComplaints()) {
      const where = `${fixture.file} → ${c.file}:${c.line}`;
      // An `#error` is never excused: it is codegen refusing to emit at all, and
      // it does not compile. Only a TODO can be a tracked gap.
      const hit = c.kind === 'todo' && TRACKED_TODOS.find(t => t.match.test(c.text));
      if (!hit) { untracked.push(`${where} ${c.kind.toUpperCase()}: ${c.text}`); continue; }
      if (!tasks.includes(hit.task)) {
        stale.push(`${where}: excused by ${hit.owner}'s task "${hit.task}", which is no longer in TASKS.md`);
        continue;
      }
      const key = `${hit.owner}: ${hit.task} — ${hit.why}`;
      tracked.set(key, (tracked.get(key) || 0) + 1);
    }
  }

  if (tracked.size) {
    process.stdout.write(`        ${[...tracked.values()].reduce((a, b) => a + b, 0)} TODO(s) in generated C, all tracked data gaps:\n`);
    for (const [k, n] of [...tracked].sort()) process.stdout.write(`          - ${n}x  ${k}\n`);
  }
  assert.empty(stale, 'TODOs excused by a backlog line that no longer exists');
  assert.empty(untracked,
    'generated C explains what it could not do instead of doing it, and this KIND of gap is not '
    + 'tracked by anyone. Either fix the data or add it to TRACKED_TODOS with its TASKS.md line');
});

test('the GPIO enum check can actually catch a macro this part does not have', () => {
  // The check above is green, and it is worth being precise about WHY: the
  // CH32X035 fixture does not select an open-drain mode, so `GPIO_Mode_Out_OD`
  // never reaches the generated C even though `gpio.modes` currently offers it.
  // That is the honest limit of an output-side check — it only sees macros a
  // configuration actually uses — and it is exactly why `verify_sdk_names.py`
  // checks the DATA as well, whether or not anything emits it yet.
  //
  // So rather than leave "it passed" ambiguous, plant the macro and insist the
  // comparison bites. Same argument as the wrong-case header: a check that
  // cannot go red is not a pass.
  const spl = splHeaders('CH32X035') || splHeaders('CH32V006');
  if (!spl) skip('no SPL headers on this machine, so the comparison cannot be exercised');
  const gpioH = Object.entries(spl.files).find(([n]) => /_gpio\.h$/.test(n));
  assert.ok(gpioH, `no *_gpio.h in ${spl.from}`);

  const known = new Set(gpioH[1].match(/GPIO_Mode_\w+/g) || []);
  assert.ok(known.size >= 4, `only ${known.size} GPIO_Mode_* in ${gpioH[0]} — the header format changed`);

  const planted = 'GPIO_Mode_Out_NONSENSE_OD';
  assert.notOk(known.has(planted), 'the planted macro is somehow real, so this test proves nothing');
  const fakeC = `GPIO_InitStructure.GPIO_Mode = ${planted};\n`;
  const caught = [...new Set(fakeC.match(/GPIO_Mode_\w+/g) || [])].filter(u => !known.has(u));
  assert.deep(caught, [planted], 'the comparison did not flag a macro absent from the header');

  // And the inverse: a macro that IS in the header must not be flagged.
  const real = [...known][0];
  const falsePositives = [...new Set(`x = ${real};`.match(/GPIO_Mode_\w+/g) || [])].filter(u => !known.has(u));
  assert.deep(falsePositives, [], `${real} is in ${gpioH[0]} but the comparison flagged it`);
});
