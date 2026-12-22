const dock = document.getElementById('dock');
const compareFiles = document.getElementById('compare');
const outputLog = document.getElementById('output-log');
const snapshots = { current: null, change: null, generation: null, key: null, saved: null, project: 0 };

function logOutput(message) {
  const line = document.createElement('div');
  line.textContent = `${new Date().toLocaleTimeString()}  ${message}`;
  outputLog.prepend(line);
  if (outputLog.childElementCount > 200) outputLog.lastElementChild.remove();
}

function resetSnapshots() {
  PM.skip.clear();
  PM.pick = PM.written = PM.outDir = null;
  for (const id of ['issue-query', 'issue-severity', 'code-find']) document.getElementById(id).value = '';
  snapshots.project++;
  snapshots.current = snapshots.change = snapshots.generation = snapshots.key = null;
  snapshots.saved = null;
  compareFiles.value = 'preview';
  outputLog.replaceChildren();
  snapshots.issues = [];
  snapshots.failure = '';
}

function workspaceIssues() {
  return [...E.resourceIssues, ...snapshots.issues];
}

function updateReadiness() {
  const extra = [];
  if (snapshots.failure) extra.push({ severity: 'conflict', text: snapshots.failure, owners: [], view: 'pm' });
  const files = (snapshots.current || []).filter(f => /\.[ch]$/.test(f.path));
  for (const c of cComplaints(Object.fromEntries(files.map(f => [f.path, f.text])))) {
    const clock = c.text.startsWith('WCHCube RCC:');
    if (E.conflictList.length && /^WCHCube: \d+ unresolved pin conflict/.test(c.text)) continue;
    if (E.resourceIssues.some(i => c.text.includes(i.text))) continue;
    extra.push({ severity: c.kind === 'error' ? 'conflict' : 'warning',
      text: `${c.text} (${c.file}:${c.line})`, owners: clock ? ['RCC'] : [],
      view: clock ? 'clock' : 'pm', file: c.file });
  }
  if (M.clock) {
    const r = clockCalc();
    for (const name of new Set(r.over)) {
      const reason = clockIssueReason(M.clock, r, name);
      const issue = extra.find(i => i.view === 'clock' && i.text.includes(name));
      if (issue) {
        issue.node = name;
        issue.text += `: ${reason}`;
      } else {
        extra.push({ severity: 'warning', text: `${name}: ${reason}`,
          owners: ['RCC'], view: 'clock', node: name });
      }
    }
  }
  for (const text of PROJECT.warnings || []) extra.push({ severity: 'warning', text: `Import: ${text}`, owners: [] });
  snapshots.issues = extra;
  const errors = E.conflictList.length + workspaceIssues().filter(i => i.severity === 'conflict').length;
  const blocked = !!snapshots.failure || (!generatorOption('pin_map_only') && errors > 0);
  const button = document.getElementById('generate');
  button.disabled = blocked;
  button.title = snapshots.failure || (blocked ? 'Resolve conflicts in Problems before generating' : 'Generate selected files');
  button.dataset.blocked = String(blocked);
}

function configurationKey() {
  const state = projectObject();
  delete state.saved;
  return JSON.stringify(state);
}

function savePoint() {
  return { project: snapshots.project, key: configurationKey() };
}

function markSaved(point) {
  if (point.project !== snapshots.project) return false;
  snapshots.saved = point.key;
  PROJECT.dirty = configurationKey() !== point.key;
  updateCrumb();
  rememberLocalProject(point.key);
  trackProjectRecovery();
  return true;
}

function trackConfiguration() {
  const key = configurationKey();
  if (snapshots.key === null && !PROJECT.dirty) snapshots.saved = key;
  PROJECT.dirty = key !== snapshots.saved;
  if (key === snapshots.key) return false;
  snapshots.change = snapshots.current;
  const missing = !generatorOption('pin_map_only') && pioTarget().missing;
  snapshots.failure = missing || '';
  snapshots.current = missing ? null : pmFileList();
  updateReadiness();
  if (snapshots.key === null) for (const warning of PROJECT.warnings || []) logOutput(`Import: ${warning}`);
  snapshots.key = key;
  trackRegisterPreview();
  logOutput(missing ? `Preview unavailable: ${missing}` :
    snapshots.change ? (undoLabel() || 'Configuration changed') : `Loaded ${M.mcu.name} ${S.pkg}`);
  trackProjectRecovery();
  return true;
}

function rememberGeneration(files, project) {
  if (project !== snapshots.project) return;
  snapshots.generation = files;
  logOutput(`Generated ${files.length} files`);
  renderProjectManager();
}

function maximizeDock(full) {
  dock.classList.toggle('maximized', full);
  const button = document.getElementById('dock-expand');
  button.textContent = full ? 'Restore' : 'Maximize';
  button.setAttribute('aria-pressed', String(full));
}

function showDock(panel) {
  if (panel) dock.dataset.last = panel;
  dock.dataset.open = panel;
  const open = !!panel;
  document.getElementById('dock-body').hidden = !open;
  document.getElementById('dock-expand').hidden = !open;
  document.getElementById('dock-close').hidden = !open;
  const resizer = document.getElementById('dock-resize');
  if (resizer) resizer.hidden = !open;
  if (!open) maximizeDock(false);
  for (const el of dock.querySelectorAll('[data-content]')) el.hidden = el.dataset.content !== panel;
  for (const b of dock.querySelectorAll('[data-panel]')) b.setAttribute('aria-pressed', String(b.dataset.panel === panel));
  document.getElementById('issues-btn').setAttribute('aria-expanded', String(panel === 'problems'));
  const home = document.getElementById(panel === 'code' ? 'code-home' : 'preview-home');
  home.appendChild(document.getElementById('preview'));
  renderProjectManager();
}

(() => {
  const resizer = document.getElementById('dock-resize');
  const body = document.getElementById('dock-body');
  if (!resizer || !body) return;
  try {
    const saved = Number(localStorage.getItem('wchcube.dockHeight'));
    if (saved >= 64 && saved <= 600) dock.style.setProperty('--dock-h', saved + 'px');
  } catch { /* ignore storage errors */ }
  let startY = 0, startH = 0;
  resizer.addEventListener('pointerdown', e => {
    if (dock.classList.contains('maximized')) return;
    e.preventDefault();
    startY = e.clientY;
    startH = body.getBoundingClientRect().height;
    resizer.classList.add('dragging');
    resizer.setPointerCapture?.(e.pointerId);
  });
  resizer.addEventListener('pointermove', e => {
    if (!resizer.classList.contains('dragging')) return;
    const maxH = Math.max(160, Math.round(window.innerHeight * 0.65));
    const h = Math.max(64, Math.min(maxH, Math.round(startH + (startY - e.clientY))));
    dock.style.setProperty('--dock-h', h + 'px');
    body.style.maxHeight = 'none';
  });
  const endDrag = () => {
    if (!resizer.classList.contains('dragging')) return;
    resizer.classList.remove('dragging');
    const h = Math.round(body.getBoundingClientRect().height);
    try { localStorage.setItem('wchcube.dockHeight', String(h)); } catch { /* ignore */ }
  };
  resizer.addEventListener('pointerup', endDrag);
  resizer.addEventListener('pointercancel', endDrag);
  resizer.addEventListener('dblclick', () => {
    dock.style.removeProperty('--dock-h');
    body.style.removeProperty('max-height');
    try { localStorage.removeItem('wchcube.dockHeight'); } catch { /* ignore */ }
  });
})();

document.getElementById('preview-home').appendChild(document.getElementById('preview'));
for (const b of dock.querySelectorAll('[data-panel]')) {
  b.onclick = () => showDock(dock.dataset.open === b.dataset.panel ? '' : b.dataset.panel);
}
document.getElementById('dock-close').onclick = () => showDock('');
document.getElementById('dock-expand').onclick = () => {
  if (!dock.dataset.open) showDock('problems');
  maximizeDock(!dock.classList.contains('maximized'));
};
compareFiles.onchange = renderProjectManager;

// Show one replacement range, trimming common lines without a quadratic diff on large reports.
function fileDiff(file) {
  const base = snapshots[compareFiles.value]?.find(f => f.path === file.path);
  if (!base) return '<div class="empty">No snapshot for this file in this project.</div>';
  if (base.text === file.text) return '<div class="empty">No changes in this file.</div>';
  const before = base.text.split('\n'), after = file.text.split('\n');
  let start = 0, end = 0;
  const limit = Math.min(before.length, after.length);
  while (start < limit && before[start] === after[start]) start++;
  while (end < limit - start && before[before.length - end - 1] === after[after.length - end - 1]) end++;
  const rows = (lines, kind, sign) => lines.slice(start, lines.length - end).map((line, i) =>
    `<tr class="${kind}"><td class="ln">${start + i + 1}</td><td>${sign} ${esc(line)}</td></tr>`).join('');
  return `<table><tbody>${rows(before, 'deleted', '-')}${rows(after, 'added', '+')}</tbody></table>`;
}

function findCode() {
  const query = document.getElementById('code-find').value.trim().toLowerCase();
  const matches = [...document.querySelectorAll('#pm-code tr')].filter(row =>
    query && row.lastElementChild.textContent.toLowerCase().includes(query));
  const old = document.querySelector('#pm-code .match');
  old?.classList.remove('match');
  if (!matches.length) { toast('No matching code in this view'); return; }
  const next = matches[(matches.indexOf(old) + 1) % matches.length];
  next.classList.add('match');
  next.scrollIntoView?.({ block: 'center' });
}
document.getElementById('code-next').onclick = findCode;
document.getElementById('code-find').onkeydown = e => { if (e.key === 'Enter') findCode(); };
document.getElementById('code-device').onclick = () => {
  if (!S.sel) { toast('Select a peripheral first'); return; }
  const source = snapshots.current?.find(f => f.name.endsWith('.c') && f.text.includes(S.sel));
  if (!source) { toast(`No generated C for ${S.sel}`); return; }
  PM.pick = source.path;
  compareFiles.value = 'preview';
  renderProjectManager();
  document.getElementById('code-find').value = S.sel;
  findCode();
};
