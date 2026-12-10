// ---------- ADC tab: every ADC's sequence, timing, trigger and DMA in one place ----
// Drawing only: each value comes from the engine (adcTiming, adcTrigger, selectedChannels)
// and each write goes through the same setters as Parameter Settings, so both stay in step.
const adcPids = () => Object.keys(M.peripherals).filter(p => M.peripherals[p].adc);
const adcField = (pid, f) => paramRows(pid).find(r => r.sdk_field === f && r.applicable !== false);

function renderAdc() {
  const tab = document.querySelector('.tab[data-view="adc"]');
  const pids = adcPids();
  tab.hidden = !pids.length;
  if (!pids.length && tab.classList.contains('active')) document.querySelector('.tab[data-view="pinout"]').click();
  const el = document.getElementById('adc');
  if (!pids.length || !el.offsetParent) return;
  el.innerHTML = pids.map(adcCard).join('');
}

function adcCard(pid) {
  const P = M.peripherals[pid], on = isEnabled(pid);
  const box = (P.settings || []).find(s => s.type === 'checkboxes');
  const sigs = selectedChannels(pid), pins = signalPins(pid).pins || {};
  const sample = paramRows(pid).find(r => paramKey(r) === 'sample');
  const t = on ? adcTiming(pid) : null, tr = on ? adcTrigger(pid) : null;
  const row = (name, val, note = '') => `<tr><td>${esc(name)}${note ? `<span class="pnote">${esc(note)}</span>` : ''}</td><td>${val}</td></tr>`;
  const ed = r => paramEditor(pid, r, true, { o: 'ap', k: 'an' });

  // the ADC's own selects (Mode, an external-trigger pin), then the rows that shape the sequence
  let h = '';
  for (const s of P.settings || []) {
    if (s.type === 'checkboxes') continue;
    const v = S.periph[pid].settings[s.name];
    h += row(s.name, `<div class="ed"><select data-as="${attr(pid)}" data-an="${attr(s.name)}">`
      + s.choices.map(c => `<option${c.name === v ? ' selected' : ''}>${esc(c.name)}</option>`).join('') + '</select></div>');
  }
  if (sample) h += row('Sampling time', ed(sample), 'every channel that has no value of its own');
  const trig = adcField(pid, 'ADC_ExternalTrigConv');
  if (trig) {
    const note = !tr ? '' : tr.hz ? `${tmHz(tr.hz)} · ${tmTime(1 / tr.hz)} apart` : tr.why;
    h += row('Trigger', ed(trig), note);
  }
  const cont = adcField(pid, 'ADC_ContinuousConvMode');
  if (cont) h += row(paramLabel(cont), ed(cont));
  if (t) {
    h += row('ADC clock', `<span class="val">${t.clockMhz} MHz</span>`, t.clockSrc);
    h += row('Sequence', `<span class="val">${t.sequenceUs} µs</span>`, `${sigs.length || 1} conversion${sigs.length > 1 ? 's' : ''} · ${t.sequenceKhz} kHz back to back`);
  }
  const dma = engineDmaRequests().filter(r => r.owner === pid).map(r => {
    const c = dmaControllerFor(r.channel) || {};
    return `${c.controller || 'DMA'} CH${Number(r.channel) - ((c.mux && c.mux.base) || 0)}`;
  });
  h += row('DMA', dma.length ? esc(dma.join(', '))
    : '<span class="ro">off</span>', dma.length ? '' : sigs.length > 1 ? 'the data register holds one result; read each before the next lands' : '');

  // the sequence: rank, channel, pin, its own sampling time and conversion time
  const pc = sig => (t ? t.perChannel.find(c => c.sig === sig) : null);
  const choice = n => box && box.choices.find(c => c.name === n);
  const mv = (sig, i, d, ch, what) => `<button type="button" class="rankbtn" data-ao="${attr(pid)}" data-cs="${attr(sig)}" data-cd="${d}"`
    + `${sigs[i + d] ? '' : ' disabled'} title="${attr(`${what} ${sig}`)}" aria-label="${attr(`${what} ${sig}`)}">${ch}</button>`;
  let seq = sigs.map((sig, i) => {
    const c = choice(sig), sg = (c && c.signals) || [], pin = sg.map(x => pins[x]).filter(Boolean).join(', ');
    const v = sample ? channelValue(pid, paramKey(sample), sig) : null, p = pc(sig);
    return `<tr><td class="num">${i + 1}</td><td>${esc(sig)}</td><td>${esc(pin || (sg.length ? '—' : 'internal'))}</td>`
      + `<td>${sample ? paramEditor(pid, { ...sample, value: v }, true, { o: 'cv', k: 'ck', extra: ` data-cs="${attr(sig)}"` }) : ''}</td>`
      + `<td class="num">${p ? `${p.us} µs` : '—'}</td>`
      + `<td class="act">${mv(sig, i, -1, '↑', 'Convert earlier:')}${mv(sig, i, 1, '↓', 'Convert later:')}`
      + `<button type="button" class="rankbtn" data-ax="${attr(pid)}" data-cs="${attr(sig)}" title="${attr(`Remove ${sig}`)}" aria-label="${attr(`Remove ${sig}`)}">✕</button></td></tr>`;
  }).join('');
  const free = box ? box.choices.filter(c => !sigs.includes(c.name)) : [];
  if (free.length) {
    seq += `<tr><td></td><td colspan="5"><select data-aa="${attr(pid)}" aria-label="${attr(`Add a channel to ${pid}`)}">`
      + `<option value="">+ channel…</option>${free.map(c => `<option>${esc(c.name)}</option>`).join('')}</select></td></tr>`;
  }

  const issues = (E.resourceIssues || []).filter(r => (r.owners || []).includes(pid))
    .map(r => `<div class="issue">⚑ ${esc(r.text)}</div>`).join('');
  return `<section class="adccard${on ? '' : ' off'}"><table class="params tmtab"><thead><tr><th>${esc(pid)}${on ? '' : ' · off'}</th><th>Value</th></tr></thead>`
    + `<tbody>${h}</tbody></table>`
    + (box ? `<table class="params adcseq"><thead><tr><th>Rank</th><th>Channel</th><th>Pin</th><th>Sampling time</th><th>Conversion</th><th></th></tr></thead><tbody>${seq}</tbody></table>` : '')
    + issues
    + `<button type="button" class="tmopen" data-tm-open="${attr(pid)}">Open ${esc(pid)} in Pinout &amp; Configuration</button></section>`;
}

// ---- interaction, bound once by delegation ----
{
  const el = document.getElementById('adc');
  const run = f => { try { f(); } catch (err) { toast(err.message); } renderAll(); };
  const box = pid => (M.peripherals[pid].settings || []).find(s => s.type === 'checkboxes');
  el.addEventListener('click', e => {
    const mv = e.target.closest('button[data-ao]');
    if (mv) {
      const pid = mv.dataset.ao, sigs = selectedChannels(pid), i = sigs.indexOf(mv.dataset.cs), j = i + Number(mv.dataset.cd);
      if (i >= 0 && sigs[j]) { [sigs[i], sigs[j]] = [sigs[j], sigs[i]]; run(() => setChannelOrder(pid, sigs)); }
      return;
    }
    const x = e.target.closest('button[data-ax]');
    if (x) { run(() => toggleSetting(x.dataset.ax, box(x.dataset.ax).name, x.dataset.cs, false)); return; }
    const op = e.target.closest('[data-tm-open]');
    if (op) { selectPeripheral(op.dataset.tmOpen); document.querySelector('.tab[data-view="pinout"]').click(); }
  });
  el.addEventListener('change', e => {
    const t = e.target, v = t.type === 'checkbox' ? t.checked : t.value;
    if (t.dataset.ap) run(() => setParam(t.dataset.ap, t.dataset.an, v));
    else if (t.dataset.cv) run(() => setChannelValue(t.dataset.cv, t.dataset.ck, t.dataset.cs, v));
    else if (t.dataset.as) run(() => setSetting(t.dataset.as, t.dataset.an, v));
    else if (t.dataset.aa && v) run(() => toggleSetting(t.dataset.aa, box(t.dataset.aa).name, v, true));
  });
}
