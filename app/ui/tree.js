// ---------- 5. tree -----------------------------------------------------------
const CAT_ORDER = ['System Core', 'Analog', 'Timers', 'Connectivity', 'Multimedia', 'Security', 'Computing', 'Trace and Debug', 'Power and Thermal', 'Utilities', 'Other'];
const collapsed = new Set();

// How peripherals are ordered wherever the app LISTS them.
//
// Alphabetically, with a trailing instance number read as a NUMBER: `USART2` before
// `USART10`, `TIM2` before `TIM10`. A plain `localeCompare` sorts `TIM10` directly after
// `TIM1`, which reads as a typo rather than as an order - the New Project table already
// collates its columns this way and this is the same rule.
//
// WHY THIS IS NOT THE DATA'S ORDER: the MCU file lists peripherals in whatever order they
// were written, and on a part with 78 of them that separates `USART1`-`USART3` from
// `USART4`-`USART8` by a dozen rows and puts `I2C3`/`I2C4` in a different place from
// `I2C1`/`I2C2`. The file's order carries no meaning for a reader, so the app imposes one.
const periphOrder = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
// GPIO and NVIC pin to the top of their heading rather than being sorted into it: they are
// SYNTHETIC entries rather than peripherals, they are where pin and interrupt configuration
// live, and burying GPIO in the middle of an alphabet would be the opposite of helpful.
const synRank = p => (p === 'GPIO' ? 0 : p === 'NVIC' ? 1 : 2);
const byPeripheral = (a, b) => synRank(a) - synRank(b) || periphOrder(a, b);
// List options, UI-only: never part of S, never saved into a .wchproj.
// `focus:` is the ROVING TABINDEX key (a pid, or `'cat:'+category`) - the one row that
// carries tabindex="0" right now, everything else -1. Before this, every `.item` (up to
// 80 on CH32H417) carried tabindex="0" at once: technically reachable one Tab at a time,
// but a keyboard-only user had to press Tab dozens of times to get PAST the tree, which
// is the "can see the peripherals and not open one" finding this fixes. `rows:` is the
// flat, ordered list of what is visible right now (built fresh each render) - the
// keydown handler below walks it instead of re-deriving the same filter twice.
const TREE = { sort: 'cat', filter: 'all', focus: null, rows: [] };
const isEnabledPeriph = pid => pid === 'GPIO' ? Object.keys(S.manual).length > 0
  : pid === 'EXTI' && M.codegen?.exti ? extiRoutes().length > 0
  // NVIC has no on/off of its own: it is "enabled" while something that owns a vector is.
  : pid === 'NVIC' ? ((M.nvic || {}).vectors || []).some(v => v.peripheral && isEnabledPeriph(v.peripheral))
    : (typeof isEnabled === 'function' ? isEnabled(pid) : !!(E.status[pid] && E.status[pid] !== 'na'));
// "MOSI" should find SPI1, not nothing.
function periphHasSignal(pid, q) {
  const P = M.peripherals[pid];
  if (!P) return false;
  // Both mux shapes carry the same fact - the signal names this peripheral has - in
  // different keys. Searching only `remaps:` would make an AF part unsearchable by
  // signal, which is the one thing this box exists for.
  if (Object.keys(P.signal_pins || {}).some(sig => sigName(pid, sig).toLowerCase().includes(q))) return true;
  return (P.remaps || []).some(r => Object.keys(r.pins || {}).some(sig => sigName(pid, sig).toLowerCase().includes(q)));
}
function activePeriph(pid) {
  return pid !== 'NVIC' && isEnabledPeriph(pid) &&
    (pid === 'GPIO' || pid === 'EXTI' || M.peripherals[pid]?.category !== 'System Core' || peripheralModified(pid));
}

function quickSetting(pid) {
  const timer = /^TIM\d/.test(pid) && timerFrequency(pid);
  if (timer?.hz) return { label: 'Hz', value: +timer.hz.toFixed(2), timer };
  const keys = { baud: 'Baud', speed: 'Bus Hz', prescaler: 'Divider', sample: 'Sample', lowspeed: 'Low speed' };
  const row = paramRows(pid).find(r => Object.hasOwn(keys, paramKey(r)) && !paramReadonly(r) && r.applicable !== false);
  if (!row) return null;
  const value = row.type === 'bool' ? (row.value ? 'On' : 'Off') : String(row.value).split(' ')[0];
  return { label: keys[paramKey(row)], value, row };
}

function renderActive(conf, res, searching) {
  const panel = document.getElementById('active-peripherals');
  const list = Object.keys(M.peripherals).filter(activePeriph).sort(periphOrder);
  panel.hidden = searching || TREE.filter !== 'all' || !list.length;
  if (panel.hidden) { document.getElementById('active-rows').replaceChildren(); return; }
  document.getElementById('active-count').textContent = list.length;
  document.getElementById('active-rows').innerHTML = list.map(pid => {
    const quick = quickSetting(pid);
    const label = quick?.label || 'Mode';
    const value = String(quick?.value ?? S.periph[pid].settings.Mode ?? 'Enabled');
    const issue = conf[pid] || res[pid];
    return `<tr aria-current="${pid === S.sel}"><td><button data-device="${attr(pid)}">`
      + `${issue ? '<span class="st warn" aria-label="Issues">⚠</span>' : '<span class="st ok">●</span>'} ${esc(pid)}</button></td>`
      + `<td>${esc(label)}</td><td>${quick
        ? `<button data-quick="${attr(pid)}" aria-label="${attr(`${pid} ${label} ${value}`)}">${esc(value)}</button>`
        : esc(value)}</td></tr>`;
  }).join('');
}

document.getElementById('active-rows').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.device) { selectPeripheral(b.dataset.device); return; }
  const pid = b.dataset.quick, { row, timer } = quickSetting(pid);
  if (timer) {
    Object.assign(b.dataset, { tp: pid, tt: 'hz', tv: timer.hz });
    openTarget(b, renderTree);
    return;
  }
  const cell = b.parentElement;
  cell.innerHTML = paramEditor(pid, row, true);
  const input = cell.querySelector('input,select');
  input.setAttribute('aria-label', `${pid} ${paramLabel(row)}`);
  input.onchange = () => {
    try { setParam(pid, paramKey(row), input.type === 'checkbox' ? input.checked : input.value); }
    catch (err) { toast(err.message); }
    renderAll();
  };
  input.onkeydown = ev => {
    if (ev.key === 'Escape') { ev.preventDefault(); cell.replaceChildren(b); b.focus(); }
    if (ev.key === 'Enter' && input.type === 'number') input.blur();
  };
  input.onblur = () => { if (input.isConnected) cell.replaceChildren(b); };
  input.focus();
  if (input.type === 'number') input.select();
});

function renderTree() {
  const q = document.getElementById('tree-search').value.trim().toLowerCase();
  document.querySelectorAll('.treebar .seg button').forEach(b => {
    const on = b.dataset.sort === TREE.sort;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  });
  document.querySelectorAll('#tree-filters button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.filter === TREE.filter)));
  const conf = {};                    // pid -> how many physical pins it fights over
  for (const c of E.conflictList || []) for (const who of new Set(c.owners)) conf[who] = (conf[who] || 0) + 1;
  const res = {};                     // pid -> shared resources it contends for (EXTI line, DMA channel)
  for (const r of workspaceIssues()) for (const who of new Set(r.owners)) res[who] = (res[who] || 0) + 1;
  const issBtn = document.getElementById('tree-issues');
  if (issBtn) {
    const hasAny = Object.keys(conf).length > 0 || Object.keys(res).length > 0;
    issBtn.classList.toggle('on', TREE.filter === 'issues');
    issBtn.classList.toggle('has-issues', hasAny);
  }
  renderActive(conf, res, !!q);
  const ST = { ok: '✔', warn: '⚠', na: '⊘', '': '' };
  const shown = pid => (!q || pid.toLowerCase().includes(q) || peripheralLabel(M, pid).toLowerCase().includes(q)
      || peripheralName(M, pid).what.toLowerCase().includes(q) || periphHasSignal(pid, q))
    && (TREE.filter !== 'active' || activePeriph(pid))
    && (TREE.filter !== 'modified' || peripheralModified(pid))
    && (TREE.filter !== 'issues' || !!(conf[pid] || res[pid]));

  const rows = [];
  if (TREE.sort === 'az') {
    for (const pid of ['GPIO', ...(((M.nvic || {}).vectors || []).length ? ['NVIC'] : []), ...Object.keys(M.peripherals)]
      .filter(shown).sort(byPeripheral)) rows.push({ key: pid, kind: 'item' });
  } else {
    const cats0 = { 'System Core': ['GPIO', ...(((M.nvic || {}).vectors || []).length ? ['NVIC'] : [])] };
    for (const [pid, P] of Object.entries(M.peripherals)) (cats0[P.category || 'Other'] ||= []).push(pid);
    for (const list of Object.values(cats0)) list.sort(byPeripheral);
    const order0 = [...CAT_ORDER.filter(c => cats0[c]), ...Object.keys(cats0).filter(c => !CAT_ORDER.includes(c))];
    for (const c of order0) {
      const items = cats0[c].filter(shown);
      if (!items.length) continue;
      const catKey = 'cat:' + c;
      rows.push({ key: catKey, kind: 'cat', cat: c });
      if (collapsed.has(c) && !q) continue;
      for (const pid of items) rows.push({ key: pid, kind: 'item', parentKey: catKey });
    }
  }
  TREE.rows = rows;
  if (!(TREE.focus && rows.some(r => r.key === TREE.focus))) TREE.focus = rows[0] ? rows[0].key : null;
  const activeKey = TREE.focus;

  const itemHtml = pid => {
    const st = pid === 'GPIO' ? (Object.keys(S.manual).length ? 'ok' : '')
      : pid === 'NVIC' ? (isEnabledPeriph('NVIC') ? 'ok' : '') : E.status[pid];
    const cn = conf[pid] || 0, rn = res[pid] || 0;
    const cnTxt = cn ? `${cn} pin conflict${cn > 1 ? 's' : ''}` : '';
    const rnTxt = rn ? `${rn} configuration issue${rn > 1 ? 's' : ''}` : '';
    // `SDIO` alone is three letters of abbreviation. The full name comes from the
    // glossary, or from the MCU file when it overrides it, and goes in the tooltip AND
    // the accessible name - a screen reader reading "S D I O" has the same problem a
    // hovering user does. The badges stay on the end, after the name.
    const label = peripheralLabel(M, pid);
    const aria = `${label}${st === 'ok' ? ', configured' : st === 'warn' ? ', has issues' : st === 'na' ? ', not available on this package' : ''}${cn ? `, ${cnTxt}` : ''}${rn ? `, ${rnTxt}` : ''}`;
    const badges = (cn ? `<span class="cnt" title="${attr(cnTxt)}">${cn}</span>` : '')
      + (rn ? `<span class="cnt res" title="${attr(rnTxt)}">${rn}</span>` : '');
    const ti = pid === activeKey ? '0' : '-1';
    return `<div class="item${S.sel === pid ? ' selected' : ''}${st === 'na' ? ' na' : ''}" data-p="${pid}" role="button" tabindex="${ti}" aria-label="${attr(aria)}" aria-current="${S.sel === pid}" title="${attr([label, cnTxt, rnTxt].filter(Boolean).join(' \u00b7 '))}"><span class="st ${st}" aria-hidden="true">${ST[st]}</span>${pid}${badges}</div>`;
  };

  if (!rows.length) { paintTree(emptyTree(q)); return; }

  // A→Z: one flat list, no headings. Same items, same badges, different order.
  if (TREE.sort === 'az') {
    paintTree(`<div class="azlist">${rows.map(r => itemHtml(r.key)).join('')}</div>`);
    return;
  }

  const cats = {};
  // GPIO and NVIC are synthetic System Core entries: neither is a peripheral with pins
  // and a mode, and both are things CubeMX puts there. NVIC appears only when the MCU
  // file actually has an `nvic:` block - never because the code assumes every part has
  // an interrupt controller worth showing.
  cats['System Core'] = ['GPIO', ...(((M.nvic || {}).vectors || []).length ? ['NVIC'] : [])];
  for (const [pid, P] of Object.entries(M.peripherals)) (cats[P.category || 'Other'] ||= []).push(pid);
  // Within every heading, by name - so the USARTs are together, the I2Cs are together, and
  // the same type never straddles another one. Each category is independent, so the
  // headings themselves stay in CAT_ORDER above.
  for (const list of Object.values(cats)) list.sort(byPeripheral);
  const order = [...CAT_ORDER.filter(c => cats[c]), ...Object.keys(cats).filter(c => !CAT_ORDER.includes(c))];
  let h = '';
  for (const c of order) {
    const items = cats[c].filter(shown);
    if (!items.length) continue;
    const ccnt = items.reduce((n, p) => n + (conf[p] || 0), 0);
    const rcnt = items.reduce((n, p) => n + (res[p] || 0), 0);
    const cbadge = (ccnt ? ` <span class="cnt" title="pin conflicts">${ccnt}</span>` : '')
      + (rcnt ? ` <span class="cnt res" title="configuration issues">${rcnt}</span>` : '');
    const catTi = ('cat:' + c === activeKey) ? '0' : '-1';
    h += `<div class="cat${collapsed.has(c) && !q ? ' collapsed' : ''}"><button data-cat="${c}" tabindex="${catTi}"><span>${c}${cbadge}</span></button><div class="items">`;
    for (const pid of items) h += itemHtml(pid);
    h += '</div></div>';
  }
  paintTree(h || emptyTree(q));
}

function emptyTree(q) {
  if (TREE.filter !== 'all') return `<div class="treenone">No matches for this filter. Select All to clear it.</div>`;
  return `<div class="treenone">No peripheral matches “${esc(q)}”.</div>`;
}

// True while DOM focus is somewhere in the tree - an `.item`, or a category header
// `<button>` (the header is the button's PARENT's parent's parent... no: `.cat > button`,
// so the button itself, matched by its own dataset).
function treeElFocused(el) {
  return !!(el && el.classList && (el.classList.contains('item')
    || (el.tagName === 'BUTTON' && el.dataset && el.dataset.cat !== undefined)));
}
function paintTree(html) {
  const hadFocus = treeElFocused(document.activeElement);
  document.getElementById('cats').innerHTML = html;
  // Restore focus to TREE.focus, not to whatever the OLD active element happened to be
  // - a keydown handler updates TREE.focus to the NEW target and only then calls
  // renderTree(), so by the time innerHTML runs the old element is already gone. Only
  // when focus was ALREADY in the tree before this render: a re-render triggered by
  // typing in the search box, or by a peripheral picked from the system view, must
  // never YANK focus into the tree out of nowhere.
  if (!hadFocus || !TREE.focus) return;
  const cssEsc = k => (window.CSS && CSS.escape ? CSS.escape(k) : k);
  const sel = TREE.focus.startsWith('cat:')
    ? `.cat > button[data-cat="${cssEsc(TREE.focus.slice(4))}"]`
    : `.item[data-p="${cssEsc(TREE.focus)}"]`;
  const back = document.querySelector(sel);
  if (back) back.focus();
}

// ---- list options: sort toggle and the gear menu ----------------------------
document.querySelector('.treebar .seg').addEventListener('click', e => {
  const b = e.target.closest('button[data-sort]'); if (!b) return;
  TREE.sort = b.dataset.sort;
  renderTree();
});
document.getElementById('tree-filters').addEventListener('click', e => {
  if (!e.target.dataset.filter) return;
  TREE.filter = TREE.filter === e.target.dataset.filter ? 'all' : e.target.dataset.filter;
  renderTree();
});

function closeTreeMenu() {
  const m = document.getElementById('treemenu'); if (m) m.remove();
  document.getElementById('tree-gear').setAttribute('aria-expanded', 'false');
}
document.getElementById('tree-gear').addEventListener('click', e => {
  if (document.getElementById('treemenu')) { closeTreeMenu(); return; }
  const cats = [...document.querySelectorAll('.cat')].map(d => d.querySelector('button[data-cat]').dataset.cat);
  const d = document.createElement('div');
  d.className = 'treemenu'; d.id = 'treemenu'; d.setAttribute('role', 'menu');
  d.innerHTML =
    `<div class="mi" data-a="expand" role="menuitem"><span class="tick"></span>Expand all</div>` +
    `<div class="mi" data-a="collapse" role="menuitem"><span class="tick"></span>Collapse all</div>`;
  d.addEventListener('click', ev => {
    const mi = ev.target.closest('.mi'); if (!mi) return;
    if (mi.dataset.a === 'expand') { collapsed.clear(); TREE.sort = 'cat'; }
    if (mi.dataset.a === 'collapse') { cats.forEach(c => collapsed.add(c)); TREE.sort = 'cat'; }
    closeTreeMenu(); renderTree();
  });
  document.body.appendChild(d);
  const r = e.currentTarget.getBoundingClientRect(), W = d.offsetWidth;
  d.style.left = Math.max(4, Math.min(r.left, window.innerWidth - W - 8)) + 'px';
  d.style.top = (r.bottom + 2) + 'px';
  e.currentTarget.setAttribute('aria-expanded', 'true');
});
window.addEventListener('mousedown', e => {
  if (!document.getElementById('treemenu')) return;
  if (e.target.closest('#treemenu') || e.target.closest('#tree-gear')) return;
  closeTreeMenu();
});
window.addEventListener('keydown', e => { if (e.key === 'Escape') closeTreeMenu(); });
// ---- keyboard: roving tabindex, arrow keys move, Left/Right (un)collapse a category
// This is the tree's half of "reachable by keyboard alone" (round 6 §7 APP): the chip
// canvas already had arrow-key movement (a single tabbable container plus a virtual
// U.focus), and the tree's own rows were ALREADY real, individually-tabbable elements
// - which is keyboard-OPERABLE but not keyboard-USABLE the moment a part has 80 of
// them, since Tab is the only way to move and it has to visit every row on the way.
// Arrow keys now do that instead, over `TREE.rows` (built fresh in renderTree(), so it
// always matches what is actually on screen right now - collapsed children excluded).
document.getElementById('cats').addEventListener('keydown', e => {
  const it = e.target.closest && e.target.closest('.item, .cat > button[data-cat]');
  if (!it) return;
  const rows = TREE.rows || [];
  const curKey = it.classList.contains('item') ? it.dataset.p : 'cat:' + it.dataset.cat;
  const idx = rows.findIndex(r => r.key === curKey);
  if (idx < 0) return;
  const moveTo = i => {
    if (i < 0 || i >= rows.length) return;
    e.preventDefault();
    TREE.focus = rows[i].key;
    renderTree();
  };
  if (e.key === 'ArrowDown') { moveTo(idx + 1); return; }
  if (e.key === 'ArrowUp') { moveTo(idx - 1); return; }
  if (e.key === 'Home') { moveTo(0); return; }
  if (e.key === 'End') { moveTo(rows.length - 1); return; }
  // ArrowRight/Left follow the ARIA tree-view convention: Right opens a collapsed
  // group or steps into its first child; Left closes an open group or steps out to
  // its parent header. On an ITEM (which has no children of its own) Right/Left do
  // nothing - there is no "further in" to go, and doing nothing beats guessing.
  if (e.key === 'ArrowRight') {
    const r = rows[idx];
    if (r.kind !== 'cat') return;
    e.preventDefault();
    if (collapsed.has(r.cat)) { collapsed.delete(r.cat); renderTree(); }
    else moveTo(idx + 1);
    return;
  }
  if (e.key === 'ArrowLeft') {
    const r = rows[idx];
    e.preventDefault();
    if (r.kind === 'cat') {
      if (!collapsed.has(r.cat)) { collapsed.add(r.cat); renderTree(); }
      return;
    }
    if (r.parentKey) moveTo(rows.findIndex(x => x.key === r.parentKey));
    return;
  }
  if (e.key !== 'Enter' && e.key !== ' ') return;
  if (!it.classList.contains('item')) return;   // a header is a real <button> - free Enter/Space
  e.preventDefault();
  TREE.focus = it.dataset.p;
  selectPeripheral(it.dataset.p);
});
document.getElementById('cats').addEventListener('click', e => {
  const cb = e.target.closest('button[data-cat]');
  if (cb) {
    const c = cb.dataset.cat;
    collapsed.has(c) ? collapsed.delete(c) : collapsed.add(c);
    TREE.focus = 'cat:' + c;               // a mouse click moves the roving tabindex too,
    renderTree();                          // so a later Tab/arrow-key picks up from here
    return;
  }
  const it = e.target.closest('.item');
  if (it) { S.sel = it.dataset.p; TREE.focus = it.dataset.p; renderAll(); }
});
document.getElementById('tree-search').addEventListener('input', renderTree);

