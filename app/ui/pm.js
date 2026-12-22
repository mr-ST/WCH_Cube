// ---------- 7c. Project Manager ------------------------------------------------
/**
 * Everything the generator produces, as ONE project: `[{ path, name, text, language }]`.
 *
 * There used to be two lists here and two Generate buttons — "code" (the init files, the
 * pin table and the clock summary, downloaded as loose files) and "project" (the whole
 * PlatformIO folder, zipped). The split was never real: the init code without
 * `platformio.ini`, `main.c` and a README around it is a handful of files in Downloads
 * that nobody can flash. There is now one list, one delivery path and one archive.
 *
 * `path` is the identity — it is what the file list, the preview and the skip set key on,
 * because a basename is not unique across `include/` and `src/`.
 */
const PM_LANG = { '.c': 'c', '.h': 'c', '.md': 'markdown', '.csv': 'csv', '.ini': 'ini', '.gitignore': 'text' };
function pmFileList() {
  return pmProjectFiles().map(f => {
    const path = String(f.path);
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return {
      path, name, text: String(f.text ?? ''),
      language: PM_LANG[name.slice(dot)] || 'text',
    };
  });
}

// UI-only, and deliberately not in S: which of the generated files Generate writes, and
// which one the preview is showing. Neither is a property of the hardware configuration,
// so neither belongs in a .wchproj.
// outDir: in a browser with the File System Access API, the FileSystemDirectoryHandle the
// user chose with "Choose folder…"; both generate buttons write into it. Null means "not
// chosen", and then a browser can only download — it has no other way to put a file on
// disk. The desktop build never uses it: its native picker asks on every generate.
const PM = { pick: null, skip: new Set(), written: null, outDir: null };

/**
 * The generator's own complaints, by file and line. `cComplaints()` reads back what
 * codegen just wrote and reports `#error` and `/* TODO:` with a line number; the preview
 * paints those lines so they cannot scroll past unnoticed. If the engine in this bundle
 * has no cComplaints, the preview marks nothing rather than inventing a scanner.
 */
function complaintsByFile(files) {
  const out = {};
  if (typeof cComplaints !== 'function') return out;
  let list = [];
  try {
    const map = {};
    for (const f of files) map[f.path] = f.text;
    list = cComplaints(map) || [];
  } catch (e) { console.error('cComplaints', e); return out; }
  for (const c of list) ((out[c.file] ||= {})[c.line] = c.kind);
  return out;
}

function renderProjectManager() {
  const view = document.getElementById('view-pm');
  const files = snapshots.current || [];
  const chosen = files.filter(f => !PM.skip.has(f.path));
  const generate = document.getElementById('generate');
  generate.disabled = generate.dataset.blocked === 'true' || !chosen.length;
  if (generate.dataset.blocked !== 'true') generate.title = chosen.length
    ? pmDeliverSentence(chosen.length, files.length) : 'Select files in Project Settings';
  document.querySelector('[data-command="generate"]').disabled = generate.disabled;
  if (!view.classList.contains('active') && dock.dataset.open !== 'code') return;
  const flags = complaintsByFile(files);
  if (!files.some(f => f.path === PM.pick)) PM.pick = files.length ? files[0].path : null;
  if (view.classList.contains('active')) renderPmConfig(files);
  renderPmFiles(files, flags);
  renderPmCode(files.find(f => f.path === PM.pick) || null, flags);
  if (!snapshots.current) document.getElementById('pm-code').textContent = snapshots.failure;
}

function renderPmConfig(files) {
  const pkgVariants = Object.entries(M.mcu.variants || {}).filter(([, i]) => i.package === S.pkg).map(([v]) => v);
  // The project's part number if one was chosen; otherwise, when the MCU file lists
  // exactly one part in this package, that IS the part - say so rather than "not chosen".
  const variant = PROJECT.variant || (pkgVariants.length === 1 ? pkgVariants[0] : null);
  const partCell = PROJECT.variant ? esc(PROJECT.variant)
    : pkgVariants.length === 1 ? `${esc(pkgVariants[0])} <span class="ro">— the only part this MCU file lists for ${esc(S.pkg)}</span>`
      : pkgVariants.length ? `<span class="ro">not chosen. ${esc(pkgVariants.join(', '))} all use ${esc(S.pkg)} — pick one in New project</span>`
        : '<span class="ro">this MCU file lists no part numbers</span>';
  const dd = (k, v) => `<dt>${esc(k)}</dt><dd>${v}</dd>`;
  const chosen = files.filter(f => !PM.skip.has(f.path));
  const { flash, sram } = projectMemory();

  let h = `<div class="pmsec"><h4>Project</h4>`
    + `<label class="row"><span>Name</span><input type="text" id="pm-name" value="${attr(PROJECT.name)}" maxlength="64" aria-label="Project name"></label>`
    + `<dl>`
    + dd('MCU', esc(M.mcu.name))
    + dd('Part number', partCell)
    + dd('Package', esc(S.pkg))
    + dd('Core', esc(M.mcu.core || '—'))
    + dd('Memory', `${esc(String(flash))} KB flash · ${esc(String(sram))} KB SRAM`)
    + `</dl>`
    + `<p>Everything but the name comes from the project. Change the part or the package with <b>New project</b> or the package selector on the Pinout tab.</p></div>`;

  // Toolchain. PlatformIO is the only one that exists, so it is stated rather than
  // offered as a one-item menu, and no toolchain we do not support is listed greyed.
  const board = pmBoard(variant);
  h += `<div class="pmsec"><h4>Toolchain / IDE</h4><dl>`
    + dd('Toolchain', 'PlatformIO')
    + dd('Platform', '<code>ch32v</code> · framework <code>noneos-sdk</code>')
    + dd('Board', board.ok ? `<code>${esc(board.id)}</code>`
      : `<span class="ro">${esc(board.why)}</span>`)
    + dd('Environment', `<code>${esc(pioTarget().env || 'Unavailable')}</code>`)
    + `</dl></div>`;

  // ---- the generated PlatformIO project ---------------------------------------
  h += generatorOption('pin_map_only')
    ? '<div class="pmsec"><h4>Pin map only</h4><p>No firmware or PlatformIO project. Reports are optional.</p></div>'
    : pmProjectSection(board, chosen);

  // Code generator. The list comes from `generatorOptions()` - the options THIS BUILD can
  // honour - and is never a set of checkboxes typed here: an option the engine cannot
  // honour then cannot be offered, and one it gains appears without a UI change. That is
  // AGENT-2's D2 contract (board, round 3, 16:41Z), and it is why the panel grew the file
  // split and the user-code switch on its own when they landed.
  const opts = typeof generatorOptions === 'function' ? generatorOptions() : [];
  h += `<div class="pmsec"><h4>Code generator</h4>`
    + (opts.length ? opts.map(o => {
      const v = generatorOption(o.key);
      return `<label class="chk" title="${attr(o.help || o.name)}">`
        + `<input type="checkbox" data-pmopt="${attr(o.key)}"${v ? ' checked' : ''}>`
        + `<span>${esc(o.name)}${o.help ? `<small>${esc(o.help)}</small>` : ''}</span></label>`;
    }).join('') : '<p>This build offers no generator options.</p>')
    + `<h4 style="margin-top:12px">Files</h4>`
    + (files.length ? files.map(f => `<label class="chk"><input type="checkbox" data-pmfile="${attr(f.path)}"${PM.skip.has(f.path) ? '' : ' checked'}>`
      + `<span><code>${esc(f.path)}</code><small>${esc(pmDescribe(f))}</small></span></label>`).join('')
      : '<p>This configuration generates nothing.</p>')
    + `</div>`;

  // Where things go. One row, both buttons honour it. In a browser the only way to write
  // where the user points is the File System Access API, so the "Choose folder…" button
  // exists exactly when that API does - absent otherwise, with the reason in the text,
  // never greyed. The desktop build asks natively on every generate and needs no row.
  const canPick = !pmIsDesktop() && typeof window.showDirectoryPicker === 'function';
  h += `<div class="pmsec"><h4>Output</h4>`
    + `<p id="pm-where">${esc(pmWhereText())}</p>`
    + (canPick ? `<p><button id="pm-outdir" class="pmbtn">${PM.outDir ? 'Change folder…' : 'Choose folder…'}</button>`
      + (PM.outDir ? ` <button id="pm-outdir-clear" class="pmbtn">Back to downloads</button>` : '') + `</p>` : '')
    + `</div>`;

  const blocked = document.getElementById('generate').dataset.blocked === 'true';
  h += `<div class="pmgen"><button id="pm-generate"${chosen.length && !blocked ? '' : ' disabled'}>${generatorOption('pin_map_only') ? 'EXPORT PIN MAP' : 'GENERATE PROJECT'}</button>`
    + `<p>${blocked ? esc(document.getElementById('generate').title) : chosen.length ? pmDeliverSentence(chosen.length, files.length) : pmCannotGenerateSentence()}</p></div>`;

  const box = document.getElementById('pm-config');
  box.innerHTML = `<nav class="pm-links" aria-label="Project sections">
    <button data-section="0">Project</button><button data-section="1">Toolchain</button>
    <button data-section="3">Files</button><button data-section="4">Output</button>
    <button data-section="problems">Validation</button></nav>` + h;
  for (const link of box.querySelectorAll('[data-section]')) link.onclick = () => {
    if (link.dataset.section === 'problems') { showDock('problems'); return; }
    const target = box.querySelectorAll('.pmsec')[Number(link.dataset.section)];
    target.scrollIntoView?.({ block: 'start' });
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  };
  const name = box.querySelector('#pm-name');
  name.onchange = () => { setProject({ name: name.value.trim() || 'Untitled' }); trackConfiguration(); updateCrumb(); renderProjectManager(); };
  box.querySelectorAll('input[data-pmfile]').forEach(cb => cb.onchange = () => {
    const focused = document.activeElement === cb;
    cb.checked ? PM.skip.delete(cb.dataset.pmfile) : PM.skip.add(cb.dataset.pmfile);
    renderProjectManager();
    if (focused) [...box.querySelectorAll('[data-pmfile]')].find(el => el.dataset.pmfile === cb.dataset.pmfile)?.focus();
  });
  // A generator option changes what the generator PRODUCES, so it is engine state: it
  // goes through setGeneratorOption (validated, one undo step, saved in the .wchproj),
  // and the whole app re-renders because the file list and the preview both move.
  box.querySelectorAll('input[data-pmopt]').forEach(cb => cb.onchange = () => {
    try { setGeneratorOption(cb.dataset.pmopt, cb.checked); } catch (err) { toast(err.message); }
    renderAll();
  });
  // The desktop bridge (src-tauri/desktop.js) replaces this handler with a native folder
  // picker. app/template.html contains no Tauri code, by design; it only has to leave a
  // button with a stable id and a working browser behaviour behind it.
  box.querySelector('#pm-generate').onclick = pmGenerate;
  const od = box.querySelector('#pm-outdir');
  if (od) od.onclick = pmChooseOutDir;
  const oc = box.querySelector('#pm-outdir-clear');
  if (oc) oc.onclick = () => { PM.outDir = null; PM.written = null; renderProjectManager(); };
}

/** One sentence for the Generate button: what it will make, and where it will land. */
function pmDeliverSentence(n, total) {
  // "the whole project" is wrong once the scope option is on: what comes out is a pin map
  // and nothing else, and a sentence that oversells it is the kind of small lie this app
  // does not tell anywhere else.
  const onlyMap = typeof generatorOption === 'function' && generatorOption('pin_map_only');
  const all = n === total;
  const what = all
    ? (onlyMap ? `the pin map — ${n} file${n === 1 ? '' : 's'}` : `the whole project — ${n} file${n === 1 ? '' : 's'}`)
    : `${n} of ${total} files`;
  if (pmIsDesktop()) return `Writes ${what} into a folder you pick, under "${pmFolderName()}/".`;
  if (PM.outDir) return `Writes ${what} into "${pmFolderName()}/" inside the folder you chose under Output.`;
  return `Downloads one ${esc(pmFolderName())}.zip containing ${what}. Choose a folder under Output to write it there instead.`;
}

/** Why the button is disabled, in the generator's own words rather than a shrug. */
function pmCannotGenerateSentence() {
  if (typeof projectFiles !== 'function') return 'This build generates the init code but not the project around it.';
  if (!snapshots.current?.length) {
    const board = pmBoard(PROJECT.variant || null);
    if (!board.ok) return `${esc(board.why)} — so there is no project to generate.`;
  }
  return 'Nothing is selected. Tick at least one file above.';
}

/**
 * The generated PlatformIO project: a folder the user opens in VS Code and flashes.
 *
 * The split with the desktop shell, which is also what lets browser mode work: **the page
 * owns the layout** - which files, what they are called, where in the tree they go - and
 * hands over a flat `[{ path, text }]` with every path relative to the project root. The
 * shell owns only where the root goes (`write_project`, AGENT-4's D5). The browser ships
 * the identical list as a .zip, and neither side knows about the other.
 *
 * The FILE CONTENTS are the generator's, not this panel's: `projectFiles()` in the engine
 * writes platformio.ini, src/main.c and the README (requested from AGENT-2 on the board).
 * Until that lands this section shows the layout, the board, and what main.c will do - all
 * of which are true today - and the button is absent rather than present and broken.
 */
function pmProjectSection(board, files) {
  if (snapshots.failure) return `<div class="pmsec"><h4>Project unavailable</h4><p class="issue">${esc(snapshots.failure)}</p></div>`;
  const willDo = pmMainWillDo();
  const engineHasProject = typeof projectFiles === 'function';
  const layout = engineHasProject ? files.map(f => f.path) : PM_LAYOUT;

  let h = `<div class="pmsec"><h4>PlatformIO project</h4>`
    + (pmMissingRequired(files).length ? `<p class="issue">Partial export. Missing: ${esc(pmMissingRequired(files).join(', '))}</p>` : '<p>Build with PlatformIO. Review manual steps before flashing.</p>');

  // What you get, listed before it exists.
  h += `<div class="pmtree">${layout.map(p => `<code>${esc(p)}</code>`).join('')}</div>`;

  // What main.c will do - the one line that is driven by the configuration.
  if (files.some(f => f.path === 'src/main.c')) h += `<p class="pmwill${willDo.blink ? ' ok' : ''}">${esc(willDo.text)}</p>`;

  // The refusal, when the part has no board. Visible reason, and the parts that do work.
  if (!board.ok) {
    h += `<div class="pmnote bad" style="position:static">${esc(board.why)}.`
      + (board.detail ? ` <span class="ro">${esc(board.detail)}</span>` : '')
      + (board.usable && board.usable.length
        ? ` These part numbers can be generated: ${board.usable.map(v => `<code>${esc(v)}</code>`).join(', ')}.`
        : '')
      + `</div>`;
  } else if (!engineHasProject) {
    h += `<div class="pmnote warn" style="position:static">This build generates the init code but not yet the`
      + ` project around it. The layout above is what it will write.</div>`;
  }

  // No button here: there is one Generate button, under Files, and it makes all of this.
  // Two buttons that did the same thing was the shape this section used to have.
  return h + pmWrittenHtml() + `</div>`;
}

/** The folder the project is written into, and the name its archive carries. */
const pmFolderName = () => (PROJECT.name || 'WCHCubeProject').replace(/[^\w.-]+/g, '_');

/** The layout the generator writes, for the "what you get" list before it exists. */
const PM_LAYOUT = [
  'platformio.ini', 'README.md', '.gitignore', 'src/main.c',
  'lib/wchcube_generated/include/wchcube_init.h',
  'lib/wchcube_generated/src/wchcube_init.c',
];

/** Is a desktop shell attached? The bridge defines this; the page never calls Tauri. */
const pmIsDesktop = () => typeof window.desktopWriteProject === 'function';

/**
 * The project as a flat [{ path, text }], paths relative to the project root.
 *
 * The engine produces every file's TEXT; this decides where each one goes. Generated C
 * lands in `lib/wchcube_generated/` split by extension the way `data/firmware` expects -
 * headers in `include/`, sources in `src/` - which is the one piece of layout knowledge
 * that has to live on this side of the seam.
 */
function pmProjectFiles() {
  if (typeof projectFiles !== 'function') return [];
  let list;
  try { list = projectFiles(); } catch (e) {
    snapshots.failure = e.message;
    logOutput(`Preview unavailable: ${e.message}`);
    return [];
  }
  return list.map(f => ({ path: String(f.path || f.name), text: String(f.text ?? '') }));
}

/**
 * The PlatformIO board id for a part number, or why there is not one.
 *
 * `pio_board` is a per-variant fact in the MCU file and it is never derived. Two CH32V006
 * variants have none deliberately: the platform ships no board for CH32V006F4U6 or
 * CH32V006D8U7, and the nearest board would lie about the flash size - F4U6 is 16 KB
 * against F8U6's 62. So the answer for those is "there is no board", with the variants
 * that do have one named, and the Generate button disabled WITH THAT REASON VISIBLE. That
 * is the one kind of disabled control round 2 always allowed: justified by the MCU data,
 * and saying so.
 */
function pmBoard(variant) {
  const vs = M.mcu.variants || {};
  const info = variant ? vs[variant] : null;
  if (info && info.pio_board) return { ok: true, id: info.pio_board, variant };
  const usable = Object.entries(vs).filter(([, i]) => i.pio_board).map(([v]) => v);
  if (!variant) {
    return {
      ok: false,
      why: Object.keys(vs).length
        ? 'no part number chosen — pick one in New project'
        : 'this MCU file lists no part numbers',
      usable,
    };
  }
  return {
    ok: false,
    variant,
    why: `no PlatformIO board for ${variant}`,
    detail: (info && info.notes) || '',
    usable,
  };
}

function pmMainWillDo() {
  const pin = outputPins()[0];
  const debug = cfg().sdi_printf_fn === '' ? 'No SDI console. Configure a USART for printf.' : 'Prints over WCH-Link SDI.';
  return {
    blink: pin?.pin,
    text: `${debug} ${pin ? `Toggles ${pin.pin}${pin.label ? ` (${pin.label})` : ''}.` : 'Assign a GPIO output for a visible result.'}`,
  };
}

function pmMissingRequired(files) {
  const paths = new Set(files.map(f => f.path));
  return (snapshots.current || []).map(f => f.path).filter(path => !paths.has(path) &&
    (generatorOption('pin_map_only') ? path === 'BoardPins.h' : /(?:\.ini|\.[ch])$/.test(path) && !path.endsWith('/BoardPins.h')));
}

function pmDescribe(f) {
  // Before the general `.h` case, because BoardPins.h is not an init header: it declares
  // no function and configures nothing, it names the pads. Calling it "the init entry
  // points" would send the reader looking for something that is not in it.
  if (f.name === 'BoardPins.h') return 'pin map — which pad carries which function, and your labels';
  if (/\.h$/.test(f.name)) return 'C header — the init entry points';
  if (/\.c$/.test(f.name)) return 'C source — GPIO, AFIO and clock initialisation';
  if (/pinout\.md$/.test(f.name)) return 'pin table, Markdown';
  if (/pinout\.csv$/.test(f.name)) return 'pin table, CSV';
  if (/clocks\.md$/.test(f.name)) return 'clock summary, Markdown';
  return `${f.language} · ${f.text.split('\n').length} lines`;
}

function renderPmFiles(files, flags) {
  const box = document.getElementById('pm-files');
  box.innerHTML = files.map(f => {
    const kinds = Object.values(flags[f.path] || {});
    const flag = kinds.includes('error') ? `<span class="flag" title="this file contains #error">#error</span>`
      : kinds.length ? `<span class="flag todo" title="${kinds.length} TODO section${kinds.length === 1 ? '' : 's'}">TODO</span>` : '';
    return `<button class="pmfile${f.path === PM.pick ? ' on' : ''}" data-pmpick="${attr(f.path)}" role="option"`
      + ` title="${attr(f.path)}" aria-selected="${f.path === PM.pick}">${flag}<span class="nm">${esc(f.path)}</span>`
      + `<small>${f.text.split('\n').length} lines${PM.skip.has(f.path) ? ' · not generated' : ''}</small></button>`;
  }).join('') || '<div class="treenone">Nothing to preview.</div>';
  box.querySelectorAll('[data-pmpick]').forEach(b => b.onclick = () => { PM.pick = b.dataset.pmpick; renderProjectManager(); });
}

function renderPmCode(file, flags) {
  const head = document.getElementById('pm-texthead'), code = document.getElementById('pm-code');
  if (!file) { head.innerHTML = ''; code.innerHTML = '<div class="empty">Nothing to preview.</div>'; return; }
  const marks = flags[file.path] || {};
  const errs = Object.values(marks).filter(k => k === 'error').length;
  const todos = Object.values(marks).filter(k => k === 'todo').length;
  const lines = file.text.split('\n');
  // Print is offered for the pinout SVG alone - §7 P2's last item, and only because it
  // can reuse pinoutSvg()'s own output unmodified. Nothing else generateAll() emits is
  // an image; printing the .c/.h/.md/.csv files the way a browser prints TEXT would be
  // a second, unrelated feature, not this one.
  const printable = /_pinout\.svg$/.test(file.path);
  head.innerHTML = `<b>${esc(file.path)}</b><span>${lines.length} lines · ${esc(file.language)}</span>`
    + `<div class="spacer"></div>${printable ? '<button id="pm-print">Print</button>' : ''}<button id="pm-copy">Copy</button>`;
  head.querySelector('#pm-copy').onclick = () => pmCopy(file);
  const printBtn = head.querySelector('#pm-print');
  if (printBtn) printBtn.onclick = () => printPinout(file);
  if (compareFiles.value !== 'preview') {
    code.innerHTML = fileDiff(file);
    code.scrollTop = 0;
    return;
  }
  const note = errs ? `<div class="pmnote bad">${errs} <code>#error</code> line${errs === 1 ? '' : 's'} — <b>this file will not compile as it stands.</b>`
    + ` The generator says so rather than emitting code for a configuration it cannot express. The line${errs === 1 ? ' is' : 's are'} marked below.</div>`
    : todos ? `<div class="pmnote warn">${todos} TODO section${todos === 1 ? '' : 's'} — the generator could not work something out and said so instead of emitting plausible-looking bits.`
      + ` It compiles; it just does less than the configuration asks for. Marked below.</div>` : '';
  // `kind` is cComplaints' own vocabulary ('error' / 'todo') and is used as the class
  // verbatim, so a new kind cannot silently stop being highlighted the way a hand-written
  // mapping would. (It did: the class said `error` and the stylesheet said `err`, and the
  // banner counted a line the table was not marking.)
  code.innerHTML = note + '<table><tbody>' + lines.map((l, i) => {
    const k = marks[i + 1];
    const text = file.language === 'c' ? esc(l).replace(/\b(void|const|static|int|return|if|while|uint32_t)\b/g, '<b>$1</b>') : esc(l);
    return `<tr${k ? ` class="${attr(k)}"` : ''}${k ? ` id="pm-l${i + 1}"` : ''}>`
      + `<td class="ln">${i + 1}</td><td>${text || '&nbsp;'}</td></tr>`;
  }).join('') + '</tbody></table>';
  // Land on the first complaint if it is below the fold - an #error 400 lines down a
  // file nobody scrolled is how a wrong identifier ships. Only if it is below the fold:
  // scrolling when it is already visible would push the banner above it out of view.
  const firstBad = Object.keys(marks).map(Number).sort((a, b) => a - b)[0];
  code.scrollTop = 0;
  if (firstBad) {
    const row = code.querySelector('#pm-l' + firstBad);
    if (row) {
      const rr = row.getBoundingClientRect(), cr = code.getBoundingClientRect();
      if (rr.bottom > cr.bottom) code.scrollTop += (rr.top - cr.top) - code.clientHeight / 3;
    }
  }
}

function pmCopy(file) {
  const done = () => toast(`Copied ${file.name}`);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(file.text).then(done, () => pmCopyFallback(file, done));
  } else pmCopyFallback(file, done);
}
function pmCopyFallback(file, done) {
  // file:// pages and older engines refuse the async clipboard; a selected textarea and
  // execCommand still work there, and failing silently would be worse than either.
  const ta = document.createElement('textarea');
  ta.value = file.text;
  ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  ok ? done() : toast('Could not copy — select the text and copy it yourself');
}

/**
 * §7 P2's last item — the print view. `file.text` here IS `pinoutSvg()`'s own output:
 * the identical string `generateAll()` already put in the Project Manager's file list,
 * dropped into `#print-pinout` unmodified. Not a second renderer — the live canvas
 * (`renderChip()`/`exportSvg()`) measures real glyph widths off a rendered `<text>` and
 * reads the page's own `var(--x)` colours, neither of which a print stylesheet can rely
 * on holding still; `pinoutSvg()` is the one renderer that was ALREADY self-styled and
 * headless-safe for exactly this reason (see its own doc-comment, app/engine/export.js).
 * `window.print()` is absent from jsdom (`tests/lib/app.js` filters the resulting
 * "Not implemented" jsdomError as noise, not a real problem), so it is called only when
 * the browser actually has it - never a silent no-op mistaken for "nothing to print".
 */
function printPinout(file) {
  const box = document.getElementById('print-pinout');
  if (!box) return;
  box.innerHTML = `<h1>${esc(M.mcu.name)} — ${esc(S.pkg)} pinout</h1>${file.text}`;
  if (typeof window.print === 'function') window.print();
}

// ---- the ZIP writer, which lives in the engine --------------------------------
//
// Browser mode has to deliver a FOLDER and has no filesystem, so an archive is the only
// shape that works. The writer itself is `app/engine/zip.js`, which build.py bundles into
// this page as `zipFiles` — ONE implementation, shared with the CLI, and exercised by
// `app/tests/zip.test.js` against a real unzipper. There used to be a second copy of the
// format here; it was never tested by anything, and a subtly wrong archive is exactly the
// kind of defect that only shows up in the user's Downloads folder.
/** `[{ path, text }]` as a downloadable ZIP Blob. */
function zipOf(entries) {
  return new Blob([zipFiles(entries)], { type: 'application/zip' });
}

/**
 * Generate the project, and deliver it. ONE action behind every Generate button.
 *
 * Three destinations, tried in this order:
 *   desktop                      → the shell's native folder picker
 *   browser with a chosen folder → written into <chosen>/<name>/, the shape the desktop
 *                                  build writes, refusing a non-empty target
 *   browser, nothing chosen      → ONE <name>.zip, the whole project under it
 *
 * The last one is why this is a single function. A browser has no filesystem, so an
 * archive is the only way it can hand over a FOLDER — and a download per file, which is
 * what the code button used to do, scattered unopenable fragments into Downloads.
 *
 * `window.generateProjectFiles` is the name src-tauri/desktop.js looks for, so defining it
 * here is what switches the desktop path on; the page still contains no Tauri code.
 */
window.generateProjectFiles = () => pmProjectFiles();
async function pmGenerate() {
  if (document.getElementById('generate').dataset.blocked === 'true') {
    showDock('problems');
    return;
  }
  const project = snapshots.project;
  const name = pmFolderName();
  const files = pmFileList().filter(f => !PM.skip.has(f.path));
  if (!files.length) { toast('Nothing selected to generate'); return; }
  const missing = pmMissingRequired(files);
  if (missing.length && !confirm(`Partial export. Required files excluded:\n${missing.join('\n')}\nContinue without them?`)) return;
  const bad = complaintsByFile(files);
  const errs = Object.values(bad).reduce((n, m) => n + Object.values(m).filter(k => k === 'error').length, 0);
  const warn = errs ? ` — ${errs} #error line(s), see the preview` : '';
  const flat = files.map(f => ({ path: f.path, text: f.text }));

  if (pmIsDesktop()) {
    try {
      const res = await window.desktopWriteProject(name, flat, { skipped: [...PM.skip] });
      if (!res || project !== snapshots.project) return;
      pmShowWritten(res.root, res.written);
      rememberGeneration(res.output || flat, project);
      toast(`Wrote ${res.written.length} file(s)${warn}`);
    } catch (e) { toast(String(e && e.message ? e.message : e)); }
    return;
  }

  if (PM.outDir) {
    // The project goes under <chosen>/<name>/, the same shape the desktop build writes.
    // A non-empty <name>/ is refused unless confirmed - the same rule the Rust side has.
    try {
      let existing = false;
      try {
        const probe = await PM.outDir.getDirectoryHandle(name);
        for await (const _ of probe.keys()) { existing = true; break; }
      } catch (e) { if (!e || e.name !== 'NotFoundError') throw e; }
      if (existing && !window.confirm(`"${name}" already exists in ${PM.outDir.name} and is not empty. Overwrite the generated files in it?`)) return;
      const root = await PM.outDir.getDirectoryHandle(name, { create: true });
      const output = await pmWriteToDir(root, flat, [...PM.skip]);
      const written = output.map(f => f.path);
      if (project !== snapshots.project) return;
      pmShowWritten(`${PM.outDir.name}/${name}`, written, { nameOnly: true });
      rememberGeneration(output, project);
      toast(`Wrote ${written.length} file(s) to ${PM.outDir.name}/${name}${warn}`);
    } catch (e) { toast(`Could not write the project: ${e && e.message ? e.message : e}`); }
    return;
  }

  const a = document.createElement('a');
  a.href = URL.createObjectURL(zipOf(flat.map(f => ({ path: `${name}/${f.path}`, text: f.text }))));
  a.download = `${name}.zip`;
  a.click();
  rememberGeneration(flat, project);
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`Downloaded ${name}.zip — ${files.length} file(s)${warn}`);
}

/**
 * Say where it went, and the two commands that follow it.
 *
 * A toast is the wrong shape for a path the user has to act on - it disappears, and it
 * cannot be selected. This is kept in PM.written and re-rendered with the section, so it
 * stays on screen until the next generate.
 */
function pmShowWritten(root, written, { loose = false, nameOnly = false } = {}) {
  PM.written = { root, count: written.length, loose, nameOnly };
  renderProjectManager();
}
function pmWrittenHtml() {
  const w = PM.written;
  if (!w) return '';
  // A browser folder handle exposes only the folder's NAME, never its path - the API is
  // built that way - so say "the folder you chose" rather than pretend to know more.
  const where = w.nameOnly ? `${esc(w.root)}  (the folder you chose)` : esc(w.root);
  let h = `<div class="pmwritten"><b>Wrote ${w.count} file${w.count === 1 ? '' : 's'} to</b>`
    + `<code class="pmpath">${where}</code>`;
  if (!w.loose) {
    h += `<b>Then, in a terminal:</b><code class="pmpath">cd "${esc(w.root)}"\npio run\npio run -t upload</code>`
      + `<p class="ro">The first build downloads the toolchain if PlatformIO has not seen this platform before.</p>`;
  }
  return h + `</div>`;
}

/**
 * The browser's only way to write where the user points: the File System Access API
 * (Edge and Chrome; Firefox and Safari do not have it, and then the panel says so and
 * downloads instead). The handle lives for this page load — a file:// page cannot keep
 * the permission across reloads, so the choice is per session, and the panel shows it.
 */
async function pmChooseOutDir() {
  if (typeof window.showDirectoryPicker !== 'function') return;
  try {
    PM.outDir = await window.showDirectoryPicker({ id: 'wchcube-output', mode: 'readwrite', startIn: 'documents' });
    PM.written = null;
    renderProjectManager();
  } catch (e) {
    if (e && e.name === 'AbortError') return;          // cancelled: not an error
    toast(`Could not open that folder: ${e && e.message ? e.message : e}`);
  }
}
async function pmWriteToDir(dir, files, skipped = []) {
  const previous = new Map();
  const folders = new Map();
  for (const f of files) {
    const prefix = f.path.slice(0, f.path.lastIndexOf('/') + 1);
    if (!folders.has(prefix)) folders.set(prefix, new Set());
    folders.get(prefix).add(f.path.slice(prefix.length));
  }
  for (const [prefix, names] of folders) {
    let d = dir;
    try {
      for (const seg of prefix.split('/').filter(Boolean)) d = await d.getDirectoryHandle(seg);
    } catch (err) {
      if (err.name === 'NotFoundError') continue;
      throw err;
    }
    for await (const name of d.keys()) {
      const path = prefix + name;
      if (skipped.includes(path)) continue;
      if (!names.has(name) && !/^wchcube_\w+\.[ch](?:\.bak(?:\.\d+)?)?$/.test(name)) continue;
      if (name.includes('.bak')) previous.set(path, '');
      else {
        const handle = await d.getFileHandle(name);
        previous.set(path, await (await handle.getFile()).text());
      }
    }
  }
  const output = planRegeneration(files, previous);
  for (const f of output) {
    const parts = f.path.split('/').filter(Boolean);
    let d = dir;
    for (const seg of parts.slice(0, -1)) d = await d.getDirectoryHandle(seg, { create: true });
    const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
    const w = await fh.createWritable();
    await w.write(f.text);
    await w.close();
  }
  return output;
}
/** One sentence for the panel: where a generate will put things, given the current state. */
function pmWhereText() {
  if (pmIsDesktop()) return 'The desktop build asks for a folder every time you generate.';
  if (PM.outDir) return `Writes into the folder you chose, "${PM.outDir.name}".`;
  if (typeof window.showDirectoryPicker === 'function') return 'No folder chosen — you get one .zip in your browser\'s Downloads folder. Choose one to write the project into it instead.';
  return 'This browser cannot write into a folder you choose (it has no File System Access API), so you get one .zip in its Downloads folder. Edge and Chrome can write a folder instead.';
}

// The breadcrumb button: the same action as the Project Manager's, literally the same
// function, so there is one behaviour rather than two that can drift apart.
(() => {
  const btn = document.querySelector('.gen');
  btn.title = 'Generate the whole PlatformIO project — preview every file first on the Project Manager tab';
  btn.onclick = pmGenerate;
})();
