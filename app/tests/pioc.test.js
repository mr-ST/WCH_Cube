// The PIOC emulator against what WCH ships: every example .BIN must decode the way
// WASM53B listed it, and the examples' own timing comments (RGB1W: 117-clock bit,
// 29/88-clock highs; UART: 115200 baud at 100 MHz) must come out of the emulator.
import fs from 'node:fs';
import path from 'node:path';
import { test, assert, ROOT, fresh } from './_harness.js';
import { piocDisasm, piocAssemble, piocLoadBin, PiocEmu, piocRunScript, PIOC_SFR } from '../engine/pioc.js';
import { PIOC_BENCH, piocBenchRun, piocBenchParams, piocPlay as play, piocSpan as span, piocIsr as isr, piocBoth as both,
  piocI2cTarget as i2cTarget, piocI2cBus, piocI2cMaster, piocSdiTarget } from '../engine/piocbench.js';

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

test('every shipped PIOC .ASM assembles to its .BIN word for word', () => {
  for (const f of listings()) {
    const dir = path.dirname(f);
    const read = n => { const x = fs.readdirSync(dir).find(e => e.toUpperCase() === n.toUpperCase()); return x && fs.readFileSync(path.join(dir, x), 'latin1'); };
    const r = piocAssemble(read(path.basename(f).replace(/LST$/i, 'ASM')), read);
    assert.deepEqual(r.errors, [], path.basename(f));
    assert.deepEqual([...r.words], [...piocLoadBin(fs.readFileSync(f.replace(/LST$/i, 'BIN')))], path.basename(f));
  }
});

test('assembler errors name the line and keep later addresses in place', () => {
  const r = piocAssemble('X EQU 3\nTOP: NOP\n  FOO 1\n  BS X,9\n  JMP NOWHERE\nTOP: NOP\n  INC X,Q\n  INCLUDE NONE.ASM\nEND_: JMP END_');
  assert.deepEqual(r.errors.map(e => [e.line, e.msg]), [[3, 'unknown mnemonic FOO'], [4, '9 is out of range 0..7'],
    [5, 'undefined symbol NOWHERE'], [6, 'TOP is already defined'], [7, 'destination must be A or F, got Q'], [8, 'cannot include NONE.ASM']]);
  assert.equal(r.words[6], 0x6006, 'END_ sits at word 6 although four lines before it failed');
  assert.deepEqual(piocAssemble('inc 0x20,a\nmov 0x20\nmovl -1\ndw 0b101').words, Uint16Array.of(0x0420, 0x1220, 0x28FF, 5));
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

// --- Device models and stimuli (app/engine/piocbench.js): run through the board hook, once per clock. ---
const i2cLog = e => piocI2cBus(e.trace[0], e.trace[1]).map(x => x.text).join(' ');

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
    let prev = 1, falls = 0;
    const target = piocSdiTarget(reply, 80);
    e.board = e => { if (prev && !e.level[0]) falls++; prev = e.level[0]; target(e); };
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

test('the generated SDI driver: a write right after Start waits out the reset pulse, a parity error does not stick', () => {
  const R = PIOC_SFR, e = new PiocEmu(bin(H417 + 'PIOC_Single_Wire/Common/Asm/PIOC_Single_Wire.BIN'));
  e.pull = [1, 1];
  const hw = (f, v, size) => e.hostWrite(R[f], v, size);
  const done = e => e.sfr[R.DATA_REG0] & 0x20;
  // WCHCube_PIOC_SDI_Start / _Write / _Read, line for line.
  hw('SYS_CFG', e.sfr[R.SYS_CFG] | 0x02); hw('SYS_CFG', 0x04); hw('SYS_CFG', 0x05); hw('DATA_REG0', 1);
  hw('DATA_REG3', 0x7E); hw('DATA_REG4', 0x5AA50400, 4);
  hw('DATA_REG0', (e.sfr[R.DATA_REG0] & ~0x3C) | 0x0C); hw('CTRL_WR', 0x33);
  e.runUntil(done, 1e6);
  assert.ok(e.t > 200000, 'the frame went out after the ~2 ms RES pulse, not into it');
  const pop = v => v.toString(2).replace(/0/g, '').length;
  const word = r => (e.sfr[r] | e.sfr[r + 1] << 8 | e.sfr[r + 2] << 16 | e.sfr[r + 3] << 24) >>> 0;
  const read = (addr, data, flip) => {
    e.board = piocSdiTarget([...Array.from({ length: 32 }, (_, i) => (data >>> (31 - i)) & 1), (1 + pop(addr) + pop(data) + flip) & 1], 80);
    hw('DATA_REG3', addr);
    hw('DATA_REG0', (e.sfr[R.DATA_REG0] & ~0x3C) | 0x04); hw('CTRL_WR', 0x33);
    e.runUntil(done, 1e6);
    e.board = null;
    return [word(R.DATA_REG4), e.sfr[R.DATA_REG0] & 0x10 ? 1 : 0];
  };
  assert.deepEqual(read(0x11, 0x12345678, 1), [0x12345678, 1], 'a bad parity bit is reported');
  assert.deepEqual(read(0x11, 0xCAFEF00D, 0), [0xCAFEF00D, 0], 'and the next good frame reads clean');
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
  const segs = piocI2cMaster(300, [[0xA0, [0x11, 0x22, 0x33], 0], [0xA1, [], 3], [0xA2, [0x44], 0]]);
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

test('the generated I2C driver\'s handler walks the SFR buffers right past 8 and 16 bytes, both roles', () => {
  const R = PIOC_SFR, s = {}, seq = (n, k) => Array.from({ length: n }, (_, i) => k + i);
  const log = (b, nack) => b.map((v, i) => v.toString(16).padStart(2, '0') + (nack && i === b.length - 1 ? 'n' : 'a')).join(' ');
  const put = (e, at, b) => b.forEach((v, i) => e.hostWrite(at + i, v));
  // piocI2cDriver()'s PIOC_IRQHandler and _Arm, line for line.
  const arm = e => { put(e, R.DATA_REG24, s.slaveTx.slice(0, 8)); Object.assign(s, { tx: s.slaveTx.slice(8), rxLeft: s.slaveRxLen, buf: 1 }); };
  const handler = isr(e => {
    const stop = e.sfr[R.DATA_REG6] & 4, sfr = s.buf === 1 ? R.DATA_REG8 : R.DATA_REG16;
    if (e.sfr[R.DATA_REG3] & 1) {
      const n = Math.min(stop ? 8 - e.sfr[R.DATA_REG7] : 8, s.rxLeft);
      s.rx.push(...seq(n, sfr).map(a => e.sfr[a]));
      s.rxLeft -= n; s.buf = 3 - s.buf;
    } else if (!stop && s.tx.length) { put(e, sfr, s.tx.splice(0, 8)); s.buf = 3 - s.buf; }
    if (stop) { e.sfr[R.DATA_REG6] &= ~4; s.stops.push(s.rx.splice(0)); arm(e); }
  });
  // _Reset: PIOC_IIC_INIT(120-1, PIOC_TIM_PSC2, addr) and the role.
  const start = (rw, master) => [...BOOT, { write: 'DATA_REG0', value: 7 }, { write: 'DATA_REG1', value: 0xFF - 119 },
    { write: 'DATA_REG2', value: 0 }, { write: 'DATA_REG3', value: 0x50 << 1 | rw }, { write: 'DATA_REG6', value: master }];
  const emu = () => { const e = new PiocEmu(bin(H417 + 'PIOC_IIC/Common/Asm/PIOC_IIC.BIN')); e.pull = [1, 1]; return e; };
  const W = seq(30, 0x10), T = seq(20, 0x80);   // two refills each way

  let e = emu();
  Object.assign(s, { buf: 1, tx: W.slice(16), rx: [], rxLeft: 0 });
  e.board = both(i2cTarget(0x50, []), handler);
  piocRunScript(e, [...start(0, 1), ...W.slice(0, 16).map((v, i) => ({ write: R.DATA_REG8 + i, value: v })),
    { write: 'DATA_REG4', value: 30, size: 2 }, { write: 'CTRL_WR', value: 0x33 }, { delay: 90000 }]);
  assert.equal(i2cLog(e), `S a0a ${log(W)} P`, 'master write of 30');

  e = emu();
  Object.assign(s, { buf: 1, tx: [], rx: [], rxLeft: 20 });
  e.board = both(i2cTarget(0x50, T), handler);
  piocRunScript(e, [...start(1, 1), { write: 'DATA_REG4', value: 20, size: 2 }, { write: 'CTRL_WR', value: 0x33 }, { delay: 60000 }]);
  assert.equal(i2cLog(e), `S a1a ${log(T, true)} P`);
  assert.deepEqual([s.rx, s.rxLeft], [T, 0], 'master read of 20, Busy() 0 after');

  e = emu();
  Object.assign(s, { slaveTx: T, slaveRxLen: 16, rx: [], stops: [] });
  piocRunScript(e, start(0, 0));
  arm(e);
  piocRunScript(e, [{ write: 'CTRL_WR', value: 0x33 }, { delay: 1000 }]);
  const segs = piocI2cMaster(300, [[0xA0, W.slice(0, 11), 0], [0xA1, [], 20]]);
  e.trace = [[], []];
  e.board = both(play(e.t + 100, segs), handler);
  e.run(span(segs) + 2000);
  assert.equal(i2cLog(e), `S a0a ${log(W.slice(0, 11))} P S a1a ${log(T, true)} P`, 'slave sends 20');
  assert.deepEqual(s.stops, [W.slice(0, 11), []], 'slave receives 11, then nothing at the read\'s STOP');
});

// --- The benches behind the PIOC tab ---
const benchRun = (id, hz, raw = {}, stopAt) => {
  const b = PIOC_BENCH.find(x => x.id === id);
  return piocBenchRun(b, bin(b.bin), raw, hz, stopAt);
};

test('every bench passes its device checks at 100 MHz; only the shipped 417 kHz I2C clock breaks Fast-mode', () => {
  const bad = PIOC_BENCH.flatMap(b => benchRun(b.id, 100e6).checks.filter(c => !c.ok).map(c => `${b.id}: ${c.name} (${c.got})`));
  assert.deepEqual(bad, ['i2c-master: SCL ≤ 400 kHz (Fast-mode) (416.7 kHz)']);
});

test('at 50 MHz the 100 MHz host constants misfire the way the board would', () => {
  const tx = benchRun('uart-tx', 50e6).checks;
  assert.match(tx[0].got, /^5760\d baud/, 'the 868-clock bit is twice as long');
  assert.deepEqual(tx.map(c => c.ok), [false, false, false]);
  assert.equal(benchRun('i2c-master', 50e6).checks[0].got, '208.3 kHz');
  assert.throws(() => benchRun('uart-tx', 100e6, { data: '55 zz' }), /hex bytes/);
});

test('a run stopped at a clock is the full run up to that clock, with the instruction executing then', () => {
  const full = benchRun('rgb1w', 100e6), cut = benchRun('rgb1w', 100e6, {}, 5000);
  assert.ok(cut.stopped && cut.end >= 5000 && cut.end <= 5002, `stopped at ${cut.end}`);
  for (const i of [0, 1]) assert.deepEqual(cut.emu.trace[i], full.emu.trace[i].filter(([t]) => t <= cut.end));
  assert.ok(Number.isInteger(cut.emu.ipc) && cut.emu.ipc > 0);
});

test('fitted host constants pass every check at other clocks; RGB1W runs out of bit cycle above ~150 MHz', () => {
  const fit = (b, hz) => b.fit(piocBenchParams(b), piocBenchParams({ params: b.targets }), hz, b).set;
  const bad = [50e6, 144e6, 400e6].flatMap(hz => PIOC_BENCH.filter(b => b.fit).flatMap(b =>
    benchRun(b.id, hz, fit(b, hz)).checks.filter(c => !c.ok).map(c => `${b.id} @${hz / 1e6}: ${c.name}`)));
  assert.deepEqual(bad.filter(s => !s.startsWith('rgb1w @400')), []);
  assert.ok(bad.length, 'a 125-clock bit at 400 MHz is 0.31 µs, too short for a WS2812');
  // At 100 MHz TX is the example's table without its fine trims; RX counts quarter bits at /1, not /4.
  assert.deepEqual(fit(PIOC_BENCH.find(b => b.id === 'uart-tx'), 100e6), { tx: '0x006E2925', rx: '0x00003127' });
  assert.deepEqual(fit(PIOC_BENCH.find(b => b.id === 'i2c-master'), 100e6), { arr: 124, psc: 7 });
});

test('skipping idle clocks gives the clock-by-clock result, also when stopped mid-wait', () => {
  const quiet = PiocEmu.prototype.quiet, step = PiocEmu.prototype.step;
  const sig = r => JSON.stringify([r.end, r.emu.trace, r.checks, r.host, r.marks, r.emu.ipc, r.emu.pc, [...r.emu.sfr], r.emu.a]);
  let steps = 0;
  PiocEmu.prototype.step = function (end) { steps++; return step.call(this, end); };
  const run = (id, at, ff) => { PiocEmu.prototype.quiet = ff ? quiet : () => 0; steps = 0; return [sig(benchRun(id, 25e6, {}, at)), steps]; };
  try {
    for (const b of PIOC_BENCH) {
      const end = benchRun(b.id, 25e6).end;
      for (const at of [undefined, Math.round(end / 3), Math.round(end * 2 / 3)]) {
        const [a, n] = run(b.id, at, true), [s, m] = run(b.id, at, false);
        assert.equal(a, s, `${b.id} stopAt ${at}`);
        if (b.id === 'nec' && at === undefined) assert.ok(n * 2 < m, `nec: ${n} steps skipping vs ${m}`);
      }
    }
  } finally { PiocEmu.prototype.quiet = quiet; PiocEmu.prototype.step = step; }
});

test('CH32X035 runs its own examples at 48 MHz, fits them to other clocks, and generated code loads them below a 16K RAM cap', () => {
  const e = fresh('CH32X035');
  e.setSetting('PIOC', 'Mode', 'Activated');
  const l = e.piocBenches();
  assert.deepEqual(l.map(b => b.id), PIOC_BENCH.map(b => b.id));
  const run = (b, hz, raw) => e.piocBenchRun(b, bin(b.bin), raw, hz).checks.filter(c => !c.ok).map(c => `${b.id} @${hz / 1e6}: ${c.name} (${c.got})`);
  const fit = (b, hz) => b.fit(e.piocBenchParams(b), e.piocBenchParams({ params: b.targets }), hz, b).set;
  assert.deepEqual(l.flatMap(b => run(b, 48e6, {})), []);
  assert.deepEqual(l.filter(b => b.fit).flatMap(b => run(b, 24e6, fit(b, 24e6))), []);
  const b = l.find(x => x.id === 'uart-tx'), dir = b.bin.replace(/[^/]+$/, '');
  for (const f of fs.readdirSync(path.join(ROOT, dir))) if (/\.ASM$/.test(f)) e.PIOC_FILES[dir + f] = fs.readFileSync(path.join(ROOT, dir, f), 'latin1');
  const ini = () => e.projectFiles().find(f => f.path === 'platformio.ini').text;
  assert.doesNotMatch(ini(), /maximum_ram_size/, 'no program, no cap');
  e.setPiocBench('uart-tx');
  const c = e.cFiles()['wchcube_init.c'];
  assert.match(c, /#include "PIOC_SFR.h"/);
  assert.match(c, /#ifndef RCC_AHBPeriph_IO2W[^\n]*\n#define RCC_AHBPeriph_IO2W \(\(uint32_t\)0x00002000\)\n#endif\n\s+RCC_AHBPeriphClockCmd\(RCC_AHBPeriph_IO2W, ENABLE\)/, 'the PIOC clock, defined where the SDK lacks it');
  assert.deepEqual([...c.matchAll(/0x([0-9A-F]{4})U,/g)].map(m => parseInt(m[1], 16)), [...bin(b.bin)], 'the array is the shipped .BIN');
  assert.match(ini(), /\nboard_upload\.maximum_ram_size = 16384\n/);
  e.setPiocGenerate(false);
  assert.doesNotMatch(ini(), /maximum_ram_size/, 'unticked, the cap goes');
});

test('generated code loads the PIOC tab\'s program and its host constants once the user picks one', () => {
  const e = fresh('CH32H417');
  const dir = H417 + 'PIOC_IIC/Common/Asm/';
  for (const f of fs.readdirSync(path.join(ROOT, dir))) if (/\.ASM$/.test(f)) e.PIOC_FILES[dir + f] = fs.readFileSync(path.join(ROOT, dir, f), 'latin1');
  e.setSetting('PIOC', 'Mode', 'Programmable IO');
  e.compute();
  assert.doesNotMatch(e.cFiles()['wchcube_init.c'], /WCHCube_PIOC_Code/, 'enabling PIOC alone loads nothing');
  e.setPiocBench('i2c-master');
  e.setPiocParams('i2c-master', { arr: 49, psc: '6' });
  const { 'wchcube_init.c': c, 'wchcube_init.h': h } = e.cFiles();
  const words = [...c.matchAll(/0x([0-9A-F]{4})U/g)].map(m => parseInt(m[1], 16));
  assert.deepEqual(words, [...bin(dir + 'PIOC_IIC.BIN')], 'the array is the shipped .BIN');
  assert.match(c, /RB_MST_RESET \| RB_MST_IO_EN0 \| RB_MST_IO_EN1;[^\n]*\n\s*memcpy\(\(uint8_t \*\)PIOC_SRAM_BASE, WCHCube_PIOC_Code/);
  assert.match(h, /#define WCHCUBE_PIOC_ARR 49 /);
  assert.match(h, /#define WCHCUBE_PIOC_PSC 6 /);
  e.setPiocGenerate(false);
  assert.doesNotMatch(e.cFiles()['wchcube_init.c'], /WCHCube_PIOC_Code/, 'unticked, the program stays out');
  assert.deepEqual(e.S.pioc.raw, { 'i2c-master': { arr: 49, psc: '6' } }, 'and the inputs stay');
  e.undo();
  assert.match(e.cFiles()['wchcube_init.c'], /WCHCube_PIOC_Code/, 'unticking is an undo step');
  e.setPiocSource(dir + 'PIOC_IIC.ASM', '  FOO 1\n');
  assert.deepEqual(e.cComplaints().map(x => x.text), ['PIOC program: PIOC_IIC.ASM line 1: unknown mnemonic FOO']);
});

test('every PIOC example brings its host driver: UART, RGB1W, NEC, I2C and Single-Wire', () => {
  const e = fresh('CH32H417');
  for (const ex of ['PIOC_UART', 'PIOC_1_Wire', 'PIOC_NEC', 'PIOC_IIC', 'PIOC_Single_Wire']) {
    const dir = H417 + ex + '/Common/Asm/';
    for (const f of fs.readdirSync(path.join(ROOT, dir))) if (/\.ASM$/.test(f)) e.PIOC_FILES[dir + f] = fs.readFileSync(path.join(ROOT, dir, f), 'latin1');
  }
  e.setSetting('PIOC', 'Mode', 'Programmable IO');
  e.setPiocBench('uart-rx');
  let { 'wchcube_init.c': c, 'wchcube_init.h': h } = e.cFiles();
  for (const fn of ['void PIOC_IRQHandler(void)\n', 'void WCHCube_PIOC_UART_Send(const uint8_t *data, uint16_t len)\n',
    'WCHCube_PIOC_UART_RxCallback(PIOC->D8_DATA_REG31, PIOC->D8_DATA_REG30);']) assert.ok(c.includes(fn), fn);
  assert.match(h, /#define WCHCUBE_PIOC_RX 0x0000CC25U[^\n]*\n(.*\n)*void WCHCube_PIOC_UART_Start\(void\);/);
  assert.match(c, /PIOC_IRQn is off in the NVIC settings/);
  e.setNvicVector('PIOC', { enabled: true });
  e.compute();
  assert.ok(!e.E.resourceIssues.some(i => i.text.includes('Provide PIOC_IRQHandler')));
  assert.doesNotMatch(e.cFiles()['wchcube_init.c'], /PIOC_IRQn is off/, 'the note goes once the vector is on');
  e.setPiocBench('rgb1w');
  ({ 'wchcube_init.c': c, 'wchcube_init.h': h } = e.cFiles());
  assert.ok(c.includes('PIOC->D8_CTRL_WR = 0x80 | WCHCUBE_PIOC_CYCLE;'), 'RAM mode with the fitted bit cycle');
  assert.match(h, /#define WCHCUBE_PIOC_CYCLE 117 [^\n]*\n(.*\n)*uint8_t WCHCube_PIOC_RGB1W_Send\(const uint8_t \*grb, uint16_t len\);/);
  assert.match(c, /PIOC_IRQn is on in the NVIC settings, but this driver polls/);
  assert.doesNotMatch(c + h, /void PIOC_IRQHandler|WCHCube_PIOC_UART/);
  e.setPiocBench('nec');
  ({ 'wchcube_init.c': c, 'wchcube_init.h': h } = e.cFiles());
  for (const s of ['PIOC->D8_DATA_REG0 = io ? 1 : 0;', 'WCHCube_PIOC_NEC_RxCallback(PIOC->D32_DATA_REG8_11, code);',
    'NEC pulse widths in PIOC clocks at 100 MHz HCLK']) assert.ok(c.includes(s), s);
  assert.match(h, /void WCHCube_PIOC_NEC_Start\(uint8_t io\);/);
  assert.doesNotMatch(c, /PIOC_IRQn is (on|off)/, 'the vector is on, as this driver wants');
  for (const b of ['i2c-master', 'i2c-slave']) {
    e.setPiocBench(b);
    ({ 'wchcube_init.c': c, 'wchcube_init.h': h } = e.cFiles());
    for (const s of ['PIOC->D8_DATA_REG1 = 0xFF - WCHCUBE_PIOC_ARR;', 'WCHCube_PIOC_I2C_SlaveCallback(received);']) assert.ok(c.includes(s), `${b}: ${s}`);
    assert.match(h, /#define WCHCUBE_PIOC_ARR \d+ [^\n]*\n(.*\n)*void WCHCube_PIOC_I2C_Write\((.*\n)*void WCHCube_PIOC_I2C_Listen\(/, b);
  }
  e.setNvicVector('PIOC', { enabled: false });
  assert.match(e.cFiles()['wchcube_init.c'], /PIOC_IRQn is off in the NVIC settings: reads, the slave/);
  e.setPiocBench('sdi');
  ({ 'wchcube_init.c': c, 'wchcube_init.h': h } = e.cFiles());
  for (const s of ['PIOC->D8_DATA_REG0 = (PIOC->D8_DATA_REG0 & ~0x3C) | 0x04;', 'bits in PIOC clocks at 100 MHz HCLK']) assert.ok(c.includes(s), s);
  assert.match(h, /uint8_t WCHCube_PIOC_SDI_Read\(uint8_t addr, uint32_t \*data\);/);
  assert.doesNotMatch(c + h, /void PIOC_IRQHandler|WCHCube_PIOC_(UART|RGB1W|NEC|I2C)/, 'it polls, and brings nothing of the others');
});
