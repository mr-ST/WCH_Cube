// ---------- PIOC tab (drawing only; the benches are app/engine/piocbench.js) ----
// One of the shipped PIOC examples (CH32H417 or CH32X035) runs on the emulator at the PIOC clock from
// Clock Configuration. The plot zooms (wheel, +/-), pans (drag, arrows) and measures
// under the cursor; a click drops a marker, re-runs the bench up to that clock and
// shows the PIOC program and registers there. The tab exists while PIOC is enabled.
// Fit recomputes the example's host constants for the PIOC clock from the targets.
// The program is assembled from the example's .ASM (the same words as its .BIN); Source
// edits it, with line numbers and highlighting, and a failed assembly lists its errors while the last good program runs.
// The example, its inputs and a clean source edit are kept in S (piocbench.js setters), so
// they undo and are saved in the .wchproj. "In generated code" says whether
// WCHCube_PIOC_Init loads the example's program; any of those choices ticks it.
const PIO = { LX: 118, R: 12, ROW: 30, MARK: 18 };

function pioBench() {
  U.pio ??= { view: null, mark: null };
  const l = piocBenches();
  return l.find(b => b.id === S.pioc.bench) || l[0];
}

// The last run, redone only when the bench, its inputs, the program or the clock change.
function pioResult(b, hz) {
  const raw = S.pioc.raw[b.id] || {}, key = JSON.stringify([b.id, raw, hz]);
  let prog;
  try { prog = piocProgram(b); } catch (err) { U.pio.res = null; U.pio.err = err.message; return null; }
  if (U.pio.key !== key || U.pio.prog !== prog) {
    U.pio.key = key; U.pio.prog = prog; U.pio.view = null; U.pio.mark = null; U.pio.at = null;
    try { U.pio.res = piocBenchRun(b, prog.words, raw, hz); U.pio.err = null; } catch (err) { U.pio.res = null; U.pio.err = err.message; }
  }
  return U.pio.res;
}

const PIO_DIR = /^(ORG|EQU|INCLUDE|END|DW)$/i;

// The source as HTML for the layer under the transparent textarea: a label, then the
// mnemonic or directive (in `NAME EQU x` the name is the label), numbers, the comment.
function pioHl(text) {
  return text.split('\n').map(line => {
    const c = line.indexOf(';'), code = c < 0 ? line : line.slice(0, c), equ = /^\s*[a-z_]\w*\s+EQU\b/i.test(code);
    let out = '', at = 0, op = false;
    for (const m of code.matchAll(/([a-z_]\w*)(:?)|0x[\da-f]+|0b[01]+|\d+/gi)) {
      const cls = !m[1] ? 'n' : m[2] && !op ? 'l' : op ? (PIO_DIR.test(m[1]) ? 'd' : '')
        : (op = true, equ ? 'l' : PIO_DIR.test(m[1]) ? 'd' : 'k');
      out += esc(code.slice(at, m.index)) + (cls ? `<span class="${cls}">${esc(m[0])}</span>` : esc(m[0]));
      at = m.index + m[0].length;
    }
    return out + esc(code.slice(at)) + (c < 0 ? '' : `<span class="c">${esc(line.slice(c))}</span>`);
  }).join('\n') + '\n\n';   // spare lines so the layer can scroll as far as the textarea
}

const pioLineNos = text => Array.from({ length: text.split('\n').length }, (_, i) => i + 1).join('\n') + '\n\n';

function pioSource(b) {
  const path = piocSourcePath(b), name = path.split('/').pop();
  const errs = U.pio.asmErr?.path === path ? U.pio.asmErr.errors : [];
  const text = (U.pio.draft?.[path] ?? S.pioc.src[path] ?? piocFile(path) ?? '').replace(/\r\n?/g, '\n');
  return `<details class="pio-src"${U.pio.srcOpen ? ' open' : ''}><summary>Source ${esc(name)}${S.pioc.src[path] != null ? ' (edited)' : ''}</summary>`
    + `<div class="pio-ed"><pre class="pio-ln" aria-hidden="true">${pioLineNos(text)}</pre><div class="pio-edw"><pre class="pio-hl" aria-hidden="true">${pioHl(text)}</pre>`
    + `<textarea data-pio-src spellcheck="false" rows="18" wrap="off" aria-label="${attr(name)}">${esc(text)}</textarea></div></div>`
    + '<div class="pio-src-bar"><button data-pio-build>Assemble and run</button><button data-pio-revert>Restore shipped source</button></div>'
    + (errs.length ? `<ul class="pio-err">${errs.map(e => `<li>${e.file ? esc(e.file) + ' line ' + e.line : `<button data-pio-line="${e.line}">line ${e.line}</button>`}: ${esc(e.msg)}</li>`).join('')}</ul>` : '')
    + '</details>';
}

function renderPioc() {
  const tab = document.querySelector('.tab[data-view="pioc"]');
  const on = !!piocBenches() && isEnabled('PIOC');
  tab.hidden = !on;
  if (!on && tab.classList.contains('active')) document.querySelector('.tab[data-view="pinout"]').click();
  const el = document.getElementById('pioc');
  if (!on || !el.offsetParent) return;
  const b = pioBench(), mhz = periphClockMhz('PIOC'), hz = mhz * 1e6;
  const res = hz > 0 ? pioResult(b, hz) : null, raw = S.pioc.raw[b.id] || {};
  const fitted = U.pio.fitted?.id === b.id && U.pio.fitted.hz === hz ? U.pio.fitted : null;
  const field = d => {
    const v = raw[d.key] ?? d.value, id = `pio-${b.id}-${d.key}`;
    const input = d.kind === 'choice'
      ? `<select id="${id}" data-pio-p="${d.key}">${d.choices.map(([k, l]) => `<option value="${attr(k)}"${String(k) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`
      : `<input id="${id}" data-pio-p="${d.key}" value="${attr(v)}" spellcheck="false">`;
    return `<label for="${id}">${esc(d.label)}</label>${input}`;
  };
  el.innerHTML = `<div class="pio-head"><label>Example <select data-pio-ex>${piocBenches().map(x => `<option value="${x.id}"${x === b ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>`
    + `<label class="pio-gen"><input type="checkbox" data-pio-gen${S.pioc.gen ? ' checked' : ''}> In generated code</label>`
    + `<span class="pio-gen-note">${S.pioc.gen ? `WCHCube_PIOC_Init loads ${esc(piocSourcePath(b).split('/').pop())}` : 'WCHCube_PIOC_Init loads no program'}</span>`
    + `<span>PIOC clock (HB) <b>${mhz ? tmHz(hz) : '—'}</b></span>`
    + (mhz === b.mhz ? '' : `<span class="pio-warn">The example's host constants assume ${b.mhz} MHz${b.fit ? ': fit them below, or' : '.'} <button data-pio-hb>Set HB to ${b.mhz} MHz</button></span>`)
    + '</div>'
    + `<div class="pio-body"><div class="pio-side"><div class="pio-params">${b.params.map(field).join('')}</div>`
    + (b.fit && hz > 0 ? (b.targets.length ? `<div class="pio-params">${b.targets.map(field).join('')}</div>` : '') + `<button data-pio-fit>Fit host constants to ${tmHz(hz)}</button>` : '')
    + (fitted ? pioFitted(fitted) : '')
    + (U.pio.err ? `<p class="pio-err">${esc(U.pio.err)}</p>` : '')
    + (res ? pioChecks(res) : '') + '</div>'
    + `<div class="tmwaves pio-main"><div class="tmwhead"><button data-pio-z="in" aria-label="Zoom in">+</button><button data-pio-z="out" aria-label="Zoom out">−</button><button data-pio-z="fit">Fit</button>`
    + '<span class="pio-read" aria-live="polite">Wheel or +/− zooms, drag or arrow keys pan, click sets a marker and shows the program there.</span></div>'
    + '<div class="pio-plot" tabindex="0" role="img" aria-label="PIOC pin waveforms"></div>'
    + '<div class="pio-asm"></div>' + pioSource(b) + '</div></div>';
  if (!res) return;
  U.pio.view ??= pioFit(res);
  pioPlot();
  pioAsm();
}

// The window that holds every edge and decoded mark, with a margin; the idle tail is cut.
function pioFit(res) {
  const last = Math.max(0, ...res.emu.trace.map(tr => tr.at(-1)?.[0] ?? 0), ...res.marks.map(m => m.t1));
  return [0, Math.min(res.end, Math.max(last * 1.08, 100))];
}

function pioFitted(f) {
  return `<table class="pio-checks"><caption>Host constants</caption><tr><th>Constant</th><th>Example (${pioBench().mhz} MHz)</th><th>For ${tmHz(f.hz)}</th></tr>`
    + f.rows.map(([n, a, b]) => `<tr><th scope="row">${esc(n)}</th><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join('') + '</table>';
}

function pioChecks(res) {
  return '<table class="pio-checks"><caption>Checks</caption>'
    + res.checks.map(c => `<tr class="${c.ok ? 'ok' : 'bad'}"><td>${c.ok ? '✓' : '✗'}</td><th scope="row">${esc(c.name)}</th><td>${esc(c.got)}</td></tr>`).join('')
    + '</table>'
    + (res.host.length ? `<div class="pio-host"><b>Host</b>${res.host.map(h => `<div>${esc(h)}</div>`).join('')}</div>` : '');
}

function pioPlot() {
  const plot = document.querySelector('#pioc .pio-plot'), res = U.pio.res;
  if (!plot || !res) return;
  const width = Math.max(520, plot.clientWidth), PW = width - PIO.LX - PIO.R, [v0, v1] = U.pio.view;
  const X = t => +(PIO.LX + (t - v0) / (v1 - v0) * PW).toFixed(2);
  let y = 8, body = '';
  for (const i of [0, 1]) {
    const tr = res.emu.trace[i], yh = y, yl = y + PIO.ROW - 12;
    body += `<text class="tw-l" x="6" y="${y + 12}">${esc(res.pins[i])}</text>`;
    const edges = tr.filter(([t]) => t > v0 && t <= v1);
    if (edges.length > PW / 2) {
      body += `<rect class="tw-dense" x="${PIO.LX}" y="${yh}" width="${PW}" height="${yl - yh}"/><text class="tw-s" x="${PIO.LX + 6}" y="${yh + 11}">${edges.length} edges, zoom in</text>`;
    } else {
      const lv = piocLevelAt(tr, v0);
      let d = `M${PIO.LX} ${lv ? yh : yl}`;
      for (const [t, l] of edges) d += ` H${X(t)} V${l ? yh : yl}`;
      body += `<path class="tw-sig" d="${d} H${PIO.LX + PW}"/>`;
    }
    y += PIO.ROW;
    for (const m of res.marks.filter(m => m.pin === i && m.t1 >= v0 && m.t0 <= v1)) {
      const a = X(Math.max(m.t0, v0)), w = X(Math.min(m.t1, v1)) - a;
      body += m.t0 === m.t1
        ? `<path class="pio-tick" d="M${a} ${y} v${PIO.MARK - 4}"/><text class="tw-s" x="${a + 3}" y="${y + 11}">${esc(m.text)}</text>`
        : `<rect class="pio-mark" x="${a}" y="${y}" width="${Math.max(w, 1)}" height="${PIO.MARK - 4}" rx="2"/>`
          + (w > m.text.length * 5.6 + 4 ? `<text class="tw-s" x="${a + w / 2}" y="${y + 10}" text-anchor="middle">${esc(m.text)}</text>` : '');
    }
    y += PIO.MARK + 4;
  }
  // time axis: a 1-2-5 step over the window
  const span = (v1 - v0) / res.hz, raw = span / 8, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(k => k * mag).find(v => v >= raw);
  let axis = '';
  for (let s = Math.ceil(v0 / res.hz / step) * step; s <= v1 / res.hz; s += step) {
    const x = X(s * res.hz);
    axis += `<line class="tw-grid" x1="${x}" x2="${x}" y1="0" y2="${y}"/><text class="tw-s" x="${x}" y="${y + 12}" text-anchor="middle">${s ? tmTime(s) : '0'}</text>`;
  }
  const mk = U.pio.mark;
  const marker = mk !== null && mk >= v0 && mk <= v1 ? `<line class="pio-marker" x1="${X(mk)}" x2="${X(mk)}" y1="0" y2="${y}"/>` : '';
  const H = y + 18;
  plot.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${H}" width="${width}" height="${H}">${axis}${body}${marker}`
    + `<line class="pio-cur" x1="0" x2="0" y1="0" y2="${y}" visibility="hidden"/></svg>`;
}

// The program and registers at the marker: the bench re-run up to that clock.
function pioAsm() {
  const box = document.querySelector('#pioc .pio-asm'), mk = U.pio.mark;
  if (!box) return;
  if (mk === null) { box.innerHTML = ''; return; }
  const b = pioBench();
  if (U.pio.at?.t !== mk) U.pio.at = { t: mk, r: piocBenchRun(b, U.pio.prog.words, S.pioc.raw[b.id] || {}, U.pio.res.hz, mk) };
  const e = U.pio.at.r.emu, pc = e.ipc ?? e.pc, s = e.sfr, R = PIOC_SFR, p = U.pio.prog, at = p.src[pc];
  const h = (v, n = 2) => v.toString(16).toUpperCase().padStart(n, '0');
  const lines = [];
  if (at && !at.file) {           // the source around the line that made the word at pc
    const rows = p.text.split(/\r?\n/), pcOf = [];
    p.src.forEach((x, a) => { if (!x.file) pcOf[x.line] = a; });
    for (let n = Math.max(1, at.line - 8); n <= Math.min(rows.length, at.line + 10); n++) {
      const a = pcOf[n];
      lines.push(`<div${n === at.line ? ' class="cur"' : ''}><span>${a === undefined ? '' : h(a, 3)}</span><span>${a === undefined ? '' : h(e.code[a], 4)}</span>${esc(rows[n - 1])}</div>`);
    }
  } else for (let a = Math.max(1, pc - 8); a <= Math.min(0x7FF, pc + 10); a++) {
    lines.push(`<div${a === pc ? ' class="cur"' : ''}><span>${h(a, 3)}</span><span>${h(e.code[a], 4)}</span>${esc(piocDisasm(e.code[a]))}</div>`);
  }
  const st = s[R.STATUS];
  const regs = [['PC', h(pc, 3)], ['A', h(e.a)], ['STATUS', `${h(st)} (Z${st >> 2 & 1} C${st & 1})`], ['PORT_DIR', h(s[R.PORT_DIR])],
    ['PORT_IO', h(e.rd(R.PORT_IO))], ['TMR0', `${h(s[R.TMR0_COUNT])} / ${h(s[R.TMR0_INIT])}`], ['TIMER_CTRL', h(s[R.TIMER_CTRL])],
    ['BIT_CYCLE', h(s[R.BIT_CYCLE])], ['SYS_CFG', h(s[R.SYS_CFG])], ['stack', String(e.stack.length)]];
  const data = Array.from({ length: 4 }, (_, r) => `<div><span>DATA_REG${r * 8}</span>${Array.from({ length: 8 }, (_, k) => h(s[R.DATA_REG0 + r * 8 + k])).join(' ')}</div>`).join('');
  box.innerHTML = `<div class="pio-asm-head">At the marker: ${tmTime(mk / U.pio.res.hz)} (clock ${mk})</div>`
    + `<div class="pio-asm-body"><div class="pio-code">${lines.join('')}</div>`
    + `<div class="pio-regs">${regs.map(([k, v]) => `<div><span>${k}</span>${v}</div>`).join('')}${data}</div></div>`;
}

// ---- interaction, bound once by delegation like the timers tab ----
{
  const el = document.getElementById('pioc');
  const res = () => U.pio && U.pio.res;
  const geom = svg => {
    const r = svg.getBoundingClientRect(), PW = r.width - PIO.LX - PIO.R, [v0, v1] = U.pio.view;
    return { r, PW, v0, v1, t: x => v0 + (x - r.left - PIO.LX) / PW * (v1 - v0) };
  };
  const setView = (a, b) => {
    const end = res().end, w = Math.min(Math.max(b - a, 20), end);
    a = Math.min(Math.max(a, 0), end - w);
    U.pio.view = [a, a + w];
    pioPlot();
  };
  const zoom = (k, at) => { const [a, b] = U.pio.view; at ??= (a + b) / 2; setView(at - (at - a) * k, at + (b - at) * k); };
  const pan = f => { const [a, b] = U.pio.view; setView(a + (b - a) * f, b + (b - a) * f); };
  // What the pins do under the cursor: level, its width, the period it belongs to.
  const readout = t => {
    const r = res(), hz = r.hz, parts = [`${tmTime(Math.max(t, 0) / hz)} (clock ${Math.round(t)})`];
    for (const i of [0, 1]) {
      const tr = r.emu.trace[i];
      let k = tr.findIndex(([c]) => c > t) - 1;
      if (k < -1) k = tr.length - 1;
      if (k < 0) continue;
      const nx = tr[k + 1], pv = tr[k - 1];
      parts.push(`IO${i} ${tr[k][1] ? 'high' : 'low'}${nx ? ' ' + tmTime((nx[0] - tr[k][0]) / hz) : ''}${nx && pv ? `, period ${tmTime((nx[0] - pv[0]) / hz)}` : ''}`);
    }
    if (U.pio.mark !== null) parts.push(`Δ marker ${tmTime(Math.abs(t - U.pio.mark) / hz)}`);
    el.querySelector('.pio-read').textContent = parts.join(' · ');
  };
  let drag = null;
  // the highlight and line-number layers follow the textarea's text and scroll
  const sync = ta => {
    const hl = el.querySelector('.pio-hl'), ln = el.querySelector('.pio-ln');
    hl.scrollTop = ln.scrollTop = ta.scrollTop;
    hl.scrollLeft = ta.scrollLeft;
  };
  el.addEventListener('input', e => {
    if (!e.target.matches('[data-pio-src]')) return;
    (U.pio.draft ??= {})[piocSourcePath(pioBench())] = e.target.value;
    el.querySelector('.pio-hl').innerHTML = pioHl(e.target.value);
    el.querySelector('.pio-ln').textContent = pioLineNos(e.target.value);
    sync(e.target);
  });
  el.addEventListener('scroll', e => { if (e.target.matches?.('[data-pio-src]')) sync(e.target); }, true);
  el.addEventListener('toggle', e => { if (e.target.matches('.pio-src')) U.pio.srcOpen = e.target.open; }, true);
  el.addEventListener('change', e => {
    const b = pioBench();
    if (e.target.matches('[data-pio-ex]')) setPiocBench(e.target.value);
    else if (e.target.matches('[data-pio-gen]')) setPiocGenerate(e.target.checked);
    else if (e.target.matches('[data-pio-p]')) {
      const k = e.target.dataset.pioP, v = e.target.value;
      // UART timing words belong to one baud: a new baud falls back to the example table.
      if (k === 'baud') { setPiocParams(b.id, { baud: v, tx: undefined, rx: undefined }); U.pio.fitted = null; }
      else setPiocParams(b.id, { [k]: v });
    }
    else return;
    renderAll();
  });
  el.addEventListener('click', e => {
    if (e.target.closest('[data-pio-hb]')) { clockSolve('HB', pioBench().mhz); return; }
    if (e.target.closest('[data-pio-build], [data-pio-revert]')) {
      const b = pioBench(), path = piocSourcePath(b);
      U.pio.asmErr = null;
      if (e.target.closest('[data-pio-revert]')) { delete U.pio.draft?.[path]; setPiocSource(path, null); }
      else {
        const text = el.querySelector('[data-pio-src]').value, r = piocAssemble(text, n => piocFile(path.replace(/[^/]+$/, n)));
        if (r.errors.length) { U.pio.asmErr = { path, errors: r.errors }; renderPioc(); return; }
        // the textarea reads line ends as \n, so the shipped source is compared the same way
        setPiocSource(path, text === piocFile(path).replace(/\r\n?/g, '\n') ? null : text);
        delete U.pio.draft?.[path];
      }
      renderAll();
      return;
    }
    const ln = e.target.closest('[data-pio-line]');
    if (ln) {
      const ta = el.querySelector('[data-pio-src]'), n = +ln.dataset.pioLine;
      const at = ta.value.split('\n').slice(0, n - 1).reduce((k, l) => k + l.length + 1, 0);
      ta.focus();
      const end = ta.value.indexOf('\n', at);
      ta.setSelectionRange(at, end < 0 ? ta.value.length : end);
      ta.scrollTop = (n - 4) * parseFloat(getComputedStyle(ta).lineHeight);
      return;
    }
    if (e.target.closest('[data-pio-fit]')) {
      const b = pioBench(), raw = S.pioc.raw[b.id] || {}, hz = periphClockMhz('PIOC') * 1e6;
      try {
        const f = b.fit(piocBenchParams(b, raw), piocBenchParams({ params: b.targets }, raw), hz, b);
        setPiocParams(b.id, f.set);
        U.pio.fitted = { id: b.id, hz, rows: f.rows };
      } catch (err) { U.pio.err = err.message; renderPioc(); return; }   // a bad target; the run is unchanged, so the message stays until an edit
      renderAll();
      return;
    }
    const z = e.target.closest('[data-pio-z]');
    if (!z || !res()) return;
    if (z.dataset.pioZ === 'fit') setView(...pioFit(res())); else zoom(z.dataset.pioZ === 'in' ? 0.5 : 2);
  });
  el.addEventListener('wheel', e => {
    const svg = e.target.closest('.pio-plot svg');
    if (!svg || !res()) return;
    e.preventDefault();
    zoom(e.deltaY < 0 ? 0.8 : 1.25, geom(svg).t(e.clientX));
  }, { passive: false });
  el.addEventListener('keydown', e => {
    if (!e.target.matches('.pio-plot') || !res()) return;
    const k = { ArrowLeft: () => pan(-0.2), ArrowRight: () => pan(0.2), '+': () => zoom(0.5), '=': () => zoom(0.5), '-': () => zoom(2), Home: () => setView(...pioFit(res())) }[e.key];
    if (k) { e.preventDefault(); k(); }
  });
  el.addEventListener('mousedown', e => {
    const svg = e.target.closest('.pio-plot svg');
    if (svg && res() && e.button === 0) { drag = { x: e.clientX, view: U.pio.view, g: geom(svg) }; e.preventDefault(); }
  });
  window.addEventListener('mousemove', e => {
    if (drag) {
      const { g } = drag, dt = (drag.x - e.clientX) / g.PW * (g.v1 - g.v0);
      if (Math.abs(drag.x - e.clientX) > 3) { drag.moved = true; setView(drag.view[0] + dt, drag.view[1] + dt); }
      return;
    }
    const svg = e.target.closest && e.target.closest('#pioc .pio-plot svg');
    const cur = el.querySelector('.pio-cur');
    if (!svg || !cur || !res()) { if (cur) cur.setAttribute('visibility', 'hidden'); return; }
    const x = e.clientX - svg.getBoundingClientRect().left;
    cur.setAttribute('x1', x); cur.setAttribute('x2', x); cur.setAttribute('visibility', x >= PIO.LX ? 'visible' : 'hidden');
    readout(geom(svg).t(e.clientX));
  });
  window.addEventListener('mouseup', e => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.moved) return;
    const t = Math.round(d.g.t(e.clientX));
    if (t < 0 || t > res().end) return;
    U.pio.mark = t;
    pioPlot();
    pioAsm();
  });
}
