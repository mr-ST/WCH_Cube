// =============================================================================
//  piocbench.js — the five PIOC examples of CH32H417 and CH32X035 as runnable benches, no DOM.
//  Each bench plays its example's host code (hardware.c) against the emulator, puts
//  the devices of the example on the pins (an IR remote, a UART peer, an I2C target,
//  ...), decodes the waveform and checks it against the device's own limits.
//
//  The host code was written for one HCLK (bench.mhz: 100 MHz on H417, 48 MHz on X035):
//  its constants (UART baud table, I2C divider, RGB1W bit cycle) are in PIOC clocks. The
//  devices on the pins live in real time. So at any other clock the waveform drifts exactly
//  as it would on the board. A bench with fit(p, t, hz, bench) recomputes those constants
//  for the clock from its targets t.
// =============================================================================
import { PIOC_SFR, PiocEmu, piocAssemble, piocRunScript } from './pioc.js';
import { M, S } from './model.js';
import { record } from './history.js';

const PIOC_EX = 'data/sources/H417/Evt/EXAM/PIOC/';
// The examples' start-up: reset, hand IO0/IO1 over, clock on.
const PIOC_BOOT = [{ write: 'SYS_CFG', value: 0x0E }, { write: 'SYS_CFG', value: 0x0C }, { write: 'SYS_CFG', value: 0x0D }, { delay: 100 }];
const PIOC_STOP = { stop: true };
const piocH2 = v => v.toString(16).toUpperCase().padStart(2, '0');
const piocBits = (v, n) => Array.from({ length: n }, (_, i) => (v >>> (n - 1 - i)) & 1);
const piocVal = bits => bits.reduce((v, b) => v * 2 + b, 0);
const piocWord = (e, r) => (e.sfr[r] | e.sfr[r + 1] << 8 | e.sfr[r + 2] << 16 | e.sfr[r + 3] << 24) >>> 0;
const piocSame = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const piocHexList = a => a.length ? a.map(piocH2).join(' ') : '(none)';
// PIOC_UART_INIT's table, "base on hclk 100MHz": DATA_REG0_3, DATA_REG4_7 per baud.
const PIOC_UART_BAUD = {
  921600: [0xB010E725, 0x0010FC25], 460800: [0xE01DCC25, 0x0010F525], 230400: [0xE0389625, 0x0030E825],
  115200: [0xA06E2925, 0x0000CC25], 57600: [0xF06E2824, 0x00109625], 38400: [0x70525D23, 0x00306025],
  19200: [0x0029AF22, 0x0000AF23], 14400: [0x00369422, 0x00009423], 9600: [0x00515D22, 0x00105E23],
  4800: [0x0029AF21, 0x0070AF22], 2400: [0x00515D21, 0x00005E22],
};
// The same table in the CH32X035 example (main.c PIOC_UART_INIT), for HCLK 48 MHz.
const PIOC_UART_BAUD_48 = {
  921600: [0x5008F525, 0x0080FF25], 460800: [0xB00FE825, 0x0010FC25], 230400: [0xE01CCE25, 0x0070F625],
  115200: [0xE0369A25, 0x0070E925], 57600: [0xA06A3225, 0x0070CF25], 38400: [0xF04F6524, 0x0070B525],
  19200: [0x704F6423, 0x00306725], 14400: [0x001ACC22, 0x00303325], 9600: [0x0027B222, 0x00006524],
  4800: [0x004E6422, 0x00006423], 2400: [0x0027B221, 0x0000B222], 1200: [0x004E6421, 0x00006422],
  600: [0x0027B220, 0x0000B221], 300: [0x004E6420, 0x00006421],
};
const piocBauds = t => Object.keys(t).map(Number).sort((a, b) => b - a).map(b => [b, `${b} baud`]);
const PIOC_BAUDS = piocBauds(PIOC_UART_BAUD);
const PIOC_DIV = [1024, 256, 64, 16, 8, 4, 2, 1];   // TIMER_CTRL bits 2:0 -> prescaler
const PIOC_PSC = [[7, 'PIOC_TIM_PSC2'], [6, 'PSC4'], [5, 'PSC8'], [4, 'PSC16'], [3, 'PSC32'], [2, 'PSC128'], [1, 'PSC512'], [0, 'PSC2048']];

// --- devices and stimuli: board hooks, run once per PIOC clock -----------------------
// Each hook has next(emu): the first clock it may act at, so the emulator can skip idle clocks.
// A device that only reacts to the pins acts next when a pin moved since its last call.

/** Drive IO0/IO1 from [clocks, io0, io1] segments (null = released) starting at `at`, then let go. */
export function piocPlay(at, segs) {
  const ev = [];
  for (const [n, a, b] of segs) { ev.push([at, a, b]); at += n; }
  ev.push([at, null, null]);
  let k = 0;
  const f = e => { while (k < ev.length && e.t >= ev[k][0]) { [e.ext[0], e.ext[1]] = ev[k].slice(1); k++; } };
  f.next = () => ev[k]?.[0] ?? Infinity;
  return f;
}
export const piocSpan = segs => segs.reduce((s, x) => s + x[0], 0);
/** The main core's PIOC_IRQHandler: on INT_REQ run `fn`, then clear the request as the examples do. */
export function piocIsr(fn) {
  const f = e => { if (e.sfr[PIOC_SFR.SYS_CFG] & 0x80) { fn(e); e.hostWrite(PIOC_SFR.CTRL_RD, 11); } };
  f.next = e => e.sfr[PIOC_SFR.SYS_CFG] & 0x80 ? e.t + 1 : Infinity;
  return f;
}
export function piocBoth(...fs) {
  const f = e => { for (const g of fs) g(e); };
  f.next = e => Math.min(...fs.map(g => g.next ? g.next(e) : e.t + 1));
  return f;
}

/** A 7-bit I2C target on SCL IO0 / SDA IO1: ACKs its address and written bytes, answers reads from `tx`. */
export function piocI2cTarget(addr, tx) {
  tx = [...tx];
  let ps = 1, pd = 1, k = 0, sh = 0, mode = null, drive = null, cur = 0, acked = true;
  const f = e => {
    const scl = e.level[0], sda = e.level[1];
    if (ps && scl && pd && !sda) { mode = 'addr'; k = 0; sh = 0; }
    else if (ps && scl && !pd && sda) mode = null;
    else if (mode && !ps && scl) {
      if (k < 8 && mode !== 'tx') sh = (sh << 1 | sda) & 0xFF;
      if (k === 8 && mode === 'tx') acked = !sda;
      k++;
    } else if (mode && ps && !scl) {
      if (k === 8) drive = mode === 'tx' || (mode === 'addr' && sh >> 1 !== addr) ? null : 0;
      else if (k === 9) {
        k = 0;
        if (mode === 'addr') mode = sh >> 1 !== addr ? null : sh & 1 ? 'tx' : 'rx';
        if (mode === 'tx' && acked) { cur = tx.shift() ?? 0xFF; drive = cur & 0x80 ? null : 0; } else drive = null;
      } else if (mode === 'tx') drive = (cur << k) & 0x80 ? null : 0;
    }
    ps = scl; pd = sda; e.ext[1] = drive;
  };
  f.next = e => e.level[0] !== ps || e.level[1] !== pd ? e.t + 1 : Infinity;
  return f;
}

/**
 * An I2C master as a fixed waveform with half-bit `h` clocks: per transfer [address byte,
 * bytes to write, bytes to read]. It releases SDA for the target's ACK and data, and
 * NACKs the last byte it reads.
 */
export function piocI2cMaster(h, transfers) {
  const bit = b => [[h, 0, b ? null : 0], [h, null, b ? null : 0], [1, 0, b ? null : 0]];
  const byte = v => piocBits(v, 8).flatMap(bit);
  return transfers.flatMap(([addrRw, data, readN]) => [[h, null, null], [h, null, 0], [h, 0, 0], ...byte(addrRw), ...bit(1),
    ...data.flatMap(v => [...byte(v), ...bit(1)]),
    ...Array.from({ length: readN }, (_, i) => [...byte(0xFF), ...bit(i === readN - 1)]).flat(),
    [h, 0, 0], [h, null, 0], [h, null, null], [10 * h, null, null]]);
}

/** A Single-Wire target answering a read: it stretches the master's low by `hold` clocks for each 0 of `reply`. */
export function piocSdiTarget(reply, hold) {
  let prev = 1, falls = 0, holdTo = 0;
  const f = e => {
    if (prev && !e.level[0] && reply[falls++ - 9] === 0) holdTo = e.t + hold;
    prev = e.level[0];
    e.ext[0] = e.t < holdTo ? 0 : null;
  };
  f.next = e => e.level[0] !== prev ? e.t + 1 : holdTo > e.t ? holdTo : Infinity;
  return f;
}

// --- reading the pins -------------------------------------------------------------

/** Pin level at clock t from a trace of [cycle, level] changes. */
export function piocLevelAt(tr, t) {
  let lo = 0, hi = tr.length - 1;
  if (hi < 0 || t < tr[0][0]) return null;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (tr[m][0] <= t) lo = m; else hi = m - 1; }
  return tr[lo][1];
}
/** Every finished stretch of level `lv` on a trace, from clock `from`: { t, w } in clocks. */
export const piocSegs = (tr, lv, from = 0) =>
  tr.flatMap(([t, l], i) => l === lv && t >= from && tr[i + 1] ? [{ t, w: tr[i + 1][0] - t }] : []);

/** I2C on SCL IO0 / SDA IO1: 'S', 'P' and one { byte, ack } per 9 clocks, with the clocks they span. */
export function piocI2cBus(tr0, tr1) {
  // Start from the levels at clock 0: the pull-ups settle then, and that is no START.
  const ev = [...tr0.map(([t, l]) => [t, 0, l]), ...tr1.map(([t, l]) => [t, 1, l])].filter(x => x[0] > 0).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  let scl = piocLevelAt(tr0, 0) ?? 1, sda = piocLevelAt(tr1, 0) ?? 1, bits = [], t0 = 0;
  for (const [t, pin, l] of ev) {
    if (pin === 1 && scl && sda && !l) { out.push({ t0: t, t1: t, text: 'S' }); bits = []; }
    else if (pin === 1 && scl && !sda && l) out.push({ t0: t, t1: t, text: 'P' });
    else if (pin === 0 && !scl && l) {
      if (!bits.length) t0 = t;
      bits.push(sda);
      if (bits.length === 9) {
        const byte = piocVal(bits.slice(0, 8)), ack = !bits[8];
        out.push({ t0, t1: t, byte, ack, text: piocH2(byte).toLowerCase() + (ack ? 'a' : 'n') });
        bits = [];
      }
    }
    if (pin) sda = l; else scl = l;
  }
  return out;
}

/** 8N1 frames on a trace as a receiver at `bc` clocks per bit sees them (mid-bit samples). */
function piocUartDecode(tr, bc, from = 0) {
  const out = [];
  let next = from;
  for (const [t, l] of tr) {
    if (l || t < next || piocLevelAt(tr, t - 1) !== 1) continue;
    const s = k => piocLevelAt(tr, Math.round(t + bc * (k + 0.5)));
    if (s(0) !== 0) continue;
    const bits = Array.from({ length: 8 }, (_, k) => s(k + 1));
    out.push({ t0: t, t1: Math.round(t + 10 * bc), byte: piocVal(bits.reverse()), stop: s(9) });
    next = t + 9.5 * bc;
  }
  return out;
}

// The bit time the PIOC sends: the shortest edge-to-edge gap is one bit, and every gap
// is a whole number of them.
// shortcut: data with no single-bit run (only 00/FF bytes) reads as a multiple of the bit; send a mixed byte to measure.
function piocBitTime(tr, from) {
  const gaps = tr.slice(1).map(([t], i) => [tr[i][0], t - tr[i][0]]).filter(([t]) => t >= from).map(g => g[1]);
  const unit = Math.min(...gaps);
  let sum = 0, n = 0;
  for (const d of gaps) { const k = Math.round(d / unit); if (k <= 9) { sum += d; n += k; } }
  return n ? sum / n : NaN;
}

const piocRange = (v, f) => v.length ? `${f(Math.min(...v))}${Math.min(...v) === Math.max(...v) ? '' : ' – ' + f(Math.max(...v))}` : '—';
const piocUs = (c, hz) => `${+(c / hz * 1e6).toPrecision(3)} µs`;
const piocCheck = (name, got, ok) => ({ name, got, ok: !!ok });

// --- the benches ------------------------------------------------------------------

function rgb1w(e, p, x) {
  const n = p.data.length;
  const errs = { 0: 'RGB1W_ERR_OK', 1: 'RGB1W_ERR_CMD', 2: 'RGB1W_ERR_PARA', 4: 'RGB1W_ERR_OUTH', 6: 'RGB1W_ERR_PINH' };
  const words = Array.from({ length: (n + 1) >> 1 }, (_, i) => p.data[2 * i] | (p.data[2 * i + 1] ?? 0) << 8);
  const cmd = p.mode === 'ram'
    ? [{ code: words, at: 0x200 }, { write: 'DATA_REG0', value: n, size: 2 }, { write: 'CTRL_WR', value: p.cycle | 0x80 }]
    : [...p.data.map((v, i) => ({ write: PIOC_SFR.DATA_REG0 + i, value: v })), { write: 'CTRL_WR', value: n }];
  const [st] = piocRunScript(e, [...PIOC_BOOT, ...cmd, { waitInt: 4e4 + n * 8 * 300 }, { read: 'CTRL_RD' }, { delay: 300 }]);
  // A WS2812 latches a 1 for a high longer than about 0.56 us (T0H <= 0.5 us, T1H >= 0.625 us).
  const highs = piocSegs(e.trace[0], 1), one = h => h.w / x.hz > 0.5625e-6;
  const bits = highs.map(h => +one(h)), got = Array.from({ length: bits.length >> 3 }, (_, i) => piocVal(bits.slice(8 * i, 8 * i + 8)));
  const per = highs.slice(1).map((h, i) => h.t - highs[i].t);
  const t0h = highs.filter(h => !one(h)).map(h => h.w), t1h = highs.filter(one).map(h => h.w);
  const ones = p.data.reduce((s, b) => s + piocBits(b, 8).filter(v => v).length, 0), zeros = 8 * n - ones;
  const us = c => c / x.hz * 1e6;
  return {
    pins: ['IO0 · WS2812 DIN', 'IO1'],
    host: [`CTRL_RD = 0x${piocH2(st)} (${errs[st] || 'unknown'})`],
    marks: got.map((b, i) => ({ pin: 0, t0: highs[8 * i].t, t1: highs[8 * i + 7].t + highs[8 * i + 7].w, text: `LED${Math.floor(i / 3) + 1} 0x${piocH2(b)}` })),
    checks: [
      piocCheck('PIOC reports success', `0x${piocH2(st)}`, st === 0),
      piocCheck('T0H 0.2 – 0.5 µs', piocRange(t0h, c => piocUs(c, x.hz)), t0h.length === zeros && t0h.every(c => us(c) >= 0.2 && us(c) <= 0.5)),
      piocCheck('T1H ≥ 0.625 µs', piocRange(t1h, c => piocUs(c, x.hz)), t1h.length === ones && t1h.every(c => us(c) >= 0.625)),
      piocCheck('Bit period 1.25 µs ± 0.6', piocRange(per, c => piocUs(c, x.hz)), per.every(c => Math.abs(us(c) - 1.25) <= 0.6)),
      piocCheck('LEDs receive the data', piocHexList(got), piocSame(got, p.data)),
    ],
  };
}

// A delay of `c` clocks as the examples' timer loops count it: TIMER_CTRL (enable |
// prescaler) and the threshold n, done once TMR0_COUNT + n carries. `o` is the loop's
// own clocks, measured on the emulator. The finest prescaler that fits keeps the error
// below half a timer tick.
function piocTicks(c, o) {
  const i = PIOC_DIV.findIndex((d, k) => k === 7 || Math.round((c - o) / PIOC_DIV[k + 1]) > 255);
  const n = Math.min(255, Math.max(1, Math.round((c - o) / PIOC_DIV[i])));
  return [0x20 | i, n];
}

/** PIOC_UART_INIT's DATA_REG0_3, DATA_REG4_7 for `baud` at `hz` (8N1, no fine trims). */
export function piocUartWords(baud, hz) {
  const bc = hz / baud, [tf, tn] = piocTicks(bc, 8), [rf, rn] = piocTicks(bc / 4, 10);
  const half = Math.max(0, tn - Math.round((bc / 2 - 14) / PIOC_DIV[tf & 7]));   // TMR0_COUNT's start for the last half bit
  return [(tf | (256 - tn) << 8 | half << 16) >>> 0, rf | (256 - rn) << 8];
}
const piocHex32 = v => '0x' + v.toString(16).toUpperCase().padStart(8, '0');

function uartFit(p, t, hz, b) {
  const ex = b.baud[p.baud], [tx, rx] = piocUartWords(p.baud, hz);
  return { set: { tx: piocHex32(tx), rx: piocHex32(rx) },
    rows: [['DATA_REG0_3 (TX)', piocHex32(ex[0]), piocHex32(tx)], ['DATA_REG4_7 (RX)', piocHex32(ex[1]), piocHex32(rx)]] };
}

// RGB1W RAM mode: a bit lasts cycle + 1 clocks (T0H about 1/4, T1H about 3/4 of it).
function rgb1wFit(p, t, hz, b) {
  const c = Math.min(124, Math.max(8, Math.round(hz * t.bit / 1e9) - 1));
  return { set: { cycle: c }, rows: [['RGB1W_CYC', piocDefault(b, 'cycle'), c]] };
}

// The I2C bit is two timer periods: 2 * (arr + 1) * prescaler clocks; never above the target.
function i2cFit(p, t, hz, b) {
  const half = hz / (2 * t.scl * 1e3), i = PIOC_DIV.findIndex((d, k) => k === 7 || Math.ceil(half / PIOC_DIV[k + 1]) > 256);
  const arr = Math.min(255, Math.max(1, Math.ceil(half / PIOC_DIV[i]) - 1)), psc = PIOC_PSC.find(x => x[0] === i)[1];
  return { set: { arr, psc: i }, rows: [['arr', piocDefault(b, 'arr'), arr], ['psc', 'PIOC_TIM_PSC2', psc]] };
}
const piocDefault = (b, key) => b.params.find(d => d.key === key).value;

function uartInit(p, b) {
  const [r0, r4] = [p.tx ?? b.baud[p.baud][0], p.rx ?? b.baud[p.baud][1]];
  return [...PIOC_BOOT, { write: 'DATA_REG0', value: r0, size: 4 }, { write: 'DATA_REG4', value: r4, size: 4 }];
}

function uartTx(e, p, x) {
  e.pull = [1, 1];
  const b = x.bench, n = p.data.length, pbit = Math.max(b.mhz * 1e6, x.hz) / p.baud;   // the example table counts bench.mhz bits, a fit counts hz bits
  piocRunScript(e, [...uartInit(p, b), ...p.data.map((v, i) => ({ write: PIOC_SFR.DATA_REG8 + i, value: v })),
    { write: 'DATA_REG24', value: n, size: 2 }, { write: 'DATA_REG7', value: ((p.rx ?? b.baud[p.baud][1]) >>> 24) | 1 },
    { write: 'CTRL_WR', value: 0x33 }, { delay: Math.ceil((10 * n + 3) * pbit * 1.1) + 1000 }]);
  const bc = x.hz / p.baud, fr = piocUartDecode(e.trace[1], bc, 100), got = fr.map(f => f.byte);
  const baud = x.hz / piocBitTime(e.trace[1], 100), err = (baud / p.baud - 1) * 100;
  return {
    pins: ['IO0', 'IO1 · TX'],
    host: [`PIOC_UART_SEND(${n} bytes) at ${p.baud} baud`],
    marks: fr.map(f => ({ pin: 1, t0: f.t0, t1: f.t1, text: `0x${piocH2(f.byte)}${f.stop ? '' : ' ⚠ stop'}` })),
    checks: [
      piocCheck('Baud rate within ±2 %', Number.isFinite(err) ? `${Math.round(baud)} baud (${err >= 0 ? '+' : ''}${err.toFixed(2)} %)` : '—', Math.abs(err) <= 2),
      piocCheck('Stop bits are high', `${fr.filter(f => f.stop).length} of ${fr.length}`, fr.length && fr.every(f => f.stop)),
      piocCheck('Receiver gets the data', piocHexList(got), piocSame(got, p.data)),
    ],
  };
}

function uartRx(e, p, x) {
  e.pull = [1, 1];
  piocRunScript(e, [...uartInit(p, x.bench), { write: 'CTRL_WR', value: 0x33 }, { delay: 1000 }]);
  const bc = x.hz / p.baud, at = e.t + 500;
  // The sender is a real UART: its bit grid is in time, not in PIOC clocks.
  const lv = p.data.flatMap(b => [0, ...piocBits(b, 8).reverse(), 1]);
  const segs = lv.map((l, i) => [Math.round(bc * (i + 1)) - Math.round(bc * i), l, null]);
  const irq = [];
  e.board = piocBoth(piocPlay(at, segs), piocIsr(e => irq.push([e.hostRead(PIOC_SFR.DATA_REG31), e.hostRead(PIOC_SFR.DATA_REG30)])));
  e.run(piocSpan(segs) + Math.round(20 * Math.max(x.bench.mhz * 1e6, x.hz) / p.baud));
  const got = irq.map(r => r[0]);
  return {
    pins: ['IO0 · RX', 'IO1'],
    host: irq.map(([b, s]) => `IRQ: DATA_REG31 = 0x${piocH2(b)}, DATA_REG30 = 0x${piocH2(s)}`),
    marks: p.data.map((b, i) => ({ pin: 0, t0: at + Math.round(bc * 10 * i), t1: at + Math.round(bc * 10 * (i + 1)), text: `0x${piocH2(b)}` })),
    checks: [
      piocCheck('One interrupt per byte', `${irq.length} of ${p.data.length}`, irq.length === p.data.length),
      piocCheck('Host reads the data', piocHexList(got), piocSame(got, p.data)),
      piocCheck('No error status', piocHexList(irq.map(r => r[1])), irq.every(r => !r[1])),
    ],
  };
}

function nec(e, p, x) {
  e.pull = [1, 1];
  piocRunScript(e, [...PIOC_BOOT, { write: 'DATA_REG0', value: 0 }, { write: 'CTRL_WR', value: 0x33 }, { delay: 1000 }]);
  const frame = [p.addr, ~p.addr & 0xFF, p.cmd, ~p.cmd & 0xFF], at = e.t + 1000, marks = [];
  // The remote's timing is in microseconds, whatever the PIOC clock.
  let t = at;
  const seg = (us, lv) => { const n = x.us(us); t += n; return [n, lv, null]; };
  const mark = (text, from) => marks.push({ pin: 0, t0: from, t1: t, text });
  const segs = [seg(9000, 0), seg(4500, 1)];
  mark('leader', at);
  for (const b of frame) {
    const from = t;
    for (const bit of piocBits(b, 8).reverse()) segs.push(seg(560, 0), seg(bit ? 1690 : 560, 1));
    mark(`0x${piocH2(b)}`, from);
  }
  segs.push(seg(560, 0), seg(40000, 1));
  for (let r = 0; r < p.repeats; r++) {
    const from = t;
    segs.push(seg(9000, 0), seg(2250, 1), seg(560, 0));
    mark('repeat', from);
    segs.push(seg(r === p.repeats - 1 ? 2000 : 96000, 1));
  }
  const irq = [];
  e.board = piocBoth(piocPlay(at, segs), piocIsr(e => irq.push([e.hostRead(PIOC_SFR.CTRL_RD), piocWord(e, PIOC_SFR.DATA_REG8)])));
  e.run(t - e.t + 2000);
  // The first byte on air lands in DATA_REG11, each byte's first bit as its MSB.
  const want = frame.reduce((v, b) => v * 256 + piocVal(piocBits(b, 8).reverse()), 0);
  const codes = irq.map(r => r[0]);
  return {
    pins: ['IO0 · IR receiver', 'IO1'],
    host: irq.map(([c, d]) => `IRQ: CTRL_RD = 0x${piocH2(c)}, DATA_REG8_11 = 0x${d.toString(16).toUpperCase().padStart(8, '0')}`),
    marks,
    checks: [
      piocCheck('Frame decoded (code 0x80)', codes.length ? piocHexList(codes.slice(0, 1)) : 'no interrupt', codes[0] === 0x80 && irq[0][1] === want),
      piocCheck('Data in DATA_REG8_11', irq.length ? `0x${irq[0][1].toString(16).toUpperCase().padStart(8, '0')}` : '—', irq.length && irq[0][1] === want),
      piocCheck(`Repeats seen (code 0x40) ×${p.repeats}`, `${codes.filter(c => c === 0x40).length}`, piocSame(codes.slice(1), Array(p.repeats).fill(0x40))),
    ],
  };
}

function sdi(e, p, x) {
  e.pull = [1, 1];
  // MCU_START drives the RES pulse first; the host waits it out.
  piocRunScript(e, [{ write: 'SYS_CFG', value: 0x06 }, { write: 'SYS_CFG', value: 0x04 }, { write: 'SYS_CFG', value: 0x05 },
    { write: 'DATA_REG0', value: 1 }, { delay: x.us(3000) }]);
  const done = e => e.sfr[PIOC_SFR.DATA_REG0] & 0x20;
  const frame = (from, to) => {
    // A target reads a low shorter than 0.6 us as 1 (29 vs 92 PIOC clocks at 100 MHz).
    const lows = piocSegs(e.trace[0], 0, from).filter(s => s.t < to);
    const bits = lows.map(s => +(s.w / x.hz < 0.6e-6));
    return { bits, t0: lows[0]?.t ?? from, t1: lows.length ? lows[lows.length - 1].t + lows[lows.length - 1].w : from,
      addr: piocVal(bits.slice(1, 8)), data: piocVal(bits.slice(9, 41)), even: bits.filter(b => b).length % 2 === 0 };
  };
  let t0 = e.t;
  piocRunScript(e, [{ write: 'DATA_REG3', value: p.addr }, { write: 'DATA_REG4', value: p.wdata, size: 4 },
    { write: 'DATA_REG0', value: 0x0D }, { write: 'CTRL_WR', value: 0x33 }]);
  e.runUntil(done, 1e6);
  const w = frame(t0, e.t);
  const reply = [...piocBits(p.rdata, 32)];
  reply.push((1 + piocBits(p.addr, 7).concat(reply).filter(b => b).length) & 1);
  e.board = piocSdiTarget(reply, x.us(0.8));
  t0 = e.t;
  piocRunScript(e, [{ write: 'DATA_REG3', value: p.addr }, { write: 'DATA_REG0', value: 0x05 }, { write: 'CTRL_WR', value: 0x33 }]);
  e.runUntil(done, 1e6);
  e.board = null;
  const r = frame(t0, e.t), got = piocWord(e, PIOC_SFR.DATA_REG4), perr = e.sfr[PIOC_SFR.DATA_REG0] & 0x10;
  e.run(200);
  const h8 = v => '0x' + v.toString(16).toUpperCase().padStart(8, '0');
  return {
    pins: ['IO0 · SDI', 'IO1'],
    host: [`write: DATA_REG0 = 0x${piocH2(0x0D)} … done`, `read: DATA_REG4_7 = ${h8(got)}, DATA_REG0 bit4 (parity error) = ${perr ? 1 : 0}`],
    marks: [{ pin: 0, t0: w.t0, t1: w.t1, text: `W 0x${piocH2(w.addr)} ← ${h8(w.data)}` }, { pin: 0, t0: r.t0, t1: r.t1, text: `R 0x${piocH2(r.addr)} → ${h8(r.data)}` }],
    checks: [
      piocCheck('Write frame: 42 bits, address, data', `${w.bits.length} bits, 0x${piocH2(w.addr)} ← ${h8(w.data)}`,
        w.bits.length === 42 && w.addr === p.addr && w.data === p.wdata && w.bits[8] === 1),
      piocCheck('Write frame parity is even', w.even ? 'even' : 'odd', w.even),
      piocCheck('Host reads the target data', h8(got), got === p.rdata),
      piocCheck('No parity error', perr ? 'flagged' : 'clear', !perr),
    ],
  };
}

function i2cInit(p, addr) {
  return [...PIOC_BOOT, { write: 'DATA_REG0', value: p.psc }, { write: 'DATA_REG1', value: 0xFF - p.arr },
    { write: 'DATA_REG2', value: 0 }, { write: 'DATA_REG3', value: addr }];
}
const i2cMarks = bus => bus.map(b => ({ pin: 1, t0: b.t0, t1: b.t1, text: b.byte === undefined ? b.text : `0x${piocH2(b.byte)} ${b.ack ? 'ACK' : 'NACK'}` }));

function i2cMaster(e, p, x) {
  e.pull = [1, 1];
  const n = p.wdata.length, m = p.rdata.length, bitc = 2 * (p.arr + 1) * [1024, 256, 64, 16, 8, 4, 2, 1][p.psc];
  const go = (rw, data, len) => [{ write: 'DATA_REG3', value: p.addr << 1 | rw },
    ...data.map((v, i) => ({ write: PIOC_SFR.DATA_REG8 + i, value: v })), { write: 'DATA_REG4', value: len, size: 2 },
    { write: 'DATA_REG6', value: 0x01 }, { write: 'CTRL_WR', value: 0x33 }, { delay: (len + 3) * 9 * bitc + 2000 }];
  const got = [];
  // Like the example's ISR: only a read hands data to the host.
  e.board = piocBoth(piocI2cTarget(p.addr, p.rdata), piocIsr(e => {
    if (e.sfr[PIOC_SFR.DATA_REG3] & 1) got.push(...Array.from({ length: m }, (_, i) => e.sfr[PIOC_SFR.DATA_REG8 + i]));
  }));
  piocRunScript(e, [...i2cInit(p, p.addr << 1), ...(n ? go(0, p.wdata, n) : []), ...(m ? go(1, [], m) : [])]);
  const bus = piocI2cBus(e.trace[0], e.trace[1]), bytes = bus.filter(b => b.byte !== undefined);
  const scl = bytes.map(b => x.hz * 8 / (b.t1 - b.t0)), khz = scl.length ? Math.max(...scl) / 1e3 : NaN;
  const wrote = bytes.slice(1, 1 + n);
  return {
    pins: ['IO0 · SCL', 'IO1 · SDA'],
    host: [n ? `PIOC_IIC_SEND(${n} bytes)` : '', m ? `PIOC_IIC_Receive(${m}): ${piocHexList(got)}` : ''].filter(Boolean),
    marks: i2cMarks(bus),
    checks: [
      piocCheck('SCL ≤ 400 kHz (Fast-mode)', Number.isFinite(khz) ? `${khz.toFixed(1)} kHz` : '—', khz <= 400),
      piocCheck('Target ACKs address and data', bus.map(b => b.text).join(' '), n === 0 || (wrote.length === n && bytes[0].ack && wrote.every(b => b.ack))),
      piocCheck('Target gets the data', piocHexList(wrote.map(b => b.byte)), piocSame(wrote.map(b => b.byte), p.wdata)),
      piocCheck('Host reads the target data', piocHexList(got), piocSame(got, p.rdata)),
    ],
  };
}

function i2cSlave(e, p, x) {
  e.pull = [1, 1];
  piocRunScript(e, [...i2cInit(p, p.addr << 1), ...p.tx.map((v, i) => ({ write: PIOC_SFR.DATA_REG24 + i, value: v })),
    { write: 'DATA_REG6', value: 0 }, { write: 'CTRL_WR', value: 0x33 }, { delay: 1000 }]);
  const segs = piocI2cMaster(x.us(p.half), [[p.addr << 1, p.wdata, 0], [p.addr << 1 | 1, [], p.tx.length]]);
  const irq = [];
  e.board = piocBoth(piocPlay(e.t + 100, segs), piocIsr(e => {
    const r6 = e.sfr[PIOC_SFR.DATA_REG6];
    irq.push(r6 & 4 ? `IRQ: ${e.sfr[PIOC_SFR.DATA_REG3] & 1 ? 'received' : 'sent'} ${8 - e.sfr[PIOC_SFR.DATA_REG7]} bytes, STOP` : 'IRQ: refill the transmit buffer');
    // On STOP the example re-arms with PIOC_IIC_SLAVE.
    if (r6 & 4) { e.sfr[PIOC_SFR.DATA_REG6] = r6 & ~4; e.hostWrite(PIOC_SFR.CTRL_WR, 0x33); }
  }));
  e.run(piocSpan(segs) + 2000);
  const bus = piocI2cBus(e.trace[0], e.trace[1]), bytes = bus.filter(b => b.byte !== undefined);
  const rx = Array.from({ length: p.wdata.length }, (_, i) => e.sfr[PIOC_SFR.DATA_REG8 + i]);
  const read = bytes.slice(-p.tx.length).map(b => b.byte);
  return {
    pins: ['IO0 · SCL', 'IO1 · SDA'],
    host: irq,
    marks: i2cMarks(bus),
    checks: [
      piocCheck('Slave ACKs its address', bus.map(b => b.text).join(' '), bytes.length && bytes[0].ack && bytes[1 + p.wdata.length]?.ack),
      piocCheck('Host gets the written bytes', piocHexList(rx), piocSame(rx, p.wdata)),
      piocCheck('Master reads the slave data', piocHexList(read), piocSame(read, p.tx)),
    ],
  };
}

const PIOC_UART_WORDS = [
  { key: 'tx', label: 'TX timing DATA_REG0_3 (blank: table)', kind: 'hex', bits: 32, value: '', blank: true },
  { key: 'rx', label: 'RX timing DATA_REG4_7 (blank: table)', kind: 'hex', bits: 32, value: '', blank: true }];
const PIOC_SCL = [{ key: 'scl', label: 'SCL target, kHz', kind: 'int', min: 1, max: 1000, value: 400 }];

/**
 * The benches. params: key, label, kind ('bytes' up to max, 'hex' of `bits`, 'int' in
 * min..max, 'choice' of [value, label]) and the example's own value as the default;
 * `blank` lets a field stay empty (null). fit(p, t, hz, bench) -> { set: params, rows: [name, example, fitted] }
 * recomputes the host constants for `hz` from the targets t (same format as params).
 * PIOC_BENCH is the set at 100 MHz; piocBenches() is the set of the open part.
 */
export const PIOC_BENCH = [
  { id: 'rgb1w', name: 'PIOC_1_Wire: RGB1W → WS2812 LEDs', bin: PIOC_EX + 'PIOC_1_Wire/Common/Asm/RGB1W.BIN', run: rgb1w, params: [
    { key: 'mode', label: 'Command', kind: 'choice', choices: [['ram', 'RGB1W_SendRAM (long data)'], ['sfr', 'RGB1W_SendSFR (≤ 32 bytes)']], value: 'ram' },
    { key: 'data', label: 'GRB bytes', kind: 'bytes', max: 3072, value: 'FF 00 00 00 FF 00 00 00 FF' },
    { key: 'cycle', label: 'RAM bit cycle (RGB1W_CYC_100M)', kind: 'int', min: 8, max: 124, value: 117 }],
    fit: rgb1wFit, targets: [{ key: 'bit', label: 'Bit period, ns', kind: 'int', min: 100, max: 100000, value: 1250 }] },
  { id: 'uart-tx', name: 'PIOC_UART: transmit on IO1', bin: PIOC_EX + 'PIOC_UART/Common/Asm/PIOC_UART.BIN', run: uartTx, params: [
    { key: 'baud', label: 'Baud rate', kind: 'choice', choices: PIOC_BAUDS, value: 115200 },
    { key: 'data', label: 'Bytes', kind: 'bytes', max: 16, value: '55 0A' }, ...PIOC_UART_WORDS], fit: uartFit, targets: [] },
  { id: 'uart-rx', name: 'PIOC_UART: receive on IO0', bin: PIOC_EX + 'PIOC_UART/Common/Asm/PIOC_UART.BIN', run: uartRx, params: [
    { key: 'baud', label: 'Baud rate', kind: 'choice', choices: PIOC_BAUDS, value: 115200 },
    { key: 'data', label: 'Bytes sent by the peer', kind: 'bytes', max: 32, value: '55 A3 00 FF' }, ...PIOC_UART_WORDS], fit: uartFit, targets: [] },
  { id: 'nec', name: 'PIOC_NEC: IR remote on IO0', bin: PIOC_EX + 'PIOC_NEC/Common/Asm/PIOC_NEC.BIN', run: nec, params: [
    { key: 'addr', label: 'Address', kind: 'hex', bits: 8, value: '00' },
    { key: 'cmd', label: 'Command', kind: 'hex', bits: 8, value: '45' },
    { key: 'repeats', label: 'Repeat frames', kind: 'int', min: 0, max: 3, value: 1 }] },
  { id: 'sdi', name: 'PIOC_Single_Wire: write and read', bin: PIOC_EX + 'PIOC_Single_Wire/Common/Asm/PIOC_Single_Wire.BIN', run: sdi, params: [
    { key: 'addr', label: 'Address (7-bit)', kind: 'hex', bits: 7, value: '7E' },
    { key: 'wdata', label: 'Write data', kind: 'hex', bits: 32, value: '5AA50400' },
    { key: 'rdata', label: 'Target reply to a read', kind: 'hex', bits: 32, value: '12345678' }] },
  { id: 'i2c-master', name: 'PIOC_IIC: master write and read', bin: PIOC_EX + 'PIOC_IIC/Common/Asm/PIOC_IIC.BIN', run: i2cMaster, params: [
    { key: 'arr', label: 'arr (PIOC_IIC_INIT)', kind: 'int', min: 1, max: 255, value: 119 },
    { key: 'psc', label: 'psc', kind: 'choice', choices: PIOC_PSC, value: 7 },
    { key: 'addr', label: 'Target address (7-bit)', kind: 'hex', bits: 7, value: '50' },
    { key: 'wdata', label: 'Bytes to write', kind: 'bytes', max: 16, value: '11 22 33' },
    { key: 'rdata', label: 'Target answers a read with', kind: 'bytes', max: 8, value: 'C3 3C 5A' }], fit: i2cFit, targets: PIOC_SCL },
  { id: 'i2c-slave', name: 'PIOC_IIC: slave', bin: PIOC_EX + 'PIOC_IIC/Common/Asm/PIOC_IIC.BIN', run: i2cSlave, params: [
    { key: 'arr', label: 'arr (PIOC_IIC_INIT)', kind: 'int', min: 1, max: 255, value: 119 },
    { key: 'psc', label: 'psc', kind: 'choice', choices: PIOC_PSC, value: 7 },
    { key: 'addr', label: 'Own address (7-bit)', kind: 'hex', bits: 7, value: '50' },
    { key: 'tx', label: 'Bytes to send', kind: 'bytes', max: 8, value: 'C3 3C 5A' },
    { key: 'wdata', label: 'Master writes', kind: 'bytes', max: 8, value: '11 22 33' },
    { key: 'half', label: 'Master half bit, µs', kind: 'int', min: 2, max: 50, value: 3 }], fit: i2cFit, targets: PIOC_SCL },
].map(b => ({ ...b, mhz: 100, baud: PIOC_UART_BAUD }));

// The examples' UART tables by the HCLK they are timed for.
const PIOC_UART_BAUDS = { 100: PIOC_UART_BAUD, 48: PIOC_UART_BAUD_48 };
const piocSets = new WeakMap();

/** The .ASM a bench assembles: the example's source beside its shipped .BIN. */
export const piocSourcePath = b => b.bin.replace(/BIN$/, 'ASM');

/** The examples' .ASM files by repository path: build.py inlines them, Node reads them from data/. */
export const PIOC_FILES = {};
/** A file of PIOC_FILES; names compare case-blind, as INCLUDE does. */
export function piocFile(path) {
  const k = Object.keys(PIOC_FILES).find(x => x.toUpperCase() === path.toUpperCase());
  return k === undefined ? null : PIOC_FILES[k];
}
const piocProgs = {};

/** A bench's program: the edited source in the project, else the shipped one. Throws the first error. */
export function piocProgram(b) {
  const path = piocSourcePath(b), text = S.pioc.src[path] ?? piocFile(path);
  if (text == null) throw new Error(`${path} is not in this build`);
  if (piocProgs[path]?.text !== text) piocProgs[path] = { text, ...piocAssemble(text, n => piocFile(path.replace(/[^/]+$/, n))) };
  const e = piocProgs[path].errors[0];
  if (e) throw new Error(`${e.file || path.split('/').pop()} line ${e.line}: ${e.msg}`);
  return piocProgs[path];
}

// The host constants an example's driver takes, which Fit recomputes for the PIOC clock.
const PIOC_HOST = [['cycle', 'RGB1W_SendRAM bit cycle: a bit lasts cycle + 1 PIOC clocks'],
  ['tx', 'PIOC_UART_INIT DATA_REG0_3 (TX timing)'], ['rx', 'PIOC_UART_INIT DATA_REG4_7 (RX timing)'],
  ['arr', 'PIOC_IIC_INIT arr'], ['psc', 'PIOC_IIC_INIT psc (TIMER_CTRL prescaler)']];

/**
 * What the generated code loads into PIOC: the PIOC tab's example while S.pioc.gen is on
 * (setPiocGenerate()); null otherwise. Throws on a bad input or source.
 * Returns { bench, path, words, consts: [[key, value, note]] }.
 */
export function piocGenerated() {
  const p = S.pioc;
  if (!p.gen) return null;
  const b = piocExamples().find(x => x.id === p.bench) || piocExamples()[0];
  const v = piocBenchParams(b, p.raw[b.id]);
  const table = { tx: 0, rx: 1 };
  const consts = PIOC_HOST.filter(([k]) => k in v)
    .map(([k, note]) => [k, v[k] ?? b.baud[v.baud][table[k]], note]);
  return { bench: b, path: piocSourcePath(b), words: piocProgram(b).words, consts };
}

/**
 * The open part's benches, or null when its MCU file lists no PIOC examples. The file's
 * `PIOC.examples` gives the HCLK they are timed for and what its copies change.
 */
export function piocBenches() {
  const x = M.peripherals.PIOC?.examples;
  if (!x) return null;
  if (!piocSets.has(x)) {
    const baud = PIOC_UART_BAUDS[x.mhz];
    if (!baud) throw new Error(`PIOC examples at ${x.mhz} MHz: no UART table for that clock`);
    const over = { ...x.params, baud: { choices: piocBauds(baud) } };
    piocSets.set(x, PIOC_BENCH.map(b => ({ ...b, mhz: x.mhz, baud, bin: x.bins?.[b.id] ?? b.bin,
      params: b.params.map(d => ({ ...d, ...over[d.key] })) })));
  }
  return piocSets.get(x);
}
/** Why generated code cannot load a PIOC program on the open part, or undefined. */
export const piocNoGenerate = () => M.peripherals.PIOC?.examples?.no_generate;

// The examples, and so their state in a project, exist on those parts only.
function piocExamples() {
  const l = piocBenches();
  if (!l) throw new Error(`${M.mcu.name} has no PIOC examples`);
  return l;
}

/** Keep an edited example source in the project (null brings the shipped one back). */
export function setPiocSource(path, text) {
  if (!piocExamples().some(b => piocSourcePath(b) === path)) throw new Error(`${path} is not a PIOC example source`);
  if (text !== null && typeof text !== 'string') throw new Error(`${path}: the source is not text`);
  if ((S.pioc.src[path] ?? null) === text) return;
  record(text === null ? 'Restore PIOC source' : 'Edit PIOC source');
  if (text === null) delete S.pioc.src[path]; else S.pioc.src[path] = text;
  S.pioc.gen = !piocNoGenerate();
}

/** The example the PIOC tab runs. A view choice, so not an undo step, but it is saved. */
export function setPiocBench(id) {
  if (!piocExamples().some(b => b.id === id)) throw new Error(`"${id}" is not a PIOC example`);
  S.pioc.bench = id;
  S.pioc.gen = !piocNoGenerate();
}

/**
 * Whether the generated code loads the tab's program. Choosing an example, editing its
 * source or setting an input turns it on; turning it off keeps all of them.
 */
export function setPiocGenerate(on) {
  piocExamples();
  if (typeof on !== 'boolean') throw new Error('generate: not true or false');
  if (on && piocNoGenerate()) throw new Error(piocNoGenerate());
  if (S.pioc.gen === on) return;
  record(on ? 'Generate PIOC program' : 'Do not generate PIOC program');
  S.pioc.gen = on;
}

/**
 * What the user typed into an example's inputs, as typed (piocBenchParams() reads it);
 * undefined clears a key back to the example's value. A key the example lacks is refused.
 */
export function setPiocParams(id, patch) {
  const b = piocExamples().find(x => x.id === id);
  if (!b) throw new Error(`"${id}" is not a PIOC example`);
  const keys = [...b.params, ...(b.targets || [])].map(d => d.key);
  for (const [k, v] of Object.entries(patch)) {
    if (!keys.includes(k)) throw new Error(`${b.name} has no input "${k}"`);
    if (v !== undefined && typeof v !== 'string' && typeof v !== 'number') throw new Error(`${b.name} ${k}: not a value`);
  }
  record('PIOC example inputs');
  const raw = S.pioc.raw[id] ??= {};
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete raw[k]; else raw[k] = v;
  if (!Object.keys(raw).length) delete S.pioc.raw[id];
  S.pioc.gen = !piocNoGenerate();
}

/** A bench's parameters from what the user typed (strings or values); throws on bad input. */
export function piocBenchParams(bench, raw = {}) {
  const out = {};
  for (const d of bench.params) {
    const v = String(raw[d.key] ?? d.value).trim();
    if (d.blank && !v) { out[d.key] = null; continue; }
    if (d.kind === 'bytes') {
      const b = v.split(/[\s,]+/).filter(Boolean).map(s => /^(0x)?[0-9a-f]{1,2}$/i.test(s) ? parseInt(s.replace(/^0x/i, ''), 16) : NaN);
      if (b.some(Number.isNaN)) throw new Error(`${d.label}: hex bytes separated by spaces, e.g. "55 0A"`);
      if (!b.length || b.length > d.max) throw new Error(`${d.label}: 1 to ${d.max} bytes`);
      out[d.key] = b;
    } else if (d.kind === 'hex') {
      const n = /^(0x)?[0-9a-f]+$/i.test(v) ? parseInt(v.replace(/^0x/i, ''), 16) : NaN;
      if (!(n >= 0 && n < 2 ** d.bits)) throw new Error(`${d.label}: hex, ${d.bits} bits`);
      out[d.key] = n;
    } else if (d.kind === 'int') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < d.min || n > d.max) throw new Error(`${d.label}: a whole number ${d.min} to ${d.max}`);
      out[d.key] = n;
    } else {
      const c = d.choices.find(([k]) => String(k) === v);
      if (!c) throw new Error(`${d.label}: unknown choice ${v}`);
      out[d.key] = c[0];
    }
  }
  return out;
}

/**
 * Run a bench at a PIOC clock of `hz` on the example's code `words`. Returns the pin
 * traces, decoded marks { pin, t0, t1, text }, checks { name, got, ok }, what the host
 * saw, and `end` (last clock). With `stopAt` the run halts at that clock instead and
 * returns { emu, stopped } with emu.ipc the instruction that was executing.
 * A run that hangs (e.g. a timeout at a far-off clock) returns `error` and the traces so far.
 */
export function piocBenchRun(bench, words, raw, hz, stopAt) {
  const p = piocBenchParams(bench, raw);
  const e = new PiocEmu(words);
  if (stopAt !== undefined) {
    const step = e.step.bind(e);
    e.cap = stopAt;
    e.step = end => { const pc = e.pc; step(end); if (e.t >= stopAt) { e.ipc = pc; throw PIOC_STOP; } };
  }
  try {
    const r = bench.run(e, p, { hz, bench, us: v => Math.max(1, Math.round(v * hz / 1e6)) });
    if (stopAt !== undefined) e.ipc = e.pc;
    return { ...r, emu: e, hz, end: e.t, stopped: stopAt !== undefined };
  } catch (err) {
    if (err === PIOC_STOP) return { emu: e, hz, end: e.t, stopped: true };
    if (!/^PIOC/.test(err.message)) throw err;
    return { emu: e, hz, end: e.t, error: err.message, pins: ['IO0', 'IO1'], marks: [], host: [], checks: [piocCheck('Run completes', err.message, false)] };
  }
}
