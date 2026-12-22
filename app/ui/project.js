// ---------- 7b. projects (dialogs and files; state is app/engine/project.js) --
function confirmReplaceProject() {
  return !PROJECT.dirty || confirm(`Discard unsaved changes to "${PROJECT.name}"? Cancel to keep editing or save first.`);
}

// Restore a saved project, then resync every part of the shell it can change.
function applyProjectFile(text, recovery = false) {
  if (!confirmReplaceProject()) return false;
  projectApply(text);
  if (recovery) PROJECT.dirty = true;
  syncMcuUi();
  updateCrumb();
  renderAll(true);
  if (!recovery) rememberLocalProject(configurationKey());
  const w = PROJECT.warnings || [];
  if (w.length) toast(`Opened with ${w.length} change${w.length > 1 ? 's' : ''}: ${w.join(' · ')}`, 8000);
  return true;
}
function updateCrumb() {
  document.getElementById('crumb-proj').textContent = `${PROJECT.name}.wchproj${PROJECT.dirty ? '*' : ''}`;
  document.getElementById('crumb-mcu').textContent = `${PROJECT.variant || M.mcu.name} · ${S.pkg}`;
  document.title = `WCHCube — ${PROJECT.name} (${PROJECT.variant || M.mcu.name} ${S.pkg})`;
}
function downloadText(filename, text, mime = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return filename;
}
function saveProject() {
  const name = downloadText(`${PROJECT.name.replace(/[^\w.-]+/g, '_')}.wchproj`, projectSerialize(), 'application/x-yaml');
  markSaved(savePoint()); toast(`Downloaded ${name}`);
}

// One opt-in record: clearing it revokes consent as well as deleting the copies.
const localProjectsKey = 'wchcube.projects.v1';
let ownedDraft = null, draftNotice = false;

function localProjects(action) {
  try {
    const data = JSON.parse(localStorage.getItem(localProjectsKey));
    if (data?.enabled === true && Array.isArray(data.recent)) action(data);
  } catch (err) {
    if (!draftNotice) toast(`Local projects unavailable: ${err.message}`, 8000);
    draftNotice = true;
  }
}

function rememberLocalProject(key) {
  localProjects(data => {
    const project = JSON.parse(key);
    data.recent = [{ project, time: Date.now() }, ...data.recent.filter(row =>
      row.project.name !== project.name || row.project.mcu !== project.mcu)].slice(0, 5);
    localStorage.setItem(localProjectsKey, JSON.stringify(data));
  });
}

function trackProjectRecovery() {
  localProjects(data => {
    // Never silently overwrite a draft left by another tab or a previous launch.
    if (data.draft && data.draft.id !== ownedDraft) {
      if (!draftNotice) toast('Recovery copy available in File → Recent projects & recovery. Restore or clear it to resume backups.', 10000);
      draftNotice = true;
      return;
    }
    if (!PROJECT.dirty && !data.draft) return;
    data.draft = PROJECT.dirty ? {
      id: `${Date.now()}-${Math.random()}`, time: Date.now(), project: projectObject(),
    } : null;
    localStorage.setItem(localProjectsKey, JSON.stringify(data));
    ownedDraft = data.draft?.id;
  });
}

function clearLocalProjects() {
  if (!confirm('Delete all local project copies, including unsaved recovery, and turn off local history? Your open project and disk files will not change.')) return;
  try {
    localStorage.removeItem(localProjectsKey);
    ownedDraft = null;
    draftNotice = false;
    toast('Local projects cleared. Recovery is off.');
  } catch (err) { alert(`Could not clear local projects: ${err.message}`); }
}

function projectDialog(title) {
  const dialog = document.createElement('dialog');
  dialog.id = 'project-dialog';
  dialog.setAttribute('aria-label', title);
  function add(tag, text, action) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (action) el.onclick = action;
    dialog.appendChild(el);
    return el;
  }
  add('h2', title);
  add('button', 'Close', () => dialog.close());
  dialog.onclose = () => dialog.remove();
  document.body.appendChild(dialog);
  return { dialog, add };
}

function showLocalProjects() {
  const { dialog, add } = projectDialog('Recent projects & recovery');
  let enabled = false;
  function offer(row, recovery) {
    const label = `${row.project.name} · ${row.project.mcu} · ${new Date(row.time).toLocaleString()}`;
    add('button', `${recovery ? 'Recover' : 'Open copy'}: ${label}`, () => {
      try {
        if (!applyProjectFile(row.project, recovery)) return;
        if (recovery) {
          ownedDraft = row.id;
          draftNotice = false;
          trackProjectRecovery();
        }
        dialog.close();
      } catch (err) { alert(`Could not open local copy: ${err.message}`); }
    });
  }
  localProjects(data => {
    enabled = true;
    add('p', 'Local history is on. These copies do not follow changes to files on disk.');
    if (data.draft) offer(data.draft, true);
    else add('p', 'No unsaved recovery copy.');
    if (!data.recent.length) add('p', 'Open or save a project to add it here.');
    for (const row of data.recent) offer(row, false);
    add('button', 'Clear copies and turn off…', () => { clearLocalProjects(); dialog.close(); });
  });
  if (!enabled) {
    add('p', 'Off by default. Store up to five opened or saved projects and one unsaved draft in this browser, including source code. Copies are not encrypted. Avoid shared devices.');
    add('button', 'Enable local history and recovery', () => {
      try {
        if (!localStorage.getItem(localProjectsKey)) {
          localStorage.setItem(localProjectsKey, JSON.stringify({ enabled: true, recent: [] }));
        }
        trackProjectRecovery();
        dialog.close();
        showLocalProjects();
      } catch (err) { alert(`Could not enable local projects: ${err.message}`); }
    });
  }
  dialog.showModal();
}

// Compare serialized fields, not projectDiff(), which loads both MCUs into live state.
function projectChanges(text) {
  const other = migrateProject(yamlLoad(text));
  if (!other.mcu) throw new Error('Missing project MCU.');
  const current = yamlLoad(projectSerialize());
  delete current.saved;
  delete other.saved;
  const changes = [];
  const branch = v => v !== null && typeof v === 'object' && !(v instanceof Date);
  const value = v => v === undefined ? '(not set)' : JSON.stringify(v);
  let budget = 50000;
  function walk(a, b, path, depth) {
    if (--budget < 0 || depth > 32) throw new Error('Project is too complex to compare.');
    if (a === b) return;
    if (branch(a) || branch(b)) {
      const keys = new Set([...Object.keys(branch(a) ? a : {}), ...Object.keys(branch(b) ? b : {})]);
      if (keys.size && (branch(a) || a === undefined) && (branch(b) || b === undefined)) {
        for (const k of keys) walk(a && Object.hasOwn(a, k) ? a[k] : undefined,
          b && Object.hasOwn(b, k) ? b[k] : undefined, path ? `${path} › ${k}` : k, depth + 1);
        return;
      }
    }
    const before = value(a), after = value(b);
    if (before !== after) changes.push(`${path}: ${before} → ${after}`);
  }
  walk(current, other, '', 0);
  return changes;
}

function compareProjectFile() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.wchproj';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const changes = projectChanges(await file.text());
      const { dialog, add } = projectDialog('Compare projects');
      add('p', `Current configuration → ${file.name} · ${changes.length} field changes`);
      add('pre', changes.join('\n') || 'No differences.');
      dialog.showModal();
    } catch (err) { alert(`Could not compare project: ${err.message}`); }
  };
  input.click();
}

document.getElementById('m-recent').onclick = showLocalProjects;
document.getElementById('m-clear-projects').onclick = clearLocalProjects;
document.getElementById('m-compare-project').onclick = compareProjectFile;
