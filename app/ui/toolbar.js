// Undo / redo affordance. The keyboard shortcuts live in section 8; AGENT-2, please
// point that handler at runHistory() so there is one implementation.
function runHistory(wantRedo) {
  const label = wantRedo ? redo() : undo();
  if (!label) { toast(wantRedo ? 'Nothing to redo' : 'Nothing to undo'); return; }
  closeCtx(); closePicker();
  document.getElementById('pkgsel').value = S.pkg;     // undo can move the package
  renderAll();
  toast(`${wantRedo ? 'Redo' : 'Undo'}: ${label}`);
}
function syncHistoryButtons() {
  const u = document.getElementById('m-undo'), r = document.getElementById('m-redo');
  if (!u || !r) return;
  u.disabled = !canUndo(); r.disabled = !canRedo();
  u.title = canUndo() ? `Undo ${undoLabel()}  (Ctrl+Z)` : 'Nothing to undo';
  r.title = canRedo() ? `Redo ${redoLabel()}  (Ctrl+Y)` : 'Nothing to redo';
  u.setAttribute('aria-label', u.title); r.setAttribute('aria-label', r.title);
}
document.getElementById('m-undo').onclick = () => runHistory(false);
document.getElementById('m-redo').onclick = () => runHistory(true);

(() => {
  const view = document.getElementById('view-pinout');
  const layout = document.getElementById('workspace-layout');
  const expand = document.getElementById('expand-pin');
  const treeButton = document.getElementById('toggle-tree');
  let custom, hideTree;
  const compact = window.matchMedia?.('(max-width: 1279px)');
  function saveLayout() {
    try { localStorage.setItem('wchcube.layout', JSON.stringify({ name: layout.value, custom, hideTree })); }
    catch (err) { toast(`Cannot save layout: ${err.message}`); }
  }
  function syncTree() {
    const hidden = hideTree ?? !!compact?.matches;
    view.classList.toggle('tree-hidden', hidden);
    treeButton.setAttribute('aria-pressed', String(!hidden && !view.classList.contains('expanded')));
  }
  compact?.addEventListener('change', syncTree);
  treeButton.onclick = () => {
    document.querySelector('[data-view="pinout"]').click();
    hideTree = !view.classList.contains('expanded') && !view.classList.contains('tree-hidden');
    if (view.classList.contains('expanded')) expand.click();
    syncTree(); saveLayout(); fitChip();
  };
  function applyLayout() {
    const name = layout.value;
    const c = name === 'custom' ? custom : null;
    view.classList.toggle('swapped', c ? c.swap : name === 'pin');
    view.style.setProperty('--tree', c ? `${c.tree}%` : '');
    const width = c ? c.editor : { pin: 31, config: 49 }[name];
    view.style.setProperty('--editor', width ? `${width}%` : '');
    view.classList.remove('expanded');
    expand.textContent = 'Expand';
    expand.setAttribute('aria-pressed', 'false');
    syncTree();
    if (typeof E !== 'undefined' && E) fitChip();
  }
  function customize(tree, editor, swap) {
    const left = Math.min(28, Math.max(16, tree));
    custom = { tree: left, editor: Math.min(100 - left - 26, Math.max(30, editor)), swap };
    layout.querySelector('[value="custom"]').disabled = false;
    layout.value = 'custom';
    applyLayout();
    saveLayout();
  }
  layout.onchange = () => { applyLayout(); saveLayout(); };
  const reset = () => { hideTree = undefined; layout.value = 'expert'; layout.onchange(); };
  try {
    const saved = JSON.parse(localStorage.getItem('wchcube.layout') || '{}');
    const c = saved.custom;
    if (c && Number.isFinite(c.tree) && Number.isFinite(c.editor) && typeof c.swap === 'boolean' &&
        c.tree >= 16 && c.tree <= 28 && c.editor >= 30 && c.editor <= 74 - c.tree) {
      custom = c;
      layout.querySelector('[value="custom"]').disabled = false;
    }
    if (typeof saved.hideTree === 'boolean') hideTree = saved.hideTree;
    if (['expert', 'pin', 'config'].includes(saved.name) || (custom && saved.name === 'custom')) layout.value = saved.name;
  } catch (err) { toast(`Cannot restore layout: ${err.message}`); }
  applyLayout();
  document.getElementById('reset-layout').onclick = reset;
  const tree = view.querySelector('.tree'), editor = view.querySelector('.centre');
  document.getElementById('swap-panels').onclick = () => {
    document.querySelector('[data-view="pinout"]').click();
    if (view.classList.contains('expanded')) applyLayout();
    customize(tree.offsetWidth * 100 / view.clientWidth, editor.offsetWidth * 100 / view.clientWidth, !view.classList.contains('swapped'));
  };
  for (const panel of [tree, editor]) {
    const grip = document.createElement('div');
    grip.className = 'divider';
    grip.ondblclick = reset;
    grip.onpointerdown = e => grip.setPointerCapture(e.pointerId);
    grip.onpointermove = e => {
      if (!grip.hasPointerCapture(e.pointerId)) return;
      const x = 100 * (e.clientX - view.getBoundingClientRect().left) / view.clientWidth;
      const swap = view.classList.contains('swapped'), left = tree.offsetWidth * 100 / view.clientWidth;
      if (panel === tree) customize(x, editor.offsetWidth * 100 / view.clientWidth, swap);
      else customize(left, swap ? 100 - x : x - left, swap);
    };
    panel.appendChild(grip);
  }
  expand.onclick = () => {
    if (!view.classList.contains('active')) document.querySelector('[data-view="pinout"]').click();
    const full = view.classList.toggle('expanded');
    expand.textContent = full ? 'Restore' : 'Expand';
    expand.setAttribute('aria-pressed', String(full));
    syncTree();
    fitChip();
  };
  const menus = document.querySelectorAll('.menubar details');
  document.getElementById('reset-selected').onclick = () => document.querySelector('[data-reset-periph]')?.click();
  for (const menu of menus) menu.addEventListener('toggle', () => {
    if (!menu.open) return;
    for (const other of menus) if (other !== menu) other.open = false;
    for (const b of menu.querySelectorAll('[data-command]')) b.disabled = document.getElementById(b.dataset.command).disabled;
    document.getElementById('reset-selected').disabled = !document.querySelector('[data-reset-periph]:enabled');
  });
  document.addEventListener('click', e => {
    for (const menu of menus) if (!menu.contains(e.target) || e.target.closest('button')) menu.open = false;
    const command = e.target.closest('[data-command]');
    if (command) document.getElementById(command.dataset.command).click();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    for (const menu of menus) if (menu.open) { menu.open = false; menu.querySelector('summary').focus(); }
  });
})();

function filterIssues() {
  const severity = document.getElementById('issue-severity').value;
  const query = document.getElementById('issue-query').value.trim().toLowerCase();
  for (const row of document.querySelectorAll('#issues-pop .iss-row')) {
    row.hidden = (severity && !row.classList.contains(severity)) || !row.textContent.toLowerCase().includes(query);
  }
}
document.querySelector('#issues-pop .iss-head').addEventListener('input', filterIssues);
function renderIssuesBar() {
  const btn = document.getElementById('issues-btn');
  const pop = document.getElementById('issues-pop');
  if (!btn || !pop || !E) return;
  const pinConfs = E.conflictList || [];
  const resIssues = workspaceIssues();
  const resConfs = resIssues.filter(i => i.severity === 'conflict');
  const resWarns = resIssues.filter(i => i.severity !== 'conflict');
  const nConf = pinConfs.length + resConfs.length;
  const nWarn = resWarns.length;
  if (!nConf && !nWarn) {
    btn.hidden = true;
    pop.querySelector('.iss-list').textContent = 'No configuration problems.';
    return;
  }
  const parts = [];
  if (nConf) parts.push(`${nConf} conflict${nConf > 1 ? 's' : ''}`);
  if (nWarn) parts.push(`${nWarn} warning${nWarn > 1 ? 's' : ''}`);
  btn.hidden = false;
  btn.className = `issues-btn ${nConf ? 'bad' : 'warn'}`;
  btn.textContent = `Problems: ${parts.join(' \u00b7 ')}`;
  btn.title = 'Show all configuration conflicts and warnings';

  const rows = [];
  for (const c of pinConfs) {
    const owners = [...new Set(c.owners || [])];
    const btns = owners.map(o => `<button type="button" class="iss-jump" data-iss-jump="${attr(o)}">${esc(o)}</button>`).join('');
    let reassign = '';
    if (typeof freePinForSignal === 'function' && c.claims) {
      for (const cl of c.claims) {
        if (cl.who === 'GPIO' || !cl.rawSig) continue;
        const alt = freePinForSignal(cl.who, cl.rawSig);
        if (alt) {
          reassign = `<button type="button" class="iss-fix" data-iss-reassign-pid="${attr(cl.who)}" data-iss-reassign-sig="${attr(cl.rawSig)}" data-iss-reassign-pin="${attr(alt)}">Move ${esc(cl.signal)} \u2192 ${esc(alt)}</button>`;
          break;
        }
      }
    }
    rows.push(`<div class="iss-row bad"><span class="iss-ico" aria-hidden="true">\u26d4</span><span class="iss-txt"><b>${esc(c.pin)}</b>: pin conflict (${esc(c.claims ? c.claims.map(x => x.label || x.signal).join(' / ') : owners.join(' / '))})</span><span class="iss-act">${reassign}${btns}</span></div>`);
  }
  resIssues.forEach((iss, idx) => {
    const bad = iss.severity === 'conflict';
    const owners = [...new Set(iss.owners || [])];
    const jump = iss.view ? `<button type="button" class="iss-jump" data-issue-view="${idx}">${iss.view === 'clock' ? 'Clocks' : 'Project Settings'}</button>`
      : owners.map(o => `<button type="button" class="iss-jump" data-iss-jump="${attr(o)}">${esc(o)}</button>`).join('');
    const local = owners.length === 1 && ['param', 'channelParam'].includes(iss.fix?.op);
    const fix = iss.fix ? `<button type="button" class="iss-fix" data-iss-fix="${idx}" data-review="${!local}">${local ? esc(iss.fix.label || 'Fix') : 'Review…'}</button>` : '';
    rows.push(`<div class="iss-row ${bad ? 'bad' : 'warn'}"><span class="iss-ico" aria-hidden="true">${bad ? '\u26d4' : '\u26a0'}</span><span class="iss-txt">${esc(iss.text)}</span><span class="iss-act">${fix}${jump}</span></div>`);
  });
  pop.querySelector('.iss-list').innerHTML = rows.join('');
  filterIssues();
}
(() => {
  const btn = document.getElementById('issues-btn');
  const pop = document.getElementById('issues-pop');
  if (!btn || !pop) return;
  btn.onclick = () => showDock('problems');
  pop.onclick = ev => {
    const link = ev.target.closest('[data-issue-view]');
    if (link) {
      const issue = workspaceIssues()[Number(link.dataset.issueView)];
      if (issue.file) { PM.pick = issue.file; compareFiles.value = 'preview'; }
      document.querySelector(`.tab[data-view="${issue.view}"]`).click();
      if (issue.node) clockReveal(issue.node);
      else document.querySelector(issue.view === 'clock' ? '#clock .over' : '#pm-code .error')?.scrollIntoView?.({ block: 'center' });
      return;
    }
    const reassignBtn = ev.target.closest('button[data-iss-reassign-pid]');
    if (reassignBtn) {
      setSignalPin(reassignBtn.dataset.issReassignPid, reassignBtn.dataset.issReassignSig, reassignBtn.dataset.issReassignPin);
      renderAll();
      return;
    }
    const fixBtn = ev.target.closest('button[data-iss-fix]');
    if (fixBtn) {
      const iss = (E.resourceIssues || [])[Number(fixBtn.dataset.issFix)];
      if (iss && iss.fix) {
        if (fixBtn.dataset.review === 'true' && !confirm(`${(iss.owners || []).join(', ')}\n${iss.text}\n\n${iss.fix.label}\nApply this change?`)) return;
        applyFix(iss.fix); renderAll();
      }
      return;
    }
    const jumpBtn = ev.target.closest('button[data-iss-jump]');
    if (jumpBtn) {
      const pid = jumpBtn.dataset.issJump;
      if (pid && (pid === 'GPIO' || pid === 'NVIC' || M.peripherals[pid])) {
        showInspector(pid);
        document.querySelector('#mode input[data-c], #mode select[data-s]')?.focus();
      }
    }
  };
})();

(() => {
  const theme = document.getElementById('m-theme');
  const system = window.matchMedia?.('(prefers-color-scheme: dark)');
  function applyTheme() {
    const dark = theme.value === 'dark' || (theme.value === 'system' && system?.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    if (M && E) { renderChip(); if (U.cview === 'system') renderSystem(); }
  }
  try {
    const saved = localStorage.getItem('wchcube.theme');
    if (saved === 'light' || saved === 'dark') theme.value = saved;
  } catch (e) { console.warn('Cannot read color theme:', e.message); }
  theme.onchange = () => {
    applyTheme();
    try { localStorage.setItem('wchcube.theme', theme.value); }
    catch (e) { toast(`Cannot save color theme: ${e.message}`); }
  };
  system?.addEventListener('change', () => { if (theme.value === 'system') applyTheme(); });
  applyTheme();
})();

// Pin search. Matches the pin name, the signal on it, its user label and any
// alternate function it could carry. Non-matching pins fade so the hits stand out.
function pinMatches(name, q) {
  if (!q) return false;
  const info = E.pins[name];
  return name.toLowerCase().includes(q)
    || groupOf(name).some(n => n.toLowerCase().includes(q))
    || (info && info.label.toLowerCase().includes(q))
    || userLabel(name).toLowerCase().includes(q)
    || (M._pinSignals[name] || []).some(s => sigName(s.periph, s.signal).toLowerCase().includes(q));
}
// ---- orientation and export -------------------------------------------------
function syncOrientation() {
  document.getElementById('c-rot').classList.toggle('on', !!(U.rot & 3));
  const flip = document.getElementById('c-flip');
  flip.classList.toggle('on', U.flip);
  flip.setAttribute('aria-pressed', String(U.flip));
  flip.textContent = `${U.flip ? 'Bottom' : 'Top'} · ${U.rot * 90}°`;
  document.getElementById('bottom-view').hidden = !U.flip;
}
function setOrientation(patch) {
  Object.assign(U, patch);
  syncOrientation();
  U.autoFit = true;                                  // the drawing changed shape
  renderChip();
  fitChip();
}
const layers = document.getElementById('layers');
layers.addEventListener('change', e => {
  const key = e.target.dataset.layer;
  if (key) svg.classList.toggle('hide-' + key, !e.target.checked);
  else if (e.target.id === 'dim-unused') svg.classList.toggle('dim-unused', e.target.checked);
  if (U.autoFit) fitChip();
});
document.addEventListener('click', e => { if (!layers.contains(e.target)) layers.open = false; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') layers.open = false; });
document.getElementById('c-rot').onclick = () => {
  setOrientation({ rot: (U.rot + 1) & 3 });
  toast(`Package rotated ${U.rot * 90}\u00b0${U.flip ? ', mirrored' : ''}`);
};
document.getElementById('c-flip').onclick = () => {
  setOrientation({ flip: !U.flip });
  toast(U.flip ? 'Package mirrored' : 'Mirror off');
};

// The drawing is styled by the page stylesheet, so an exported file has to carry
// it. Embedding the whole sheet keeps the export identical to what is on screen -
// including the current theme - instead of a second copy of the colours that can
// drift away from the app's.
function exportSvg() {
  const src = document.getElementById('svg');
  const box = rootBox();
  const pad = 12;
  const out = src.cloneNode(true);
  const root = out.querySelector('#root');
  if (root) root.setAttribute('transform', `translate(${pad - box.x},${pad - box.y})`);
  out.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  out.setAttribute('width', Math.ceil(box.width + pad * 2));
  out.setAttribute('height', Math.ceil(box.height + pad * 2));
  out.setAttribute('viewBox', `0 0 ${Math.ceil(box.width + pad * 2)} ${Math.ceil(box.height + pad * 2)}`);
  const theme = document.documentElement.getAttribute('data-theme');
  if (theme) out.setAttribute('data-theme', theme);
  out.querySelectorAll('.pin').forEach(g => {         // interaction classes mean nothing in a file
    const title = document.createElementNS(g.namespaceURI, 'title');
    title.textContent = g.getAttribute('aria-label');
    g.prepend(title);
    g.classList.remove('hover', 'found', 'faded', 'focused', 'selected', 'alternative', 'newconflict', 'dim');
    g.removeAttribute('role'); g.removeAttribute('tabindex');
  });
  const css = document.querySelector('style');
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = (css ? css.textContent : '') +
    `\n:root{background:var(--panel)}\nsvg{background:var(--panel)}\n`;
  out.insertBefore(style, out.firstChild);
  const name = `${(PROJECT.variant || M.mcu.name)}_${S.pkg}_pinout.svg`.replace(/[^\w.-]+/g, '_');
  // XMLSerializer, not outerHTML: the file has to be XML, not HTML-flavoured markup
  const xml = typeof XMLSerializer === 'function' ? new XMLSerializer().serializeToString(out) : out.outerHTML;
  downloadText(name, '<?xml version="1.0" encoding="UTF-8"?>\n' + xml, 'image/svg+xml');
  toast(`Exported ${name}`);
}
document.getElementById('c-svg').onclick = exportSvg;

// ---- pin search -------------------------------------------------------------
// The dropdown lists what matched, so you can pick the pin you meant instead of
// pressing Enter until the right one lights up.
function closeFindList() {
  const l = document.getElementById('pin-results');
  l.hidden = true; l.innerHTML = '';
  document.getElementById('pin-search').setAttribute('aria-expanded', 'false');
  U.pick = -1;
}
function renderFindList(hits, q) {
  const l = document.getElementById('pin-results');
  if (!q || !hits.length) { closeFindList(); return; }
  const MAX = 12;
  l.innerHTML = hits.slice(0, MAX).map((n, i) => {
    const info = E.pins[canon(n)], ul = userLabel(n);
    const sig = info ? info.label : (pinType(n) === 'io' ? 'unassigned' : pinType(n));
    return `<div class="row${i === U.pick ? ' on' : ''}${info && info.state === 'conflict' ? ' conflict' : ''}" role="option"`
      + ` aria-selected="${i === U.pick}" data-pin="${attr(n)}" data-i="${i}">`
      + `<b>${esc(groupOf(n).join('/'))}</b><span class="num">pin ${pinNum(n)}</span>`
      + `<span class="sig">${esc(sig)}${ul ? ' \u00b7 ' + esc(ul) : ''}</span></div>`;
  }).join('') + (hits.length > MAX ? `<div class="more">+${hits.length - MAX} more — keep typing</div>` : '');
  l.hidden = false;
  document.getElementById('pin-search').setAttribute('aria-expanded', 'true');
}
function gotoPin(name) {
  U.focus = name;
  renderChip();
  revealPin(name, true);
  applyPinSearch();
  const i = E.pins[canon(name)];
  toast(`${groupOf(name).join('/')} (pin ${pinNum(name)})${i ? ' \u2014 ' + i.label : ''}`);
}
document.getElementById('pin-results').addEventListener('mousedown', e => {
  const row = e.target.closest('.row'); if (!row) return;
  e.preventDefault();                                 // keep the caret in the search box
  U.pick = +row.dataset.i;
  gotoPin(row.dataset.pin);
});

function applyPinSearch() {
  const box = document.getElementById('pin-search'), out = document.getElementById('pin-hits');
  const q = box.value.trim().toLowerCase();
  const hits = [];
  svg.querySelectorAll('.pin').forEach(p => {
    const hit = pinMatches(p.dataset.pin, q);
    p.classList.toggle('found', hit);
    p.classList.toggle('faded', !!q && !hit);
    if (hit) hits.push(p.dataset.pin);
  });
  U.hits = hits;
  if (U.pick >= hits.length) U.pick = -1;
  out.textContent = !q ? '' : hits.length ? `${hits.length} pin${hits.length > 1 ? 's' : ''}` : 'no match';
  out.classList.toggle('none', !!q && !hits.length);
  renderFindList(hits, q);
  return hits;
}
document.getElementById('pin-search').addEventListener('input', applyPinSearch);
document.getElementById('pin-search').addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    if (!document.getElementById('pin-results').hidden) { closeFindList(); return; }
    e.target.value = ''; applyPinSearch(); return;
  }
  const hits = U.hits && U.hits.length ? U.hits : [];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!hits.length) return;
    e.preventDefault();
    const step = e.key === 'ArrowDown' ? 1 : -1;
    U.pick = (U.pick + step + hits.length + (U.pick < 0 && step < 0 ? 1 : 0)) % hits.length;
    renderFindList(hits, e.target.value.trim().toLowerCase());
    gotoPin(hits[U.pick]);
    return;
  }
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const list = hits.length ? hits : applyPinSearch();
  if (!list.length) return;
  // Enter takes the highlighted row, or walks to the next match when nothing is highlighted
  U.pick = U.pick >= 0 ? U.pick : (list.indexOf(U.focus) + 1) % list.length;
  gotoPin(list[U.pick]);
});
document.getElementById('pin-search').addEventListener('blur', () => setTimeout(closeFindList, 120));

