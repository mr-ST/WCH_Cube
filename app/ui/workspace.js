function showInspector(pid) {
  document.querySelector('[data-view="pinout"]').click();
  const view = document.getElementById('view-pinout');
  if (view.classList.contains('expanded')) document.getElementById('expand-pin').click();
  if (innerWidth < 1024 && !view.classList.contains('tree-hidden')) document.getElementById('toggle-tree').click();
  selectPeripheral(pid);
}

function renderWorkspaceStatus() {
  const status = document.getElementById('workspace-status');
  const clocks = M.clock ? clockCalc() : {};
  const dma = dmaState();
  const irq = nvicState();
  const clockText = ['SYSCLK', 'HCLK', 'CORE1'].filter(k => Number.isFinite(clocks[k]))
    .map(k => `${k} ${+clocks[k].toFixed(3)}`).join(' / ');
  status.replaceChildren();
  function item(text, action) {
    const b = document.createElement('button');
    b.textContent = text;
    b.onclick = action;
    status.appendChild(b);
  }
  if (clockText) item(`${clockText} MHz`, () => document.querySelector('[data-view="clock"]').click());
  item(`GPIO ${document.getElementById('unused').textContent} free`, () => showInspector('GPIO'));
  if (dma) item(`DMA ${dmaRequests().length}`, () => showInspector(dma.enabledControllers[0] || dma.controllers[0]));
  if (irq) item(`IRQ ${irq.vectors.filter(v => v.enabled).length}`, () => showInspector('NVIC'));
  item(`${M.mcu.name} ${S.pkg}`, () => document.getElementById('crumb-mcu').click());
  const count = E.conflictList.length + workspaceIssues().length;
  dock.querySelector('[data-panel="problems"]').textContent = count ? `Problems (${count})` : 'Problems';
}

(() => {
  const byId = id => document.getElementById(id);
  const palette = byId('palette'), input = byId('palette-input'), results = byId('palette-results');
  const view = byId('view-pinout');
  let selected, entries;

  function buildEntries() {
    const list = [];
    for (const b of document.querySelectorAll('.menubar .commands button')) {
      const target = b.dataset.command ? byId(b.dataset.command) : b;
      if (target.id === 'reset-selected') {
        if (document.querySelector('[data-reset-periph]:enabled')) list.push(['>', b.textContent, () => document.querySelector('[data-reset-periph]').click()]);
        continue;
      }
      if (!target.disabled) list.push(['>', b.textContent, () => target.click()]);
    }
    for (const b of dock.querySelectorAll('[data-panel]')) list.push(['>', b.textContent, () => showDock(b.dataset.panel)]);
    for (const pid of Object.keys(M.peripherals)) {
      list.push(['@', pid, () => showInspector(pid)]);
      for (const row of paramRows(pid)) {
        if (!row.name || row.applicable === false) continue;
        list.push([':', `${pid} · ${row.name}`, () => {
          showInspector(pid);
          document.querySelector('[data-ctab="param"]')?.click();
          byId('param-modified').checked = false;
          byId('param-search').value = row.name;
          filterParameters();
          byId('param-search').focus();
        }]);
      }
    }
    for (const pad of svg.querySelectorAll('.pin')) {
      const name = pad.dataset.pin;
      if (pinType(name) !== 'io') continue;
      list.push(['#', `${name} · ${pad.dataset.num} ${E.pins[name]?.label || ''}`, () => {
        document.querySelector('[data-view="pinout"]').click();
        if (innerWidth < 1024 && !view.classList.contains('expanded')) byId('expand-pin').click();
        document.querySelector('[data-cview="pinout"]').click();
        byId('pin-search').value = name;
        gotoPin(name);
      }, name]);
    }
    return list;
  }
  function search() {
    const raw = input.value.trim().toLowerCase();
    const prefix = /^[>@#:]/.test(raw) ? raw[0] : '';
    const query = raw.slice(prefix.length).trim();
    selected = 0;
    results.replaceChildren();
    for (const [kind, text, action, pin] of entries) {
      if (prefix && prefix !== kind) continue;
      if (!text.toLowerCase().includes(query) && !(pin && pinMatches(pin, query))) continue;
      const b = document.createElement('button');
      b.textContent = `${kind} ${text}`;
      b.onclick = () => { palette.close(); action(); };
      results.appendChild(b);
    }
    if (results.firstChild) results.firstChild.classList.add('current');
    else results.textContent = 'No results';
    results.scrollTop = 0;
  }
  function open(prefix) {
    entries = buildEntries();
    input.value = prefix;
    search();
    palette.showModal();
    input.focus();
  }
  byId('commands').onclick = () => open('>');
  byId('global-search').onclick = () => open('');
  input.oninput = search;
  input.onkeydown = e => {
    const rows = results.children;
    if (!rows.length) return;
    if (e.key === 'Enter') { e.preventDefault(); rows[selected].click(); return; }
    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    rows[selected].classList.remove('current');
    selected = (selected + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length;
    rows[selected].classList.add('current');
    rows[selected].scrollIntoView({ block: 'nearest' });
  };
  byId('save-as').onclick = () => {
    const name = prompt('Project name', PROJECT.name)?.trim();
    if (!name) return;
    setProject({ name, dirty: true });
    renderAll();
    byId('m-save').click();
  };
  byId('fullscreen').onclick = async () => {
    if (!document.fullscreenEnabled) { toast('Full screen is not available'); return; }
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch (err) { toast(err.message); }
  };
  view.querySelector('.tree').addEventListener('click', e => {
    if (innerWidth < 1024 && e.target.closest('[data-p],[data-device]')) byId('toggle-tree').click();
  });
  window.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.altKey || e.target.isContentEditable || e.target.matches?.('input,select,textarea') ||
        document.querySelector('.modal.show,dialog[open],#keyshelp')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (!ctrl && key === 'escape') {
      if (dock.dataset.open) showDock('');
      else if (view.classList.contains('expanded')) byId('expand-pin').click();
      return;
    }
    if (ctrl && !e.shiftKey && key === 'f') {
      e.preventDefault();
      if (dock.dataset.open === 'code' || byId('view-pm').classList.contains('active')) byId('code-find').focus();
      else if (dock.dataset.open === 'problems') byId('issue-query').focus();
      else if (view.classList.contains('active') && (innerWidth >= 1024 || view.classList.contains('expanded'))) byId('pin-search').focus();
      else open('');
      return;
    }
    if (ctrl && !e.shiftKey && key === 'j') {
      e.preventDefault(); showDock(dock.dataset.open ? '' : dock.dataset.last || 'problems'); return;
    }
    if (ctrl && e.shiftKey && key === 'm') { e.preventDefault(); showDock('problems'); return; }
    const keys = !ctrl ? { f1: 'm-keys', f4: 'expand-pin', f11: 'fullscreen' } :
      e.shiftKey ? { s: 'save-as', p: 'commands', f: 'global-search', z: 'm-redo' } :
      { n: 'm-new', o: 'm-openproj', s: 'm-save', g: 'generate', b: 'toggle-tree', z: 'm-undo', y: 'm-redo' };
    if (keys[key]) { e.preventDefault(); byId(keys[key]).click(); }
  });
})();
