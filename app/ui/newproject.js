// New-project dialog
/* =============================================================================
   New Project — the MCU selector.

   One flat catalogue of PART NUMBERS, searched and filtered, rather than a family
   dropdown with a second list inside it. Every row is something you can actually
   build: a part number on a package, or — for a file with no `variants:` — the MCU
   on one of its packages.

   Nothing here names a part, a family, a package or a core. The facets are COUNTED
   from the loaded files each time the dialog opens, so a new MCU file appears in
   the search, in the family list and in the package list with no UI change at all.
   That is the contract the tree and the Project Manager already keep, and
   `tests/no_part_names.test.js` holds the line.
   ========================================================================== */
const NP = {
  rows: [],                     // the catalogue, built at open
  view: [],                     // what the filters leave
  pick: null,                   // the selected row
  q: '',
  facets: { family: new Set(), pkg: new Set(), core: new Set() },
  minFlash: 0, minSram: 0,
  sort: { key: 'part', dir: 1 },
  named: false,                 // has the user typed their own project name?
  resized: false,               // has the user dragged the resize gripper? (see npRememberSize)
};

/** Count the I/O pins of a package, the way the old dialog did. */
function npIoCount(y, pk) {
  const map = y.packages[pk] || {};
  return Object.entries(map).filter(([n]) => n !== '0')
    .map(([, v]) => Array.isArray(v) ? v[0] : v)
    .filter(p => ((y.pins[p] || {}).type || 'io') === 'io').length;
}

/** Every buildable part across every loaded MCU file, flattened into rows. */
function npCatalogue() {
  const rows = [];
  for (const mcuName of Object.keys(MCU_FILES).sort()) {
    let y;
    try { y = mcuModel(mcuName); } catch (e) { console.warn('New Project: skipping', mcuName, e); continue; }
    if (!y || !y.mcu || !y.packages) continue;
    const m = y.mcu;
    const base = {
      mcu: mcuName, family: m.family || mcuName, core: m.core || '', vendor: m.vendor || '',
      mhz: m.max_sysclk_mhz || null, vdd: Array.isArray(m.vdd_v) ? m.vdd_v : null,
      periphs: Object.keys(y.peripherals || {}).length,
    };
    const variants = m.variants || null;
    if (variants && Object.keys(variants).length) {
      for (const [part, info] of Object.entries(variants)) {
        rows.push({
          ...base, part, variant: part, pkg: info.package,
          flash: info.flash_kb || m.flash_kb || 0, sram: info.sram_kb || m.sram_kb || 0,
          io: npIoCount(y, info.package), temp: info.temp || null,
          board: info.pio_board || null, env: info.pio_env || null,
          note: info.notes || '', geom: !!PACKAGES[info.package],
        });
      }
    } else {
      // No `variants:` — the part IS the MCU, once per package it ships in.
      for (const pk of Object.keys(y.packages)) {
        rows.push({
          ...base, part: mcuName, variant: null, pkg: pk,
          flash: m.flash_kb || 0, sram: m.sram_kb || 0, io: npIoCount(y, pk),
          temp: null, board: null, env: null, note: '', geom: !!PACKAGES[pk],
        });
      }
    }
  }
  return rows;
}

const NP_COLS = [
  { key: 'part', label: 'Part number', get: r => r.part },
  { key: 'mcu', label: 'MCU', get: r => r.mcu },
  { key: 'pkg', label: 'Package', get: r => r.pkg },
  { key: 'flash', label: 'Flash', num: true, get: r => r.flash },
  { key: 'sram', label: 'SRAM', num: true, get: r => r.sram },
  { key: 'io', label: 'I/O', num: true, get: r => r.io },
  { key: 'temp', label: 'Temp', num: true, get: r => r.temp || 0 },
  { key: 'board', label: 'PlatformIO board', get: r => r.board || '' },
];

/** Does a row survive the current search and facets? */
function npMatches(r) {
  const f = NP.facets;
  if (f.family.size && !f.family.has(r.family)) return false;
  if (f.pkg.size && !f.pkg.has(r.pkg)) return false;
  if (f.core.size && !f.core.has(r.core)) return false;
  if (r.flash < NP.minFlash || r.sram < NP.minSram) return false;
  if (!NP.q) return true;
  // Every whitespace-separated term must appear somewhere in the row, so "v006 qfn"
  // finds the QFN parts of that family without an exact-phrase rule to explain.
  const hay = `${r.part} ${r.mcu} ${r.family} ${r.core} ${r.pkg} ${r.vendor} ${r.board || ''}`.toLowerCase();
  return NP.q.toLowerCase().split(/\s+/).filter(Boolean).every(t => hay.includes(t));
}

function npApply() {
  const col = NP_COLS.find(c => c.key === NP.sort.key) || NP_COLS[0];
  NP.view = NP.rows.filter(npMatches).sort((a, b) => {
    const x = col.get(a), y = col.get(b);
    const c = col.num ? (x - y) : String(x).localeCompare(String(y), undefined, { numeric: true });
    return (c || String(a.part).localeCompare(String(b.part), undefined, { numeric: true })) * NP.sort.dir;
  });
  if (!NP.view.includes(NP.pick)) npSelect(NP.view[0] || null, false);
  npRenderTable(); npRenderFacets(); npRenderDetail();
}

function npSelect(row, scroll = true) {
  NP.pick = row;
  if (row && !NP.named) {
    document.getElementById('np-name').value = `${row.part}_${row.pkg}`;
  }
  if (scroll) {
    const el = document.querySelector('#np-table tbody tr.on');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }
}

function npRenderTable() {
  const head = `<thead><tr>${NP_COLS.map(c => {
    const on = NP.sort.key === c.key;
    return `<th data-k="${c.key}" class="${c.num ? 'num' : ''}" title="Sort by ${attr(c.label)}">${esc(c.label)}`
      + `<span class="np-sort">${on ? (NP.sort.dir > 0 ? '▲' : '▼') : ''}</span></th>`;
  }).join('')}</tr></thead>`;
  const body = NP.view.map((r, i) => `<tr data-i="${i}" class="${r === NP.pick ? 'on' : ''}">`
    + `<td><b>${esc(r.part)}</b></td>`
    + `<td class="np-muted">${esc(r.mcu)}</td>`
    + `<td>${esc(r.pkg)}${r.geom ? '' : ' <span class="np-no">no drawing</span>'}</td>`
    + `<td class="num">${r.flash} KB</td><td class="num">${r.sram} KB</td><td class="num">${r.io}</td>`
    + `<td class="num">${r.temp ? r.temp + ' °C' : '<span class="np-muted">—</span>'}</td>`
    + `<td>${r.board ? esc(r.board) : '<span class="np-no">none</span>'}</td></tr>`).join('');
  const table = document.getElementById('np-table');
  table.innerHTML = head + (NP.view.length ? `<tbody>${body}</tbody>` : '');
  document.getElementById('np-count').textContent =
    `${NP.view.length} of ${NP.rows.length} part${NP.rows.length === 1 ? '' : 's'}`;
  const wrap = document.getElementById('np-tablewrap');
  const old = wrap.querySelector('.np-empty');
  if (old) old.remove();
  if (!NP.view.length) {
    const d = document.createElement('div');
    d.className = 'np-empty';
    d.textContent = 'No part matches. Clear a filter, or widen the search.';
    wrap.appendChild(d);
  }
  table.querySelectorAll('th').forEach(th => th.onclick = () => {
    const k = th.dataset.k;
    NP.sort = { key: k, dir: NP.sort.key === k ? -NP.sort.dir : 1 };
    npApply();
  });
  table.querySelectorAll('tbody tr').forEach(tr => {
    tr.onclick = () => { npSelect(NP.view[+tr.dataset.i], false); npRenderTable(); npRenderDetail(); };
    tr.ondblclick = () => { npSelect(NP.view[+tr.dataset.i], false); npCreate(); };
  });
}

/**
 * The facets, counted from the catalogue on every render.
 *
 * A count is taken against the OTHER filters with this group's own lifted: ticking a
 * second package should say how many parts that ADDS, not zero because the first
 * package already excluded them. A value that leads nowhere is dropped rather than
 * shown as a dead 0, and a group with only one value is not shown at all — it would
 * be a control that cannot change the result, which this app does not ship.
 */
function npRenderFacets() {
  const groups = [
    { key: 'family', label: 'Family', of: r => r.family },
    { key: 'pkg', label: 'Package', of: r => r.pkg },
    { key: 'core', label: 'Core', of: r => r.core },
  ];
  let h = '';
  for (const g of groups) {
    const chosen = NP.facets[g.key];
    const save = NP.facets;
    NP.facets = { ...NP.facets, [g.key]: new Set() };
    const counts = new Map();
    for (const r of NP.rows) if (npMatches(r)) {
      const v = g.of(r); if (v) counts.set(v, (counts.get(v) || 0) + 1);
    }
    NP.facets = save;
    const values = [...counts.keys()].sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
    if (values.length < 2 && !chosen.size) continue;
    h += `<h4>${esc(g.label)}</h4>` + values.map(v =>
      `<label title="${attr(v)}"><input type="checkbox" data-f="${g.key}" value="${attr(v)}"${chosen.has(v) ? ' checked' : ''}>`
      + `<span>${esc(v)}</span><span class="np-n">${counts.get(v)}</span></label>`).join('');
  }
  h += `<h4>Memory</h4>`
    + `<div class="np-range"><label for="np-flash">Flash ≥</label><input id="np-flash" type="number" min="0" step="1" value="${NP.minFlash || ''}" placeholder="KB"></div>`
    + `<div class="np-range"><label for="np-sram">SRAM ≥</label><input id="np-sram" type="number" min="0" step="1" value="${NP.minSram || ''}" placeholder="KB"></div>`;
  const any = NP.q || NP.minFlash || NP.minSram || groups.some(g => NP.facets[g.key].size);
  h += `<button class="np-clear" id="np-clear"${any ? '' : ' disabled'}>Clear filters</button>`;
  const box = document.getElementById('np-facets');
  box.innerHTML = h;
  box.querySelectorAll('input[data-f]').forEach(cb => cb.onchange = () => {
    const set = NP.facets[cb.dataset.f];
    if (cb.checked) set.add(cb.value); else set.delete(cb.value);
    npApply();
  });
  const fl = box.querySelector('#np-flash'), sr = box.querySelector('#np-sram');
  fl.oninput = () => { NP.minFlash = +fl.value || 0; npApply(); };
  sr.oninput = () => { NP.minSram = +sr.value || 0; npApply(); };
  const clr = box.querySelector('#np-clear');
  if (clr) clr.onclick = () => {
    NP.q = ''; document.getElementById('np-q').value = '';
    NP.minFlash = NP.minSram = 0;
    for (const g of groups) NP.facets[g.key].clear();
    npApply();
  };
}

/** The selected part, spelled out — including what it will NOT be able to do. */
function npRenderDetail() {
  const r = NP.pick, box = document.getElementById('np-detail');
  document.getElementById('np-create').disabled = !r;
  if (!r) { box.innerHTML = '<span>Nothing selected.</span>'; return; }
  const bits = [
    `<b>${esc(r.part)}</b>`,
    esc(r.pkg) + (r.geom ? '' : ' <span class="np-no">(no drawing for this package)</span>'),
    `${r.flash} KB flash`, `${r.sram} KB SRAM`, `${r.io} I/O`,
  ];
  if (r.temp) bits.push(`${r.temp} °C`);
  if (r.core) bits.push(esc(r.core));
  if (r.mhz) bits.push(`max ${r.mhz} MHz`);
  if (r.vdd) bits.push(`${r.vdd[0]}–${r.vdd[1]} V`);
  bits.push(`${r.periphs} peripherals`);
  bits.push(r.board
    ? `PlatformIO <b>${esc(r.board)}</b>${r.env ? ` · env <b>${esc(r.env)}</b>` : ''}`
    : `<span class="np-no">no PlatformIO board — no project can be generated for this part number</span>`);
  if (r.note) bits.push(`<span class="np-muted">${esc(r.note)}</span>`);
  box.innerHTML = bits.map(b => `<span>${b}</span>`).join('');
}

function openNewProject() {
  NP.opener = document.activeElement;
  NP.rows = npCatalogue();
  NP.pick = null; NP.named = false;
  // Start on the part that is loaded, so "New project" on the part you are already
  // looking at is one keystroke rather than a search.
  npApply();
  const here = M && NP.view.find(r => r.mcu === M.mcu.name && r.pkg === S.pkg && (!PROJECT.variant || r.variant === PROJECT.variant));
  if (here) { npSelect(here, false); npRenderTable(); npRenderDetail(); }
  document.getElementById('newproj').classList.add('show');
  npRestoreSize();
  const q = document.getElementById('np-q');
  q.value = NP.q;
  q.focus();
  document.querySelector('#np-table tbody tr.on')?.scrollIntoView?.({ block: 'nearest' });
}
function npClose() {
  npRememberSize();
  document.getElementById('newproj').classList.remove('show');
  NP.opener?.focus();
  if (document.activeElement === document.body) document.querySelector('.menubar summary').focus();
}
function npCreate() {
  const r = NP.pick;
  if (!NP.view.includes(r)) { toast('Pick a part first'); return; }
  if (!confirmReplaceProject()) return;
  loadMcu(MCU_FILES[r.mcu]);
  setPackage(r.pkg);
  clearHistory();
  setProject({ name: document.getElementById('np-name').value.trim() || 'Untitled', variant: r.variant, dirty: false, warnings: [] });
  syncMcuUi();
  npClose(); updateCrumb(); renderAll(true);
  toast(`New project: ${PROJECT.name} — ${r.part} on ${r.pkg}`);
}

/* The dialog is resizable, and the size is worth keeping: someone who widened it to
   read the part numbers should not have to do it again next time. Same storage
   pattern as the theme, and the same try/catch — private mode throws on file://.

   Only a size the user CHOSE is remembered. Storing the size of every close would
   freeze the responsive `min(1080px, 94vw)` into fixed pixels the first time the
   dialog is opened in a small window, and it would then stay small on a large
   monitor for ever — which is the opposite of what "remember my size" should mean.
   The only way to trigger CSS `resize` is a drag that starts on the bottom-right
   gripper, so that is what is watched. */
function npRememberSize() {
  if (!NP.resized) return;
  const d = document.getElementById('np-dlg');
  try { localStorage.setItem('wchcube.newproj.size', JSON.stringify({ w: d.offsetWidth, h: d.offsetHeight })); }
  catch (e) { /* private mode */ }
}
document.getElementById('np-dlg').addEventListener('pointerdown', e => {
  const r = e.currentTarget.getBoundingClientRect();
  if (r.right - e.clientX < 22 && r.bottom - e.clientY < 22) NP.resized = true;
});
function npRestoreSize() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem('wchcube.newproj.size') || 'null'); } catch (e) { /* private mode */ }
  const d = document.getElementById('np-dlg');
  // Nothing stored: hand the dialog back to the responsive rule rather than leaving
  // inline pixels from an earlier open in this session.
  if (!s || !s.w || !s.h) { d.style.width = d.style.height = ''; return; }
  // Clamp to the window it is restored INTO: a size saved on a 4K monitor must not
  // open off-screen on a laptop.
  d.style.width = Math.min(s.w, Math.round(innerWidth * 0.97)) + 'px';
  d.style.height = Math.min(s.h, Math.round(innerHeight * 0.94)) + 'px';
}

document.getElementById('np-q').oninput = e => { NP.q = e.target.value; npApply(); };
document.getElementById('np-name').oninput = () => { NP.named = true; };
document.getElementById('np-cancel').onclick = npClose;
document.getElementById('np-create').onclick = npCreate;
// Click the backdrop to dismiss — but only a click that STARTED there, or a drag
// that ends on the backdrop (resizing, or selecting a part number) closes it.
document.getElementById('newproj').onmousedown = e => { if (e.target.id === 'newproj') npClose(); };
// The list is navigable from the search box without touching the mouse.
document.getElementById('newproj').addEventListener('keydown', e => {
  if (e.key === 'Tab') {
    const controls = [...e.currentTarget.querySelectorAll('input:enabled,button:enabled,select:enabled,[tabindex="0"]')]
      .filter(el => !el.closest('[hidden]'));
    const first = controls[0], last = controls.at(-1);
    if (e.target === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
    return;
  }
  if (e.key === 'Escape') { e.preventDefault(); npClose(); return; }
  if (e.key === 'Enter' && !e.target.matches('button')) { e.preventDefault(); npCreate(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  if (e.target.matches('input[type=number]')) return;      // the spinner owns the arrows
  e.preventDefault();
  const i = NP.view.indexOf(NP.pick);
  const j = i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1);
  const next = NP.view[Math.max(0, Math.min(NP.view.length - 1, j))];
  if (next) { npSelect(next); npRenderTable(); npRenderDetail(); }
});
document.getElementById('m-new').onclick = openNewProject;
document.getElementById('m-save').onclick = saveProject;
document.getElementById('m-openproj').onclick = () => document.getElementById('projinput').click();
document.getElementById('projinput').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  f.text().then(t => {
    if (applyProjectFile(t) && !PROJECT.warnings.length) toast(`Opened ${f.name}`);
  }).catch(err => alert('Could not open project: ' + err.message));
  e.target.value = '';
};
window.addEventListener('beforeunload', e => { if (PROJECT.dirty) { e.preventDefault(); e.returnValue = ''; } });

