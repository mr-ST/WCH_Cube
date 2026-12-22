'use strict';
/* =============================================================================
   WCHCube — single-file app
   Engine (model, conflicts, clocks, projects, exports): app/engine/*.js
   UI: app/ui/*.js, one script cut into files by section. build.py joins them in
   UI_MODULES order, so they share one global scope and run top to bottom:
     core 1 data loading   chip 4 chip render   system 4c system view
     toolbar (undo, theme, pin search)   tree 5   centre 6   dma-nvic, params 6
     clock 7   project 7b   tools 7b2   pm 7c   newproject   main 7c keys + 8 glue
   ========================================================================== */

// ---------- 1. data loading (DOM side) ----------------------------------------
// The model, conflict engine, clock maths, project and export code live in
// app/engine/*.js and are inlined above by build.py, so every name they export is
// a global here: M, S, E, PACKAGES, MCU_FILES, compute(), assignSignal(),
// resetPin(), requiredSignals(), isAvailable(), clockCalc(), projectSerialize()...
// Sections 1-3 used to hold that code; only the DOM plumbing is left.
loadPackages(jsyaml.load(document.getElementById('yaml-packages').textContent));
document.querySelectorAll('script[id^="yaml-mcu-"]').forEach(s => {
  try { registerMcuFile(s.textContent); } catch (e) { console.error('bad MCU file', s.id, e); }
});
document.querySelectorAll('script[type="text/plain"][data-file]').forEach(s => { PIOC_FILES[s.dataset.file] = s.textContent; });

// Load an MCU and bring the shell (breadcrumb, part info, package list) with it.
function openMcu(source) {
  if (!confirmReplaceProject()) return false;
  loadMcu(source);
  setProject({ name: `${M.mcu.name}_${S.pkg}`, variant: null, dirty: false, warnings: [] });
  syncMcuUi();
  renderAll(true);
  return true;
}
function projectMemory() {
  const part = M.mcu.variants?.[PROJECT.variant];
  return { flash: part?.flash_kb ?? M.mcu.flash_kb ?? '?', sram: part?.sram_kb ?? M.mcu.sram_kb ?? '?' };
}
function syncMcuUi() {
  resetSnapshots();
  U.rot = 0;
  U.flip = false;
  syncOrientation();
  if (U.pio) { U.pio.draft = {}; U.pio.asmErr = null; }   // a PIOC edit in progress belonged to the old document
  document.getElementById('crumb-mcu').textContent = M.mcu.name;
  const meta = document.getElementById('mcu-meta');
  const core = M.mcu.core || '';
  // Trimmed from "960 KB flash · 896 KB SRAM" (agents/BOARD.md 09-12T23:04Z: 181px
  // needed in a 168px box under Linux's fallback font — #mcu-meta ellipsises by
  // design so nothing FAILS, but the box is tighter than it needs to be for
  // information nobody loses by reading "960K" instead of "960 KB"). Shorter on
  // every font, so it can only narrow the gap the finding measured, never widen it.
  const { flash, sram } = projectMemory();
  const mem = `${flash}K flash · ${sram}K SRAM`;
  meta.innerHTML = (core ? `<span class="meta-core">${esc(core)} · </span>` : '') + `<span>${esc(mem)}</span>`;
  meta.title = [core, mem].filter(Boolean).join(' · ');
  const ps = document.getElementById('pkgsel');
  ps.innerHTML = '';
  for (const k of Object.keys(M.packages)) {
    const o = document.createElement('option');
    o.value = k; o.textContent = k + (PACKAGES[k] ? '' : ' (no geometry!)');
    ps.appendChild(o);
  }
  ps.value = S.pkg;
}

