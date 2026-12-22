// ---------- 7c. keyboard shortcuts -------------------------------------------
// Read off the handlers themselves, not from memory: every row below is a key this
// file actually binds. Press ? to see it.
const SHORTCUTS = [
  ['Project', [
    [['Ctrl', 'N'], 'New project'],
    [['Ctrl', 'O'], 'Open project'],
    [['Ctrl', 'Shift', 'S'], 'Save as'],
    [['Ctrl', 'G'], 'Generate'],
    [['Ctrl', 'S'], 'Save project'],
    [['Ctrl', 'Z'], 'Undo the last change'],
    [['Ctrl', 'Y'], 'Redo'],
    [['Ctrl', 'Shift', 'Z'], 'Redo, the other spelling'],
  ]],
  ['Chip', [
    [['←', '→', '↑', '↓'], 'Move the focus from pin to pin'],
    [['Enter'], 'Open the signal picker on the focused pin'],
    [['L'], 'Set or edit that pin\u2019s user label'],
    [['Del'], 'Reset the focused pin'],
    [['Esc'], 'Close the picker, the menu or the label editor'],
    [['Wheel'], 'Zoom; drag to pan'],
  ]],
  ['Finding things', [
    [['Ctrl', 'F'], 'Find in the current view'],
    [['Ctrl', 'Shift', 'F'], 'Search workspace'],
    [['Ctrl', 'Shift', 'P'], 'Command palette'],
    [['Ctrl', 'B'], 'Toggle peripherals'],
    [['Ctrl', 'J'], 'Toggle bottom panel'],
    [['Ctrl', 'Shift', 'M'], 'Problems'],
    [['F4'], 'Expand or restore Pinout'],
    [['F11'], 'Full screen'],
    [['↓', '↑'], 'Walk the pin-search results'],
    [['Enter'], 'Jump to the highlighted result'],
    [['Esc'], 'Close the result list, then clear the box'],
  ]],
  ['This dialog', [
    [['F1', '?'], 'Open this list'],
    [['Esc'], 'Close it'],
  ]],
];

function closeKeysHelp() {
  const d = document.getElementById('keyshelp');
  if (d) { d.remove(); if (U.keysBack && U.keysBack.focus) U.keysBack.focus(); }
}
function openKeysHelp() {
  if (document.getElementById('keyshelp')) { closeKeysHelp(); return; }
  U.keysBack = document.activeElement;
  const keys = list => list.map(k => `<kbd>${esc(k)}</kbd>`).join(' ');
  const col = group => `<h4>${esc(group[0])}</h4><dl>` +
    group[1].map(([k, what]) => `<dt>${keys(k)}</dt><dd>${esc(what)}</dd>`).join('') + '</dl>';
  const d = document.createElement('div');
  d.className = 'keyshelp'; d.id = 'keyshelp';
  d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-label', 'Keyboard shortcuts');
  d.innerHTML = `<div class="sheet"><h3>Keyboard shortcuts<button title="Close" aria-label="Close">\u00d7</button></h3>` +
    `<div class="cols"><div>${SHORTCUTS.slice(0, 2).map(col).join('')}</div>` +
    `<div>${SHORTCUTS.slice(2).map(col).join('')}</div></div>` +
    `<div class="foot">Shortcuts stay out of your way while you are typing: none of them fire inside a text box, a dropdown or a dialog.</div></div>`;
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('h3 button')) closeKeysHelp(); });
  document.body.appendChild(d);
  const btn = d.querySelector('h3 button'); if (btn) btn.focus();
}
window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('keyshelp')) { e.preventDefault(); closeKeysHelp(); return; }
  if (e.key !== '?') return;
  const el = e.target, tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || el.isContentEditable) return;
  if (document.querySelector('.modal.show, dialog[open]')) return;
  e.preventDefault();
  openKeysHelp();
});

// ---------- 8. glue -----------------------------------------------------------
let lastConflicts = '';
function renderAll(fit) {
  const focused = document.activeElement;
  const editor = focused?.matches('.centre input,.centre select,#pm-config input') && focused.closest('.centre,#pm-config');
  compute();
  trackConfiguration();
  updateCrumb();
  syncShellSelectors();
  renderTree(); renderCentre(); renderChip(); renderClock(); renderTimers(); renderPioc(); renderProjectManager(); renderTools();
  renderIssuesBar();
  renderWorkspaceStatus();
  if (editor && !focused.isConnected && Object.keys(focused.dataset).length) {
    const next = [...editor.querySelectorAll(focused.localName)].find(el =>
      Object.keys(focused.dataset).every(k => el.dataset[k] === focused.dataset[k]));
    next?.focus({ preventScroll: true });
  }
  if (fit) fitChip();
  const key = E.conflicts.join('|');
  if (key && key !== lastConflicts) toast('⚠ Pin conflict: ' + E.conflicts.join(' · '));
  lastConflicts = key;
}
function toast(msg, ms = 2200) { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms); }

document.querySelectorAll('.tab[data-view]').forEach(b => b.onclick = () => {
  maximizeDock(false);
  if (b.dataset.view === 'pm' && dock.dataset.open === 'code') showDock('');
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + b.dataset.view));
  document.querySelectorAll('.tab[data-view]').forEach(x => x.setAttribute('aria-selected', String(x === b)));
  // Text measured while the view was hidden comes back 0, so a repaint made from
  // another tab leaves the chip unfitted. Re-fit on the way in; it is idempotent.
  if (b.dataset.view === 'pinout') { fitSvgTexts(svg); fitChip(); }
  // The preview regenerates from the CURRENT configuration every time the tab is
  // entered, so it can never show C for a configuration the user has since changed.
  if (b.dataset.view === 'pm') renderProjectManager();
  if (b.dataset.view === 'tools') renderTools();
  if (b.dataset.view === 'timers') renderTimers();
  if (b.dataset.view === 'pioc') renderPioc();
});
document.getElementById('pkgsel').onchange = e => {
  closePicker();
  const dropped = setPackage(e.target.value);   // engine: keeps what still exists
  renderAll(true);
  const msgs = [];
  if (dropped.length) msgs.push(`not bonded on ${S.pkg}: ${dropped.join(', ')}`);
  const warn = Object.keys(E.issues).length; if (warn) msgs.push(`${warn} peripheral${warn > 1 ? 's' : ''} with issues`);
  if (msgs.length) toast(msgs.join(' — '));
};
document.getElementById('m-open').onclick = () => document.getElementById('fileinput').click();
document.getElementById('fileinput').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  f.text().then(t => {
    try {
      if (!openMcu(t)) return;
      registerMcuFile(t);
      if (![...ms.options].some(o => o.value === M.mcu.name)) { const o = document.createElement('option'); o.value = o.textContent = M.mcu.name; ms.appendChild(o); }
      ms.value = M.mcu.name;
      toast(`Loaded ${f.name}`);
    } catch (err) { alert('Could not load: ' + err.message); }
  });
  e.target.value = '';
};
document.getElementById('m-reset').onclick = () => {
  if (!confirm('Reset all pin and peripheral settings?')) return;
  const pk = S.pkg, saved = snapshots.saved;
  loadMcu(M._src); setPackage(pk); syncMcuUi();
  snapshots.saved = saved;
  PROJECT.dirty = true; renderAll(true);
};
document.getElementById('m-keys').onclick = openKeysHelp;
document.getElementById('m-help').onclick = () => alert('WCHCube\n\n• Click a pin → choose a GPIO mode or an alternate function.\n• Right-click a pin → user label, reset, copy name.\n• Arrow keys move between pins, Enter opens the picker, L sets a label, Del resets.\n• "Only modified" hides every pin without a signal or a label.\n• Left tree → configure peripheral modes and AFIO remap; the orange badge counts conflicts.\n• Orange pin = two signals want the same pin. Click a signal in the banner to jump to its peripheral.\n• ⊘ = peripheral has no usable pin mapping on this package.\n• Open MCU file… loads any YAML in the same format as data/mcus/*.yaml.');
const ms = document.getElementById('mcusel');
for (const k of Object.keys(MCU_FILES)) { const o = document.createElement('option'); o.value = k; o.textContent = k; ms.appendChild(o); }
ms.onchange = () => { if (!openMcu(MCU_FILES[ms.value])) ms.value = M.mcu.name; };
/**
 * Which part opens on a cold start. It used to be whichever name sorted first, which
 * made it CH32V005 — a part DERIVED from CH32V006 through `inherits:`, with TKEY and
 * TIM3 removed. Nobody means "the cut-down variant" by "the default part".
 *
 * Order: an MCU file that says `mcu.default: true`; else the first part that is neither
 * derived (`inherits:`) nor a test fixture (`mcu.fixture: true`); else the first file.
 * Every step reads the data, so a new part changes the answer without changing this code.
 */
function defaultMcuName() {
  const names = Object.keys(MCU_FILES).sort();
  const head = {};
  for (const n of names) {
    try { head[n] = (jsyaml.load(MCU_FILES[n]) || {}).mcu || {}; } catch (e) { head[n] = {}; }
  }
  return names.find(n => head[n].default === true)
    || names.find(n => !head[n].inherits && !head[n].fixture)
    || names[0];
}
openMcu(MCU_FILES[defaultMcuName()]);
