// ---------- 6. centre panel ---------------------------------------------------
/**
 * The Configuration tab strip, in CubeMX's order: Parameter Settings, NVIC Settings,
 * DMA Settings, GPIO Settings.
 *
 * Both tabs used to be drawn for every peripheral, so a part with no `params:` got a
 * Parameter Settings tab reading "no parameters" and a peripheral with no pins got an
 * empty GPIO table. `has()` decides per peripheral and a tab that would have nothing in
 * it is NOT DRAWN - round 2's rule that a control has to be justified by the MCU data.
 *
 * NVIC Settings and DMA Settings are C3 and C2. Their `has()` asks the engine for the
 * setter as well as the data, because a tab whose controls cannot write anywhere is the
 * same dead control by another route; they appear by themselves the moment AGENT-2's
 * `setNvicVector` / `setDmaParam` land (requested on the board, 14:30Z). Until then the
 * read-only overviews live on the NVIC and DMA1 entries in System Core, which need no
 * state and are already useful.
 */
/**
 * Does this bundle's engine have that function?
 *
 * Asked `globalThis[name]` at first, which is wrong and was quietly wrong: build.py
 * inlines `app/engine/*` as its own <script>, so a name it declares with
 * `export function` does become a property of the global object, but a name it declares
 * with `export const` does NOT — a top-level `const` is a lexical binding, not a global
 * property. `nvicGroup`, `nvicGroups`, `nvicScheme` and `dmaAddableRequests` are all
 * `export const`, so every one of those checks answered "no" while the function was
 * sitting right there: every interrupt priority rendered as an em dash and the DMA tab
 * grew no Add control. `typeof <identifier>` sees both kinds, and does not throw on a
 * name that was never declared, so the checks are spelled out one identifier at a time
 * rather than looked up by string.
 *
 * (The identifiers are safe to touch: the engine's <script> runs to completion before
 * this one starts, so nothing below is in the temporal dead zone.)
 */
const hasNvic = () => typeof nvicVectors === 'function' && typeof setNvicVector === 'function';
const hasNvicGroups = () => typeof nvicGroups === 'function' && typeof nvicGroup === 'function';
const hasNvicScheme = () => typeof nvicScheme === 'function';
const hasSetNvicGroup = () => typeof setNvicGroup === 'function';
const hasDma = () => typeof dmaRequests === 'function' && typeof setDmaParam === 'function';
const hasDmaAdd = () => typeof dmaAddableRequests === 'function' && typeof addDmaRequest === 'function';
const hasDmaParams = () => typeof dmaParamDefs === 'function' && typeof dmaParamValue === 'function';
const hasDmaConflicts = () => typeof dmaConflicts === 'function';
const hasDmaState = () => typeof dmaState === 'function';
const CTABS = [
  // `instanceGroups` is in this test because a peripheral's parameters can live ENTIRELY
  // in its per-instance block: the settable members of an LTDC LAYER are all in
  // LTDC_Layer_InitTypeDef, so a peripheral whose only configuration is per-instance has
  // an empty `paramRows()` and its tab would not appear. (LTDC itself has two plain rows
  // since the pixel format landed in round 5, so it is no longer the example - the
  // reasoning is what this comment is for, and it is unchanged.)
  { id: 'param', name: 'Parameter Settings',
    has: pid => pid !== 'GPIO' && (paramRows(pid).length > 0 || instanceGroups(pid).length > 0
      || (hasDma() && dmaRequestNamesOf(pid).length > 0)) },
  { id: 'nvic', name: 'NVIC Settings', has: pid => hasNvic() && nvicVectorsOf(pid).length > 0 },
  { id: 'dma', name: 'DMA Settings', has: pid => hasDma() && dmaRequestNamesOf(pid).length > 0 },
  { id: 'gpio', name: 'GPIO Settings', has: pid => pid === 'GPIO' || periphPins(pid).length > 0 },
];
// The engine is the authority on every list below; these only exist so the tab strip can
// ask "does this peripheral have any" without loading the whole table.
const engineNvicVectors = () => (hasNvic() ? nvicVectors() : []);
const engineDmaRequests = () => (hasDma() ? dmaRequests() : []);
const tabsFor = pid => (!pid ? [] : CTABS.filter(t => { try { return t.has(pid); } catch (e) { return false; } }));
let ctab = 'gpio';
const inspectorTabs = new Map();
let inspectorDevice;
function renderCtabs(pid) {
  const bar = document.getElementById('ctabs');
  const tabs = tabsFor(pid);
  if (inspectorDevice !== pid) {
    inspectorDevice = pid;
    ctab = inspectorTabs.get(pid) || 'param';
    document.getElementById('param-search').value = '';
    document.getElementById('param-modified').checked = false;
    document.getElementById('mode').scrollTop = 0;
    document.getElementById('cbody').scrollTop = 0;
  }
  if (!tabs.some(t => t.id === ctab)) ctab = tabs.length ? tabs[0].id : null;
  // Four tabs of CubeMX's full names need ~536 px and the centre column is ~440 px at
  // 1280, so they wrapped to two lines. The word "Settings" is the same on all four and
  // carries nothing; it drops out when the panel is narrow (CSS, below) and the full name
  // stays in title= and aria-label=.
  bar.innerHTML = tabs.map(t => {
    const cut = t.name.endsWith(' Settings');
    const stem = cut ? t.name.slice(0, -9) : t.name;
    return `<button class="ctab${t.id === ctab ? ' active' : ''}" data-ctab="${t.id}" role="tab"`
      + ` title="${attr(t.name)}" aria-label="${attr(t.name)}" aria-selected="${t.id === ctab}">`
      + `${esc(stem)}${cut ? '<span class="tabword"> Settings</span>' : ''}</button>`;
  }).join('');
  bar.hidden = tabs.length === 0;
  return ctab;
}
document.getElementById('ctabs').addEventListener('click', e => {
  const b = e.target.closest('.ctab'); if (!b) return;
  ctab = b.dataset.ctab;
  inspectorTabs.set(S.sel, ctab);
  renderCentre();
});

function filterParameters() {
  const query = document.getElementById('param-search').value.trim().toLowerCase();
  const modified = document.getElementById('param-modified').checked;
  for (const table of document.querySelectorAll('#cbody table.params tbody')) {
    let group, closed = false;
    for (const row of table.rows) {
      if (row.classList.contains('grp')) {
        group = row;
        closed = !query && !modified && paramsClosed.has(row.dataset.grp);
        row.hidden = true;
        row.classList.toggle('closed', closed);
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.setAttribute('aria-expanded', String(!closed));
      } else {
        const match = (!modified || row.classList.contains('mod')) && row.cells[0].textContent.toLowerCase().includes(query);
        if (group && match) group.hidden = false;
        row.hidden = !match || closed;
      }
    }
  }
}
document.getElementById('param-filter').addEventListener('input', filterParameters);
document.getElementById('mode').addEventListener('focusin', e => {
  if (!e.target.matches('select[data-afsig]')) return;
  const choices = new Set([...e.target.options].filter(o => !o.disabled && !o.selected).map(o => o.value));
  for (const pin of svg.querySelectorAll('.pin')) {
    pin.classList.toggle('alternative', groupOf(pin.dataset.pin).some(n => choices.has(n)));
  }
});
document.getElementById('mode').addEventListener('focusout', () => {
  svg.querySelectorAll('.alternative').forEach(p => p.classList.remove('alternative'));
});
function describeParameter(e) {
  // Resizing Description on pointer focus can move the button before mouseup. Use click instead.
  if (e.type === 'focusin' && pointerDown && e.target.closest('button')) return;
  const row = e.target.closest('tr');
  if (!row || row.classList.contains('grp') || ctab !== 'param') return;
  const field = row.querySelector('input[type=number]');
  const range = field?.min && field.max ? `${field.min} … ${field.max}` : '';
  const note = row.querySelector('.pnote')?.textContent;
  const label = [...row.cells[0].childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
  document.querySelector('#description div').textContent = [label, range, note].filter(Boolean).join(' · ');
}
document.getElementById('cbody').addEventListener('focusin', describeParameter);
document.getElementById('cbody').addEventListener('click', describeParameter);

// conflict banner: every claimant is a link that jumps to its peripheral
function conflictBanner() {
  const rows = E.conflictList || [];
  if (!rows.length) return '';
  const items = rows.map(c =>
    `<span class="cf"><b>${esc(c.label)}</b>${c.shorted ? '<span title="these pins are shorted inside the package"> ⧉</span>' : ''}: ` +
    c.signals.map((sig, i) => `<a data-goto="${attr(c.owners[i] || c.owners[0])}" title="Go to ${attr(c.owners[i] || c.owners[0])}">${esc(sig)}</a>`).join(' ↔ ') +
    `</span>`).join('');
  return `<div class="conflicts" role="status" aria-live="polite">⚠ ${rows.length} pin conflict${rows.length > 1 ? 's' : ''} — click a signal to open its peripheral<br>${items}</div>`;
}
// EXTI lines, DMA channels, timer links and the like: contended or dead resources, not double-booked pins. They get
// their own strip so they are visible whatever the tree selection is, and they never
// borrow the orange that means "two things want one pin".
function resourceBanner() {
  const rows = E.resourceIssues || [];
  if (!rows.length) return '';
  const n = rows.length;
  const sharedOnly = rows.every(r => r.kind === 'exti' || r.kind === 'dma');
  const warnOnly = rows.every(r => r.severity === 'warning');
  const heading = sharedOnly
    ? `${n} shared-resource issue${n > 1 ? 's' : ''}`
    : `${n} configuration ${warnOnly ? 'warning' : 'issue'}${n > 1 ? 's' : ''}`;
  const line = r => {
    const owners = (r.owners || []).filter(o => M.peripherals[o]);
    const links = owners.map(o => `<a data-goto="${attr(o)}" title="Go to ${attr(o)}">${esc(o)}</a>`).join(' ');
    return `<span class="rw">${r.severity === 'warning' ? '⚑' : '⚠'} ${esc(r.text)}${links ? ' — ' + links : ''}${fixButton(r)}</span>`;
  };
  return `<div class="resbar" role="status" aria-live="polite">${heading}` +
    (sharedOnly ? ` <span class="note">(EXTI, DMA — not pin conflicts)</span>` : '') + `${rows.map(line).join('')}</div>`;
}
// The one-click repair an issue carries; the index is its place in E.resourceIssues at render time.
const fixButton = r => (r.fix && typeof applyFix === 'function'
  ? `<button type="button" class="pfix" data-fix="${E.resourceIssues.indexOf(r)}">${esc(r.fix.label)}</button>` : '');
const RES_KIND = { exti: 'EXTI line', dma: 'DMA channel', timer: 'Timer link', nvic: 'Interrupt', adc: 'ADC', params: 'Parameter', manual: 'Manual step', clock: 'Clock', mode: 'Mode', setting: 'Setting' };
// One issue as a panel line, with its fix button when it has one.
const resIssueRow = r => `<div class="issue res"><b>${esc(RES_KIND[r.kind] || 'Configuration')}`
  + `${r.severity === 'warning' ? '' : ' conflict'}:</b> ${esc(r.text)}${fixButton(r)}</div>`;
document.addEventListener('click', e => {
  const b = e.target.closest('button[data-fix]'); if (!b) return;
  const r = (E.resourceIssues || [])[+b.dataset.fix];
  if (!r || !r.fix) return;
  try { applyFix(r.fix); toast(`${r.fix.label}: done`); } catch (err) { toast(err.message); }
  renderAll();
});
// A value the part's data forbids on a pin: a per-pin capability, not a contention and
// not a pin conflict, so it gets its own strip for the same reason EXTI and DMA do. The
// GPIO table's row already refuses to OFFER the value; this is where the reason lives
// when a value got in anyway (an older project, or a mode nobody chose).
function constraintBanner() {
  const rows = E.constraintIssues || [];
  if (!rows.length) return '';
  const line = c => `<span class="rw">⚠ ${esc(c.sentence || c.reason || c.id)}</span>`;
  return `<div class="resbar" role="status" aria-live="polite">${rows.length} pin restriction${rows.length > 1 ? 's' : ''}` +
    ` <span class="note">(stated by this part's data, per pin)</span>${rows.map(line).join('')}</div>`;
}

document.getElementById('ptitle').addEventListener('click', e => {
  const rb = e.target.closest('button[data-reset-periph]');
  if (rb) {
    const pid = rb.dataset.resetPeriph;
    if (typeof resetPeripheral === 'function' && resetPeripheral(pid)) {
      toast(`Reset ${pid} to defaults`);
      renderAll();
    }
    return;
  }
  const a = e.target.closest('a[data-goto]'); if (!a) return;
  selectPeripheral(a.dataset.goto);
});

// ---- who owns what, for the tab strip and the System Core overviews ----------
/** Pins this peripheral currently claims. */
const periphPins = pid => Object.entries(E.pins)
  .filter(([, v]) => v.claims.some(c => c.who === pid)).map(([k]) => k);
/** The vectors this peripheral owns. `system: true` ones belong to the NVIC entry itself. */
const nvicVectorsOf = pid => (hasNvic() ? nvicVectors() : ((M.nvic || {}).vectors || []))
  .filter(v => (pid === 'NVIC' ? true : v.peripheral === pid));
/**
 * The DMA request names owned by this peripheral, with the channels each can use.
 * Reads through `dmaAllRequests()` (the engine, `app/engine/resources.js`) rather
 * than `M.dma.requests` directly, because that is the one place that already knows
 * how to read EITHER a fixed hardware table (channel -> its own small, silicon-
 * wired list, every part before CH32H417) OR a `mux:`-shaped crossbar controller
 * (any of its catalogue's names, on any of its own channels) - reading `M.dma`
 * raw here would need the same branch a second time, and a `mux:` peripheral's
 * DMA Settings tab would silently never appear (`M.dma.requests` is undefined on
 * an ARRAY, and CH32H417's own controllers may have no `requests:` key at all).
 */
function dmaRequestNamesOf(pid) {
  if (typeof dmaAllRequests !== 'function' || typeof dmaLegalChannels !== 'function') return [];
  const out = [];
  for (const r of dmaAllRequests()) {
    if (r.owner !== pid) continue;
    const hit = out.find(o => o.request === r.request);
    if (hit) continue;                    // dmaAllRequests() already lists one row per (channel, request); collapse to one entry per request
    out.push({ request: r.request, channels: dmaLegalChannels(r.request) });
  }
  return out;
}

/**
 * "What is this thing" — the block at the top of the panel when a peripheral is selected.
 *
 * Three sentences from three places, in this order, and the order is the point: what the
 * NAME stands for, what this KIND of block does (both vocabulary — see
 * app/engine/glossary.js), then what THIS part's file says about it, which is the part
 * that can differ between parts and is therefore data. An MCU file that overrides
 * `title:` or `desc:` replaces the vocabulary sentence and keeps its own `notes:`.
 *
 * Returns '' when nothing knows the peripheral, so the panel is exactly what it was
 * before this existed rather than showing an empty card.
 */
function periphIntro(pid) {
  const n = peripheralName(M, pid);
  const P = (M.peripherals || {})[pid] || null;
  const notes = P && P.notes ? String(P.notes).trim().replace(/\s+/g, ' ') : '';
  const clks = typeof periphClocks === 'function' ? periphClocks(pid) : [];
  const sc = typeof spiClock === 'function' ? spiClock(pid) || qspiClock(pid) : null;
  if (!n.title && !n.what && !notes && !clks.length && !sc) return '';
  const tb = typeof timerBits === 'function' ? timerBits(pid) : null;
  const bits = [P && P.category, n.instance ? `unit ${n.instance}` : '', tb ? `${tb.counter}-bit counter` : ''].filter(Boolean);
  const pills = clks.map(c => {
    const val = Number(c.freq.toFixed(4));
    return `<button type="button" class="pi-clkbtn${c.over ? ' over' : ''}" data-clock-node="${attr(c.node)}" title="Open in Clock Configuration">`
      + (c.role ? `<span class="pi-clkrole">${esc(c.role)}</span> ` : '')
      + `<b>${esc(c.label)}</b>`
      + (c.detail ? ` <span class="pi-clkdet">(${esc(c.detail)})</span>` : '')
      + ` \u2014 <span class="pi-clkval">${val} ${esc(c.unit)}</span>`
      + (c.over ? ` \u26a0` : '')
      + `</button>`;
  });
  if (sc) {
    const warn = sc.warnings.length > 0;
    const tip = sc.warnings.join(' \u00b7 ') || (sc.isSlave ? 'Driven by external master' : 'Open clock prescaler');
    pills.push(sc.isSlave
      ? `<button type="button" class="pi-clkbtn" data-focus-param="prescaler" title="${attr(tip)}">`
        + `<span class="pi-clkrole">SCK</span> <b>external</b>`
        + ` <span class="pi-clkdet">(Slave${sc.maxSckMhz ? `, max ${sc.maxSckMhz} MHz` : ''})</span></button>`
      : `<button type="button" class="pi-clkbtn${warn ? ' over' : ''}" data-focus-param="prescaler" title="${attr(tip)}">`
        + `<span class="pi-clkrole">SCK</span> <b>/${sc.div}${sc.hsActive ? ' HS' : ''}</b>`
        + ` \u2014 <span class="pi-clkval">${esc(sc.sckLabel)}</span>`
        + (sc.maxSckMhz ? ` <span class="pi-clkdet">(max ${sc.maxSckMhz} MHz)</span>` : '')
        + (warn ? ` \u26a0` : '')
        + `</button>`);
  }
  const clkHtml = pills.length ? `<div class="pi-clk">${pills.join('')}</div>` : '';
  let notesHtml = '';
  if (notes) {
    if (notes.length > 220) {
      const cut = notes.lastIndexOf(' ', 200);
      const preview = notes.slice(0, cut > 120 ? cut : 200).trimEnd();
      notesHtml = `<details class="pi-notes pi-notes-more"><summary>${esc(preview)}\u2026 <span class="pi-more-lbl">More</span></summary><div class="pi-notes-full">${esc(notes)}</div></details>`;
    } else {
      notesHtml = `<div class="pi-notes">${esc(notes)}</div>`;
    }
  }
  return `<div class="periphintro">`
    + (n.title ? `<div class="pi-name">${esc(n.title)}</div>` : '')
    + (bits.length ? `<div class="pi-cat">${esc(bits.join(' \u00b7 '))}</div>` : '')
    + clkHtml
    + (n.what ? `<div class="pi-what">${esc(n.what)}</div>` : '')
    + notesHtml
    + `</div>`;
}

document.getElementById('mode').addEventListener('click', e => {
  const fp = e.target.closest('[data-focus-param]');
  if (fp) {
    ctab = 'param';
    renderCentre();
    const sel = document.querySelector(`#cbody [data-pn="${fp.dataset.focusParam}"]`);
    if (sel?.closest('tr')?.hidden) {
      document.getElementById('param-search').value = '';
      document.getElementById('param-modified').checked = false;
      let group = sel.closest('tr').previousElementSibling;
      while (group && !group.classList.contains('grp')) group = group.previousElementSibling;
      if (group) paramsClosed.delete(group.dataset.grp);
      filterParameters();
    }
    sel?.focus();
    return;
  }
  const b = e.target.closest('[data-clock-node]'); if (!b) return;
  const tab = document.querySelector('.tab[data-view="clock"]');
  if (tab) tab.click();
  if (U.clockPending) renderClock();
  const target = [...document.querySelectorAll('#clock .cnode')].find(el => el.dataset.id === b.dataset.clockNode);
  if (target) {
    if (target.scrollIntoView) target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    target.classList.remove('flash'); void target.offsetWidth; target.classList.add('flash');
  }
});

function renderCentre() {
  const pid = S.sel, mode = document.getElementById('mode'), body = document.getElementById('cbody');
  const canReset = pid && typeof peripheralModified === 'function' && typeof resetPeripheral === 'function';
  const mod = canReset && peripheralModified(pid);
  const resetBtn = canReset
    ? `<button type="button" class="periph-reset-btn" data-reset-periph="${attr(pid)}"${mod ? '' : ' disabled'} title="Reset ${attr(pid)} to default settings">Reset peripheral</button>`
    : '';
  document.getElementById('ptitle').innerHTML = (pid
    ? `<div class="ptitle-row"><span class="ptitle-txt">${esc(pid)} Mode and Configuration</span>${resetBtn}</div>`
    : 'Select a peripheral')
    + conflictBanner() + resourceBanner() + constraintBanner();
  renderCtabs(pid);
  document.getElementById('param-filter').hidden = true;
  document.getElementById('description').hidden = true;
  if (!pid) {
    mode.innerHTML = `<div class="start-actions" role="group" aria-label="Start configuring">
      <button data-start="tree">Configure peripheral</button><button data-start="pin">Assign pins</button>
      <button data-start="clock">Configure clocks</button><button data-start="open">Open project…</button>
    </div>`;
    for (const button of mode.querySelectorAll('[data-start]')) button.onclick = () => {
      const view = document.getElementById('view-pinout');
      switch (button.dataset.start) {
        case 'tree':
          if (view.classList.contains('tree-hidden')) document.getElementById('toggle-tree').click();
          document.getElementById('tree-search').focus();
          break;
        case 'pin':
          if (innerWidth < 1024) document.getElementById('expand-pin').click();
          document.querySelector('[data-cview="pinout"]').click();
          document.getElementById('pin-search').focus();
          break;
        case 'clock': document.querySelector('[data-view="clock"]').click(); break;
        case 'open': document.getElementById('m-openproj').click(); break;
      }
    };
    body.innerHTML = gpioTable([...new Set([...Object.keys(E.pins), ...Object.keys(S.gpio).filter(p => userLabel(p) && pinExists(p))])]);
    return;
  }
  if (pid === 'NVIC') { mode.innerHTML = periphIntro('NVIC'); renderNvicOverview(mode, body); return; }
  if (pid === 'GPIO') {
    const gres = (E.resourceIssues || []).filter(r => (r.owners || []).includes('GPIO'));
    mode.innerHTML = periphIntro('GPIO')
      + `<div class="hint">GPIO pins set directly on the chip. ${Object.keys(S.manual).length} configured.</div>`
      + gres.map(resIssueRow).join('');
    body.innerHTML = gpioTable(Object.keys(S.manual));
    return;
  }
  const P = M.peripherals[pid], st = S.periph[pid];
  // What the name means and what the block does, before the controls. `P.notes` used to
  // be printed at the BOTTOM of this panel as a `.hint`; it is folded into the intro now
  // so the description reads as one thing rather than two halves a screen apart.
  let h = periphIntro(pid);
  if (E.status[pid] === 'na') h += `<div class="issue">${pid} is not available on ${S.pkg}: none of its pin mappings are bonded out on this package.</div>`;
  for (const s of P.settings || []) {
    const label = s.label || s.name;
    h += `<label>${esc(label)}</label>`;
    if (s.type === 'checkboxes') {
      h += `<div class="checks">` + s.choices.map(c => `<label><input type="checkbox" data-s="${attr(s.name)}" data-c="${attr(c.name)}"${st.settings[s.name].has(c.name) ? ' checked' : ''}> ${esc(c.name)}</label>`).join('') + '</div>';
    } else {
      h += `<select data-s="${attr(s.name)}" aria-label="${attr(s.label || pid + ' ' + s.name)}">` + s.choices.map(c => `<option${st.settings[s.name] === c.name ? ' selected' : ''}>${esc(c.name)}</option>`).join('') + '</select>';
    }
  }
  // `P.notes` is printed by periphIntro() at the top of the panel now, so it is not
  // repeated here. Two copies of the same paragraph, one at each end, was the shape
  // before this change.
  // The supply domains this peripheral governs, from its `pins.supplies:` block. A rail
  // is a hardware fact - which pads carry it, over what voltage, and which OTHER rail it
  // may not exceed - so it comes from the MCU file with a citation per rail rather than
  // being inferred here from the pins' `type:`. Rendered for whichever peripheral
  // declares one, so the app names no part and no peripheral.
  const rails = suppliesOf(pid);
  if (rails.length) {
    h += `<div class="paramhead">Supplies<span class="ro"> ${rails.length}</span></div>`
      + `<table class="rail"><thead><tr><th>Rail</th><th>Pins</th><th>Range</th><th>Notes</th></tr></thead><tbody>`
      + rails.map(s => `<tr><td><b>${esc(s.name)}</b></td>`
        + `<td>${s.pins.length ? esc(s.pins.join(', ')) : '<span class="ro">—</span>'}</td>`
        + `<td>${s.range ? esc(s.range) : '<span class="ro">not stated</span>'}</td>`
        + `<td>${s.note ? esc(s.note) : '<span class="ro">not stated</span>'}`
        + `${s.source ? `<div class="ro src">${esc(s.source)}</div>` : ''}</td></tr>`).join('')
      + `</tbody></table>`;
  }
  if (P.remaps && P.remaps.length > 1) {
    h += `<label for="pin-remap">${P.remap_by_package ? 'Pin location (by package)' : 'Pin remap (AFIO)'}</label><select id="pin-remap" data-remap="1">` + P.remaps.map((r, i) => {
      const missing = Object.values(r.pins).filter(p => !pinExists(p));
      return `<option value="${i}"${st.remap === i ? ' selected' : ''}>${r.name}${missing.length ? '  — missing ' + [...new Set(missing)].join(', ') : ''}</option>`;
    }).join('') + '</select>';
  } else if (isAfMuxed(pid)) {
    // ONE SELECTOR PER SIGNAL, not one for the peripheral. A remap dropdown here would
    // be a control the silicon does not have: these signals move independently, so a
    // single list of combinations could only ever offer a fraction of the legal ones.
    // Only the signals the current settings actually require are shown - a pin picker
    // for a signal nothing has asked for is a choice with no effect.
    const routed = signalPins(pid).pins;
    const req = [...requiredSignals(pid)].filter(sig => signalPinOptions(pid, sig).length).sort();
    if (req.length) {
      h += `<label>Pin per signal (GPIO AF)</label>`;
      for (const sig of req) {
        const opts = signalPinOptions(pid, sig);
        h += `<div class="afrow"><span class="afsig">${esc(sigName(pid, sig))}</span>`
          + `<select data-afsig="${attr(sig)}" aria-label="${attr(pid + ' ' + sig)} pin">` + opts.map(o => {
            const gone = !pinExists(o.pin);
            const cur = E.pins[canon(o.pin)];
            const others = cur ? (cur.claims || []).filter(c => !(c.who === pid && c.rawSig === sig)).map(c => c.signal) : [];
            const note = gone ? ' — not bonded' : others.length ? ` — in use by ${[...new Set(others)].join(', ')}` : '';
            return `<option value="${attr(o.pin)}"${routed[sig] === o.pin ? ' selected' : ''}>`
              + `${esc(o.pin)}${o.af === null ? '' : ` (AF${o.af})`}${esc(note)}</option>`;
          }).join('') + '</select></div>';
      }
    }
  }
  if (pid === 'EXTI' && M.codegen?.exti) {
    for (const { vector, pins } of E.resources.nvic.extiVectors) {
      h += `<div class="hint">${esc(pins.join(', '))} &rarr; ${esc(vector.name)} (NVIC ${vector.enabled ? 'on' : 'off'})</div>`;
    }
  }
  // Shared-resource issues arrive folded into E.issues[pid] as plain text; pull them
  // back out so they read as what they are, and never print the same line twice.
  const mine = (E.resourceIssues || []).filter(r => (r.owners || []).includes(pid));
  const resText = new Set(mine.map(r => r.text));
  for (const m of E.issues[pid] || []) if (!resText.has(m)) h += `<div class="issue">${esc(m)}</div>`;
  h += mine.map(resIssueRow).join('');
  if (!(P.settings || []).length) h += `<div class="hint">No modes for this peripheral.</div>`;
  mode.innerHTML = h;
  // every write goes through the engine so it lands on the undo stack (AGENT-2, 05:12Z)
  mode.querySelectorAll('select[data-s]').forEach(el => el.onchange = () => { setSetting(pid, el.dataset.s, el.value); renderAll(); });
  mode.querySelectorAll('input[data-s]').forEach(el => el.onchange = () => { toggleSetting(pid, el.dataset.s, el.dataset.c, el.checked); renderAll(); });
  const rs = mode.querySelector('select[data-remap]'); if (rs) rs.onchange = () => { setRemap(pid, +rs.value); renderAll(); };
  mode.querySelectorAll('select[data-afsig]').forEach(el =>
    el.onchange = () => { setSignalPin(pid, el.dataset.afsig, el.value); renderAll(); });

  // The DMA controller's own entry is the one place that shows all its channels at
  // once, so the overview hangs off it whatever tabs it happens to have. `M.dma` may be
  // a single controller OBJECT or a LIST of them (CH32H417's two) - `dmaControllers()`
  // is the one place that normalises either shape, so this reads the same regardless
  // of how many controllers the part has, and finds the ONE this peripheral page IS.
  const dmaCtl = (typeof dmaControllers === 'function' ? dmaControllers() : []).find(d => d.controller === pid);
  // With no tabs there is nothing to put here, and an empty panel under a "Configuration"
  // heading reads as something failing to load. Say where the peripheral's settings
  // actually are instead - which for most of these is the Mode panel just above.
  const nothing = (P.settings || []).length
    ? `<div class="empty">Everything ${esc(pid)} has to configure on this part is in the <b>Mode</b> panel above.</div>`
    : `<div class="empty">${esc(pid)} has nothing to configure on this part.</div>`;
  body.innerHTML = ctab === 'gpio' ? gpioTable(periphPins(pid))
    : ctab === 'param' ? paramTable(pid)
      : ctab === 'nvic' ? nvicTable(nvicVectorsOf(pid), { showOwner: false })
        : ctab === 'dma' ? dmaTable(pid)
          : dmaCtl ? '' : nothing;
  if (dmaCtl) body.innerHTML += dmaChannelTable(dmaCtl);
  if (ctab === 'param' && body.querySelector('table.params')) {
    document.getElementById('param-filter').hidden = false;
    document.getElementById('description').hidden = false;
    document.querySelector('#description div').textContent = mode.querySelector('.pi-what')?.textContent || 'Select a parameter for details.';
    filterParameters();
  }
}

