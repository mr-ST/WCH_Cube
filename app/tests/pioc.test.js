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
