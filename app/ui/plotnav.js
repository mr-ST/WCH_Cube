// ---------- plot navigation shared by the PIOC and Timers waveforms ----
// Wheel, + / − and the zoom buttons zoom; drag and ← / → pan; Home and Fit show it all;
// Esc clears the markers. A click sets marker A and Shift+click marker B, each snapped to
// the nearest drawn edge within PN_SNAP px; the head shows A, B, Δt and 1/Δt.
// The tab keeps the state { view: [a, b], a, b, edges } in its own time unit and draws
// plotMarks() into its SVG. Handlers are bound once by delegation on o.el.
// o: { el, box: the focusable plot box selector, LX, R: the plot margins in px, st() → the state or
//   null, end() → the longest view, min() → the shortest, fit() → [a, b], draw(), sec: unit → s,
//   step: round marker times to whole units, read(t) → the cursor text, mark(): after a marker moves,
//   vals(t) → [{ y, text }]: optional values written beside the cursor line, one per lane }
const PN_SNAP = 6;

const plotNavHead = (st, sec, hint) => '<button type="button" data-plot-z="in" aria-label="Zoom in">+</button>'
  + '<button type="button" data-plot-z="out" aria-label="Zoom out">−</button><button type="button" data-plot-z="fit">Fit</button>'
  + `<span class="plot-ab">${esc(plotAB(st, sec))}</span><span class="plot-read" aria-live="polite">${esc(hint)}</span>`;

function plotAB(st, sec) {
  const { a, b } = st || {};
  if (a == null && b == null) return 'Click sets marker A, Shift+click B.';
  const at = (k, t) => t == null ? `${k} —` : `${k} ${tmTime(sec(t))}`;
  if (a == null || b == null) return `${at('A', a)} · ${at('B', b)} · ${a == null ? 'click' : 'Shift+click'} sets the other`;
  const d = sec(Math.abs(b - a));
  return `${at('A', a)} · ${at('B', b)} · Δt ${tmTime(d)} · 1/Δt ${d ? tmHz(1 / d) : '—'}`;
}

// The A/B lines, their letters, the hidden cursor line from y = 0 to h and its values.
function plotMarks(st, X, h) {
  const [v0, v1] = st.view;
  const m = (t, k) => t != null && t >= v0 && t <= v1
    ? `<line class="plot-mk ${k}" x1="${X(t)}" x2="${X(t)}" y1="0" y2="${h}"/><text class="plot-mk-l ${k}" x="${X(t) + 3}" y="${h - 3}">${k.toUpperCase()}</text>` : '';
  return m(st.a, 'a') + m(st.b, 'b') + '<g class="plot-vals"></g>' + `<line class="plot-cur" x1="0" x2="0" y1="0" y2="${h}" visibility="hidden"/>`;
}

function plotNav(o) {
  const { el } = o, svgOf = t => t.closest && t.closest(`${o.box} svg`);
  // the SVG may be scaled to its box: k is screen px per drawn px
  const geom = svg => {
    const r = svg.getBoundingClientRect(), k = r.width / svg.viewBox.baseVal.width, PW = svg.viewBox.baseVal.width - o.LX - o.R;
    const [v0, v1] = o.st().view, x = cx => (cx - r.left) / k;
    return { PW, v0, v1, x, t: cx => v0 + (x(cx) - o.LX) / PW * (v1 - v0) };
  };
  const setView = (a, b) => {
    const end = o.end(), w = Math.min(Math.max(b - a, o.min()), end);
    a = Math.min(Math.max(a, 0), end - w);
    o.st().view = [a, a + w];
    o.draw();
  };
  const zoom = (k, at) => { const [a, b] = o.st().view; at ??= (a + b) / 2; setView(at - (at - a) * k, at + (b - at) * k); };
  const pan = f => { const [a, b] = o.st().view; setView(a + (b - a) * f, b + (b - a) * f); };
  const marked = () => {
    o.draw();
    const ab = el.querySelector('.plot-ab');
    if (ab) ab.textContent = plotAB(o.st(), o.sec);
    o.mark?.();
  };
  const snap = (g, cx) => {
    const t = g.t(cx), tol = PN_SNAP / g.PW * (g.v1 - g.v0);
    let best = null;
    for (const e of o.st().edges || []) if (Math.abs(e - t) <= tol && (best === null || Math.abs(e - t) < Math.abs(best - t))) best = e;
    const v = best ?? t;
    return o.step ? Math.round(v) : v;
  };
  let drag = null;
  el.addEventListener('click', e => {
    const z = e.target.closest('[data-plot-z]');
    if (!z || !o.st()) return;
    if (z.dataset.plotZ === 'fit') setView(...o.fit()); else zoom(z.dataset.plotZ === 'in' ? 0.5 : 2);
  });
  el.addEventListener('wheel', e => {
    const svg = svgOf(e.target);
    if (!svg || !o.st()) return;
    e.preventDefault();
    zoom(e.deltaY < 0 ? 0.8 : 1.25, geom(svg).t(e.clientX));
  }, { passive: false });
  el.addEventListener('keydown', e => {
    if (!e.target.matches(o.box) || !o.st()) return;
    const k = { ArrowLeft: () => pan(-0.2), ArrowRight: () => pan(0.2), '+': () => zoom(0.5), '=': () => zoom(0.5), '-': () => zoom(2),
      Home: () => setView(...o.fit()), Escape: () => { o.st().a = o.st().b = null; marked(); } }[e.key];
    if (k) { e.preventDefault(); k(); }
  });
  el.addEventListener('mousedown', e => {
    const svg = svgOf(e.target);
    if (svg && o.st() && e.button === 0) { drag = { x: e.clientX, view: o.st().view, g: geom(svg), shift: e.shiftKey }; e.preventDefault(); }
  });
  window.addEventListener('mousemove', e => {
    if (drag) {
      const { g } = drag, dt = (g.x(drag.x) - g.x(e.clientX)) / g.PW * (g.v1 - g.v0);
      if (Math.abs(drag.x - e.clientX) > 3) { drag.moved = true; setView(drag.view[0] + dt, drag.view[1] + dt); }
      return;
    }
    const svg = e.target.closest && e.target.closest(`#${el.id} ${o.box} svg`), cur = el.querySelector('.plot-cur');
    const vals = el.querySelector('.plot-vals');
    if (!svg || !cur || !o.st()) { if (cur) cur.setAttribute('visibility', 'hidden'); if (vals) vals.innerHTML = ''; return; }
    const g = geom(svg), x = g.x(e.clientX), t = g.t(e.clientX), st = o.st(), on = x >= o.LX;
    cur.setAttribute('x1', x); cur.setAttribute('x2', x); cur.setAttribute('visibility', on ? 'visible' : 'hidden');
    if (vals && o.vals) {
      // right of the line, or left of it near the right edge
      const left = x > svg.viewBox.baseVal.width - o.R - 130, tx = left ? x - 4 : x + 4;
      vals.innerHTML = on ? o.vals(t).map(v => `<text class="plot-val" x="${tx}" y="${v.y}"${left ? ' text-anchor="end"' : ''}>${esc(v.text)}</text>`).join('') : '';
    }
    const rd = el.querySelector('.plot-read');
    if (rd) rd.textContent = o.read(t) + (st.a != null ? ` · Δ A ${tmTime(o.sec(Math.abs(t - st.a)))}` : '');
  });
  window.addEventListener('mouseup', e => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.moved || !o.st()) return;
    const t = snap(d.g, e.clientX);
    if (t < 0 || t > o.end()) return;
    o.st()[d.shift || e.shiftKey ? 'b' : 'a'] = t;
    marked();
  });
}
