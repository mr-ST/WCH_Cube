// ---- a DMA controller in System Core: every channel, what can use it, and what is
// on it ------------------------------------------------------------------------
// `dmaState()` is the same engine call the shared-resource warnings come from and
// `dmaConflicts()` is the hard "two requests, one channel" list, so this table and the
// banners above it cannot disagree. Configuring a request is the DMA Settings tab on its
// peripheral; this is the one place that shows every channel at once.
//
// Two shapes, because a fixed-table channel and a crossbar channel answer a different
// question. A fixed-table channel's legal requests are a small, silicon-wired list -
// "what CAN this channel carry" is worth enumerating. A `mux:` channel can carry ANY
// of its controller's whole shared catalogue (`dmaLegalChannels()`'s own doc-comment),
// so the honest question is "what DOES it carry" - the configured request, or, for one
// nothing was configured on, the crossbar's own 0-indexed reset default
// (`dmaMuxChannels()`, resources.js) rather than a blank cell implying "nothing routed"
// when the silicon disagrees.
function dmaChannelTable(controller) {
  const d = controller;
  if (!d) return '';
  return d.mux ? dmaMuxChannelTable(d) : dmaFixedChannelTable(d);
}

function dmaFixedChannelTable(d) {
  if (!d.requests) return '';
  const st = hasDmaState() ? dmaState() : null;
  const stCh = st && st.channels;
  const defs = d.request_defaults || {};
  const owner = r => (M.peripherals[r] ? r : String(r).split('_')[0]);
  const configured = {};                    // channel -> the requests the USER configured
  for (const r of engineDmaRequests()) (configured[r.channel] ||= []).push(r);
  const clash = {};
  if (hasDmaConflicts()) for (const c of dmaConflicts()) clash[String(c.channel)] = c;
  const rows = [];
  for (let ch = 1; ch <= (d.channels || Object.keys(d.requests).length); ch++) {
    const list = d.requests[ch] || d.requests[String(ch)] || [];
    const live = (stCh && stCh[ch]) ? stCh[ch].live : [];
    const mine = (configured[String(ch)] || []).map(r => r.request);
    const cells = list.map(r => {
      const o = owner(r);
      const used = mine.includes(r);
      const on = live.includes(r);
      const dir = used ? dmaParamValue(r, 'dir') : (defs[r] || {}).dir;
      const link = M.peripherals[o] ? `<a data-goto="${attr(o)}" title="Go to ${attr(o)}">${esc(r)}</a>` : esc(r);
      const why = used ? 'configured on this channel' : on ? 'that peripheral is switched on, but no DMA request is configured' : 'that peripheral is off';
      return `<span class="dreq${used ? ' used' : on ? ' on' : ''}" title="${attr(`${r} — owner ${o}${dir ? `, ${used ? '' : 'default '}direction ${dir}` : ''}; ${why}`)}">${link}${dir ? `<small>${esc(dir)}</small>` : ''}</span>`;
    }).join('');
    const c = clash[String(ch)];
    rows.push(`<tr class="${c ? 'clash' : mine.length ? 'used' : ''}"${c ? ` title="${attr(c.text)}"` : ''}>`
      + `<td>${ch}</td><td>${cells || '<span class="ro">no request maps here</span>'}</td>`
      + `<td>${c ? `<b class="clashowners">${esc(c.owners.join(' + '))}</b>`
        : mine.length ? esc([...new Set((configured[String(ch)] || []).map(r => r.owner))].join(', '))
          : '<span class="ro">—</span>'}</td></tr>`);
  }
  const on = typeof isEnabled === 'function' && d.controller ? isEnabled(d.controller) : true;
  const off = !on
    ? `<div class="paramhead">${esc(d.controller)} is switched off: the requests configured on its channels stay in the project, but none of them is in the generated code. Adding a request on a peripheral's DMA Settings tab switches it on.</div>` : '';
  return `<div class="paramhead"><b>${esc(d.controller)} channels</b> — what each channel can carry, and what is configured on it.`
    + ` Configure a request on its peripheral's <b>DMA Settings</b> tab. A channel with two configured requests is outlined`
    + ` and names both owners: one channel serves one request, and the generated C says <code>#error</code> rather than picking.</div>${off}`
    + `<table class="dmach"><thead><tr><th>Channel</th><th>Requests this channel can carry</th><th>Configured</th></tr></thead>`
    + `<tbody>${rows.join('')}</tbody></table>`;
}

// The crossbar shape: any of the whole shared catalogue on any channel, so what is
// shown is what is ACTUALLY on the channel right now - configured, or the honest
// reset default (see dmaMuxChannels()'s own doc-comment for why that is not "empty").
function dmaMuxChannelTable(d) {
  if (typeof dmaMuxChannels !== 'function') return '';
  const rows_ = dmaMuxChannels(d);
  if (!rows_.length) return '';
  const clash = {};
  if (hasDmaConflicts()) for (const c of dmaConflicts()) clash[String(c.channel)] = c;
  const rows = rows_.map(r => {
    const c = clash[r.channel];
    let cell, owners;
    if (c) {
      cell = `<b class="clashowners">${esc(c.owners.join(' + '))}</b>`;
      owners = c.owners.join(' + ');
    } else if (r.configured.length) {
      cell = r.configured.map(x => {
        const link = M.peripherals[x.owner] ? `<a data-goto="${attr(x.owner)}" title="Go to ${attr(x.owner)}">${esc(x.request)}</a>` : esc(x.request);
        const dir = dmaParamValue(x.id, 'dir');
        return `<span class="dreq used" title="${attr(`${x.request} — owner ${x.owner}, configured on this channel${dir ? `, direction ${dir}` : ''}`)}">${link}${dir ? `<small>${esc(dir)}</small>` : ''}</span>`;
      }).join('');
      owners = [...new Set(r.configured.map(x => x.owner))].join(', ');
    } else {
      const link = r.resetOwner && M.peripherals[r.resetOwner]
        ? `<a data-goto="${attr(r.resetOwner)}" title="Go to ${attr(r.resetOwner)}">${esc(r.resetRequest)}</a>` : esc(r.resetRequest || '?');
      const why = r.resetLive
        ? `nothing is configured on this channel, so it is still at the crossbar's power-on default — DMAMUX's mux field is 0-indexed and resets to 0, which IS request ${esc(r.resetRequest)} — and ${esc(r.resetOwner)} is switched on right now, so this is a live, unconfigured route`
        : `nothing is configured on this channel, so it is still at the crossbar's power-on default — DMAMUX's mux field is 0-indexed and resets to 0, which IS request ${esc(r.resetRequest)} — ${esc(r.resetOwner || 'its owner')} is off, so nothing actually fires today`;
      cell = `<span class="dreq unrouted${r.resetLive ? ' on' : ''}" title="${attr(why)}">${link}<small>reset default${r.resetLive ? ', LIVE' : ''}</small></span>`;
      owners = '<span class="ro">—</span>';
    }
    return `<tr class="${c ? 'clash' : r.configured.length ? 'used' : r.resetLive ? 'on' : ''}"${c ? ` title="${attr(c.text)}"` : ''}>`
      + `<td>${r.channel}</td><td>${cell}</td><td>${c ? `<b class="clashowners">${esc(c.owners.join(' + '))}</b>` : owners}</td></tr>`;
  });
  const on = typeof isEnabled === 'function' && d.controller ? isEnabled(d.controller) : true;
  const off = !on
    ? `<div class="paramhead">${esc(d.controller)} is switched off: the requests configured on its channels stay in the project, but none of them is in the generated code. Adding a request on a peripheral's DMA Settings tab switches it on.</div>` : '';
  return `<div class="paramhead"><b>${esc(d.controller)} channels</b> — any of ${Object.keys(muxCatalogue_(d)).length || '?'} requests can be routed to`
    + ` any channel through the DMAMUX crossbar, so this shows what each channel ACTUALLY carries: configured, or the crossbar's own`
    + ` power-on default — an unconfigured channel is NOT "no request", it reads as request 1 until something else is routed there`
    + ` (RM ch.10; a channel marked <b>reset default, LIVE</b> has that default request's own owner switched on right now).`
    + ` Configure a request on its peripheral's <b>DMA Settings</b> tab.</div>${off}`
    + `<table class="dmach"><thead><tr><th>Channel</th><th>What's actually routed</th><th>Owner</th></tr></thead>`
    + `<tbody>${rows.join('')}</tbody></table>`;
}
const muxCatalogue_ = d => (d.mux && d.mux.requests) || {};

// ---- DMA Settings, per peripheral ---------------------------------------------
//
// A table of this peripheral's configured requests with Add / Delete, and the selected
// row's DMA_InitTypeDef fields below it. Those fields are rendered by the SAME editors
// as Parameter Settings: `dma.channel_params` is deliberately the same schema as
// `params:` and `dmaParamDefs()` returns what `getParams()` returns, so there is one set
// of editors and one set of rules rather than two that can disagree.
//
// **The channel is not a selector unless the part actually offers a choice.** All 23 of
// CH32V006's requests are wired to exactly one channel, so `legalChannels` comes back one
// long and the cell is fixed text - the same rule as `gpio.speeds`, and computed from the
// map rather than assumed, so a part whose request can reach several channels gets a real
// selector without this code changing.
let dmaPick = null;                 // UI-only: which request row is open. Not in S.
function dmaTable(pid) {
  const all = engineDmaRequests();
  const mine = all.filter(r => r.owner === pid);
  const addable = (hasDmaAdd() ? dmaAddableRequests() : []).filter(r => r.owner === pid);
  const clash = {};
  if (hasDmaConflicts()) for (const c of dmaConflicts()) for (const id of c.ids) clash[id] = c;
  if (!mine.some(r => r.id === dmaPick)) dmaPick = mine.length ? mine[0].id : null;

  const rows = mine.map(r => {
    const c = clash[r.id];
    const ch = r.legalChannels.length > 1
      ? `<select data-dr="${attr(r.id)}" data-dk="channel" aria-label="${attr(`${r.request} channel`)}">`
        + r.legalChannels.map(x => `<option${String(x) === r.channel ? ' selected' : ''}>${x}</option>`).join('') + '</select>'
      : `<span class="fixedval" title="${attr(`${r.request} is wired to channel ${r.channel} only`)}">${esc(r.channel)}</span>`;
    return `<tr class="${r.id === dmaPick ? 'sel' : ''}${c ? ' clash' : ''}" data-dpick="${attr(r.id)}">`
      + `<td>${esc(r.request)}</td><td>${ch}</td>`
      + `<td>${esc(String(dmaParamValue(r.id, 'dir') ?? '—'))}</td>`
      + `<td>${esc(String(dmaParamValue(r.id, 'pl') ?? dmaParamValue(r.id, 'priority') ?? '—'))}</td>`
      + `<td><button class="dmadel" data-ddel="${attr(r.id)}" title="${attr(`Remove ${r.request}`)}" aria-label="${attr(`Remove ${r.request}`)}">✕</button></td></tr>`;
  }).join('');

  let h = `<div class="paramhead">DMA requests ${esc(pid)} can make, and how each one is configured.`
    + ` The buffer addresses are not here: <code>DMA_PeripheralBaseAddr</code> and the memory address are`
    + ` your application's buffer, not a configuration choice. <b>Buffer length</b> is optional: at 0 the`
    + ` generated C leaves <code>DMA_BufferSize</code> to you as well; set, it is generated and the Waveforms tab`
    + ` draws the half- and full-transfer points.</div>`;
  for (const c of Object.values(clash).filter((v, i, a) => a.indexOf(v) === i)) {
    h += `<div class="pmnote bad" style="position:static">⚠ ${esc(c.text)} — <b>${esc(c.owners.join(' and '))}</b>.`
      + ` The generated C will say <code>#error</code> rather than pick one.</div>`;
  }
  h += `<table class="dmatab"><thead><tr><th>Request</th><th>Channel</th><th>Direction</th><th>Priority</th><th></th></tr></thead>`
    + `<tbody>${rows || `<tr><td colspan="5" class="ro">No DMA request configured for ${esc(pid)} yet.</td></tr>`}</tbody></table>`;
  // A fixed-table request has ONE home channel (`r.channel`); a crossbar request
  // (`dmaAllRequests()`'s own `channel: ''` for a `mux:` catalogue entry - it has no
  // ONE home) shows its full legal range instead of a blank "channel " - the real
  // hardware fact, not a placeholder.
  const addLabel = r => r.channel ? `channel ${r.channel}`
    : (typeof dmaLegalChannels === 'function' ? `any of channels ${dmaLegalChannels(r.request).join(', ')}` : 'any channel');
  h += `<div class="dmaadd">`
    + (addable.length
      ? `<select id="dma-add" aria-label="DMA request to add">`
        + addable.map(r => `<option value="${attr(r.request)}">${esc(r.request)} — ${esc(addLabel(r))}</option>`).join('')
        + `</select><button id="dma-add-go">Add</button>`
      : `<span class="ro">${mine.length ? `Every DMA request ${esc(pid)} has is configured.` : `${esc(pid)} has no DMA request on this part.`}</span>`)
    + `</div>`;

  // The selected row's DMA_InitTypeDef fields, through the Parameter Settings editors.
  // Resolved from the SELECTED REQUEST's own controller, not `M.dma` directly - on a
  // part with more than one controller (CH32H417: DMA1/DMA2), `M.dma` is a LIST and
  // `.init_struct`/`.request_notes` live on each entry, possibly differently.
  const sel = mine.find(r => r.id === dmaPick);
  if (sel) {
    const selCtrl = (typeof dmaControllerFor === 'function' && dmaControllerFor(sel.channel)) || {};
    const defs = hasDmaParams() ? dmaParamDefs(sel.channel) : [];
    h += `<div class="section-h">${esc(sel.request)} — ${esc(selCtrl.init_struct || 'DMA_InitTypeDef')}</div>`
      + paramTableFrom(defs.map(d => Object.assign({}, d, { value: dmaParamValue(sel.id, d.key) })), {
        owner: sel.id, head: `${sel.request} on channel ${sel.channel}`,
        attrs: { o: 'dp', k: 'dn' }, keyPrefix: 'DMA',
        note: (selCtrl.request_notes || {})[sel.request] || '',
      });
  }
  return h;
}

// ---- NVIC ---------------------------------------------------------------------
//
// One table, two callers: the NVIC entry in System Core shows every vector, and a
// peripheral's NVIC Settings tab shows the ones it owns. Same renderer, so the two views
// cannot drift apart.
//
// **The priority ranges come from `nvic.scheme`, never from CubeMX muscle memory.** The
// PFIC on this part implements TWO priority bits, not four: PFIC_IPRIORx [5:0] are
// reserved and write-invalid (RM 6.5.2.21), so with nesting on it is one preemption bit
// and one sub-priority bit, both 0-1. A spinner offering 0-15 would be offering settings
// the silicon throws away. A field the active grouping gives zero bits is rendered as
// fixed text, not a disabled control - the same rule as the GPIO speed column.
// A priority is settable whether or not the vector is enabled: the value is stored
// either way, and disabling the control because of another control's state is the thing
// round 2 forbade. Zero bits in the active grouping IS a hardware fact, and that renders
// as fixed text - never as a disabled select.
function nvicPriorityCell(v, which, spec) {
  if (!spec) return '<span class="ro">—</span>';
  const value = which === 'preempt' ? v.preempt : v.sub;
  if (spec.max <= spec.min) {
    return `<span class="fixedval" title="${attr(`This grouping gives ${which === 'preempt' ? 'preemption' : 'sub-'}priority ${spec.bits || 0} bits, so ${spec.min} is the only value`)}">${spec.min}</span>`;
  }
  let o = '';
  for (let i = spec.min; i <= spec.max; i++) o += `<option${i === value ? ' selected' : ''}>${i}</option>`;
  return `<select data-nv="${attr(v.name)}" data-nk="${which}" aria-label="${attr(`${v.name} ${which} priority`)}">${o}</select>`;
}

/**
 * The Enabled cell.
 *
 * It used to be a `disabled` checkbox whenever the owning peripheral was switched off,
 * which is exactly what round 2 forbids: greying is for an option the MCU data says the
 * part does not have, never a consequence of another control's state. "USART1 is off" is
 * UI state. So instead of a dead checkbox the cell says so and offers the fix - one click
 * to the peripheral that has to be switched on first. A live control that explains itself
 * beats a grey one that does not.
 */
function nvicEnableCell(v) {
  if (v.fixed) {
    return `<span class="fixedval" title="${attr(`${v.name} is always active on this core and cannot be switched off`)}">always on</span>`;
  }
  if (v.peripheral && !M.peripherals[v.peripheral]) {
    return `<span class="ro" title="${attr(`${M.mcu.name} has no ${v.peripheral}`)}">not on this part</span>`;
  }
  if (v.lines && !v.available && !v.enabled) {
    return `<a data-goto="GPIO" class="needson" title="Assign a GPIO_EXTI pin without a line conflict">No routed EXTI input</a>`;
  }
  if (!v.available && v.peripheral && !v.lines) {
    return `<a data-goto="${attr(v.peripheral)}" class="needson"`
      + ` title="${attr(`${v.peripheral} is switched off. Switch it on and this interrupt can be enabled.`)}">${esc(v.peripheral)} is off</a>`;
  }
  return `<input type="checkbox" data-nv="${attr(v.name)}" data-nk="enabled"${v.enabled ? ' checked' : ''}`
    + ` aria-label="${attr(`Enable the ${v.name} interrupt`)}">`;
}

function nvicTable(rows, { showOwner }) {
  const g = hasNvicGroups() ? nvicGroup() : null;
  const pre = g && g.preempt ? { min: g.preempt.min || 0, max: g.preempt.max || 0, bits: g.preempt.bits || 0 } : null;
  const sub = g && g.sub ? { min: g.sub.min || 0, max: g.sub.max || 0, bits: g.sub.bits || 0 } : null;
  if (!rows.length) return '<div class="empty">No interrupt vector belongs to this peripheral.</div>';
  const isr = v => v.system ? '<span class="ro">—</span>'
    : `<input type="number" min="0" step="any" data-nv="${attr(v.name)}" data-nk="isr_us" value="${v.isr_us ?? ''}" placeholder="—"`
      + ` aria-label="${attr(`${v.name} handler run time in microseconds`)}">`;
  const body = rows.map(v => {
    const who = v.system ? '<span class="ro">core</span>'
      : M.peripherals[v.peripheral] ? `<a data-goto="${attr(v.peripheral)}" title="Go to ${attr(v.peripheral)}">${esc(v.peripheral)}</a>`
        : esc(v.peripheral || '—');
    return `<tr class="${v.enabled ? 'on' : ''}${v.available ? '' : ' off'}" title="${attr(v.description || v.name)}">`
      + `<td>${v.vector}</td><td>${esc(v.name)}<br><code>${esc(v.irqn || '')}</code></td>`
      + (showOwner ? `<td>${who}</td>` : '')
      + `<td>${nvicEnableCell(v)}</td><td>${nvicPriorityCell(v, 'preempt', pre)}</td><td>${nvicPriorityCell(v, 'sub', sub)}</td>`
      + `<td><code>${esc(v.handler || '')}</code></td><td>${isr(v)}</td></tr>`;
  }).join('');
  return `<table class="nvictab${showOwner ? '' : ' noowner'}"><thead><tr><th>No.</th><th>Interrupt</th>`
    + (showOwner ? '<th>Owner</th>' : '')
    + `<th>Enabled</th><th>Preemption priority</th><th>Sub priority</th>`
    + `<th title="the symbol in the startup vector table your ISR must be called to be linked in">Handler</th>`
    + `<th title="your estimate of how long the handler runs; the Waveforms tab draws each run, the CPU load and the requests it loses">ISR, µs</th></tr></thead>`
    + `<tbody>${body}</tbody></table>`;
}

/** One delegated writer for both callers. Every write goes through the engine. */
document.getElementById('cbody').addEventListener('change', e => {
  const el = e.target; if (!el.dataset.nv) return;
  try {
    const k = el.dataset.nk;
    setNvicVector(el.dataset.nv, { [k]: el.type === 'checkbox' ? el.checked : k === 'isr_us' && el.value === '' ? null : Number(el.value) });
  } catch (err) { toast(err.message); }
  renderAll();
});

/** The NVIC entry in System Core: the scheme, the grouping selector, every vector. */
function renderNvicOverview(mode, body) {
  const n = M.nvic || {};
  const sch = (hasNvicScheme() ? nvicScheme() : n.scheme) || {};
  const groups = hasNvicGroups() ? nvicGroups() : (sch.groups || []);
  const vectors = nvicVectorsOf('NVIC').slice().sort((a, b) => (a.vector || 0) - (b.vector || 0));
  const on = vectors.filter(v => v.enabled).length;

  // Facts about the silicon are not drawn with the yellow setting labels the editable
  // rows use - a read-only value wearing an editable row's clothes is its own kind of lie.
  const fact = (k, v) => `<dt>${esc(k)}</dt><dd>${v}</dd>`;
  let facts = '';
  if (sch.priority_bits !== undefined) {
    facts += fact('Priority bits', `${sch.priority_bits} of ${sch.register ? sch.register.bits_per_vector : 8}`
      + `${sch.register ? ` in <code>${esc(sch.register.name)}</code>` : ''}`
      + `${sch.priority_lsb !== undefined ? ` — bits [${sch.priority_lsb + sch.priority_bits - 1}:${sch.priority_lsb}]. The rest are reserved and write-invalid.` : ''}`);
  }
  if (sch.max_nesting !== undefined) facts += fact('Maximum nesting', sch.max_nesting);
  // One grouping is not a choice; show it as text. Two or more is a real selector.
  if (groups.length > 1 && hasSetNvicGroup()) {
    const i = hasNvicGroups() ? groups.indexOf(nvicGroup()) : 0;
    facts += fact('Priority grouping', `<select id="nvic-group" aria-label="Interrupt priority grouping">`
      + groups.map((x, j) => `<option value="${j}"${j === i ? ' selected' : ''}>${esc(x.name)}</option>`).join('')
      + `</select>`);
  } else if (groups.length === 1) {
    facts += fact('Priority grouping', esc(groups[0].name));
  }
  if ((sch.startup || []).length) {
    facts += fact('SDK startup', sch.startup.map(r => `${r.core ? `${esc(r.core)}: ` : ''}<code>${esc(r.file)}</code>`
      + ` sets CSR 0x804 = 0x${Number(r.intsyscr).toString(16).toUpperCase()} — ${esc(r.group)}`).join('<br>'));
  }
  mode.innerHTML = `<div class="nvicfacts"><p>${esc(n.controller || 'NVIC')} — ${vectors.length} interrupt vector${vectors.length === 1 ? '' : 's'} on this part,`
    + ` ${on} enabled.</p>` + (facts ? `<dl>${facts}</dl>` : '') + `</div>`
    + (E.resourceIssues || []).filter(r => r.kind === 'nvic').map(resIssueRow).join('');
  const gs = mode.querySelector('#nvic-group');
  if (gs) gs.onchange = () => {
    // Priorities already set are clamped into the new range by the engine, so re-render
    // everything rather than only this panel: a number elsewhere may have just moved.
    try { setNvicGroup(+gs.value); } catch (err) { toast(err.message); }
    renderAll();
  };

  body.innerHTML = `<div class="paramhead"><b>Two names per vector</b>, because the SDK uses two and they are not`
    + ` interchangeable: <code>IRQn</code> is what <code>NVIC_SetPriority</code> and <code>NVIC_EnableIRQ</code> take, and the <b>Handler</b> column is the`
    + ` symbol in the startup table your ISR must be called to be linked in. A vector whose peripheral is switched off`
    + ` cannot be enabled here — switch the peripheral on first.</div>`
    + nvicTable(vectors, { showOwner: true })
    + (sch.notes ? `<div class="paramhead" style="border:0;border-top:1px solid var(--line-soft);margin-top:6px">${esc(String(sch.notes).trim())}</div>` : '');
}
document.getElementById('cbody').addEventListener('click', e => {
  const a = e.target.closest('a[data-goto]'); if (!a) return;
  selectPeripheral(a.dataset.goto);
});

