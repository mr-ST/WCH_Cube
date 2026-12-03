// =============================================================================
//  timeline.js — the Timers tab's maths, no DOM. Which enabled timers drive what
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
  paramValue, paramDefs, paramApplies, activeInstances, channelParamDefs,
  channelParamValue, channelParamRegisterValue,
} from './params.js';
import { timerFrequency, timerDuty, timerBits, periphClockMhz } from './clock.js';

const isTimer = pid => /^TIM\d+$/.test(pid);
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
  const timers = Object.keys(M.peripherals).filter(p => isTimer(p) && isEnabled(p)).map(pid => {
    const st = (S.periph[pid] || {}).settings || {};
    const smode = liveParam(pid, 'smode');
    const slave = smode && smode !== 'Disable';
    const ts = slave ? liveParam(pid, 'ts') : undefined;
    const tsOpt = ts && ((paramDefs(pid).find(d => d.key === 'ts') || {}).options || []).find(o => String(o.name) === ts);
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
    return {
      pid, bits: timerBits(pid), f: timerFrequency(pid) || {}, trgo: liveParam(pid, 'trgo'),
      smode: slave ? smode : null, ts: ts || null, master: (tsOpt && tsOpt.master) || null,
      encoder: st['Encoder Mode'] && st['Encoder Mode'] !== 'Disable', channels, deadtimeNs: timerDeadtimeNs(pid),
    };
  });
  const byId = Object.fromEntries(timers.map(t => [t.pid, t]));
  const why = (m, needTrgo) => !byId[m] ? `${m} is not enabled`
    : needTrgo && (!byId[m].trgo || byId[m].trgo === 'Reset') ? `${m} TRGO is Reset, so it sends nothing` : '';
  const links = timers.filter(t => t.master).map(t => ({
    kind: 'itr', from: t.master, to: t.pid, event: 'TRGO', label: `${t.ts.split(' ')[0]} · ${t.smode}`, warn: why(t.master, true),
  }));
  const scan = (v, to) => {
    const m = /\b(TIM\d+) (TRGO|CC\d)\b/.exec(String(v));
    if (m) links.push({ kind: 'trigger', from: m[1], to, event: m[2], label: String(v).trim(), warn: why(m[1], m[2] === 'TRGO') });
  };
  for (const pid of Object.keys(M.peripherals)) {
    if (isTimer(pid) || !isEnabled(pid)) continue;
    for (const d of paramDefs(pid)) if (d.options && paramApplies(pid, d)) scan(paramValue(pid, d.key), pid);
    for (const r of activeInstances(pid).instances) {
      for (const d of channelParamDefs(pid)) if (d.options) scan(channelParamValue(pid, r.n, d.key), `${pid} ch${r.n}`);
    }
  }
  return { timers, links };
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
    const trgo = t.trgo || 'Reset';
    if (trgo === 'Update') r.trgo = pulses(r.updates);
    else if (trgo === 'Enable') r.trgo = r.start === null ? r.trgo : { edges: [r.start], high: [[r.start, W]] };
    else if (trgo === 'Compare pulse') {
      const A = f.period, c = Math.min(Number(channelParamValue(pid, 1, 'pulse') || 0), A);
      const offs = f.mode === 'center' ? [c / (2 * A), 1 - c / (2 * A)] : [f.mode === 'down' ? (A - c) / (A + 1) : c / (A + 1)];
      r.trgo = pulses(offs.flatMap(o => playEvents(r.segs, T, o * T)).sort((a, b) => a - b));
    } else if (/^OC(\d)REF$/.test(trgo)) {
      const ref = refs[trgo[2]] || [];
      r.trgo = { edges: ref.map(i => i[0]), high: ref };
    }
    return (sim[pid] = r);
  };
  return { W, links: ov.links, timers: ov.timers.map(t => ({ ...t, sim: run(t.pid) })) };
}
