// =============================================================================
//  engine.js — the conflict engine. Everything the UI colours orange comes from
//  here. A conflict is two different owners (two peripherals, or a peripheral
//  and a manual GPIO) claiming one PHYSICAL pin. Pins shorted inside the package
//  are one physical pin, so PD7 and PA4 on QFN20 collide with each other.
//
//  E = {
//    pins:         { canonPin: { state, label, claims:[{who, signal, via}] } }  via = real pin name
//    issues:       { periphId: [message, ...] },
//    status:       { periphId: 'ok'|'warn'|'na'|'' },
//    issueCount:   { periphId: n },
//    conflicts:    [ 'PD7/PA4: TIM1_CH1 / USART1_TX', ... ]        // legacy string form
//    conflictList: [ { pin, label, num, signals, owners, shorted, text } ]
//    resources:    { exti, dma }  — see resources.js
//    resourceIssues: [ { kind:'exti'|'dma', severity:'conflict'|'warning', text, owners } ]
//    constraintIssues: [ { pin, field, value, id, sentence, reason, source } ]
//    analogIssues: [ { pin, label, analog:[sig], af:[sig], sentence } ]
//  }
// =============================================================================
import {
  M, S, canon, pinExists, pinLabel, pinNum, groupOf, sigName,
  requiredSignals, selectedChoices, isEnabled, isAvailable, neutralChoice, gpioSpeeds, gpioSpeedFor,
  signalPins, signalPinOptions, isAfMuxed, signalGroupOf, defaultNvicGroup,
} from './model.js';
import { record, batch } from './history.js';
import { resourceState, dmaRequests, dmaControllerFor, nvicVectors } from './resources.js';
import { adcPair, paramDefaults, paramDefs, paramApplies, paramValue, channelParamValue, setParam, setChannelParam,
  channelParamBlocks, paramInstances } from './params.js';
import { clockCalc, ethernetClockIssue, hseFeedsSysclk, ltdcOutputIssue, pllList, rtcClockIssue, sysclkEntry, tapSources } from './clock.js';
import { constraintFor, constraintSentence, gpioEffectiveMode, gpioModeForSignal, gpioFieldOptionNames, analogClaim, skippedClaim } from './constraints.js';

export let E = null;

export function compute() {
  const claims = {};                     // canonical pin -> [{who, signal}]
  const issues = {};                     // pid -> [message]
  const modeIssues = [];
  // `via` is the name the signal actually uses: on a shorted pair the claim sits
  // under the canonical pin (PD7) but the register to configure may be PA4's.
  const add = (pin, who, signal, via, rawSig, input) =>
    (claims[pin] ||= []).push({ who, signal, via, rawSig, ...(input ? { input } : {}) });

  for (const [pid, P] of Object.entries(M.peripherals)) {
    const req = new Set(), inputs = new Set();
    for (const choice of selectedChoices(pid)) {
      for (const sig of choice.signals || []) req.add(sig);
      for (const sig of choice.input_signals || []) inputs.add(sig);
      for (const name of choice.excludes || []) {
        const setting = P.settings.find(s => s.name === name);
        if (!setting) {
          modeIssues.push({
            kind: 'mode', severity: 'conflict', owners: [pid],
            text: `${pid}: ${choice.name} excludes unknown setting ${name}. Correct the MCU file.`,
          });
          continue;
        }
        const value = S.periph[pid].settings[name];
        const active = setting.type === 'checkboxes' ? value.size > 0 : value !== neutralChoice(setting).name;
        if (active) modeIssues.push({
          kind: 'mode', severity: 'conflict', owners: [pid],
          text: `${pid}: ${choice.name} requires ${name} to be disabled. Disable ${name} or change mode.`,
        });
      }
    }
    if (!req.size) continue;
    const r = signalPins(pid);
    for (const sig of req) {
      const pin = r.pins[sig];
      if (!pin) { (issues[pid] ||= []).push(`${sig}: not routed in "${r.name}"`); continue; }
      if (!pinExists(pin)) { (issues[pid] ||= []).push(`${sig} needs ${pin}, which is not bonded on ${S.pkg}`); continue; }
      add(canon(pin), pid, sigName(pid, sig), pin, sig, inputs.has(sig));
    }
  }
  for (const [pin, sig] of Object.entries(S.manual)) if (pinExists(pin)) add(canon(pin), 'GPIO', sig, pin, sig);

  const pins = {}, conflictList = [];
  for (const [pin, cl] of Object.entries(claims)) {
    // one peripheral taking one pin twice (TIM2 CH1 + ETR on PA0) is not a conflict
    const owners = [...new Set(cl.map(c => c.who))];
    // ADC1_IN1 and ADC2_IN1 on one pad both only sample it; dual interleaved needs exactly that
    const conflict = owners.length > 1 && !owners.every(o => M.peripherals[o] && M.peripherals[o].adc);
    const shorted = groupOf(pin).length > 1;
    pins[pin] = { state: conflict ? 'conflict' : 'set', label: cl.map(c => c.signal).join(' / '), claims: cl };
    if (!conflict) continue;
    const label = pinLabel(pin);
    conflictList.push({
      pin, label, num: pinNum(pin), owners, shorted, claims: cl,
      signals: cl.map(c => c.signal),
      text: `${label}: ${cl.map(c => c.signal).join(' / ')}${shorted ? ' (shorted inside the package)' : ''}`,
    });
    for (const c of cl) {
      if (c.who === 'GPIO') continue;
      const others = cl.filter(x => x !== c).map(x => x.signal).join(', ');
      (issues[c.who] ||= []).push(`${c.signal} on ${label} conflicts with ${others}${shorted ? ' (pins are shorted inside the package)' : ''}`);
    }
  }

  const pinRemaps = [];
  const pinRemapIssues = [];
  for (const spec of M.codegen?.remap?.pin_groups || []) {
    if (spec.package !== S.pkg) continue;
    const active = spec.pins.flatMap(pin => (claims[canon(pin)] || []).filter(c => c.via === pin && !skippedClaim(c)));
    if (!active.length) continue;
    const blocked = spec.exclusive.flatMap(pin => (claims[canon(pin)] || []).filter(c => c.via === pin));
    const text = blocked.length
      ? `${spec.pins.join('/')} cannot be remapped while ${[...new Set(blocked.map(c => c.signal))].join(', ')} is in use.`
      : null;
    if (text) pinRemapIssues.push({ kind: 'pin-remap', severity: 'conflict',
      owners: [...new Set([...active, ...blocked].map(c => c.who))], text });
    pinRemaps.push({ macro: spec.macro, pins: spec.pins, text });
  }
  // EXTI routes must see the remap conflicts from this compute pass.
  const resources = resourceState(pinRemaps);
  resources.issues.push(...modeIssues, ...pinRemapIssues);
  for (const [pid, settings] of Object.entries(M.codegen?.mode_bindings || {})) {
    for (const setting of Object.keys(settings)) {
      const choice = S.periph[pid].settings[setting];
      for (const { key, values, actual } of modeBindings(pid, setting, choice)) {
        if (!values.includes(actual)) resources.issues.push({
          kind: 'mode', severity: 'conflict', owners: [pid],
          text: `${pid} ${setting}: ${choice} requires ${key} = ${values.join(' or ')}, not ${actual}. Re-select the mode or correct the parameter.`,
        });
      }
    }
  }
  for (const [pid, defs] of generationChecks()) {
    if (isEnabled(pid)) addGenerationIssues(pid, defs, resources.issues);
  }
  for (const r of resources.issues) {
    // Firmware tasks belong in Problems, not in the configuration errors used by --strict.
    if (r.kind === 'manual') continue;
    for (const owner of r.owners) {
      if (owner === 'GPIO' || !M.peripherals[owner]) continue;
      (issues[owner] ||= []).push(r.text);
    }
  }

  // Constraints: a per-pin capability the silicon states and the model can express.
  // A claim that violates one is an issue naming the constraint, exactly as an EXTI
  // or DMA clash is, so it shows up on the peripheral and in the conflict banner
  // rather than only in the generated C. This is the second of the three consumers;
  // the GPIO table (which must not OFFER the value) and codegen (which must not EMIT
  // it) are the other two, and all three read the same data.
  //
  // The value checked is the one that will be USED, from the same derivation the
  // generator uses (`gpioEffectiveMode()`), so a rule this reports and a rule codegen
  // enforces cannot drift apart. The pull is checked only when the mode is Input,
  // because the SPL ignores the pull column for every other mode - a stale pull on an
  // output pin is inert, not a violation.
  const constraintIssues = [];
  for (const [canonPin, info] of Object.entries(pins)) {
    const pin = (info.claims.find(c => c.via) || {}).via || canonPin;
    const g = S.gpio[pin] || S.gpio[canonPin] || {};
    const eff = gpioEffectiveMode(pin, info.claims, g);
    const effective = [['mode', eff.mode], ['speed', g.speed]];
    if (eff.mode === 'Input') effective.push(['pull', g.pull]);
    for (const [field, value] of effective) {
      if (value === undefined || value === null || value === '') continue;
      const c = constraintFor(pin, field, value);
      if (!c) continue;
      const sentence = constraintSentence(c, pin, field, value);
      constraintIssues.push({
        pin, field, value, id: c.id, sentence,
        reason: c.reason || null, source: c.source || null,
      });
      const owners = [...new Set(info.claims.map(cl => cl.who))];
      for (const owner of owners) {
        if (owner === 'GPIO' || !M.peripherals[owner]) continue;
        (issues[owner] ||= []).push(sentence);
      }
    }
  }

  // Analog against alternate function, on one pad, from ONE owner.
  //
  // `GPIO_Mode_AIN` and `GPIO_Mode_AF_PP` are two values of ONE field, so a pad is an
  // analog input or it is a muxed alternate function and never both - and
  // `gpioEffectiveMode()` resolves that by putting analog first, silently dropping the
  // alternate function.
  //
  // TWO owners on one pad are already a conflict above, said loudly and by name, so this
  // deliberately says nothing there: a second sentence on a pad the user must fix anyway
  // is noise, and it fired on 2 pads of a fully-enabled CH32V006 when it did not have
  // this guard. The gap is ONE owner claiming its own pad twice - ADC1_IN4 beside a muxed
  // ADC1 signal - where `owners.length === 1`, nothing above looks, and the generated C
  // configures the pad analog and never writes the AF field the other signal needs. A
  // peripheral that looks configured and does not work is the round's defect class.
  const analogIssues = [];
  for (const [canonPin, info] of Object.entries(pins)) {
    if (info.state === 'conflict') continue;              // already reported, by name, above
    const live = info.claims.filter(c => !skippedClaim(c) && c.who !== 'GPIO' && M.peripherals[c.who]);
    if (live.length < 2) continue;
    const isAn = c => analogClaim(c, c.via || canonPin).analog;
    const an = live.filter(isAn), af = live.filter(c => !isAn(c));
    if (!an.length || !af.length) continue;
    const label = pinLabel(canonPin);
    const sentence = `${label}: ${an.map(c => c.signal).join(', ')} ${an.length > 1 ? 'are' : 'is'}`
      + ` an analog function and ${af.map(c => c.signal).join(', ')} ${af.length > 1 ? 'are' : 'is'}`
      + ' an alternate function. One pad is GPIO_Mode_AIN or it is muxed, never both, so'
      + ` the generated C configures ${canonPin} analog and writes no alternate-function`
      + ' field for the rest.';
    analogIssues.push({ pin: canonPin, label, analog: an.map(c => c.signal), af: af.map(c => c.signal), sentence });
    for (const owner of [...new Set(live.map(c => c.who))]) (issues[owner] ||= []).push(sentence);
  }

  const status = {}, issueCount = {};
  for (const pid of Object.keys(M.peripherals)) {
    status[pid] = !isAvailable(pid) ? 'na' : issues[pid] ? 'warn' : isEnabled(pid) ? 'ok' : '';
    issueCount[pid] = (issues[pid] || []).length;
  }

  E = {
    pins, issues, status, issueCount, conflictList, resources,
    resourceIssues: resources.issues, pinRemaps,
    constraintIssues, analogIssues,
    conflicts: conflictList.map(c => `${c.label}: ${c.signals.join(' / ')}`),
  };
  return E;
}

// Would picking this option collide? Returns '' or a short reason. The picker
// shows it BEFORE the click, so a conflict is never a surprise.
export function previewAssign(pin, opt) {
  if (!E) compute();
  const cur = E.pins[canon(pin)];
  if (opt.gpio || opt.reset) return cur && cur.claims.some(c => c.who !== 'GPIO') ? 'pin in use' : '';
  const { periph, signal, remap } = opt;
  const onThisPin = !!(cur && cur.claims.some(c => c.who === periph && c.signal === sigName(periph, signal)));
  // An AF-muxed signal moves ALONE, so picking it can only ever collide on the pin
  // being clicked - there is no sibling to drag along. That is the whole difference
  // between the two shapes, and it is why this returns before the remap check below:
  // running that check here would invent collisions on pins nothing is about to move.
  if (isAfMuxed(periph)) {
    if (onThisPin) return '';
    if (cur && cur.claims.some(c => c.who !== periph)) return 'pin in use';
    // `signal_groups:` is the one exception to "no sibling to drag along": this
    // signal's siblings move to the SAME index in the same call (`setSignalPin()`),
    // so a pin that looks free for THIS signal alone can still collide through a
    // sibling that has to move with it - the exact check the remaps: branch below
    // already does for a whole peripheral, narrowed to just this group's members.
    const grp = signalGroupOf(periph, signal);
    if (grp) {
      const idx = signalPinOptions(periph, signal).findIndex(o => o.pin === pin);
      if (idx >= 0) {
        const hit = grp.signals
          .filter(s => s !== signal)
          .map(s => (signalPinOptions(periph, s)[idx] || {}).pin)
          .filter(px => px && E.pins[canon(px)] && E.pins[canon(px)].claims.some(c => c.who !== periph));
        if (hit.length) return 'remap collides on ' + [...new Set(hit)].join(', ');
      }
    }
    return '';
  }
  const isCur = !!(onThisPin && S.periph[periph].remap === remap);
  if (isCur) return '';
  if (cur && cur.claims.some(c => c.who !== periph)) return 'pin in use';
  if (S.periph[periph].remap !== remap && requiredSignals(periph).size) {
    const r = M.peripherals[periph].remaps[remap];
    const hit = [...requiredSignals(periph)]
      .filter(sig => sig !== signal)
      .map(sig => r.pins[sig])
      .filter(px => px && E.pins[canon(px)] && E.pins[canon(px)].claims.some(c => c.who !== periph));
    if (hit.length) return 'remap collides on ' + [...new Set(hit)].join(', ');
  }
  return '';
}

/**
 * A pin has to exist on the CURRENT package before anything may be written about it.
 * Without this the writers accepted a name the part does not have and stored it: on
 * CH32X035 `assignSignal('PC8', …)` silently put a pin the datasheet never names into
 * S, where compute() ignored it, the plan never mentioned it, and `.wchproj` saved it
 * for ever. That port runs PC0-PC7, PC10-PC11, PC14-PC19 - iterate the pins the data
 * lists, never a range, and refuse the gaps by name (round 4, P0b item 5).
 */
function requirePin(pin, what) {
  if (pinExists(pin)) return;
  const port = /^P([A-Z])/.exec(String(pin));
  const siblings = port
    ? Object.keys(M.pins).filter(p => p.startsWith(`P${port[1]}`) && pinExists(p))
    : [];
  throw new Error(`Cannot ${what} "${pin}": ${M.mcu.name} ${S.pkg} has no such pin`
    + (siblings.length ? `. Port ${port[1]} here is ${siblings.join(', ')}` : ''));
}

// Assign an option from the pin picker: either a plain GPIO mode, or a
// peripheral signal (which also selects the remap that routes it to this pin).
export function assignSignal(pin, opt) {
  requirePin(pin, 'assign a signal to');
  record(`${opt.gpio || sigName(opt.periph, opt.signal)} on ${pinLabel(pin)}`);
  if (opt.gpio) {
    for (const n of groupOf(pin)) delete S.manual[n];
    S.manual[pin] = opt.gpio;
    S.gpio[pin] ||= {
      // The part's OWN name for this mode, read off its `gpio.modes` - the same answer
      // the generator and the constraint matcher reach, from `gpioModeForSignal()`.
      // These were the literals "Output Push Pull" / "Analog" / "Input", which is the
      // round-3 defect one field over: a name from this app's vocabulary rather than
      // the part's. Every part here happens to spell them the same way, so it was
      // latent rather than live - and the literal is still the fallback, so a part
      // whose file states nothing gets the same TODO it got before rather than a
      // silently different mode.
      mode: gpioModeForSignal(opt.gpio)
        || (opt.gpio === 'GPIO_Output' ? 'Output Push Pull' : opt.gpio === 'GPIO_Analog' ? 'Analog' : 'Input'),
      // the part's own first speed and first pull, never a name from nowhere
      pull: gpioFieldOptionNames('pull')[0] || 'No pull',
      speed: gpioSpeedFor(undefined) || '', label: '',
    };
    return;
  }
  const { periph, signal, remap } = opt;
  const P = M.peripherals[periph], st = S.periph[periph];
  for (const n of groupOf(pin)) delete S.manual[n];
  // Selecting the route is the one step that differs by mux shape: a remap part picks
  // an index that moves every signal at once, an AF part records THIS signal's pin and
  // leaves its siblings where they were.
  if (P.signal_pins) {
    const chosen = groupOf(pin).find(n => signalPinOptions(periph, signal).some(o => o.pin === n));
    if (chosen) (st.afPins ||= {})[signal] = chosen;
  } else {
    st.remap = remap;
  }
  // turn on the first setting choice that carries this signal (if none already does)
  if (!requiredSignals(periph).has(signal)) {
    outer: for (const s of P.settings || []) for (const c of s.choices) {
      if ((c.signals || []).includes(signal)) {
        if (s.type === 'checkboxes') st.settings[s.name].add(c.name); else st.settings[s.name] = c.name;
        syncAdcMode(periph, s.name);
        break outer;
      }
    }
  }
  S.sel = periph;
}

// Put a pin back to its reset state: drop the manual GPIO and switch off
// whichever peripheral choices were driving it.
export function resetPin(pin) {
  requirePin(pin, 'reset');
  record(`Reset ${pinLabel(pin)}`);
  const cl = ((E && E.pins[canon(pin)]) || {}).claims || [];
  for (const n of groupOf(pin)) { delete S.manual[n]; delete S.gpio[n]; }
  for (const c of cl) {
    if (c.who === 'GPIO') continue;
    const P = M.peripherals[c.who], st = S.periph[c.who], sig = c.signal.slice(c.who.length + 1);
    for (const s of P.settings || []) {
      if (s.type === 'checkboxes') {
        for (const ch of s.choices) if ((ch.signals || []).includes(sig)) st.settings[s.name].delete(ch.name);
      } else {
        const cur = s.choices.find(x => x.name === st.settings[s.name]);
        if (cur && (cur.signals || []).includes(sig)) st.settings[s.name] = neutralChoice(s).name;
      }
    }
    syncAdcMode(c.who);
  }
}

function defaultPeriphSettings(P) {
  const settings = {};
  for (const s of P.settings || []) {
    const def = s.choices.find(c => c.default);
    settings[s.name] = s.type === 'checkboxes' ? new Set(def ? [def.name] : []) : (def || s.choices[0]).name;
  }
  return settings;
}

function defaultPeriphRemap(P) {
  return P.remap_by_package && S.pkg in P.remap_by_package ? P.remap_by_package[S.pkg] : 0;
}

function vectorIsModified(v) {
  const st = (S.nvic && S.nvic.vectors || {})[v.name];
  if (!st) return false;
  return v.enabled !== !!v.fixed || v.preempt !== 0 || v.sub !== 0 || v.isr_us != null;
}

// True when `pid` (a peripheral, 'GPIO', or 'NVIC') differs from its default state.
export function peripheralModified(pid) {
  if (pid === 'GPIO') return Object.keys(S.manual || {}).length > 0;
  if (pid === 'NVIC') {
    if ((S.nvic || {}).group !== defaultNvicGroup(M.nvic)) return true;
    return nvicVectors().some(vectorIsModified);
  }
  const P = M.peripherals[pid], st = S.periph[pid];
  if (!P || !st) return false;
  const defSet = defaultPeriphSettings(P);
  for (const s of P.settings || []) {
    const cur = st.settings[s.name], def = defSet[s.name];
    if (s.type === 'checkboxes') {
      if (cur.size !== def.size || [...cur].some(x => !def.has(x))) return true;
    } else if (cur !== def) return true;
  }
  if ((st.remap || 0) !== defaultPeriphRemap(P)) return true;
  if (Object.keys(st.afPins || {}).length > 0) return true;
  const defParams = paramDefaults(P);
  for (const [k, v] of Object.entries(defParams)) {
    if ((st.params || {})[k] !== v) return true;
  }
  if (Object.values(st.channelParams || {}).some(o => o && Object.keys(o).length > 0)) return true;
  if (Object.values(st.chanValues || {}).some(o => o && Object.keys(o).length > 0)) return true;
  if ((st.chanOrder && st.chanOrder.length > 0) || (st.injOrder && st.injOrder.length > 0)) return true;
  if (dmaRequests().some(r => r.owner === pid || (dmaControllerFor(r.channel) || {}).controller === pid)) return true;
  if (nvicVectors().some(v => v.peripheral === pid && vectorIsModified(v))) return true;
  return false;
}

// Put one peripheral (or 'GPIO' / 'NVIC') back to its default configuration in one undo step.
export function resetPeripheral(pid) {
  if (pid !== 'GPIO' && pid !== 'NVIC' && !M.peripherals[pid]) {
    throw new Error(`no peripheral "${pid}" on ${M.mcu.name}`);
  }
  if (!peripheralModified(pid)) return false;
  record(`Reset ${pid}`);
  if (pid === 'GPIO') {
    for (const pin of Object.keys(S.manual)) {
      delete S.manual[pin];
      delete S.gpio[pin];
    }
    return true;
  }
  if (pid === 'NVIC') {
    S.nvic = { group: defaultNvicGroup(M.nvic), vectors: {} };
    return true;
  }
  const P = M.peripherals[pid];
  for (const [canonPin, info] of Object.entries((E && E.pins) || {})) {
    if (info.claims.length && info.claims.every(c => c.who === pid)) {
      for (const n of groupOf(canonPin)) {
        const g = S.gpio[n];
        if (!g) continue;
        if (g.label && String(g.label).trim()) S.gpio[n] = { label: g.label };
        else delete S.gpio[n];
      }
    }
  }
  S.periph[pid] = {
    settings: defaultPeriphSettings(P),
    remap: defaultPeriphRemap(P),
    afPins: {},
    params: paramDefaults(P),
    channelParams: {},
  };
  syncAdcMode(pid, 'Mode');
  const dropDma = new Set(
    dmaRequests()
      .filter(r => r.owner === pid || (dmaControllerFor(r.channel) || {}).controller === pid)
      .map(r => r.id)
  );
  if (dropDma.size && S.dma && Array.isArray(S.dma.requests)) {
    S.dma.requests = S.dma.requests.filter(r => !dropDma.has(r.id));
  }
  for (const v of nvicVectors()) {
    if (v.peripheral === pid && S.nvic && S.nvic.vectors) delete S.nvic.vectors[v.name];
  }
  return true;
}


// ---- state writers -----------------------------------------------------------
// Everything that changes the configuration goes through one of these, so undo
// works and the UI never has to know how S is shaped. (AGENT-3: route the centre
// panel and the clock tab here — these replace the thin writers in section 4b.)

// Shared by both setting writers: the peripheral has to exist on this part, and
// so does the setting. A generic caller — the peripheral tabs drive every setting
// by name — gets a sentence, not a TypeError from `undefined.settings`.
function findSetting(pid, setting) {
  const p = M.peripherals[pid];
  if (!p) throw new Error(`no peripheral "${pid}" on ${M.mcu.name}`);
  const s = (p.settings || []).find(x => x.name === setting);
  if (!s) throw new Error(`${pid} has no setting "${setting}"`);
  return s;
}

// Index only model data. Applicability and selected values can change on every edit.
const generationIndex = new WeakMap();
function generationChecks() {
  if (generationIndex.has(M)) return generationIndex.get(M);
  const checks = new Map();
  const cfg = M.codegen || {};
  for (const pid of Object.keys(M.peripherals)) {
    const defs = paramDefs(pid).filter(d => !d.readonly && (d.sdk_manual || d.sdk_none ||
      cfg.init_structs?.[d.struct]?.setting_fields));
    if (defs.length || cfg.manual_steps?.[pid] || cfg.single_bank?.[pid] ||
        (cfg.backup_rtc?.sources && cfg.backup_rtc.peripheral === pid) ||
        (pid === 'LTDC' && M.clock?.prescalers?.LTDC?.output_max_mhz)) checks.set(pid, defs);
  }
  generationIndex.set(M, checks);
  return checks;
}

function addGenerationIssues(pid, candidates, issues) {
  const settings = S.periph[pid].settings;
  const cfg = M.codegen || {};
  const defs = candidates.filter(d => paramApplies(pid, d));
  for (const struct of new Set(defs.map(d => d.struct).filter(Boolean))) {
    const bindings = cfg.init_structs?.[struct]?.setting_fields;
    for (const [name, choices] of Object.entries(bindings || {})) {
      const error = choices[settings[name]]?.error;
      if (error) issues.push({ kind: 'setting', severity: 'conflict', owners: [pid], text: `${pid}: ${error}` });
    }
  }
  const warn = text => issues.push({ kind: 'manual', severity: 'warning', owners: [pid], text: `${pid}: ${text}` });
  if (pid === 'ETH' && cfg.eth) {
    const clocks = clockCalc();
    const error = ethernetClockIssue(clocks);
    if (error) issues.push({ kind: 'clock', severity: 'conflict', owners: [pid], text: `${pid}: ${error}` });
    if (settings['SMI (serial management interface)'] === 'MDC + MDIO' && clocks.HCLK > 105)
      warn('The /42 MDC clock exceeds 2.5 MHz. Check the PHY limit before using MDIO.');
  }
  if (cfg.backup_rtc?.peripheral === pid) {
    const error = rtcClockIssue();
    if (error) issues.push({ kind: 'clock', severity: 'conflict', owners: [pid], text: `${pid}: ${error}` });
  }
  if (pid === 'LTDC') {
    const issue = ltdcOutputIssue();
    if (issue) issues.push({ kind: 'clock', owners: [pid], ...issue });
  }
  const manual = defs.filter(d => d.sdk_manual || d.sdk_none);
  if (manual.length) warn(`Configure in firmware: ${manual.map(d => d.name).join(', ')}. See Parameter Settings for details.`);
  const note = cfg.manual_steps?.[pid];
  if (note) warn(note);
  const bank = cfg.single_bank?.[pid];
  if (bank) {
    const selected = paramValue(pid, bank.param);
    const extra = [...settings[bank.setting]].filter(cs => bank.choices.includes(cs) && cs !== selected);
    if (extra.length) warn(`Only ${selected} is initialized for NORSRAM. Change the bank or initialize ${extra.join(', ')} separately.`);
  }
}

function modeBindings(pid, setting, choice) {
  const fields = M.codegen?.mode_bindings?.[pid]?.[setting]?.[choice];
  if (!fields) return [];
  const channel = channelParamBlocks(pid).flatMap(cp => paramInstances(pid, cp)).find(r => r.setting === setting)?.n;
  return Object.entries(fields).map(([key, value]) => ({
    channel, key, values: Array.isArray(value) ? value : [value],
    actual: channel === undefined ? paramValue(pid, key) : channelParamValue(pid, channel, key),
  }));
}

// A dropdown setting: "Mode" -> "Asynchronous".
function occupiedCanonicalPins(excludePid) {
  const used = new Set();
  const isAdc = !!(M.peripherals[excludePid] && M.peripherals[excludePid].adc);
  for (const [other, P] of Object.entries(M.peripherals)) {
    if (other === excludePid) continue;
    if (isAdc && P && P.adc) continue;
    const req = requiredSignals(other);
    if (!req.size) continue;
    const r = signalPins(other);
    for (const sig of req) {
      const p = r.pins[sig];
      if (p && pinExists(p)) used.add(canon(p));
    }
  }
  for (const pin of Object.keys(S.manual)) if (pinExists(pin)) used.add(canon(pin));
  return used;
}

function assignFreeAfPins(pid, newSigs) {
  if (!isAfMuxed(pid) || !newSigs.size) return;
  const st = S.periph[pid];
  const chosen = st.afPins || {};
  const used = occupiedCanonicalPins(pid);
  if (!used.size) return;
  const reqAll = requiredSignals(pid);
  const curRouted = signalPins(pid).pins;
  const doneGroups = new Set();
  for (const sig of newSigs) {
    if (chosen[sig]) continue;
    const grp = signalGroupOf(pid, sig);
    if (grp) {
      if (doneGroups.has(grp)) continue;
      doneGroups.add(grp);
      if (grp.signals.some(s => chosen[s])) continue;
      const activeMembers = grp.signals.filter(s => reqAll.has(s));
      const curPins = activeMembers.map(s => curRouted[s]).filter(Boolean);
      const curConflict = curPins.length < activeMembers.length || curPins.some(p => !pinExists(p) || used.has(canon(p)));
      if (!curConflict) continue;
      const len = signalPinOptions(pid, grp.signals[0]).length;
      for (let i = 0; i < len; i++) {
        const cand = activeMembers.map(s => signalPinOptions(pid, s)[i]?.pin);
        if (cand.every(p => p && pinExists(p) && !used.has(canon(p)))) {
          st.afPins ||= {};
          for (const s of grp.signals) {
            const p = signalPinOptions(pid, s)[i]?.pin;
            if (p) st.afPins[s] = p;
          }
          break;
        }
      }
      continue;
    }
    const opts = signalPinOptions(pid, sig);
    if (!opts.length) continue;
    const def = curRouted[sig];
    if (def && pinExists(def) && !used.has(canon(def))) continue;
    const free = opts.find(o => pinExists(o.pin) && !used.has(canon(o.pin)));
    if (free) (st.afPins ||= {})[sig] = free.pin;
  }
}

export function freePinForSignal(pid, sig) {
  if (!isAfMuxed(pid)) return null;
  const used = occupiedCanonicalPins(pid);
  const reqAll = requiredSignals(pid);
  const curRouted = signalPins(pid).pins;
  const grp = signalGroupOf(pid, sig);
  if (grp) {
    const activeMembers = grp.signals.filter(s => reqAll.has(s));
    const len = signalPinOptions(pid, grp.signals[0]).length;
    for (let i = 0; i < len; i++) {
      const cand = activeMembers.map(s => signalPinOptions(pid, s)[i]?.pin);
      if (cand.every(p => p && pinExists(p) && !used.has(canon(p)))) {
        return signalPinOptions(pid, sig)[i]?.pin || null;
      }
    }
    return null;
  }
  const opts = signalPinOptions(pid, sig);
  const free = opts.find(o => pinExists(o.pin) && !used.has(canon(o.pin)) && canon(o.pin) !== canon(curRouted[sig] || ''));
  return free ? free.pin : null;
}

export function setSetting(pid, setting, choice) {
  const s = findSetting(pid, setting);
  // Round-3 C5. Writing a String over the Set left the next compute() calling
  // `v.has(...)` on a string — a blank app until reload, and no exception at the
  // call site to say who did it. Reject it here, by name, with the way out.
  if (s.type === 'checkboxes')
    throw new Error(`${pid}.${setting} is a checkbox setting — use toggleSetting(pid, setting, choice, on), not setSetting`);
  if (!s.choices.some(c => c.name === choice)) throw new Error(`${pid}.${setting} has no choice "${choice}"`);
  batch(`${pid} ${setting}`, () => {
    const before = requiredSignals(pid);
    S.periph[pid].settings[setting] = choice;
    for (const { channel, key, values, actual } of modeBindings(pid, setting, choice)) {
      if (values.includes(actual)) continue;
      if (channel !== undefined) setChannelParam(pid, channel, key, values[0]);
      else setParam(pid, key, values[0]);
    }
    syncAdcMode(pid, setting);
    const added = new Set([...requiredSignals(pid)].filter(x => !before.has(x)));
    assignFreeAfPins(pid, added);
  });
}

// An ADC's Mode select and its channel boxes both say "on" (CH32H417, CH32L103), so they
// move together: a ticked channel lifts Mode off Disable, and Disable or the last unticked
// channel turns both off. Only ADCs: on QSPI or USB the first other Mode would be a guess.
function syncAdcMode(pid, changed) {
  const P = M.peripherals[pid], st = S.periph[pid];
  const mode = P.adc && (P.settings || []).find(s => s.name === 'Mode' && s.type !== 'checkboxes');
  // regular Channels and the injected group both count as "a channel is ticked"
  const boxes = mode ? P.settings.filter(s => s.type === 'checkboxes') : [];
  if (!boxes.length) return;
  const ticked = sets => boxes.some(b => sets[b.name].size);
  const off = neutralChoice(mode).name;
  if (changed === mode.name) { if (st.settings[mode.name] === off) for (const b of boxes) st.settings[b.name].clear(); }
  else if (!ticked(st.settings)) st.settings[mode.name] = off;
  else if (st.settings[mode.name] === off) st.settings[mode.name] = mode.choices.find(c => c.name !== off).name;
  // Dual is a state of the pair (DUALMOD is in the master only), so the other ADC follows a
  // user's step into or out of it. Not on load: there a mismatch is reported, not repaired.
  const pair = changed !== undefined && adcPair(pid);
  if (!pair || !pair.dual) return;
  const os = S.periph[pid === pair.master ? pair.slave : pair.master].settings;
  const on = st.settings[mode.name] === pair.dual;
  if (on === (os[mode.name] === pair.dual)) return;
  os[mode.name] = on ? pair.dual : ticked(os) ? mode.choices.find(c => c.name !== off).name : off;
}

/** A project saved before Mode followed the channels can hold Mode Disable with channels
 * ticked, which the generator already treated as on. Lift Mode as a tick does, and say so. */
export function normaliseAdcModes() {
  const out = [];
  for (const pid of Object.keys(S.periph)) {
    const st = S.periph[pid], before = st.settings.Mode;
    if (!M.peripherals[pid].adc || !Object.values(st.settings).some(v => v instanceof Set && v.size)) continue;
    syncAdcMode(pid);
    if (st.settings.Mode !== before) out.push(`${pid}: Mode was ${before} with channels ticked, now ${st.settings.Mode}, as the generated code already had it`);
  }
  return out;
}

// A checkbox setting: ADC1 "Channels" IN3 on or off.
export function toggleSetting(pid, setting, choice, on) {
  const s = findSetting(pid, setting);
  if (s.type !== 'checkboxes')
    throw new Error(`${pid}.${setting} is not a checkbox setting — use setSetting(pid, setting, choice)`);
  if (!s.choices.some(c => c.name === choice)) throw new Error(`${pid}.${setting} has no choice "${choice}"`);
  record(`${pid} ${choice}`);
  const before = requiredSignals(pid);
  const set = S.periph[pid].settings[setting];
  if (on === undefined ? set.has(choice) : !on) set.delete(choice); else set.add(choice);
  syncAdcMode(pid, setting);
  const added = new Set([...requiredSignals(pid)].filter(x => !before.has(x)));
  assignFreeAfPins(pid, added);
}

// The AFIO remap / pin-location selector.
export function setRemap(pid, index) {
  const remaps = M.peripherals[pid].remaps || [];
  if (!remaps[index]) throw new Error(`${pid} has no remap ${index}`);
  record(`${pid} remap ${remaps[index].name}`);
  S.periph[pid].remap = index;
}

// Move ONE signal of an AF-muxed peripheral to one of its listed pins. The remap
// equivalent is setRemap() above, and the two are deliberately separate calls rather
// than one that guesses: a remap index and a signal's pin are not the same decision,
// and a part that took both would have two ways to say where a signal goes.
// Refuses a pin the data does not list for that signal, by name - the same contract
// requirePin() applies to a pin the package does not have.
export function setSignalPin(pid, signal, pin) {
  const opts = signalPinOptions(pid, signal);
  if (!opts.length) throw new Error(`${pid} has no signal_pins entry for ${signal}`);
  const idx = opts.findIndex(o => o.pin === pin);
  if (idx < 0)
    throw new Error(`${pid}_${signal} cannot use ${pin}: the data lists ${opts.map(o => o.pin).join(', ')}`);
  record(`${sigName(pid, signal)} on ${pinLabel(pin)}`);
  (S.periph[pid].afPins ||= {})[signal] = pin;
  // `signal_groups:` - this signal moves ATOMICALLY with its siblings (UHSIF's
  // PORT0-7 under one shared UHSIF_PORT_RM, the remaps: equivalent for a subset of
  // one peripheral's signals). Every sibling moves to the SAME INDEX in its own
  // candidate list, in this same call, so the group can never read as a combination
  // the silicon cannot produce even for one intermediate render.
  const grp = signalGroupOf(pid, signal);
  if (grp) {
    for (const sib of grp.signals) {
      if (sib === signal) continue;
      const sibOpts = signalPinOptions(pid, sib);
      if (sibOpts[idx]) S.periph[pid].afPins[sib] = sibOpts[idx].pin;
    }
  }
}

// One cell of the GPIO settings table (mode, pull, speed, label).
export function setGpioField(pin, key, value) {
  requirePin(pin, 'configure');
  // Round-3 P0b: S must never carry an output speed the part cannot express.
  // `gpio.speeds` in the MCU file says what the part HAS. A part with exactly one
  // speed has no choice to make, so whatever arrives is stored as that one name -
  // that is how a caller holding a stale Low/Medium/High list (or a .wchproj saved
  // before the one-speed fix) stops putting a name into S that the silicon, the SDK
  // and the generator all disagree with. A part with a REAL choice gets no such
  // courtesy: a value it does not offer is a bug at the call site and throws.
  if (key === 'speed' && value !== '') {
    const speeds = gpioSpeeds();
    if (speeds.length > 1 && !speeds.some(s => s.name === value)) {
      throw new Error(`${M.mcu.name} has no output speed "${value}". It offers: ${speeds.map(s => s.name).join(', ')}`);
    }
    if (speeds.length) value = gpioSpeedFor(value);
  }
  record(value === '' ? `Clear ${key} on ${pinLabel(pin)}` : `${pinLabel(pin)} ${key}`);
  (S.gpio[pin] ||= {})[key] = value;
}
export const userLabel = pin => ((S.gpio[pin] || {}).label || '').trim();
export const pinModified = pin => !!(E && E.pins[canon(pin)]) || !!userLabel(pin);

/**
 * The RCC setting that switches the external crystal on, read from the data:
 * `clock.hse_peripheral` / `clock.hse_setting` / `clock.hse_signals`. A file
 * that carries none of them still works — the peripheral called RCC, and the
 * setting whose choices claim the crystal pins (or whose name says HSE).
 * Nothing here knows that those pins are usually called XI and XO: the dummy
 * part names them OSC_IN/OSC_OUT on purpose.
 * Returns { pid, setting, crystal, neutral, signals } or null.
 */
export function hseSetting(m = M) {
  const c = m.clock || {};
  const pid = c.hse_peripheral || 'RCC';
  const P = (m.peripherals || {})[pid];
  if (!P || !P.settings) return null;
  const want = c.hse_signals || ['XI', 'XO'];
  const carries = ch => want.every(sig => (ch.signals || []).includes(sig));
  const s = (c.hse_setting && P.settings.find(x => x.name === c.hse_setting))
    || P.settings.find(x => x.choices.some(carries))
    || P.settings.find(x => /\bHSE\b/i.test(x.name));
  if (!s) return null;
  // the crystal choice claims every HSE signal; BYPASS claims only the input
  const crystal = s.choices.find(carries);
  if (!crystal) return null;
  return { pid, setting: s.name, crystal: crystal.name, neutral: neutralChoice(s).name, signals: want };
}

/**
 * Clock tab: { sys, hse, pllIn, pllMul, pre: { HB: 2 } } — partial, merged in.
 *
 * Every source the MCU file lists is always accepted: the muxes are never
 * gated on RCC state, which is the whole point of the round-2 P0. Picking HSE
 * (directly, or as the PLL input feeding SYSCLK) turns the crystal on in RCC
 * the way CubeMX does, as ONE undo step with the clock change. Switching back
 * to HSI deliberately leaves the crystal on — that is the user's setting now.
 *
 * Returns what else changed, for the toast: { hse: { pid, setting, choice, pins } } or {}.
 */
export function setClock(patch) {
  if (!M.clock) throw new Error('this MCU file has no clock: block');
  const c = M.clock;
  const bad = (k, v, allowed) =>
    new Error(`setClock: ${k} "${v}" is not offered by ${M.mcu.name} (has ${allowed.join(', ')})`);
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'performance') {
      if (!c.performance || typeof v !== 'boolean') throw bad(k, v, c.performance ? [false, true] : []);
    } else if (k === 'performanceConfirmed') {
      if (!c.performance || typeof v !== 'boolean' || (patch.performance ?? S.clock.performance) !== true)
        throw new Error('setClock: board confirmation requires Performance mode and a boolean value');
    } else if (k === 'sys') {
      if (!sysclkEntry(c, v)) throw bad('sys', v, c.sysclk.sources.map(e => typeof e === 'string' ? e : e.name));
    } else if (k === 'pllIn') {
      const inputs = (c.pll || {}).inputs || [];
      if (!inputs[v]) throw bad('pllIn', v, inputs.map((i, n) => `${n}=${i.name}`));
    } else if (k === 'pllMul') {
      const muls = (c.pll || {}).multipliers || [];
      if (!muls.some(m => String(m) === String(v))) throw bad('pllMul', v, muls.map(String));
    } else if (k === 'pllPre') {
      const pres = (c.pll || {}).prediv || [];
      if (!pres.some(d => String(d) === String(v))) throw bad('pllPre', v, pres.map(String));
    } else if (k === 'hse') {
      // out of the datasheet range is ALLOWED and shows red — only nonsense is refused
      if (!Number.isFinite(v) || v <= 0) throw new Error(`setClock: hse must be a positive number, got ${v}`);
    } else if (k === 'pre') {
      for (const [name, val] of Object.entries(v)) {
        const pre = (c.prescalers || {})[name];
        if (!pre) throw bad('prescaler', name, Object.keys(c.prescalers || {}));
        if (!pre.options.some(o => String(o) === String(val))) throw bad(`pre.${name}`, val, pre.options.map(String));
      }
    } else if (k === 'preSrc') {
      // A tap whose `source:` is a LIST is a mux, and the list is the whole set of
      // choices: refusing anything outside it is the same rule the prescaler options
      // follow. A tap with a single source has no mux to set at all.
      const muxes = Object.keys(c.prescalers || {}).filter(n => tapSources(c.prescalers[n]));
      for (const [name, val] of Object.entries(v)) {
        const list = tapSources((c.prescalers || {})[name]);
        if (!list) throw bad('clock mux', name, muxes);
        if (!list.includes(val)) throw bad(`preSrc.${name}`, val, list);
      }
    } else if (k === 'plls') {
      // The SYS PLL is set through `pllIn` / `pllMul`; `plls` is for the others, so a
      // patch naming PLL here is refused rather than quietly writing a second copy of
      // state the rest of the engine reads from the flat keys.
      const named = pllList(c).filter(q => !q.sys);
      for (const [id, st] of Object.entries(v)) {
        const q = named.find(n => n.id === id);
        if (!q) throw bad('PLL', id, named.map(n => n.id));
        const inputs = q.def.inputs || [], muls = q.def.multipliers || [], divs = q.def.dividers || [];
        const pres = q.def.prediv || [];
        if (st.in !== undefined && !inputs[st.in]) throw bad(`plls.${id}.in`, st.in, inputs.map((i, n) => `${n}=${i.name}`));
        if (st.pre !== undefined && !pres.some(d => String(d) === String(st.pre))) throw bad(`plls.${id}.pre`, st.pre, pres.map(String));
        if (st.mul !== undefined && !muls.some(mu => String(mu) === String(st.mul))) throw bad(`plls.${id}.mul`, st.mul, muls.map(String));
        if (st.div !== undefined && !divs.some(d => String(d) === String(st.div))) throw bad(`plls.${id}.div`, st.div, divs.map(String));
      }
    } else {
      throw new Error(`setClock: unknown field "${k}"`);
    }
  }

  const changed = {};
  batch('Clock', () => {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'pre' || k === 'preSrc') S.clock[k] = Object.assign(S.clock[k] || {}, v);
      else if (k === 'plls') {
        S.clock.plls = S.clock.plls || {};
        for (const [id, st] of Object.entries(v)) S.clock.plls[id] = Object.assign(S.clock.plls[id] || {}, st);
      } else S.clock[k] = v;
    }
    if (!S.clock.performance) delete S.clock.performanceConfirmed;
    if (!hseFeedsSysclk()) return;
    const h = hseSetting();
    if (!h || S.periph[h.pid].settings[h.setting] !== h.neutral) return;   // already the user's choice: leave it
    setSetting(h.pid, h.setting, h.crystal);
    const r = (M.peripherals[h.pid].remaps || [])[S.periph[h.pid].remap] || { pins: {} };
    changed.hse = {
      pid: h.pid, setting: h.setting, choice: h.crystal,
      pins: h.signals.map(sig => r.pins[sig]).filter(Boolean),
      signals: h.signals,
    };
  });
  return changed;
}

// selectPeripheral() stays in the UI: it re-renders, and the engine never touches
// the DOM. Selection is view state anyway — no undo step.
