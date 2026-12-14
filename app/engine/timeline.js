// =============================================================================
//  timeline.js — the Waveforms tab's maths, no DOM. Which enabled timers drive what
//  (TRGO -> another timer's ITR, TRGO / CCx -> an ADC or DAC trigger) and what each
//  output pin does over a time window, worked out from PSC, ARR, CCR, the counter
//  mode, the slave mode and the dead time. app/ui/timers.js draws what this returns.
//
//  Times are seconds from 0, where every free-running timer is assumed to start
//  together. A slave keeps a LOCAL time that runs only while it counts: Reset sets it
//  back to 0 on each trigger, Trigger starts it at the first one, Gated runs it while
//  the master's TRGO is high. Between counting segments the outputs hold their level.
// =============================================================================
import { M, S, isEnabled } from './model.js';
import {
  paramValue, paramDefs, paramApplies, activeInstances, channelParamBlocks, channelParamDefs,
  channelParamValue, channelParamRegisterValue, setParam, setChannelParam, adcPair,
} from './params.js';
import { timerFrequency, timerDuty, timerBits, periphClockMhz, timerApplyFrequency, adcTiming } from './clock.js';
import { batch } from './history.js';
import { dmaRequests, dmaParamValue, dmaControllerOn, nvicVectors, adcVector, dmaVector, timerVectorFor } from './resources.js';

// The rate a timer gets when the Waveforms tab switches it on with PSC and ARR untouched.
const TIMER_START_HZ = 1000;

const isTimer = pid => /^TIM\d+$/.test(pid);
// "TIM3 TRGO" (H417) or "TIM1_CC1" (L103) in an ADC/DAC trigger option.
const TRIG_RE = /\b(TIM\d+)[ _](TRGO|CC\d)\b/;
const tsOptions = pid => (paramDefs(pid).find(d => d.key === 'ts') || {}).options || [];
// A param's value, or undefined when the timer has no such param or its `when:` fails.
function liveParam(pid, key) {
  const d = paramDefs(pid).find(x => x.key === key);
  return d && paramApplies(pid, d) ? String(paramValue(pid, key)) : undefined;
}

/** Dead time in ns from DTG and CKD (RM TIMx_BDTR), or null without a dead-time param. */
export function timerDeadtimeNs(pid) {
  const dtg = paramValue(pid, 'deadtime');
  const mhz = periphClockMhz(pid);
  if (dtg === undefined || !mhz) return null;
  const g = Number(dtg);
  const ticks = g < 128 ? g : g < 192 ? (64 + (g & 63)) * 2 : g < 224 ? (32 + (g & 31)) * 8 : (32 + (g & 31)) * 16;
  return Math.round(ticks * Number(paramValue(pid, 'ckd') || 1) * 1e3 / mhz * 1000) / 1000;
}

/**
 * Every enabled TIMx with its rates, PWM channels and slave set-up, and the links
 * between them: `itr` from a master to the slave whose trigger input names it, and
 * `trigger` from a timer to an ADC or DAC whose trigger option names "TIMx TRGO" or
 * "TIMx CCn". `warn` says why a link carries nothing.
 */
export function timerOverview() {
  const timers = Object.keys(M.peripherals).filter(p => isTimer(p) && isEnabled(p)).map(timerInfo);
  return { timers, links: timerLinks(Object.fromEntries(timers.map(t => [t.pid, t]))) };
}

// A slave's mode, trigger input and the master that input names; nulls when it is not a slave.
function slaveOf(pid) {
  const smode = liveParam(pid, 'smode');
  const ts = smode && smode !== 'Disable' ? liveParam(pid, 'ts') : undefined;
  const o = ts && tsOptions(pid).find(x => String(x.name) === ts);
  return { smode: ts ? smode : null, ts: ts || null, master: (o && o.master) || null };
}

function timerInfo(pid) {
  const st = (S.periph[pid] || {}).settings || {};
  const channels = activeInstances(pid).instances.map(r => {
    const choice = String(st[r.setting]);
    const pwm = { 6: 'pwm1', 7: 'pwm2' }[channelParamRegisterValue(pid, r.n, 'ocmode')] || null;
    return {
      n: r.n, choice, pwm, duty: timerDuty(pid, r.n), pulse: Number(channelParamValue(pid, r.n, 'pulse')),
      main: !/only/i.test(choice), comp: /CH\dN/.test(choice),
      mainOn: channelParamValue(pid, r.n, 'outputstate') !== 'Disable',
      compOn: channelParamValue(pid, r.n, 'outputnstate') === 'Enable',
      polarity: channelParamValue(pid, r.n, 'ocpolarity') || 'High',
      npolarity: channelParamValue(pid, r.n, 'ocnpolarity') || 'High',
    };
  });
  const icBlock = channelParamBlocks(pid).find(b => b.struct === 'TIM_ICInitTypeDef');
  const icChannels = icBlock ? activeInstances(pid, icBlock).instances.map(r => ({
    n: r.n,
    choice: String(st[r.setting] || ''),
    polarity: channelParamValue(pid, r.n, 'icpolarity', icBlock) || 'Rising',
    prescaler: channelParamValue(pid, r.n, 'icprescaler', icBlock) || 'DIV1',
    filter: Number(channelParamValue(pid, r.n, 'icfilter', icBlock) || 0),
  })) : [];
  const t = {
    pid, bits: timerBits(pid), f: timerFrequency(pid) || {}, trgo: liveParam(pid, 'trgo'),
    // "Start after init" / MOE (undefined when the part lacks them or start does not apply)
    start: liveParam(pid, 'start'), moe: liveParam(pid, 'moe'),
    opm: /single/i.test(liveParam(pid, 'opm') || ''),
    // an enabled OCx/OCxN pin: the thing MOE gates
    outputs: channels.some(c => !/input/i.test(c.choice) && ((c.main && c.mainOn) || (c.comp && c.compOn))),
    ...slaveOf(pid),
    encoder: st['Encoder Mode'] && st['Encoder Mode'] !== 'Disable' ? String(st['Encoder Mode']) : false,
    encoderMode: liveParam(pid, 'encoder'),
    channels, icChannels, deadtimeNs: timerDeadtimeNs(pid),
  };
  t.moeWarn = t.start === 'Yes' && t.moe === 'No' && t.outputs
    ? `${pid} starts after init with MOE off, so its output pins stay idle until your code calls TIM_CtrlPWMOutputs` : '';
  return t;
}

/** Timers the generated code starts with their outputs held off by MOE; Pinout lists them. */
export const timerMoeWarnings = () => Object.keys(M.peripherals)
  .filter(p => isTimer(p) && isEnabled(p) && liveParam(p, 'start') === 'Yes' && liveParam(p, 'moe') === 'No')
  .map(p => timerInfo(p)).filter(t => t.moeWarn);

/**
 * timerOverview().links on its own. A master's full timerInfo() is worked out only when
 * a link names it (or taken from `byId`), so Pinout's compute() pays nothing without links.
 */
export function timerLinks(byId = {}) {
  const info = m => (m in byId ? byId[m] : (byId[m] = isTimer(m) && M.peripherals[m] && isEnabled(m) ? timerInfo(m) : null));
  // Why a master's event never arrives: the master is off, its TRGO is Reset, TRGO is an
  // OCxREF that never toggles, or a CCn whose channel is unset or whose pulse is past ARR.
  const why = (m, ev) => {
    const t = info(m);
    if (!t) return `${m} is not enabled`;
    const oc = ev === 'TRGO' ? /^OC(\d)REF$/.exec(t.trgo || '') : /^CC(\d)$/.exec(ev);
    if (ev === 'TRGO' && (!t.trgo || t.trgo === 'Reset')) return `${m} TRGO is Reset, so it sends nothing`;
    if (!oc) return '';
    const n = Number(oc[1]), c = t.channels.find(x => x.n === n);
    const what = ev === 'TRGO' ? `TRGO is OC${n}REF` : `CC${n}`;
    if (!c) return `${m} ${what} but CH${n} is not configured, so it never ${ev === 'TRGO' ? 'toggles' : 'fires'}`;
    if (/input/i.test(c.choice)) return ev === 'TRGO' ? `${m} TRGO is OC${n}REF but CH${n} is an input, so it never toggles` : '';
    if (ev === 'TRGO' && c.duty !== null && (c.duty <= 0 || c.duty >= 100)) return `${m} TRGO is OC${n}REF at ${c.duty}% duty, so it never toggles`;
    if (ev !== 'TRGO' && t.f.period !== undefined && c.pulse > t.f.period) return `${m} CH${n} pulse ${c.pulse} is above ARR ${t.f.period}, so CC${n} never matches`;
    return '';
  };
  // "TIM3 → TIM2 → TIM3" when following masters back from `p` comes round to `p`.
  const loop = p => {
    const path = [p];
    for (let m = info(p).master; m && info(m) && path.length <= 64; m = info(m).master) {
      path.unshift(m);
      if (m === p) return `${path.join(' → ')} is a loop, check that it is intended`;
    }
    return '';
  };
  // The generated code starts one end of a link but not the other (a Trigger slave has no Start)
  const startGap = (m, s) => {
    const a = info(m), b = info(s);
    if (!a || !b || a.start === undefined || b.start === undefined || a.start === b.start) return '';
    return a.start === 'Yes' ? `${m} starts after init but ${s} does not, so ${s} does not count until your code starts it`
      : `${s} starts after init but ${m} does not, so no TRGO arrives until your code starts ${m}`;
  };
  const links = [];
  for (const pid of Object.keys(M.peripherals)) {
    const t = isTimer(pid) && isEnabled(pid) && (byId[pid] || slaveOf(pid));
    if (t && t.master) links.push({ kind: 'itr', from: t.master, to: pid, event: 'TRGO', label: `${t.ts.split(' ')[0]} · ${t.smode}`, warn: why(t.master, 'TRGO') || loop(pid) || startGap(t.master, pid) });
  }
  const scan = (v, to, pid, key, n) => {
    const m = TRIG_RE.exec(String(v));
    if (m) links.push({ kind: 'trigger', from: m[1], to, pid, key, n, event: m[2], label: String(v).trim(), warn: why(m[1], m[2]) });
  };
  for (const pid of Object.keys(M.peripherals)) {
    if (isTimer(pid) || !isEnabled(pid)) continue;
    for (const d of paramDefs(pid)) if (d.options && paramApplies(pid, d)) scan(paramValue(pid, d.key), pid, pid, d.key);
    for (const r of activeInstances(pid).instances) {
      for (const d of channelParamDefs(pid)) if (d.options) scan(channelParamValue(pid, r.n, d.key), `${pid} ch${r.n}`, pid, d.key, r.n);
    }
  }
  return links;
}

/**
 * The timer event that starts an ADC's regular sequence and how often it fires, or null
 * when no applicable trigger option names a timer (software, EXTI pin). `hz` is null,
 * with `why`, when the timer is off or its TRGO is not a periodic event. A CCx match
 * fires twice per period in a centre-aligned mode (once counting up, once down).
 */
export function adcTrigger(pid) {
  for (const d of paramDefs(pid)) {
    // The injected group's own trigger (jtrig) does not start the regular sequence.
    if (!d.options || d.deps.some(x => x.kind === 'injected') || !paramApplies(pid, d)) continue;
    const out = timerTriggerRate(String(paramValue(pid, d.key)));
    if (out) return { key: d.key, ...out };
  }
  return null;
}

// How often a "TIMx TRGO" / "TIMx CCn" trigger option fires, or null when it names no timer.
function timerTriggerRate(label) {
  const m = TRIG_RE.exec(label);
  if (!m) return null;
  const [, timer, event] = m, out = { label, timer, event, hz: null, why: '' };
  const f = M.peripherals[timer] && isEnabled(timer) ? timerFrequency(timer) : null;
  if (!f || !f.hzExact) { out.why = f ? `${timer} has no known rate` : `${timer} is not enabled`; return out; }
  const cc = f.hzExact * (f.mode === 'center' ? 2 : 1);
  const trgo = event === 'TRGO' ? liveParam(timer, 'trgo') : null;
  out.hz = event !== 'TRGO' ? cc : trgo === 'Update' ? f.updateHzExact
    : /REF$/.test(trgo || '') ? f.hzExact : /^Compare/.test(trgo || '') ? cc : null;
  if (!out.hz) out.why = `${timer} TRGO is ${trgo || 'not set'}, which is not a periodic event`;
  return out;
}

// ---- writers for the Waveforms tab: each is one undo step ----

// The pin-free choice that switches a timer on: "Time base: Enabled (no pins)", or
// TIM6/7's "Mode: Enabled". null on parts whose timers only come on with a channel.
function enableChoice(pid) {
  for (const s of M.peripherals[pid].settings || []) {
    const c = s.type !== 'checkboxes' && (s.choices || []).find(x => /^Enabled\b/.test(x.name));
    if (c) return [s.name, c.name];
  }
  return null;
}
/** Timers that are off and can be switched on without pins. */
export const timerSwitchable = () => Object.keys(M.peripherals).filter(p => isTimer(p) && !isEnabled(p) && enableChoice(p));

export function timerEnable(pid) {
  const c = enableChoice(pid);
  if (!c) throw new Error(`${pid} has no pin-free mode; pick a channel mode for it in Pinout & Configuration`);
  // setSetting() lives in engine.js, which imports this file; inside batch() its record() would be a no-op anyway.
  batch(`${pid} ${c[0]}`, () => {
    S.periph[pid].settings[c[0]] = c[1];
    // the YAML default (often PSC 0, ARR 65535) is a rate nobody picks; one the user set is kept
    const untouched = ['prescaler', 'period'].every(k => {
      const d = paramDefs(pid).find(x => x.key === k);
      return d && String(paramValue(pid, k)) === String(d.default);
    });
    if (untouched) timerApplyFrequency(pid, TIMER_START_HZ);
  });
}

/**
 * Point a slave's trigger input at `ts` (a `ts` option name; '' unlinks it) in slave
 * mode `mode` (default: keep the current one, else Trigger). Switches the slave and an
 * ITR master on if they are off, and moves a master's TRGO off Reset to Update.
 */
export function timerSetTrigger(slave, ts, mode) {
  const opt = ts ? tsOptions(slave).find(o => String(o.name) === ts) : null;
  if (ts && !opt) throw new Error(`${slave} has no trigger input "${ts}"`);
  const sm = paramDefs(slave).find(d => d.key === 'smode');
  if (!sm) throw new Error(`${slave} has no slave mode`);
  if (!paramApplies(slave, sm)) throw new Error(`${slave} is an encoder, which has no slave mode; set its Encoder Mode to Disable first`);
  if (ts && !isEnabled(slave) && !enableChoice(slave)) throw new Error(`${slave} is off and has no pin-free mode to switch it on`);
  const m = opt && opt.master, cur = liveParam(slave, 'smode');
  batch(ts ? `${slave} ← ${m || ts}` : `${slave} slave mode off`, () => {
    if (!ts) { setParam(slave, 'smode', 'Disable'); return; }
    if (!isEnabled(slave)) timerEnable(slave);
    if (m && !isEnabled(m) && enableChoice(m)) timerEnable(m);
    setParam(slave, 'smode', mode || (cur && cur !== 'Disable' ? cur : 'Trigger'));
    setParam(slave, 'ts', ts);
    if (m && liveParam(m, 'trgo') === 'Reset') setParam(m, 'trgo', 'Update');
  });
}

/**
 * Everything `master` could drive: each other timer whose trigger input lists it, and
 * each trigger option of an enabled ADC/DAC (or one of its channels) that names it.
 */
export function timerDriveTargets(master) {
  const out = [];
  for (const pid of Object.keys(M.peripherals)) {
    if (isTimer(pid)) {
      const o = pid !== master && tsOptions(pid).find(x => x.master === master);
      if (o) out.push({ kind: 'itr', to: pid, ts: String(o.name), label: isEnabled(pid) ? pid : `${pid} (switches it on)` });
      continue;
    }
    if (!isEnabled(pid)) continue;
    const add = (to, d, n) => {
      for (const o of d.options || []) {
        const r = TRIG_RE.exec(String(o.name));
        if (r && r[1] === master) out.push({ kind: 'trigger', to, pid, key: d.key, n, value: o.name, label: `${to} ← ${o.name}` });
      }
    };
    for (const d of paramDefs(pid)) if (paramApplies(pid, d)) add(pid, d);
    for (const r of activeInstances(pid).instances) for (const d of channelParamDefs(pid)) add(`${pid} ch${r.n}`, d, r.n);
  }
  return out;
}

/** Make one of timerDriveTargets(master) real. */
export function timerDrive(master, t) {
  if (t.kind === 'itr') return timerSetTrigger(t.to, t.ts);
  batch(`${master} → ${t.to}`, () => {
    if (t.n) setChannelParam(t.pid, t.n, t.key, t.value); else setParam(t.pid, t.key, t.value);
    if (TRIG_RE.exec(String(t.value))[2] === 'TRGO' && liveParam(master, 'trgo') === 'Reset') setParam(master, 'trgo', 'Update');
  });
}

/** Undo one of timerOverview().links: the slave's mode off, or the ADC/DAC trigger back to its default. */
export function timerUnlink(l) {
  if (l.kind === 'itr') return timerSetTrigger(l.to, '');
  const d = (l.n ? channelParamDefs : paramDefs)(l.pid).find(x => x.key === l.key);
  batch(`${l.from} ↛ ${l.to}`, () => {
    if (l.n) setChannelParam(l.pid, l.n, l.key, d.default); else setParam(l.pid, l.key, d.default);
  });
}

/** What "Start all" would switch on: a timer not started, or outputs MOE holds off. */
export const timerStartPending = t => t.start === 'No' || (t.moe === 'No' && t.outputs);

/** "Start all": each enabled timer starts after init and MOE opens its outputs. One undo step. */
export function timerStartAll() {
  const ts = Object.keys(M.peripherals).filter(p => isTimer(p) && isEnabled(p)).map(timerInfo);
  batch('Start all timers', () => {
    for (const t of ts) {
      if (t.start === 'No') setParam(t.pid, 'start', 'Yes');
      if (t.moe === 'No' && t.outputs) setParam(t.pid, 'moe', 'Yes');
    }
  });
}

// ---- interval helpers: a signal is a sorted list of [start, end) high intervals ----

function merge(iv) {
  const out = [];
  for (const [a, b] of iv.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1e-15) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}
function invert(iv, W) {
  const out = []; let t = 0;
  for (const [a, b] of iv) { if (a > t) out.push([t, a]); t = b; }
  if (t < W) out.push([t, W]);
  return out;
}
// A rising edge waits `dt`; the window start is not an edge.
const delayRise = (iv, dt) => dt ? iv.map(([a, b]) => [a > 0 ? a + dt : a, b]).filter(([a, b]) => b > a) : iv;

// OCxREF's high share of one period, as fractions: PWM mode 1 is active while the
// counter is below CCR, so at the start counting up, at the end counting down and
// around both ends centre-aligned; PWM mode 2 is the complement.
function refFractions(mode, pwm, duty) {
  const d = duty / 100;
  const at = pwm === 'pwm2' ? { up: 'end', down: 'start', center: 'middle' }[mode] : { up: 'start', down: 'end', center: 'edges' }[mode];
  return {
    start: [[0, d]], end: [[1 - d, 1]], middle: [[(1 - d) / 2, (1 + d) / 2]], edges: [[0, d / 2], [1 - d / 2, 1]],
  }[at || 'start'].filter(([a, b]) => b > a);
}
const levelAt = (fr, T, tau) => { const x = (tau / T) % 1; return fr.some(([a, b]) => a <= x && x < b); };

// Global high intervals of a periodic local-time signal, holding the level between segments.
function playSegments(segs, fr, T, W) {
  const out = []; let prev = 0, frozen = 0;
  for (const [t0, t1, tau0] of segs) {
    if (t0 > prev && levelAt(fr, T, frozen)) out.push([prev, t0]);
    const tau1 = tau0 + (t1 - t0);
    for (let k = Math.floor(tau0 / T); k * T < tau1; k++) {
      for (const [a, b] of fr) {
        const s = Math.max(tau0, (k + a) * T), e = Math.min(tau1, (k + b) * T);
        if (e > s) out.push([t0 + s - tau0, t0 + e - tau0]);
      }
    }
    frozen = tau1; prev = t1;
  }
  if (prev < W && levelAt(fr, T, frozen)) out.push([prev, W]);
  return merge(out);
}
// Global times of local events at k*P + off (k >= 0, off in [0, P)), first one at > 0 local time.
function playEvents(segs, P, off) {
  const out = [];
  for (const [t0, t1, tau0] of segs) {
    const tau1 = tau0 + (t1 - t0);
    for (let k = Math.max(0, Math.floor((tau0 - off) / P)); k * P + off <= tau1; k++) {
      const tau = k * P + off;
      if (tau > tau0 && tau > 0) out.push(t0 + tau - tau0);
    }
  }
  return out;
}

const MAX_PERIODS = 20000;     // more than this in the window is a solid band on screen anyway

/**
 * Every enabled timer's signals over [0, W] seconds: update events, its TRGO and
 * each PWM output pin (CHx after polarity, CHxN after dead time and polarity).
 * `note` replaces the waves when the rate is unknown or too dense to draw.
 */
export function timerTimeline(W) {
  const ov = timerOverview();
  const byId = Object.fromEntries(ov.timers.map(t => [t.pid, t]));
  const sim = {};
  const run = (pid, stack = []) => {
    if (sim[pid]) return sim[pid];
    const t = byId[pid], f = t.f;
    const r = { pid, updates: [], trgo: { edges: [], high: [] }, channels: [], segs: [[0, W, 0]], note: '' };
    if (!f.hz) { r.note = f.clockNote || 'counter clock unknown'; return (sim[pid] = r); }
    const T = 1 / f.hzExact, Tu = 1 / f.updateHzExact;
    if (W / T > MAX_PERIODS) { r.note = `${Math.round(W / T)} periods in this window`; r.dense = true; return (sim[pid] = r); }
    const m = t.master && byId[t.master] && !stack.includes(t.master) ? run(t.master, [...stack, pid]) : null;
    if (t.smode && t.master && !m) r.note = byId[t.master] ? 'master loop, drawn free-running' : `${t.master} is not enabled, drawn free-running`;
    if (t.smode && m && m.note) r.note = `${t.master}: ${m.note}, drawn free-running`;
    if (m && !m.note) {
      const e = m.trgo.edges.filter(x => x < W);
      if (t.smode === 'Reset') r.segs = [0, ...e.filter(x => x > 0), W].slice(0, -1).map((a, i, arr) => [a, i + 1 < arr.length ? arr[i + 1] : W, 0]);
      else if (t.smode === 'Trigger') r.segs = e.length ? [[e[0], W, 0]] : [];
      else if (t.smode === 'Gated') { let acc = 0; r.segs = m.trgo.high.map(([a, b]) => { const s = [a, b, acc]; acc += b - a; return s; }); }
    }
    // RM: One-Pulse Mode clears CEN on the first update event, stopping the counter after one update period.
    if (t.opm) {
      r.segs = r.segs.map(([a, b, tau0]) => [a, Math.min(b, a + Tu), tau0]);
      r.opmStop = r.segs.length ? r.segs.at(-1)[1] : 0;
    }
    r.start = r.segs.length ? r.segs[0][0] : null;
    r.updates = playEvents(r.segs, Tu, 0);
    // RM: a Reset-mode trigger also generates an update event.
    if (t.smode === 'Reset') r.updates = [...r.updates, ...r.segs.slice(1).map(s => s[0])].sort((a, b) => a - b);
    const dt = (t.deadtimeNs || 0) * 1e-9;
    const refs = {};
    for (const c of t.channels) {
      if (!c.pwm || c.duty === null) continue;
      const fr = refFractions(f.mode, c.pwm, c.duty);
      const ref = playSegments(r.segs, fr, T, W);
      refs[c.n] = ref;
      const outs = [];
      const useDt = c.comp ? dt : 0;
      if (c.main) {
        const hi = delayRise(ref, useDt);
        outs.push({ sig: `CH${c.n}`, on: c.mainOn, high: c.mainOn ? (c.polarity === 'Low' ? invert(hi, W) : hi) : [] });
      }
      if (c.comp) {
        const hi = delayRise(invert(ref, W), useDt);
        outs.push({ sig: `CH${c.n}N`, on: c.compOn, high: c.compOn ? (c.npolarity === 'Low' ? invert(hi, W) : hi) : [] });
      }
      r.channels.push({ n: c.n, duty: c.duty, outs });
    }
    // TRGO: what a slave, ADC or DAC sees. Update and Compare pulse are one-tick pulses.
    const tick = 1 / (f.clockMhz * 1e6);
    const pulses = ts => ({ edges: ts, high: ts.map(x => [x, x + tick]) });
    // CCn events: when the counter meets CCRn (twice a period centre-aligned); none past ARR
    r.ccAt = n => {
      const A = f.period, c = Number(channelParamValue(pid, n, 'pulse') || 0);
      if (c > A) return [];
      const offs = f.mode === 'center' ? [c / (2 * A), 1 - c / (2 * A)] : [f.mode === 'down' ? (A - c) / (A + 1) : c / (A + 1)];
      return offs.flatMap(o => playEvents(r.segs, T, o * T)).sort((a, b) => a - b);
    };
    // CNT at time x: the local time of the segment that holds x, frozen after it (Gated, stopped)
    r.cntAt = x => {
      let tau = 0;
      for (const [t0, t1, tau0] of r.segs) { if (x < t0) break; tau = tau0 + Math.min(x, t1) - t0; }
      const A = f.period, p = (tau / T) % 1, up = Math.min(Math.floor(p * (A + 1)), A);
      return f.mode === 'center' ? Math.round((p < 0.5 ? p : 1 - p) * 2 * A) : f.mode === 'down' ? A - up : up;
    };
    const trgo = t.trgo || 'Reset';
    if (trgo === 'Update') r.trgo = pulses(r.updates);
    else if (trgo === 'Enable') r.trgo = r.start === null ? r.trgo : { edges: [r.start], high: [[r.start, W]] };
    else if (trgo === 'Compare pulse') r.trgo = pulses(r.ccAt(1));
    else if (/^OC(\d)REF$/.test(trgo)) {
      const ref = refs[trgo[2]] || [];
      r.trgo = { edges: ref.map(i => i[0]), high: ref };
    }
    return (sim[pid] = r);
  };
  const timers = ov.timers.map(t => ({ ...t, sim: run(t.pid) }));
  const adcs = Object.keys(M.peripherals).filter(p => M.peripherals[p].adc && isEnabled(p)).map(p => adcLane(p, sim, W)).filter(Boolean);
  const dacs = dacLanes(sim, W), dmas = dmaLanes(adcs, dacs, sim, byId, W);
  const irqs = irqLanes(adcs, dmas, timers, W);
  const ratedIrqs = irqs.filter(l => l.load !== null);
  const totalLoad = ratedIrqs.reduce((acc, l) => acc + l.load, 0);
  const lostCount = irqs.reduce((acc, l) => acc + l.lost.length, 0);
  const irqSummary = { totalLoad, ratedCount: ratedIrqs.length, lostCount, overloaded: totalLoad >= 1 };
  return { W, links: ov.links, timers, adcs, dacs, dmas, irqs, irqSummary };
}

/**
 * Each enabled vector with a source drawn above: TIM update/CC, ADC EOC / JEOC (EOCIE / JEOCIE on)
 * and DMA HT / TC. With the vector's ISR time from NVIC Settings, each request runs the handler for
 * that long; requests that arrive while it runs set their flag, and the next run serves every
 * pending flag. A request whose flag is still pending is lost. `load` is the CPU share.
 * shortcut: other vectors and nesting by priority are not modelled; upgrade with a CPU-time model.
 */
function irqLanes(adcs, dmas, timers, W) {
  const out = [], vectors = nvicVectors();
  const yes = (pid, k) => String(paramValue(pid, k)) === 'Yes';
  for (const v of vectors.filter(x => x.enabled)) {
    const src = [], events = [];
    const add = (label, ts) => { src.push(label); for (const t of ts) events.push([t, label]); };
    for (const t of timers) {
      if (t.sim.note) continue;
      if (yes(t.pid, 'it_update') && timerVectorFor(t.pid, 'up', vectors)?.name === v.name) {
        add(`${t.pid} UP`, t.sim.updates);
      }
      if (timerVectorFor(t.pid, 'cc', vectors)?.name === v.name) {
        for (const ch of t.channels || []) {
          if (/input/i.test(ch.choice)) continue;
          if (!yes(t.pid, `it_cc${ch.n}`)) continue;
          if (Number(channelParamValue(t.pid, ch.n, 'pulse') || 0) > t.f.period) continue;
          add(`${t.pid} CC${ch.n}`, t.sim.ccAt(ch.n));
        }
      }
    }
    for (const a of adcs) {
      if (a.note || adcVector(a.pid, vectors)?.name !== v.name) continue;
      if (yes(a.pid, 'eocie')) add(`${a.pid} EOC`, a.ends);
      if (a.jtrigger && yes(a.pid, 'jeocie')) add(`${a.pid} JEOC`, a.jends);
    }
    for (const d of dmas) {
      if (d.note || !d.n || dmaVector(d.channel, vectors)?.name !== v.name) continue;
      if (d.n >= 2 && dmaParamValue(d.id, 'htie') === true) add(`${d.request} HT`, d.ht);
      if (dmaParamValue(d.id, 'tcie') === true) add(`${d.request} TC`, d.tc);
    }
    if (!src.length) continue;
    events.sort((a, b) => a[0] - b[0]);
    const isr = v.isr_us ? v.isr_us * 1e-6 : null;
    const lane = { name: v.name, handler: v.handler, src, events, isr, runs: [], lost: [], load: null, note: '' };
    if (events.length > MAX_PERIODS) { lane.note = `${events.length} interrupt requests in this window`; lane.dense = true; }
    else if (isr) {
      let end = -Infinity;
      const pend = new Set(), run = t => { lane.runs.push([t, t + isr]); end = t + isr; pend.clear(); };
      for (const [t, s] of events) {
        while (pend.size && end <= t) run(end);
        if (t >= end) run(t);
        else if (pend.has(s)) lane.lost.push([t, s]);
        else pend.add(s);
      }
      if (pend.size) run(end);
      lane.load = lane.runs.reduce((acc, [a, b]) => acc + Math.max(0, Math.min(b, W) - a), 0) / W;
    }
    out.push(lane);
  }
  return out;
}

// A TIMx_UP / TIMx_CHn DMA request as a lane source: update events, or CCn compare matches
// (on the update events instead when CCDS = 1).
// shortcut: input-capture channels are not modelled; upgrade with a capture-edge source.
function timerDmaSource(request, sim, byId) {
  const m = /^(TIM\d+)_(?:UP|CH(\d))$/.exec(request);
  const s = m && sim[m[1]];
  if (!s) return null;
  const [, pid, n] = m, k = Number(n), onUp = !n || liveParam(pid, 'ccds') === 'Update event';
  const src = { pid: n ? `${pid} CC${n}${onUp ? ' (CCDS: on update)' : ''}` : `${pid} update`, note: s.note, events: [], rate: null };
  if (s.note) return src;
  const ch = n && byId[pid].channels.find(c => c.n === k);
  if (ch && /input/i.test(ch.choice)) src.note = `CH${n} is an input capture; its transfers follow the captured edges, not drawn`;
  else if (n && !onUp && Number(channelParamValue(pid, k, 'pulse') || 0) > byId[pid].f.period) src.note = `CCR${n} is above ARR, so CC${n} never fires`;
  else {
    src.events = onUp ? s.updates : s.ccAt(k);
    src.rate = onUp ? byId[pid].f.updateHzExact : timerTriggerRate(`${pid} CC${n}`).hz;
  }
  return src;
}

const DMA_BYTES = { Byte: 1, 'Half Word': 2, Word: 4, '256-bit': 32 };

/**
 * Each DMA request whose source has a lane, over [0, W]: one transfer per ADC conversion
 * (at its end), per DAC trigger, per timer update (TIMx_UP) or per CCn match (TIMx_CHn).
 * With a buffer length `n`, `ht` and `tc` are the half- and full-transfer points; in
 * Normal mode the channel stops at the first TC (`stop`) and `after` counts the source
 * events it no longer moves. `rate` is transfers/s.
 * shortcut: the bus arbitration delay is drawn as 0; upgrade with a scope capture.
 */
function dmaLanes(adcs, dacs, sim, byId, W) {
  const out = [];
  for (const r of dmaRequests().filter(r => dmaControllerOn(r.channel))) {
    const ch = (/(\d+)$/.exec(r.request) || [])[1];
    const src = adcs.find(a => a.pid === r.request) || dacs.find(a => a.pid === `${r.owner} ch${ch}`)
      || timerDmaSource(r.request, sim, byId);
    if (!src) continue;
    const n = Number(dmaParamValue(r.id, 'count')) || 0, circ = dmaParamValue(r.id, 'mode') === 'Circular';
    const lane = { id: r.id, request: r.request, channel: r.channel, src: src.pid, n, circ, rate: src.rate ?? src.hz ?? null,
      bytes: DMA_BYTES[dmaParamValue(r.id, 'psize')] || null, xfers: [], ht: [], tc: [], stop: null, after: 0, note: '' };
    if (src.note) lane.note = `${src.pid}: ${src.note}`;
    else {
      const ev = (src.convs ? src.convs.filter(c => !c[4]).map(c => c[2]) : src.triggers || src.events).filter(t => t < W);
      for (const [i, t] of ev.entries()) {
        const k = i + 1, m = circ && n ? (k - 1) % n + 1 : k;
        lane.xfers.push(t);
        if (n >= 2 && m === Math.floor(n / 2)) lane.ht.push(t);
        if (n && m === n) lane.tc.push(t);
        if (n && !circ && k === n) { lane.stop = t; lane.after = ev.length - k; break; }
      }
    }
    out.push(lane);
  }
  return out;
}

/**
 * Each timer-triggered DAC channel over [0, W]: the trigger times and, for a triangle
 * wave, the counter after each one (`steps` as [t, value], 0..amp and back, so one wave
 * is 2*amp triggers). Software, EXTI and no trigger get no lane, like the ADC.
 * shortcut: the 3 HB clocks from trigger to DOR are drawn as 0 and noise values are
 * not modelled (the RM's LFSR figure is unreadable); upgrade with a scope capture.
 */
function dacLanes(sim, W) {
  const out = [];
  for (const pid of Object.keys(M.peripherals)) {
    if (!isEnabled(pid) || !channelParamDefs(pid).some(d => d.key === 'wave')) continue;
    for (const r of activeInstances(pid).instances) {
      const tr = timerTriggerRate(String(channelParamValue(pid, r.n, 'trigger')));
      if (!tr) continue;
      const wave = String(channelParamValue(pid, r.n, 'wave'));
      const amp = wave === 'None' ? 0 : Number((/amplitude (\d+)/.exec(String(channelParamValue(pid, r.n, 'lfsr_mask'))) || [])[1]) || 0;
      const lane = { pid: `${pid} ch${r.n}`, trigger: tr.label, hz: tr.hz, wave, amp, triggers: [], steps: [], note: '' };
      if (wave === 'Triangle' && tr.hz && amp) lane.waveHz = tr.hz / (2 * amp);
      const s = sim[tr.timer];
      if (!s) lane.note = tr.why;
      else if (s.note) lane.note = `${tr.timer}: ${s.note}`;
      else if (!tr.hz) lane.note = tr.why;
      else {
        lane.triggers = s.trgo.edges.filter(e => e < W);
        if (wave === 'Triangle' && amp) {
          let v = 0, dir = 1;
          for (const e of lane.triggers) {
            v += dir;
            if (v >= amp) dir = -1; else if (v <= 0) dir = 1;
            lane.steps.push([e, v]);
          }
        }
      }
      out.push(lane);
    }
  }
  return out;
}

/**
 * What a timer-triggered ADC does over [0, W]: each conversion as [start, end of sampling,
 * end of conversion, channel], `ends` where a sequence finishes (EOC with scan), and `missed`
 * triggers that arrive while it is still converting. null when neither group has a timer
 * trigger. The injected group is drawn in `jconvs`/`jtriggers`/`jmissed`, started by its own
 * timer (jtrig) or, with JAUTO, after each regular sequence. Per the RM (ADC "Trigger
 * injection"), an injected trigger resets the regular conversion in progress, kept in `convs`
 * cut short with a 5th element true, and that channel is converted again after the injected
 * sequence; a regular trigger during an injected sequence waits for it.
 * shortcut: the trigger-to-sample latency (a few ADC clocks) and the 1-2 ADC clocks JAUTO
 * inserts between groups are drawn as 0, a trigger during its own group's conversion as
 * lost, which the RM does not state, and `rate` ignores time taken by injected sequences;
 * upgrade with a scope capture.
 * In a dual mode with a regular group (RM 11.2.7) the slave follows the master's trigger;
 * interleaved modes start the master 7 (fast) or 14 (slow) ADC clocks after the slave, and
 * slow interleaved restarts each ADC every 28 clocks without CONT. `dual` names the mode
 * and `pairHz` is the pair's combined sample rate in an interleaved mode, on the master.
 * The injected group in a dual mode runs on the master's jtrig: injected simultaneous
 * (1, 3, 4, 5) starts both groups on each trigger, alternate trigger (2, 9) gives the
 * first to ADC1, the next to ADC2 (one rank each with JDISCEN), and a trigger during
 * either sequence is ignored (RM 11.2.7 6-8). In mode 2 the other ADC's injected
 * sequence also stops this regular group, drawn like a reset.
 * shortcut: the regular-only dual modes (6, 7, 8) draw no injected group, and 3/4, which
 * the RM does not describe, are drawn like 1; model them if a part documents them.
 */
function adcLane(pid, sim, W) {
  const pair = adcPair(pid);
  const jm = pair && pair.dual && [pair.master, pair.slave].every(p => S.periph[p].settings.Mode === pair.dual) ? pair.mode : null;
  const dm = [5, 9].includes(jm) ? null : jm;   // 5, 9: injected group only
  const jAlt = [2, 9].includes(jm), jPair = jAlt || [1, 3, 4, 5].includes(jm);
  const srcPid = dm ? pair.master : pid;
  const tr = adcTrigger(srcPid);
  const has = (p, key) => paramDefs(p).find(d => d.key === key && paramApplies(p, d));
  const on = key => !dm && has(pid, key);
  const jauto = !jPair && !!has(pid, 'jauto') && paramValue(pid, 'jauto') === true;
  // JAUTO needs the injected external trigger off (RM); Validate says so, the drawing follows JAUTO
  const jsrc = jPair ? pair.master : pid;
  const jtr = !jauto && (jPair ? has(jsrc, 'jtrig') && (jm === 2 || has(pid, 'jtrig')) : has(pid, 'jtrig')) ? timerTriggerRate(String(paramValue(jsrc, 'jtrig'))) : null;
  const slow = dm === 8 || dm === 4, fast = dm === 7 || dm === 3;
  const yes = k => !!on(k) && String(paramValue(pid, k)) === 'Yes';
  // DISCEN: each trigger converts the next DISCNUM ranks; JDISCEN: the next injected rank (RM)
  const disc = yes('disc'), jdiscOf = p => !jauto && !!has(p, 'jdisc') && String(paramValue(p, 'jdisc')) === 'Yes', jdisc = jdiscOf(pid);
  const contDef = paramDefs(srcPid).find(d => d.sdk_field === 'ADC_ContinuousConvMode');
  const contOn = slow || (!!contDef && paramApplies(srcPid, contDef) && paramValue(srcPid, contDef.key) === true);
  // shortcut: the RM does not say what CONT does with DISCEN, drawn as triggered only; model it if a part documents it
  const cont = contOn && !disc;
  const trigDef = paramDefs(srcPid).find(d => d.sdk_field === 'ADC_ExternalTrigConv' && paramApplies(srcPid, d));
  const trigOpt = trigDef?.options?.find(o => String(o.name) === String(paramValue(srcPid, trigDef.key)));
  const swCont = !tr && cont && trigOpt?.sdk === 'ADC_ExternalTrigConv_None';
  if (!tr && !jtr && !swCont) return null;
  const t = adcTiming(pid);
  if (swCont && !jtr && (!t || !t.perChannel.length)) return null;
  const via = p => p !== pid ? ` via ${p}` : '';
  const lane = { pid, trigger: (!tr ? 'software start' : tr.label) + via(srcPid), hz: tr ? tr.hz : null,
    triggers: [], missed: [], convs: [], ends: [], note: '',
    jtrigger: jtr ? jtr.label + via(jsrc) : jauto && (tr || swCont) ? 'JAUTO' : null, jtriggers: [], jmissed: [], jconvs: [], jends: [] };
  if (jm) lane.dual = pair.modeName;
  const s = tr && sim[tr.timer], js = jtr && sim[jtr.timer];
  for (const [x, y] of [[tr, s], [jtr, js]]) {
    if (!x) continue;
    if (!y) { lane.note = x.why; return lane; }
    if (y.note) { lane.note = `${x.timer}: ${y.note}`; return lane; }
  }
  if (!t) { lane.note = 'ADC clock unknown'; return lane; }
  const P = tr || swCont ? t.perChannel : [], J = jtr || jauto ? t.perInjected : [];
  if (!P.length && !(jtr && J.length)) { lane.note = 'no channel is ticked'; return lane; }
  const hz = t.clockMhz * 1e6, sar = M.peripherals[pid].adc.sar_cycles;
  const off = pid === pair?.master && (slow || fast) ? (slow ? 14 : 7) / hz : 0, period = slow ? 28 / hz : 0;
  if (pid === pair?.master && (slow || fast)) {
    lane.pairHz = slow ? hz / 14 : cont ? 2 * hz / (P[0].samplingCycles + sar) : tr && tr.hz && 2 * tr.hz;
  }
  // Conversions per second by the loop's own rules: a trigger that lands while busy is lost.
  const n = P.length, dn = disc ? Math.min(n, Math.max(1, Number(paramValue(pid, 'discnum')) || 1)) : n;
  const seq = P.slice(0, dn).reduce((a, c) => a + c.samplingCycles + sar, 0) / hz;
  if (n) lane.rate = period ? n / period : cont ? n / seq : tr.hz && n * tr.hz / Math.ceil(n / dn) / Math.max(1, Math.ceil((off + seq) * tr.hz - 1e-9));
  if (disc && n) lane.disc = `discontinuous ×${dn}${contOn ? ', CONT not drawn' : ''}`;
  if (jdisc && J.length) lane.jdisc = 'injected discontinuous';
  const edgesOf = (x, y) => !x ? [] : x.event === 'TRGO' ? y.trgo.edges : y.ccAt(Number(x.event.slice(2)));
  const edges = n ? (swCont ? [0] : edgesOf(tr, s)) : [];
  let jedges = edgesOf(jtr, js);
  // Alternate trigger: a pre-pass over the pair decides whose turn each trigger is
  const jPause = new Map();
  if (jAlt) {
    const sides = [pair.master, pair.slave].map(p => {
      const tt = adcTiming(p);
      return { J: tt && has(p, 'jtrig') ? tt.perInjected : [], hz: tt ? tt.clockMhz * 1e6 : Infinity, sar: M.peripherals[p].adc.sar_cycles, disc: jdiscOf(p), k: 0 };
    });
    const me = pid === pair.master ? 0 : 1, mine = [];
    let turn = 0, until = -Infinity;
    for (const e of jedges) {
      if (e >= W) break;
      if (e < until) { lane.jmissed.push(e); continue; }
      const sd = sides[turn], i = sd.k++ % sd.J.length, cs = sd.disc ? sd.J.slice(i, i + 1) : sd.J;
      until = e + cs.reduce((a, c) => a + c.samplingCycles + sd.sar, 0) / sd.hz;
      if (turn === me) mine.push(e);
      else if (dm) { mine.push(e); jPause.set(e, until); }
      turn ^= 1;
    }
    jedges = mine;
  }
  let ji = 0, jBusy = -Infinity, jk = 0, k = 0;
  const jRun = j => {                 // one injected sequence from j, or lost while the last one runs
    if (j < jBusy) { lane.jmissed.push(j); return; }
    if (jPause.has(j)) { jBusy = jPause.get(j); return; }   // the other ADC's turn stops this regular group too
    if (jtr) lane.jtriggers.push(j);
    let x = j;
    for (const c of jdisc ? [J[jk++ % J.length]] : J) {
      const b = x + c.samplingCycles / hz, d = b + sar / hz;
      lane.jconvs.push([x, b, d, c.sig]);
      x = d;
    }
    if (J.length && (!jdisc || jk % J.length === 0)) lane.jends.push(x);   // JEOC: the whole injected group
    jBusy = x;
  };
  const jUntil = u => { while (ji < jedges.length && jedges[ji] < Math.min(u, W)) jRun(jedges[ji++]); };
  let busy = -Infinity;
  for (const e of edges) {
    if (e >= W) break;
    if (e < busy) { lane.missed.push(e); continue; }
    jUntil(e);
    if (tr) lane.triggers.push(e);
    let x = Math.max(e + off, jBusy);
    jUntil(x);
    do {
      const x0 = x;
      let i = k;
      for (const stop = Math.min(k + dn, n); i < stop;) {
        const c = P[i], b = x + c.samplingCycles / hz, d = b + sar / hz, j = jedges[ji];
        if (ji < jedges.length && j < d && j < W) {
          ji++;
          if (j > x) lane.convs.push([x, Math.min(b, j), j, c.sig, true]);
          jRun(j);
          x = jBusy;
          jUntil(x);
          continue;
        }
        lane.convs.push([x, b, d, c.sig]);
        x = d;
        i++;
      }
      k = i % n;
      if (k) continue;                // a DISCEN subgroup short of the last rank: no EOC yet
      lane.ends.push(x);
      if (jauto && J.length) { jRun(x); x = jBusy; }
      if (period) x = x0 + period;
      if (lane.convs.length + lane.jconvs.length > MAX_PERIODS) { lane.note = `${lane.convs.length + lane.jconvs.length}+ conversions in this window`; lane.dense = true; return lane; }
    } while (cont && x < W);
    if (cont) break;                  // it never stops, so later triggers change nothing
    busy = k ? x : lane.ends.at(-1);
  }
  jUntil(W);
  if (lane.jconvs.length > MAX_PERIODS) { lane.note = `${lane.jconvs.length}+ conversions in this window`; lane.dense = true; }
  lane.cont = cont;
  return lane;
}
