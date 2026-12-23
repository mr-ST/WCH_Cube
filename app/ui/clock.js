// ---------- 7. clock tab (drawing only; the maths is app/engine/clock.js) ----
// renderClock() runs four steps: clockGraph() decides what to draw, clockHtml() writes
// it, clockSyncControls() makes every <select> show the engine state, and clockLayout()
// places the tree boxes and draws the edges once the tab is visible.
function renderClock() {
  const el = document.getElementById('clock');
  if (!M.clock) { el.innerHTML = '<div class="empty">This MCU file has no clock section.</div>'; return; }
  const r = clockCalc();
  const c = clockForMode(M.clock, S.clock);
  const g = clockGraph(c, S.clock, r);
  const openRefs = [...el.querySelectorAll('.cnote[open]')].map(d => d.id);
  el.innerHTML = clockHtml(c, r, g.nodes);
  for (const ref of el.querySelectorAll('.cnote')) ref.open = openRefs.includes(ref.id);
  clockSyncControls(el, S.clock);
  // Only the GEOMETRY can be deferred. Interaction is bound once, by delegation, below
  // renderClock() — a handler bound after this early return left every control on the
  // tab dead while the tab had never been shown, which is how the round-2 P0 looked.
  const wrap = el.querySelector('#ctreewrap');
  if (!wrap.offsetParent) { U.clockPending = true; return; }   // tab hidden: heights are 0, redo when shown
  U.clockPending = false;
  clockLayout(wrap, g);
  // A change in a focused peripheral card redraws the whole tab and drops focus; give it
  // back so the arrow follows the new source instead of vanishing.
  if (U.ckSrc && (!document.activeElement || document.activeElement === document.body)) {
    const c = [...el.querySelectorAll('.cgrid .cnode[data-src]')].find(d => d.dataset.id === U.ckSrc);
    if (c) c.focus({ preventScroll: true });
  }
  clockSrcArrow();
}

const clockFmt = v => Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : '\u2014';

// REFSEL codes describe the PLL input, not necessarily frequencies a crystal
// can supply. Check the selected leg (including both input dividers) only.
function clockReferences(c, d, pll) {
  const hse = c.sources.HSE;
  if (!hse || pll.source !== 'HSE') return d.in_mhz;
  const div = (d.inputs[pll.index].div || 1) * pll.pre;
  return d.in_mhz.filter(v => v * div >= (hse.min_mhz ?? 0) && v * div <= (hse.max_mhz ?? Infinity));
}

function clockIssueReason(c, r, name) {
  const pll = r.plls?.[name];
  const d = pll ? (pll.sys && c.pll || c.plls[name]) : c.prescalers?.[name];
  if (pll?.feeding) {
    if (Array.isArray(d.in_mhz) && !d.in_mhz.some(v => Math.abs(v - pll.in) < 1e-6)) {
      return `invalid reference: ${clockFmt(pll.in)} MHz has no matching ${d.in_mhz.length > 1 ? 'REFSEL code' : 'input setting'}`;
    }
    if (pll.in < d.in_min_mhz) return 'input below minimum';
    if (pll.in > d.in_max_mhz) return 'input above maximum';
  }
  if (d?.target_mhz) return 'off target';
  return r.under?.includes(name) ? 'below minimum' : 'above maximum';
}

// Column widths at full size. They are a STARTING point, not a fixed layout: the tree
// used to measure a fixed 1282 px, which is wider than a 1280 px window and much wider
// than the 1024 CSS px a 1280 window has at 125 % zoom, so the right-hand column was
// painted past the viewport edge with the ADC prescaler's <select> sliced through
// (round-2 finding L2). clockLayout() shrinks the gap and then the columns to the room
// the panel actually has.
// Six columns: oscillators, the SYS PLL, the OTHER PLLs, the SYSCLK mux, the root
// prescaler, everything hanging off it. Column 2 is new and is EMPTY on the five
// parts with one PLL - `cols` is built from the columns nodes actually landed in, so
// an empty one takes no width and those trees are laid out exactly as before.
// A second PLL has to sit between the sources and SYSCLK rather than beside the SYS
// PLL: it may take the SYS PLL's own output as its input (H417's USBHS_PLL does),
// and an edge inside one column has nowhere to go.
// Columns 6+ hold bus-chain taps fed by another tap (L103's ADC, H417's PPRE2/ADCPRE/ADC).
// Peripheral kernel-clock muxes that are not on the bus chain (H417's USBFS, LTDC...)
// get no column: they go to the .cgrid card grid below the tree, without edges; a
// focused card gets one temporary arrow from its source (clockSrcArrow()).
const CLOCK_COLW = [188, 208, 208, 198, 216, 216, 168, 168, 168];
const CLOCK_COL = { src: 0, pll: 1, pll2: 2, sys: 3, root: 4, tap: 5 };

// ---- 1. the graph, derived entirely from M.clock + clockCalc() -------------
// Every box ({id, col, title, body, val, ...}) and every edge of the clock tab. A node
// with `grid: true` is a card in the grid under the tree, not a box in it.
function clockGraph(c, k, r) {
  const f = clockFmt, COL = CLOCK_COL;
  const fp = firstPre(c);
  // Every option list is clockCalc().selectable \u2014 the MCU file's FULL list, never
  // filtered by the current state. An option is missing from a mux only when the data
  // says this part cannot do it; nothing here may add a second reason.
  const sel = r.selectable || clockSelectable(M);
  // "Is this box carrying a clock right now" is the engine's answer too, so the tree
  // cannot disagree with the frequencies beside it. An engine without `feeding` (older
  // bundle) lights everything rather than dimming something that is in fact running.
  const rtc = M.codegen?.backup_rtc;
  // A wakeup output can keep RTC enabled with the default LSI source.
  const rtcRef = rtc?.sources && isEnabled(rtc.peripheral) ? rtcClock() : null;
  const rtcIssue = rtcRef && rtcClockIssue();
  const lit = id => !r.feeding || !!r.feeding[id]
    || !!(rtcRef && !rtcIssue && (id === 'RTC' || id === rtcRef.source));

  const nodes = [], edges = [], byId = {};
  const node = (id, col, o) => { const n = Object.assign({ id, col, w: CLOCK_COLW[col] || 200 }, o); nodes.push(n); byId[id] = n; return n; };
  const edge = (from, to, active) => { if (byId[from] && byId[to]) edges.push({ from, to, active: !!active }); };
  const peripheralMux = (id, pid, setting) => {
    const choices = M.peripherals[pid].settings.find(s => s.name === setting).choices;
    const current = S.periph[pid].settings[setting];
    return `<select id="${id}" data-peripheral="${attr(pid)}" data-setting="${attr(setting)}" aria-label="${attr(pid + ' ' + setting)}">`
      + choices.map(({ name }) => `<option${current === name ? ' selected' : ''}>${esc(name)}</option>`).join('') + '</select>';
  };
  // A tap whose only divider lives in its mux legs (RM 4085-4089's "SERDES_PLL clock
  // divided by 2" shape) needs no separate options: draws nothing, exactly like
  // srcSel() below draws nothing for a tap with one fixed source.
  const preSel = n => {
    const opts = sel.pre[n] || c.prescalers[n].options || [];
    if (!opts.length) return '';
    return `<select data-pre="${attr(n)}" aria-label="${attr(c.prescalers[n].label || n + ' prescaler')}">`
      + opts.map(o => `<option value="${o}"${String(o) === String(k.pre[n]) ? ' selected' : ''}>/${o}</option>`).join('') + '</select>';
  };
  // A tap whose `source:` is a LIST is a mux. The <select> is drawn from
  // clockCalc().selectable.preSrc - the file's whole list - and a tap with one source
  // draws nothing at all, so a part without muxes gains no control it cannot use.
  const srcSel = n => {
    const list = (sel.preSrc || {})[n];
    if (!list || list.length < 2) return '';
    const cur = ((k.preSrc || {})[n] !== undefined && list.includes(k.preSrc[n])) ? k.preSrc[n] : list[0];
    return `<select data-presrc="${attr(n)}" aria-label="${attr(n + ' clock source')}">`
      + list.map(s => `<option value="${attr(s)}"${s === cur ? ' selected' : ''}>${esc(s)}</option>`).join('') + '</select>';
  };
  // One PLL's controls: its input mux, then its multiplier and post-divider when the
  // file gives it any. A fixed-output PLL (H417's USBHS_PLL is always 480 MHz) has
  // neither, and shows the input it is locked to instead of a multiplier it has not got.
  const pllSt = id => ((k.plls || {})[id] || {});
  const pllSel = (id, p) => {
    const bits = [`<select data-pllin="${attr(id)}" aria-label="${attr(p.label + ' source')}">`
      + p.inputs.map(i2 => `<option value="${i2.index}"${(pllSt(id).in || 0) === i2.index ? ' selected' : ''}>${esc(i2.name)}`
        + `${i2.div > 1 && !new RegExp('/\\s*' + i2.div + '$').test(i2.name) ? ' / ' + i2.div : ''}</option>`).join('') + '</select>'];
    if ((p.prediv || []).length) {
      bits.push(`<div class="mul"><span>÷</span><select data-pllpre="${attr(id)}" aria-label="${attr(p.label + ' input divider')}">`
        + p.prediv.map(d => `<option value="${d}"${String(d) === String(pllSt(id).pre) ? ' selected' : ''}>${d}</option>`).join('')
        + '</select></div>');
    }
    if (p.multipliers.length) {
      bits.push(`<div class="mul"><span>×</span><select data-pllmul="${attr(id)}" aria-label="${attr(p.label + ' multiplier')}">`
        + p.multipliers.map(m => `<option value="${m}"${String(m) === String(pllSt(id).mul) ? ' selected' : ''}>${m}</option>`).join('')
        + '</select></div>');
    }
    if (p.dividers.length) {
      bits.push(`<div class="mul"><span>÷</span><select data-plldiv="${attr(id)}" aria-label="${attr(p.label + ' divider')}">`
        + p.dividers.map(d => `<option value="${d}"${String(d) === String(pllSt(id).div) ? ' selected' : ''}>${d}</option>`).join('')
        + '</select></div>');
    }
    return bits.join('');
  };
  const TITLE = { HSI: 'HSI RC oscillator', HSE: 'HSE crystal / clock in', LSI: 'LSI RC oscillator', LSE: 'LSE crystal' };

  /**
   * Every oscillator the MCU file declares, in a stable order.
   *
   * This loop used to BE the list `['HSI','HSE','LSI','LSE']`, which is the CH32V006
   * family's set written into the renderer. A part that names its oscillator anything else
   * had no box drawn for it at all - not greyed, not empty, absent - while the SYSCLK mux
   * still offered it, so the tree showed a system clock fed by nothing, with no console
   * error and no gap to notice. Found by reshaping a loaded model to CH32X035's shape
   * (one 48 MHz RC, no HSE) before that part's YAML exists.
   *
   * The four familiar names lead so the tree reads the same on parts that have them; every
   * other source follows in the order the file declares it. A part with no HSE simply has
   * no HSE entry here, which is all "no HSE box, no placeholder, no gap" requires.
   */
  const KNOWN_SOURCES = ['HSI', 'HSE', 'LSI', 'LSE'];
  const sourceNames = [
    ...KNOWN_SOURCES.filter(n => c.sources[n]),
    ...Object.keys(c.sources || {}).filter(n => !KNOWN_SOURCES.includes(n)),
  ];
  for (const s of sourceNames) {
    const d = c.sources[s]; if (!d) continue;
    const khz = d.khz !== undefined;
    const rs = (r.sources || {})[s] || {};
    // The crystal frequency carries no `max` attribute on purpose: the datasheet range is
    // shown underneath and an out-of-range value has to be TYPEABLE so it can go red.
    // A spinner that refuses 30 MHz would hide the very limit it is meant to teach.
    node(s, COL.src, {
      title: TITLE[s] || s,
      body: s === 'HSE'
        ? `<input type="number" step="0.001" min="0" id="ck-hse" value="${k.hse}"`
          + ` aria-label="HSE crystal frequency in MHz"`
          + ` title="External crystal or clock input, in MHz${d.min_mhz !== undefined ? ` (datasheet ${d.min_mhz}\u2013${d.max_mhz})` : ''}">`
        : '',
      val: khz ? d.khz : (s === 'HSE' ? k.hse : d.mhz),
      unit: khz ? `kHz${d.min_khz !== undefined ? ' typical' : ''}` : 'MHz',
      lim: d.min_khz !== undefined ? `${d.min_khz}\u2013${d.max_khz} kHz`
        : d.min_mhz !== undefined ? `${d.min_mhz}\u2013${d.max_mhz} MHz` : (d.fixed ? 'fixed' : ''),
      over: rs.over !== undefined ? rs.over : r.over.includes(s),
    });
  }
  // "input 0.39 MHz (5–32)": the PLL's own reference range beside the reference it is
  // getting, so a PLL fed too slow or too fast says which side it is on.
  const pllInLim = (d, pll) => `input ${f(pll.in)} MHz`
    + (Array.isArray(d.in_mhz) ? ` · valid references: ${clockReferences(c, d, pll).join(', ') || 'none'} MHz`
      : d.in_min_mhz !== undefined || d.in_max_mhz !== undefined ? ` (${d.in_min_mhz ?? 0}\u2013${d.in_max_mhz ?? '\u221e'})` : '');
  if (c.pll) node('PLL', COL.pll, {
    title: 'PLL',
    // The divider is appended only when the input's own name does not already carry it.
    // The dummy part calls its inputs "HSI/2" and "HSE/2", which read as "HSI/2 / 2".
    body: `<select id="ck-pllin" aria-label="PLL source">` + sel.pllIn.map(i2 =>
        `<option value="${i2.index}"${k.pllIn === i2.index ? ' selected' : ''}>${esc(i2.name)}`
        + `${i2.div > 1 && !new RegExp('/\\s*' + i2.div + '$').test(i2.name) ? ' / ' + i2.div : ''}</option>`).join('') + '</select>' +
      ((sel.pllPre || []).length ? `<div class="mul"><span>\u00f7</span><select id="ck-pllpre" aria-label="PLL input divider">` + sel.pllPre.map(d =>
        `<option value="${d}"${String(d) === String(k.pllPre) ? ' selected' : ''}>${d}</option>`).join('') + '</select></div>' : '') +
      `<div class="mul"><span>\u00d7</span><select id="ck-pllmul" aria-label="PLL multiplier">` + sel.pllMul.map(m =>
        `<option value="${m}"${String(m) === String(k.pllMul) ? ' selected' : ''}>${m}</option>`).join('') + '</select></div>',
    val: r.PLLCLK, unit: 'MHz PLLCLK', lim: pllInLim(c.pll, r.plls.PLL), over: r.over.includes('PLL'),
  });
  // Every PLL that is not the SYS one. `outNode` maps an OUTPUT name (PLLCLK,
  // USBHS_PLL_CLK) to the node that produces it, which is what a tap's mux, another
  // PLL's input and sysclk.sources all cite - so all three resolve through one table
  // instead of three places that could disagree about what "USBHS_PLL_CLK" means.
  const outNode = { PLLCLK: 'PLL' };
  const pllRows = Object.values(sel.plls || {});
  for (const p of pllRows) outNode[p.output] = p.sys ? 'PLL' : 'pll:' + p.id;
  for (const p of pllRows) {
    if (p.sys) continue;
    const rp = (r.plls || {})[p.id] || {};
    node('pll:' + p.id, COL.pll2, {
      title: p.label,
      body: pllSel(p.id, p),
      val: rp.out, unit: 'MHz ' + p.output,
      lim: (p.fixed ? `fixed ${f(rp.out)} MHz output, ` : '') + pllInLim(c.plls[p.id], rp),
      over: r.over.includes(p.id),
    });
  }
  node('SYSCLK', COL.sys, {
    title: 'System clock mux',
    body: `<select id="ck-sys" aria-label="System clock source">`
      + sel.sys.map(s => `<option${s === k.sys ? ' selected' : ''}>${esc(s)}</option>`).join('') + '</select>',
    val: r.SYSCLK, unit: 'MHz SYSCLK', lim: c.sysclk.max_mhz ? `max ${c.sysclk.max_mhz} MHz` : '', over: r.over.includes('SYSCLK'),
  });
  // On a part whose HCLK is a tap further down (`clock.hclk:`, CH32H417's FPRE), the
  // root prescaler's output is a core clock and is labelled with its own name.
  const hk = hclkTap(c);
  if (fp) node('pre:' + fp, COL.root, {
    title: c.prescalers[fp].label || `${fp} prescaler`,
    body: preSel(fp), val: hk === fp ? r.HCLK : r[fp], unit: hk === fp ? 'MHz HCLK' : 'MHz ' + fp, tgt: fp,
    lim: c.prescalers[fp].max_mhz ? `max ${c.prescalers[fp].max_mhz} MHz` : '', over: r.over.includes(fp),
  });
  // The node a tap hangs off, for ONE source name. A mux draws one edge per entry in
  // its list and lights the chosen one, so the tree shows what the part could do as
  // well as what it is doing - the same reason the SYSCLK mux draws all of its inputs.
  const baseNodeOf = s => (!s || s === fp ? (fp ? 'pre:' + fp : 'SYSCLK')
    : outNode[s] ? outNode[s]
    : s === 'SYSCLK' ? 'SYSCLK'
    : c.prescalers[s] ? 'pre:' + s
    : c.sources[s] ? s
    : (fp ? 'pre:' + fp : 'SYSCLK'));
  // Taps on the bus chain stay in the tree, one column further right per hop, so
  // HCLK -> PPRE2 -> ADCPRE -> ADC reads left to right. A chain tap is fed by the root
  // prescaler or by another chain tap, or feeds one (H417's ADC_PLL leg). Every other
  // tap is a peripheral kernel-clock mux fed straight from SYSCLK or a PLL; those go to
  // a card grid under the tree, because one column of them with an edge per mux leg
  // buried the tree on CH32H417.
  const taps = Object.keys(c.prescalers || {}).filter(n => n !== fp);
  const srcsOf = n => {
    const ent = (sel.preSrcEntries || {})[n];
    if (ent) return ent.map(e => e.source);
    return [].concat(c.prescalers[n].source).map(s => (s && typeof s === 'object' ? s.source : s));
  };
  const chain = new Set(taps.filter(n => n === hk || srcsOf(n).some(s => !s || s === fp)));
  for (let grew = true; grew;) {
    grew = false;
    for (const n of taps) {
      if (chain.has(n)) continue;
      if (srcsOf(n).some(s => chain.has(s)) || taps.some(m => chain.has(m) && srcsOf(m).includes(n))) { chain.add(n); grew = true; }
    }
  }
  const depth = {};
  const depthOf = (n, seen = new Set()) => {
    if (depth[n] !== undefined) return depth[n];
    if (seen.has(n)) return 0;
    seen.add(n);
    const up = srcsOf(n).filter(s => chain.has(s));
    if (up.length) return (depth[n] = 1 + Math.max(...up.map(s => depthOf(s, seen))));
    // A tap that only FEEDS the chain sits one column left of its first consumer.
    const down = taps.filter(m => chain.has(m) && srcsOf(m).includes(n) && srcsOf(m).some(s => s !== n && chain.has(s)));
    return (depth[n] = down.length ? Math.max(0, Math.min(...down.map(m => depthOf(m, seen))) - 1) : 0);
  };
  const prebase = {};
  for (const [name, v] of Object.entries(c.prescalers || {})) {
    if (name === fp) continue;
    const list = (sel.preSrc || {})[name];
    // A mux leg's DISPLAY name ("SERDES_PLL /2") is not itself a graph node when the
    // leg carries its own divider (RM 4085-4089's shape) - only its `.source` is, so
    // edges resolve through the full entries rather than the bare name list.
    const entries = (sel.preSrcEntries || {})[name];
    const chosenName = list ? (((k.preSrc || {})[name] !== undefined && list.includes(k.preSrc[name])) ? k.preSrc[name] : list[0]) : v.source;
    const chosenSrc = entries ? (entries.find(e => e.name === chosenName) || entries[0]).source : chosenName;
    prebase[name] = {
      base: baseNodeOf(chosenSrc),
      all: (entries || [{ name: chosenName, source: chosenSrc }]).map(e => ({ s: e.name, node: baseNodeOf(e.source) })),
    };
    const lim = [v.min_mhz ? `min ${v.min_mhz}` : '', v.max_mhz ? `max ${v.max_mhz}` : '', v.target_mhz ? `must be ${v.target_mhz}` : ''].filter(Boolean).join(', ');
    const inTree = chain.has(name);
    const leg = (entries || []).find(e => e.name === chosenName);
    const inMhz = r[chosenSrc] / ((leg && leg.div) || 1);
    const hsadc = name === 'HSADC' ? hsadcTiming(M, S, r) : null;
    node('pre:' + name, inTree ? COL.tap + depthOf(name) : null, {
      title: v.label || `${name} prescaler`, body: srcSel(name) + preSel(name),
      val: r[name], unit: 'MHz ' + (name === hk ? 'HCLK' : name),
      lim: v.output_max_mhz ? `output max ${v.output_max_mhz} MHz (load/supply dependent)` : lim ? lim + ' MHz' : '',
      over: r.over.includes(name) || (name === 'LTDC' && ltdcOutputIssue(r)?.severity === 'conflict'),
      tgt: name === hk ? name : undefined,
      grid: !inTree, inp: hsadc ? `converter: ${f(hsadc.clockMhz)} MHz (/${hsadc.div})`
        : !inTree && Number.isFinite(inMhz) ? `in ${f(inMhz)} MHz` : '',
      src: inTree ? undefined : prebase[name].base,
    });
  }
  for (const d of c.derived || []) node('drv:' + d.name, COL.tap, {
    title: d.name, val: r[d.name], unit: 'MHz', lim: `${d.source || fp || 'SYSCLK'} / ${d.div}`,
  });
  const mco = M.codegen?.rcc?.mco;
  if (mco?.sources) {
    const pin = M.peripherals[mco.peripheral].signal_pins.MCO[0].pin;
    const info = E.pins[canon(pin)];
    const conflict = r.mcoSource && info?.state === 'conflict';
    const div = mco.divisors[S.periph[mco.peripheral].settings[mco.setting]];
    node('MCO', COL.root, {
      title: `MCO · ${pin}`, body: peripheralMux('ck-mco', mco.peripheral, mco.setting),
      val: r.MCO, unit: 'MHz',
      lim: div > 1 ? `${f(r.MCO * div)} MHz / ${div}` : r.mcoSource && !div ? 'Output frequency unknown' : '',
      over: !!conflict, reason: conflict ? `${pin} conflict: ${info.label}` : '',
    });
    if (r.mcoSource) edge(baseNodeOf(r.mcoSource), 'MCO', true);
  }

  if (rtc?.sources) {
    const input = rtcRef && periphClocks(rtc.peripheral, M, S, r)[0];
    const fallback = rtcRef && !rtc.sources[S.periph[rtc.peripheral].settings[rtc.source_setting]];
    node('RTC', COL.pll, {
      title: 'RTC input', body: peripheralMux('ck-rtc', rtc.peripheral, rtc.source_setting),
      val: input && !rtcIssue ? input.freq * (input.unit === 'MHz' ? 1000 : 1) : undefined,
      unit: 'kHz', lim: [fallback && `Default: ${rtcRef.source}`, input?.detail].filter(Boolean).join(' · '),
      over: !!rtcIssue, reason: rtcIssue,
    });
    if (rtcRef) edge(rtcRef.source, 'RTC', !rtcIssue);
  }

  // Which nodes actually carry a clock right now. This used to be recomputed here from
  // M.clock, so the tree could contradict the frequencies printed inside it; it is
  // clockCalc().feeding now, and dimming is purely how a non-feeding branch LOOKS.
  for (const n of nodes) {
    n.off = !lit(n.id);
    if (n.over && !n.reason) {
      const name = n.id.replace(/^(pre|pll):/, '');
      n.reason = r.over.includes(name) ? clockIssueReason(c, r, name) : ltdcOutputIssue(r)?.text;
    }
  }

  if (c.pll) sel.pllIn.forEach(i2 => edge(baseNodeOf(i2.source), 'PLL', lit('PLL') && k.pllIn === i2.index));
  for (const p of pllRows) {
    if (p.sys) continue;
    const id = 'pll:' + p.id;
    p.inputs.forEach(i2 => edge(baseNodeOf(i2.source), id, lit(id) && (pllSt(p.id).in || 0) === i2.index));
  }
  for (const { name, source } of sel.sysEntries) edge(outNode[source] || source, 'SYSCLK', k.sys === name);
  if (fp) edge('SYSCLK', 'pre:' + fp, true);
  for (const [name, b] of Object.entries(prebase)) {
    if (byId['pre:' + name].grid) continue;
    for (const o of b.all) edge(o.node, 'pre:' + name, o.node === b.base && lit('pre:' + name));
  }
  for (const d of c.derived || []) edge(fp ? 'pre:' + fp : 'SYSCLK', 'drv:' + d.name, lit('drv:' + d.name));
  return { nodes, edges, byId };
}

// ---- 2. paint the boxes ----------------------------------------------------
function clockOverview(c, r, nodes) {
  const root = firstPre(c), hk = hclkTap(c);
  const values = [['SYSCLK', r.SYSCLK]];
  if (root && root !== hk) values.push([root, r[root]]);
  values.push(['HCLK', r.HCLK]);
  const targets = nodes.filter(n => n.tgt);
  const issues = nodes.filter(n => n.over);
  const profiles = c.profiles || [];
  return `<div class="ck-overview" role="group" aria-label="Clock overview">`
    + `<output aria-live="polite">${values.map(([name, mhz]) => `<span>${esc(name)} <b>${clockFmt(mhz)} MHz</b></span>`).join(' ')}</output>`
    + (c.performance ? `<select id="ck-mode" aria-label="Operating mode"><option value="normal">Normal</option>`
      + `<option value="performance"${S.clock.performance ? ' selected' : ''}>Performance</option></select>` : '')
    + (targets.length || profiles.length ? `<select id="ck-solve" aria-label="Solve for a target frequency or preset"><option value="">Solve / presets…</option>`
      + (profiles.length ? '<optgroup label="Profiles (V5F / HCLK)">'
        + profiles.map(p => `<option value="profile:${attr(p.id)}">${esc(p.label)}</option>`).join('') + '</optgroup>' : '')
      + targets.map(n => {
        const max = clockTargetMax(c, n.tgt);
        const label = n.tgt === hk ? 'HCLK' : n.tgt;
        return `<option value="${attr(n.tgt)}">Set ${esc(label)} target…</option>`
          + (max ? `<option value="max:${attr(n.tgt)}" data-max="${max}">Target ${esc(label)} ${max < c.prescalers[n.tgt].max_mhz ? 'Flash limit' : 'max'} · ${max} MHz</option>` : '');
      }).join('') + '</select>' : '')
    + `<button class="pfix" type="button" id="ck-compact" aria-pressed="${!!U.ckCompact}" title="Tighten spacing and show only active connections">Compact paths</button>`
    + `<button class="pfix" type="button" id="ck-reset" title="Restore clock defaults only. Undo to restore your settings.">Reset clocks</button>`
    + (issues.length ? `<select id="ck-issues" aria-label="Jump to a clock issue"><option value="">⚠ ${issues.length} clock issue${issues.length === 1 ? '' : 's'}</option>`
      + issues.map(n => `<option value="${attr(n.id)}">${esc(n.title)} · ${esc(n.reason)}</option>`).join('') + '</select>' : '')
    + '</div>';
}

function clockHtml(c, r, nodes) {
  const f = clockFmt;
  const tree = nodes.filter(n => !n.grid), grid = nodes.filter(n => n.grid);
  // The last target typed into a box stays beside it while the box still shows the
  // frequency the solver gave (an undo or a later edit makes it stale, so it goes).
  const tnote = n => {
    const t = U.ckTarget;
    if (!n.tgt || !t || t.name !== n.tgt || !(Math.abs(n.val - t.got) < 1e-6)) return '';
    const pct = (t.got - t.want) / t.want * 100;
    return `<div class="lim tnote">${t.exact ? `target ${f(t.want)} MHz \u2713`
      : `target ${f(t.want)} \u2192 ${f(t.got)} MHz (${pct < 0 ? '\u2212' : '+'}${Math.abs(pct).toFixed(1)}%)`}</div>`;
  };
  const card = (n, sized) => `<div class="cnode${n.over ? ' over' : ''}${n.off ? ' off' : ''}" data-id="${attr(n.id)}"${sized ? ` style="width:${n.w}px"` : ''}`
    + (n.src ? ` data-src="${attr(n.src)}" tabindex="0" title="Click to show where this clock comes from"` : '') + '>'
    + `<h5>${esc(n.title)}</h5>${n.body || ''}`
    + (n.val === undefined ? ''
      : n.tgt ? `<button type="button" class="val tgt" data-target="${attr(n.tgt)}" data-mhz="${f(n.val)}"`
        + ` title="Click to type a target frequency" aria-label="${attr(`${f(n.val)} ${n.unit || ''} - set a target frequency`)}">`
        + `${f(n.val)}<small>${esc(n.unit || '')}</small></button>`
      : `<div class="val">${f(n.val)}<small>${esc(n.unit || '')}</small></div>`)
    + tnote(n)
    + (n.inp ? `<div class="lim">${esc(n.inp)}</div>` : '')
    + (n.lim ? `<div class="lim">${esc(n.lim)}</div>` : '')
    + (n.reason ? `<div class="lim ck-reason">⚠ ${esc(n.reason)}</div>` : '') + '</div>';
  const blockers = rccStartupIssues(r);
  const blockerLabels = { flash: 'Flash read limit', regulator: 'Regulator setup', board: 'Board confirmation required' };
  const performance = c.performance && S.clock.performance;
  let h = clockOverview(c, r, nodes)
    + (performance || blockers.length ? '<div role="status">'
      + (performance ? `<label><input type="checkbox" id="ck-confirm"${S.clock.performanceConfirmed ? ' checked' : ''}>`
        + ` I confirm the board meets these conditions: ${esc(c.performance.conditions)}</label>` : '')
      + blockers.map(({ kind, message }) => `<div class="issues" data-ck-blocker="${attr(kind)}">`
        + `<strong>Firmware blocked · ${esc(blockerLabels[kind])}:</strong> ${esc(message)}</div>`).join('') + '</div>' : '')
    + `<div class="clegend"><span><i></i>active path</span>${U.ckCompact ? '' : '<span><i class="dim"></i>inactive path</span>'}`
    + `<span><em></em>outside clock specification</span></div>`
    + `<div class="ctreescroll"><div class="ctreewrap" id="ctreewrap"><svg id="ctree-svg"></svg>`
    + tree.map(n => card(n, true)).join('')
    + `</div></div>`;
  if (grid.length) h += `<h4 class="cgridhead">Peripheral kernel clocks</h4><div class="cgrid">${grid.map(n => card(n)).join('')}</div>`;
  if (r.over.length) {
    // One button per distinct change: one divider often clears several entries at once.
    // A fault no single dial clears gets a search over two, run on click: it can take
    // half a second on a big tree. A search that found nothing hides its button until
    // the clock changes.
    const fixes = new Map(), state = JSON.stringify(S.clock);
    if (U.ckNoFix && U.ckNoFix.state !== state) U.ckNoFix = null;
    for (const n of r.over) {
      const f = clockFix(n);
      if (f) { if (!fixes.has(f.label)) fixes.set(f.label, [n, '']); }
      else if (!(U.ckNoFix && U.ckNoFix.names.includes(n))) fixes.set(`Search two dials for ${n}`, [n, '2']);
    }
    h += `<div class="issues" id="ck-spec-issues">\u26a0 <strong>Clock specification:</strong> ${esc(r.over.map(n => `${n} (${clockIssueReason(c, r, n)})`).join(', '))}`
      + [...fixes].map(([label, [n, two]]) => `<button type="button" class="pfix" data-ckfix="${attr(n)}"${two ? ' data-two' : ''}>${esc(label)}</button>`).join('')
      + `</div>`;
  }
  const buses = Object.entries(c.buses || {});
  if (buses.length) {
    h += `<details class="cnote" id="ck-buses"><summary>Bus assignments (${buses.length})</summary><dl>`
      + buses.map(([bus, names]) => `<dt>${esc(bus)}</dt><dd>${names.map(name => `<span>${esc(name)}</span>`).join(' ')}</dd>`).join('')
      + `</dl></details>`;
  }
  if (c.notes?.trim()) {
    h += `<details class="cnote" id="ck-notes"><summary>Clock model and limitations</summary>`
      + c.notes.trim().split(/\n+/).map(line => `<p>${esc(line)}</p>`).join('')
      + `</details>`;
  }
  h += '<svg id="ck-srcarrow" aria-hidden="true"></svg>';
  return h;
}

// Re-sync every control from S, whether or not the layout pass runs. The markup
// carries `selected` already; this is the guarantee that a <select> can never sit
// showing a configuration the engine does not have (it could, before round 2).
function clockSyncControls(el, k) {
  const pllSt = id => ((k.plls || {})[id] || {});
  const setVal = (q, v) => { const n = el.querySelector(q); if (n && String(n.value) !== String(v)) n.value = String(v); };
  setVal('#ck-sys', k.sys); setVal('#ck-pllin', k.pllIn); setVal('#ck-pllmul', k.pllMul); setVal('#ck-hse', k.hse);
  if (k.pllPre !== undefined) setVal('#ck-pllpre', k.pllPre);
  el.querySelectorAll('select[data-pre]').forEach(s => {
    if (String(s.value) !== String(k.pre[s.dataset.pre])) s.value = String(k.pre[s.dataset.pre]);
  });
  // The same guarantee for the controls a second PLL and a source mux add: a <select>
  // may never sit showing a configuration the engine does not hold.
  el.querySelectorAll('select[data-presrc]').forEach(s => {
    const want = (k.preSrc || {})[s.dataset.presrc];
    if (want !== undefined && s.value !== String(want)) s.value = String(want);
  });
  el.querySelectorAll('select[data-pllin]').forEach(s => setVal(`select[data-pllin="${s.dataset.pllin}"]`, pllSt(s.dataset.pllin).in || 0));
  el.querySelectorAll('select[data-pllmul]').forEach(s => setVal(`select[data-pllmul="${s.dataset.pllmul}"]`, pllSt(s.dataset.pllmul).mul));
  el.querySelectorAll('select[data-pllpre]').forEach(s => setVal(`select[data-pllpre="${s.dataset.pllpre}"]`, pllSt(s.dataset.pllpre).pre));
  el.querySelectorAll('select[data-plldiv]').forEach(s => setVal(`select[data-plldiv="${s.dataset.plldiv}"]`, pllSt(s.dataset.plldiv).div));
}

// ---- 3. measure, place, connect --------------------------------------------
// Needs a visible tab: heights are 0 while it is hidden.
function clockLayout(wrap, { nodes, edges, byId }) {
  const el = document.getElementById('clock');
  const tree = nodes.filter(n => !n.grid);
  const box = {};
  wrap.querySelectorAll('.cnode').forEach(d => box[d.dataset.id] = d);
  const GAPY = U.ckCompact ? 6 : 16, PAD = 4;
  const cols = [...new Set(tree.map(n => n.col))].sort((a, b) => a - b);

  // Fit the tree to the panel before anything is measured. Room comes from the scroll
  // container, which is capped at the view by `#view-clock{grid-template-columns:
  // minmax(0,1fr)}`; give the gap up first (it carries no text), then scale the columns,
  // and stop at a floor rather than shrink a box past the point where its own <select>
  // and its "min 16, max 48 MHz" line are readable. Under that floor .ctreescroll
  // scrolls — which is visible and reversible, unlike painting past the window edge.
  const GAPX_MAX = U.ckCompact ? 24 : 56, GAPX_MIN = 20, SCALE_MIN = 0.74;
  const scroller = wrap.parentElement;
  const room = (scroller && scroller.clientWidth ? scroller.clientWidth : el.clientWidth) - 2 * PAD;
  const baseW = cols.reduce((a, col) => a + Math.max(...tree.filter(n => n.col === col).map(n => n.w)), 0);
  const gaps = Math.max(0, cols.length - 1);
  let GAPX = GAPX_MAX, wscale = 1;
  if (room > 0 && baseW + gaps * GAPX_MAX > room) {
    GAPX = gaps ? Math.max(GAPX_MIN, Math.floor((room - baseW) / gaps)) : 0;
    if (baseW + gaps * GAPX > room) wscale = Math.max(SCALE_MIN, (room - gaps * GAPX) / baseW);
  }
  if (wscale < 1) for (const n of tree) { n.w = Math.max(120, Math.floor(n.w * wscale)); box[n.id].style.width = n.w + 'px'; }

  // Columns pack onto ROWS, not just one line. A second PLL adds a whole COLUMN
  // (COL.pll2), never more nodes squeezed into an existing one, so six columns is the
  // worst case on any part this schema can describe today. At 1280x720 @125% (1024 CSS
  // px) six columns still do not fit in one row even at SCALE_MIN — measured on the
  // parked USBHS_PLL block, agents/proposals/CH32H417_usbhs_pll.yaml: 1095px of tree in
  // a 1024px window, three ways (with the tap, with shorter labels — no change, it is a
  // structural column width, not text — and with only the second PLL and no tap, still
  // 1095px). `.ctreescroll{overflow-x:auto}` already made the overflow SCROLLABLE rather
  // than painted past the edge, but scrolling to see a box is not "fits", so a column
  // that does not fit the room wraps onto another row underneath instead - the same
  // floor-then-scroll fallback still applies within each row if even one column alone
  // is wider than the room (it never has been: COLW's widest entry is 240px).
  //
  // A column never splits across rows: every node in it keeps the neighbours its edges
  // already point at, so only whole columns move to the next line, and an edge between
  // two rows is drawn exactly like one within a row (the SVG path below only reads x/y).
  const colW = {};
  for (const col of cols) colW[col] = Math.max(...tree.filter(n => n.col === col).map(n => n.w));
  const ROWGAP = 22;
  const rowsOfCols = [];
  {
    let row = [], rowW = 0;
    for (const col of cols) {
      const next = rowW + (row.length ? GAPX : 0) + colW[col];
      if (row.length && room > 0 && next > room) { rowsOfCols.push(row); row = [col]; rowW = colW[col]; }
      else { row.push(col); rowW = next; }
    }
    if (row.length) rowsOfCols.push(row);
  }
  const rowOf = {}; rowsOfCols.forEach((row, i) => row.forEach(col => rowOf[col] = i));

  const colX = {}, colH = {}, rowTop = {}, rowH = [];
  let y0 = PAD, totalW = 0;
  for (const row of rowsOfCols) {
    let x = PAD;
    for (const col of row) {
      const mine = tree.filter(n => n.col === col);
      colX[col] = x;
      x += colW[col] + GAPX;
      colH[col] = mine.reduce((acc, n) => acc + box[n.id].offsetHeight + GAPY, -GAPY);
      rowTop[col] = y0;
    }
    const h = Math.max(...row.map(col => colH[col]));
    rowH.push(h);
    totalW = Math.max(totalW, x - GAPX + PAD);
    y0 += h + ROWGAP;
  }
  const totalH = y0 - ROWGAP + PAD;
  for (const col of cols) {
    let y = rowTop[col] + (rowH[rowOf[col]] - colH[col]) / 2;
    let mine = tree.filter(n => n.col === col);
    // A tap column stacks by where its inputs sit, so H417's USBHS_PLL -> ADC leg runs
    // above the PPRE2 -> ADCPRE edge instead of crossing it. Earlier columns are placed.
    if (col >= CLOCK_COL.tap) {
      const inY = n => {
        const ys = edges.filter(e => e.to === n.id && byId[e.from].y !== undefined).map(e => byId[e.from].y + byId[e.from].h / 2);
        return ys.length ? ys.reduce((a, b) => a + b) / ys.length : Infinity;
      };
      mine = mine.map(n => [inY(n), n]).sort((a, b) => (a[0] - b[0]) || 0).map(p => p[1]);
    }
    for (const n of mine) {
      const d = box[n.id];
      n.x = colX[col]; n.y = y; n.h = d.offsetHeight;
      d.style.left = n.x + 'px'; d.style.top = n.y + 'px';
      y += n.h + GAPY;
    }
  }
  wrap.style.width = totalW + 'px';
  wrap.style.height = totalH + 'px';
  const sv = wrap.querySelector('#ctree-svg');
  sv.setAttribute('width', totalW); sv.setAttribute('height', totalH);
  const seen = {};
  sv.innerHTML = edges.map(e => {
    if (U.ckCompact && !e.active) return '';
    const a = byId[e.from], b = byId[e.to];
    if (!a || !b || a.x === undefined || b.x === undefined) return '';
    const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x - 8, y2 = b.y + b.h / 2;
    // stagger the vertical runs so parallel edges into one column stay readable
    const lane = (seen[b.col] = (seen[b.col] || 0) + 1);
    const mx = Math.max(x1 + 10, x2 - 12 - (lane % 3) * 9);
    const cls = e.active ? ' on' : '';
    return `<path class="cedge${cls}" d="M${x1} ${y1} H${mx} V${y2} H${x2}"/>`
      + `<path class="carrow${cls}" d="M${x2 + 7} ${y2} l-7 -4.5 v9 z"/>`;
  }).join('');
}

// The arrow from a focused peripheral-clock card to its source box in the tree. Drawn in
// #clock coordinates over both the tree and the grid: out of the source's right edge,
// down the column gap, along the strip above the cards, then into the card.
function clockSrcArrow() {
  const el = document.getElementById('clock'), svg = el.querySelector('#ck-srcarrow');
  el.querySelectorAll('.cnode.srchl').forEach(n => n.classList.remove('srchl'));
  if (!svg) return;
  svg.innerHTML = '';
  const card = U.ckSrc && [...el.querySelectorAll('.cgrid .cnode[data-src]')].find(d => d.dataset.id === U.ckSrc);
  const src = card && [...el.querySelectorAll('#ctreewrap .cnode')].find(d => d.dataset.id === card.dataset.src);
  if (!src || !src.offsetParent) return;
  src.classList.add('srchl');
  const o = el.getBoundingClientRect(), a = src.getBoundingClientRect(), b = card.getBoundingClientRect();
  // Run along the gap between the grid heading and the cards so the drop into a card never
  // crosses the heading text.
  const hd = el.querySelector('.cgridhead').getBoundingClientRect(), gt = el.querySelector('.cgrid').getBoundingClientRect().top;
  const lane = (hd.bottom + gt) / 2 - o.top;
  const x1 = a.right - o.left, y1 = a.top + a.height / 2 - o.top;
  // First-row cards take the arrow straight down into their top; lower rows would cross
  // the card above, so they keep the side entry through the grid gap.
  const firstRow = ![...el.querySelectorAll('.cgrid .cnode')].some(d => d.getBoundingClientRect().bottom <= b.top);
  if (firstRow) {
    const cx = b.left + b.width / 2 - o.left, yt = b.top - o.top;
    svg.innerHTML = `<path d="M${x1} ${y1} h8 V${lane} H${cx} V${yt - 6}"/>`
      + `<path class="head" d="M${cx} ${yt} l-5 -8 h10 z"/>`;
    return;
  }
  const gx = b.left - o.left - 6, y2 = b.top - o.top + 22;
  svg.innerHTML = `<path d="M${x1} ${y1} h8 V${lane} H${gx} V${y2}"/>`
    + `<path class="head" d="M${gx + 6} ${y2} l-8 -5 v10 z"/>`;
}

// Nothing used to react to the window changing size: the chip kept the zoom it was fitted
// at and the clock tree kept the column widths it was laid out with, so dragging a window
// narrower reproduced finding L2 on a layout that had been measured as fitting. Both are
// re-fitted here, debounced, and only when the panel is actually visible.
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!M || !E) return;
    if (document.getElementById('view-clock').classList.contains('active')) renderClock();
    else U.clockPending = true;
    if (U.cview === 'system') renderSystem();
    else if (U.autoFit) fitChip();
  }, 120);
});

// ---- clock interaction ------------------------------------------------------
// Bound ONCE, by delegation on #clock, and deliberately NOT inside renderClock():
// the layout pass there returns early while the tab has never been visible, and a
// per-element handler bound after that point leaves a fully drawn tree in which
// nothing reaches the engine. Delegation has nothing to lose, so the controls work
// whether or not the tree has ever been measured.
function clockApply(patch, target) {
  let changed;
  try {
    changed = setClock(patch) || {};
  } catch (e) {
    // The engine refuses only values the MCU file does not offer (or nonsense in the
    // crystal box). Say so and redraw, so the control snaps back to what S actually holds.
    toast('⚠ ' + e.message);
    renderClock();
    return;
  }
  U.ckTarget = target || null;
  // Not renderClock(): selecting HSE can switch the crystal on in RCC, which claims
  // pins, so the chip, the tree and the GPIO table all have to catch up. renderAll()
  // also marks the project dirty and refreshes the breadcrumb.
  renderAll();
  const msgs = [];
  if (target) msgs.push(`${target.name} ${Math.round(target.got * 1000) / 1000} MHz: ${target.changes.join(', ') || 'no change needed'}`);
  if (changed.hse) {
    const pins = changed.hse.pins.length ? changed.hse.pins.join('/') : 'the crystal pins';
    const sigs = changed.hse.signals.map(s => `${changed.hse.pid}_${s}`).join('/');
    msgs.push(`HSE enabled in RCC — ${pins} now ${sigs}`);
  }
  if (msgs.length) toast(msgs.join(' · '));
}
// A frequency typed into a V5F/HCLK box: the engine searches the clock settings and
// the result goes through setClock() like any selector, so it is one undo step.
function clockSolve(name, mhz) {
  const res = mhz > 0 ? solveClock({ [name]: mhz }) : null;
  if (!res) {
    toast(mhz > 0 ? `⚠ No clock setting reaches ${name} without a new out-of-specification clock`
      : '⚠ Type a frequency in MHz');
    renderClock();
    return;
  }
  clockApply(res.patch, { name, want: mhz, got: res.got[name], exact: res.exact, changes: res.changes });
}

function clockReveal(id) {
  const node = [...document.querySelectorAll('#clock .cnode')].find(n =>
    n.dataset.id === id || n.dataset.id.replace(/^(pre|pll|drv):/, '') === id);
  if (!node) return;
  node.scrollIntoView({ block: 'center', inline: 'nearest' });
  if (!node.hasAttribute('tabindex')) node.tabIndex = -1;
  node.focus({ preventScroll: true });
  node.classList.add('flash');
  node.addEventListener('animationend', () => node.classList.remove('flash'), { once: true });
  return node;
}

document.getElementById('clock').addEventListener('click', e => {
  if (e.target.id === 'ck-compact') {
    U.ckCompact = !U.ckCompact;
    renderClock();
    document.getElementById('ck-compact').focus({ preventScroll: true });
    return;
  }
  if (e.target.id === 'ck-reset') {
    // defaultClock includes placeholders even for parts without a PLL or HSE.
    // Submit only real controls to setClock in one undoable transaction.
    const defaults = defaultClock(M.clock);
    if (!M.clock.pll) { delete defaults.pllIn; delete defaults.pllMul; }
    if (!M.clock.sources.HSE) delete defaults.hse;
    for (const key of Object.keys(defaults.pre)) if (defaults.pre[key] === undefined) delete defaults.pre[key];
    clockApply(defaults);
    return;
  }
  const f = e.target.closest && e.target.closest('button[data-ckfix]');
  if (f) {
    const n = f.dataset.ckfix, fix = clockFix(n, M, S, 'two' in f.dataset);
    if (fix) { clockApply(fix.patch); toast(`${n}: ${fix.label}`); return; }
    const state = JSON.stringify(S.clock), was = U.ckNoFix && U.ckNoFix.state === state ? U.ckNoFix.names : [];
    U.ckNoFix = { state, names: [...was, n] };
    toast(`\u26a0 No change of one or two dials brings ${n} into specification without a new fault \u2014 try another source`);
    renderClock();
    return;
  }
  const b = e.target.closest && e.target.closest('button[data-target]');
  if (!b) return;
  const name = b.dataset.target, inp = document.createElement('input');
  Object.assign(inp, { type: 'number', step: 'any', min: '0', className: 'tgtin', value: b.dataset.mhz });
  inp.setAttribute('aria-label', `Target ${name} frequency in MHz, Enter to apply, Escape to cancel`);
  b.replaceWith(inp);
  inp.focus(); inp.select();
  let done = false;
  inp.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); done = true; clockSolve(name, Number(inp.value)); }
    else if (ev.key === 'Escape') { done = true; renderClock(); }
  });
  inp.addEventListener('blur', () => { if (!done) { done = true; renderClock(); } });
});
// A peripheral-clock card shows its source arrow while focus is anywhere inside it.
// focusout is checked one tick later: a select change redraws the tab, and renderClock()
// hands focus back to the same card before this runs.
document.getElementById('clock').addEventListener('focusin', e => {
  const c = e.target.closest('.cgrid .cnode[data-src]'), id = c ? c.dataset.id : null;
  if (id !== U.ckSrc) { U.ckSrc = id; clockSrcArrow(); }
});
document.getElementById('clock').addEventListener('focusout', () => setTimeout(() => {
  const a = document.activeElement;
  if (U.ckSrc && !(a && a.closest && a.closest('.cgrid .cnode[data-src]'))) { U.ckSrc = null; clockSrcArrow(); }
}));
document.getElementById('clock').addEventListener('scroll', () => { if (U.ckSrc) clockSrcArrow(); }, true);
document.getElementById('clock').addEventListener('change', e => {
  const t = e.target;
  if (!t || !t.tagName) return;
  if (t.dataset.peripheral) {
    setSetting(t.dataset.peripheral, t.dataset.setting, t.value);
    renderAll();
  } else if (t.id === 'ck-issues' && t.value) {
    clockReveal(t.value);
    t.selectedIndex = 0;
  } else if (t.id === 'ck-solve' && t.value) {
    const name = t.value, max = t.selectedOptions[0].dataset.max;
    t.selectedIndex = 0;
    if (name.startsWith('profile:')) {
      const profile = M.clock.profiles?.find(p => p.id === name.slice(8));
      if (profile) clockApply(profile.patch);
      else toast('⚠ Clock profile is not available for this MCU');
    } else if (max) clockSolve(name.slice(4), Number(max));
    else clockReveal('pre:' + name)?.querySelector('button[data-target]')?.click();
  } else if (t.id === 'ck-mode') clockApply({ performance: t.value === 'performance' });
  else if (t.id === 'ck-confirm') clockApply({ performanceConfirmed: t.checked });
  else if (t.id === 'ck-sys') clockApply({ sys: t.value });
  else if (t.id === 'ck-pllin') clockApply({ pllIn: +t.value });
  else if (t.id === 'ck-pllmul') clockApply({ pllMul: +t.value });
  else if (t.id === 'ck-pllpre') clockApply({ pllPre: +t.value });
  else if (t.id === 'ck-hse') clockApply({ hse: +t.value });
  else if (t.dataset.pre) clockApply({ pre: { [t.dataset.pre]: +t.value } });
  // A tap's source mux and a second PLL's three controls. Each goes through setClock()
  // like everything else on this tab, so each is one undo step and each is refused if
  // the value is not one the MCU file offers.
  else if (t.dataset.presrc) clockApply({ preSrc: { [t.dataset.presrc]: t.value } });
  else if (t.dataset.pllin) clockApply({ plls: { [t.dataset.pllin]: { in: +t.value } } });
  else if (t.dataset.pllmul) clockApply({ plls: { [t.dataset.pllmul]: { mul: +t.value } } });
  else if (t.dataset.pllpre) clockApply({ plls: { [t.dataset.pllpre]: { pre: +t.value } } });
  else if (t.dataset.plldiv) clockApply({ plls: { [t.dataset.plldiv]: { div: +t.value } } });
});
// The clock tab is display:none until selected, and hidden boxes measure 0, so
// lay the tree out the moment the tab becomes visible.
new MutationObserver(() => {
  const v = document.getElementById('view-clock');
  if (v.classList.contains('active') && U.clockPending) renderClock();
}).observe(document.getElementById('view-clock'), { attributes: true, attributeFilter: ['class'] });

