// ---------- waveforms tab (drawing only; the maths is app/engine/timeline.js) ----
// A graph of the enabled timers and what their TRGO feeds, an editor for the selected
// timer, and every output's waveform on one shared time axis. Rendered only while the
// tab is visible, because the plot is sized to the panel; the tab click redraws it.
// CHARS: the text that fits one card line; a timer card is 16 px per line plus 16
const TMG = { W: 200, TH: 46, GX: 130, GY: 16, PAD: 10, CHARS: 32 };

function renderTimers() {
  const el = document.getElementById('timers');
  if (!el || !el.offsetParent) return;
  const ov = timerOverview();
  const add = tmAddTimer();
  if (!ov.timers.length && !ov.links.length) {
    el.innerHTML = `<div class="empty">No timer is enabled. ${add || 'Pick a channel mode for a TIMx in Pinout &amp; Configuration.'}</div>`;
    return;
  }
  if (!ov.timers.some(t => t.pid === U.tmSel)) U.tmSel = ov.timers.length ? ov.timers[0].pid : null;
  const win = tmWindow(ov);
  const tl = timerTimeline(win.W);
  // a new window (Window, its timer or that timer's period) shows all of it and drops the markers
  if (U.tmNav?.W !== win.W) U.tmNav = { W: win.W, view: [0, win.W], a: null, b: null };
  U.tmNav.tl = tl;
  const bar = add + (ov.timers.some(timerStartPending)
    ? '<button type="button" data-tm-startall title="Every timer starts at the end of WCHCube_Init, and MOE opens the outputs of each that has some. One undo step">▶ Start all</button>' : '');
  el.innerHTML = `<div class="tmgraph">${bar ? `<div class="tmbar">${bar}</div>` : ''}${tmGraph(ov)}</div>`
    + `<div class="tmbody"><div class="tmedit">${tmEditor(ov)}</div>`
    + `<div class="tmwaves">${tmWaveHead(ov, win, tl)}<div class="tmplot" tabindex="0" aria-label="Timer waveforms: + and − zoom, arrow keys pan, Home shows all, Esc clears the markers"></div>`
    + '<p class="tmnote">Every timer that is not a slave is drawn as if all counters start together at 0. '
    + 'The generated code starts a counter (TIM_Cmd) and enables advanced-timer outputs (TIM_CtrlPWMOutputs, MOE) only when the timer\'s "Start after init" and "Main output enable" parameters say Yes; otherwise do that in your code.'
    + (tl.adcs.length ? ' ADC lanes: light is sampling, dark is conversion, ▼ is a trigger that starts the sequence and a red ✕ is a trigger that arrives during a conversion, drawn as lost because the reference manual does not say. The delay of a few ADC clocks from the trigger to the sampling is not drawn.' : '')
    + (tl.adcs.some(a => a.jtrigger) ? ' The injected group is amber, on its own trigger (J ←) or after each regular sequence (JAUTO); an injected trigger resets the regular conversion in progress, drawn grey, and that channel is converted again after the injected sequence.' : '')
    + (tl.adcs.some(a => a.dual) ? ' In dual mode ADC2 converts on ADC1\'s trigger; an interleaved mode starts ADC1 7 (fast) or 14 (slow) ADC clocks after ADC2, and "pair" is their combined sample rate. Injected simultaneous starts both injected groups on ADC1\'s injected trigger; alternate trigger gives each injected trigger to ADC1 and ADC2 in turn, and with regular simultaneous the other ADC\'s injected sequence also stops this regular group.' : '')
    + (tl.dacs.length ? ' DAC lanes: a triangle wave is the counter that each trigger adds to or takes from DHR, so one wave is twice the amplitude in triggers. The 3 HB clocks from the trigger to the output are not drawn.' : '')
    + (tl.dmas.length ? ' DMA lanes: a tick is one transfer, at the end of each ADC conversion, on each DAC trigger, on each timer update (TIMx_UP) or on each CCn match (TIMx_CHn; on each update when the timer\'s CCDS says Update event). HT and TC are the half- and full-transfer interrupts from the request\'s Buffer length; "half-buffer" is the time an HT/TC handler has before that half is written again. In Normal mode the shading after TC is where the channel has stopped. Bus arbitration delay is not drawn; the peripheral\'s request enable (TIM_DMACmd, USART_DMACmd, ...) is the request\'s "Start request after init" on the DMA tab, or your code.' : '')
    + (tl.irqs.length ? ' IRQ lanes: one per enabled vector with an ADC EOC/JEOC (EOCIE/JEOCIE) or DMA HT/TC source above. A tick is a request; with the ISR time from NVIC Settings each green bar is one handler run, a request during a run sets its flag for the next run, and a red ✕ is a request whose flag is still pending, drawn as lost. Other vectors and priority nesting are not drawn. A DMA HT/TC source needs HTIE/TCIE on its request.' : '')
    + '</p></div></div>';
  tmDraw();
}

function tmDraw() {
  const plot = document.querySelector('#timers .tmplot');
  if (plot) plot.innerHTML = tmWaves(U.tmNav.tl, Math.max(520, plot.clientWidth), U.tmNav);
}

const tmNum = v => String(Number(v.toPrecision(4)));
const tmHz = v => !Number.isFinite(v) ? '—' : v >= 1e6 ? `${tmNum(v / 1e6)} MHz` : v >= 1e3 ? `${tmNum(v / 1e3)} kHz` : `${tmNum(v)} Hz`;
const tmTime = s => s >= 1 ? `${tmNum(s)} s` : s >= 1e-3 ? `${tmNum(s * 1e3)} ms` : s >= 1e-6 ? `${tmNum(s * 1e6)} µs` : `${tmNum(s * 1e9)} ns`;
const tmCut = (s, n = TMG.CHARS) => s.length > n ? s.slice(0, n - 1) + '…' : s;

// "+ timer…": every timer that can be switched on without pins; '' when none can.
function tmAddTimer() {
  const off = timerSwitchable();
  return off.length ? `<select data-tm-add aria-label="Switch on a timer"><option value="">+ timer…</option>`
    + `${off.map(p => `<option>${esc(p)}</option>`).join('')}</select>` : '';
}
// What the selected timer could still drive, in the same order for the render and the change handler.
const tmDriveOpts = (ov, pid) => timerDriveTargets(pid).filter(t => !ov.links.some(l => l.from === pid && l.to === t.to
  && (t.kind === 'itr' || l.label === String(t.value))));

// The longest period of each rated timer (its update period with RCR or centre-aligned).
const tmPeriod = t => 1 / Math.min(t.f.hz, t.f.updateHz || t.f.hz);

function tmWindow(ov) {
  const rated = ov.timers.filter(t => t.f.hz);
  const w = U.tmWin || {};
  const ref = rated.find(t => t.pid === w.pid) || rated.reduce((a, t) => (!a || tmPeriod(t) > tmPeriod(a) ? t : a), null);
  const n = w.n || 2;
  return { pid: ref && ref.pid, n, W: ref ? n * tmPeriod(ref) : 1e-3, rated };
}

// ---- 1. graph: masters left, their slaves one column right, ADC/DAC last ----
// "DMA2 CH3": a request's controller and its LOCAL channel number.
function tmDmaCh(channel) {
  const c = dmaControllerFor(channel) || {};
  return `${c.controller || 'DMA'} CH${Number(channel) - ((c.mux && c.mux.base) || 0)}`;
}
// The DMA requests an enabled timer raises, one per arrow; a channel two requests share is a warning.
function tmDma(byId) {
  const clash = new Set(typeof dmaConflicts === 'function' ? dmaConflicts().map(c => String(c.channel)) : []);
  return engineDmaRequests().filter(r => byId[r.owner]).map(r => {
    const to = tmDmaCh(r.channel);
    return { from: r.owner, to, ctrl: to.split(' ')[0], request: r.request, warn: clash.has(r.channel) ? `${to} also carries another request` : '' };
  });
}
function tmGraph(ov) {
  const byId = Object.fromEntries(ov.timers.map(t => [t.pid, t]));
  const depth = {};
  const dep = (p, seen) => {
    if (depth[p] !== undefined) return depth[p];
    const m = byId[p] && byId[p].master;
    // a master that is off is drawn as a ghost in column 0, so its slave goes one right
    return (depth[p] = !m ? 0 : !byId[m] ? 1 : seen.includes(m) ? 0 : dep(m, [...seen, p]) + 1);
  };
  const nodes = ov.timers.map(t => ({ id: t.pid, kind: 'tim', col: dep(t.pid, []), t }));
  for (const l of ov.links) {
    if (!byId[l.from] && !nodes.some(n => n.id === l.from)) nodes.push({ id: l.from, kind: 'ghost', col: 0 });
  }
  // an ADC/DAC or DMA box sits one column right of its rightmost source, so no arrow runs behind a timer
  const dma = tmDma(byId);
  const sink = (id, kind, more) => {
    if (nodes.some(n => n.id === id)) return;
    const col = Math.max(...[...ov.links, ...dma].filter(t => t.to === id).map(t => (nodes.find(n => n.id === t.from) || {}).col || 0)) + 1;
    nodes.push({ id, kind, col, ...more });
  };
  for (const l of ov.links) if (l.kind === 'trigger') sink(l.to, 'target');
  for (const d of dma) sink(d.to, 'dma', { ctrl: d.ctrl });
  const colY = {};
  for (const n of nodes) {
    if (n.kind === 'tim') n.lines = tmNodeLines(n.t);
    n.h = n.lines ? 16 + 16 * n.lines.length : TMG.TH;
    n.x = TMG.PAD + n.col * (TMG.W + TMG.GX);
    n.y = colY[n.col] = colY[n.col] === undefined ? TMG.PAD : colY[n.col];
    colY[n.col] += n.h + TMG.GY;
  }
  const at = Object.fromEntries(nodes.map(n => [n.id, n]));
  const W = Math.max(...nodes.map(n => n.x + TMG.W)) + TMG.PAD;
  const H = Math.max(...Object.values(colY)) - TMG.GY + TMG.PAD;
  let edges = '';
  // arrows into one box spread over its height, so their labels do not stack
  const into = {}, seen = {};
  for (const t of [...ov.links, ...dma]) into[t.to] = (into[t.to] || 0) + 1;
  const arc = (a, b, cls, text) => {
    const k = seen[b.id] = (seen[b.id] || 0) + 1;
    const x1 = a.x + TMG.W, y1 = a.y + a.h / 2, x2 = b.x - 7, y2 = b.y + b.h * k / (into[b.id] + 1);
    const bend = Math.max(30, Math.abs(x2 - x1) / 2);
    const d = `M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
    return `<path class="tm-hit" d="${d}"/><path class="tm-edge${cls}" d="${d}"/>`
      + `<path class="tm-head${cls}" d="M${x2 + 7} ${y2} l-8 -4.5 v9 z"/>`
      + `<text class="tm-lbl" x="${x2 - 4}" y="${y2 - 7}" text-anchor="end">${esc(text)}</text>`;
  };
  ov.links.forEach((l, i) => {
    const a = at[l.from], b = at[l.to];
    if (!a || !b) return;
    edges += `<g class="tm-link" data-tm-link="${i}" tabindex="0" role="button" aria-label="${attr(`Remove ${l.from} → ${l.to}`)}">`
      + `<title>${esc(`${l.warn || `${l.from} ${l.event} → ${l.to} (${l.label})`}\nClick to remove this link`)}</title>`
      + arc(a, b, l.warn ? ' warn' : '', l.kind === 'itr' ? `TRGO → ${l.label}` : l.event) + '</g>';
  });
  for (const d of dma) {
    edges += `<g class="tm-dma"><title>${esc(d.warn || `${d.request} → ${d.to}. Edit it on ${d.from}'s DMA Settings tab`)}</title>`
      + arc(at[d.from], at[d.to], ` dma${d.warn ? ' warn' : ''}`, d.request) + '</g>';
  }
  const box = n => {
    const sel = n.id === U.tmSel ? ' sel' : '';
    const sub = { ghost: 'not enabled', target: 'trigger input', dma: 'DMA channel' }[n.kind];
    const lines = n.lines || [[n.id, 'tm-t'], [sub, 'tm-s']];
    const pick = n.kind === 'tim' ? ` data-tm-pid="${attr(n.id)}" tabindex="0" role="button" aria-pressed="${!!sel}"`
      : n.kind === 'dma' && M.peripherals[n.ctrl] ? ` data-tm-open="${attr(n.ctrl)}" tabindex="0" role="button"` : '';
    return `<g class="tm-node ${n.kind}${sel}" transform="translate(${n.x} ${n.y})"${pick}>`
      + `<title>${esc(lines.map(l => l[2] ?? l[0]).filter(Boolean).join('\n'))}</title>`
      + `<rect width="${TMG.W}" height="${n.h}" rx="4"/>`
      + lines.map(([s, c, , parts], i) => `<text class="${c}" x="9" y="${17 + i * 16}">${parts
        ? parts.map(([w, k, x], j) => (j ? ' · ' : '') + (k ? `<tspan class="tm-tog${x ? ` ${x}` : ''}" data-tm-tog="${k}">${esc(w)}</tspan>` : esc(w))).join('')
        : esc(tmCut(s))}</text>`).join('') + '</g>';
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" role="group" aria-label="Timer links">${edges}${nodes.map(box).join('')}</svg>`;
}

function tmNodeLines(t) {
  const f = t.f;
  const rate = f.hz ? `${tmHz(f.hz)} · PSC ${f.prescaler} · ARR ${f.period}` : (f.clockNote || 'clock unknown');
  const clk = t.smode ? `${t.smode} ← ${t.ts}` : f.clockSrc || (f.clockMhz ? `clock ${tmHz(f.clockMhz * 1e6)}` : 'external clock');
  const chParts = [
    ...t.channels.map(c => `CH${c.n}${c.comp ? (c.main ? '+N' : 'N') : ''}${c.duty !== null ? ` ${tmNum(c.duty)}%` : ''}`),
    ...(t.icChannels || []).map(c => `IC${c.n}`),
    ...(t.encoder ? ['ENC'] : []),
  ];
  const ch = chParts.join(' ');
  // the pins Pinout gives this timer right now, a clash marked the way Pinout marks it
  const pins = Object.values(E.pins).flatMap(v => v.claims.filter(c => c.who === t.pid)
    .map(c => ({ sig: c.signal.replace(`${t.pid}_`, ''), pin: c.via, bad: v.state === 'conflict' })))
    .sort((a, b) => a.sig.localeCompare(b.sig, 'en', { numeric: true }));
  const bad = pins.filter(p => p.bad).map(p => `${p.sig}=${p.pin}`);
  const pinTip = `${pins.length ? pins.map(p => `${p.sig}=${p.pin}`).join('\n') : 'No pins'}${bad.length ? `\nConflict on ${bad.join(', ')}` : ''}\nClick to open ${t.pid} in Pinout`;
  // CH1N joins CH1 as "CH1=PE9/PA7"; the words then wrap at the card width
  const words = [];
  for (const p of pins) {
    const main = /^(CH\d)N$/.exec(p.sig) && words.find(w => w.startsWith(`${p.sig.slice(0, -1)}=`));
    if (main) words[words.indexOf(main)] = `${main}/${p.pin}`; else words.push(`${p.sig}=${p.pin}`);
  }
  const pinLines = [];
  for (const w of words) {
    const last = pinLines.length - 1;
    if (last >= 0 && pinLines[last].length + 1 + w.length <= TMG.CHARS) pinLines[last] += ` ${w}`; else pinLines.push(w);
  }
  const pinCls = `tm-s tm-pins${bad.length ? ' warn' : ''}`;
  return [
    [`${t.pid}${t.bits ? ` · ${t.bits.counter}-bit` : ''}${t.opm ? ' · OPM' : ''}`, 'tm-t'],
    [rate, f.hz ? 'tm-s tm-rate' : 'tm-s', f.hz ? `${rate}\nClick to set a target frequency` : rate],
    [clk, 'tm-s', clk],
    [`TRGO ${t.trgo || '—'}${ch ? ` · ${ch}` : ''}`, 'tm-s'],
    ...tmRunLine(t),
    ...(pinLines.length ? pinLines : ['no pins']).map((s, i) => [s, pinCls, i ? '' : pinTip]),
  ];
}

// "▶ starts · MOE on": what WCHCube_Init does with the timer; each word with a key toggles it
function tmRunLine(t) {
  const parts = [];
  if (t.start !== undefined) parts.push([t.start === 'Yes' ? '▶ starts' : '■ stopped', 'start']);
  else if (t.smode === 'Trigger') parts.push(['▶ on trigger', null]);
  if (t.moe !== undefined) parts.push([`MOE ${t.moe === 'Yes' ? 'on' : 'off'}`, 'moe', t.moeWarn ? 'warn' : '']);
  if (!parts.length) return [];
  const keys = parts.filter(p => p[1]).map(p => p[1][0].toUpperCase()).join(' / ');
  const tip = 'At the end of WCHCube_Init: "starts" runs TIM_Cmd, "MOE on" runs TIM_CtrlPWMOutputs.'
    + `${t.smode === 'Trigger' ? ' A Trigger-mode slave starts on its trigger.' : ''}${t.moeWarn ? `\n${t.moeWarn}` : ''}`
    + `${keys ? `\nClick a word, or press ${keys} on the card, to switch it` : ''}`;
  return [[parts.map(p => p[0]).join(' · '), 'tm-s tm-run', tip, parts]];
}

// ---- 2. editor for the selected timer: the same engine setters as the Configuration tab ----
function tmEditor(ov) {
  const t = ov.timers.find(x => x.pid === U.tmSel);
  if (!t) return '<div class="empty">Select a timer in the graph.</div>';
  const pid = t.pid, f = t.f;
  const tgt = (tt, v, unit, ch = '') => `<button type="button" class="val tgt" data-tt="${tt}" data-tp="${attr(pid)}" data-tc="${ch}"`
    + ` data-tv="${attr(v)}" title="Click to enter a target">${esc(v)}</button> <span class="unit">${unit}</span>`;
  const row = (name, val, note = '') => `<tr><td>${esc(name)}${note ? `<span class="pnote">${esc(note)}</span>` : ''}</td><td>${val}</td></tr>`;
  let h = row('Counter clock', esc(f.clockSrc || (f.clockMhz ? tmHz(f.clockMhz * 1e6) : '—')), f.clockNote || '');
  if (f.hz) {
    h += row('Frequency', tgt('hz', f.hz, 'Hz'), `PSC ${f.prescaler} · ARR ${f.period}`) + row('Period', tgt('us', f.periodUs, 'µs'));
    for (const c of t.channels) if (c.duty !== null) h += row(`CH${c.n} duty`, tgt('duty', c.duty, '%', c.n), `Pulse ${c.pulse}`);
  }
  // who triggers this timer: one source list (ITR masters by name, then the pin inputs) and its slave mode
  const sm = paramDefs(pid).find(x => x.key === 'smode');
  if (sm && paramApplies(pid, sm)) {
    const ts = (paramDefs(pid).find(x => x.key === 'ts') || {}).options || [];
    const src = `<select data-tm-trig aria-label="Triggered by"><option value="">None</option>${ts.map(o => {
      const n = String(o.name);
      return `<option value="${attr(n)}"${n === t.ts ? ' selected' : ''}>${esc(o.master ? `${o.master} TRGO (${n.split(' ')[0]})` : n)}</option>`;
    }).join('')}</select>`;
    const mode = t.smode ? ` <select data-tm-param="smode" aria-label="${attr(sm.name)}">${sm.options.filter(o => o.name !== 'Disable')
      .map(o => `<option${o.name === t.smode ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}</select>` : '';
    h += row('Triggered by', src + mode);
  }
  const out = ov.links.map((l, i) => [l, i]).filter(([l]) => l.from === pid);
  const can = tmDriveOpts(ov, pid);
  if (out.length || can.length) {
    h += row('Drives', out.map(([l, i]) => `<span class="tm-chip${l.warn ? ' warn' : ''}" title="${attr(l.warn || l.label)}">${esc(l.to)}`
      + `<button type="button" data-tm-unlink="${i}" aria-label="${attr(`Remove ${l.from} → ${l.to}`)}">×</button></span>`).join('')
      + (can.length ? `<select data-tm-drive aria-label="Drive another peripheral"><option value="">+ add…</option>`
        + `${can.map((c, i) => `<option value="${i}">${esc(c.label)}</option>`).join('')}</select>` : ''));
  }
  for (const key of ['trgo', 'msm', 'deadtime', 'moe', 'start']) {
    const d = paramDefs(pid).find(x => x.key === key);
    if (!d || !paramApplies(pid, d)) continue;
    const v = String(paramValue(pid, key));
    const ctl = d.options
      ? `<select data-tm-param="${key}" aria-label="${attr(d.name)}">${d.options.map(o => `<option${String(o.name) === v ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}</select>`
      : `<input type="number" data-tm-param="${key}" min="${d.min}" max="${d.max}" value="${attr(v)}" aria-label="${attr(d.name)}">`;
    h += row(d.name, ctl, key === 'deadtime' && t.deadtimeNs !== null ? `${tmNum(t.deadtimeNs)} ns` : '');
  }
  const warns = (E.resourceIssues || []).filter(r => r.kind === 'timer' && r.owners.includes(pid)).map(resIssueRow).join('');
  return `<table class="params tmtab"><thead><tr><th>${esc(pid)}${t.bits ? ` · ${t.bits.counter}-bit` : ''}</th><th>Value</th></tr></thead><tbody>${h}</tbody></table>${warns}`
    + `<button type="button" class="tmopen" data-tm-open="${attr(pid)}">Open ${esc(pid)} in Pinout &amp; Configuration</button>`;
}

// ---- 3. waveforms ----
function tmWaveHead(ov, win, tl) {
  if (!win.rated.length) return '<div class="tmwhead"><b>Waveforms</b> <span class="tmmeta">no timer has a known rate</span></div>';
  const ns = [1, 2, 3, 5, 10, 20, 50];
  const sum = tl && tl.irqSummary;
  const irqBadge = sum && (sum.ratedCount || sum.lostCount)
    ? `<span class="tm-irq-sum${sum.overloaded || sum.lostCount ? ' bad' : ''}" title="Sum of modelled IRQ handler loads across all enabled IRQ lanes">${[
      sum.ratedCount ? `IRQ CPU ${tmNum(sum.totalLoad * 100)}%` : '',
      sum.lostCount ? `${sum.lostCount} lost` : '',
    ].filter(Boolean).join(' · ')}</span>` : '';
  return `<div class="tmwhead"><b>Waveforms</b><label>Window <select data-tm-win="n">${ns.map(n => `<option${n === win.n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>`
    + `<label>× period of <select data-tm-win="pid">${win.rated.map(t => `<option${t.pid === win.pid ? ' selected' : ''}>${esc(t.pid)}</option>`).join('')}</select></label>`
    + `<span class="tmmeta">= ${tmTime(win.W)} · ▲ update event · dashed: slave trigger · shaded: counter stopped</span>`
    + irqBadge
    + `${plotNavHead(U.tmNav, t => t, 'Wheel or +/− zooms, drag or arrow keys pan, Esc clears the markers.')}</div>`;
}

// "high 12 µs": the level at x and how long it lasts; no length where the window cuts it.
function tmLevel(iv, x, W) {
  const i = iv.findIndex(([, b]) => b > x), hi = i >= 0 && iv[i][0] <= x;
  const [a, b] = hi ? iv[i] : [i > 0 ? iv[i - 1][1] : i < 0 && iv.length ? iv.at(-1)[1] : 0, i >= 0 ? iv[i][0] : W];
  return (hi ? 'high' : 'low') + (a > 0 && b < W ? ' ' + tmTime(b - a) : '');
}

// Draws nav.view = [v0, v1] of the simulated [0, tl.W]; every time drawn inside the view goes to
// nav.edges, the edges a marker snaps to, and nav.lanes holds what each lane reads at the cursor.
function tmWaves(tl, width, nav) {
  const LX = 136, R = 12, PW = width - LX - R, RH = 26, AMP = 13, W = tl.W, [v0, v1] = nav.view, edges = [], lanes = [];
  const X0 = t => +(LX + (Math.min(Math.max(t, v0), v1) - v0) / (v1 - v0) * PW).toFixed(2);
  const X = t => { if (t > v0 && t < v1) edges.push(t); return X0(t); };
  const inV = t => t >= v0 && t <= v1, over = ([a, b]) => b > v0 && a < v1;
  const tooDense = n => n > PW / 3;
  let y = 6, body = '';
  const band = (yy, msg) => `<rect class="tw-dense" x="${LX}" y="${yy}" width="${PW}" height="${AMP}"/>`
    + `<text class="tw-s" x="${LX + 6}" y="${yy + 10}">${esc(msg)}</text>`;
  const wave = (iv, yy) => {
    const yh = yy, yl = yy + AMP;
    let d = iv.length && iv[0][0] <= v0 ? `M${LX} ${yh}` : `M${LX} ${yl}`;
    for (const [a, b] of iv) {
      if (a > v0) d += ` H${X(a)} V${yh}`;
      d += ` H${X(b)}`;
      if (b < v1) d += ` V${yl}`;
    }
    return `${d} H${LX + PW}`;
  };
  for (const t of tl.timers) {
    const s = t.sim, top = y;
    body += `<text class="tw-t" x="6" y="${y + 12}">${esc(t.pid)}</text>`
      + `<text class="tw-s" x="6" y="${y + 23}">${esc(t.f.hz ? tmHz(t.f.hz) : '—')}</text>`;
    if (!t.f.hz || s.dense) { body += `<text class="tw-s" x="${LX}" y="${y + 12}">${esc(s.note || 'rate unknown')}</text>`; y += RH; continue; }
    if (s.note) body += `<text class="tw-s" x="${LX + PW}" y="${y + 9}" text-anchor="end">${esc(s.note)}</text>`;
    // update events, and TRGO when it is not just the update pulse
    lanes.push({ y: y + 11, at: x => `CNT ${s.cntAt(x)}` });
    const ups = s.updates.filter(inV);
    body += tooDense(ups.length) ? band(y + 10, `${ups.length} update events`)
      : ups.map(u => `<path class="tw-uev" d="M${X(u)} ${y + 12} l-4 7 h8 z"/>`).join('');
    body += `<text class="tw-s" x="${LX - 6}" y="${y + 19}" text-anchor="end">UEV${t.trgo === 'Update' ? ' = TRGO' : ''}</text>`;
    y += RH;
    if (t.trgo && !['Reset', 'Update'].includes(t.trgo)) {
      const hi = s.trgo.high.filter(over);
      lanes.push({ y: y + 11, at: x => tmLevel(s.trgo.high, x, W) });
      body += `<text class="tw-s" x="${LX - 6}" y="${y + 11}" text-anchor="end">TRGO ${esc(t.trgo)}</text>`
        + (tooDense(hi.length) ? band(y, `${hi.length} pulses`) : `<path class="tw-sig t" d="${wave(hi, y)}"/>`);
      y += RH;
    }
    for (const c of s.channels) {
      for (const o of c.outs) {
        const hi = o.high.filter(over);
        if (o.on) lanes.push({ y: y + 11, at: x => tmLevel(o.high, x, W) });
        body += `<text class="tw-l" x="${LX - 6}" y="${y + 11}" text-anchor="end">${esc(o.sig)}${o.sig.endsWith('N') ? '' : ` ${tmNum(c.duty)}%`}</text>`;
        if (!o.on) body += `<line class="tw-off" x1="${LX}" x2="${LX + PW}" y1="${y + AMP}" y2="${y + AMP}"/><text class="tw-s" x="${LX + 6}" y="${y + 9}">output disabled (CC${c.n}${o.sig.endsWith('N') ? 'N' : ''}E)</text>`;
        else body += tooDense(hi.length) ? band(y, `${hi.length} pulses, narrow the window`) : `<path class="tw-sig${o.sig.endsWith('N') ? ' n' : ''}" d="${wave(hi, y)}"/>`;
        y += RH;
      }
    }
    for (const ic of t.icChannels || []) {
      const desc = `input capture (${ic.polarity}, ${ic.prescaler}${ic.filter ? `, filter ${ic.filter}` : ''})`;
      body += `<text class="tw-l" x="${LX - 6}" y="${y + 11}" text-anchor="end">CH${ic.n} IC</text>`
        + `<line class="tw-off" x1="${LX}" x2="${LX + PW}" y1="${y + AMP}" y2="${y + AMP}"/>`
        + `<text class="tw-s" x="${LX + 6}" y="${y + 9}">${esc(desc)}</text>`;
      y += RH;
    }
    if (t.encoder) {
      const desc = `encoder interface (${t.encoderMode || t.encoder})`;
      body += `<text class="tw-l" x="${LX - 6}" y="${y + 11}" text-anchor="end">ENC</text>`
        + `<line class="tw-off" x1="${LX}" x2="${LX + PW}" y1="${y + AMP}" y2="${y + AMP}"/>`
        + `<text class="tw-s" x="${LX + 6}" y="${y + 9}">${esc(desc)}</text>`;
      y += RH;
    }
    // the slave's reaction (and One-Pulse Mode stop): shaded where the counter stands still
    if (t.smode || t.opm) {
      let prev = 0;
      const stop = [];
      for (const [a, b] of s.segs) { if (a > prev) stop.push([prev, a]); prev = b; }
      if (prev < W) stop.push([prev, W]);
      const trig = t.smode ? s.segs.map(g => g[0]).filter(a => a > 0 && inV(a)) : [];
      const stopTip = t.opm ? 'One-Pulse Mode: counter stops at the first update event' : 'Counter stopped';
      body = stop.filter(over).map(([a, b]) => `<rect class="tw-stop" x="${X(a)}" y="${top}" width="${X(b) - X(a)}" height="${y - top - 4}"><title>${stopTip}</title></rect>`).join('') + body
        + (tooDense(trig.length) ? '' : trig.map(a => `<line class="tw-trig" x1="${X(a)}" x2="${X(a)}" y1="${top}" y2="${y - 4}"/>`).join(''));
    }
    y = Math.max(y, top + 34);                   // room for the name and rate labels
    body += `<line class="tw-axis" x1="0" x2="${width}" y1="${y - 2}" y2="${y - 2}"/>`;
  }
  // ADC lanes: light = sampling, dark = conversion, ▼ trigger, red ✕ a trigger it is too busy for;
  // the injected group in amber on the same row, a regular conversion it resets in grey
  for (const a of tl.adcs || []) {
    const h = a.jtrigger ? 44 : 34, all = [...a.convs, ...a.jconvs].filter(c => over([c[0], c[2]]));
    body += `<text class="tw-t" x="6" y="${y + 12}">${esc(a.pid)}</text>`
      + `<text class="tw-s" x="6" y="${y + 23}">${esc(tmCut(`← ${a.trigger}`, 22))}</text>`
      + (a.jtrigger ? `<text class="tw-s" x="6" y="${y + 34}">${esc(tmCut(`J ← ${a.jtrigger}`, 22))}</text>` : '');
    if (a.note) body += `<text class="tw-s" x="${LX}" y="${y + 12}">${esc(a.note)}</text>`;
    else if (tooDense(all.length)) body += band(y + 8, `${all.length} conversions, narrow the window`);
    else {
      const yy = y + 8;
      let labels = '';
      lanes.push({ y: yy + 11, at: x => {
        const j = a.jconvs.find(c => c[0] <= x && x < c[2]), c = j || a.convs.find(c => c[0] <= x && x < c[2]);
        return c ? `${j ? 'injected ' : ''}${c[3]} ${c[4] ? 'reset by injected' : x < c[1] ? 'sampling' : 'converting'}` : 'idle';
      } });
      for (const c of all) {
        const [s, b, d, sig, cut] = c, k = cut ? ' cut' : a.jconvs.includes(c) ? ' j' : '', w = X(d) - X(s);
        const what = `${k === ' j' ? 'injected ' : ''}${sig}`;
        body += `<rect class="tw-as${k}" x="${X(s)}" y="${yy}" width="${Math.max(X(b) - X(s), 0.5)}" height="${AMP}"><title>${esc(`${what}: sampling ${tmTime(b - s)}${cut ? ', reset by an injected trigger' : ''}`)}</title></rect>`
          + (d > b ? `<rect class="tw-ac${k}" x="${X(b)}" y="${yy}" width="${Math.max(X(d) - X(b), 0.5)}" height="${AMP}"><title>${esc(`${what}: ${cut ? 'conversion reset by an injected trigger after' : 'conversion'} ${tmTime(d - b)}`)}</title></rect>` : '');
        if (w > sig.length * 6 + 4) labels += `<text class="tw-s" x="${X(s) + 2}" y="${yy + 10}">${esc(sig)}</text>`;
      }
      const lost = (list, g) => list.filter(inV).map(e => `<path class="tw-miss" d="M${X(e) - 3} ${yy - 7} l6 6 m0 -6 l-6 6"><title>${g}trigger at ${esc(tmTime(e))} arrives during a${g ? 'n injected sequence' : ' conversion'}, drawn as lost</title></path>`).join('');
      body += labels + a.triggers.filter(inV).map(e => `<path class="tw-uev" d="M${X(e)} ${yy - 1} l-4 -6 h8 z"/>`).join('')
        + a.jtriggers.filter(inV).map(e => `<path class="tw-uev j" d="M${X(e)} ${yy - 1} l-4 -6 h8 z"><title>injected trigger at ${esc(tmTime(e))}</title></path>`).join('')
        + lost(a.missed, '') + lost(a.jmissed, 'injected ');
      const tags = [a.dual && a.dual.toLowerCase(), a.pairHz && `pair ${tmHz(a.pairHz)}`, a.cont && 'continuous', a.disc, a.jdisc].filter(Boolean);
      if (tags.length) body += `<text class="tw-s" x="${LX + PW}" y="${y + 6}" text-anchor="end">${esc(tags.join(' · '))}</text>`;
    }
    y += h;
    body += `<line class="tw-axis" x1="0" x2="${width}" y1="${y - 2}" y2="${y - 2}"/>`;
  }
  // DAC lanes: ▼ per trigger; a triangle wave as the counter added to DHR (0 at the bottom)
  for (const a of tl.dacs || []) {
    const yy = y + 8, yl = yy + AMP;
    body += `<text class="tw-t" x="6" y="${y + 12}">${esc(a.pid)}</text>`
      + `<text class="tw-s" x="6" y="${y + 23}">${esc(tmCut(`← ${a.trigger}`, 22))}</text>`;
    if (a.note) body += `<text class="tw-s" x="${LX}" y="${y + 12}">${esc(a.note)}</text>`;
    else if (a.steps.length) {
      // past one step per pixel only the turning points matter, joined by straight lines
      const i0 = a.steps.findIndex(([t]) => t > v0), seen = i0 < 0 ? [] : a.steps.slice(i0).filter(([t]) => t <= v1);
      const from = i0 < 0 ? a.steps.at(-1)[1] : i0 ? a.steps[i0 - 1][1] : 0;
      const dense = seen.length > PW / 3;
      const pts = dense ? seen.filter(([, v]) => v === 0 || v === a.amp) : seen;
      const Y = v => +(yl - v / a.amp * AMP).toFixed(2);
      lanes.push({ y: yy + 11, at: x => { const k = a.steps.findIndex(([t]) => t > x); return `counter ${k < 0 ? a.steps.at(-1)[1] : k ? a.steps[k - 1][1] : 0}`; } });
      let d = `M${LX} ${Y(from)}`;
      for (const [t, v] of pts) d += dense ? ` L${X(t)} ${Y(v)}` : ` H${X(t)} V${Y(v)}`;
      body += `<path class="tw-sig t" d="${d} H${LX + PW}"><title>${esc(`DHR + triangle counter 0…${a.amp}, one step per trigger`)}</title></path>`;
    } else if (tooDense(a.triggers.filter(inV).length)) body += band(yy, `${a.triggers.filter(inV).length} triggers, narrow the window`);
    else body += a.triggers.filter(inV).map(e => `<path class="tw-uev" d="M${X(e)} ${yy - 1} l-4 -6 h8 z"/>`).join('')
      + `<text class="tw-s" x="${LX + 6}" y="${yy + 10}">${esc(a.wave === 'Noise' ? 'DHR + a new LFSR value on each trigger (values not drawn)' : 'DHR → output on each trigger')}</text>`;
    if (!a.note) body += `<text class="tw-s" x="${LX + PW}" y="${y + 6}" text-anchor="end">${esc(a.waveHz
      ? `triangle 0…${a.amp} · ${tmHz(a.waveHz)}` : `${a.wave === 'None' ? 'no wave' : a.wave.toLowerCase()} · ${tmHz(a.hz)} updates`)}</text>`;
    y += 34;
    body += `<line class="tw-axis" x1="0" x2="${width}" y1="${y - 2}" y2="${y - 2}"/>`;
  }
  // DMA lanes: a tick per transfer, HT/TC marks, shading where a Normal-mode channel has stopped
  for (const a of tl.dmas || []) {
    const yy = y + 8, yl = yy + AMP;
    body += `<text class="tw-t" x="6" y="${y + 12}">${esc(`${a.request} DMA`)}</text>`
      + `<text class="tw-s" x="6" y="${y + 23}">${esc(`→ ${tmDmaCh(a.channel)}`)}</text>`;
    if (a.note) body += `<text class="tw-s" x="${LX}" y="${y + 12}">${esc(a.note)}</text>`;
    else {
      if (a.stop !== null && a.stop < v1) body += `<rect class="tw-stop" x="${X(a.stop)}" y="${yy - 2}" width="${LX + PW - X(a.stop)}" height="${AMP + 4}"><title>${esc(`Normal mode: the channel stops after ${a.n} transfers; ${a.after} later ${a.src} event${a.after === 1 ? ' is' : 's are'} not moved in this window until the application re-arms it`)}</title></rect>`;
      const xf = a.xfers.filter(inV);
      // CNTR counts down from Buffer length; circular reloads it, normal stops at 0
      lanes.push({ y: yy + 11, at: x => { const n = a.xfers.filter(t => t <= x).length;
        return `${n} moved` + (a.n ? ` · CNTR ${a.circ ? a.n - n % a.n : Math.max(a.n - n, 0)}` : ''); } });
      body += tooDense(xf.length) ? band(yy, `${xf.length} transfers, narrow the window`)
        : `<path class="tw-sig t" d="${xf.map(t => `M${X(t)} ${yl} v-5`).join(' ')}"/>`;
      const mark = (ts, cls, lbl) => ts.filter(inV).map(t => `<path class="${cls}" d="M${X(t)} ${yl} V${yy - 2}"><title>${esc(`${lbl} at ${tmTime(t)}`)}</title></path>`
        + `<text class="tw-s" x="${X(t) + 2}" y="${yl - 1}">${lbl}</text>`).join('');
      if (!tooDense(a.tc.filter(inV).length * 8)) body += mark(a.ht, 'tw-ht', 'HT') + mark(a.tc, 'tw-tc', 'TC');
      const tags = [a.rate && `transfers ${tmHz(a.rate)}`, a.rate && a.bytes && tmHz(a.rate * a.bytes).replace('Hz', 'B/s'),
        a.n && a.rate ? `TC every ${tmTime(a.n / a.rate)} · half-buffer ${tmTime(Math.floor(a.n / 2) / a.rate)}` : !a.n && 'set Buffer length for HT/TC',
        a.circ ? 'circular' : 'normal'].filter(Boolean);
      body += `<text class="tw-s" x="${LX + PW}" y="${y + 6}" text-anchor="end">${esc(tags.join(' · '))}</text>`;
    }
    y += 34;
    body += `<line class="tw-axis" x1="0" x2="${width}" y1="${y - 2}" y2="${y - 2}"/>`;
  }
  // IRQ lanes: a tick per request, a bar per handler run (ISR time from NVIC Settings), red ✕ a lost request
  for (const a of tl.irqs || []) {
    const yy = y + 8, yl = yy + AMP;
    body += `<text class="tw-t" x="6" y="${y + 12}">${esc(`${a.name} IRQ`)}</text>`
      + `<text class="tw-s" x="6" y="${y + 23}"><title>${esc(a.src.join(', '))}</title>${esc(tmCut(`← ${a.src.join(', ')}`, 22))}</text>`;
    const ev = a.events.filter(e => inV(e[0])), runs = a.runs.filter(over);
    if (a.note) body += `<text class="tw-s" x="${LX}" y="${y + 12}">${esc(a.note)}</text>`;
    else if (tooDense(ev.length)) body += band(yy, `${ev.length} interrupt requests, narrow the window`);
    else {
      lanes.push({ y: yy + 11, at: x => a.runs.some(([s, e]) => s <= x && x < e) ? `${a.handler || a.name} running` : 'idle' });
      body += runs.map(([s, e]) => `<rect class="tw-isr" x="${X(s)}" y="${yy}" width="${Math.max(X(e) - X(s), 0.5)}" height="${AMP}"><title>${esc(`${a.handler || a.name} ${tmTime(e - s)}`)}</title></rect>`).join('')
        + ev.map(([t, s]) => `<path class="tw-sig t" d="M${X(t)} ${yl} v-5"><title>${esc(`${s} at ${tmTime(t)}`)}</title></path>`).join('')
        + a.lost.filter(e => inV(e[0])).map(([t, s]) => `<path class="tw-miss" d="M${X(t) - 3} ${yy - 7} l6 6 m0 -6 l-6 6"><title>${esc(`${s} at ${tmTime(t)}: its flag is still pending, so this request is lost`)}</title></path>`).join('');
    }
    const tags = a.isr ? [`ISR ${tmTime(a.isr)}`, `load ${tmNum(a.load * 100)}%`, a.lost.length && `${a.lost.length} lost`].filter(Boolean)
      : ['set the ISR time in NVIC Settings'];
    body += `<text class="tw-s${a.lost.length || a.load >= 1 ? ' bad' : ''}" x="${LX + PW}" y="${y + 6}" text-anchor="end">${esc(tags.join(' · '))}</text>`;
    y += 34;
    body += `<line class="tw-axis" x1="0" x2="${width}" y1="${y - 2}" y2="${y - 2}"/>`;
  }
  // time axis: a 1-2-5 step over the view
  const raw = (v1 - v0) / 8, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(m => m * mag).find(v => v >= raw);
  let axis = '';
  for (let k = Math.ceil(v0 / step - 1e-9); k * step <= v1 * (1 + 1e-9); k++) {
    const t = k * step;
    axis += `<line class="tw-grid" x1="${X0(t)}" x2="${X0(t)}" y1="0" y2="${y}"/><text class="tw-s" x="${X0(t)}" y="${y + 12}" text-anchor="middle">${t ? tmTime(t) : '0'}</text>`;
  }
  nav.edges = edges; nav.lanes = lanes;
  const H = y + 18;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${H}" width="${width}" height="${H}" role="img" aria-label="Timer waveforms">${axis}${body}${plotMarks(nav, X0, y)}</svg>`;
}

// ---- interaction, bound once by delegation like the clock tab ----
{
  const el = document.getElementById('timers');
  plotNav({ el, box: '.tmplot', LX: 136, R: 12, st: () => U.tmNav?.tl ? U.tmNav : null, end: () => U.tmNav.W, min: () => U.tmNav.W / 1e4,
    fit: () => [0, U.tmNav.W], draw: tmDraw, sec: t => t, read: t => tmTime(Math.max(t, 0)),
    vals: t => (U.tmNav.lanes || []).map(l => ({ y: l.y, text: l.at(t) })) });
  const pick = g => { U.tmSel = g.dataset.tmPid; renderTimers(); };
  const open = pid => { selectPeripheral(pid); document.querySelector('.tab[data-view="pinout"]').click(); };
  const target = () => { const tb = el.querySelector('.tmedit button[data-tt="hz"]'); if (tb) openTarget(tb, renderTimers); };
  const unlink = i => {
    const l = timerOverview().links[Number(i)];
    try { timerUnlink(l); toast(`Removed ${l.from} → ${l.to}. Ctrl+Z brings it back`); } catch (err) { toast(err.message); }
    renderAll();
  };
  const toggle = (pid, k) => {
    try { setParam(pid, k, paramValue(pid, k) === 'Yes' ? 'No' : 'Yes'); } catch (err) { toast(err.message); }
    renderAll();
  };
  el.addEventListener('click', e => {
    const lk = e.target.closest('[data-tm-link]') || e.target.closest('[data-tm-unlink]');
    if (lk) { unlink(lk.dataset.tmLink ?? lk.dataset.tmUnlink); return; }
    if (e.target.closest('[data-tm-startall]')) {
      try { timerStartAll(); toast('Every timer starts after init. Ctrl+Z undoes it'); } catch (err) { toast(err.message); }
      renderAll(); return;
    }
    const g = e.target.closest('[data-tm-pid]');
    if (g) {
      pick(g);
      const tg = e.target.closest('[data-tm-tog]');
      if (tg) toggle(g.dataset.tmPid, tg.dataset.tmTog);
      else if (e.target.closest('.tm-rate')) target(); else if (e.target.closest('.tm-pins')) open(g.dataset.tmPid);
      return;
    }
    const tb = e.target.closest('button[data-tt]');
    if (tb) { openTarget(tb, renderTimers); return; }
    const op = e.target.closest('[data-tm-open]');
    if (op) open(op.dataset.tmOpen);
  });
  el.addEventListener('keydown', e => {
    const lk = e.target.closest('[data-tm-link]'), g = e.target.closest('[data-tm-pid]'), op = e.target.closest('g[data-tm-open]');
    // S / M on a focused card switch its "Start after init" / MOE, the run line's words
    const k = g && !e.ctrlKey && !e.metaKey && !e.altKey && { s: 'start', m: 'moe' }[e.key.toLowerCase()];
    if (k && g.querySelector(`[data-tm-tog="${k}"]`)) {
      e.preventDefault();
      const pid = g.dataset.tmPid;
      U.tmSel = pid;
      toggle(pid, k);
      const back = el.querySelector(`[data-tm-pid="${CSS.escape(pid)}"]`);
      if (back) back.focus();
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (lk) { e.preventDefault(); unlink(lk.dataset.tmLink); } else if (g) { e.preventDefault(); pick(g); } else if (op) { e.preventDefault(); open(op.dataset.tmOpen); }
  });
  el.addEventListener('change', e => {
    const p = e.target.closest('[data-tm-param]'), w = e.target.closest('[data-tm-win]');
    if (w) {
      const cur = tmWindow(timerOverview());
      U.tmWin = { pid: cur.pid, n: cur.n, [w.dataset.tmWin]: w.dataset.tmWin === 'n' ? Number(w.value) : w.value };
      renderTimers(); return;
    }
    const v = e.target.value;
    try {
      if (e.target.matches('[data-tm-add]')) {
        // a fresh timer counts at PSC 0 / ARR max, a rate nobody wants: ask for one straight away
        timerEnable(v); U.tmSel = v; renderAll(); target(); return;
      }
      if (e.target.matches('[data-tm-trig]')) timerSetTrigger(U.tmSel, v);
      else if (e.target.matches('[data-tm-drive]')) timerDrive(U.tmSel, tmDriveOpts(timerOverview(), U.tmSel)[Number(v)]);
      else if (p) setParam(U.tmSel, p.dataset.tmParam, p.type === 'number' ? Number(p.value) : p.value);
      else return;
    } catch (err) { toast(err.message); }
    renderAll();
  });
}
