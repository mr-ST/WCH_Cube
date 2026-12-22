// ---------- 4. chip render ----------------------------------------------------
const svg = document.getElementById('svg');
const PITCH = 22, PLEN = 40, MARGIN = 26;
let LABEL = 190;                 // room outside the chip for signal labels - grows with the longest label
let geom = null;
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = s => esc(s).replace(/"/g, '&quot;');

// ---- fitting text into an SVG box -------------------------------------------
// SVG text neither wraps nor ellipsises itself, so anything drawn inside a shape is
// measured once it is in the document and brought inside the box in three steps:
// shrink (never past MIN_FS - text too small to read is not an improvement on text
// that is abbreviated), then swap in the caller's short form, then truncate with an
// ellipsis. Every one of these elements carries the full string in a <title> or an
// aria-label, so shortening never loses information.
const MIN_FS = 7.5;
function fitSvgText(el, maxLen, alt) {
  if (!el || !(maxLen > 0) || typeof el.getComputedTextLength !== 'function') return;
  const len = () => { try { return el.getComputedTextLength(); } catch (e) { return 0; } };
  if (len() <= maxLen) return;
  // Read the COMPUTED size and write an inline style, never the font-size attribute: a
  // presentation attribute loses to any stylesheet rule, and `.pin text{font-size:9.5px}`
  // is exactly such a rule — it silently defeated the per-pin sizing that was here before.
  let fs = parseFloat(getComputedStyle(el).fontSize) || parseFloat(el.getAttribute('font-size')) || 10;
  while (fs > MIN_FS && len() > maxLen) { fs = Math.max(MIN_FS, fs - 0.25); el.style.fontSize = fs + 'px'; }
  if (len() <= maxLen) return;
  if (alt && alt !== el.textContent) { el.textContent = alt; if (len() <= maxLen) return; }
  let s = el.textContent;
  while (s.length > 1 && len() > maxLen) { s = s.slice(0, -1); el.textContent = s + '…'; }
}
/** Fit every `data-fitw` text in a freshly written SVG. */
function fitSvgTexts(root) {
  root.querySelectorAll('text[data-fitw]').forEach(t => fitSvgText(t, +t.dataset.fitw, t.dataset.alt));
}
// UI-only state. Never serialised into a .wchproj - the engine owns S, this is chrome.
const U = { onlyMod: false, focus: null, prevConflicts: new Set(), autoFit: true, lastBox: null, clockPending: false,
            cview: 'pinout', rot: 0, flip: false, hits: [], pick: -1, pinLocks: new Set(), pinProject: null };

// A guard against direct pinout edits, not a routing constraint on the engine.
function pinLocked(pin) { return U.pinLocks.has(canon(pin)); }

// userLabel() and pinModified() now live in app/engine/engine.js (AGENT-3's
// 01:00Z handoff). pinModified() there canonicalises the pin, so the second name
// of a shorted pair reports correctly too.
// how much horizontal room the longest label needs, so nothing is clipped at fit-zoom
function labelRoom() {
  if (!E) return 190;
  let n = 8;
  for (const grp of Object.values(pkgPins())) {
    const nm = grp[0], i = E.pins[nm], ul = userLabel(nm);
    n = Math.max(n, (i ? i.label.length : 0) + (i && ul ? 3 : 0) + (ul ? ul.length : 0));
  }
  return Math.max(120, Math.min(420, 34 + n * 6.6));
}

// Rotate and mirror the finished geometry, not the canvas. Every label, pin number
// and text anchor is chosen from the pin's `side`, so remapping the side is all it
// takes for the whole drawing to come out right way up - no counter-transforms.
function orient(L) {
  let { pins, body, W, H } = L;
  const turn = r => ({ x: H - r.y - r.h, y: r.x, w: r.h, h: r.w });   // 90 degrees clockwise
  for (let i = 0; i < (U.rot & 3); i++) {
    pins = pins.map(pin => Object.assign({}, pin, turn(pin), { side: (pin.side + 3) % 4 }));
    body = turn(body);
    const swap = W; W = H; H = swap;
  }
  if (U.flip) {
    const mirror = s => (s === 0 ? 2 : s === 2 ? 0 : s);
    pins = pins.map(pin => Object.assign({}, pin, { x: W - pin.x - pin.w, side: mirror(pin.side) }));
    body = Object.assign({}, body, { x: W - body.x - body.w });
  }
  return { pk: L.pk, pins, body, W, H };
}

function layout() {
  LABEL = labelRoom();
  const pk = PACKAGES[S.pkg] || { kind: 'quad', pins: Object.keys(pkgPins()).length };
  const n = pk.pins, pins = [];
  if (pk.kind === 'quad') {
    const ps = n / 4, B = ps * PITCH + 2 * MARGIN, x0 = LABEL + PLEN, y0 = LABEL + PLEN;
    for (let i = 0; i < n; i++) {
      const side = Math.floor(i / ps), k = i % ps;
      const p = { num: i + 1, side, w: side % 2 ? PITCH - 3 : PLEN, h: side % 2 ? PLEN : PITCH - 3 };
      if (side === 0) { p.x = x0 - PLEN; p.y = y0 + MARGIN + k * PITCH; }                                   // left, top->bottom
      if (side === 1) { p.x = x0 + MARGIN + k * PITCH; p.y = y0 + B; }                                      // bottom, left->right
      if (side === 2) { p.x = x0 + B; p.y = y0 + B - MARGIN - (k + 1) * PITCH; }                            // right, bottom->top
      if (side === 3) { p.x = x0 + B - MARGIN - (k + 1) * PITCH; p.y = y0 - PLEN; }                         // top, right->left
      pins.push(p);
    }
    return orient({ pk, pins, body: { x: x0, y: y0, w: B, h: B }, W: 2 * (LABEL + PLEN) + B, H: 2 * (LABEL + PLEN) + B });
  } else {
    const ps = n / 2, BW = 200, BH = ps * PITCH + 2 * MARGIN, x0 = LABEL + PLEN, y0 = 40;
    for (let i = 0; i < n; i++) {
      const side = i < ps ? 0 : 2, k = i % ps;
      const p = { num: i + 1, side, w: PLEN, h: PITCH - 3 };
      if (side === 0) { p.x = x0 - PLEN; p.y = y0 + MARGIN + k * PITCH; }
      else { p.x = x0 + BW; p.y = y0 + BH - MARGIN - (k + 1) * PITCH; }
      pins.push(p);
    }
    return orient({ pk, pins, body: { x: x0, y: y0, w: BW, h: BH }, W: 2 * (LABEL + PLEN) + BW, H: BH + 80 });
  }
}

// ---------- pin types ---------------------------------------------------------
/**
 * What each `pins.<NAME>.type` MEANS, in one sentence, for the hover card and the SVG's
 * own `<title>`.
 *
 * This is the one thing about a pin spelled in code rather than read from the MCU file,
 * and it is deliberate: these are the FORMAT.md definitions of the type vocabulary, not a
 * hardware fact about any part. A per-part table of what "ground" means would be six
 * copies of the same sentence, and the part-specific half of the answer - the voltage, the
 * domain, what to connect - is already in `pins.<NAME>.notes`, which IS data.
 *
 * Defined above `renderChip()` because `const` is not hoisted: the first version of this
 * sat beside the hover card, 200 lines below its only caller, and every pin label in the
 * app read "undefined".
 */
const PIN_KIND = {
  io: 'GPIO — assignable to a peripheral signal or driven directly',
  power: 'Supply pin — not a GPIO. See the Power setup',
  ground: 'Ground pin — not a GPIO',
  reset: 'Reset pin — held by the option bytes, not by GPIO_Init',
  boot: 'Boot strap — sampled at reset, not a GPIO',
  sys: 'Fixed-function system pin — not a GPIO',
  analog: 'Analog-only pin — not a GPIO',
  nc: 'Not connected',
};

function renderChip() {
  if (U.pinProject !== snapshots.project) {
    U.pinProject = snapshots.project;
    U.pinLocks.clear();
    U.focus = null;
    closePicker(); closeCtx();
  }
  geom = layout();
  // The hover card is positioned against the page, so a repaint under the cursor would
  // leave it pointing at a pin that has moved or gone. Cheaper and more honest to drop
  // it; the very next mouseover brings it back with the new geometry.
  hidePinHover();
  const names = pkgPins();
  const g = [];
  const epad = names[0];
  // pins that became conflicted since the last paint get a one-shot pulse
  const nowConf = new Set(Object.entries(E.pins).filter(([, v]) => v.state === 'conflict').map(([k]) => k));
  const fresh = new Set([...nowConf].filter(n => !U.prevConflicts.has(n)));
  U.prevConflicts = nowConf;
  g.push(`<g id="root" transform="translate(${S.panX},${S.panY}) scale(${S.zoom})">`);
  const b = geom.body;
  g.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="var(--chip)" rx="4"/>`);
  if (geom.pk.epad || epad) {
    const ex = b.x + b.w * .3, ey = b.y + b.h * .3, ew = b.w * .4, eh = b.h * .4;
    g.push(`<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" fill="var(--chip-dk)" rx="3"/>`);
  }
  g.push(`<circle cx="${b.x + 14}" cy="${b.y + 14}" r="4.5" fill="var(--chip-dot)"/>`);
  // The part name, the package and the exposed-pad caption are ONE centred stack with
  // real line heights, not three texts at fixed offsets. At fixed offsets "pad: VSS"
  // landed on top of the package name on QFN12 and QFN20, and a long part name ran off
  // the chip body on every narrow package. Each line is fitted to the body width after
  // insertion (data-fitw below), so nothing can leave the rectangle either.
  {
    // Every size is floored at MIN_FS: the fitting pass only ever shrinks, so a size
    // that starts below the floor stays there. On QFN12 the pad caption was 5.9 px.
    const size = (cap, div) => Math.max(MIN_FS, Math.min(cap, b.w / div));
    const lines = [
      { t: M.mcu.name, fs: size(24, 9), w: 700, style: '' },
      { t: S.pkg, fs: size(20, 11), w: 600, style: ' font-style="italic"' },
    ];
    if (epad) lines.push({ t: `pad: ${epad.join('/')}`, fs: size(11, 20), w: 400, style: '', fill: 'var(--chip-sub)' });
    // Lines are stacked by their real line BOXES, not by a baseline fudge. The old
    // `y += fs*1.25` then `baseline = y - fs*0.3` put consecutive baselines 23.9 px
    // apart where the two boxes need 25.2, so "CH32V006" and "TSSOP20" overlapped by
    // ~2.6 px on TSSOP20 (round-2 finding L8). ASC/DESC are the em fractions that bound
    // a line in this font stack; GAP is a hair of leading. Because the box heights are
    // computed from each line's own size, no combination of sizes can collide.
    const ASC = 1.10, DESC = 0.30, GAP = 0.08;
    const lineH = l => l.fs * (ASC + DESC + GAP);
    const total = lines.reduce((a, l) => a + lineH(l), 0);
    let y = b.y + b.h / 2 - total / 2;      // top of the stack
    for (const l of lines) {
      // The <title> is a sibling, never a child of <text>: a title inside <text> would
      // land in its textContent and the truncation step would abbreviate the wrong string.
      g.push(`<g><title>${esc(l.t)}</title>`
        + `<text x="${b.x + b.w / 2}" y="${y + l.fs * ASC}" text-anchor="middle" style="font-size:${l.fs}px"`
        + ` font-weight="${l.w}"${l.style} fill="${l.fill || 'var(--chip-text)'}" font-family="var(--font)"`
        + ` data-fitw="${Math.max(10, b.w - 16)}">${esc(l.t)}</text></g>`);
      y += lineH(l);
    }
  }
  const vert = p => p.side === 1 || p.side === 3;
  const canvas = document.getElementById('canvas');
  canvas.removeAttribute('aria-activedescendant');
  for (const p of geom.pins) {
    const grp = names[p.num]; if (!grp) continue;
    const name = grp[0], shown = grp.join('/');
    const info = E.pins[name], t = pinType(name), ul = userLabel(name);
    const hidden = U.onlyMod && !pinModified(name);
    let cls = 'pin ' + (t === 'io' ? 'io' : t);
    if (info) cls += ' ' + info.state;
    if (info && info.state === 'conflict' && fresh.has(name)) cls += ' newconflict';
    if (S.selPin === name || info?.claims?.some(c => c.who === S.sel)) cls += ' selected';
    if (U.focus === name && !canvas.hasAttribute('aria-activedescendant')) {
      cls += ' focused';
      canvas.setAttribute('aria-activedescendant', `pad-${p.num}`);
    }
    if (hidden) cls += ' dim';
    const w = p.w, h = p.h;                      // set in layout(), so rotation carries it
    // Keep the accessible name here. Only the standalone export needs a native tooltip.
    const tip = [`${grp.join('/')} — pin ${p.num}`,
      PIN_KIND[t] || t,
      ...grp.map(n => (M.pins[n] || {}).notes).filter(Boolean),
      info ? `Currently: ${info.label}${info.state === 'conflict' ? ' (CONFLICT)' : ''}` : (t === 'io' ? 'Unassigned' : ''),
      ul ? `Label: "${ul}"` : '',
      pinLocked(name) ? 'Pinout edits locked' : '',
    ].filter(Boolean).join('\n');
    g.push(`<g class="${cls}" id="pad-${p.num}" data-pin="${attr(name)}" data-num="${p.num}" role="${t === 'io' ? 'button' : 'img'}" aria-label="${attr(tip)}">`);
    g.push(`<rect x="${p.x}" y="${p.y}" width="${w}" height="${h}" rx="2"/>`);
    const cx = p.x + w / 2, cy = p.y + h / 2;
    // Never below MIN_FS here: a name shrunk to 6 px is not readable, so the fitting
    // pass abbreviates ("PD7/PA4" -> "PD7+") instead of shrinking further. The full
    // pair stays in the accessible name and in the picker.
    const fs = shown.length > 4 ? ` style="font-size:${Math.max(MIN_FS, 9.5 - (shown.length - 4) * 0.9)}px"` : '';
    // the text runs along the pin's long axis, which rotation may have swapped
    const fit = ` data-fitw="${Math.max(8, (vert(p) ? h : w) - 4)}" data-alt="${attr(grp.length > 1 ? grp[0] + '+' : grp[0])}"`;
    if (vert(p)) g.push(`<text transform="translate(${cx + 3.5},${cy}) rotate(-90)" text-anchor="middle"${fs}${fit}>${esc(shown)}</text>`);
    else g.push(`<text x="${cx}" y="${cy + 3.5}" text-anchor="middle"${fs}${fit}>${esc(shown)}</text>`);
    // pin number just outside
    const numPos = p.side === 0 ? [p.x - 8, cy + 3, 'end'] : p.side === 2 ? [p.x + w + 8, cy + 3, 'start'] : null;
    if (numPos) g.push(`<text class="pinnum" x="${numPos[0]}" y="${numPos[1]}" text-anchor="${numPos[2]}">${p.num}</text>`);
    else g.push(`<text class="pinnum" transform="translate(${cx + 2.5},${p.side === 3 ? p.y - 6 : p.y + h + 6}) rotate(-90)" text-anchor="${p.side === 3 ? 'start' : 'end'}">${p.num}</text>`);
    // Extend the hit area over the pin number without changing the fitted bounds.
    const nx = p.x - (p.side === 0 ? 22 : 0), ny = p.y - (p.side === 3 ? 22 : 0);
    g.push(`<path fill="transparent" d="M${nx} ${ny}h${w + (vert(p) ? 0 : 22)}v${h + (vert(p) ? 22 : 0)}H${nx}Z"/></g>`);
    // One label line per pin: "SIGNAL \u00b7 user_label". One line is the only shape that
    // cannot collide with the neighbouring pin's label at any pitch.
    if ((info || ul) && !hidden) {
      const lc = 'siglabel' + (info && info.state === 'conflict' ? ' conflict' : '');
      g.push(`<g data-pad="${p.num}" cursor="pointer">`);
      // `data-test="pin-user-label"` is a TEST CONTRACT, not a styling hook - QA plants
      // a mutation against it (agents/BOARD.md 2026-09-13, "features > a user label set
      // on a pin shows on the chip and in the export" was the one gate on the
      // gates-that-cannot-go-red list with no anchor that survives a renderer refactor).
      // `.userlabel` is free to be renamed or restyled; this attribute is not \u2014 treat a
      // rename here as a breaking change to another agent's test, the same as a public
      // export.
      const txt = (info ? `<tspan class="assigned">${esc(info.label)}</tspan>` : '')
        + (info && ul ? `<tspan class="lsep">\u00a0\u00b7\u00a0</tspan>` : '')
        + (ul ? `<tspan class="userlabel" data-test="pin-user-label">${esc(ul)}</tspan>` : '');
      const off = 22;
      if (p.side === 0) g.push(`<text class="${lc}" x="${p.x - off}" y="${cy + 4}" text-anchor="end">${txt}</text>`);
      if (p.side === 2) g.push(`<text class="${lc}" x="${p.x + w + off}" y="${cy + 4}" text-anchor="start">${txt}</text>`);
      if (p.side === 3) g.push(`<text class="${lc}" transform="translate(${cx + 4},${p.y - off}) rotate(-90)" text-anchor="start">${txt}</text>`);
      if (p.side === 1) g.push(`<text class="${lc}" transform="translate(${cx + 4},${p.y + h + off}) rotate(-90)" text-anchor="end">${txt}</text>`);
      g.push('</g>');
    }
  }
  g.push('</g>');
  svg.innerHTML = g.join('');
  fitSvgTexts(svg);
  // unused GPIO counter
  const io = Object.entries(names).filter(([n, g]) => n !== '0' && pinType(g[0]) === 'io').map(([, g]) => g[0]);
  const used = io.filter(n => E.pins[n]).length;
  document.getElementById('unused').textContent = `${io.length - used} / ${io.length}`;
  decoratePkgSel();
  syncHistoryButtons();
  if (document.getElementById('pin-search').value.trim()) applyPinSearch();
  // The drawing changes size as signals and labels come and go. Re-fit automatically
  // until the user pans or zooms themselves.
  if (U.cview === 'system') renderSystem();
  if (U.autoFit) {
    const b = rootBox(), o = U.lastBox;
    const moved = !o || ['x', 'y', 'width', 'height'].some(kk => Math.abs(b[kk] - o[kk]) > 0.5);
    if (moved) fitChip();
  }
}

// package selector shows I/O count and the part numbers that use that package
function pkgIoCount(pk) {
  let n = 0;
  for (const [num, v] of Object.entries(M._phys[pk] || {})) {
    if (num === '0') continue;
    const nm = Array.isArray(v) ? v[0] : v;
    if (((M.pins[nm] || {}).type || 'io') === 'io') n++;
  }
  return n;
}
/**
 * The package selector's option text, and the guarantee that it shows the package the
 * engine actually has.
 *
 * The option used to read "TSSOP20 - 18 I/O - CH32V006F8P7 105C", which needs 390 px in
 * a 250 px control. A <select> clips its own value, so it read "CH32V006F8P7 105" with
 * the temperature grade cut mid-value (round-2 finding L6). What is DISPLAYED is now
 * only what a package selector has to say - the package and its usable I/O count - and
 * that fits at every window size. The part numbers and temperature grades are not lost:
 * they are in the option's title=, in the New Project dialog, and in the Project Manager
 * tab, all of which have room for them.
 *
 * Called from renderChip(), so `value` is re-synced on every render whatever changed
 * S.pkg - projectApply() driven from a script included, which is how opening a project
 * for another package used to leave this reading the old one (finding S2 / C6).
 */
function decoratePkgSel() {
  const ps = document.getElementById('pkgsel');
  const want = Object.keys(M.packages);
  // The loaded part can change under us (Open MCU file..., a project for another part).
  // Rebuild rather than decorate options belonging to a part that is no longer loaded.
  if (want.length !== ps.options.length || want.some((k, i) => ps.options[i].value !== k)) {
    ps.innerHTML = '';
    for (const k of want) { const o = document.createElement('option'); o.value = k; ps.appendChild(o); }
  }
  for (const o of ps.options) {
    const pk = o.value, bits = [`${pkgIoCount(pk)} I/O`];
    const vs = Object.entries(M.mcu.variants || {}).filter(([, i]) => i.package === pk)
      .map(([v, i]) => v + (i.temp ? ` ${i.temp}\u00b0C` : ''));
    if (!PACKAGES[pk]) bits.push('no drawing');
    const txt = `${pk} · ${bits.join(' · ')}`;
    if (o.textContent !== txt) o.textContent = txt;
    o.title = vs.length ? `${txt} — ${vs.join(', ')}` : txt;
  }
  if (ps.value !== S.pkg) ps.value = S.pkg;
  ps.title = (ps.selectedOptions[0] || {}).title || 'Package';
}

/**
 * Every selector in the app chrome, re-read from the model, on every render - so a
 * control cannot sit showing a configuration the engine does not have.
 *
 * #mcusel was filled once at start-up and never given a value, so it showed whichever
 * part sorted first: CH32V005 while CH32V006 was the part that was loaded (round-2
 * finding S1 / C6). It is keyed by MCU_FILES key; when the loaded part has no key of its
 * own (a file opened from disk under a name that is not in the bundle) the option is
 * added, rather than leaving the control pointing at a different part.
 */
function syncShellSelectors() {
  const ms = document.getElementById('mcusel');
  if (!ms || !M || !M.mcu) return;
  const name = M.mcu.name;
  if (![...ms.options].some(o => o.value === name)) {
    const o = document.createElement('option'); o.value = o.textContent = name; ms.appendChild(o);
  }
  if (ms.value !== name) ms.value = name;
}

// Real extent of the drawing, text included. Estimating from character counts is not
// accurate enough to guarantee nothing is clipped, so measure it.
function rootBox() {
  const r = document.getElementById('root');
  if (r && r.getBBox) { try { const b = r.getBBox(); if (b.width > 0 && b.height > 0) return b; } catch (e) { /* jsdom */ } }
  return geom ? { x: 0, y: 0, width: geom.W, height: geom.H } : { x: 0, y: 0, width: 1, height: 1 };
}
function fitChip() {
  const c = document.getElementById('canvas'), W = c.clientWidth, H = c.clientHeight;
  if (!W || !H) return;                    // pinout canvas is hidden (system view)
  if (!geom) geom = layout();
  U.autoFit = true;
  const b = rootBox();
  S.zoom = Math.min(W / b.width, H / b.height) * 0.97;
  S.panX = (W - b.width * S.zoom) / 2 - b.x * S.zoom;
  S.panY = (H - b.height * S.zoom) / 2 - b.y * S.zoom;
  U.lastBox = b;
  applyTransform();
}
function applyTransform() {
  const r = document.getElementById('root'); if (r) r.setAttribute('transform', `translate(${S.panX},${S.panY}) scale(${S.zoom})`);
  const zBtn = document.getElementById('z-100');
  if (zBtn) {
    const pct = Math.round((S.zoom || 1) * 100);
    const dense = M && Object.keys(M.pins || {}).length >= 64;
    zBtn.textContent = `${pct}%`;
    zBtn.classList.toggle('hint', !!(dense && S.zoom < 1.1));
    zBtn.title = dense && S.zoom < 1.1
      ? `Pin labels are scaled to ${pct}% — click to zoom to readable 150%`
      : `Zoom ${pct}% — click to toggle readable 150% / Fit`;
  }
}
function zoomReadable() {
  const c = document.getElementById('canvas');
  const W = c.clientWidth, H = c.clientHeight;
  if (!W || !H) return;
  if (S.zoom >= 1.45) { fitChip(); return; }
  const target = 1.5;
  if (U.focus && pinAt(canon(U.focus))) {
    revealPin(U.focus, true);
    return;
  }
  U.autoFit = false;
  const f = target / (S.zoom || 1);
  zoomAt(f, W / 2, H / 2);
}
function zoomAt(f, cx, cy) {
  U.autoFit = false;                       // the user took control of the view
  const nz = Math.max(.15, Math.min(6, S.zoom * f));
  S.panX = cx - (cx - S.panX) * nz / S.zoom; S.panY = cy - (cy - S.panY) * nz / S.zoom; S.zoom = nz; applyTransform();
}

function revealPin(name, search = false) {
  const c = document.getElementById('canvas'), p = pinAt(canon(name));
  const w = c.clientWidth, h = c.clientHeight;
  if (!p || !w || !h) return;
  // Search makes a dense package legible. Arrow keys pan only when necessary.
  const z = search ? Math.max(S.zoom, 1.5) : S.zoom;
  const x = (p.x + p.w / 2) * z, y = (p.y + p.h / 2) * z;
  if (!search && x + S.panX >= p.w * z / 2 && x + S.panX <= w - p.w * z / 2 &&
      y + S.panY >= p.h * z / 2 && y + S.panY <= h - p.h * z / 2) return;
  U.autoFit = false;
  S.zoom = z;
  S.panX = w / 2 - x;
  S.panY = h / 2 - y;
  applyTransform();
}

// pan / zoom / click
(() => {
  const c = document.getElementById('canvas'); let drag = null;
  const padAt = el => {
    const label = el.closest?.('[data-pad]');
    return label ? document.getElementById(`pad-${label.dataset.pad}`) : el.closest?.('.pin');
  };
  c.addEventListener('mousedown', e => { if (e.button !== 0) return; drag = { x: e.clientX, y: e.clientY, px: S.panX, py: S.panY, moved: false }; });
  window.addEventListener('mousemove', e => { if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) { drag.moved = true; U.autoFit = false; c.classList.add('grabbing'); } S.panX = drag.px + dx; S.panY = drag.py + dy; applyTransform(); });
  window.addEventListener('mouseup', e => {
    if (!drag) return; const moved = drag.moved; drag = null; c.classList.remove('grabbing');
    if (moved) return;
    const pinEl = padAt(e.target);
    if (pinEl && c.contains(pinEl)) { U.focus = pinEl.dataset.pin; openPicker(pinEl.dataset.pin, e.clientX, e.clientY); } else closePicker();
  });
  c.addEventListener('contextmenu', e => { const pinEl = padAt(e.target); if (!pinEl) return; e.preventDefault(); U.focus = pinEl.dataset.pin; openPinMenu(pinEl.dataset.pin, e.clientX, e.clientY); });
  c.addEventListener('wheel', e => { e.preventDefault(); const r = c.getBoundingClientRect(); zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  c.addEventListener('mouseover', e => { const p = padAt(e.target); if (p) { p.classList.add('hover'); showPinHover(p, e); } });
  c.addEventListener('dblclick', e => { if (!padAt(e.target)) fitChip(); });
  c.addEventListener('mouseout', e => { const p = padAt(e.target); if (p) { p.classList.remove('hover'); hidePinHover(); } });
  document.getElementById('z-in').onclick = () => zoomAt(1.25, c.clientWidth / 2, c.clientHeight / 2);
  document.getElementById('z-out').onclick = () => zoomAt(1 / 1.25, c.clientWidth / 2, c.clientHeight / 2);
  document.getElementById('z-fit').onclick = fitChip;
  const z100 = document.getElementById('z-100');
  if (z100) z100.onclick = zoomReadable;
  new ResizeObserver(() => { if (M && U.autoFit) fitChip(); }).observe(c);
})();

// ---------- pin hover card ----------------------------------------------------
/**
 * What a pin IS, on hover. Power pads can share a name but not a package number.
 *
 * The words come from three places and none of them is invented here:
 *   * `pins.<NAME>.notes` in the MCU file, which is where a supply pin says its voltage,
 *     what it feeds, and what to connect to it;
 *   * the part's own power declaration (`suppliesOf`), so hovering VDDIO can say which
 *     rail it is and which other rail it may not exceed;
 *   * the current configuration, for a pin that carries a signal.
 *
 * The `type:` meanings are the one thing spelled in code — see PIN_KIND above.
 */
function pinHoverHTML(pin, number = pinNum(pin)) {
  // `groupOf` returns the pads shorted to this one, which can be EMPTY for a pin that is
  // not bonded on the current package - so an empty answer falls back to the pin itself
  // rather than rendering "pin N of nothing".
  const g = groupOf(pin);
  const grp = Array.isArray(g) && g.length ? g : [pin];
  const t = pinType(pin), info = E.pins[canon(pin)], ul = userLabel(pin);
  let h = `<h5>${esc(grp.join(' / '))} <span class="num">pin ${esc(number)}</span></h5>`
    + `<div class="kind">${esc(PIN_KIND[t] || t)}</div>`;
  if (grp.length > 1) {
    h += `<div class="n bad">${esc(grp.join(' and '))} are shorted inside this package — one physical pad.</div>`;
  }
  for (const n of grp) if (M.pins[n] && M.pins[n].notes) h += `<div class="n">${esc(M.pins[n].notes)}</div>`;

  // Which supply rail this pad carries, if the part declares one. A packge can bond one
  // rail to several pads, so the lookup is by pad and the answer may name others too.
  const rail = supplyOfPin(pin);
  if (rail) {
    h += `<div class="n"><b>${esc(rail.name)}</b>${rail.range ? ` · ${esc(rail.range)}` : ''}</div>`;
  }
  if (t === 'io') {
    h += info
      ? `<div class="as${info.state === 'conflict' ? ' bad' : ''}">Currently: ${esc(info.label)}${info.state === 'conflict' ? ' — CONFLICT' : ''}</div>`
      : `<div class="as">Unassigned</div>`;
    if (ul) h += `<div class="n">Label: ${esc(ul)}</div>`;
    if (pinLocked(pin)) h += '<div class="n">Pinout edits locked</div>';
  }
  return h;
}

/** The declared supply rail a pad carries, or null. */
function supplyOfPin(pin) {
  if (!M || !E) return null;
  for (const pid of Object.keys(M.peripherals)) {
    for (const s of suppliesOf(pid)) if (s.pins.includes(pin)) return s;
  }
  return null;
}

function showPinHover(padElement, ev) {
  const el = document.getElementById('pinhover');
  if (!el || !M || !E || !padElement || document.getElementById('picker')) return;
  el.innerHTML = pinHoverHTML(padElement.dataset.pin, padElement.dataset.num);
  el.hidden = false;
  // Clamp into the viewport: a card that runs off the right edge is unreadable, and the
  // notes are long enough that this happens at 1280 px with the panel open.
  const r = el.getBoundingClientRect();
  const pad = 12;
  let x = ev.clientX + 14, y = ev.clientY + 14;
  if (x + r.width + pad > window.innerWidth) x = Math.max(pad, ev.clientX - r.width - 14);
  if (y + r.height + pad > window.innerHeight) y = Math.max(pad, ev.clientY - r.height - 14);
  el.style.left = `${x}px`; el.style.top = `${y}px`;
}
function hidePinHover() { const el = document.getElementById('pinhover'); if (el) { el.hidden = true; el.innerHTML = ''; } }

// pin picker
function highlightRoutes(opt) {
  const choices = new Set();
  if (opt?.periph) {
    const pins = isAfMuxed(opt.periph)
      ? signalPinOptions(opt.periph, opt.signal).map(o => o.pin)
      : M.peripherals[opt.periph].remaps.map(r => r.pins[opt.signal]);
    for (const n of pins) if (n && canon(n) !== S.selPin) choices.add(canon(n));
  }
  for (const p of svg.querySelectorAll('.pin')) p.classList.toggle('alternative', choices.has(p.dataset.pin));
}

function openPicker(pin, cx, cy) {
  closePicker();
  hidePinHover();
  const t = pinType(pin);
  if (t !== 'io') { toast(`${pin}: ${t} pin (${(M.pins[pin] || {}).notes || 'fixed function'})`); return; }
  U.focus = S.selPin = pin;
  const d = document.createElement('div'); d.className = 'picker'; d.id = 'picker';
  d.setAttribute('role', 'dialog');
  d.setAttribute('aria-labelledby', 'picker-title');
  const num = pinNum(pin), grp = groupOf(pin);
  const cur = E.pins[canon(pin)], locked = pinLocked(pin);
  const sigs = grp.flatMap(n => (M._pinSignals[n] || []).map(x => ({ ...x, via: n }))).sort((a, b) => (a.periph + a.signal).localeCompare(b.periph + b.signal));
  const owners = new Set((cur?.claims || []).map(c => c.who));
  const devices = new Set([...owners, 'GPIO', ...sigs.map(s => s.periph)]);
  let h = `<h4 id="picker-title">${esc(grp.join(' / '))} <small>pin ${num}</small></h4>`;
  if (grp.length > 1) h += `<div class="note" style="color:var(--bad)">${esc(grp.join(' and '))} are shorted inside this package — one physical pin, never both outputs.</div>`;
  for (const n of grp) if (M.pins[n]?.notes) h += `<div class="note">${esc(n)}: ${esc(M.pins[n].notes)}</div>`;
  if (cur) h += `<div class="note" style="color:${cur.state === 'conflict' ? 'var(--bad)' : 'var(--ok)'}">Currently: ${esc(cur.label)}${cur.state === 'conflict' ? ' — CONFLICT' : ''}</div>`;
  h += `<div class="pin-actions"><select aria-label="Peripheral to inspect">${[...devices].map(pid =>
    `<option value="${attr(pid)}">${esc(pid)}${owners.has(pid) ? ' (assigned)' : ''}</option>`).join('')}</select>
    <button data-inspect>Inspect</button><button data-lock>${locked ? 'Unlock' : 'Lock'} pinout edits</button></div>`;
  if (locked) h += '<div class="note">Locked for this session. Peripheral settings and remaps can still change this pin.</div>';
  const opt = (label, data, sub = '', isCur = false, na = false) =>
    `<div role="button" tabindex="${na || locked ? -1 : 0}" aria-disabled="${na || locked}" aria-pressed="${isCur}" class="opt${isCur ? ' cur' : ''}${na || locked ? ' na' : ''}" data-opt="${attr(JSON.stringify(data))}" data-label="${attr(label)}"><span class="lbl">${esc(label)}</span><small>${sub}</small></div>`;
  h += opt('Reset state', { reset: true }, '', !cur);
  h += `<div class="grp">GPIO</div>`;
  for (const g of GPIO_SIGS) h += opt(g, { gpio: g }, '', S.manual[pin] === g);
  if (sigs.length) h += `<div class="grp">Alternate functions</div>`;
  for (const s of sigs) {
    const P = M.peripherals[s.periph];
    // Two mux shapes, two things worth showing under the name. A remap part names the
    // remap the click would select, because picking this signal moves its SIBLINGS
    // too. An AF part names the AF code instead: the signal moves alone, so there is
    // no remap to warn about and the useful fact is which function the pin's AFR field
    // has to select.
    const af = isAfMuxed(s.periph);
    const rn = af ? (s.af === null || s.af === undefined ? '' : `AF${s.af}`)
                  : (P.remaps.length > 1 ? P.remaps[s.remap].name : '');
    const onThisPin = !!(cur && cur.claims.some(c => c.who === s.periph && c.signal === sigName(s.periph, s.signal)));
    const isCur = af ? onThisPin : !!(onThisPin && S.periph[s.periph].remap === s.remap);
    // the engine decides whether picking this would collide (AGENT-2's previewAssign)
    const why = previewAssign(pin, s);          // engine decides; '' means no collision
    const warn = why ? '⚠ ' + why : '';
    const bits = [warn ? `<span style="color:var(--bad)">${esc(warn)}</span>` : '', esc(rn), grp.length > 1 ? `<i>via ${esc(s.via)}</i>` : ''].filter(Boolean);
    h += opt(sigName(s.periph, s.signal), s, bits.join(' \u00b7 '), isCur, !isAvailable(s.periph));
  }
  d.innerHTML = h;
  const preview = e => {
    const row = e.target.closest('.opt');
    highlightRoutes(row && JSON.parse(row.dataset.opt));
  };
  d.addEventListener('mouseover', preview);
  d.addEventListener('focusin', preview);
  d.addEventListener('mouseleave', () => highlightRoutes(null));
  d.addEventListener('keydown', e => {
    if (e.key === 'Escape') return;
    e.stopPropagation();
    if (e.target.matches('select')) return;
    if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const rows = [...d.querySelectorAll('.opt:not(.na)')];
      const i = rows.indexOf(e.target);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 :
        e.key === 'ArrowDown' ? (i + 1) % rows.length : (i <= 0 ? rows.length : i) - 1;
      rows[next]?.focus();
    } else if (e.target.matches('.opt') && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault(); e.target.click();
    }
  });
  d.addEventListener('click', e => {
    if (e.target.matches('[data-inspect]')) {
      const pid = d.querySelector('select').value;
      closePicker(); showInspector(pid);
      const title = document.getElementById('ptitle');
      title.tabIndex = -1; title.focus();
      return;
    }
    if (e.target.matches('[data-lock]')) {
      if (locked) U.pinLocks.delete(canon(pin)); else U.pinLocks.add(canon(pin));
      openPicker(pin, cx, cy);
      document.querySelector('#picker [data-lock]').focus();
      return;
    }
    const o = e.target.closest('.opt'); if (!o || o.classList.contains('na')) return;
    const data = JSON.parse(o.dataset.opt);
    if (data.reset) resetPin(pin); else { for (const n of grp) delete S.manual[n]; assignSignal(pin, data); }
    closePicker(); renderAll();
  });
  placeFloat(d, cx, cy);
  renderChip();
  d.querySelector('select').focus({ preventScroll: true });
}
function resetPinManualOnly(pin) { delete S.manual[pin]; }
function closePicker() {
  const p = document.getElementById('picker');
  if (p) {
    if (p.contains(document.activeElement)) document.getElementById('canvas').focus({ preventScroll: true });
    p.remove(); highlightRoutes(null);
  }
  if (S) S.selPin = null;
}
window.addEventListener('mousedown', e => {
  if (document.getElementById('picker') && !e.target.closest?.('#picker')) closePicker();
}, true);
window.addEventListener('keydown', e => { if (e.key === 'Escape') { closeCtx(); closePicker(); renderChip(); } });

// ---------- 4b. pin context menu, user labels, keyboard navigation --------------
function closeCtx() { const m = document.getElementById('ctxmenu'); if (m) m.remove(); }
function placeFloat(d, cx, cy) {
  document.body.appendChild(d);
  const W = d.offsetWidth, H = d.offsetHeight;
  d.style.left = Math.max(4, Math.min(cx + 4, window.innerWidth - W - 8)) + 'px';
  d.style.top = Math.max(4, Math.min(cy + 4, window.innerHeight - H - 8)) + 'px';
}
// setGpioField() is the engine's now (app/engine/engine.js) and records an undo step.
const SYNTHETIC = pid => pid === 'GPIO' || (pid === 'NVIC' && (((M.nvic || {}).vectors || []).length > 0));
function selectPeripheral(pid) { if (SYNTHETIC(pid) || (M.peripherals && M.peripherals[pid])) { S.sel = pid; renderAll(); } }

function openPinMenu(pin, cx, cy) {
  closePicker(); closeCtx();
  const grp = groupOf(pin), num = pinNum(pin), info = E.pins[canon(pin)], ul = userLabel(pin), io = pinType(pin) === 'io';
  const d = document.createElement('div'); d.className = 'ctxmenu'; d.id = 'ctxmenu';
  d.innerHTML =
    `<div class="hd">${esc(grp.join(' / '))} <span class="num">pin ${num}</span></div>` +
    `<div class="mi" data-a="label">${ul ? 'Edit user label…' : 'Set user label…'}<small>${ul ? esc(ul) : '<span class="kb">L</span>'}</small></div>` +
    (ul ? `<div class="mi" data-a="clear">Clear user label</div>` : '') +
    `<div class="sep"></div>` +
    `<div class="mi${io ? '' : ' dis'}" data-a="assign">Assign signal…<small class="kb">Enter</small></div>` +
    `<div class="mi${info && !pinLocked(pin) ? '' : ' dis'}" data-a="reset">Reset pin<small>${pinLocked(pin) ? 'locked' : info ? esc(info.label) : 'nothing assigned'}</small></div>` +
    `<div class="sep"></div>` +
    `<div class="mi" data-a="copy">Copy pin name<small>${esc(grp.join('/'))}</small></div>`;
  d.addEventListener('click', ev => {
    const mi = ev.target.closest('.mi'); if (!mi || mi.classList.contains('dis')) return;
    const a = mi.dataset.a;
    closeCtx();
    if (a === 'label') return openLabelEditor(pin, cx, cy);
    if (a === 'clear') { setGpioField(pin, 'label', ''); renderAll(); toast(`${pin}: label cleared`); return; }
    if (a === 'assign') return openPicker(pin, cx, cy);
    if (a === 'reset') { resetPin(pin); renderAll(); toast(`${pin} reset`); return; }
    if (a === 'copy') {
      const txt = grp.join('/');
      if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => toast(`Copied "${txt}"`), () => toast(txt));
      else toast(txt);
    }
  });
  placeFloat(d, cx, cy);
}

function openLabelEditor(pin, cx, cy) {
  closeCtx(); closePicker();
  const d = document.createElement('div'); d.className = 'ctxmenu'; d.id = 'ctxmenu';
  d.innerHTML = `<div class="hd">User label — ${esc(pinLabel(pin))}</div>` +
    `<input id="ctx-label" maxlength="32" placeholder="e.g. LED_STATUS" value="${attr(userLabel(pin))}">` +
    `<div class="mi" data-a="ok">Apply<small class="kb">Enter</small></div>`;
  placeFloat(d, cx, cy);
  const inp = d.querySelector('#ctx-label');
  const apply = () => {
    const v = inp.value.trim();
    setGpioField(pin, 'label', v);
    closeCtx(); renderAll();
    toast(v ? `${pin} labelled "${v}"` : `${pin}: label cleared`);
  };
  inp.addEventListener('keydown', ev => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { ev.preventDefault(); apply(); }
    if (ev.key === 'Escape') { ev.preventDefault(); closeCtx(); }
  });
  d.querySelector('[data-a="ok"]').onclick = apply;
  inp.focus(); inp.select();
}
window.addEventListener('mousedown', e => { if (!e.target.closest || !e.target.closest('.ctxmenu')) closeCtx(); }, true);

// ---- keyboard: arrows move between pins, Enter opens the picker, L labels, Del resets
function pinAt(name) { return geom ? geom.pins.find(p => (pkgPins()[p.num] || [])[0] === name) : null; }
function focusRect() {
  if (!U.focus) return null;
  const el = svg.querySelector(`.pin[data-pin="${window.CSS && CSS.escape ? CSS.escape(U.focus) : U.focus}"] rect`);
  return el ? el.getBoundingClientRect() : null;
}
function moveFocus(dx, dy) {
  if (!geom) return;
  const usable = geom.pins.filter(p => pkgPins()[p.num]);
  if (!usable.length) return;
  const cur = U.focus ? pinAt(U.focus) : null;
  if (!cur) { U.focus = pkgPins()[usable[0].num][0]; renderChip(); revealPin(U.focus); return; }
  let best = null, score = Infinity;
  for (const p of usable) {
    if (p === cur) continue;
    const along = (p.x - cur.x) * dx + (p.y - cur.y) * dy;
    const perp = Math.abs((p.x - cur.x) * dy - (p.y - cur.y) * dx);
    if (along <= 2) continue;
    const s = along + perp * 4;
    if (s < score) { score = s; best = p; }
  }
  if (!best) return;
  U.focus = pkgPins()[best.num][0];
  renderChip();
  revealPin(U.focus);
  const grp = groupOf(U.focus), i = E.pins[canon(U.focus)];
  toast(`${grp.join('/')} (pin ${pinNum(U.focus)})${i ? ' — ' + i.label : ''}`);
}
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
window.addEventListener('keydown', e => {
  if (!M || !E) return;
  if (!document.getElementById('view-pinout').classList.contains('active')) return;
  if (document.querySelector('.modal.show,dialog[open],#keyshelp')) return;
  const el = e.target, tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || el.isContentEditable) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (ARROWS[e.key]) { e.preventDefault(); closeCtx(); closePicker(); moveFocus(...ARROWS[e.key]); return; }
  if (!U.focus) return;
  if (e.key === 'Enter') { e.preventDefault(); const r = focusRect(); if (r) openPicker(U.focus, r.right, r.bottom); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && pinLocked(U.focus)) {
    e.preventDefault(); toast(`${U.focus}: unlock pinout edits in the signal picker first`); return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); resetPin(U.focus); renderAll(); toast(`${U.focus} reset`); return; }
  if (e.key === 'l' || e.key === 'L') { e.preventDefault(); const r = focusRect(); if (r) openLabelEditor(U.focus, r.right, r.bottom); }
});
document.getElementById('only-mod').addEventListener('change', e => { U.onlyMod = e.target.checked; renderChip(); toast(U.onlyMod ? 'Showing only pins with a signal or a label' : 'Showing all pins'); });

