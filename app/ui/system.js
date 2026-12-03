// ---------- 4c. system view: what is enabled, on which bus -----------------------
// Pure arithmetic layout into a viewBox, so it scales to the panel without pan/zoom.
function renderSystem() {
  const sv = document.getElementById('syssvg');
  if (!sv || !M) return;
  const r = M.clock ? clockCalc() : null, fpre = M.clock ? firstPre(M.clock) : null;
  const f = v => Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : null;

  // group every peripheral by the bus its MCU file puts it on
  const groups = [], placed = new Set();
  for (const [bus, list] of Object.entries((M.clock && M.clock.buses) || {})) {
    const freq = r ? (r[bus] !== undefined ? r[bus] : (bus === fpre ? r.HCLK : undefined)) : undefined;
    groups.push({ bus, freq, items: list.slice() });
    list.forEach(p => placed.add(p));
  }
  const rest = Object.keys(M.peripherals).filter(p => !placed.has(p));
  if (rest.length) groups.push({ bus: groups.length ? 'Not on a documented bus' : 'Peripherals', items: rest });

  const PAD = 18, COREW = 176, BX = PAD + COREW + 66;
  const BW = 108, BH = 30, GX = 9, GY = 9, HDR = 21, BANDGAP = 16;
  // Choose how many blocks per row so the diagram ends up shaped like the panel it
  // has to fill - a tall narrow panel gets few columns, a wide one gets many.
  const panel = document.getElementById('syscanvas');
  const aspect = Math.max(0.2, (panel.clientWidth || 620) / (panel.clientHeight || 430));
  const widest = Math.max(1, ...groups.map(g => g.items.length));
  const measure = pr => {
    let yy = PAD;
    for (const g of groups) yy += HDR + Math.ceil(g.items.length / pr) * (BH + GY) - GY + BANDGAP;
    return { pr, w: BX + pr * (BW + GX) - GX + PAD, h: Math.max(yy - BANDGAP + PAD, 180) };
  };
  let best = null;
  for (let pr = 1; pr <= Math.min(10, widest); pr++) {
    const m = measure(pr), score = Math.abs(Math.log((m.w / m.h) / aspect));
    if (!best || score < best.score) best = Object.assign(m, { score });
  }
  const perRow = best.pr, W = best.w;
  let y = PAD;
  for (const g of groups) {
    g.y = y;
    g.rows = Math.ceil(g.items.length / perRow);
    g.h = HDR + g.rows * (BH + GY) - GY;
    y += g.h + BANDGAP;
  }
  const H = Math.max(y - BANDGAP + PAD, 180);
  const coreH = 78, coreY = Math.max(PAD, (H - coreH) / 2);

  const COLOR = { ok: 'var(--pin-set)', warn: 'var(--pin-conflict)', na: 'var(--sys-na)', '': 'var(--sys-off)' };
  const FG = { ok: 'var(--on-accent)', warn: 'var(--on-accent)', na: 'var(--sys-na-fg)', '': 'var(--sys-off-fg)' };
  const g = [];
  g.push(`<rect x="${PAD}" y="${coreY}" width="${COREW}" height="${coreH}" rx="5" fill="var(--chip)"/>`);
  g.push(`<text class="systxt" x="${PAD + COREW / 2}" y="${coreY + 26}" text-anchor="middle" fill="var(--chip-text)" font-size="13" font-weight="700">${esc(M.mcu.name)}</text>`);
  g.push(`<text class="systxt" x="${PAD + COREW / 2}" y="${coreY + 44}" text-anchor="middle" fill="var(--chip-sub)" font-size="10.5">${esc(M.mcu.core || 'core')}</text>`);
  if (r) g.push(`<text class="systxt" x="${PAD + COREW / 2}" y="${coreY + 62}" text-anchor="middle" fill="var(--chip-text)" font-size="11.5">SYSCLK ${f(r.SYSCLK)} MHz</text>`);

  for (const grp of groups) {
    const sy = grp.y + 9;
    // core -> bus spine
    g.push(`<path class="sysedge" d="M${PAD + COREW} ${coreY + coreH / 2} H${BX - 40} V${sy} H${BX - 8}"/>`);
    g.push(`<line class="sysspine" x1="${BX - 8}" y1="${sy}" x2="${W - PAD}" y2="${sy}"/>`);
    const label = grp.freq !== undefined ? `${grp.bus} \u2014 ${f(grp.freq)} MHz` : grp.bus;
    g.push(`<rect x="${BX - 8}" y="${sy - 9}" width="${8 + label.length * 6.4}" height="17" rx="3" fill="var(--panel)"/>`);
    g.push(`<text class="systxt" x="${BX - 3}" y="${sy + 4}" font-size="11.5" font-weight="600" fill="var(--ink-strong)">${esc(label)}</text>`);
    grp.items.forEach((p, i) => {
      const col = i % perRow, row = Math.floor(i / perRow);
      const x = BX + col * (BW + GX), by = grp.y + HDR + row * (BH + GY);
      const known = !!M.peripherals[p];
      const st = known ? (E.status[p] || '') : 'na';
      const conf = known ? Object.values(E.pins).filter(v => v.state === 'conflict' && v.claims.some(c => c.who === p)).length : 0;
      const pins = known ? Object.values(E.pins).filter(v => v.claims.some(c => c.who === p)).length : 0;
      const iss = known ? ((E.issueCount || {})[p] || 0) : 0;
      const note = !known ? 'fabric'
        : st === 'na' ? 'not on this package'
        : conf ? `${conf} conflict${conf > 1 ? 's' : ''}`
        : iss ? `${iss} issue${iss > 1 ? 's' : ''}`
        : pins ? `${pins} pin${pins > 1 ? 's' : ''}` : 'off';
      const blkTip = `${peripheralLabel(M, p)}${known ? ` \u00b7 ${note}` : ' \u2014 not a configurable peripheral'}`;
      g.push(`<g class="sysblk${known ? ' clickable' : ''}${S.sel === p ? ' sel' : ''}"${known ? ` data-p="${attr(p)}" role="button" tabindex="0"` : ' role="img"'} aria-label="${attr(blkTip)}"><title>${esc(blkTip)}</title>`);
      g.push(`<rect x="${x}" y="${by}" width="${BW}" height="${BH}" rx="3" fill="${COLOR[st]}"/>`);
      g.push(`<text x="${x + 8}" y="${by + 14}" fill="${FG[st]}" font-weight="600">${esc(p)}</text>`);
      g.push(`<text x="${x + 8}" y="${by + 25}" fill="${FG[st]}" font-size="9.5" opacity=".85">${esc(note)}</text>`);
      g.push(`</g>`);
    });
  }
  const onCount = Object.keys(M.peripherals).filter(p => E.status[p] === 'ok' || E.status[p] === 'warn').length;
  g.push(`<text class="systxt" x="${PAD}" y="${H - 4}" font-size="11" fill="var(--muted)">${onCount} peripheral${onCount === 1 ? '' : 's'} enabled \u00b7 ${E.conflicts.length} pin conflict${E.conflicts.length === 1 ? '' : 's'} \u00b7 click a block to configure it</text>`);

  sv.setAttribute('viewBox', `0 0 ${W} ${H + 8}`);
  sv.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  sv.innerHTML = g.join('');
}
document.getElementById('syssvg').addEventListener('click', e => {
  const b = e.target.closest('.sysblk[data-p]'); if (!b) return;
  selectPeripheral(b.dataset.p);
});
document.getElementById('syssvg').addEventListener('keydown', e => {
  const b = e.target.closest && e.target.closest('.sysblk[data-p]');
  if (!b || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  selectPeripheral(b.dataset.p);
});
document.querySelector('.chiptabs').addEventListener('click', e => {
  const b = e.target.closest('[data-cview]'); if (!b) return;
  U.cview = b.dataset.cview;
  document.querySelectorAll('.chiptabs [data-cview]').forEach(x => x.classList.toggle('on', x === b));
  document.getElementById('canvas').hidden = U.cview !== 'pinout';
  document.getElementById('syscanvas').hidden = U.cview !== 'system';
  document.querySelector('.chipwrap').classList.toggle('sysmode', U.cview === 'system');
  if (U.cview === 'system') renderSystem(); else fitChip();
});

