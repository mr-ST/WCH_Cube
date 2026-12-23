// =============================================================================
//  clock.js — clock tree maths. No DOM, no rendering: renderClock() (UI) draws
//  whatever clockCalc() returns, so a new MCU's tree needs no UI change.
//
//  Two things a part may have more than one of, and both are data:
//    * PLLs.  `clock.pll` is the SYS PLL and keeps that spelling; `clock.plls`
//      is a map of the others, each with an `output:` name that a tap, another
//      PLL or `sysclk.sources` can cite.
//    * a tap's source.  `source:` is one name, or a LIST — and a list is a mux
//      the user picks from, held in `S.clock.preSrc[<tap>]`.
//  Neither names a part. `data/FORMAT.md` has the block; the rule that governs
//  both is that a computed number which is WRONG is worse than a missing one,
//  so every frequency here comes from the file or is not printed at all.
// =============================================================================
import { M, S, isEnabled } from './model.js';
import {
  paramValue, paramRegisterValue, paramDefs, normaliseParamDefs, setParam, activeInstances,
  channelParamBlocks, channelParamDefs, channelParamValue, channelParamRegisterValue, setChannelParam,
  selectedChannels, injectedChannels, paramApplies, channelValue,
} from './params.js';
import { batch } from './history.js';

// ---------------------------------------------------------------------------
//  PLLs
// ---------------------------------------------------------------------------

/**
 * Every PLL the file declares, the SYS PLL first.
 *
 * `clock.pll` stays the SYS PLL's spelling because five parts have exactly one
 * PLL and a `plls:` map would have rewritten all five for nothing. A file that
 * writes the SYS PLL as `plls.PLL` instead is read identically, so neither
 * spelling is the special case and nothing downstream has to ask which was used.
 *
 * Each entry: `{ id, def, sys, label, output }`. `output` is the name other taps
 * cite — `PLLCLK` for the SYS PLL, `<id>_CLK` for a named one that does not say.
 */
export function pllList(c) {
  if (!c) return [];
  const named = c.plls || {};
  const sysDef = c.pll || named.PLL || null;
  const entry = (id, def, sys) => ({
    id, def, sys,
    label: def.label || (sys ? 'PLL' : id),
    output: def.output || (sys ? 'PLLCLK' : id + '_CLK'),
  });
  const out = [];
  if (sysDef) out.push(entry('PLL', sysDef, true));
  for (const [id, def] of Object.entries(named)) {
    if (id === 'PLL' || !def) continue;
    out.push(entry(id, def, false));
  }
  return out;
}

// The node id the UI and `feeding` use for a PLL. The SYS PLL is `PLL` — it was
// that before `plls:` existed and an older bundle's key must keep meaning the
// same thing — and every other one is `pll:<id>`, which cannot collide with an
// oscillator, a prescaler (`pre:`) or a derived tap (`drv:`).
export const pllNode = p => (p.sys ? 'PLL' : 'pll:' + p.id);

/**
 * One PLL's live state. The SYS PLL keeps the flat `pllIn` / `pllMul` / `pllPre` keys
 * every project file and the RCC codegen already write; a named PLL lives in
 * `S.clock.plls[<id>]` as `{ in, pre, mul, div }`.
 *
 * `pre` is the divider IN FRONT of the multiplier (`prediv:` in the file — CH32H417's
 * PLL_SRC_DIV, one 6-bit field shared by every PLLSRC choice). It is a separate dial
 * rather than more `inputs:` entries because the PLL's input range is checked AFTER it.
 */
export function pllState(p, k) {
  if (!k) return { in: 0 };
  const held = (k.plls || {})[p.id] || {};
  if (!p.sys) return held;
  return { in: k.pllIn || 0, pre: k.pllPre, mul: k.pllMul, div: held.div };
}

function pllDefaultState(p) {
  const st = { in: 0 };
  const pres = p.def.prediv || [], muls = p.def.multipliers || [], divs = p.def.dividers || [];
  if (pres.length) st.pre = pres[0];
  if (muls.length) st.mul = muls[0];
  if (divs.length) st.div = divs[0];
  return st;
}

// ---------------------------------------------------------------------------
//  Taps (prescalers)
// ---------------------------------------------------------------------------

/**
 * One entry of a tap's `source:` LIST, normalised. A plain string is a bare clock
 * signal with no built-in divider (`div: 1`); an object `{ name, source, div }` — the
 * SAME shape a PLL's own `inputs:` entries already use — names a MUX LEG that divides
 * its source before the signal ever reaches this tap. CH32H417's LTDC choice 01,
 * "SERDES_PLL clock divided by 2" (`CH32H417RM.md:4085-4089`), is not a bare source:
 * the mux itself carries a divider on that one leg, so the entry has to be able to
 * say so. `name` is what the UI shows and what `S.clock.preSrc` stores — for a plain
 * string it is the source name itself, so nothing here changes for the six muxes that
 * do not need this.
 */
const normSrcEntry = e => (typeof e === 'string' ? { name: e, source: e, div: 1 }
  : { name: e.name, source: e.source, div: e.div || 1 });

const sysclkEntries = c => c.sysclk.sources.map(normSrcEntry);

export function sysclkEntry(c, name) {
  const entry = c.sysclk.sources.find(e => (typeof e === 'string' ? e : e.name) === name);
  return entry === undefined ? null : normSrcEntry(entry);
}

/** The sources a tap offers when its `source:` is a LIST, as display/stored names,
 * else null. Every existing caller that used this as "the list of source names" is
 * unaffected: a plain-string entry's name IS the source name. */
export const tapSources = v => (v && Array.isArray(v.source)
  ? v.source.filter(Boolean).map(e => normSrcEntry(e).name) : null);

/** The full `{ name, source, div }` entries of a tap's source LIST, else null. */
export const tapSourceEntries = v => (v && Array.isArray(v.source)
  ? v.source.filter(Boolean).map(normSrcEntry) : null);

/**
 * The entry a tap is taking RIGHT NOW, resolved to `{ name, source, div }`. A chosen
 * NAME the file no longer offers falls back to the first entry — the same rule the
 * GPIO speed follows, and for the same reason: state that names something the part
 * does not have must never reach a frequency or the generated C.
 */
export function tapSourceEntry(v, name, k) {
  const list = tapSourceEntries(v);
  if (!list) return v.source ? { name: v.source, source: v.source, div: 1 } : null;
  const chosen = ((k || {}).preSrc || {})[name];
  return list.find(e => e.name === chosen) || list[0];
}

/**
 * The underlying clock SIGNAL a tap is taking right now — never the mux leg's own
 * divider, only what feeds it. This is what the tree graph and every frequency-base
 * lookup already used before a leg could carry a divider, so every caller of this
 * function is unchanged; `tapMuxDiv()` below is the new half.
 */
export function tapSource(v, name, k) {
  const e = tapSourceEntry(v, name, k);
  return e ? e.source : null;
}

/** The divider the CURRENTLY chosen mux leg itself carries, independent of the tap's
 * own `options:`/`k.pre`. 1 for a bare source or a plain-string entry, so a tap that
 * does not need this computes exactly as it did before this existed. */
export function tapMuxDiv(v, name, k) {
  const e = tapSourceEntry(v, name, k);
  return (e && e.div) || 1;
}

/**
 * The two pieces every "how is this tap set" display needs, resolved once:
 * `from` (the mux leg's own display NAME right now — e.g. "SERDES_PLL clock / 2",
 * not the bare signal it divides — or '' when the tap has no `source:` at all)
 * and `div` (this tap's OWN `options:`-driven divider as a string, or '' when it
 * has none — a bare mux like RNG carries nothing here; a divider one of its LEGS
 * carries is already folded into that leg's own `from` name).
 *
 * ONE function, called by `codegen.js`'s generated-C comment (`rccSection()`)
 * and `export.js`'s `clockSummaryMarkdown()`, so the two cannot drift into
 * showing two different things about the same tap — which is exactly how they
 * did: `rccSection()` already resolved a mux leg correctly; `clockSummaryMarkdown()`
 * printed the raw `v.source` (an array, for any multi-entry mux) and `k.pre[name]`
 * (unconditionally, even when the tap has no divider control at all) straight into
 * a template string, producing `/undefined` for every bare mux (RNG, I2S2, I2S3,
 * HSADC, ETH1G) and `[object Object]` for every leg-divider entry (LTDC, ETH1G) —
 * a defect a user-facing report carried while the generated C, built from the
 * same facts through code that had already been fixed, stayed correct the whole
 * time (main's finding, 2026-09-14, reproduced from the repo owner's own screen).
 */
export function tapSetting(v, name, k) {
  const from = tapSources(v) ? tapSourceEntry(v, name, k).name : (v.source || '');
  const div = (k && k.pre || {})[name] !== undefined ? String((k.pre || {})[name]) : '';
  return { from, div };
}

// Initial clock state for an MCU's `clock:` block (null when the file has none).
//
// `preSrc` and `plls` are written only when the part HAS a mux or a second PLL,
// so a project saved for one of the five single-PLL parts round-trips byte for
// byte against a build that predates this schema.
export function defaultClock(c) {
  if (!c) return null;
  const pre = {}, preSrc = {};
  for (const [name, v] of Object.entries(c.prescalers || {})) {
    const opts = v.options || [];
    pre[name] = opts.some(o => String(o) === String(v.default)) ? v.default : opts[0];
    const list = tapSources(v);
    if (list) preSrc[name] = list.includes(v.default_source) ? v.default_source : list[0];
  }
  const plls = {};
  for (const p of pllList(c)) if (!p.sys) plls[p.id] = pllDefaultState(p);
  const sysPll = pllList(c).find(p => p.sys);
  const k = {
    hse: c.sources.HSE ? c.sources.HSE.mhz : 8,
    pllIn: 0,
    pllMul: sysPll && (sysPll.def.multipliers || []).length ? sysPll.def.multipliers[0] : 1,
    sys: normSrcEntry(c.sysclk.sources[0]).name,
    pre,
  };
  if (sysPll && (sysPll.def.prediv || []).length) k.pllPre = sysPll.def.prediv[0];
  if (Object.keys(preSrc).length) k.preSrc = preSrc;
  if (Object.keys(plls).length) k.plls = plls;
  if (c.performance) k.performance = false;
  return k;
}

// Keep the part's normal limits intact for undo, reset and solver candidates.
export function clockForMode(c, k) {
  if (!c?.performance || k?.performance !== true) return c;
  const prescalers = { ...c.prescalers };
  for (const [name, max_mhz] of Object.entries(c.performance.max_mhz)) {
    prescalers[name] = { ...prescalers[name], max_mhz };
  }
  return { ...c, prescalers };
}

// Firmware startup is narrower than the electrical clock tree's planning limits.
export function rccStartupIssue(r, m = M, s = S) {
  const spec = m.codegen?.rcc?.startup;
  if (spec?.flash_read_max_mhz !== undefined && r.HCLK > spec.flash_read_max_mhz)
    return `Firmware requires HCLK at or below ${spec.flash_read_max_mhz} MHz for Flash reads. Increase the bus divider.`;
  if (s.clock?.performance !== true) return null;
  if (!spec?.performance) return 'No Performance regulator setup is available.';
  if (s.clock.performanceConfirmed !== true)
    return 'Confirm the internal VDDK supply and thermal conditions on the Clock tab.';
  return null;
}

// The root prescaler (the one with no `source:`) — AHB on F1-style parts, HB on V00x.
export const firstPre = c => Object.keys(c.prescalers || {}).find(n => !(c.prescalers[n].source));
export function clockTargetMax(c, name, m = M) {
  const electrical = c.prescalers[name].max_mhz;
  const flash = name === hclkTap(c) ? m.codegen?.rcc?.startup?.flash_read_max_mhz : undefined;
  return flash === undefined ? electrical : Math.min(electrical ?? Infinity, flash);
}

// The prescaler whose output IS HCLK, the bus clock. The root one unless the file says
// otherwise with `clock.hclk:` — CH32H417 divides SYSCLK twice, HPRE to its V5F core
// and then FPRE to HCLK (SDK `RCC_GetClocksFreq()`), so its root is a core clock.
export const hclkTap = c => (c && c.hclk && (c.prescalers || {})[c.hclk] ? c.hclk : firstPre(c || {}));

/**
 * Which node ids carry a clock right now. Ids match what the UI draws:
 * HSI/HSE/LSI/LSE, PLL, `pll:<name>`, SYSCLK, `pre:<name>`, `drv:<name>`. "Not
 * feeding" is a DISPLAY fact (dashed and dimmed) — it never means the user may
 * not pick it.
 */
function feedingSet(c, k, sysSource, mcoSource, ethernet) {
  const on = new Set(['SYSCLK']);
  const fp = firstPre(c);
  const plls = pllList(c);
  const byOutput = {};
  for (const p of plls) byOutput[p.output] = p;

  // 1. the PLLs something asks for. A PLL a tap hangs off keeps running even when
  //    SYSCLK comes from somewhere else (USB on the dummy part, USBFS on H417).
  const want = new Set();
  if (byOutput[sysSource]) want.add(byOutput[sysSource].id);
  else if (sysSource) on.add(sysSource);
  if (byOutput[mcoSource]) want.add(byOutput[mcoSource].id);
  else if (mcoSource) on.add(mcoSource);
  if (ethernet) want.add('ETH_PLL');
  for (const [name, v] of Object.entries(c.prescalers || {})) {
    const s = tapSource(v, name, k);
    if (s && byOutput[s]) want.add(byOutput[s].id);
  }
  // …and whatever feeds THEM, which may be another PLL (H417's USBHS_PLL can take
  // the SYS PLL's output divided down). Bounded by the number of PLLs, so a file
  // that wires two of them in a circle stops instead of spinning.
  for (let pass = 0; pass <= plls.length; pass++) {
    for (const p of plls) {
      if (!want.has(p.id)) continue;
      const inp = (p.def.inputs || [])[pllState(p, k).in || 0];
      if (!inp) continue;
      if (byOutput[inp.source]) want.add(byOutput[inp.source].id); else on.add(inp.source);
    }
  }
  for (const p of plls) if (want.has(p.id)) on.add(pllNode(p));

  // 2. the taps, in dependency order rather than file order: a mux may point at a
  //    prescaler declared later in the file, and "unresolved" must not read as "off".
  if (fp) on.add('pre:' + fp);
  const baseNode = (name, v) => {
    const s = tapSource(v, name, k);
    if (!s || s === fp) return fp ? 'pre:' + fp : 'SYSCLK';
    if (byOutput[s]) return pllNode(byOutput[s]);
    if (s === 'SYSCLK') return 'SYSCLK';
    if (s !== name && (c.prescalers || {})[s]) return 'pre:' + s;
    if ((c.sources || {})[s]) return s;
    return fp ? 'pre:' + fp : 'SYSCLK';
  };
  const left = Object.entries(c.prescalers || {}).filter(([n]) => n !== fp);
  for (let pass = 0; pass <= left.length; pass++) {
    for (const [name, v] of left) if (on.has(baseNode(name, v))) on.add('pre:' + name);
  }
  for (const d of c.derived || []) if (!fp || on.has('pre:' + fp)) on.add('drv:' + d.name);
  return on;
}

/**
 * Every choice the DATA allows, for every mux and prescaler — never filtered by
 * the current state. The UI binds its <select>s straight to this, so a source is
 * missing from the list only when the MCU file says the part cannot do it.
 */
export function clockSelectable(m = M) {
  const c = m.clock;
  if (!c) return { sys: [], sysEntries: [], pllIn: [], pllPre: [], pllMul: [], pre: {}, preSrc: {}, plls: {} };
  const inputsOf = def => (def.inputs || []).map((i, index) =>
    ({ index, name: i.name, source: i.source, div: i.div || 1 }));
  const list = pllList(c), sysPll = list.find(p => p.sys);
  const plls = {};
  for (const p of list) {
    plls[p.id] = {
      id: p.id, label: p.label, output: p.output, sys: p.sys,
      inputs: inputsOf(p.def),
      prediv: [...(p.def.prediv || [])],
      multipliers: [...(p.def.multipliers || [])],
      dividers: [...(p.def.dividers || [])],
      fixed: p.def.output_mhz !== undefined,
    };
  }
  const pre = Object.entries(c.prescalers || {}), sysEntries = sysclkEntries(c);
  return {
    sys: sysEntries.map(e => e.name),
    sysEntries,
    pllIn: sysPll ? inputsOf(sysPll.def) : [],
    pllPre: sysPll ? [...(sysPll.def.prediv || [])] : [],
    pllMul: sysPll ? [...(sysPll.def.multipliers || [])] : [],
    // `options:` is not required on a tap whose ONLY divider lives in its mux legs
    // (LTDC's choice 01, "SERDES_PLL clock divided by 2" — RM 4085-4089 — needs no
    // separate divider select at all). `[...v.options]` on an absent `options:` used
    // to throw; a tap that never needed this stays byte-for-byte, since every one
    // already declares `options:`.
    pre: Object.fromEntries(pre.map(([n, v]) => [n, [...(v.options || [])]])),
    preSrc: Object.fromEntries(pre.filter(([, v]) => tapSources(v)).map(([n, v]) => [n, tapSources(v)])),
    // The FULL entries behind `preSrc`'s plain names, `{ name, source, div }` each —
    // the UI's tree needs `.source` to draw the right edge for a leg whose display
    // name ("SERDES_PLL /2") is not itself a node the tree otherwise knows.
    preSrcEntries: Object.fromEntries(pre.filter(([, v]) => tapSources(v)).map(([n, v]) => [n, tapSourceEntries(v)])),
    plls,
  };
}

// Does HSE reach SYSCLK, directly or through the PLL chain? The RCC coupling
// hangs off this: CubeMX switches the crystal on the moment the mux points at it.
// The chain is WALKED rather than the one `clock.pll` hop it used to be, because a
// part may put a second PLL between the crystal and SYSCLK.
export function hseFeedsSysclk(m = M, s = S) {
  const c = m.clock, k = s.clock;
  if (!c || !k) return false;
  const source = sysclkEntry(c, k.sys)?.source;
  if (source === 'HSE') return true;
  const list = pllList(c), byOutput = {};
  for (const p of list) byOutput[p.output] = p;
  let p = byOutput[source];
  for (let guard = 0; p && guard <= list.length; guard++) {
    const inp = (p.def.inputs || [])[pllState(p, k).in || 0];
    if (!inp) return false;
    if (inp.source === 'HSE') return true;
    p = byOutput[inp.source];
  }
  return false;
}

/**
 * Every frequency in MHz. Back-compatible keys (SYSCLK, HCLK, PLLCLK, pllIn,
 * every prescaler output, every derived tap, `over`) plus the round-2 shape the
 * clock UI binds to: `sources`, `pll`, `plls`, `sysclk`, `hclk`, `feeding`,
 * `under`, `selectable`.
 *
 * NOTE for MCU files: prescaler names, derived-tap names and PLL OUTPUT names all
 * share this object with the keys above, so none of them may be called `sources`,
 * `pll`, `plls`, `feeding`, `over`, `under`, `selectable`, `sysclk` or `hclk`.
 */
export function clockCalc(m = M, s = S) {
  const k = s.clock, c = clockForMode(m.clock, k), out = { over: [], under: [] };
  // Every oscillator the file declares, not the four CH32V006 happens to have: a
  // part may name its input clock anything (H417 feeds USBHS_PLL from ETHCLK_20M),
  // and a source with no entry here is a source no tap could ever resolve.
  const src = {};
  for (const [name, d] of Object.entries(c.sources || {})) {
    src[name] = d.khz !== undefined ? d.khz / 1000 : (name === 'HSE' ? k.hse : d.mhz);
  }

  // ---- the PLLs, resolved in dependency order --------------------------------
  // A PLL may take another PLL's output, so file order is not evaluation order.
  const plls = pllList(c);
  out.plls = {};
  const record = (p, inMhz, mhz, st, inp) => {
    out[p.output] = mhz;
    out.plls[p.id] = {
      id: p.id, label: p.label, output: p.output, sys: p.sys,
      in: inMhz, out: mhz,
      mul: p.def.output_mhz !== undefined ? null : (st.mul !== undefined ? Number(st.mul) : 1),
      pre: st.pre !== undefined ? Number(st.pre) : 1,
      div: st.div !== undefined ? Number(st.div) : 1,
      index: st.in || 0, source: inp ? inp.source : null, name: inp ? inp.name : null,
      fixed: p.def.output_mhz !== undefined,
    };
  };
  const pendingPll = [...plls];
  for (let pass = 0; pass <= plls.length && pendingPll.length; pass++) {
    for (let i = pendingPll.length - 1; i >= 0; i--) {
      const q = pendingPll[i], st = pllState(q, k);
      const inp = (q.def.inputs || [])[st.in || 0] || null;
      const from = inp ? (src[inp.source] !== undefined ? src[inp.source] : out[inp.source]) : 0;
      if (from === undefined) continue;            // its input is a PLL not resolved yet
      const inMhz = inp ? from / (inp.div || 1) / (st.pre !== undefined ? Number(st.pre) : 1) : 0;
      const mhz = q.def.output_mhz !== undefined ? Number(q.def.output_mhz)
        : inMhz * (st.mul !== undefined ? Number(st.mul) : 1) / (st.div !== undefined ? Number(st.div) : 1);
      record(q, inMhz, mhz, st, inp);
      pendingPll.splice(i, 1);
    }
  }
  // A PLL whose input never resolves (a file that wires two of them in a circle)
  // prints nothing rather than a number nobody can trace.
  for (const q of pendingPll) record(q, 0, 0, pllState(q, k), null);

  const sysPll = out.plls.PLL;
  out.pllIn = sysPll ? sysPll.in : 0;
  out.PLLCLK = sysPll ? sysPll.out : 0;
  // Which nodes carry a clock decides whether an INPUT limit counts: a PLL nobody uses
  // is off, and its reference being wrong for it is not a fault of this configuration.
  const mco = m.codegen?.rcc?.mco;
  const mcoChoice = mco?.sources && s.periph?.[mco.peripheral]?.settings[mco.setting];
  if (mco?.sources) out.mcoSource = mco.sources[mcoChoice];
  const sys = sysclkEntry(c, k.sys);
  const on = feedingSet(c, k, sys?.source, out.mcoSource, ethernetMode(m, s));
  for (const q of plls) {
    const rp = out.plls[q.id], d = q.def;
    if (d.max_mhz && rp.out > d.max_mhz) out.over.push(q.id);
    if (d.min_mhz && rp.out < d.min_mhz) { out.over.push(q.id); out.under.push(q.id); }
    if (d.target_mhz && Math.abs(rp.out - d.target_mhz) > 0.01) {
      out.over.push(q.id);
      if (rp.out < d.target_mhz) out.under.push(q.id);
    }
    if (!on.has(pllNode(q)) || out.over.includes(q.id)) continue;
    // `in_mhz:` is the list of references the PLL can be TOLD it has (a REFSEL field):
    // any other input frequency and the fixed output it prints is not what it makes.
    const inList = Array.isArray(d.in_mhz) ? d.in_mhz : null;
    if ((d.in_min_mhz !== undefined && rp.in < d.in_min_mhz)
        || (inList && !inList.some(f => Math.abs(Number(f) - rp.in) < 1e-6))) {
      out.over.push(q.id);
      if (d.in_min_mhz !== undefined && rp.in < d.in_min_mhz) out.under.push(q.id);
    } else if (d.in_max_mhz !== undefined && rp.in > d.in_max_mhz) out.over.push(q.id);
  }

  out.SYSCLK = sys ? (src[sys.source] ?? out[sys.source] ?? 0) / sys.div : 0;
  const mcoDiv = mco?.divisors?.[mcoChoice];
  if (mcoDiv) out.MCO = (src[out.mcoSource] ?? out[out.mcoSource]) / mcoDiv;
  if (c.sysclk.max_mhz && out.SYSCLK > c.sysclk.max_mhz) out.over.push('SYSCLK');

  // ---- the taps, also in dependency order ------------------------------------
  const p = c.prescalers || {}, fp = firstPre(c), hk = hclkTap(c);
  const divOf = name => {
    const held = k.pre ? k.pre[name] : undefined;
    return held !== undefined ? held : ((p[name].options || [1])[0]);
  };
  // The root prescaler's output. It is HCLK unless `clock.hclk:` names a tap further
  // down, in which case it is published under its own name and HCLK is set below.
  const rootOut = out.SYSCLK / (fp ? divOf(fp) : 1);
  out.HCLK = rootOut;
  if (fp && hk !== fp) out[fp] = rootOut;
  if (fp && p[fp].max_mhz && rootOut > p[fp].max_mhz) out.over.push(fp);

  const baseOf = (name, v) => {
    const s = tapSource(v, name, k);
    let base;
    if (!s || s === fp) base = rootOut;
    else if (s === 'SYSCLK') base = out.SYSCLK;
    else base = src[s] !== undefined ? src[s] : out[s];  // PLLCLK, a named PLL output, another tap
    if (base === undefined) return undefined;
    // The MUX LEG's own divider, if the chosen entry carries one — applied here,
    // before this tap's own `options:`/`k.pre`, because RM 4085-4089's "SERDES_PLL
    // clock divided by 2" is a property of picking THAT leg, not a separate dial.
    const md = tapMuxDiv(v, name, k);
    return md !== 1 ? base / md : base;
  };
  const taps = Object.entries(p).filter(([n]) => n !== fp);
  const unresolved = [...taps];
  for (let pass = 0; pass <= taps.length && unresolved.length; pass++) {
    for (let i = unresolved.length - 1; i >= 0; i--) {
      const [name, v] = unresolved[i];
      const base = baseOf(name, v);
      if (base === undefined) continue;
      out[name] = base / divOf(name);
      unresolved.splice(i, 1);
    }
  }
  // A tap whose source names nothing this file declares hangs off HCLK, which is
  // what it did before muxes existed; the validator is where that becomes an error.
  for (const [name] of unresolved) out[name] = rootOut / divOf(name);
  if (hk && hk !== fp && out[hk] !== undefined) out.HCLK = out[hk];

  // The limit checks stay in FILE order so the `over` list reads the way the tree
  // is drawn, whatever order the frequencies had to be computed in.
  for (const [name, v] of taps) {
    if (v.max_mhz && out[name] > v.max_mhz) out.over.push(name);
    if (v.min_mhz && out[name] < v.min_mhz) { out.over.push(name); out.under.push(name); }
    if (v.target_mhz && Math.abs(out[name] - v.target_mhz) > 0.01) {
      out.over.push(name);
      if (out[name] < v.target_mhz) out.under.push(name);
    }
  }
  for (const d of c.derived || []) {
    const base = d.source && d.source !== fp
      ? (src[d.source] !== undefined ? src[d.source] : out[d.source])
      : out.HCLK;
    out[d.name] = (base === undefined ? out.HCLK : base) / d.div;
  }
  if (c.sources.HSE && (k.hse < c.sources.HSE.min_mhz || k.hse > c.sources.HSE.max_mhz)) {
    out.over.push('HSE');
    if (k.hse < c.sources.HSE.min_mhz) out.under.push('HSE');
  }

  // ---- the shape the clock UI binds to -------------------------------------
  // `over` stays the full "out of specification" list (too fast, too slow, off
  // target) so every red box keeps its meaning; `under` is the subset that is
  // too SLOW, for a UI that wants to word the two cases differently.
  out.feeding = { SYSCLK: true };
  if (mco?.sources) out.feeding.MCO = !!out.mcoSource;
  for (const id of Object.keys(c.sources)) out.feeding[id] = on.has(id);
  for (const q of plls) out.feeding[pllNode(q)] = on.has(pllNode(q));
  for (const name of Object.keys(p)) out.feeding['pre:' + name] = on.has('pre:' + name);
  for (const d of c.derived || []) out.feeding['drv:' + d.name] = on.has('drv:' + d.name);

  out.sources = {};
  for (const [name, d] of Object.entries(c.sources)) {
    out.sources[name] = {
      mhz: src[name],
      feeding: on.has(name),
      fixed: !!d.fixed,
      editable: !d.fixed && d.khz === undefined,
      min_mhz: d.min_mhz, max_mhz: d.max_mhz,
      over: out.over.includes(name),
    };
  }
  // `pll` is the SYS PLL alone and keeps every key it had; `plls` is the map.
  out.pll = sysPll ? {
    in: sysPll.in, out: sysPll.out, mul: sysPll.mul === null ? 1 : sysPll.mul, pre: sysPll.pre,
    index: sysPll.index, source: sysPll.source, name: sysPll.name,
    feeding: on.has('PLL'),
  } : null;
  for (const q of plls) out.plls[q.id].feeding = on.has(pllNode(q));
  out.sysclk = out.SYSCLK;
  out.hclk = out.HCLK;
  out.selectable = clockSelectable(m);
  return out;
}

/**
 * The clock settings that bring each tap in `targets` (`{ <tap>: MHz }`) to the
 * requested frequency, or to the nearest one at or below it (above only when nothing
 * is at or below). A target must sit on the SYSCLK chain: the root prescaler or a tap
 * fed, tap by tap, from it. The search may change the SYSCLK source, the SYS PLL
 * input, pre-divider and multiplier, and every divider on the chain - never the
 * crystal value, a mux or another PLL.
 *
 * Among equally close settings it prefers, in order: fewest source switches, fewest
 * other running clocks moved, chain taps nearest their current value, the lowest PLL
 * output (power), the highest PLL input (jitter), fewest changed fields. A setting
 * that adds an entry to clockCalc().over is never returned.
 *
 * Returns `{ patch, got, exact, changes }` - `patch` is for setClock() - or null.
 */
export function solveClock(targets, m = M, s = S) {
  const k = s && s.clock, c = clockForMode(m?.clock, k);
  if (!c || !k || !targets) return null;
  const p = c.prescalers || {}, fp = firstPre(c);
  const want = Object.entries(targets).filter(([n, v]) => p[n] && Number(v) > 0).map(([n, v]) => [n, Number(v)]);
  if (!fp || !want.length) return null;

  // SYSCLK -> root -> ... -> each target, parents before children.
  const chain = [], parent = {}, muxDiv = {};
  for (const [n] of want) {
    const path = [];
    for (let t = n; t && path.length <= Object.keys(p).length; t = t === fp ? null : tapSource(p[t], t, k)) {
      if (!p[t]) return null;
      path.unshift(t);
    }
    if (path[0] !== fp) return null;
    path.forEach((t, i) => { if (i) { parent[t] = path[i - 1]; muxDiv[t] = tapMuxDiv(p[t], t, k); } });
    for (const t of path) if (!chain.includes(t)) chain.push(t);
  }
  // Taps fed from the chain keep their divider while their limits hold; otherwise
  // they take the smallest divider that fits (V5F up -> FPRE must divide more).
  const below = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const t of Object.keys(p)) {
      if (t === fp || chain.includes(t) || below.includes(t)) continue;
      const src = tapSource(p[t], t, k);
      if (!(chain.includes(src) || below.includes(src))) continue;
      parent[t] = src; muxDiv[t] = tapMuxDiv(p[t], t, k);
      below.push(t); grew = true;
    }
  }
  const hk = hclkTap(c), flash = m.codegen?.rcc?.startup?.flash_read_max_mhz;
  const fits = (t, mhz) => !(t === hk && mhz > flash)
    && !(p[t].max_mhz && mhz > p[t].max_mhz * (1 + 1e-9))
    && !(p[t].min_mhz && mhz < p[t].min_mhz * (1 - 1e-9));
  // The root tap is published as HCLK alone when it IS HCLK (clockCalc()).
  const mhzOf = (r, t) => (r[t] !== undefined ? r[t] : t === fp ? r.HCLK : undefined);
  let combos = [[]];
  for (const t of chain) {
    const opts = (p[t].options || []).length ? p[t].options : [1];
    if (combos.length * opts.length > 2e5) return null;
    combos = combos.flatMap(a => opts.map(d => [...a, Number(d)]));
  }

  // Every SYSCLK the search may pick: each source as it runs now, and the SYS PLL over
  // every input, pre-divider and multiplier whose input and output ranges hold.
  const cur = clockCalc(m, s);
  const sysPll = pllList(c).find(q => q.sys);
  const srcMhz = n => (cur.sources[n] ? cur.sources[n].mhz : cur[n]);
  const sysC = [];
  for (const { name: sys, source, div: sysDiv } of cur.selectable.sysEntries) {
    if (!(sysPll && source === sysPll.output && sysPll.def.output_mhz === undefined)) {
      const mhz = srcMhz(source) / sysDiv;
      if (mhz > 0) sysC.push({ mhz, set: { sys }, pllIn: 0, pllOut: 0 });
      continue;
    }
    const d = sysPll.def, div = Number(pllState(sysPll, k).div || 1);
    (d.inputs || []).forEach((inp, i) => {
      const from = srcMhz(inp.source);
      if (!(from > 0)) return;
      for (const pre of (d.prediv || []).length ? d.prediv : [null]) {
        const inMhz = from / (inp.div || 1) / (pre === null ? 1 : Number(pre));
        if ((d.in_min_mhz !== undefined && inMhz < d.in_min_mhz) || (d.in_max_mhz !== undefined && inMhz > d.in_max_mhz)) continue;
        for (const mul of d.multipliers || [1]) {
          const out = inMhz * Number(mul) / div;
          if ((d.max_mhz && out > d.max_mhz) || (d.min_mhz && out < d.min_mhz)) continue;
          const set = { sys, pllIn: i, pllMul: mul };
          if (pre !== null) set.pllPre = pre;
          sysC.push({ mhz: out / sysDiv, set, pllIn: inMhz, pllOut: out });
        }
      }
    });
  }

  // Fast pass: chain frequencies and distance to target, no clockCalc().
  const EPS = 1e-9, cands = [];
  const belowOpts = Object.fromEntries(below.map(t => [t, ((p[t].options || []).length ? p[t].options : [1]).map(Number).sort((a, b) => a - b)]));
  for (const sc of sysC) {
    for (const cb of combos) {
      const f = {}, bd = {};
      let ok = true;
      for (let j = 0; j < chain.length && ok; j++) {
        const t = chain[j];
        f[t] = (j ? f[parent[t]] / muxDiv[t] : sc.mhz) / cb[j];
        ok = fits(t, f[t]);
      }
      for (const t of below) {
        if (!ok) break;
        const in_ = f[parent[t]] / muxDiv[t], held = Number(k.pre[t] ?? belowOpts[t][0]);
        bd[t] = fits(t, in_ / held) ? held : (belowOpts[t].find(d => fits(t, in_ / d)) ?? held);
        f[t] = in_ / bd[t];
        if (t === hk && f[t] > flash) ok = false;
      }
      if (!ok) continue;
      let dev = 0, above = 0;
      for (const [n, w] of want) {
        dev = Math.max(dev, Math.abs(f[n] - w) / w);
        if (f[n] > w * (1 + EPS)) above = 1;
      }
      cands.push({ sc, cb, bd, f, above, dev: Math.round(dev * 1e9) / 1e9 });
    }
  }
  cands.sort((a, b) => (a.above - b.above) || (a.dev - b.dev));

  // Slow pass, one tier of equally close candidates at a time, through clockCalc().
  const curOver = new Set(cur.over);
  const others = [
    ...Object.keys(p).filter(n => !chain.includes(n)).map(n => [n, 'pre:' + n]),
    ...(c.derived || []).map(d => [d.name, 'drv:' + d.name]),
  ];
  const differs = (a, b) => !(Math.abs(a - b) <= EPS * Math.max(1, Math.abs(b)));
  const targeted = new Set(want.map(([n]) => n));
  const cmpKey = (a, b) => { for (let n = 0; n < a.length; n++) if (a[n] !== b[n]) return a[n] - b[n]; return 0; };
  let best = null, budget = 5000;
  for (let i = 0; i < cands.length && !best && budget > 0;) {
    let j = i;
    while (j < cands.length && cands[j].above === cands[i].above && cands[j].dev === cands[i].dev) j++;
    for (let q = i; q < j && budget-- > 0; q++) {
      const x = cands[q], pre = {};
      chain.forEach((t, n) => { if ((p[t].options || []).length) pre[t] = x.cb[n]; });
      for (const t of below) if ((p[t].options || []).length && String(x.bd[t]) !== String(k.pre[t])) pre[t] = x.bd[t];
      const patch = { ...x.sc.set, pre };
      const r = clockCalc(m, { ...s, clock: { ...k, ...x.sc.set, pre: { ...k.pre, ...pre } } });
      if (r.HCLK > flash) continue;
      if (r.over.some(o => !curOver.has(o)) || chain.some(t => differs(mhzOf(r, t), x.f[t]))) continue;
      const key = [
        (patch.sys !== k.sys) + (patch.pllIn !== undefined && patch.pllIn !== (k.pllIn || 0)),
        others.filter(([n, id]) => (r.feeding[id] || cur.feeding[id]) && differs(r[n], cur[n])).length,
        Math.round(chain.filter(t => !targeted.has(t))
          .reduce((a, t) => a + Math.abs(mhzOf(r, t) - mhzOf(cur, t)) / (mhzOf(cur, t) || 1), 0) * 1e9),
        x.sc.pllOut, -x.sc.pllIn,
        ['sys', 'pllIn', 'pllPre', 'pllMul'].filter(f => patch[f] !== undefined && String(patch[f]) !== String(k[f] ?? 0)).length
          + Object.entries(pre).filter(([t, d]) => String(d) !== String(k.pre[t])).length,
      ];
      if (!best || cmpKey(key, best.key) < 0) best = { key, patch, r, x };
    }
    i = j;
  }
  if (!best) return null;

  const { patch, r } = best;
  const inName = i => (((sysPll && sysPll.def.inputs) || [])[i] || {}).name;
  const changes = [];
  if (patch.sys !== k.sys) changes.push(`SYSCLK ${k.sys} \u2192 ${patch.sys}`);
  if (patch.pllIn !== undefined && patch.pllIn !== (k.pllIn || 0)) changes.push(`PLL input ${inName(k.pllIn || 0)} \u2192 ${inName(patch.pllIn)}`);
  if (patch.pllPre !== undefined && String(patch.pllPre) !== String(k.pllPre)) changes.push(`PLL \u00f7${k.pllPre} \u2192 \u00f7${patch.pllPre}`);
  if (patch.pllMul !== undefined && String(patch.pllMul) !== String(k.pllMul)) changes.push(`PLL \u00d7${k.pllMul} \u2192 \u00d7${patch.pllMul}`);
  for (const [t, d] of Object.entries(patch.pre)) if (String(d) !== String(k.pre[t])) changes.push(`${t} /${k.pre[t]} \u2192 /${d}`);
  return {
    patch,
    got: Object.fromEntries(want.map(([n]) => [n, mhzOf(r, n)])),
    exact: !best.x.above && best.x.dev === 0,
    changes,
  };
}

/**
 * The change that brings `name` (an entry of clockCalc().over) back into specification
 * without putting anything else out of it, or null. It turns dials only - a divider, a
 * PLL multiplier, pre-divider or post-divider - never a source, a mux or the crystal,
 * because those are the user's choice. `two` also tries every pair of dials on the path
 * that feeds `name`, for a PLL that needs ×mul and /div together. Among the changes that
 * work it prefers fewer dials, fewer remaining faults, fewer other running clocks moved,
 * then the smallest change of `name` itself. Returns `{ patch, label }` for setClock().
 */
export function clockFix(name, m = M, s = S, two = false) {
  const c = m && m.clock, k = s && s.clock;
  if (!c || !k) return null;
  const cur = clockCalc(m, s);
  if (!cur.over.includes(name)) return null;
  const curOver = new Set(cur.over);
  const p = c.prescalers || {}, fp = firstPre(c), plls = pllList(c);
  // Each dial: its node and every other setting it offers as [patch, label].
  const dials = [];
  for (const [t, v] of Object.entries(p)) {
    const held = (k.pre || {})[t] ?? (v.options || [])[0];
    dials.push({ node: t, opts: (v.options || []).filter(d => String(d) !== String(held)).map(d => [{ pre: { [t]: d } }, `${t} /${held} \u2192 /${d}`]) });
  }
  for (const q of plls) {
    if (q.def.output_mhz !== undefined) continue;
    const st = pllState(q, k);
    for (const [f, list, sign] of [['mul', q.def.multipliers, '\u00d7'], ['pre', q.def.prediv, '\u00f7'], ['div', q.def.dividers, '/']]) {
      if (q.sys && f === 'div') continue;
      dials.push({ node: q.id, opts: (list || []).filter(v => String(v) !== String(st[f])).map(v => [
        q.sys ? { [f === 'mul' ? 'pllMul' : 'pllPre']: v } : { plls: { [q.id]: { [f]: v } } },
        `${q.label} ${sign}${st[f]} \u2192 ${sign}${v}`]) });
    }
  }
  const merge = (a, b) => {
    const o = { ...a, ...b };
    if (a.pre || b.pre) o.pre = { ...a.pre, ...b.pre };
    if (a.plls || b.plls) {
      o.plls = { ...a.plls };
      for (const [id, st] of Object.entries(b.plls || {})) o.plls[id] = { ...o.plls[id], ...st };
    }
    return o;
  };
  const tries = dials.flatMap(d => d.opts.map(([patch, label]) => [patch, label, 1]));
  if (two) {
    // The nodes upstream of `name`, walked the way clockCalc() resolves them.
    const up = new Set();
    for (let n = name, guard = 0; n && guard < 64; guard++) {
      up.add(n);
      const q = plls.find(x => x.id === n || x.output === n);
      if (q) { up.add(q.id); const inp = (q.def.inputs || [])[pllState(q, k).in || 0]; n = inp && inp.source; }
      else if (n === 'SYSCLK') n = sysclkEntry(c, k.sys)?.source;
      else if (n === fp) n = 'SYSCLK';
      else if (p[n]) { const src = tapSource(p[n], n, k); n = !src || src === fp ? fp : src; }
      else n = null;
    }
    const near = dials.filter(d => up.has(d.node) && d.opts.length);
    for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) {
      for (const [pa, la] of near[i].opts) for (const [pb, lb] of near[j].opts) tries.push([merge(pa, pb), `${la}, ${lb}`, 2]);
    }
  }
  const val = (r, n) => (r[n] !== undefined ? r[n] : r.plls && r.plls[n] ? r.plls[n].out : 0);
  const moved = r => Object.keys(cur.feeding).filter(id => cur.feeding[id] && id !== name).map(id => id.replace(/^(pre|drv|pll):/, ''))
    .filter(n => Math.abs(val(r, n) - val(cur, n)) > 1e-9 * Math.max(1, val(cur, n))).length;
  let best = null;
  for (const [patch, label, n] of tries) {
    if (n === 2 && best) break;   // singles come first, and one dial always beats two
    const r = clockCalc(m, { ...s, clock: merge(k, patch) });
    if (r.over.includes(name) || r.over.some(o => !curOver.has(o))) continue;
    const key = [n, r.over.length, moved(r), Math.abs(val(r, name) - val(cur, name)) / (val(cur, name) || 1)];
    const i = best ? key.findIndex((x, j) => x !== best.key[j]) : 0;
    if (!best || (i >= 0 && key[i] < best.key[i])) best = { key, patch, label };
  }
  return best && { patch: best.patch, label: best.label };
}
// ---------------------------------------------------------------------------
//  Derived numbers a peripheral's parameters imply. These belong with the clock
//  maths because they all start from "which clock actually feeds this block".
// ---------------------------------------------------------------------------

/** MHz on the bus that feeds `pid`, from the MCU file's clock.buses. */
export function periphClockMhz(pid, m = M, s = S, r) {
  if (!m.clock) return null;
  r = r || clockCalc(m, s);
  const buses = m.clock.buses || {};
  for (const [bus, list] of Object.entries(buses)) {
    if (!Array.isArray(list) || !list.includes(pid)) continue;
    if (r[bus] !== undefined) return r[bus];
    if (bus === firstPre(m.clock)) return r.HCLK;
    return r.HCLK;
  }
  return r.HCLK !== undefined ? r.HCLK : r.SYSCLK;
}

export function ethernetMode(m = M, s = S) {
  const eth = m.codegen?.eth;
  if (!eth) return null;
  const selected = s.periph.ETH?.settings.Interface;
  return selected === eth.rgmii ? 'rgmii' : selected === eth.internal ? 'internal' : null;
}

export function ethernetClockIssue(r, m = M, s = S) {
  const mode = ethernetMode(m, s);
  if (!mode) return 'Select an Ethernet interface before enabling SMI or status outputs.';
  if (r.over.includes('ETH_PLL')) return 'Ethernet requires a 25 MHz HSE for ETH PLL.';
  if (mode === 'rgmii' && (r.over.includes('ETH1G') || Math.abs((r.ETH1G ?? 0) - 125) > 1e-6))
    return 'RGMII requires a valid 125 MHz ETH1G clock.';
  return null;
}

export function periphKernelClockRef(pid, c, m = M, s = S) {
  if (m.codegen?.backup_rtc?.peripheral === pid && m.codegen.backup_rtc.sources) return rtcClock(m, s);
  if (pid === 'ETH' && m.codegen?.eth && ethernetMode(m, s) !== 'rgmii')
    return ethernetMode(m, s) === 'internal' ? { source: 'ETH_PLL_CLK', div: 5 } : null;
  const explicit = c.peripherals?.[pid];
  if (explicit) return explicit;
  const fam = pid.replace(/\d+$/, '');
  const p = c.prescalers || {};
  return p[pid] ? pid : fam && p[fam] ? fam : null;
}

export function rtcClock(m = M, s = S) {
  const rtc = m.codegen?.backup_rtc;
  if (!rtc?.sources) return null;
  const name = s.periph[rtc.peripheral].settings[rtc.source_setting];
  return rtc.sources[name] || rtc.sources.LSI;
}

export function rtcClockIssue(m = M, s = S) {
  const ref = rtcClock(m, s);
  if (ref?.setting && s.periph[m.codegen.backup_rtc.controller].settings[ref.setting] === 'Disable')
    return `Enable ${ref.setting} in RCC before using it as the RTC clock source.`;
  return null;
}

export function hsadcTiming(m = M, s = S, result) {
  const tap = m.clock?.prescalers?.HSADC;
  const code = s.periph.HSADC?.params.clkdiv;
  if (!tap || !Number.isInteger(code) || code < 0 || code > 63) return null;
  const inputMhz = (result || clockCalc(m, s)).HSADC;
  if (!(inputMhz > 0)) return null;
  const div = code + 1;
  const clockMhz = inputMhz / div;
  // RM 12.2.2: one sampling clock plus four conversion clocks, after first setup.
  return {
    inputMhz, div, clockMhz, conversionNs: 5000 / clockMhz, msps: clockMhz / 5,
    warning: clockMhz > 100
      ? 'HSADC converter clock exceeds the 100 MHz typical operating point (DS Table 3-52). Increase CLKDIV unless the higher rate is qualified on the board.'
      : null,
  };
}

export function ltdcOutputIssue(r, m = M, s = S) {
  const tap = m.clock?.prescalers?.LTDC;
  if (!tap?.output_max_mhz || s.periph.LTDC?.settings['Sync and clock'] !== 'Enabled') return null;
  const mhz = (r || clockCalc(m, s)).LTDC;
  if (mhz > tap.output_max_mhz) return {
    severity: 'conflict',
    text: `LTDC pixel clock exceeds the ${tap.output_max_mhz} MHz maximum for the output pin. Increase LTDCDIV.`,
  };
  if (mhz > tap.output_check_above_mhz) return {
    severity: 'warning',
    text: `LTDC pixel clock above ${tap.output_check_above_mhz} MHz: check the clock pin supply and load (DS Table 3-45).`,
  };
  return null;
}

/**
 * Every clock the MCU file connects to `pid`: its dedicated kernel/PHY clock
 * (`clock.peripherals[pid]`, or a prescaler named after the peripheral or its
 * family) and its bus clock (`clock.buses`). Returns `[]` when the file declares
 * neither — never guesses HCLK for a block not on a documented bus.
 */
export function periphClocks(pid, m = M, s = S, clockResult) {
  const c = m && m.clock;
  if (!c || !pid) return [];
  const k = s.clock, r = clockResult || clockCalc(m, s);
  const p = c.prescalers || {}, fp = firstPre(c), hk = hclkTap(c);
  const plls = pllList(c), byOut = {};
  for (const q of plls) byOut[q.output] = q;
  const overSet = new Set(r.over || []);
  const busNames = new Set(Object.keys(c.buses || {}));
  const tapMhz = t => (t === fp && hk === fp ? r.HCLK : r[t]);

  const fromTap = (tap, label) => {
    if (!p[tap]) return null;
    const divs = [];
    let head = '', muxName = '', lastNext = '', cur = tap, guard = 0;
    while (cur && p[cur] && guard++ < 8) {
      const v = p[cur];
      const { from, div } = tapSetting(v, cur, k);
      const next = tapSource(v, cur, k) || (cur === fp ? 'SYSCLK' : (fp || 'SYSCLK'));
      if (div) divs.unshift(`/${div}`);
      lastNext = next;
      if (!p[next] || next === cur || next === hk || next === fp || busNames.has(next)) {
        head = from || next;
        break;
      }
      if (cur === tap && tapSources(v)) muxName = from || next;
      cur = next;
    }
    const base = muxName && muxName !== head ? `${muxName} \u00b7 ${head}` : head;
    const sep = base.includes(' / ') && divs.length ? ' \u00b7 ' : ' ';
    const detail = base ? (divs.length ? base + sep + divs.join(' ') : base) : divs.join(' ');
    const upPll = byOut[lastNext];
    return {
      label: label || tap,
      detail,
      freq: tapMhz(tap),
      unit: 'MHz',
      node: 'pre:' + tap,
      over: overSet.has(tap) || !!(upPll && upPll.def.output_mhz !== undefined && overSet.has(upPll.id)),
    };
  };

  const resolveRef = ref => {
    const raw = typeof ref === 'string' ? { source: ref, div: 1 } : ref;
    if (!raw || !raw.source) return null;
    const target = raw.source, div = raw.div || 1, divTxt = div !== 1 ? `/${div}` : '';
    if (p[target]) {
      const base = fromTap(target);
      return div === 1 ? base : { ...base, detail: [base.detail, divTxt].filter(Boolean).join(' '), freq: base.freq / div };
    }
    const d = (c.sources || {})[target];
    if (d) {
      const khz = d.khz !== undefined;
      const base = khz ? d.khz : (target === 'HSE' ? k.hse : d.mhz);
      return {
        label: target,
        detail: d.min_khz !== undefined
          ? `typical; ${d.min_khz / div}\u2013${d.max_khz / div} kHz`
          : divTxt || (d.fixed ? 'fixed' : ''),
        freq: base / div,
        unit: khz ? 'kHz' : 'MHz',
        node: target,
        over: overSet.has(target),
      };
    }
    const q = byOut[target] || (target === 'PLLCLK' ? plls.find(x => x.sys) : null);
    if (q) {
      return {
        label: q.id,
        detail: divTxt,
        freq: r.plls[q.id].out / div,
        unit: 'MHz',
        node: pllNode(q),
        over: overSet.has(q.id),
      };
    }
    const drv = (c.derived || []).find(x => x.name === target);
    if (drv) {
      return {
        label: drv.name,
        detail: `${drv.source || hk || 'HCLK'} /${drv.div * div}`,
        freq: r[drv.name] / div,
        unit: 'MHz',
        node: 'drv:' + drv.name,
        over: false,
      };
    }
    if (target === 'SYSCLK') {
      return { label: 'SYSCLK', detail: [k.sys, divTxt].filter(Boolean).join(' '), freq: r.SYSCLK / div, unit: 'MHz', node: 'SYSCLK', over: overSet.has('SYSCLK') };
    }
    return null;
  };

  let busTap = null, busEntry = null;
  for (const [bus, list] of Object.entries(c.buses || {})) {
    if (!Array.isArray(list)) continue;
    const hasPort = list.some(x => x.length === pid.length + 1 && x.startsWith(pid) && x >= pid + 'A' && x <= pid + 'Z');
    if (!list.includes(pid) && !hasPort) continue;
    busTap = p[bus] ? bus : hk;
    const lbl = busTap === hk ? `${bus} \u00b7 HCLK` : bus;
    busEntry = busTap ? fromTap(busTap, lbl)
      : { label: bus, detail: k.sys, freq: r.SYSCLK, unit: 'MHz', node: 'SYSCLK', over: overSet.has('SYSCLK') };
    break;
  }

  let kernEntry = null;
  const explicit = (c.peripherals || {})[pid] ||
    (m.codegen?.backup_rtc?.peripheral === pid && rtcClock(m, s));
  if (explicit) {
    kernEntry = resolveRef(explicit);
  } else {
    const ktap = periphKernelClockRef(pid, c, m, s);
    if (ktap && ktap !== busTap && ktap !== fp && ktap !== hk) kernEntry = fromTap(ktap);
  }

  if (kernEntry && busEntry) return [{ ...kernEntry, role: 'Kernel' }, { ...busEntry, role: 'Bus' }];
  if (kernEntry) return [{ ...kernEntry, role: '' }];
  if (busEntry) return [{ ...busEntry, role: '' }];
  return [];
}

/**
 * What the USART will actually do with the requested baud rate.
 *
 * Oversampling by 16 puts USARTDIV = fCK / (16 * baud) in BRR as a 12-bit mantissa
 * and a 4-bit sixteenth, so the register value is simply round(fCK / baud) and the
 * achievable rate is fCK / that. Returns null when the part has no such parameter.
 */
export function usartBaud(pid, m = M, s = S, clockResult) {
  const want = paramValue(pid, 'baud');
  if (want === undefined || want === null) return null;
  const mhz = periphClockMhz(pid, m, s, clockResult);
  if (!mhz) return null;
  const fck = mhz * 1e6;
  const requested = Number(want);
  const sdk = m.clock?.usart_brr;
  if (sdk && requested > fck / sdk.oversampling) {
    return { requested, clockMhz: mhz, brr: null, actual: null, errorPct: null,
      note: `${requested} Bd exceeds the ${sdk.oversampling}x sampling limit (HCLK/${sdk.oversampling} = ${Math.floor(fck / sdk.oversampling)} Bd)` };
  }
  // H417 EVT truncates USARTDIV before it rounds the four fractional bits.
  const brr = sdk
    ? Math.round(Math.floor(fck * sdk.divider_scale / (sdk.oversampling * requested)) * sdk.oversampling / sdk.divider_scale)
    : Math.round(fck / requested);
  if (!Number.isFinite(brr) || brr < 1) {
    return { requested, clockMhz: mhz, brr: null, actual: null, errorPct: null,
             note: `${requested} Bd is faster than this clock can divide down to` };
  }
  // BRR has a 12-bit mantissa and a 4-bit fraction (RM §19.11.3).
  if (sdk && brr > 0xFFFF) {
    return { requested, clockMhz: mhz, brr: null, actual: null, errorPct: null,
      note: `BRR ${brr} exceeds 16-bit maximum (65535)` };
  }
  const actual = fck / brr;
  const errorPct = ((actual - requested) / requested) * 100;
  return {
    requested, clockMhz: mhz, brr,
    actual: Math.round(actual * 100) / 100,
    errorPct: Math.round(errorPct * 1000) / 1000,
    mantissa: brr >> 4, fraction: brr & 0xf,
    note: Math.abs(errorPct) > 2.5
      ? `${errorPct.toFixed(2)}% error — most receivers need better than 2.5%`
      : '',
  };
}

// The counter mode, read off the option's SDK name rather than its display name.
function timerCounterSdk(pid) {
  const d = paramDefs(pid).find(x => x.key === 'counter');
  const v = String(paramValue(pid, 'counter'));
  const o = d && (d.options || []).find(x => String(x.name) === v);
  return String((o && o.sdk) || '');
}

function timerMode(pid) {
  const sdk = timerCounterSdk(pid);
  return /CenterAligned/.test(sdk) ? 'center' : /Down/.test(sdk) ? 'down' : 'up';
}

const paramMax = (pid, key) => Number((paramDefs(pid).find(d => d.key === key) || {}).max);

/** Counter and prescaler width in bits, read off the register maxima the file gives. */
export function timerBits(pid) {
  const bits = key => { const b = Math.log2(paramMax(pid, key) + 1); return Number.isInteger(b) ? b : null; };
  const counter = bits('period');
  return counter ? { counter, prescaler: bits('prescaler') } : null;
}

/**
 * What drives a timer's counter. The bus clock, unless the timer counts an external
 * input (ETR, encoder, a TIx pin) or, in external clock mode 1, another timer's TRGO -
 * then the rate follows the selected event on that master. `hz: null` with a `note` when
 * the rate cannot be known here, rather than a bus clock the counter does not see.
 */
export function timerClock(pid, seen = []) {
  const st = (S.periph[pid] || {}).settings || {};
  const none = note => ({ hz: null, src: null, note });
  if (/^ETR|External clock mode 2/.test(st['Clock Source'] || st.ETR || '')) return none('counts pulses on the ETR pin');
  if (st['Encoder Mode'] && st['Encoder Mode'] !== 'Disable') return none('counts encoder edges on CH1/CH2');
  if (paramValue(pid, 'smode') !== 'External clock mode 1') {
    const mhz = periphClockMhz(pid);
    return mhz ? { hz: mhz * 1e6, src: null, note: '' } : none('');
  }
  const ts = String(paramValue(pid, 'ts'));
  const o = ((paramDefs(pid).find(d => d.key === 'ts') || {}).options || []).find(x => x.name === ts);
  const master = o && o.master;
  if (!master) return none(`counts ${ts} edges`);
  if (master === pid || seen.includes(master)) return none(`${[...seen, pid, master].join(' → ')} is a loop`);
  if (!M.peripherals[master] || !isEnabled(master)) return none(`${master} is not enabled`);
  const mf = timerFrequency(master, M, S, [...seen, pid]);
  const { hz, why } = timerEventRate(master, 'TRGO', mf);
  return hz ? { hz, src: `${master} TRGO (${paramValue(master, 'trgo')})`, master, note: '' } : none(why);
}

/**
 * The output (PWM) frequency a timer's prescaler and period imply, in Hz, and the
 * update-event rate. An edge-aligned counter runs (PSC+1)(ARR+1) ticks per cycle; a
 * center-aligned one counts up to ARR and back, 2·ARR·(PSC+1) ticks, and raises an
 * update at both ends. RCR then lets only every (RCR+1)-th update through.
 * `hz` is null, with `clockNote` saying why, when the clock is unknown or ARR is zero.
 */
export function timerFrequency(pid, m = M, s = S, seen = []) {
  const psc = paramValue(pid, 'prescaler');
  const arr = paramValue(pid, 'period');
  if (psc === undefined || arr === undefined) return null;
  const clk = timerClock(pid, seen);
  const mode = timerMode(pid);
  const rcr = Number(paramValue(pid, 'rcr') || 0);
  const period = Number(arr);
  const ticks = (mode === 'center' ? 2 * period : period + 1) * (Number(psc) + 1);
  const r3 = x => Math.round(x * 1000) / 1000;
  const hz = clk.hz && period > 0 ? clk.hz / ticks : null;
  const upd = hz && hz * (mode === 'center' ? 2 : 1) / (rcr + 1);
  return { clockMhz: clk.hz && clk.hz / 1e6, clockSrc: clk.src,
           clockNote: period === 0 ? 'ARR = 0 stops the counter' : clk.note, master: clk.master || null,
           prescaler: Number(psc), period, mode, rcr,
           hz: hz && r3(hz), periodUs: hz && r3(1e6 / hz), updateHz: upd && r3(upd),
           hzExact: hz, updateHzExact: upd };                // unrounded, for a slave counting this one
}

/**
 * PSC and ARR for a wanted output frequency: the pair with the smallest error, and
 * among equal errors the smallest PSC - which is the largest ARR, so the finest duty
 * resolution. null when no pair reaches it.
 */
export function timerSolve(pid, want) {
  const f = timerFrequency(pid);
  want = Number(want);
  if (!f || !f.clockMhz || !(want > 0)) return null;
  const clk = f.clockMhz * 1e6;
  const pscMax = paramMax(pid, 'prescaler'), arrMax = paramMax(pid, 'period');
  const k = f.mode === 'center' ? 2 : 1, off = f.mode === 'center' ? 0 : 1;
  const n = clk / want / k;                            // (psc+1)·(arr+off)
  let best = null;
  for (let psc = Math.max(0, Math.ceil(n / (arrMax + off)) - 1); psc <= pscMax; psc++) {
    const a = n / (psc + 1) - off;
    if (a < 0.5) break;                                // ARR would round below 1 from here on
    for (const arr of [Math.floor(a), Math.ceil(a)]) {
      if (arr < 1 || arr > arrMax) continue;
      const hz = clk / (k * (psc + 1) * (arr + off));
      const err = Math.abs(hz - want);
      if (!best || err < best.err) best = { psc, arr, hz, err };
    }
    if (best && best.err === 0) break;
  }
  if (!best) return null;
  return { psc: best.psc, arr: best.arr, hz: Math.round(best.hz * 1000) / 1000,
           errPct: Math.round((best.hz - want) / want * 1e5) / 1e3 };
}

// 'pwm1' | 'pwm2' | null, from the register encoding (OCxM = 6 / 7).
const pwmMode = (pid, ch) => ({ 6: 'pwm1', 7: 'pwm2' })[channelParamRegisterValue(pid, ch, 'ocmode')] || null;

// Active-level share of PWM mode 1 for compare value `ccr` (RM: OCxREF is active while
// CNT < CCR counting up or centered, and while CNT <= CCR counting down).
function pwm1Duty(mode, arr, ccr) {
  if (mode === 'center') return arr ? Math.min(ccr, arr) / arr : 0;
  if (mode === 'down') return (Math.min(ccr, arr) + 1) / (arr + 1);
  return Math.min(ccr, arr + 1) / (arr + 1);
}

function pwm1Pulse(mode, arr, d) {
  if (mode === 'center') return Math.round(d * arr);
  if (mode === 'down') return Math.max(0, Math.round(d * (arr + 1)) - 1);
  return Math.round(d * (arr + 1));
}

/** Duty cycle of one channel in %, or null when the channel is not in a PWM mode. */
export function timerDuty(pid, ch, f = timerFrequency(pid)) {
  const pm = f && pwmMode(pid, ch);
  if (!pm) return null;
  const d = pwm1Duty(f.mode, f.period, Number(channelParamValue(pid, ch, 'pulse')));
  return Math.round((pm === 'pwm2' ? 1 - d : d) * 1e5) / 1e3;
}

// Output-compare phases as fractions of a cycle; input capture has no predictable phase.
export function timerCompareOffsets(pid, ch, f) {
  const st = S.periph[pid]?.settings || {};
  const ic = channelParamBlocks(pid).find(b => b.struct === 'TIM_ICInitTypeDef');
  if (ic && activeInstances(pid, ic).instances.some(r => r.n === ch && /input/i.test(String(st[r.setting])))) return null;
  const arr = f.period, ccr = Number(channelParamValue(pid, ch, 'pulse') || 0);
  if (ccr > arr) return [];
  if (f.mode !== 'center') return [(f.mode === 'down' ? arr - ccr : ccr) / (arr + 1)];
  if (!arr) return [];
  const up = ccr / (2 * arr), down = 1 - up;
  const cms = timerCounterSdk(pid);
  const phases = cms.endsWith('1') ? [down] : cms.endsWith('2') ? [up] : [up, down];
  return [...new Set(phases.map(p => p % 1))];
}

/** Rate of a periodic CC or TRGO event, before edge selection at its consumer. */
export function timerEventRate(pid, event, f) {
  const none = why => ({ hz: null, why });
  const trgo = event === 'TRGO' ? paramValue(pid, 'trgo') : null;
  const oc = /^OC(\d)REF$/.exec(trgo || '');
  if (oc) {
    const ch = Number(oc[1]);
    if (!activeInstances(pid).instances.some(r => r.n === ch))
      return none(`${pid} TRGO is ${trgo} but CH${ch} is not configured, so it never toggles`);
    const duty = timerDuty(pid, ch, f);
    if (duty === null) return none(`${pid} TRGO is ${trgo}, but its non-PWM waveform is not modeled`);
    if (duty <= 0 || duty >= 100) return none(`${pid} TRGO is ${trgo} at ${duty}% duty, so it never toggles`);
  }
  if (!f?.hzExact) return none(f?.clockNote ? `${pid}: ${f.clockNote}` : `${pid} has no known rate`);
  if (oc) return { hz: f.hzExact, why: '' };
  if (trgo === 'Update') return { hz: f.updateHzExact, why: '' };
  const ch = event === 'TRGO' ? (trgo === 'Compare pulse' ? 1 : 0) : Number(event.slice(2));
  if (!ch) return none(`${pid} TRGO is ${trgo || 'not set'}, which is not a periodic event`);
  const phases = timerCompareOffsets(pid, ch, f);
  if (phases === null) return none(`${pid} CH${ch} counts external capture events`);
  if (!phases.length) return none(`${pid} CH${ch} pulse is above ARR, so CC${ch} never matches`);
  return { hz: phases.length * f.hzExact, why: '' };
}

function pulseForDuty(pid, ch, pct, f) {
  const d = Math.min(1, Math.max(0, Number(pct) / 100));
  const p = pwm1Pulse(f.mode, f.period, pwmMode(pid, ch) === 'pwm2' ? 1 - d : d);
  const max = Number((channelParamDefs(pid).find(x => x.key === 'pulse') || {}).max);
  return Number.isFinite(max) ? Math.min(p, max) : p;
}

/**
 * Set PSC and ARR for a wanted frequency, and move every live PWM channel's pulse so
 * its duty cycle stays where it was. One undo step. Returns timerSolve()'s answer.
 */
export function timerApplyFrequency(pid, want) {
  const r = timerSolve(pid, want);
  if (!r) return null;
  const keep = activeInstances(pid).instances.map(i => [i.n, timerDuty(pid, i.n)]).filter(([, d]) => d !== null);
  batch(`${pid} frequency`, () => {
    setParam(pid, 'prescaler', r.psc);
    setParam(pid, 'period', r.arr);
    const f = timerFrequency(pid);
    for (const [ch, d] of keep) setChannelParam(pid, ch, 'pulse', pulseForDuty(pid, ch, d, f));
  });
  return r;
}

/** Set one PWM channel's pulse for a wanted duty cycle in %. Returns the duty it got. */
export function timerApplyDuty(pid, ch, pct) {
  const f = timerFrequency(pid);
  if (!f || !pwmMode(pid, ch) || !Number.isFinite(Number(pct))) return null;
  setChannelParam(pid, ch, 'pulse', pulseForDuty(pid, ch, pct, f));
  return timerDuty(pid, ch);
}

/**
 * ADC conversion timing: TCONV = sampling cycles + the peripheral's `adc.sar_cycles`
 * (FORMAT.md), at the ADC clock. That clock is the prescaler named after the family
 * (ADC1 -> ADC), or - on a part that divides inside the ADC, CH32X035's ADC_CTLR3 -
 * the bus clock over the `prescaler` row, whose option names end in the divisor.
 * Datasheet limits become `warnings`. Null when any input is missing: no guessed number.
 *
 * The sampling enum's names read like "11.5 cycles", so the count is parsed from the
 * name; `adc.lp_cycles` overrides the codes that mean something else with ADC_LP set.
 * A ticked channel may have its own sampling time (`channelValue()`), so the sequence
 * time is a sum and the rate limit is checked against the fastest channel.
 */
export function adcTiming(pid, m = M, s = S, r) {
  const P = m.peripherals && m.peripherals[pid];
  const a = P && P.adc;
  if (!a) return null;
  r = r || clockCalc(m, s);
  const lowpower = a.lp_cycles && paramValue(pid, 'lowpower') === true;
  const cyclesOf = raw => {
    const lp = lowpower ? a.lp_cycles[String(raw)] : undefined;
    return lp !== undefined ? lp : parseFloat(raw);
  };
  const cycles = cyclesOf(paramValue(pid, 'sample'));
  if (!Number.isFinite(cycles)) return null;
  const family = String(pid).replace(/\d+$/, '');
  const pre = m.clock && m.clock.prescalers && m.clock.prescalers[family];
  let mhz, src, lim;
  if (pre && r[family] !== undefined) {
    mhz = r[family];
    src = pre.label || `${family} prescaler`;
    // a floor the tap does not carry lives in `adc:`, so an unused ADC reddens no clock box
    lim = { min_mhz: a.min_mhz ?? pre.min_mhz, max_mhz: a.max_mhz ?? pre.max_mhz };
  } else {
    const div = Number((String(paramValue(pid, 'prescaler')).match(/\/\s*(\d+)\s*$/) || [])[1]);
    const bus = periphClockMhz(pid, m, s, r);
    if (!div || !bus) return null;
    mhz = bus / div;
    src = `${Number(bus.toFixed(4))} MHz / ${div}`;
    lim = a;
  }
  if (!mhz) return null;
  const total = cycles + a.sar_cycles;
  const us = total / mhz;                       // cycles / MHz = microseconds
  const ksps = 1000 / us;
  const r3 = x => Math.round(x * 1000) / 1000;
  const per = sig => {
    const c = cyclesOf(channelValue(pid, 'sample', sig));
    return { sig, samplingCycles: c, us: r3((c + a.sar_cycles) / mhz), own: c !== cycles };
  };
  const perChannel = selectedChannels(pid).map(per);
  const channels = Math.max(1, perChannel.length);
  const seqUs = perChannel.length ? perChannel.reduce((t, c) => t + (c.samplingCycles + a.sar_cycles) / mhz, 0) : us;
  // the datasheet rate limits the fastest conversion in the sequence
  const fastUs = perChannel.length ? Math.min(...perChannel.map(c => (c.samplingCycles + a.sar_cycles) / mhz)) : us;
  const fastKsps = 1000 / fastUs;
  const warnings = [];
  if (lim.max_mhz && mhz > lim.max_mhz * (1 + 1e-9)) {
    warnings.push(`ADC clock ${r3(mhz)} MHz is above the ${lim.max_mhz} MHz datasheet maximum`);
  }
  if (lim.min_mhz && mhz < lim.min_mhz * (1 - 1e-9)) {
    warnings.push(`ADC clock ${r3(mhz)} MHz is below the ${lim.min_mhz} MHz datasheet minimum`);
  }
  if (a.max_msps && fastKsps > a.max_msps * 1000 * (1 + 1e-9)) {
    warnings.push(`${Math.round(fastKsps)} kSPS is above the ${a.max_msps * 1000} kSPS datasheet maximum — use a longer sampling time or a slower ADC clock`);
  }
  const pgaDef = a.cal_pga ? paramDefs(pid).find(d => d.key === 'pga') : undefined;
  const pga = pgaDef && paramApplies(pid, pgaDef) ? paramValue(pid, 'pga') : undefined;
  if (pga !== undefined && String(pga) !== String(a.cal_pga)) {
    warnings.push(`calibration runs at gain ${pga}, the reference manual requires ${a.cal_pga} — calibrate at ${a.cal_pga} and set the gain afterwards in USER CODE`);
  }
  return {
    clockMhz: r3(mhz),
    clockSrc: src,
    minMhz: lim.min_mhz,
    maxMhz: lim.max_mhz,
    samplingCycles: cycles,
    sarCycles: a.sar_cycles,
    totalCycles: total,
    us: r3(us),
    ksps: Math.round(ksps * 100) / 100,
    maxKsps: a.max_msps ? a.max_msps * 1000 : undefined,
    channels,
    perChannel,
    perInjected: injectedChannels(pid).map(per),
    fastKsps: Math.round(fastKsps * 100) / 100,
    sequenceUs: r3(seqUs),
    sequenceKhz: Math.round((1000 / seqUs) * 100) / 100,
    warnings,
  };
}

// QSPI SDR, RM sections 37.3.1-2: each command phase has its own wire count.
export function qspiClock(pid, clockResult) {
  const P = M.peripherals[pid];
  const psc = paramDefs(pid).find(d => d.sdk_field === 'QSPI_Prescaler');
  if (!psc) return null;
  if (paramValue(pid, 'com_ins') === undefined || paramValue(pid, 'ckmode') === undefined) return null;
  const clockMhz = periphClockMhz(pid, M, S, clockResult);
  if (!clockMhz) return null;
  const reg = key => paramRegisterValue(pid, key);
  const div = reg('prescaler') + 1;
  const sckMhz = clockMhz / div, periodNs = 1000 / sckMhz;
  const sckLabel = fmtSpiFreq(sckMhz), maxSckMhz = P.max_sck_mhz;
  const over = !!maxSckMhz && sckMhz > maxSckMhz + 1e-9;
  const safe = over ? Math.ceil(clockMhz / maxSckMhz) - 1 : null;
  const warnings = over ? [`${sckLabel} exceeds ${maxSckMhz} MHz datasheet maximum`] : [];
  const csCycles = reg('csht') + 1;
  const dual = paramValue(pid, 'dflash');
  const phases = [];
  function phase(name, key, bits) {
    const wires = [0, 1, 2, 4][reg(key)];
    if (wires) phases.push({ name, wires, bits, cycles: bits / wires });
  }
  const opcode = `0x${reg('com_ins').toString(16).toUpperCase().padStart(2, '0')}`;
  phase(`Instruction ${opcode}${paramValue(pid, 'com_sioo') ? ' (once)' : ''}`, 'com_imode', 8);
  phase('Address', 'com_admode', 8 * (reg('com_adsize') + 1));
  phase('Alternate bytes', 'com_abmode', 8 * (reg('com_absize') + 1));
  const dummy = reg('com_dummy');
  if (dummy) phases.push({ name: 'Dummy', cycles: dummy });
  // DLR belongs to the application. Show one byte per flash, not a guessed transfer length.
  phase(`Data (${dual ? '2 bytes' : '1 byte'} example)`, 'com_dmode', 8);
  return {
    enabled: isEnabled(pid), clockMhz, div, sckMhz, sckLabel, maxSckMhz, over, warnings,
    safePrescaler: safe !== null && safe <= psc.max ? safe : null,
    periodLabel: fmtSpiTime(periodNs), csCycles, csLabel: fmtSpiTime(csCycles * periodNs),
    mode: paramValue(pid, 'ckmode'), idleHigh: reg('ckmode') === 1,
    operation: paramValue(pid, 'com_fmode'), dual, phases,
    flashBytes: 2 ** (reg('fsize') + 1),
  };
}

function fmtSpiFreq(mhz) {
  if (!Number.isFinite(mhz) || mhz <= 0) return '\u2014';
  return mhz >= 1
    ? `${Number(mhz.toFixed(4))} MHz`
    : `${Number((mhz * 1000).toFixed(2))} kHz`;
}

function fmtSpiTime(ns) {
  if (!Number.isFinite(ns) || ns <= 0) return '\u2014';
  if (ns < 1000) return `${Number(ns.toFixed(2))} ns`;
  if (ns < 1e6) return `${Number((ns / 1000).toFixed(3))} \u00b5s`;
  return `${Number((ns / 1e6).toFixed(3))} ms`;
}

/**
 * SPI SCK rate, prescaler options with live frequencies,datasheet limit check,
 * and frame/waveform geometry implied by the peripheral's current settings.
 * Detected structurally (`prescaler` + `cpol` + `cpha`) so no part or peripheral
 * name appears here.
 */
function spiWarningSummary(clockMhz, maxSckMhz, hsMode2, isSlave, picked) {
  const over = !isSlave && picked.over;
  const warnings = [];
  if (over) warnings.push(`${picked.sckLabel} exceeds ${maxSckMhz} MHz datasheet maximum`);
  if (hsMode2 && clockMhz < 120 - 1e-9) {
    warnings.push(`HSCR Mode 2 requires SPI PCLK \u2265 120 MHz (currently ${Number(clockMhz.toFixed(4))} MHz)`);
  }
  return { over, warnings };
}

export function spiClock(pid, m = M, s = S, clockResult, warningsOnly = false) {
  const P = m && m.peripherals && m.peripherals[pid];
  if (!P || !Array.isArray(P.params)) return null;
  const defs = normaliseParamDefs(P.params);
  const byKey = Object.fromEntries(defs.map(d => [d.key, d]));
  const pscDef = byKey.prescaler;
  if (!pscDef || !pscDef.options || !byKey.cpol || !byKey.cpha) return null;
  const clockMhz = periphClockMhz(pid, m, s, clockResult);
  if (!clockMhz) return null;

  const stRec = (s && s.periph && s.periph[pid]) || {};
  const savedP = stRec.params || {};
  const savedS = stRec.settings || {};
  const valOf = k => (byKey[k] ? (k in savedP ? savedP[k] : byKey[k].default) : undefined);
  const setOf = name => {
    if (name in savedS) return savedS[name];
    const sg = (P.settings || []).find(g => g.name === name);
    return sg && sg.choices && sg.choices[0] ? sg.choices[0].name : '';
  };

  const modeSetting = String(setOf('Mode') || '');
  const enabled = modeSetting ? !/^disable/i.test(modeSetting) : true;
  const paramMode = String(valOf('mode') || '');
  const paramDir = String(valOf('direction') || '');
  const isSlave = /slave/i.test(modeSetting)
    || (!/master/i.test(modeSetting) && /slave/i.test(paramMode));
  const role = isSlave ? 'slave' : 'master';
  const maxSckMhz = typeof P.max_sck_mhz === 'number' ? P.max_sck_mhz : null;
  const hsRaw = valOf('high_speed');
  const hsActive = hsRaw !== undefined && !/^disabled$/i.test(String(hsRaw));
  const hsMode2 = hsActive && /mode\s*2|hsrxen2/i.test(String(hsRaw));

  if (warningsOnly) {
    const options = pscDef.options.map(o => {
      const div = hsActive && o.hs_div
        ? Number(o.hs_div)
        : Number(o.div || String(o.name).replace(/^\//, ''));
      const sckMhz = Number.isFinite(div) && div > 0 ? clockMhz / div : null;
      return {
        name: o.name, div, sckMhz,
        over: !!(maxSckMhz && sckMhz !== null && sckMhz > maxSckMhz + 1e-9),
      };
    });
    const curRaw = String(valOf('prescaler'));
    const picked = options.find(o => String(o.name) === curRaw)
      || options.find((_, i) => pscDef.options[i] && String(pscDef.options[i].legacy) === curRaw)
      || options[0];
    return { ...spiWarningSummary(clockMhz, maxSckMhz, hsMode2, isSlave, {
      ...picked, sckLabel: picked.sckMhz !== null ? fmtSpiFreq(picked.sckMhz) : '\u2014',
    }), options };
  }

  const clks = periphClocks(pid, m, s, clockResult);

  const modeGroup = (P.settings || []).find(g => g.name === 'Mode');
  const modeChoice = enabled && modeGroup && modeGroup.choices
    ? modeGroup.choices.find(c => c.name === modeSetting) : null;
  const sigSet = new Set((modeChoice && modeChoice.signals) || []);

  let lines;
  if (/half-duplex|1\s*line/i.test(modeSetting) || /1\s*line/i.test(paramDir)) {
    const wire = sigSet.has('MISO') && !sigSet.has('MOSI') ? 'MISO' : 'MOSI';
    const dir = /1\s*line\s*rx/i.test(paramDir) ? '1-line RX'
      : /1\s*line\s*tx/i.test(paramDir) ? '1-line TX' : '1-line bidir';
    lines = [{ name: wire, detail: dir }];
  } else if (/receive\s*only/i.test(modeSetting) || /receive\s*only/i.test(paramDir)) {
    const wire = sigSet.has('MOSI') && !sigSet.has('MISO') ? 'MOSI' : 'MISO';
    lines = [{ name: wire, detail: isSlave ? 'Master \u2192 Slave (RX)' : 'Slave \u2192 Master (RX)' }];
  } else if (/transmit\s*only/i.test(modeSetting)) {
    const wire = sigSet.has('MISO') && !sigSet.has('MOSI') ? 'MISO' : 'MOSI';
    lines = [{ name: wire, detail: isSlave ? 'Slave \u2192 Master (TX)' : 'Master \u2192 Slave (TX)' }];
  } else {
    lines = [
      { name: 'MOSI', detail: 'Master \u2192 Slave' },
      { name: 'MISO', detail: 'Slave \u2192 Master' },
    ];
  }

  const hwNss = String(setOf('Hardware NSS Signal') || '');
  const paramNss = String(valOf('nss') || '');
  const nss = /output/i.test(hwNss) ? { kind: 'hw_out', label: 'NSS (HW out)', dashed: false }
    : /input/i.test(hwNss) ? { kind: 'hw_in', label: 'NSS (HW in)', dashed: false }
    : /^hardware$/i.test(paramNss) ? { kind: 'hw', label: 'NSS (HW)', dashed: false }
    : { kind: 'soft', label: 'NSS (soft)', dashed: true };

  const options = pscDef.options.map(o => {
    const div = hsActive && o.hs_div
      ? Number(o.hs_div)
      : Number(o.div || String(o.name).replace(/^\//, ''));
    const optMhz = Number.isFinite(div) && div > 0 ? clockMhz / div : null;
    const sckLabel = optMhz !== null ? fmtSpiFreq(optMhz) : '\u2014';
    const optOver = !!(maxSckMhz && optMhz !== null && optMhz > maxSckMhz + 1e-9);
    const label = isSlave
      ? `/${div} (Master: ${sckLabel})`
      : `/${div}${hsActive ? ' (HS)' : ''} \u2014 ${sckLabel}${optOver ? ` \u26a0 (> ${maxSckMhz} MHz)` : ''}`;
    return { name: o.name, div, sckMhz: optMhz, sckLabel, over: optOver, label };
  });

  const curRaw = String(valOf('prescaler'));
  const picked = options.find(o => String(o.name) === curRaw)
    || options.find((_, i) => pscDef.options[i] && String(pscDef.options[i].legacy) === curRaw)
    || options[0];

  const cpol = /high/i.test(String(valOf('cpol'))) ? 1 : 0;
  const cpha = /2/.test(String(valOf('cpha'))) ? 1 : 0;
  const spiMode = (cpol << 1) | cpha;
  const dsRaw = valOf('datasize') !== undefined ? valOf('datasize') : valOf('data_size');
  const bits = /16/.test(String(dsRaw)) ? 16 : 8;
  const fbRaw = valOf('firstbit') !== undefined ? valOf('firstbit') : valOf('first_bit');
  const firstBit = /lsb/i.test(String(fbRaw)) ? 'LSB' : 'MSB';

  const sckMhz = isSlave ? null : picked.sckMhz;
  const periodNs = sckMhz ? 1000 / sckMhz : null;
  const frameNs = periodNs ? periodNs * bits : null;
  const { over, warnings } = spiWarningSummary(clockMhz, maxSckMhz, hsMode2, isSlave, picked);

  return {
    clockMhz, source: clks[0] ? clks[0].label : null, maxSckMhz, enabled, role, isSlave,
    hsActive, hsMode2, hsLabel: hsRaw !== undefined ? String(hsRaw) : null,
    div: picked.div,
    sckMhz, sckLabel: isSlave ? 'external (Slave)' : picked.sckLabel,
    masterSckMhz: picked.sckMhz, masterSckLabel: picked.sckLabel,
    periodNs, periodLabel: fmtSpiTime(periodNs),
    frameNs, frameLabel: fmtSpiTime(frameNs),
    cpol, cpha, spiMode, bits, firstBit, nss, lines, options, over, warnings,
  };
}

