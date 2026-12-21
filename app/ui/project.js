// ---------- 7b. projects (dialogs and files; state is app/engine/project.js) --
function confirmReplaceProject() {
  return !PROJECT.dirty || confirm(`Discard unsaved changes to "${PROJECT.name}"? Cancel to keep editing or save first.`);
}

// Restore a saved project, then resync every part of the shell it can change.
function applyProjectFile(text) {
  if (!confirmReplaceProject()) return false;
  projectApply(text);
  syncMcuUi();
  updateCrumb();
  renderAll(true);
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
