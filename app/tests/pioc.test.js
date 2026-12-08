// The PIOC emulator against what WCH ships: every example .BIN must decode the way
// WASM53B listed it, and the examples' own timing comments (RGB1W: 117-clock bit,
// 29/88-clock highs; UART: 115200 baud at 100 MHz) must come out of the emulator.
import fs from 'node:fs';
import path from 'node:path';
import { test, assert, ROOT } from './_harness.js';
import { piocDisasm, piocLoadBin, PiocEmu, piocRunScript, PIOC_SFR } from '../engine/pioc.js';

const EXAMPLES = ['data/sources/H417/Evt/EXAM/PIOC', 'data/sources/X035/Evt/EXAM/PIOC'];
const H417 = 'data/sources/H417/Evt/EXAM/PIOC/';
const bin = rel => piocLoadBin(fs.readFileSync(path.join(ROOT, rel)));
// The host's start-up from the examples' hardware.c: reset, hand IO0/IO1 over, clock on.
const BOOT = [{ write: 'SYS_CFG', value: 0x0E }, { write: 'SYS_CFG', value: 0x0C }, { write: 'SYS_CFG', value: 0x0D }, { delay: 100 }];

function listings() {
  const out = [];
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e =>
    e.isDirectory() ? walk(path.join(d, e.name)) : /\.LST$/i.test(e.name) && out.push(path.join(d, e.name)));
  EXAMPLES.forEach(d => walk(path.join(ROOT, d)));
  return out;
}

// Each high pulse on a pin: when it rose and how many clocks it stayed high.
const pulses = tr => tr.flatMap(([t, lv], i) => lv && tr[i + 1] ? [{ rise: t, high: tr[i + 1][0] - t }] : []);
const bytesOf = bits => Array.from({ length: bits.length / 8 }, (_, i) =>
  bits.slice(i * 8, i * 8 + 8).reduce((v, b) => (v << 1) | b, 0));

function assertWs2812(trace, want) {
  const p = pulses(trace);
  assert.equal(p.length, want.length * 8, 'one high pulse per bit');
  assert.deepEqual(p.slice(1).map((x, i) => x.rise - p[i].rise), Array(p.length - 1).fill(117),
    'every bit, byte boundaries included, is 117 clocks (1.17 us at 100 MHz)');
  assert.deepEqual([...new Set(p.map(x => x.high))].sort((a, b) => a - b), [29, 88], 'T0H 29 clocks, T1H 88');
  assert.deepEqual(bytesOf(p.map(x => +(x.high > 58))), want, 'MSB first');
}

test('every word of the shipped PIOC examples decodes as WASM53B listed it', () => {
  const files = listings();
  assert.equal(files.length, 10, '5 H417 + 5 X035 examples');
  let n = 0;
  for (const f of files) {
    const words = piocLoadBin(fs.readFileSync(f.replace(/LST$/i, 'BIN')));
    for (const line of fs.readFileSync(f, 'latin1').split(/\r?\n/)) {
      const m = /^L=\d+, P=([0-9A-F]{4}), C=([0-9A-F]{4}) : (.*)$/.exec(line);
      if (!m) continue;
      const mn = m[3].split(';')[0].replace(/^\s*\w+:/, '').trim().split(/\s+/)[0].toUpperCase();
      if (mn === 'DW') continue;
      const at = parseInt(m[1], 16), w = parseInt(m[2], 16);
      assert.equal(words[at], w, `${path.basename(f)} ${m[1]}: .BIN and .LST disagree`);
      assert.equal(piocDisasm(w).split(' ')[0], mn, `${path.basename(f)} ${m[1]} ${m[3].trim()}`);
      n++;
    }
  }
  assert.ok(n > 4000, `checked ${n} instructions`);
});

test('flags, indirect post-increment and cycle counts follow the RISC8B tables', () => {
  const e = new PiocEmu([0,
    0x2821, 0x2F20,           // MOVL 0x21; CMPL 0x20 -> borrow: C=1, Z=0
    0x2820, 0x2F20,           // MOVL 0x20; CMPL 0x20 -> C=0, Z=1
    0x2420, 0x0201, 0x0201,   // MOVIA DATA_REG0; MOV INDIR_PORT2,A twice
    0x340A, 0x300A, 0x600A]); // JZ (not taken); JNZ 0x00A (taken); JMP 0x00A
  e.hostWrite(PIOC_SFR.DATA_REG0, 0x2211, 2);
  e.hostWrite(PIOC_SFR.SYS_CFG, 0x01);
  const cycles = [], flags = [];
  for (let k = 0; k < 10; k++) {
    const t = e.t;
    e.step();
    cycles.push(e.t - t);
    flags.push(e.sfr[PIOC_SFR.STATUS] & 5);
  }
  assert.equal(flags[1], 1, 'CMPL with A > k sets C (borrow) and clears Z');
  assert.equal(flags[3], 4, 'CMPL with A == k clears C and sets Z');
  assert.equal(e.a, 0x22, 'the second MOV INDIR_PORT2,A read DATA_REG1');
  assert.equal(e.sfr[PIOC_SFR.INDIR_ADDR2], 0x22, 'each read advanced INDIR_ADDR2');
  assert.deepEqual(cycles, [1, 1, 1, 1, 1, 1, 1, 1, 2, 2], 'a jump costs 2 clocks only when taken');
  assert.equal(e.pc, 0x00A);
});

test('WAITB rise exits on an edge the board drives and clears the edge record', () => {
  const e = new PiocEmu([0, 0x0013, 0x0013, 0x6003]);   // WAITB rise; WAITB rise; JMP $
  e.hostWrite(PIOC_SFR.SYS_CFG, 0x01);
  e.run(50);
  assert.equal(e.pc, 1, 'no edge yet');
  piocRunScript(e, [{ pin: 0, level: 1 }, { delay: 50 }]);
  assert.equal(e.pc, 2, 'the first WAITB took the edge, the second waits for a new one');
  piocRunScript(e, [{ pin: 0, level: 0 }, { pin: 0, level: 1 }, { delay: 5 }]);
  assert.equal(e.pc, 3);
});

test('RGB1W short command: software-timed WS2812 bits on IO0', () => {
  const e = new PiocEmu(bin(H417 + 'PIOC_1_Wire/Common/Asm/RGB1W.BIN'));
  const [result] = piocRunScript(e, [...BOOT,
    { write: 'DATA_REG0', value: 0x3CA5, size: 2 }, { write: 'CTRL_WR', value: 0x02 },
    { waitInt: 1e6 }, { read: 'CTRL_RD' }]);
  assert.equal(result, 0, 'success code');
  assertWs2812(e.trace[0], [0xA5, 0x3C]);
});

test('RGB1W long command: the same bits from code RAM through the PWM bit codec', () => {
  const e = new PiocEmu(bin(H417 + 'PIOC_1_Wire/Common/Asm/RGB1W.BIN'));
  const [result] = piocRunScript(e, [...BOOT,
    { code: [0x3CA5, 0x0081], at: 0x200 }, { write: 'DATA_REG0', value: 3, size: 2 },
    { write: 'CTRL_WR', value: 0xF4 },    // low 7 bits: BIT_CYCLE 116 -> 117 clocks per bit
    { waitInt: 1e6 }, { read: 'CTRL_RD' }]);
  assert.equal(result, 0, 'success code');
  assertWs2812(e.trace[0], [0xA5, 0x3C, 0x81]);
});

test('UART TX at 115200 8N1 on IO1: 868 clocks per bit at 100 MHz', () => {
  const e = new PiocEmu(bin(H417 + 'PIOC_UART/Common/Asm/PIOC_UART.BIN'));
  e.pull = [1, 1];                       // idle-high lines
  piocRunScript(e, [...BOOT,
    // PIOC_UART_INIT(115200, none, 1 stop, 8 bits) and PIOC_UART_SEND("\x55\x0A")
    { write: 'DATA_REG0', value: 0xA06E2925, size: 4 }, { write: 'DATA_REG4', value: 0x0000CC25, size: 4 },
    { write: 'DATA_REG8', value: 0x0A55, size: 2 }, { write: 'DATA_REG24', value: 2, size: 2 },
    { write: 'DATA_REG7', value: 0x01 }, { write: 'CTRL_WR', value: 0x33 }, { delay: 25000 }]);
  const tr = e.trace[1].filter(([t]) => t > 100);
  assert.ok(tr.slice(1).every(([t], i) => (t - tr[i][0]) % 868 === 0), 'every edge on the 868-clock bit grid');
  const start = tr[0][0], at = t => tr.reduce((lv, [c, l]) => c <= t ? l : lv, 1);
  const frame = s => Array.from({ length: 10 }, (_, k) => at(s + 868 * k + 434));
  const byte = f => f.slice(1, 9).reduceRight((v, b) => (v << 1) | b, 0);
  for (const [k, want] of [[0, 0x55], [1, 0x0A]]) {
    const f = frame(start + 868 * 10 * k);
    assert.deepEqual([f[0], f[9]], [0, 1], `frame ${k}: start and stop bits`);
    assert.equal(byte(f), want, `frame ${k}: LSB-first data`);
  }
});

// --- Device models and stimuli: run through the board hook, once per clock. ---

// Drive IO0/IO1 from a list of [clocks, io0, io1] segments (null = released), then let go.
function play(at, segs) {
  const ev = [];
  for (const [n, a, b] of segs) { ev.push([at, a, b]); at += n; }
  ev.push([at, null, null]);
  let k = 0;
  return e => { while (k < ev.length && e.t >= ev[k][0]) { [e.ext[0], e.ext[1]] = ev[k].slice(1); k++; } };
}
const span = segs => segs.reduce((s, x) => s + x[0], 0);
// The main core's PIOC_IRQHandler: on INT_REQ run `fn`, then clear the request like the examples do.
const isr = fn => e => { if (e.sfr[PIOC_SFR.SYS_CFG] & 0x80) { fn(e); e.hostWrite(PIOC_SFR.CTRL_RD, 11); } };
const both = (f, g) => e => { f(e); g(e); };

// I2C bus from the pin traces (SCL IO0, SDA IO1): 'S', 'P', or 'xxa'/'xxn' per byte + ACK/NACK.
function i2cLog(e) {
  const ev = [...e.trace[0].map(([t, l]) => [t, 0, l]), ...e.trace[1].map(([t, l]) => [t, 1, l])]
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  let scl = 1, sda = 1, bits = [];
  for (const [, pin, l] of ev) {
    if (pin === 1 && scl && sda && !l) { out.push('S'); bits = []; }
    else if (pin === 1 && scl && !sda && l) out.push('P');
    else if (pin === 0 && !scl && l && (bits.push(sda), bits.length === 9)) {
      out.push(bytesOf(bits.slice(0, 8))[0].toString(16).padStart(2, '0') + (bits[8] ? 'n' : 'a'));
      bits = [];
    }
    if (pin) sda = l; else scl = l;
  }
  return out.join(' ');
}

// A 7-bit I2C target on the bus: ACKs its address and written bytes, answers reads from `tx`.
function i2cTarget(addr, tx) {
  let ps = 1, pd = 1, k = 0, sh = 0, mode = null, drive = null, cur = 0, acked = true;
  return e => {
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
}

test('UART RX at 115200 8N1 on IO0: one interrupt per byte, byte in DATA_REG31, no error', () => {
  const e = new PiocEmu(bin(H417 + 'PIOC_UART/Common/Asm/PIOC_UART.BIN'));
  e.pull = [1, 1];
  piocRunScript(e, [...BOOT, { write: 'DATA_REG0', value: 0xA06E2925, size: 4 },
    { write: 'DATA_REG4', value: 0x0000CC25, size: 4 }, { write: 'CTRL_WR', value: 0x33 }, { delay: 1000 }]);
  const want = [0x55, 0xA3, 0x00, 0xFF];
  // 100 MHz / 115200 is 868.06 clocks: the sender's bit grid drifts against the receiver's 868.
  const segs = want.flatMap(b => [0, ...Array.from({ length: 8 }, (_, i) => (b >> i) & 1), 1])
    .map((lv, i) => [Math.round(100e6 / 115200 * (i + 1)) - Math.round(100e6 / 115200 * i), lv, null]);
  const got = [];
  e.board = both(play(e.t + 500, segs), isr(e => got.push(
    [e.hostRead(PIOC_SFR.DATA_REG31), e.hostRead(PIOC_SFR.DATA_REG30)])));
  e.run(span(segs) + 3000);
  assert.deepEqual(got, want.map(b => [b, 0]), '[byte, status] per frame');
});

test('NEC on IO0: a full frame ends with code 0x80 and the data, a repeat frame with 0x40', () => {
  const e = new PiocEmu(bin(H417 + 'PIOC_NEC/Common/Asm/PIOC_NEC.BIN'));
  e.pull = [1, 1];
  piocRunScript(e, [...BOOT, { write: 'DATA_REG0', value: 0 }, { write: 'CTRL_WR', value: 0x33 }, { delay: 1000 }]);
  const us = 100, frame = [0x00, 0xFF, 0x45, 0xBA];   // address, ~address, command, ~command
  const segs = [[9000 * us, 0], [4500 * us, 1],
    ...frame.flatMap(b => Array.from({ length: 8 }, (_, i) => (b >> i) & 1))
      .flatMap(b => [[560 * us, 0], [(b ? 1690 : 560) * us, 1]]),
    [560 * us, 0], [10000 * us, 1], [9000 * us, 0], [2250 * us, 1], [560 * us, 0], [1000 * us, 1]]
    .map(([n, lv]) => [n, lv, null]);
  const got = [];
  e.board = both(play(e.t + 1000, segs), isr(e => got.push(
    [e.hostRead(PIOC_SFR.CTRL_RD), e.sfr[PIOC_SFR.DATA_REG8] | e.sfr[PIOC_SFR.DATA_REG8 + 1] << 8 |
      e.sfr[PIOC_SFR.DATA_REG8 + 2] << 16 | e.sfr[PIOC_SFR.DATA_REG8 + 3] << 24])));
  e.run(span(segs) + 2000);
  // The first byte on air lands in DATA_REG11, each byte's first bit as its MSB (RCL).
  const want = frame.reduce((v, b) => v << 8 | bytesOf(Array.from({ length: 8 }, (_, i) => (b >> i) & 1))[0], 0) >>> 0;
  assert.deepEqual(got.map(([c, d]) => [c, d >>> 0]), [[0x80, want], [0x40, want]]);
});

test('Single-Wire (SDI) write and read on IO0: address, R/W, 32 data bits, even parity', () => {
  const e = new PiocEmu(bin(H417 + 'PIOC_Single_Wire/Common/Asm/PIOC_Single_Wire.BIN'));
  e.pull = [1, 1];
  piocRunScript(e, [{ write: 'SYS_CFG', value: 0x06 }, { write: 'SYS_CFG', value: 0x04 }, { write: 'SYS_CFG', value: 0x05 },
    { write: 'DATA_REG0', value: 1 }, { delay: 300000 }]);   // MCU_START drives the RES pulse first
  const lows = from => {
    const tr = e.trace[0].filter(([t]) => t >= from);
    return tr.flatMap(([t, l], i) => !l && tr[i + 1] ? [tr[i + 1][0] - t] : []);
  };
  const pop = v => v.toString(2).replace(/0/g, '').length;
  const word = r => (e.sfr[r] | e.sfr[r + 1] << 8 | e.sfr[r + 2] << 16 | e.sfr[r + 3] << 24) >>> 0;

  let t0 = e.t;
  piocRunScript(e, [{ write: 'DATA_REG3', value: 0x7E }, { write: 'DATA_REG4', value: 0x5AA50400, size: 4 },
    { write: 'DATA_REG0', value: 0x0D }, { write: 'CTRL_WR', value: 0x33 }]);
  e.runUntil(e => e.sfr[PIOC_SFR.DATA_REG0] & 0x20, 1e6);
  const w = lows(t0);
  assert.deepEqual([...new Set(w)].sort((a, b) => a - b), [29, 92], 'short low = 1, long low = 0');
  const bits = w.map(n => +(n < 60));
  assert.equal(bits.length, 42, 'start, 7 address bits, W, 32 data bits, parity');
  assert.deepEqual([bits[0], bytesOf([0, ...bits.slice(1, 8)])[0], bits[8]], [1, 0x7E, 1]);
  assert.equal(bytesOf(bits.slice(9, 41)).reduce((v, b) => v * 256 + b, 0), 0x5AA50400, 'data MSB first');
  assert.equal(pop(parseInt(bits.join(''), 2)) % 2, 0, 'parity makes the frame even');

  // Read: the target stretches the master's short low to answer 0, with its own parity bit.
  for (const flip of [0, 1]) {
    const addr = 0x11, data = 0x12345678;
    const reply = [...Array.from({ length: 32 }, (_, i) => (data >>> (31 - i)) & 1), (1 + pop(addr) + pop(data) + flip) & 1];
    let prev = 1, falls = 0, holdTo = 0;
    e.board = e => {
      if (prev && !e.level[0] && reply[falls++ - 9] === 0) holdTo = e.t + 80;
      prev = e.level[0];
      e.ext[0] = e.t < holdTo ? 0 : null;
    };
    t0 = e.t;
    piocRunScript(e, [{ write: 'DATA_REG3', value: addr }, { write: 'DATA_REG0', value: 0x05 }, { write: 'CTRL_WR', value: 0x33 }]);
    e.runUntil(e => e.sfr[PIOC_SFR.DATA_REG0] & 0x20, 1e6);
    e.board = null;
    // STOP drives DIR0 while BIT1 left OUT0 low: a read frame ends with the line held low.
    assert.equal(falls, 9 + 33 + 1, 'written bits, read slots, STOP');
    assert.equal(word(PIOC_SFR.DATA_REG4), data, 'read data');
    assert.equal(e.sfr[PIOC_SFR.DATA_REG0] & 0x10, flip ? 0x10 : 0, flip ? 'bad parity flagged' : 'parity OK');
  }
});

test('I2C master at 417 kHz: write and read against a target, ACK checked on IO1', () => {
  const e = new PiocEmu(bin(H417 + 'PIOC_IIC/Common/Asm/PIOC_IIC.BIN'));
  e.pull = [1, 1];
  e.board = i2cTarget(0x50, [0xC3, 0x3C, 0x5A]);
  // PIOC_IIC_INIT(120-1, PIOC_TIM_PSC2, ...) then PIOC_IIC_SEND / PIOC_IIC_Receive of 3 bytes.
  const run = (rw, data) => [{ write: 'DATA_REG0', value: 0x07 }, { write: 'DATA_REG1', value: 0xFF - 119 },
    { write: 'DATA_REG2', value: 0 }, { write: 'DATA_REG3', value: 0x50 << 1 | rw },
    ...data.map((v, i) => ({ write: PIOC_SFR.DATA_REG8 + i, value: v })), { write: 'DATA_REG4', value: 3, size: 2 },
    { write: 'DATA_REG6', value: 0x01 }, { write: 'CTRL_WR', value: 0x33 }, { delay: 30000 }];
  piocRunScript(e, [...BOOT, ...run(0, [0x11, 0x22, 0x33])]);
  assert.match(i2cLog(e), /S a0a 11a 22a 33a P$/);
  const rise = e.trace[0].filter(([, l]) => l).map(([t]) => t).slice(-27);
  assert.deepEqual([...new Set(rise.slice(1).map((t, i) => t - rise[i]))], [240], 'SCL 100 MHz / 2 / 120');

  const got = [];
  e.trace = [[], []];
  e.board = both(i2cTarget(0x50, [0xC3, 0x3C, 0x5A]), isr(e => got.push([0, 1, 2].map(i => e.sfr[PIOC_SFR.DATA_REG8 + i]))));
  piocRunScript(e, run(1, []));
  assert.equal(i2cLog(e), 'S a1a c3a 3ca 5an P', 'the master NACKs the last byte');
  assert.deepEqual(got, [[0xC3, 0x3C, 0x5A]]);
});

test('I2C slave: receive, transmit and ignore a foreign address, with the examples\' interrupts', () => {
  const e = new PiocEmu(bin(H417 + 'PIOC_IIC/Common/Asm/PIOC_IIC.BIN'));
  e.pull = [1, 1];
  // PIOC_IIC_INIT(..., address 0x50 << 1), then PIOC_IIC_SLAVE with 3 bytes to send.
  piocRunScript(e, [...BOOT, { write: 'DATA_REG0', value: 0x07 }, { write: 'DATA_REG1', value: 0xFF - 119 },
    { write: 'DATA_REG2', value: 0 }, { write: 'DATA_REG3', value: 0x50 << 1 },
    ...[0xC3, 0x3C, 0x5A].map((v, i) => ({ write: PIOC_SFR.DATA_REG24 + i, value: v })),
    { write: 'DATA_REG6', value: 0 }, { write: 'CTRL_WR', value: 0x33 }, { delay: 1000 }]);
  // A 100 kHz-ish master as a fixed waveform: it releases SDA for ACK and read slots.
  const H = 300, bit = b => [[H, 0, b ? null : 0], [H, null, b ? null : 0], [1, 0, b ? null : 0]];
  const byte = v => Array.from({ length: 8 }, (_, i) => bit((v >> (7 - i)) & 1)).flat();
  const xfer = (addrRw, data, readN) => [[H, null, null], [H, null, 0], [H, 0, 0], ...byte(addrRw), ...bit(1),
    ...data.flatMap(v => [...byte(v), ...bit(1)]),
    ...Array.from({ length: readN }, (_, i) => [...byte(0xFF), ...bit(i === readN - 1)]).flat(),
    [H, 0, 0], [H, null, 0], [H, null, null], [3000, null, null]];
  const segs = [...xfer(0xA0, [0x11, 0x22, 0x33], 0), ...xfer(0xA1, [], 3), ...xfer(0xA2, [0x44], 0)];
  const irq = [];
  e.trace = [[], []];
  e.board = both(play(e.t + 100, segs), isr(e => {
    const r6 = e.sfr[PIOC_SFR.DATA_REG6];
    irq.push([e.sfr[PIOC_SFR.DATA_REG3] & 1, r6 & 4 ? 8 - e.sfr[PIOC_SFR.DATA_REG7] : null]);
    // On STOP the example re-arms with PIOC_IIC_SLAVE.
    if (r6 & 4) { e.sfr[PIOC_SFR.DATA_REG6] = r6 & ~4; e.hostWrite(PIOC_SFR.CTRL_WR, 0x33); }
  }));
  e.run(span(segs) + 2000);
  assert.equal(i2cLog(e), 'S a0a 11a 22a 33a P S a1a c3a 3ca 5an P S a2n 44n P');
  assert.deepEqual([0, 1, 2].map(i => e.sfr[PIOC_SFR.DATA_REG8 + i]), [0x11, 0x22, 0x33], 'received bytes');
  // [DATA_REG3 bit0 (1: host collects received data), bytes done at STOP]
  assert.deepEqual(irq, [[1, 3], [0, null], [0, 3]], 'RX done; TX refill request; TX done');
});
