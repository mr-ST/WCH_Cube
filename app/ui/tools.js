// ---------- 7b2. Tools: live resources and the MCU file -----------------------
let registerPreview = null;

// Capture even when Tools is hidden. Navigation and repaint are not edits, and
// loading another project (even on the same part) starts a fresh comparison.
function trackRegisterPreview() {
  if (registerPreview?.project === snapshots.project && registerPreview.key === snapshots.key) return;
  const words = rccWords();
  const remap = remapWord();
  if (remap?.parts.length) words.push(remap);
  const previous = registerPreview?.project === snapshots.project ? registerPreview.words : null;
  registerPreview = { project: snapshots.project, key: snapshots.key, words, previous };
}

function registerPreviewHtml() {
  const { words, previous } = registerPreview;
  const fmt = n => `<code>${hex(n).slice(0, -1)}</code>`;
  const bits = n => Array.from({ length: 32 }, (_, i) => i).filter(i => n & (1 << i)).join(', ');
  const rows = words.map(w => {
    const before = previous?.find(p => p.register === w.register);
    let diff = '';
    if (before) {
      // Outside the intersection of write masks the old or new bit is unknown.
      const changed = (before.value ^ w.value) & before.mask & w.mask;
      const added = w.mask & ~before.mask, removed = before.mask & ~w.mask;
      diff = changed ? `<mark>Changed bits: ${bits(changed)}</mark> · XOR ${fmt(changed)}` : 'No changed bits';
      if (added) diff += ` · Now written: ${bits(added)}`;
      if (removed) diff += ` · No longer written: ${bits(removed)}`;
    } else if (previous) diff = 'New write';
    const fields = w.parts.map(p => esc(p.periph
      ? `${p.periph}: ${p.name}${p.used ? '' : ' (unused)'}`
      : `${p.what}: ${p.note || p.raw}`));
    return `<tr data-register="${attr(w.register)}"><td><code>${esc(w.register)}</code></td>`
      + `<td>Value ${fmt(w.value)} · Mask ${fmt(w.mask)}${diff ? `<br>${diff}` : ''}`
      + (fields.length ? `<details><summary>Fields and notes</summary>${fields.join('<br>')}</details>` : '')
      + '</td></tr>';
  });
  for (const w of previous || []) {
    if (!words.some(p => p.register === w.register)) rows.push(`<tr><td>${esc(w.register)}</td><td>No longer written</td></tr>`);
  }
  return '<section class="register-preview toolsgaps"><h4>RCC / AFIO register preview</h4>'
    + (rows.length ? `<table class="toolstab">${rows.join('')}</table>` : '')
    + (words.length ? '<p class="ro">Encoded words only, not hardware readback or SDK calls. Bits outside the mask are preserved. '
      + (previous ? 'Changes compare with the previous configuration (bit 0 is the least significant).' : 'No previous configuration.')
      + '</p>' : '<p class="ro">No register words encoded for this configuration.</p>') + '</section>';
}

function resourceDashboard() {
  const item = (kind, target, label, detail) =>
    `<tr><td><button type="button" data-resource="${kind}" data-target="${attr(target)}">${esc(label)}</button></td>`
    + `<td>${esc(detail)}</td></tr>`;
  const card = (title, rows) => `<section><h4>${title} <span class="ro">${rows.length}</span></h4>`
    + (rows.length ? `<div class="resource-list"><table class="toolstab">${rows.join('')}</table></div>`
      : '<span class="ro">None configured</span>') + '</section>';
  const pins = Object.keys(E.pins).sort(pinSort);
  const gpio = pins.map(pin => {
    const p = E.pins[pin];
    return item('pin', pin, groupOf(pin).join('/'), (p.state === 'conflict' ? 'Conflict: ' : '') + p.label);
  });
  const dma = engineDmaRequests().map(r => {
    const controller = dmaControllerFor(r.channel)?.controller;
    const target = M.peripherals[controller] ? controller : r.owner;
    return item('dma', target, tmDmaCh(r.channel), r.request);
  });
  const irq = nvicVectors().filter(v => v.enabled).map(v =>
    item('irq', v.name, v.name, [v.fixed ? 'Always on' : '', v.handler, !v.available ? 'Unavailable' : ''].filter(Boolean).join(' · ')));
  const timers = timerOverview().timers.map(t =>
    item('timer', t.pid, t.pid, [tmHz(t.f.hz), ...t.channels.map(c => c.choice), ...t.icChannels.map(c => c.choice)].join(' · ')));
  const clocks = [];
  if (M.clock) {
    for (const n of clockGraph(M.clock, S.clock, clockCalc()).nodes) {
      if (n.off || !Number.isFinite(n.val)) continue;
      const name = n.id.replace(/^(pre|pll|drv):/, '');
      const source = n.id === 'SYSCLK' ? ` from ${S.clock.sys}` : '';
      clocks.push(item('clock', n.id, name, `${Number(n.val.toPrecision(7))} ${n.unit}${source}${n.over ? ' · Out of spec' : ''}`));
    }
  }
  const refs = gpioConstraints().filter(c => c.source && constraintActive(c)).map(c =>
    `<tr><td>${esc(c.reason || c.id)}</td><td>${esc(c.source)}</td></tr>`);
  return '<div class="toolshead"><h3>Resource dashboard</h3><p>Configured resources, not runtime activity. Select a resource to inspect it.</p></div>'
    + '<div class="toolsgrid resource-dashboard">'
    + card('GPIO pads', gpio) + card('DMA requests', dma) + card('Enabled IRQs', irq)
    + card('Timers', timers) + card('Clock tree', clocks)
    + (refs.length ? card('GPIO references · this package', refs) : '')
    + registerPreviewHtml() + '</div>';
}

function openResource(event) {
  const button = event.target.closest('[data-resource]');
  if (!button) return;
  const { resource, target } = button.dataset;
  const view = resource === 'timer' ? 'timers' : resource === 'clock' ? 'clock' : 'pinout';
  if (resource === 'timer') U.tmSel = target;
  document.querySelector(`.tab[data-view="${view}"]`).click();
  if (resource === 'clock') clockReveal(target);
  if (resource === 'pin') gotoPin(target);
  if (resource === 'dma') selectPeripheral(target);
  if (resource === 'irq') {
    selectPeripheral('NVIC');
    const row = [...document.querySelectorAll('.nvictab tbody tr')].find(tr => tr.cells[1].firstChild.textContent === target);
    row?.scrollIntoView?.({ block: 'center' });
    row?.querySelector('[data-nv]')?.focus();
  }
}

// ---------- MCU file coverage ------------------------------------------------
//
// D4, decided rather than deferred: the tab was a `disabled` placeholder through two
// rounds, which is a dead control, and the two ways out were remove it or implement it.
// Removing it fails `tests/layout.test.js`, which asserts the four tab names and belongs
// to AGENT-4; implementing it costs nobody a cross-area edit. So: implemented, and
// deliberately as a REPORT rather than a feature - every number below is read from the
// loaded model, nothing here can change a configuration, and no capability is invented.
//
// The column that earns the tab is "not stated". A part is added when its MCU file is
// complete, and until now "is this part fully described?" was a question you answered by
// grepping YAML. With a second family landing this round it is worth one panel.
function renderTools() {
  if (M?.mcu) trackRegisterPreview();
  const el = document.getElementById('tools');
  if (!el || !el.closest('.view').classList.contains('active')) return;
  if (!M || !M.mcu) { el.innerHTML = '<div class="empty">No MCU file is loaded.</div>'; return; }

  const gaps = [];                       // every "the file does not say" line, with why it matters
  const note = (what, why) => gaps.push({ what, why });

  // --- packages and part numbers
  const vs = Object.entries(M.mcu.variants || {});
  const noBoard = vs.filter(([, i]) => !i.pio_board).map(([v]) => v);
  const pkgs = Object.keys(M.packages || {});
  const noGeometry = pkgs.filter(p => !PACKAGES[p]);
  if (noBoard.length) {
    note(`${noBoard.length} part number${noBoard.length === 1 ? '' : 's'} with no PlatformIO board`,
      `${noBoard.join(', ')} — no project can be generated for ${noBoard.length === 1 ? 'it' : 'them'}`);
  }
  if (noGeometry.length) {
    note(`${noGeometry.length} package${noGeometry.length === 1 ? '' : 's'} with no drawing`,
      `${noGeometry.join(', ')} — the chip view cannot draw ${noGeometry.length === 1 ? 'it' : 'them'}`);
  }

  // --- peripherals
  const periphs = Object.entries(M.peripherals || {});
  const noParams = periphs.filter(([, P]) => !(P.params || []).length).map(([p]) => p);
  if (noParams.length) {
    note(`${noParams.length} peripheral${noParams.length === 1 ? '' : 's'} with no parameters`,
      `${noParams.join(', ')} — their Parameter Settings tab does not appear`);
  }

  // Two facts the coverage ledger put in the file, and they are the only two rows on this
  // tab that report the STATE OF THE FILE rather than the state of the silicon. Both are
  // read by the engine (`openPadPeripherals` / `unclaimableSignals`) rather than worked
  // out here, so the same question has one answer and a unit test can ask it.
  //
  // The first is the ledger's queue - `pins: { open: true, owner:, task: }` is the one
  // form that says "nobody has written this down yet", as opposed to `pins: { none: true,
  // source: }`, which says the silicon has no pad and cites the table. The owner's name
  // comes out of the file, so no part is named in this app.
  //
  // The second is a `signal_pins:` row no setting names: a pad the pin grid cannot
  // offer and the generated C never muxes. `validate_mcu.py` makes that an ERROR, so it
  // reads "none" on every part that ships and the row exists to keep saying so.
  const openPads = openPadPeripherals();
  const openOwners = [...new Set(openPads.map(o => o.owner).filter(Boolean))];
  const unreachable = unclaimableSignals();
  // And the third: peripherals the app has no name for. `unnamedPeripherals()` is empty
  // on every part that ships, and this row is how it stays that way - a block nobody has
  // described shows its abbreviation and nothing else, which is easy not to notice.
  const unnamed = unnamedPeripherals(M);

  // --- interrupts
  const vectors = (M.nvic || {}).vectors || [];
  const noHandler = vectors.filter(v => !v.handler).map(v => v.name);
  const orphan = vectors.filter(v => v.peripheral && !M.peripherals[v.peripheral]).map(v => v.name);
  if (vectors.length && noHandler.length) {
    note(`${noHandler.length} vector${noHandler.length === 1 ? '' : 's'} with no handler symbol`,
      `${noHandler.slice(0, 6).join(', ')}${noHandler.length > 6 ? ', …' : ''} — an ISR cannot be linked without it`);
  }
  if (orphan.length) note(`${orphan.length} vector${orphan.length === 1 ? '' : 's'} owned by a peripheral this file does not define`, orphan.join(', '));
  if (!vectors.length) note('no interrupt vectors', 'the NVIC entry and every NVIC Settings tab are absent');

  // --- DMA, clocks, codegen
  // `dmaControllers()` reads EITHER shape - a single fixed-table object (every part
  // before CH32H417) or a LIST that may hold a `mux:`-shaped crossbar controller
  // (CH32H417's DMA1/DMA2) - so this warning fires only when the part truly has no
  // DMA surface at all, not merely because `M.dma` is not the single-object shape
  // this check used to assume.
  const dmaCtrls = typeof dmaControllers === 'function' ? dmaControllers() : [];
  if (!dmaCtrls.length) note('no DMA request map', 'the DMA1 channel table and every DMA Settings tab are absent');
  if (!(M.gpio || {}).speeds) note('no gpio.speeds', 'the output-speed column falls back to codegen.speeds');
  if (!M.codegen) note('no codegen: block', 'generated C will carry TODOs instead of register writes');
  else if (!M.codegen.header) note('codegen.header is missing', 'generated C will not know which SDK header to include');

  const cat = {};
  for (const [p, P] of periphs) (cat[P.category || 'Other'] ||= []).push(p);
  // The same order the tree uses, because this is the same question asked in a different
  // place: an unsorted list here beside a sorted one there would read as two answers.
  for (const list of Object.values(cat)) list.sort(periphOrder);

  const row = (k, v) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`;
  const list = a => a.length ? esc(a.join(', ')) : '<span class="ro">none</span>';

  el.onclick = openResource;
  el.innerHTML = resourceDashboard() + `<div class="toolshead"><h3>${esc(M.mcu.name)}</h3>`
    + `<p>Everything below is read from <code>${esc(M.mcu.name)}</code>'s MCU file. Nothing on this tab`
    + ` changes a configuration — it answers "what does this part have, and what has nobody written down yet".</p></div>`
    + `<div class="toolsgrid">`
    + `<section><h4>Part</h4><table class="toolstab">`
    + row('Core', esc(M.mcu.core || '—'))
    + row('Memory', `${esc(String(M.mcu.flash_kb ?? '?'))} KB flash · ${esc(String(M.mcu.sram_kb ?? '?'))} KB SRAM`)
    + row('Max SYSCLK', M.mcu.max_sysclk_mhz ? `${esc(String(M.mcu.max_sysclk_mhz))} MHz` : '<span class="ro">not stated</span>')
    + row('Packages', `${pkgs.length} — ${list(pkgs)}`)
    + row('Part numbers', `${vs.length} — ${list(vs.map(([v]) => v))}`)
    + `</table></section>`
    + `<section><h4>Clock</h4><table class="toolstab">`
    + row('Oscillators', list(Object.keys((M.clock || {}).sources || {})))
    + row('SYSCLK sources', list([...(((M.clock || {}).sysclk || {}).sources || [])]))
    + row('PLL', (M.clock || {}).pll ? `×${esc(((M.clock.pll.multipliers || []).join(', ')))}` : '<span class="ro">this part has none</span>')
    + row('Prescalers', list(Object.keys((M.clock || {}).prescalers || {})))
    + row('GPIO speeds', list((typeof gpioSpeeds === 'function' ? gpioSpeeds() : []).map(s => s.name)))
    + `</table></section>`
    + `<section><h4>Peripherals <span class="ro">${periphs.length}</span></h4><table class="toolstab">`
    + Object.entries(cat).sort((a, b) => {
      // The headings in the same order the tree puts them, for the same reason the items
      // are sorted: the tree leads with System Core and a report that leads with whatever
      // the file happened to list first is a second, differently-ordered answer.
      const ia = CAT_ORDER.indexOf(a[0]), ib = CAT_ORDER.indexOf(b[0]);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a[0].localeCompare(b[0]);
    }).map(([c, ps]) => row(c, `${ps.length} — ${list(ps)}`)).join('')
    + row('Pads not extracted yet', openPads.length
      ? `${openPads.length} — ${list(openPads.map(o => o.pid))}`
        + (openOwners.length ? ` <span class="ro">(owner: ${esc(openOwners.join(', '))})</span>` : '')
      : '<span class="ro">none</span>')
    + row('Routed, no setting claims it', unreachable.length
      ? `${unreachable.length} — ${list(unreachable.map(u => `${u.pid} ${u.signal}`))}`
      : '<span class="ro">none</span>')
    // The third state-of-the-file row. A peripheral the app cannot name is shown by its
    // abbreviation alone with no description - honest, but it should be visible rather
    // than just quiet, and this is where it shows up. Empty on every part that ships.
    + row('Peripheral with no description', unnamed.length
      ? `${unnamed.length} — ${list(unnamed)}`
      : '<span class="ro">none</span>')
    + `</table></section>`
    + `<section><h4>Interrupts and DMA</h4><table class="toolstab">`
    + row('Vectors', vectors.length ? String(vectors.length) : '<span class="ro">none</span>')
    + row('Priority bits', ((M.nvic || {}).scheme || {}).priority_bits !== undefined
      ? String(M.nvic.scheme.priority_bits) : '<span class="ro">not stated</span>')
    + row('DMA controller', dmaCtrls.length ? esc(dmaCtrls.map(c => c.controller).filter(Boolean).join(', ')) : '<span class="ro">none</span>')
    + row('DMA channels', dmaCtrls.length
      ? String(dmaCtrls.reduce((n, c) => n + (c.mux ? (c.mux.count || 0) : Object.keys(c.requests || {}).length), 0))
      : '<span class="ro">none</span>')
    + row('DMA requests', dmaCtrls.length && typeof dmaAllRequests === 'function'
      ? String(dmaAllRequests().length) : '<span class="ro">none</span>')
    + row('EXTI lines', ((M.exti || {}).lines) ? String(Object.keys(M.exti.lines).length) : '<span class="ro">none</span>')
    + `</table></section>`
    + `<section class="toolsgaps"><h4>Not stated by this file <span class="ro">${gaps.length}</span></h4>`
    + (gaps.length
      ? `<table class="toolstab">${gaps.map(g => row(g.what, `<span class="ro">${esc(g.why)}</span>`)).join('')}</table>`
      : `<p class="allgood">Everything this app reads is present. Nothing is falling back to a default.</p>`)
    + `<p class="ro">A gap here is not a defect — it is a fact nobody has written down yet, and it says which`
    + ` part of the app goes quiet because of it.</p></section>`
    + `</div>`;
}

