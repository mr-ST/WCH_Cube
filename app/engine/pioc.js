// =============================================================================
//  pioc.js — cycle-level emulator of the CH32H417 PIOC (eMCU, RISC8B core), no DOM.
//  It runs the same .BIN the host copies into PIOC SRAM and records every level
//  change on IO0/IO1 with the cycle it happened in, so a waveform can be measured in
//  clocks (PIOC runs at HCLK: 100 MHz in every shipped example).
//
//  Sources: CHRISC8B.PDF (instruction set and cycle table), PIOC manual V1.0 and
//  RM ch. 34 (SFRs, Timer0, bit codec, WAITB events, host handshake).
//
//  Timing model: an instruction executes at once, then the clock ticks once per cycle
//  it takes; each tick advances Timer0 and the codec and resolves the pins. A pin change
//  made by an instruction starting at cycle t is therefore logged at t+1. Assumptions
//  the manuals leave open are marked `assumption:`; only real hardware can settle them.
// =============================================================================

export const PIOC_SFR = Object.freeze({
  INDIR_PORT: 0x00, INDIR_PORT2: 0x01, PRG_COUNT: 0x02, STATUS: 0x03, INDIR_ADDR: 0x04,
  TMR0_COUNT: 0x05, TIMER_CTRL: 0x06, TMR0_INIT: 0x07, BIT_CYCLE: 0x08, INDIR_ADDR2: 0x09,
  PORT_DIR: 0x0A, PORT_IO: 0x0B, BIT_CONFIG: 0x0C, SYS_CFG: 0x1C, CTRL_RD: 0x1D,
  CTRL_WR: 0x1E, DATA_EXCH: 0x1F,
  ...Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`DATA_REG${i}`, 0x20 + i])),
});
const PSFR = PIOC_SFR;
const piocSfrName = Object.fromEntries(Object.entries(PIOC_SFR).map(([k, v]) => [v, k]));
const piocHex = (v, w = 2) => '0x' + v.toString(16).toUpperCase().padStart(w, '0');

const PIOC_CTRL_OPS = { 0x00: 'NOP', 0x08: 'CLRWDT', 0x18: 'RDCODE' };
const PIOC_STACK_OPS = ['PUSHAS', 'POPAS', 'PUSHA2', 'POPA2', 'RET', 'RETZ', 'RETIE'];
const PIOC_BYTE_OPS = [, , , , 'INC', 'DEC', 'INCSZ', 'DECSZ', 'SWAP', 'AND', 'IOR', 'XOR', 'ADD', 'SUB', 'RCL', 'RCR'];
const PIOC_CONST_OPS = ['RETL', 'RETLN', 'MOVIP', 'MOVA1F', 'MOVIA', 'MOVA2F', 'MOVA2P', 'MOVA1P',
  'MOVL', 'ANDL', 'IORL', 'XORL', 'ADDL', 'SUBL', 'CMPLN', 'CMPL'];
const PIOC_TMR_DIV = [1024, 256, 64, 16, 8, 4, 2, 1];

/**
 * One instruction word as { op, ...operands }: f register, d (1 = result to f, 0 = to
 * A), b bit or WAITB event, a independent-bit index, k constant, addr jump target.
 * Unknown words decode to op '?'.
 */
export function piocDecode(w) {
  const lo = w & 0xFF;
  if (w & 0x8000) return { op: 'CMPZ', k: (w >> 8) & 0x7F, addr: lo };
  switch (w >> 12) {
    case 7: return { op: 'CALL', addr: w & 0x7FF };
    case 6: return { op: 'JMP', addr: w & 0x7FF };
    case 5: case 4: return { op: ['BC', 'BS', 'BTSC', 'BTSS'][(w >> 11) & 3], f: lo, b: (w >> 8) & 7 };
    case 3: return { op: ['JNZ', 'JZ', 'JNC', 'JC'][(w >> 10) & 3], addr: w & 0x3FF };
    case 2: return { op: PIOC_CONST_OPS[(w >> 8) & 0xF], k: lo };
  }
  if (w & 0x1000) {                       // 0x1xxx: d = 1 (or MOVA)
    const sub = (w >> 8) & 0xF;
    if (sub < 2) return { op: 'MOVA', f: w & 0x1FF };
    if (sub < 4) return { op: 'MOV', f: w & 0x1FF, d: 1 };
    return { op: PIOC_BYTE_OPS[sub], f: lo, d: 1 };
  }
  const sub = (w >> 8) & 0xF;
  if (sub === 1) return { op: 'CLR', f: lo };
  if (sub === 2 || sub === 3) return { op: 'MOV', f: w & 0x1FF, d: 0 };
  if (sub > 3) return { op: PIOC_BYTE_OPS[sub], f: lo, d: 0 };
  // 0x00xx: control and bit-transfer
  if (lo & 0x80) return { op: ['BP1F', 'BP2F', 'BG1F', 'BG2F'][(lo >> 5) & 3], a: (lo >> 3) & 3, b: lo & 7 };
  if (lo >= 0x04 && lo < 0x08) return { op: 'CLRA' };
  if (lo >= 0x0C && lo < 0x10) return { op: 'SLEEP' };   // SLEEPX k: the mode is not modelled
  if (lo >= 0x10 && lo < 0x18) return { op: 'WAITB', b: lo & 7 };
  if (lo >= 0x1C && lo < 0x20) return { op: 'BCTC', a: lo & 3 };
  if (lo >= 0x20 && lo < 0x3C) return { op: PIOC_STACK_OPS[(lo - 0x20) >> 2] };
  return { op: PIOC_CTRL_OPS[lo] || '?' };
}

/** WASM53B-style text for one word, with SFR names; e.g. "BS PORT_IO,0", "INC DATA_REG0,A". */
export function piocDisasm(w) {
  const i = piocDecode(w);
  const f = i.f === undefined ? '' : piocSfrName[i.f] || piocHex(i.f);
  switch (i.op) {
    case '?': return `DW ${piocHex(w, 4)}`;
    case 'CMPZ': return `CMPZ ${piocHex(i.k)},${piocHex(i.addr, 3)}`;
    case 'MOVA': case 'CLR': return `${i.op} ${f}`;
    case 'MOV': return `MOV ${f},${i.d ? 'F' : 'A'}`;
  }
  if (i.addr !== undefined) return `${i.op} ${piocHex(i.addr, 3)}`;
  if (i.d !== undefined) return `${i.op} ${f}${i.d ? '' : ',A'}`;
  if (i.f !== undefined) return `${i.op} ${f},${i.b}`;
  if (i.k !== undefined) return `${i.op} ${piocHex(i.k)}`;
  if (i.a !== undefined) return i.b === undefined ? `${i.op} ${i.a}` : `${i.op} ${i.a},${i.b}`;
  return i.b === undefined ? i.op : `${i.op} ${i.b}`;
}

const PIOC_BIT_OPS = ['BC', 'BS', 'BTSC', 'BTSS'];
const PIOC_JUMP_OPS = ['JNZ', 'JZ', 'JNC', 'JC'];
const PIOC_BIO_OPS = ['BP1F', 'BP2F', 'BG1F', 'BG2F'];
const PIOC_BARE_OPS = { NOP: 0x00, CLRA: 0x04, CLRWDT: 0x08, SLEEP: 0x0C, RDCODE: 0x18 };

/** One source line's mnemonic and operands as a word; the inverse of piocDecode. */
function piocEncode(op, a, val) {
  const need = (lo, hi = lo) => { if (a.length < lo || a.length > hi) throw new Error(`${op} takes ${lo === hi ? lo : `${lo}-${hi}`} operand(s), got ${a.length}`); };
  const num = (s, max, min = 0) => {
    const v = val(s);
    if (v < min || v > max) throw new Error(`${String(v) === s ? s : `${s} = ${v}`} is out of range ${min}..${max}`);
    return v;
  };
  const d = () => { need(1, 2); if (a.length < 2 || a[1] === 'F') return 1; if (a[1] === 'A') return 0; throw new Error(`destination must be A or F, got ${a[1]}`); };
  let i;
  if (op in PIOC_BARE_OPS) return need(0), PIOC_BARE_OPS[op];
  if ((i = PIOC_STACK_OPS.indexOf(op)) >= 0) return need(0), 0x20 + 4 * i;
  if (op === 'DW') return need(1), num(a[0], 0xFFFF, -0x8000) & 0xFFFF;
  if (op === 'CMPZ') return need(2), 0x8000 | num(a[0], 0x7F) << 8 | num(a[1], 0xFF);
  if (op === 'CALL' || op === 'JMP') return need(1), (op === 'CALL' ? 0x7000 : 0x6000) | num(a[0], 0x7FF);
  if ((i = PIOC_BIT_OPS.indexOf(op)) >= 0) return need(2), 0x4000 | i << 11 | num(a[1], 7) << 8 | num(a[0], 0xFF);
  if ((i = PIOC_JUMP_OPS.indexOf(op)) >= 0) return need(1), 0x3000 | i << 10 | num(a[0], 0x3FF);
  if ((i = PIOC_CONST_OPS.indexOf(op)) >= 0) return need(1), 0x2000 | i << 8 | (num(a[0], 0xFF, -0x80) & 0xFF);
  if (op === 'MOVA') return need(1), 0x1000 | num(a[0], 0x1FF);
  if (op === 'MOV') return (d() ? 0x1200 : 0x0200) | num(a[0], 0x1FF);
  if (op === 'CLR') return need(1), 0x0100 | num(a[0], 0xFF);
  if ((i = PIOC_BYTE_OPS.indexOf(op)) >= 0) return d() << 12 | i << 8 | num(a[0], 0xFF);
  if ((i = PIOC_BIO_OPS.indexOf(op)) >= 0) return need(2), 0x80 | i << 5 | num(a[0], 3) << 3 | num(a[1], 7);
  if (op === 'WAITB') return need(1), 0x10 | num(a[0], 7);
  if (op === 'BCTC') return need(1), 0x1C | num(a[0], 3);
  throw new Error(`unknown mnemonic ${op}`);
}

/**
 * WASM53B source as PIOC words: labels `NAME:`, `NAME EQU expr`, INCLUDE, ORG, DW, END,
 * case-insensitive. include(name) returns an INCLUDE file's text, or null if missing.
 * Returns { words, src, errors }: src[pc] is the {file, line} that emitted word pc, and
 * each error is {file, line, msg}; words is only meaningful when errors is empty.
 */
export function piocAssemble(text, include = () => null, file = '') {
  const sym = Object.create(null), src = [], errors = [], words = new Uint16Array(2048);
  let size = 0;
  for (const pass of [1, 2]) {
    let pc = 0, done = false;
    // shortcut: expressions are +/- chains of decimal, 0x hex, 0b binary and symbols; add * / ( ) if a source needs them.
    const val = s => {
      if (!/^[+-]?[^+-]+([+-][^+-]+)*$/.test(s)) throw new Error(`bad expression ${s}`);
      return [...s.matchAll(/([+-]?)([^+-]+)/g)].reduce((v, [, sg, t]) => {
        t = t.trim();
        let x = /^0X[0-9A-F]+$|^0B[01]+$|^\d+$/.test(t) ? Number(t) : sym[t];
        if (x === undefined) { if (pass === 1) x = 0; else throw new Error(/^[A-Z_]\w*$/.test(t) ? `undefined symbol ${t}` : `bad number ${t}`); }
        return sg === '-' ? v - x : v + x;
      }, 0);
    };
    const run = (text, file, depth) => text.split(/\r?\n/).forEach((raw, n) => {
      if (done) return;
      const at = { file, line: n + 1 };
      try {
        let l = raw.replace(/;.*/, '').trim().toUpperCase();
        const lab = /^([A-Z_]\w*):\s*/.exec(l);
        if (lab) {
          if (pass === 1 && !(lab[1] in sym)) sym[lab[1]] = pc;
          else if (pass === 2 && sym[lab[1]] !== pc) errors.push({ ...at, msg: `${lab[1]} is already defined` });
          l = l.slice(lab[0].length);
        }
        if (!l) return;
        const equ = /^([A-Z_]\w*)\s+EQU\s+(.+)$/.exec(l);
        if (equ) { sym[equ[1]] = val(equ[2].trim()); return; }
        const [, op, rest] = /^(\S+)\s*(.*)$/.exec(l);
        const args = rest ? rest.split(',').map(x => x.trim()) : [];
        if (op === 'END') { done = true; return; }
        if (op === 'ORG') { pc = val(rest); return; }
        if (op === 'INCLUDE') {
          const t = depth < 8 ? include(rest) : null;
          if (t == null) throw new Error(depth < 8 ? `cannot include ${rest}` : 'INCLUDE nested too deep');
          run(t, rest, depth + 1);
          return;
        }
        if (pc >= words.length) throw new Error(`code passes the end of PIOC memory (${words.length} words)`);
        const w = pc;
        size = Math.max(size, ++pc);   // a failing line still takes its word, so later labels stay put
        if (pass === 2) { src[w] = at; words[w] = piocEncode(op, args, val); }
      } catch (e) { if (pass === 2) errors.push({ ...at, msg: e.message }); }
    });
    run(text, file, 0);
  }
  return { words: words.slice(0, size), src, errors };
}

/** A WASM53B .BIN (little-endian 16-bit words) as instruction words. */
export function piocLoadBin(bytes) {
  if (bytes.length > 4096 || bytes.length % 2) throw new Error(`PIOC: a .BIN must be an even size up to 4096 bytes, got ${bytes.length}`);
  const w = new Uint16Array(bytes.length / 2);
  for (let i = 0; i < w.length; i++) w[i] = bytes[2 * i] | (bytes[2 * i + 1] << 8);
  return w;
}

/**
 * The PIOC plus its two pins. The host side drives it through hostWrite/hostRead (or
 * piocRunScript); the board drives a pin by setting ext[i] to 0/1 (null = released),
 * and pull[i] is the level a released, undriven pin settles to (1 = board pull-up).
 * board(emu), when set, runs every clock before the pins settle: device models, stimulus
 * waveforms and host interrupt handlers live there.
 * trace[i] lists [cycle, level] for every change of pin i, starting at its first level.
 */
export class PiocEmu {
  constructor(words) {
    this.code = new Uint16Array(2048);
    this.dec = new Array(2048);
    this.sfr = new Uint8Array(64);
    this.t = 0;
    this.ext = [null, null];
    this.pull = [0, 0];
    this.board = null;
    this.level = [null, null];
    this.trace = [[], []];
    this.cap = Infinity;                  // a clock that idle skipping never jumps past
    this.reset();
    if (words) this.loadCode(words);
  }

  /** The host's memcpy into PIOC SRAM, in words. */
  loadCode(words, at = 0) {
    if (at + words.length > 2048) throw new Error('PIOC: code past word 0x7FF');
    this.code.set(words, at);
    this.dec.fill(undefined);
  }

  // Power-on or MST_RESET: everything but the host's own SYS_CFG bits and GP_BIT_X/Y.
  reset() {
    const s = this.sfr, keep = s[PSFR.SYS_CFG] & 0x1F, gp = s[PSFR.STATUS] & 0x0A;
    s.fill(0);
    s[PSFR.SYS_CFG] = keep;
    s[PSFR.STATUS] = gp;
    s[PSFR.BIT_CONFIG] = 0x10;
    this.a = 0;
    this.pc = 1;                          // word 0 is never executed
    this.stack = [];
    this.presc = 0; this.tcyc = 0; this.tdiv = 0;
    this.ccnt = 0; this.cbit = 0;
    this.rise = this.fall = false;
    this.waiting = this.sleeping = false;
    this.pins();
  }

  // --- registers as the eMCU sees them --------------------------------------------
  rd(f) {
    const s = this.sfr;
    switch (f) {
      case PSFR.INDIR_PORT: return s[PSFR.INDIR_ADDR] > 1 ? this.rd(s[PSFR.INDIR_ADDR]) : 0;
      case PSFR.INDIR_PORT2: return s[PSFR.INDIR_ADDR2] > 1 ? this.rd(s[PSFR.INDIR_ADDR2]) : 0;
      // assumption: reads the PC already advanced past this instruction
      case PSFR.PRG_COUNT: return this.pc & 0xFF;
      case PSFR.STATUS: return s[f] | (this.stack.length ? 0x10 : 0);
      case PSFR.PORT_IO: {
        const [i0, i1] = this.level, o = s[f];
        // shortcut: BIT_RX_I0 (bit 6) reads 0 - the receive decoder is not modelled, no shipped example uses it.
        return (o & 3) | ((i0 ^ (o & 1)) << 2) | ((i1 ^ ((o >> 1) & 1)) << 3) | (i0 << 4) | (i1 << 5) | ((i0 ^ i1) << 7);
      }
      case PSFR.CTRL_WR: s[PSFR.SYS_CFG] &= ~0x20; return s[f];
      default: return f < 64 ? s[f] : 0;
    }
  }

  wr(f, v) {
    const s = this.sfr;
    v &= 0xFF;
    switch (f) {
      case PSFR.INDIR_PORT: if (s[PSFR.INDIR_ADDR] > 1) this.wr(s[PSFR.INDIR_ADDR], v); return;
      case PSFR.INDIR_PORT2: if (s[PSFR.INDIR_ADDR2] > 1) this.wr(s[PSFR.INDIR_ADDR2], v); return;
      case PSFR.PRG_COUNT: this.pc = (this.pc & 0x700) | v; this.extra = 1; return;
      case PSFR.STATUS: s[f] = v & 0x2F; return;
      case PSFR.BIT_CYCLE: s[f] = v; this.rise = this.fall = false; return;
      case PSFR.PORT_IO: s[f] = (s[f] & ~3) | (v & 3); return;
      case PSFR.BIT_CONFIG: s[f] = (s[f] & 0x1F) | (v & 0xE0); return;
      case PSFR.SYS_CFG: s[f] = (s[f] & 0x7F) | (v & 0x80); return;   // the eMCU owns INT_REQ only
      case PSFR.CTRL_RD: s[f] = v; s[PSFR.SYS_CFG] |= 0x40; return;
      case PSFR.CTRL_WR: return;
      default: if (f < 64) s[f] = v;
    }
  }

  setZ(on) { this.sfr[PSFR.STATUS] = on ? this.sfr[PSFR.STATUS] | 4 : this.sfr[PSFR.STATUS] & ~4; }
  setC(on) { this.sfr[PSFR.STATUS] = on ? this.sfr[PSFR.STATUS] | 1 : this.sfr[PSFR.STATUS] & ~1; }
  push(v) { if (this.stack.length === 6) this.stack.shift(); this.stack.push(v & 0x7FF); }
  pop() { return this.stack.pop() ?? 0; }
  // A taken skip or a return; both cost 2 cycles.
  skipNext() { this.pc = (this.pc + 1) & 0x7FF; return 2; }
  ret() { this.pc = this.pop(); return 2; }

  // Independent bits of BCTC/BG*F (inputs) and BP*F (outputs).
  getBit(a) { return [this.sfr[PSFR.STATUS] & 1, 0, this.level[0], this.level[1]][a]; }
  putBit(a, v) {
    const s = this.sfr;
    if (a === 0) return this.setC(v);
    const [r, m] = a === 1 ? [PSFR.BIT_CYCLE, 0x80] : [PSFR.PORT_IO, a === 2 ? 1 : 2];
    s[r] = v ? s[r] | m : s[r] & ~m;
  }

  waitDone(b) {
    const s = this.sfr, io = this.rd(PSFR.PORT_IO);
    switch (b) {
      case 0: return !(s[PSFR.SYS_CFG] & 0x40);
      case 1: return !!(s[PSFR.BIT_CONFIG] & 0x10);
      case 2: return this.fall;
      case 3: return this.rise;
      case 4: return !!(s[PSFR.SYS_CFG] & 0x20);
      case 5: return !!(io & 8);
      case 6: return !(io & 4);
      default: return !!(io & 4);
    }
  }

  // --- one clock ------------------------------------------------------------------
  tick() {
    this.t++;
    this.timer();
    this.codec();
    this.board?.(this);
    this.pins();
  }

  timer() {
    const s = this.sfr, c = s[PSFR.TIMER_CTRL];
    const tout = !(c & 0x20) && (s[PSFR.STATUS] & 0x20) && this.waiting;
    if (!(c & 0x20) && !tout) return;
    // assumption: the prescaler runs only while Timer0 counts and keeps its phase across CLR TMR0_COUNT
    if (++this.presc < PIOC_TMR_DIV[c & 7]) return;
    this.presc = 0;
    const n = s[PSFR.TMR0_COUNT];
    if (c & 8) {                          // PWM: 0..FF, high while count > INIT
      s[PSFR.TMR0_COUNT] = n + 1;
      this.tcyc = s[PSFR.TMR0_COUNT] > s[PSFR.TMR0_INIT] ? 1 : 0;
    } else if (n === 0xFF) {              // timer: INIT..FF, high for the FF count
      s[PSFR.TMR0_COUNT] = s[PSFR.TMR0_INIT];
      this.tcyc = 0;
    } else {
      s[PSFR.TMR0_COUNT] = n + 1;
      if (n + 1 === 0xFF) { this.tcyc = 1; this.tdiv ^= 1; if (tout) this.reset(); }
    }
  }

  codec() {
    const s = this.sfr, bc = s[PSFR.BIT_CYCLE];
    if (!(bc & 0x7C)) { this.ccnt = 0; s[PSFR.BIT_CONFIG] = (s[PSFR.BIT_CONFIG] & 0xE0) | 0x10; return; }
    const n = (bc & 0x7F) + 1, k = this.ccnt, quarter = n >> 2;
    if (k === 0) this.cbit = bc >> 7;    // TX_O0 is double-buffered: latched as each bit starts
    s[PSFR.BIT_CONFIG] = (s[PSFR.BIT_CONFIG] & 0xE0) | (k >= n - quarter ? 0x10 : 0) | ((k >> 3) & 0xF);
    if (s[PSFR.BIT_CONFIG] & 0x80) {
      // shortcut: PWM coding only (0 = 25 %, 1 = 75 % high); Manchester (CODE_MOD) is not modelled, no shipped example uses it.
      const hi = k < (this.cbit ? n - quarter : quarter);
      s[PSFR.PORT_IO] = (s[PSFR.PORT_IO] & ~1) | (hi ? 1 : 0);
    }
    this.ccnt = (k + 1) % n;
  }

  // What the eMCU drives on pin i, or null when it is not driving it.
  drive(i) {
    const s = this.sfr;
    if (!(s[PSFR.SYS_CFG] & (4 << i)) || !(s[PSFR.PORT_DIR] & (1 << i))) return null;
    if (i === 0 && (s[PSFR.TIMER_CTRL] & 0x10)) return s[PSFR.TIMER_CTRL] & 8 ? this.tcyc : this.tdiv;
    return (s[PSFR.PORT_IO] >> i) & 1;
  }

  // shortcut: IN0/IN1 sample the pin each whole cycle; PORT_IN_EDGE's half-cycle shift is not modelled.
  pins() {
    for (let i = 0; i < 2; i++) {
      const o = this.drive(i), e = this.ext[i];
      const pu = (this.sfr[PSFR.SYS_CFG] & (4 << i)) && (this.sfr[PSFR.PORT_DIR] & (4 << i));
      let lv = o ?? e ?? (pu ? 1 : this.pull[i]);
      if (o !== null && e !== null) lv = o & e;   // wired-AND: whoever pulls low wins
      if (lv === this.level[i]) continue;
      if (i === 0 && this.level[0] !== null) { if (lv) this.rise = true; else this.fall = true; }
      if (this.sfr[PSFR.TIMER_CTRL] & (0x40 << i)) this.sleeping = false;
      this.level[i] = lv;
      this.trace[i].push([this.t, lv]);
    }
  }

  // --- idle skipping ----------------------------------------------------------------
  // While the eMCU polls WAITB or sleeps, most clocks change nothing but the Timer0
  // count. These clocks are jumped in one go, bounded by the board's next action
  // (board.next(emu) = the first clock its hook may change anything; a board without
  // it is never skipped over), the timer's next visible event, `end` and `cap`.

  /** Clocks from now that are certain to be idle; `counting` = timer and codec run. */
  quiet(end, counting) {
    let q = Math.min(end, this.cap) - this.t - 1;
    if (this.board) q = this.board.next ? Math.min(q, this.board.next(this) - this.t - 1) : 0;
    if (counting) q = this.sfr[PSFR.BIT_CYCLE] & 0x7C ? 0 : Math.min(q, this.timerQuiet());
    return Number.isFinite(q) && q > 0 ? q : 0;
  }

  timerOn() {
    const s = this.sfr;
    return !!(s[PSFR.TIMER_CTRL] & 0x20) || !!(s[PSFR.STATUS] & 0x20) && this.waiting;
  }

  // Clocks before a Timer0 count does more than count: TCYC/TDIV change or the timeout fires.
  timerQuiet() {
    if (!this.timerOn()) return Infinity;
    const s = this.sfr, c = s[PSFR.TIMER_CTRL], n = s[PSFR.TMR0_COUNT];
    let m = 0;                            // counts that change nothing else
    if (c & 8) while (m < 256 && +(((n + m + 1) & 0xFF) > s[PSFR.TMR0_INIT]) === this.tcyc) m++;
    else m = Math.max(0, 0xFE - n);
    return (m + 1) * PIOC_TMR_DIV[c & 7] - this.presc - 1;
  }

  idle(k, counting) {
    this.t += k;
    if (!counting || !this.timerOn()) return;
    const d = PIOC_TMR_DIV[this.sfr[PSFR.TIMER_CTRL] & 7], p = this.presc + k;
    this.sfr[PSFR.TMR0_COUNT] += Math.floor(p / d);
    this.presc = p % d;
  }

  // --- execution ------------------------------------------------------------------
  /** Execute one instruction (or one cycle of WAITB / sleep / clock gated off, after any idle clocks before `end`). */
  step(end = Infinity) {
    const s = this.sfr;
    if ((s[PSFR.SYS_CFG] & 3) !== 1 || this.sleeping) {
      this.idle(this.quiet(end, false), false);
      this.t++; this.board?.(this); this.pins(); return;
    }
    const pc = this.pc, i = this.dec[pc] ??= piocDecode(this.code[pc]);
    this.pc = (pc + 1) & 0x7FF;
    this.extra = 0;
    let n = 1;
    switch (i.op) {
      case 'NOP': case 'CLRWDT': break;
      case 'CLRA': this.a = 0; this.setZ(1); break;
      case 'SLEEP': this.sleeping = true; break;
      case 'WAITB':
        // assumption: each poll is one cycle and the exit cycle runs nothing else
        if (!this.waitDone(i.b)) { this.pc = pc; this.waiting = true; this.idle(this.quiet(end, true), true); break; }
        this.waiting = false;
        if (i.b === 2) this.fall = false;
        if (i.b === 3) this.rise = false;
        if (!(s[PSFR.TIMER_CTRL] & 0x20) && (s[PSFR.STATUS] & 0x20)) s[PSFR.TMR0_COUNT] = s[PSFR.TMR0_INIT];
        break;
      case 'RDCODE': {
        const w = this.code[((this.a & 7) << 8) | s[PSFR.INDIR_ADDR]];
        this.a = w & 0xFF; s[PSFR.INDIR_ADDR] = w >> 8; n = 2;
        break;
      }
      case 'BCTC': this.setC(i.a === 0 ? (s[PSFR.STATUS] & 1) ^ this.level[0] : this.getBit(i.a)); break;
      case 'PUSHAS': this.push(this.a | ((s[PSFR.STATUS] & 5) << 8)); break;
      case 'POPAS': { const v = this.pop(); this.a = v & 0xFF; s[PSFR.STATUS] = (s[PSFR.STATUS] & ~5) | ((v >> 8) & 5); break; }
      case 'PUSHA2': this.push(s[PSFR.INDIR_ADDR2]); break;
      case 'POPA2': s[PSFR.INDIR_ADDR2] = this.pop(); break;
      case 'RET': case 'RETIE': n = this.ret(); break;
      case 'RETZ': n = this.ret(); this.setZ(1); break;
      case 'RETL': this.a = i.k; n = this.ret(); break;
      case 'RETLN': this.a = i.k; this.setZ(0); n = this.ret(); break;
      case 'BP1F': case 'BP2F': this.putBit(i.a, (s[i.op === 'BP1F' ? PSFR.INDIR_ADDR : PSFR.DATA_EXCH] >> i.b) & 1); break;
      case 'BG1F': case 'BG2F': {
        const r = i.op === 'BG1F' ? PSFR.INDIR_ADDR : PSFR.DATA_EXCH;
        s[r] = this.getBit(i.a) ? s[r] | (1 << i.b) : s[r] & ~(1 << i.b);
        break;
      }
      case 'CLR': this.wr(i.f, 0); this.setZ(1); break;
      case 'MOVA': this.wr(i.f, this.a); if (i.f === PSFR.INDIR_PORT2) s[PSFR.INDIR_ADDR2]++; break;
      case 'MOV': {
        const v = this.rd(i.f);
        if (i.d) this.wr(i.f, v); else { this.a = v; if (i.f === PSFR.INDIR_PORT2) s[PSFR.INDIR_ADDR2]++; }
        this.setZ(!v);
        break;
      }
      case 'INC': case 'DEC': case 'INCSZ': case 'DECSZ': case 'SWAP': case 'AND': case 'IOR':
      case 'XOR': case 'ADD': case 'SUB': case 'RCL': case 'RCR': {
        const f = this.rd(i.f), A = this.a, C = s[PSFR.STATUS] & 1;
        let r, z = true, c = null;
        switch (i.op) {
          case 'INC': case 'INCSZ': r = f + 1; break;
          case 'DEC': case 'DECSZ': r = f - 1; break;
          case 'SWAP': r = (f >> 4) | (f << 4); z = false; break;
          case 'AND': r = A & f; break;
          case 'IOR': r = A | f; break;
          case 'XOR': r = A ^ f; break;
          case 'ADD': r = A + f; c = r > 0xFF; break;
          case 'SUB': r = f - A; c = r < 0; break;   // C is a borrow: set when A > f
          case 'RCL': r = (f << 1) | C; c = f >> 7; z = false; break;
          default: r = (f >> 1) | (C << 7); c = f & 1; z = false; break;
        }
        r &= 0xFF;
        if (i.d) this.wr(i.f, r); else this.a = r;
        // assumption: a taken INCSZ/DECSZ skip costs 2 cycles like BTSC/BTSS
        if (i.op.endsWith('SZ')) { if (!r) n = this.skipNext(); } else { if (z) this.setZ(!r); if (c !== null) this.setC(c); }
        break;
      }
      case 'MOVIP': s[PSFR.INDIR_ADDR] = i.k; break;
      case 'MOVIA': s[PSFR.INDIR_ADDR2] = i.k; break;
      case 'MOVA1F': this.wr(PSFR.PORT_DIR, i.k); break;
      case 'MOVA2F': this.wr(PSFR.PORT_IO, i.k); break;
      case 'MOVA1P': this.wr(s[PSFR.INDIR_ADDR], i.k); break;
      case 'MOVA2P': this.wr(s[PSFR.INDIR_ADDR2], i.k); break;
      case 'MOVL': this.a = i.k; break;
      case 'ANDL': this.a &= i.k; this.setZ(!this.a); break;
      case 'IORL': this.a |= i.k; this.setZ(!this.a); break;
      case 'XORL': this.a ^= i.k; this.setZ(!this.a); break;
      case 'ADDL': case 'CMPLN': { const r = this.a + i.k; this.setZ(!(r & 0xFF)); this.setC(r > 0xFF); if (i.op === 'ADDL') this.a = r & 0xFF; break; }
      case 'SUBL': case 'CMPL': { const r = i.k - this.a; this.setZ(!(r & 0xFF)); this.setC(r < 0); if (i.op === 'SUBL') this.a = r & 0xFF; break; }
      case 'JMP': this.pc = i.addr; n = 2; break;
      case 'CALL': this.push(this.pc); this.pc = i.addr; n = 2; break;
      case 'JZ': case 'JNZ': case 'JC': case 'JNC': {
        const flag = i.op.endsWith('Z') ? s[PSFR.STATUS] & 4 : s[PSFR.STATUS] & 1;
        if (!flag === (i.op[1] === 'N')) { this.pc = (pc & 0x400) | i.addr; n = 2; }
        break;
      }
      case 'CMPZ': if (this.a === i.k) { this.pc = (pc & 0x700) | i.addr; n = 2; } break;
      case 'BC': this.wr(i.f, this.rd(i.f) & ~(1 << i.b)); break;
      case 'BS': this.wr(i.f, this.rd(i.f) | (1 << i.b)); break;
      case 'BTSC': if (!((this.rd(i.f) >> i.b) & 1)) n = this.skipNext(); break;
      case 'BTSS': if ((this.rd(i.f) >> i.b) & 1) n = this.skipNext(); break;
      default: throw new Error(`PIOC: illegal opcode ${piocHex(this.code[pc], 4)} at ${piocHex(pc, 3)}`);
    }
    n += this.extra;                      // writing PRG_COUNT is a jump: one more cycle
    for (let k = 0; k < n; k++) this.tick();
  }

  run(cycles) { const end = this.t + cycles; while (this.t < end) this.step(end); }

  /** Step until done(emu); `done` must read state, not the clock, because idle clocks are skipped. */
  runUntil(done, maxCycles = 1e7) {
    const end = this.t + maxCycles;
    while (!done(this)) {
      if (this.t >= end) throw new Error(`PIOC: still waiting after ${maxCycles} cycles (PC ${piocHex(this.pc, 3)})`);
      this.step(end);
    }
  }

  // --- the host side (registers at 0x40025C00 + f) ----------------------------------
  /** A host store of `size` bytes, little-endian, as R8_/R16_/R32_ accesses do. */
  hostWrite(f, v, size = 1) {
    const s = this.sfr;
    for (let n = 0; n < size; n++, f++) {
      const b = (v >>> (8 * n)) & 0xFF;
      if (f === PSFR.SYS_CFG) {
        const was = s[f];
        s[f] = (was & 0xE0) | (b & 0x1F);
        if (b & 2) this.reset();
        if (!(was & 1) && (b & 1)) this.sleeping = false;
        this.pins();
      } else if (f === PSFR.CTRL_WR) { s[f] = b; s[PSFR.SYS_CFG] |= 0x20; }
      else if (f === PSFR.CTRL_RD) s[PSFR.SYS_CFG] &= ~0x80;   // a dummy write clears INT_REQ
      else if (f < 64) s[f] = b;
    }
  }

  hostRead(f) {
    if (f === PSFR.CTRL_RD) this.sfr[PSFR.SYS_CFG] &= ~0x40;
    return f === PSFR.PORT_IO || f === PSFR.STATUS || f === PSFR.PRG_COUNT ? this.rd(f) : this.sfr[f];
  }
}

/**
 * Play a host timeline against an emulator and return what the reads saw. Steps:
 * { write: reg, value, size? }, { read: reg }, { code: words, at? }, { delay: cycles },
 * { waitInt: maxCycles } (until INT_REQ), { pin, level } (board drives a pin; null releases).
 * `reg` is a PIOC_SFR name or an offset.
 */
export function piocRunScript(emu, steps) {
  const reg = r => {
    const f = typeof r === 'string' ? PIOC_SFR[r] : r;
    if (!Number.isInteger(f) || f < 0 || f > 0x3F) throw new Error(`PIOC script: no register ${r}`);
    return f;
  };
  const reads = [];
  for (const st of steps) {
    if (st.write !== undefined) emu.hostWrite(reg(st.write), st.value, st.size);
    else if (st.read !== undefined) reads.push(emu.hostRead(reg(st.read)));
    else if (st.code) emu.loadCode(st.code, st.at);
    else if (st.delay !== undefined) emu.run(st.delay);
    else if (st.waitInt !== undefined) emu.runUntil(e => e.sfr[PSFR.SYS_CFG] & 0x80, st.waitInt);
    else if (st.pin !== undefined) { emu.ext[st.pin] = st.level; emu.pins(); }
    else throw new Error(`PIOC script: unknown step ${JSON.stringify(st)}`);
  }
  return reads;
}
