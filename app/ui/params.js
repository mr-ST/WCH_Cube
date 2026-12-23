// ---- Parameter Settings ------------------------------------------------------
// Three shapes are in play while this settles (BOARD 11:20Z): AGENT-2's engine
// (`key`, `help`, `when`, plain-string options), AGENT-1's data (`name`, `notes`,
// `group`, `readonly`, `register`, options as {name, value}) and the stub this tab
// was built against. The table normalises all three rather than showing an empty
// panel while they converge, and it never writes anything the engine did not
// hand it a setter for.
const paramsClosed = new Set();          // "PID/Group" bands the user folded away

// paramKey() is the engine's now (app/engine/params.js) - identical rule, one owner,
// and two top-level consts of the same name would be a fatal SyntaxError in the bundle.
const paramLabel = d => String(d.name !== undefined ? d.name : d.key);
const paramNote = d => d.help || d.notes || '';
const paramReadonly = d => !!(d.readonly || d.computed);
function paramIsModified(r) {
  if (paramReadonly(r) || r.default === undefined) return false;
  if (r.type === 'bool') return Boolean(r.value) !== Boolean(r.default);
  return String(r.value) !== String(r.default);
}
function paramModBadge(r, resetAttrs, canReset) {
  if (!paramIsModified(r)) return '';
  const defTxt = r.type === 'bool' ? (r.default ? 'Enabled' : 'Disabled') : String(r.default);
  const dot = `<span class="pmod-dot" title="${attr(`Modified (default: ${defTxt})`)}" aria-label="Modified"></span>`;
  const btn = canReset
    ? `<button type="button" class="preset" ${resetAttrs} title="${attr(`Reset to default (${defTxt})`)}" aria-label="${attr(`Reset ${paramLabel(r)} to default`)}">\u21ba</button>`
    : '';
  return dot + btn;
}
// The note text EVERY parameter row shares: its own `help`/`notes`, plus - when
// `sdk_manual:`/`sdk_none:` says this value lives outside the generated struct -
// the SAME actionable text (register, value, `file:line`) the generated C comment
// carries (`manualNoteText()`, app/engine/params.js, called from both there and
// here). ONE function, called from both places a parameter row is drawn
// (`paramTable()`, the peripheral's own Parameter Settings tab, and
// `paramTableFrom()`, the DMA Settings tab's shared renderer) - they used to build
// this text twice, by hand, and the second copy never learned about `sdk_manual:`
// at all: `sdk_note` reached the generated C in full and stopped there, so
// USBHS/USBSS/USBPD's "Device bring-up" row read as a bare value with no
// explanation while the identical fact sat one click away in Generate (main's
// render check, CH32H417, 2026-09-14).
function paramRowNote(r) {
  const manual = r.sdk_manual ? manualNoteText('sdk_manual', r)
    : r.sdk_none ? manualNoteText('sdk_none', r) : '';
  return [paramNote(r), manual, r.register ? `register: ${r.register}` : ''].filter(Boolean).join(' — ');
}
// A definition note is reference text, often several sentences: two lines show, the rest
// is in the tooltip and opens while the row has focus.
const defNote = t => (t ? `<span class="pnote def" title="${attr(t)}">${esc(t)}</span>` : '');
// options are either ['A','B'] or [{name:'A',value:0}]
const paramOptions = d => (d.options || []).map(o => (o && typeof o === 'object' ? String(o.name) : String(o)));

/**
 * The per-INSTANCE rows: one group of editors for each live channel, layer or block.
 *
 * `channel_params` fills one struct once per instance (`app/engine/params.js`), and until
 * now it had NO editor anywhere in this page — so the generator would have emitted values
 * nobody could set. The noun comes from the data (`applies_per`), because "Channel 1" is
 * wrong for an LTDC layer and this page must not learn either word.
 *
 * Only LIVE instances are shown. An instance whose setting is off has no struct emitted
 * for it, so an editor for it would be a control with no effect — the same rule the GPIO
 * table's pull column follows.
 *
 * A peripheral may have MORE THAN ONE independent instance axis (`channelParamBlocks()`
 * - DFSDM's proven case: Channel 0/1 and Filter 0/1 are two genuinely different axes,
 * not one number meaning two things). Looped per block so "Filter 0"'s group shows only
 * the filter's own fields, never a channel field with the same instance number attached.
 */
function instanceGroups(pid) {
  if (typeof channelParamBlocks !== 'function' || typeof activeInstances !== 'function'
    || typeof getChannelParams !== 'function') return [];
  let blocks = [];
  try { blocks = channelParamBlocks(pid); } catch (e) { console.error('channelParamBlocks', pid, e); return []; }
  const groups = [];
  for (const cbl of blocks) {
    let plan;
    try { plan = activeInstances(pid, cbl); } catch (e) { console.error('activeInstances', pid, e); continue; }
    const noun = plan.noun || 'channel';
    const title = noun.charAt(0).toUpperCase() + noun.slice(1);
    for (const inst of plan.instances) {
      let rows = [];
      try { rows = getChannelParams(pid, inst.n, cbl) || []; } catch (e) { console.error('getChannelParams', pid, e); }
      if (rows.length) groups.push({ n: inst.n, name: `${title} ${inst.n}`, rows });
    }
  }
  return groups;
}

function paramRows(pid) {
  let rows = [];
  if (typeof getParams === 'function') {
    try { rows = getParams(pid) || []; } catch (e) { console.error('getParams', pid, e); }
  }
  if (!rows.length) {                      // engine has nothing for this shape: read the file
    const P = M.peripherals[pid] || {};
    const saved = ((S.periph[pid] || {}).params) || {};
    rows = (P.params || []).map(d => Object.assign({}, d, {
      value: paramKey(d) in saved ? saved[paramKey(d)] : d.default,
    }));
  }
  return rows;
}

// `when` / `depends_on`: met when every named setting or parameter holds that value.
// The engine answers this itself as `applicable` when it owns the definition.
function paramActive(pid, row, byName) {
  if (row.applicable !== undefined) return row.applicable !== false;
  const dep = row.when || row.depends_on;
  if (!dep) return true;
  const pairs = typeof dep === 'string'
    ? [[dep.split('=')[0].trim(), dep.split('=').slice(1).join('=').trim()]]
    : Object.entries(dep);
  return pairs.every(([k, want]) => {
    const st = (S.periph[pid] || {}).settings || {};
    const have = k in byName ? byName[k] : (k in st ? st[k] : undefined);
    if (have === undefined) return true;                  // unknown dependency: do not hide the row
    if (have instanceof Set) return have.has(String(want));
    return String(have) === String(want);
  });
}

// `A` names the two data- attributes the editor writes, so the same editors serve
// peripheral parameters (`data-pp`/`data-pn` -> setParam) and DMA_InitTypeDef fields
// (`data-dp`/`data-dn` -> setDmaParam). `dma.channel_params` is deliberately the same
// schema as `params:`, and this is what lets that pay off as one set of editors.
function paramEditor(pid, row, live, A = { o: 'pp', k: 'pn' }) {
  const key = `data-${A.o}="${attr(pid)}" data-${A.k}="${attr(paramKey(row))}"${A.extra || ''} aria-label="${attr(pid + ' ' + paramLabel(row))}"`;
  const unit = row.unit ? `<span class="unit">${esc(row.unit)}</span>` : '';
  if (paramReadonly(row)) {
    const has = row.value !== undefined && row.value !== null && row.value !== '';
    return has ? `<span class="val">${esc(row.value)}</span> ${unit}`
      : `<span class="ro" title="fixed in silicon, or not computed yet">—</span>`;
  }
  const dis = live ? '' : ' disabled';
  if (row.type === 'bool') {
    return `<label class="ed"><input type="checkbox" ${key}${row.value ? ' checked' : ''}${dis} style="flex:0 0 auto"> ${esc(row.value ? 'Enabled' : 'Disabled')}</label>`;
  }
  if (row.type === 'enum' || row.options) {
    const sc = A.o === 'pp' && paramKey(row) === 'prescaler' && typeof spiClock === 'function'
      ? spiClock(pid) : null;
    const opts = sc && sc.options
      ? sc.options.map(o => `<option value="${attr(o.name)}"${String(row.value) === String(o.name) ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
      : paramOptions(row).map(o => `<option${String(row.value) === String(o) ? ' selected' : ''}>${esc(o)}</option>`).join('');
    return `<div class="ed"><select ${key}${dis}>${opts}</select>${unit}</div>`;
  }
  const step = row.step !== undefined ? ` step="${attr(row.step)}"` : (row.type === 'int' ? ' step="1"' : ' step="any"');
  const mm = (row.min !== undefined ? ` min="${row.min}"` : '') + (row.max !== undefined ? ` max="${row.max}"` : '');
  const q = row.sdk_field === 'QSPI_Prescaler' && qspiClock(pid);
  const rate = q ? `<span class="spidiag-meta${q.over ? ' over' : ''}">/${q.div} · ${esc(q.sckLabel)}</span>` : '';
  return `<div class="ed"><input type="number" ${key} value="${attr(row.value !== undefined ? row.value : '')}"${step}${mm}${dis}>${unit}${rate}</div>`;
}

/**
 * The Basic/Advanced grouped parameter table, given rows that already carry their value.
 * Both Parameter Settings and the DMA Settings tab's DMA_InitTypeDef block render through
 * this, so a change to how a parameter looks cannot land in one and not the other.
 */
function paramTableFrom(rows, { owner, head, attrs = { o: 'pp', k: 'pn' }, live = true, note = '', keyPrefix } = {}) {
  if (!rows.length) return '<div class="empty">Nothing to configure here.</div>';
  const grouped = rows.some(r => r.group);
  const groups = new Map();
  for (const r of rows) {
    const g = grouped ? (r.group || (r.advanced ? 'Advanced' : 'Basic')) : '';
    (groups.get(g) || groups.set(g, []).get(g)).push(r);
  }
  const order = [...groups.keys()].sort((a, b) => {
    const rank = n => (n === 'Basic' ? 0 : n === 'Advanced' ? 2 : 1);
    return rank(a) - rank(b) || a.localeCompare(b);
  });
  let h = '';
  for (const g of order) {
    const key = `${keyPrefix || owner}/${g}`, shut = g && paramsClosed.has(key);
    if (g) h += `<tr class="grp${shut ? ' closed' : ''}" data-grp="${attr(key)}"><td colspan="2">${esc(g)}</td></tr>`;
    if (shut) continue;
    for (const r of groups.get(g)) {
      const cls = paramReadonly(r) ? 'calc' : '';
      // The DMA struct-field name is appended AFTER the shared note (`paramRowNote()`
      // above) rather than folded into it: "DMA_InitTypeDef.<field>" is only true for
      // THIS caller, the DMA Settings tab - printing it for an ordinary peripheral
      // param (`paramTable()`, below) would name the wrong struct entirely.
      const rn = [paramRowNote(r), r.sdk_field ? `DMA_InitTypeDef.${r.sdk_field}` : '']
        .filter(Boolean).join(' — ');
      h += `<tr${cls ? ` class="${cls}"` : ''}><td>${esc(paramLabel(r))}${defNote(rn)}</td>`
        + `<td>${paramEditor(owner, r, live, attrs)}</td></tr>`;
    }
  }
  return (note ? `<div class="paramhead">${esc(note)}</div>` : '')
    + `<table class="params"><thead><tr><th>${esc(head || owner)}</th><th>Value</th></tr></thead><tbody>${h}</tbody></table>`;
}

function calculatedDmaRows(pid, all) {
  if (!hasDma()) return [];
  return dmaRequestNamesOf(pid).map(({ request, channels }) => {
    const name = `DMA ${request}`;
    const assigned = all.find(r => r.request === request);
    if (assigned) return { name, value: `channel ${assigned.channel}` };
    // Preview the same channel the click will use, even on fixed routes.
    const ch = channels.find(c => !all.some(r => r.channel === c)) || channels[0];
    if (!ch || !hasDmaAdd()) return { name, value: 'unavailable' };
    const holder = all.find(r => r.channel === ch);
    const note = holder ? `DMA channel ${ch} is held by ${holder.request}, so adding ${request} makes a conflict` : '';
    return { name, value: 'none', note, dmaAdd: request, dmaCh: ch, dmaClash: !!holder };
  });
}

// Numbers the engine derives from the parameters plus the clock tree. Shown
// read-only under the table they come from: the UI displays them, never computes them.
function computedRows(pid, qspi = qspiClock(pid)) {
  const out = [];
  const add = (name, value, unit, note, warn = false) => out.push({ name, value, unit, note, warn });
  try {
    if (typeof usartBaud === 'function') {
      const b = usartBaud(pid);
      if (b) {
        add('Actual baud rate', b.actual === null ? '—' : b.actual, 'Bit/s',
          b.note || `BRR ${b.brr} at ${b.clockMhz} MHz`);
        if (b.errorPct !== null) add('Baud rate error', `${b.errorPct > 0 ? '+' : ''}${b.errorPct}`, '%', '');
      }
    }
    if (typeof timerBits === 'function') {
      const tb = timerBits(pid);
      if (tb) {
        add('Counter width', tb.counter, 'bit',
          `ARR 0..${2 ** tb.counter - 1}${tb.prescaler ? ` · PSC ${tb.prescaler}-bit, 0..${2 ** tb.prescaler - 1}` : ''}`);
      }
    }
    if (typeof timerFrequency === 'function') {
      const f = timerFrequency(pid);
      if (f && !f.hz && f.clockNote) add('Timer frequency', '—', '', f.clockNote);
      if (f && f.hz) {
        const ticks = f.mode === 'center' ? `(2 × (${f.prescaler} + 1) × ${f.period})` : `((${f.prescaler} + 1) × (${f.period} + 1))`;
        const clk = f.clockSrc ? `${f.clockSrc} ${+(f.clockMhz * 1e6).toFixed(3)} Hz` : `${f.clockMhz} MHz`;
        out.push({ name: 'Timer frequency', value: f.hz, unit: 'Hz', note: `${clk} / ${ticks} · click to set`, tgt: 'hz' });
        out.push({ name: 'Timer period', value: f.periodUs, unit: 'µs', note: 'click to set', tgt: 'us' });
        if (f.updateHz !== f.hz) {
          add('Update event rate', f.updateHz, 'Hz',
            `${f.mode === 'center' ? '2 per center-aligned cycle' : '1 per cycle'}${f.rcr ? ` / (RCR ${f.rcr} + 1)` : ''}`);
        }
        for (const i of (typeof activeInstances === 'function' ? activeInstances(pid).instances : [])) {
          const d = typeof timerDuty === 'function' ? timerDuty(pid, i.n) : null;
          if (d !== null) {
            out.push({ name: `CH${i.n} duty cycle`, value: d, unit: '%', tgt: 'duty', ch: i.n,
              note: `Pulse ${channelParamValue(pid, i.n, 'pulse')} · ${channelParamValue(pid, i.n, 'ocmode')} · click to set` });
          }
        }
      }
    }
    if (typeof spiClock === 'function') {
      const sc = qspi || spiClock(pid);
      if (sc) {
        if (sc.isSlave) {
          add('SCK frequency', 'External', '',
            `Slave mode \u2014 driven by external master${sc.maxSckMhz ? ` (max ${sc.maxSckMhz} MHz)` : ''}`);
          add('SPI bus mode', `Mode ${sc.spiMode}`, '',
            `CPOL=${sc.cpol}, CPHA=${sc.cpha} \u00b7 ${sc.bits}-bit ${sc.firstBit} first`);
        } else {
          const [sVal, sUnit = ''] = sc.sckLabel.split(' ');
          const [pVal, pUnit = ''] = sc.periodLabel.split(' ');
          const note = sc.warnings.length
            ? sc.warnings.join(' \u00b7 ')
            : `${Number(sc.clockMhz.toFixed(4))} MHz / ${sc.div}${sc.hsActive ? ' (HSCR)' : ''}${sc.maxSckMhz ? ` \u00b7 max ${sc.maxSckMhz} MHz` : ''}`;
          add('SCK frequency', sVal, sUnit, note, sc.warnings.length > 0);
          if (qspi) {
            add('SCK period', pVal, pUnit, `${sc.mode} · SCK idle ${sc.idleHigh ? 'high' : 'low'}`);
            add('Minimum nCS high time', sc.csLabel, '', `${sc.csCycles} SCK cycle${sc.csCycles > 1 ? 's' : ''} between commands`);
            const i = Math.floor(Math.log2(sc.flashBytes) / 10);
            add('Flash capacity', sc.flashBytes / 1024 ** i, ['B', 'KiB', 'MiB', 'GiB'][i],
              sc.dual ? 'Total across both flash devices' : paramValue(pid, 'fselect'));
          } else {
            add('SCK period', pVal, pUnit,
              `${sc.bits}-bit frame \u2265 ${sc.frameLabel} \u00b7 SPI Mode ${sc.spiMode} (CPOL=${sc.cpol}, CPHA=${sc.cpha})`);
          }
        }
      }
    }
    if (pid === 'HSADC') {
      const t = hsadcTiming();
      if (t) {
        add('Converter clock', Number(t.clockMhz.toFixed(4)), 'MHz',
          t.warning || `${Number(t.inputMhz.toFixed(4))} MHz / ${t.div}`, !!t.warning);
        add('Steady-state conversion time', Number(t.conversionNs.toFixed(3)), 'ns',
          '1 sampling + 4 conversion clocks; excludes startup and first conversion setup');
        add('Steady-state conversion rate', Number(t.msps.toFixed(4)), 'MSPS', '');
      }
    }
    const all = engineDmaRequests();
    const dmaRows = calculatedDmaRows(pid, all);
    if (typeof adcTiming === 'function') {
      const t = adcTiming(pid);
      if (t) {
        const range = t.minMhz || t.maxMhz ? ` · datasheet ${t.minMhz || 0}–${t.maxMhz || '?'} MHz` : '';
        const clkBad = t.warnings.filter(w => w.startsWith('ADC clock'));
        add('ADC clock', t.clockMhz, 'MHz', clkBad.length ? clkBad.join(' · ') : `${t.clockSrc}${range}`, clkBad.length > 0);
        add('Conversion time', t.us, 'µs',
          `${t.samplingCycles} sampling + ${t.sarCycles} conversion = ${t.totalCycles} ADC clocks`);
        const rateBad = t.warnings.filter(w => w.includes('kSPS'));
        const mixed = t.perChannel.some(c => c.own);
        add('Conversion rate', t.fastKsps, 'kSPS',
          [mixed ? 'fastest channel' : '', rateBad.length ? rateBad.join(' · ') : (t.maxKsps ? `datasheet max ${t.maxKsps} kSPS` : '')]
            .filter(Boolean).join(' · '), rateBad.length > 0);
        if (t.channels > 0) {
          const [row] = dmaRows;
          const dma = all.find(r => r.owner === pid);
          const status = dma ? `${dma.request} on DMA channel ${dma.channel}` : 'no DMA: read each result before the next lands';
          const note = [status, row?.note].filter(Boolean).join(' · ');
          if (t.channels > 1) out.push({ ...row, name: 'Sequence time', value: t.sequenceUs, unit: 'µs',
            note: `${t.channels} channels · ${t.sequenceKhz} kHz per channel · ${note}` });
          else out.push({ ...row, name: 'DMA', value: row?.value || 'none', note });
        }
        const tr = typeof adcTrigger === 'function' ? adcTrigger(pid) : null;
        if (tr) {
          const [v, u = ''] = tr.hz ? tmHz(tr.hz).split(' ') : ['—'];
          add('Trigger rate', v, u, tr.hz ? `${tr.label} · ${tmTime(1 / tr.hz)} apart` : tr.why, !tr.hz);
        }
        for (const w of t.warnings.filter(w => w.startsWith('calibration'))) add('Calibration', '—', '', w, true);
        return out;
      }
    }
    out.push(...dmaRows);
  } catch (e) { console.error('computed parameters', pid, e); }
  return out;
}

function qspiTimingDiagram(pid, q) {
  const head = `<div class="spidiag-hd"><span><b>QSPI ${esc(q.mode)}</b> · ${esc(q.operation)}`
    + `${q.dual ? ' · Dual flash' : ''}${q.enabled ? '' : ' · preview'}</span>`
    + `<span class="spidiag-meta${q.over ? ' over' : ''}">SCK ${esc(q.sckLabel)} · ${esc(q.periodLabel)}</span></div>`;
  const idle = q.idleHigh ? 36 : 50;
  const labels = '<text class="sd-lbl" x="6" y="19">nCS</text><text class="sd-lbl" x="6" y="47">SCK</text>';
  if (!q.phases.length) return `<div class="spidiag">${head}`
    + `<svg class="spidiag-svg" viewBox="0 0 396 60" role="img" aria-label="nCS high, SCK idle ${q.idleHigh ? 'high' : 'low'}">`
    + `${labels}<path d="M46 7 H386 M46 ${idle} H386" stroke="var(--ink-strong)" stroke-width="1.5"/></svg>`
    + '<div class="paramhead">No command phases enabled. Select an instruction, address, alternate byte or data mode to preview timing.</div></div>';

  const cycles = q.phases.reduce((sum, p) => sum + p.cycles, 0);
  const step = Math.max(8, 320 / (cycles + 1)), start = 60, end = start + (cycles + 1) * step;
  const width = end + 16;
  // RM figures 37-4/5: nCS brackets the first and last rising edges by one period.
  let sck = `M46 ${idle} H${start + step / 2} V50`;
  for (let i = 1; i <= cycles; i++) sck += ` H${start + i * step} V36 H${start + (i + 0.5) * step} V${i === cycles ? idle : 50}`;
  let x = start + step / 2;
  const bands = q.phases.map((p, i) => {
    const w = p.cycles * step;
    const band = `<rect x="${x}" y="30" width="${w}" height="46" fill="${i % 2 ? 'var(--res-bg)' : 'var(--blue-pale)'}" stroke="var(--line)"/>`
      + `<text class="sd-bit" x="${x + w / 2}" y="70" text-anchor="middle">${i + 1}</text>`;
    x += w;
    return band;
  }).join('');
  const legend = q.phases.map(p => `<li>${esc(p.name)}${p.wires ? ` · ${p.bits} bits / ${p.wires} wire${p.wires > 1 ? 's' : ''} per flash` : ''}`
    + ` · ${p.cycles} cycle${p.cycles > 1 ? 's' : ''}</li>`).join('');
  return `<div class="spidiag">${head}<div class="qspi-wave">`
    + `<svg class="spidiag-svg" viewBox="0 0 ${width} 82" style="min-width:${width}px" role="img" aria-label="${attr(`${pid} ${q.mode}, ${cycles} SCK cycles, idle ${q.idleHigh ? 'high' : 'low'}`)}">`
    + bands + labels
    + `<path d="M46 7 H${start} V21 H${end} V7 H${width - 4} ${sck} H${width - 4}" fill="none" stroke="var(--ink-strong)" stroke-width="1.5"/></svg></div>`
    + `<ol class="qspi-phases">${legend}</ol></div>`;
}

function spiTimingDiagram(pid) {
  if (typeof spiClock !== 'function') return '';
  const sc = spiClock(pid);
  if (!sc) return '';
  const W = 628, xLbl = 8, lineStart = 104, nssFall = 118, x0 = 136, slotW = 54, half = 27;
  const nssRise = 598, lineEnd = 618, is16 = sc.bits === 16, GAP = 3;
  const e1 = s => x0 + s * slotW + 13;
  const e2 = s => x0 + s * slotW + 13 + half;
  const capX = s => (sc.cpha ? e2(s) : e1(s));
  const cellSpan = s => (sc.cpha
    ? [e1(s), s === 7 ? e1(7) + slotW : e1(s + 1)]
    : [s === 0 ? nssFall + 4 : e2(s - 1), e2(s)]);
  const bitIndex = s => (!is16 ? s : (s < GAP ? s : s + 8));
  const bitLabel = s => {
    const bi = bitIndex(s);
    const n = sc.firstBit === 'MSB' ? (sc.bits - 1) - bi : bi;
    return `b${n}`;
  };

  const nssTop = 18, nssBot = 36;
  const sckTop = 60, sckBot = 82, yIdle = sc.cpol ? sckTop : sckBot, yAct = sc.cpol ? sckBot : sckTop;
  const dataY0 = 98, dataStep = 38;
  const baseY = dataY0 + sc.lines.length * dataStep + 8;
  const H = baseY + 40;
  const dataBotMax = dataY0 + (sc.lines.length - 1) * dataStep + 22;
  const capRising = sc.cpol === sc.cpha;

  let svg = `<rect x="0" y="0" width="${W}" height="${H}" fill="var(--panel)"/>`;

  //Sample-edge vertical guides across SCK and active data rows
  for (let s = 0; s < 8; s++) {
    if (is16 && s === GAP) continue;
    const cx = capX(s);
    svg += `<line x1="${cx}" y1="${sckTop}" x2="${cx}" y2="${dataBotMax + 3}" stroke="var(--ok-ink)" stroke-width="1" stroke-dasharray="2,2" opacity="0.55"/>`;
  }

  // Row 0: NSS
  svg += `<text x="${xLbl}" y="${nssTop + 13}" class="sd-lbl">${esc(sc.nss.label)}</text>`;
  const nssDash = sc.nss.dashed ? ` stroke-dasharray="5,3"` : '';
  const [gapX1, gapX2] = cellSpan(GAP);
  if (is16) {
    svg += `<path d="M${lineStart},${nssTop} H${nssFall} V${nssBot} H${gapX1}" fill="none" stroke="var(--link)" stroke-width="1.5"${nssDash}/>`
      + `<line x1="${gapX1}" y1="${nssBot}" x2="${gapX2}" y2="${nssBot}" stroke="var(--muted)" stroke-width="1.3" stroke-dasharray="2,3"/>`
      + `<path d="M${gapX2},${nssBot} H${nssRise} V${nssTop} H${lineEnd}" fill="none" stroke="var(--link)" stroke-width="1.5"${nssDash}/>`;
  } else {
    svg += `<path d="M${lineStart},${nssTop} H${nssFall} V${nssBot} H${nssRise} V${nssTop} H${lineEnd}" fill="none" stroke="var(--link)" stroke-width="1.5"${nssDash}/>`;
  }

  // Row 1: SCK + clock cycle indices + capture arrowheads
  svg += `<text x="${xLbl}" y="${sckTop + 10}" class="sd-lbl">SCK</text>`
    + `<text x="${xLbl}" y="${sckTop + 22}" class="sd-sub">CPOL=${sc.cpol}, CPHA=${sc.cpha}</text>`;
  const drawSckRun = (sFrom, sTo, xStart, xStop) => {
    let d = `M${xStart},${yIdle}`;
    for (let s = sFrom; s <= sTo; s++) {
      d += ` H${e1(s)} V${yAct} H${e2(s)} V${yIdle}`;
    }
    d += ` H${xStop}`;
    return `<path d="${d}" fill="none" stroke="var(--ink-strong)" stroke-width="1.6"/>`;
  };
  if (is16) {
    svg += drawSckRun(0, GAP - 1, lineStart, gapX1)
      + `<line x1="${gapX1}" y1="${yIdle}" x2="${gapX2}" y2="${yIdle}" stroke="var(--muted)" stroke-width="1.3" stroke-dasharray="2,3"/>`
      + `<text x="${(gapX1 + gapX2) / 2}" y="53" text-anchor="middle" class="sd-clk">\u22ef</text>`
      + drawSckRun(GAP + 1, 7, gapX2, lineEnd);
  } else {
    svg += drawSckRun(0, 7, lineStart, lineEnd);
  }
  for (let s = 0; s < 8; s++) {
    if (is16 && s === GAP) continue;
    const cx = capX(s);
    const clkNum = bitIndex(s) + 1;
    svg += `<text x="${cx}" y="53" text-anchor="middle" class="sd-clk">${clkNum}</text>`;
    const ay = (sckTop + sckBot) / 2;
    const tipY = capRising ? ay - 4 : ay + 4;
    const baseA = capRising ? ay + 2 : ay - 2;
    svg += `<polygon points="${cx},${tipY} ${cx - 3.2},${baseA} ${cx + 3.2},${baseA}" fill="var(--ok-ink)"/>`;
  }

  // Data rows (MOSI / MISO or single active wire)
  sc.lines.forEach((ln, li) => {
    const ryTop = dataY0 + li * dataStep, ryBot = ryTop + 22, ryMid = ryTop + 11;
    svg += `<text x="${xLbl}" y="${ryTop + 10}" class="sd-lbl">${esc(ln.name)}</text>`
      + `<text x="${xLbl}" y="${ryTop + 21}" class="sd-sub">${esc(ln.detail)}</text>`;
    const firstX = cellSpan(0)[0], lastX = cellSpan(7)[1];
    svg += `<line x1="${lineStart}" y1="${ryMid}" x2="${firstX}" y2="${ryMid}" stroke="var(--muted)" stroke-width="1.3"/>`
      + `<line x1="${lastX}" y1="${ryMid}" x2="${lineEnd}" y2="${ryMid}" stroke="var(--muted)" stroke-width="1.3"/>`;
    for (let s = 0; s < 8; s++) {
      const [xL, xR] = cellSpan(s);
      if (is16 && s === GAP) {
        svg += `<line x1="${xL}" y1="${ryMid}" x2="${xR}" y2="${ryMid}" stroke="var(--muted)" stroke-width="1.3" stroke-dasharray="2,3"/>`
          + `<text x="${(xL + xR) / 2}" y="${ryMid + 3.5}" text-anchor="middle" class="sd-clk">\u22ef</text>`;
        continue;
      }
      const tp = 4;
      svg += `<polygon points="${xL},${ryMid} ${xL + tp},${ryTop} ${xR - tp},${ryTop} ${xR},${ryMid} ${xR - tp},${ryBot} ${xL + tp},${ryBot}" fill="var(--blue-pale)" stroke="var(--link)" stroke-width="1.2"/>`
        + `<text x="${(xL + xR) / 2}" y="${ryMid + 3.5}" text-anchor="middle" class="sd-bit">${bitLabel(s)}</text>`;
    }
  });

  // Dimension callouts: 1x T_SCK and full frame duration
  const dy1 = baseY + 6, pStart = e1(0), pEnd = e1(1);
  const tText = sc.isSlave
    ? '1\u00d7 T_SCK (external master clock)'
    : `1\u00d7 T_SCK = ${sc.periodLabel} (${sc.sckLabel}, /${sc.div}${sc.hsActive ? ' HS' : ''})`;
  svg += `<line x1="${pStart}" y1="${dy1 - 4}" x2="${pStart}" y2="${dy1 + 4}" stroke="var(--muted)" stroke-width="1.1"/>`
    + `<line x1="${pEnd}" y1="${dy1 - 4}" x2="${pEnd}" y2="${dy1 + 4}" stroke="var(--muted)" stroke-width="1.1"/>`
    + `<line x1="${pStart}" y1="${dy1}" x2="${pEnd}" y2="${dy1}" stroke="var(--muted)" stroke-width="1.1"/>`
    + `<text x="${pEnd + 7}" y="${dy1 + 3.5}" class="sd-dim">${esc(tText)}</text>`;

  const dy2 = baseY + 25, fMid = (nssFall + nssRise) / 2;
  const fText = sc.isSlave
    ? `${sc.bits}-bit frame (${sc.firstBit} first, capture on ${capRising ? 'rising' : 'falling'} SCK)`
    : `${sc.bits}-bit frame \u2265 ${sc.frameLabel} \u00b7 capture on ${capRising ? 'rising' : 'falling'} SCK`;
  const gapHalf = Math.min(185, Math.max(115, fText.length * 3.2));
  svg += `<line x1="${nssFall}" y1="${dy2 - 4}" x2="${nssFall}" y2="${dy2 + 4}" stroke="var(--muted)" stroke-width="1.1"/>`
    + `<line x1="${nssRise}" y1="${dy2 - 4}" x2="${nssRise}" y2="${dy2 + 4}" stroke="var(--muted)" stroke-width="1.1"/>`
    + `<line x1="${nssFall}" y1="${dy2}" x2="${fMid - gapHalf}" y2="${dy2}" stroke="var(--muted)" stroke-width="1.1"/>`
    + `<line x1="${fMid + gapHalf}" y1="${dy2}" x2="${nssRise}" y2="${dy2}" stroke="var(--muted)" stroke-width="1.1"/>`
    + `<text x="${fMid}" y="${dy2 + 3.5}" text-anchor="middle" class="sd-dim">${esc(fText)}</text>`;

  const warnCls = sc.warnings.length ? ' over' : '';
  const meta = sc.isSlave
    ? `Slave \u00b7 external SCK${sc.maxSckMhz ? ` (max ${sc.maxSckMhz} MHz)` : ''}`
    : `SCK ${sc.sckLabel} \u00b7 T=${sc.periodLabel} \u00b7 Frame \u2265 ${sc.frameLabel}${sc.warnings.length ? ' \u26a0' : ''}`;
  return `<div class="spidiag">`
    + `<div class="spidiag-hd">`
    + `<span><b>SPI Mode ${sc.spiMode}</b> (CPOL=${sc.cpol}, CPHA=${sc.cpha}) \u00b7 ${sc.bits}-bit \u00b7 ${sc.firstBit} first${!sc.enabled ? ' \u00b7 <i>preview</i>' : ''}</span>`
    + `<span class="spidiag-meta${warnCls}">${esc(meta)}</span>`
    + `</div>`
    + `<svg viewBox="0 0 ${W} ${H}" class="spidiag-svg" role="img" aria-label="${attr(`${pid} SPI Mode ${sc.spiMode} timing diagram`)}">${svg}</svg>`
    + `</div>`;
}

function paramTable(pid) {
  const rows = paramRows(pid);
  const qspi = qspiClock(pid);
  const calc = computedRows(pid, qspi);
  const insts = instanceGroups(pid);
  if (!rows.length && !calc.length && !insts.length) {
    return `<div class="empty">${esc(pid)} has no parameters yet.<br>` +
      `They arrive with the <code>params:</code> block in <code>data/mcus/${esc(M.mcu.name)}.yaml</code>.</div>`;
  }
  // Writes need a setter the engine actually accepts for THESE definitions.
  const live = typeof setParam === 'function' && typeof getParams === 'function'
    && (() => { try { return (getParams(pid) || []).length > 0; } catch (e) { return false; } })();

  // A row whose `when:` is not met is drawn recessed and not writable - the condition is
  // in the data, so it is kept here rather than pushed into the shared renderer.
  const byName = Object.fromEntries(rows.map(r => [paramLabel(r), r.value]));
  const grouped = rows.some(r => r.group);
  const groups = new Map();
  for (const r of rows) {
    const g = grouped ? (r.group || (r.advanced ? 'Advanced' : 'Basic')) : '';
    (groups.get(g) || groups.set(g, []).get(g)).push(r);
  }
  const order = [...groups.keys()].sort((a, b) => {
    const rank = n => (n === 'Basic' ? 0 : n === 'Advanced' ? 2 : 1);
    return rank(a) - rank(b) || a.localeCompare(b);
  });

  let h = '';
  for (const g of order) {
    const key = `${pid}/${g || 'Settings'}`;
    h += `<tr class="grp" data-grp="${attr(key)}"><td colspan="2">${esc(g || 'Settings')}</td></tr>`;
    for (const r of groups.get(g)) {
      const on = paramActive(pid, r, byName);
      const mod = paramIsModified(r);
      const cls = [on ? '' : 'off', paramReadonly(r) ? 'calc' : '', mod ? 'mod' : ''].filter(Boolean).join(' ');
      const note = paramRowNote(r);
      const badge = paramModBadge(r, `data-pr-p="${attr(pid)}" data-pr-k="${attr(paramKey(r))}"`, live && on);
      h += `<tr${cls ? ` class="${cls}"` : ''}><td>${badge}${esc(paramLabel(r))}${defNote(note)}</td>` +
        `<td>${paramEditor(pid, r, live && on)}</td></tr>`;
    }
  }
  // One band per live instance, through the SAME editors - `channel_params` uses the same
  // entry schema as `params:`, which is what makes a third consumer cost a loop.
  const liveInst = typeof setChannelParam === 'function';
  for (const g of insts) {
    const key = `${pid}/${g.name}`, shut = paramsClosed.has(key);
    h += `<tr class="grp${shut ? ' closed' : ''}" data-grp="${attr(key)}"><td colspan="2">${esc(g.name)}</td></tr>`;
    const byInstName = Object.fromEntries(g.rows.map(r => [paramLabel(r), r.value]));
    for (const r of g.rows) {
      const on = paramActive(pid, r, byInstName);
      const mod = paramIsModified(r);
      const cls = [on ? '' : 'off', paramReadonly(r) ? 'calc' : '', mod ? 'mod' : ''].filter(Boolean).join(' ');
      const note = paramRowNote(r);
      const badge = paramModBadge(r, `data-pr-cp="${attr(pid)}" data-pr-ci="${attr(g.n)}" data-pr-k="${attr(paramKey(r))}"`, liveInst && on);
      h += `<tr${cls ? ` class="${cls}"` : ''}><td>${badge}${esc(paramLabel(r))}${defNote(note)}</td>`
        + `<td>${paramEditor(pid, r, liveInst && on, { o: 'cp', k: 'cn', extra: ` data-ci="${attr(g.n)}"` })}</td></tr>`;
    }
  }
  // A value the SDK applies once per ticked channel (ADC sample time): one editor per
  // channel, which follows the peripheral-level row until it is set to something else.
  const sigs = typeof setChannelValue === 'function' ? selectedChannels(pid) : [];
  // injected-only channels: same SAMPTR, so the same per-channel value, but no regular rank
  const injOnly = typeof setChannelValue === 'function' ? sampledChannels(pid).slice(sigs.length) : [];
  const perCh = sigs.length || injOnly.length ? rows.filter(r => isPerChannel(r) && paramActive(pid, r, byName)) : [];
  const tm = perCh.length && typeof adcTiming === 'function' ? adcTiming(pid) : null;
  const box = (M.peripherals[pid].settings || []).find(s => s.type === 'checkboxes'), pins = perCh.length ? signalPins(pid).pins || {} : {};
  const chPin = sig => {
    const sg = ((box && box.choices.find(c => c.name === sig)) || {}).signals || [];
    return sg.map(x => pins[x]).filter(Boolean).join(', ') || (sg.length ? 'no pin' : '');
  };
  for (const r of perCh) {
    const key = `${pid}/${paramLabel(r)} per channel`, shut = paramsClosed.has(key);
    h += `<tr class="grp${shut ? ' closed' : ''}" data-grp="${attr(key)}"><td colspan="2">${esc(paramLabel(r))} per channel</td></tr>`;
    // an injected-only value (JOFR) has one row per injected rank and none for the regular ones
    const injRep = r.sdk_repeat === 'injected';
    (injRep ? [] : sigs).forEach((sig, i) => {
      const v = channelValue(pid, paramKey(r), sig);
      const pc = tm && paramKey(r) === 'sample' ? tm.perChannel.find(c => c.sig === sig) : null;
      const note = [chPin(sig), String(v) === String(r.value) ? `follows ${paramLabel(r)}` : '', pc ? `${pc.us} µs` : ''].filter(Boolean).join(' · ');
      // rows are in sequence rank order; ↑/↓ swap with the neighbour
      const mv = (d, ch, what) => `<button type="button" class="rankbtn" data-co="${attr(pid)}" data-cs="${attr(sig)}" data-cd="${d}"`
        + `${live && sigs[i + d] ? '' : ' disabled'} title="${attr(`${what} ${sig}`)}" aria-label="${attr(`${what} ${sig}`)}">${ch}</button>`;
      const order = sigs.length > 1 && typeof setChannelOrder === 'function' ? mv(-1, '↑', 'Convert earlier:') + mv(1, '↓', 'Convert later:') : '';
      h += `<tr><td>Rank ${i + 1}: ${esc(sig)}${order}${note ? `<span class="pnote">${esc(note)}</span>` : ''}</td>`
        + `<td>${paramEditor(pid, { ...r, value: v }, live, { o: 'cv', k: 'ck', extra: ` data-cs="${attr(sig)}"` })}</td></tr>`;
    });
    const inj = injectedChannels(pid);
    for (const sig of injRep ? inj : injOnly) {
      const idx = inj.indexOf(sig);
      const v = channelValue(pid, paramKey(r), sig);
      const note = [chPin(sig), String(v) === String(r.value) ? `follows ${paramLabel(r)}` : ''].filter(Boolean).join(' · ');
      const imv = (d, ch, what) => `<button type="button" class="rankbtn" data-io="${attr(pid)}" data-cs="${attr(sig)}" data-cd="${d}"`
        + `${live && inj[idx + d] ? '' : ' disabled'} title="${attr(`${what} ${sig}`)}" aria-label="${attr(`${what} ${sig}`)}">${ch}</button>`;
      const iorder = inj.length > 1 && typeof setInjectedChannelOrder === 'function' ? imv(-1, '↑', 'Convert earlier:') + imv(1, '↓', 'Convert later:') : '';
      h += `<tr><td>Injected ${idx + 1}: ${esc(sig)}${iorder}${note ? `<span class="pnote">${esc(note)}</span>` : ''}</td>`
        + `<td>${paramEditor(pid, { ...r, value: v }, live, { o: 'cv', k: 'ck', extra: ` data-cs="${attr(sig)}"` })}</td></tr>`;
    }
  }
  if (calc.length) {
    h += `<tr class="grp" data-grp="${attr(pid)}/Calculated"><td colspan="2">Calculated</td></tr>`;
    for (const c of calc) {
      const val = c.tgt
        ? `<button type="button" class="val tgt" data-tt="${attr(c.tgt)}" data-tp="${attr(pid)}" data-tc="${attr(c.ch || '')}"`
          + ` data-tv="${attr(c.value)}" title="Click to enter a target">${esc(c.value)}</button>`
        : `<span class="val">${esc(c.value)}</span>`;
      h += `<tr class="calc${c.warn ? ' warn' : ''}"><td>${esc(c.name)}${c.note ? `<span class="pnote">${esc(c.note)}</span>` : ''}`
        + (c.dmaAdd ? `<button type="button" class="pfix${c.dmaClash ? ' clash' : ''}" data-dadd="${attr(c.dmaAdd)}" data-dch="${attr(c.dmaCh || '')}">Add DMA ${esc(c.dmaAdd)}${c.dmaCh ? ` → channel ${esc(c.dmaCh)}` : ''}</button>` : '') + `</td>` +
        `<td>${val}${c.unit ? ` <span class="unit">${esc(c.unit)}</span>` : ''}</td></tr>`;
    }
  }
  const note = live || !rows.length ? '' :
    `<div class="paramhead">Read-only: the engine has no setter for these definitions yet, and the UI never writes engine state directly.</div>`;
  return note
    + `<table class="params"><thead><tr><th>${esc(pid)} parameter</th><th>Value</th></tr></thead><tbody>${h}</tbody></table>`
    + (qspi ? qspiTimingDiagram(pid, qspi) : spiTimingDiagram(pid));
}

// A target typed into a timer's calculated row: the engine picks PSC/ARR or the pulse,
// and the toast says what it got. One undo step either way.
function timerTarget(b, v) {
  const pid = b.dataset.tp, ch = Number(b.dataset.tc);
  try {
    if (!Number.isFinite(v)) throw new Error('Enter a number');
    if (b.dataset.tt === 'duty') {
      const got = timerApplyDuty(pid, ch, v);
      toast(got === null ? `${pid} CH${ch} is not in a PWM mode` : `${pid} CH${ch} duty got ${got}%`);
    } else {
      const hz = b.dataset.tt === 'us' ? 1e6 / v : v;
      const r = timerApplyFrequency(pid, hz);
      toast(r ? `${pid} got ${r.hz} Hz (${r.errPct > 0 ? '+' : ''}${r.errPct}%): PSC ${r.psc}, ARR ${r.arr}`
        : `${pid} cannot reach ${hz} Hz from this clock`);
    }
  } catch (err) { toast(err.message); }
  renderAll();
}

// A calculated value's button becomes a number input; Enter applies it through
// timerTarget(), Escape or leaving the field calls `cancel` to redraw. Shared with
// the Waveforms tab.
function openTarget(tb, cancel) {
  const inp = document.createElement('input');
  Object.assign(inp, { type: 'number', step: 'any', min: '0', className: 'tgtin', value: tb.dataset.tv });
  if (tb.dataset.tt === 'duty') inp.max = '100';
  inp.setAttribute('aria-label', 'Target value, Enter to apply, Escape to cancel');
  tb.replaceWith(inp);
  inp.focus(); inp.select();
  let done = false;
  inp.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); done = true; timerTarget(tb, parseFloat(inp.value)); }
    else if (ev.key === 'Escape') { done = true; cancel(); }
  });
  inp.addEventListener('blur', () => { if (!done) { done = true; cancel(); } });
}

document.getElementById('cbody').addEventListener('click', e => {
  const pr = e.target.closest('button[data-pr-p]');
  if (pr) {
    const pid = pr.dataset.prP, key = pr.dataset.prK;
    const row = paramRows(pid).find(r => paramKey(r) === key);
    if (row && typeof setParam === 'function') {
      try { setParam(pid, key, row.default); } catch (err) { toast(err.message); }
      renderAll();
    }
    return;
  }
  const cpr = e.target.closest('button[data-pr-cp]');
  if (cpr) {
    const pid = cpr.dataset.prCp, ci = Number(cpr.dataset.prCi), key = cpr.dataset.prK;
    const grp = instanceGroups(pid).find(g => g.n === ci);
    const row = grp && grp.rows.find(r => paramKey(r) === key);
    if (row && typeof setChannelParam === 'function') {
      try { setChannelParam(pid, ci, key, row.default); } catch (err) { toast(err.message); }
      renderAll();
    }
    return;
  }
  const tb = e.target.closest('button[data-tt]');
  if (tb) { openTarget(tb, renderCentre); return; }
  // Add / remove / select a DMA request. Every write is an engine call, so all three
  // land on the undo stack and in the saved project.
  const del = e.target.closest('[data-ddel]');
  if (del) {
    try { removeDmaRequest(del.dataset.ddel); } catch (err) { toast(err.message); }
    renderAll(); return;
  }
  if (e.target.id === 'dma-add-go') {
    const sel = document.getElementById('dma-add');
    if (sel) { try { addDmaRequest(sel.value); dmaPick = sel.value; } catch (err) { toast(err.message); } }
    renderAll(); return;
  }
  const dadd = e.target.closest('[data-dadd]');
  if (dadd) {                               // one-click DMA from a Calculated row, on the channel the row named
    const r = dadd.dataset.dadd;
    try { addDmaRequest(r, dadd.dataset.dch || undefined); toast(`${r} added — see the DMA tab`); } catch (err) { toast(err.message); }
    renderAll(); return;
  }
  const pick = e.target.closest('tr[data-dpick]');
  if (pick && !e.target.closest('select,button')) { dmaPick = pick.dataset.dpick; renderCentre(); return; }
  const mv = e.target.closest('button[data-co]');
  if (mv) {                                 // move one channel a rank up or down the sequence
    const pid = mv.dataset.co, sigs = selectedChannels(pid), i = sigs.indexOf(mv.dataset.cs), j = i + Number(mv.dataset.cd);
    if (i >= 0 && sigs[j]) {
      [sigs[i], sigs[j]] = [sigs[j], sigs[i]];
      try { setChannelOrder(pid, sigs); } catch (err) { toast(err.message); }
      renderAll();
    }
    return;
  }
  const imv = e.target.closest('button[data-io]');
  if (imv) {                                // move one injected channel a JSQ rank up or down
    const pid = imv.dataset.io, sigs = injectedChannels(pid), i = sigs.indexOf(imv.dataset.cs), j = i + Number(imv.dataset.cd);
    if (i >= 0 && sigs[j]) {
      [sigs[i], sigs[j]] = [sigs[j], sigs[i]];
      try { setInjectedChannelOrder(pid, sigs); } catch (err) { toast(err.message); }
      renderAll();
    }
    return;
  }

  const g = e.target.closest('tr.grp'); if (!g) return;
  const key = g.dataset.grp;
  paramsClosed.has(key) ? paramsClosed.delete(key) : paramsClosed.add(key);
  if (ctab === 'param') { filterParameters(); return; }
  renderCentre();
});
document.getElementById('cbody').addEventListener('keydown', e => {
  if (e.target.matches('tr.grp') && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault(); e.target.click();
  }
});
function showInlineParamError(match, message) {
  const field = [...document.getElementById('cbody').querySelectorAll('input,select')].find(match);
  if (!field) return;
  field.setAttribute('aria-invalid', 'true');
  field.classList.add('invalid');
  const cell = field.closest('td') || field.parentElement;
  if (!cell) return;
  const note = document.createElement('div');
  note.className = 'perr';
  note.setAttribute('role', 'alert');
  note.textContent = message;
  cell.appendChild(note);
}
document.getElementById('cbody').addEventListener('change', e => {
  const el = e.target;
  // A DMA_InitTypeDef field, through the same editors but a different setter.
  if (el.dataset.dp) {
    const dp = el.dataset.dp, dn = el.dataset.dn;
    let errMsg = '';
    try { setDmaParam(dp, dn, el.type === 'checkbox' ? el.checked : el.value); }
    catch (err) { errMsg = err.message; toast(errMsg); }
    renderAll();
    if (errMsg) showInlineParamError(f => f.dataset.dp === dp && f.dataset.dn === dn, errMsg);
    return;
  }
  if (el.dataset.dr) {                      // the channel selector on a request row
    try { setDmaRequest(el.dataset.dr, { [el.dataset.dk]: el.value }); }
    catch (err) { toast(err.message); }
    renderAll();
    return;
  }
  if (el.dataset.cp) {                      // a per-instance struct member
    const cp = el.dataset.cp, ci = el.dataset.ci, cn = el.dataset.cn;
    let errMsg = '';
    try { setChannelParam(cp, Number(ci), cn, el.type === 'checkbox' ? el.checked : el.value); }
    catch (err) { errMsg = err.message; toast(errMsg); }
    renderAll();
    if (errMsg) showInlineParamError(f => f.dataset.cp === cp && f.dataset.ci === ci && f.dataset.cn === cn, errMsg);
    return;
  }
  if (el.dataset.cv) {                      // one channel's own value of a per-channel param
    const cv = el.dataset.cv, ck = el.dataset.ck, cs = el.dataset.cs;
    let errMsg = '';
    try { setChannelValue(cv, ck, cs, el.type === 'checkbox' ? el.checked : el.value); }
    catch (err) { errMsg = err.message; toast(errMsg); }
    renderAll();
    if (errMsg) showInlineParamError(f => f.dataset.cv === cv && f.dataset.ck === ck && f.dataset.cs === cs, errMsg);
    return;
  }
  if (!el.dataset.pp) return;
  if (typeof setParam !== 'function') return;
  const pid = el.dataset.pp, key = el.dataset.pn;
  const v = el.type === 'checkbox' ? el.checked : el.value;
  let errMsg = '';
  try { setParam(pid, key, v); } catch (err) { errMsg = err.message; toast(errMsg); }
  renderAll();
  if (errMsg) showInlineParamError(f => f.dataset.pp === pid && f.dataset.pn === key, errMsg);
});

/**
 * The GPIO table's mode and pull lists, from the MCU file.
 *
 * These were two hardcoded arrays, and AGENT-4 was right that the comment above them made
 * it worse rather than better: round 3 made the SPEED column data-driven and wrote the
 * reasoning out directly above the mode list it left behind. `GPIOMode_TypeDef` is per
 * family exactly as `GPIOSpeed_TypeDef` is - CH32X035's has six members and **neither
 * open-drain mode among them** (`ch32x035_gpio.h:29-37`) - so a hardcoded list offers two
 * modes that part cannot express and generates macros that compile nowhere.
 *
 * `Input` is prepended rather than listed in `gpio.modes` because the SPL folds the pull
 * setting into the mode: there is no single "input" macro, and which of
 * `GPIO_Mode_IN_FLOATING` / `_IPU` / `_IPD` applies is decided by the PULL column. That is
 * why `gpio.input_modes` is keyed by pull name, and why the pull list comes from it.
 *
 * A part whose file says nothing keeps the old lists, so no part regresses while its data
 * is being written - and the Tools tab names that fallback as a gap. **The lists live in
 * `app/engine/constraints.js` now**, because the constraint matcher has to name the same
 * options this table renders: two copies of the list would let a constraint forbid a name
 * the table never offers, or offer one the constraint cannot see.
 */
/**
 * The GPIO table.
 *
 * The output-speed column is built from the MCU file, never from this file's idea of what
 * a GPIO has. `gpioSpeeds()` is the part's own list and `gpioSpeedIsChoice()` is false
 * when it holds one entry, which is the case on CH32V006 and CH32V005: `GPIOx_CFGLR.MODEy`
 * is a single bit (RM v1.4 7.3.1.1) and `GPIOSpeed_TypeDef` in
 * data/sources/V006/Evt/EXAM/SRC/Peripheral/inc/ch32v00X_gpio.h has exactly one member.
 * A hardcoded Low/Medium/High here offered a choice the silicon does not have and
 * generated three macro names that do not compile (round-3 P0, P2 item 8).
 *
 * One speed is shown as FIXED TEXT, not a disabled select: greying is for an option the
 * part has that is unavailable right now, never for one the part does not have. A part
 * that states no speeds at all gets no column, rather than an invented one.
 */
function gpioTable(pinsList) {
  const speeds = typeof gpioSpeeds === 'function' ? gpioSpeeds() : [];
  const edges = extiEdgeChoices(), defaultEdge = extiDefaultEdge();
  const edgePins = new Map();
  if (edges.length) for (const pin of pinsList) {
    const via = E.pins[pin]?.claims.find(c => c.rawSig === 'GPIO_EXTI')?.via;
    if (via && extiLineOf(via)) edgePins.set(pin, via);
  }
  const speedIsChoice = typeof gpioSpeedIsChoice === 'function' ? gpioSpeedIsChoice() : speeds.length > 1;
  const speedOf = (g, claims) => (typeof gpioSpeedFor === 'function' ? gpioSpeedFor(g.speed, claims) : g.speed) || (speeds[0] || {}).name || '';
  const rows = pinsList.slice().sort(pinSort).map(pin => {
    const i = E.pins[pin] || { state: '', label: '', claims: [] }, g = S.gpio[pin] || {}, num = pinNum(pin);
    // THE SAME derivation the conflict engine reports and the generator emits
    // (app/engine/constraints.js). This used to be a third copy - "any peripheral claims
    // it, therefore alternate function" - which knew nothing about analog, so an ADC, OPA,
    // CMP or DAC pad read "Alternate Function Push Pull" in this table while the generated
    // C put it in GPIO_Mode_AIN. Measured on 2026-09-12 across every part x every package
    // with every signal claimed: 175 rows disagreed. One rule, one answer, three consumers.
    const eff = typeof gpioEffectiveMode === 'function'
      ? gpioEffectiveMode(pin, i.claims, g)
      : { mode: i.claims.some(c => c.who !== 'GPIO') ? 'Alternate Function Push Pull' : (g.mode || 'Input') };
    const defMode = eff.mode;
    // A pad whose every claim is one GPIO_Init must not touch - the debug interface and
    // the reset pin - has no mode to offer. The generator says "Not configured here, by
    // design" and prints the reason; this table said "Alternate Function Push Pull",
    // which is a mode nothing ever writes. Fixed text, the same rule the one-speed
    // column follows: a control is for a choice that exists.
    const untouched = typeof skippedClaim === 'function'
      && i.claims.length > 0 && i.claims.every(c => skippedClaim(c));
    const sel = (opts, cur, key) => `<select data-pin="${pin}" data-k="${key}">` + opts.map(o => `<option${(cur || '') === o ? ' selected' : ''}>${esc(o)}</option>`).join('') + '</select>';

    // Per ROW, from the data: the part's options for this column minus whatever the
    // silicon forbids on this pin (app/engine/constraints.js). A mechanism that greyed
    // a whole column while only some pins are affected would not solve the round's
    // problem, so this is asked once per pin and answered once per pin.
    //
    // When every option is forbidden the control is ABSENT and the value is text - the
    // same rule the one-speed column follows. Greying is for an option the part has and
    // cannot use right now; it is never for an option this pin does not have.
    const why = field => {
      const notes = typeof gpioRowNotes === 'function' ? gpioRowNotes(pin, field) : [];
      return notes.map(c => `${c.reason || c.id}${c.source ? ` (${c.source})` : ''}`).join(' ')
        || `${gpioFieldLabel(field)} is fixed on this pin`;
    };
    const cell = (field, cur) => {
      if (untouched) {
        return `<td class="fixedval" title="${attr('GPIO_Init does not configure this pad: '
          + i.claims.map(c => c.signal).join(', ') + ' is controlled by the option bytes and the '
          + 'debug hardware, not by a GPIO register')}">\u2014</td>`;
      }
      const opts = typeof gpioFieldOptions === 'function' ? gpioFieldOptions(pin, field) : gpioFieldOptionNames(field);
      if (!opts.length) return `<td class="fixedval" title="${attr(why(field))}">${esc(cur || '\u2014')}</td>`;
      const notes = typeof gpioRowNotes === 'function' ? gpioRowNotes(pin, field) : [];
      const tip = notes.length ? ` title="${attr(notes.map(c => `${c.reason || c.id}${c.source ? ` (${c.source})` : ''}`).join(' '))}"` : '';
      return `<td${tip}>${sel(opts, opts.includes(cur) ? cur : opts[0], field)}</td>`;
    };
    // The pull column means something ONLY on an input pin, and that is not this file's
    // opinion - it is what the other two consumers already do. `modeMacro()` reads the
    // pull only when the mode is Input, because the SPL has no standalone pull bit and
    // folds it into GPIO_Mode_IN_FLOATING / _IPU / _IPD; `compute()` checks a pull
    // constraint only when the mode is Input for the same reason. So on an output,
    // alternate-function or ANALOG row this select changed the stored value and changed
    // nothing else - a choice the app offered that the silicon does not have, which is
    // the defect class this round exists to remove. The value is kept, not cleared: a
    // row that goes back to Input gets its pull back.
    const pullCell = untouched || (g.mode || defMode) === 'Input'
      ? cell('pull', g.pull || (gpioFieldOptionNames('pull')[0] || 'No pull'))
      : `<td class="fixedval" title="${attr(`${defMode} has no pull-up/pull-down: the SPL folds the pull `
        + `into the input mode macro, so this column applies to an input pin only`
        + `${g.pull ? ` (${g.pull} is remembered for when this pin is an input again)` : ''}`)}">—</td>`;
    const speedCell = !speeds.length ? ''
      : (speedIsChoice || untouched) ? cell('speed', speedOf(g, i.claims))
        : `<td class="fixedval" title="${attr(`${M.mcu.name} has one output speed${speeds[0].macro ? ` (${speeds[0].macro})` : ''}, so there is nothing to choose`)}">${esc(speedOf(g))}</td>`;
    const extiPin = edgePins.get(pin), edge = extiPin ? S.gpio[extiPin]?.exti_edge : null;
    const edgeCell = !edgePins.size ? '' : !extiPin ? '<td>—</td>'
      : `<td><select data-pin="${attr(extiPin)}" data-k="exti_edge" aria-label="${attr(`${pinLabel(extiPin)} EXTI edge`)}">`
        + `<option value="">Default (${esc(defaultEdge)})</option>`
        + edges.map(o => `<option${o === edge ? ' selected' : ''}>${esc(o)}</option>`).join('') + '</select></td>';
    return `<tr><td>${pinLabel(pin)} <span style="color:var(--muted)">(${num})</span></td><td${i.state === 'conflict' ? ' style="color:var(--bad)"' : ''}>${i.label}</td>
      ${cell('mode', g.mode || defMode)}${pullCell}${speedCell}
      <td><input data-pin="${pin}" data-k="label" value="${(g.label || '').replace(/"/g, '&quot;')}" placeholder="—" maxlength="32"></td>${edgeCell}</tr>`;
  }).join('');
  if (!rows) return '<div class="empty">No pins configured yet.</div>';
  const speedHead = !speeds.length ? ''
    : speedIsChoice ? '<th>Maximum output speed</th>'
      : `<th title="${attr('This part has one output speed, so the table states it rather than offering a choice')}">Maximum output speed</th>`;
  return `<table class="gpio${speeds.length ? '' : ' nospeed'}${speedIsChoice ? '' : ' fixedspeed'}${edgePins.size ? ' has-exti' : ''}">`
    + `<thead><tr><th>Pin Name</th><th>Signal on Pin</th><th>GPIO mode</th><th>GPIO Pull-up/Pull-down</th>${speedHead}<th>User Label</th>${edgePins.size ? '<th>EXTI edge</th>' : ''}</tr></thead>`
    + `<tbody>${rows}</tbody></table>`;
}
document.getElementById('cbody').addEventListener('change', e => {
  const el = e.target; if (!el.dataset.pin) return;
  setGpioField(el.dataset.pin, el.dataset.k, el.value);
  trackConfiguration(); updateCrumb();
  if (el.dataset.k === 'label') renderChip();          // labels show on the chip; don't redraw the table under the cursor
});
function pinSort(a, b) { const m = s => s.match(/^([A-Z]+)(\d+)$/); const x = m(a), y = m(b); if (x && y) return x[1] === y[1] ? +x[2] - +y[2] : x[1].localeCompare(y[1]); return a.localeCompare(b); }

