// =============================================================================
//  resources.js — conflicts that are not about pins.
//
//  Two of them on CH32V00x, both from AGENT-1's data blocks:
//
//  EXTI  one interrupt line per pin NUMBER, shared by every port. AFIO_EXTICR
//        picks which port drives the line, so PA3 and PC3 can never both be
//        external interrupts. That is a hard conflict.
//
//  DMA   one channel serves several peripherals, and only one of them at a time.
//        Two requests the user configured on one channel are a hard conflict;
//        requests on a controller or a peripheral that is off are warnings.
//
//  NVIC  which vectors the user switched on, and at what PFIC priority. Not a
//        conflict so much as the other resource that is not a pin, and it shares
//        this file because a DMA channel interrupt is one object seen from both.
//
//  Both conflicts are reported through E.resources and folded into E.issues, so the
//  tree and the centre panel show them with no UI change.
//
//  The state the user builds here - `S.dma.requests` and `S.nvic` - is defined in
//  model.js initState(), round-tripped by project.js and undone by history.js like
//  everything else. The setters below are the only way to change it.
// =============================================================================
import { M, S, isEnabled, pinExists, neutralChoice, requiredSignals } from './model.js';
import { piocProvidesHandler } from './piocbench.js';
import { normaliseParamDefs, validateParam, paramDefs, paramValue, paramApplies, selectedChannels, injectedChannels, adcPair, setParam, activeInstances, channelParamBlocks, channelParamValue, setChannelParam } from './params.js';
import { isConstParam } from './util.js';
import { record, batch } from './history.js';
import { setSetting } from './engine.js';
import { rccWord } from './codegen.js';
import { timerLinks, timerMoeWarnings, timerDeadtimeNs, adcTrigger } from './timeline.js';
import { adcTiming, clockCalc, hsadcTiming, timerFrequency, usartBaud, spiClock, qspiClock, periphClockMhz } from './clock.js';

// EXTI line a pin can drive, or null. `lines` maps a selector value to a pin.
export function extiLineOf(pin) {
  const lines = (M.exti || {}).lines || {};
  for (const [line, sel] of Object.entries(lines)) {
    for (const [value, p] of Object.entries(sel)) if (p === pin) return { line, value };
  }
  return null;
}

// Pins the user asked to be external interrupts.
const extiPins = () => Object.entries(S.manual)
  .filter(([pin, sig]) => sig === 'GPIO_EXTI' && pinExists(pin))
  .map(([pin]) => pin);

export function extiState() {
  if (!M.exti || !M.exti.lines) return null;
  const lines = {}, issues = [];
  for (const pin of extiPins()) {
    const hit = extiLineOf(pin);
    if (!hit) {
      issues.push({
        kind: 'exti', severity: 'conflict', pins: [pin], owners: ['GPIO'],
        text: `${pin} cannot be an external interrupt: no AFIO_EXTICR selector routes it to a line`,
      });
      continue;
    }
    (lines[hit.line] ||= []).push({ pin, value: hit.value });
  }
  for (const [line, users] of Object.entries(lines)) {
    if (users.length < 2) continue;
    const names = users.map(u => u.pin);
    issues.push({
      kind: 'exti', severity: 'conflict', pins: names, owners: M.codegen?.exti ? ['GPIO', 'EXTI'] : ['GPIO'], line,
      text: `${names.join(' and ')} both need ${line} — AFIO_EXTICR selects one port per line, so only one of them can be an external interrupt`,
    });
  }
  return { lines, issues };
}

export function extiRoutes() {
  if (!M.codegen?.exti) return [];
  return Object.entries(extiState().lines)
    .filter(([, users]) => users.length === 1)
    .map(([line, users]) => ({ bit: Number(line.slice(4)), pin: users[0].pin }))
    .sort((a, b) => a.bit - b.bit);
}

// The peripheral a DMA request name belongs to: SPI1_RX -> SPI1, ADC1 -> ADC1.
const requestOwner = name => M.codegen?.dma_request_owners?.[name]?.peripheral ||
  (M.peripherals[name] ? name : String(name).split('_')[0]);

export function dmaOwnerOn(request) {
  const pid = requestOwner(request);
  if (!M.peripherals[pid]) return false;
  const setting = M.codegen?.dma_request_owners?.[request]?.setting;
  if (!setting) return isEnabled(pid);
  const row = M.peripherals[pid].settings.find(s => s.name === setting);
  return !!row && S.periph[pid].settings[setting] !== neutralChoice(row).name;
}

export function dmaEnableRule(request) {
  return M.codegen?.dma_request_enable?.find(rule => new RegExp(rule.match).test(request));
}

// =============================================================================
//  Multiple controllers — CH32H417 is the first part with two (DMA1 and DMA2,
//  RM ch.10), and it needed a second real capability at the same time: its 16
//  channels are a true DMAMUX crossbar (ANY of 123 named requests onto ANY
//  channel, via DMA_MuxChannelConfig), not the small per-channel fixed table
//  every other shipped part has. `M.dma` stays a single controller OBJECT,
//  unchanged, on every part that has one - CH32V006/CH32L103/CH32X035's own
//  `dma:` blocks and every test against them are untouched. It may ALSO be a
//  LIST of controller objects; `dmaControllers()` is the one place that
//  normalises either shape, so every function below reads the same shape
//  regardless of how many controllers the part has - the same "additive
//  widening, old shape still the common case" pattern `signal_groups:` and
//  `embed:` already established.
//
//  A controller entry carries EITHER `requests:` (the fixed hardware table
//  every existing part uses - channel -> its own small, silicon-wired list)
//  OR `mux:` (the crossbar shape - see below), never both.
//
//  `mux:` shape:
//    mux:
//      base: 8                    # this controller's channels are GLOBAL
//      count: 8                   # numbers base+1 .. base+count - DMA1 base 0
//                                  # count 8 (channels 1-8), DMA2 base 8 count 8
//                                  # (channels 9-16), matching the RM's own mux
//                                  # numbering (RM ch.10) so a channel number
//                                  # alone resolves its controller with no extra
//                                  # field on the stored request.
//      sdk_call: DMA_MuxChannelConfig   # fn(globalMuxChannel, requestValue)
//      requests: { ADC1: 5, ADC2: 6, ... }   # name -> DMAMUX's own numeric ID
//                                              # (RM Table 10-2), the SAME shared
//                                              # catalogue every mux controller
//                                              # on the part can route.
export const dmaControllers = () => {
  const d = M && M.dma;
  if (!d) return [];
  return Array.isArray(d) ? d : [d];
};

/**
 * The controller object that owns a GLOBAL channel number - resolved, never
 * stored a second time on the request itself (the same "derive it, don't
 * duplicate it" rule `pinNum()` follows for a pin's owner). A fixed-table
 * controller owns whatever channel keys its own `requests:` map has (channel
 * numbers there have always been local strings, e.g. "1".."8" on every
 * single-controller part today - unaffected); a `mux:` controller owns
 * `base+1 .. base+count`.
 */
export function dmaControllerFor(channel) {
  const ch = String(channel);
  for (const c of dmaControllers()) {
    if (c.mux) {
      const base = c.mux.base || 0, count = c.mux.count || 0, n = Number(ch);
      if (Number.isFinite(n) && n > base && n <= base + count) return c;
    } else if (c.requests && ch in c.requests) {
      return c;
    }
  }
  return null;
}

/** Every request name a `mux:` controller can route, name -> its numeric ID. */
const muxCatalogue = c => (c.mux && c.mux.requests) || {};

export function dmaState() {
  const controllers = dmaControllers();
  if (!controllers.length) return null;
  const channels = {}, issues = [], enabledControllers = [];
  for (const d of controllers) {
    const controller = d.controller && M.peripherals[d.controller] ? d.controller : null;
    const on = !!(controller && isEnabled(controller));
    if (on && controller) enabledControllers.push(controller);
    // Which switched-on peripherals a fixed-table channel can carry, for the channel
    // table only. Not an issue: a peripheral raises a request only with its own DMA
    // enable bit, which the generator sets for configured requests alone, and two of
    // those on one channel are dmaConflicts()' hard conflict.
    if (!d.requests) continue;
    for (const [ch, requests] of Object.entries(d.requests)) {
      const live = (requests || []).filter(dmaOwnerOn);
      channels[ch] = { requests: requests || [], live };
    }
  }
  // `controller`/`enabled` stay singular for the single-controller case - every
  // existing caller (the DMA tab's own header, mainly) reads them as scalars,
  // and a part with exactly one controller must answer them exactly as before.
  return {
    controller: controllers.length === 1 ? controllers[0].controller : null,
    controllers: controllers.map(d => d.controller),
    channels, enabled: controllers.length === 1 ? enabledControllers.includes(controllers[0].controller) : enabledControllers.length > 0,
    enabledControllers, issues,
  };
}

/**
 * Per-channel state for a MUX controller — the crossbar equivalent of `dmaState()`'s
 * fixed-table `channels` map, which `dmaState()` deliberately skips for a `mux:`
 * controller (`if (!d.requests) continue;`, above): a crossbar channel's set of LEGAL
 * requests is not a small, fixed list worth enumerating (it is the WHOLE shared
 * catalogue, every channel, `dmaLegalChannels()`'s own doc-comment), so what is worth
 * showing per channel is not "what it could carry" but what it ACTUALLY carries.
 *
 * That is not simply "the configured request, or nothing": DMAMUX's `CHANNELx_MUX`
 * field is 0-INDEXED (RM:13209-13228, "0000000: DMA request input 1") and
 * `ch32h417_dma.c:625` writes `DMA_Requestx - 1` into it, so an UNCONFIGURED channel's
 * register reads its RESET value, 0 — which decodes back to request ID 1, not "no
 * request routed". Rendering an unconfigured channel as empty would claim the silicon
 * does something it does not (main, board 2026-09-14, the same fact AGENT-1 used to
 * confirm codegen's mux-before-struct-fill ordering is SAFER than the vendor's own).
 * `resetRequest` names that ID-1 request so the overview can say so honestly, and
 * `resetLive` says whether ITS OWN owner happens to be switched on right now — the
 * exact condition under which an "unconfigured" channel is not actually idle.
 */
export function dmaMuxChannels(controller) {
  if (!controller || !controller.mux) return [];
  const base = controller.mux.base || 0, count = controller.mux.count || 0;
  const catalogue = muxCatalogue(controller);
  let resetRequest = null;
  for (const [name, id] of Object.entries(catalogue)) if (Number(id) === 1) { resetRequest = name; break; }
  const resetOwner = resetRequest ? requestOwner(resetRequest) : null;
  const resetLive = !!resetRequest && dmaOwnerOn(resetRequest);
  const configuredByChannel = {};
  for (const r of dmaRequests()) (configuredByChannel[r.channel] ||= []).push(r);
  const out = [];
  for (let i = 1; i <= count; i++) {
    const channel = String(base + i);
    out.push({ channel, configured: configuredByChannel[channel] || [], resetRequest, resetOwner, resetLive });
  }
  return out;
}

// =============================================================================
//  DMA requests — what the user asked the controller to move
// =============================================================================
//  `M.dma.requests` is the hardware map: channel -> the request lines wired to it.
//  On CH32V006 every request name appears on exactly ONE channel, so the channel is
//  not a choice at all - it is a consequence of the request. `legalChannels` is
//  computed from the map rather than assumed, so a part whose request CAN go to more
//  than one channel gets a real selector and this part gets fixed text. A one-entry
//  list means the control is not shown, exactly as with gpio.speeds.
//
//  `S.dma.requests` is a LIST, not a map, because regenerating after a save/open
//  cycle has to produce byte-identical C and object key order is not something to
//  rely on. It is kept sorted by channel then request name, so two users who added
//  the same requests in a different order still generate the same file.
//
//  `id` is the request name. A request line is a single piece of silicon: it cannot
//  be added twice, so it is its own identity, it survives a .wchproj round trip
//  unchanged, and a human reading the saved file can tell what it is.

// The sole controller, for a caller that has not been (and does not need to be)
// generalised — kept working byte-for-byte on every single-controller part, since
// `dmaControllers()` there is always a one-element list holding the exact object
// `M.dma` already was.
const dmaCfg = () => dmaControllers()[0] || {};

/**
 * Request name -> the channels that can serve it. A fixed-table controller
 * answers from its own hardware map, unchanged; a `mux:` controller answers its
 * WHOLE channel range for any request its catalogue names, because the crossbar
 * really can route any of them to any of its channels — that IS the hardware
 * fact, not a placeholder for one.
 */
export function dmaLegalChannels(request) {
  const out = [];
  for (const c of dmaControllers()) {
    if (c.requests) {
      for (const [ch, list] of Object.entries(c.requests)) {
        if ((list || []).map(String).includes(String(request))) out.push(String(ch));
      }
    } else if (c.mux && String(request) in muxCatalogue(c)) {
      const base = c.mux.base || 0, count = c.mux.count || 0;
      for (let i = 1; i <= count; i++) out.push(String(base + i));
    }
  }
  return [...new Set(out)].sort((a, b) => Number(a) - Number(b));
}

/** Every request this part has. A `mux:` request has no ONE home channel — it
 * carries `channel: ''`, and `dmaLegalChannels()` above is the real answer for
 * "where can this go"; a fixed-table request keeps its one true channel exactly
 * as before, since that IS the hardware fact for that shape. */
export function dmaAllRequests() {
  const out = [];
  const seen = new Set();
  for (const c of dmaControllers()) {
    if (c.requests) {
      for (const [ch, list] of Object.entries(c.requests)) {
        for (const r of list || []) {
          const name = String(r);
          if (seen.has(name)) continue;    // a name a second controller (or channel) also names is the SAME request, not a second one - dmaLegalChannels() is the real answer for "where can it go"
          seen.add(name);
          out.push({ request: name, channel: String(ch), owner: requestOwner(r) });
        }
      }
    } else if (c.mux) {
      // A crossbar's catalogue is typically shared across every mux controller on
      // the part (CH32H417: the SAME 123 names, routable through DMA1 or DMA2) - the
      // first controller to name a request wins the list entry, since which channel
      // it is offered "at" is meaningless for a crossbar row anyway (channel: '').
      for (const r of Object.keys(muxCatalogue(c))) {
        if (seen.has(r)) continue;
        seen.add(r);
        out.push({ request: r, channel: '', owner: requestOwner(r) });
      }
    }
  }
  return out.sort((a, b) => (a.channel === b.channel ? a.request.localeCompare(b.request) : Number(a.channel) - Number(b.channel)));
}

/** The ones not added yet — what an "Add" control should offer. */
export const dmaAddableRequests = () =>
  dmaAllRequests().filter(r => !(S.dma.requests || []).some(x => x.id === r.request));

/** Normalised DMA_InitTypeDef parameter definitions for ONE controller — the same
 * schema as params:. `channel` resolves which controller (`dmaControllerFor()`),
 * because two real controllers may not share one `channel_params:` block, even
 * though on CH32H417 today they happen to (same struct, same fields, twice). */
export function dmaParamDefs(channel) {
  const c = channel !== undefined ? dmaControllerFor(channel) : dmaCfg();
  const list = c && c.channel_params;
  if (!Array.isArray(list)) return [];
  return normaliseParamDefs(list);
}

const dmaDefOf = (key, channel) => dmaParamDefs(channel).find(d => d.key === key);

/** Starting values for a request: the definition defaults, then dma.request_defaults. */
export function dmaRequestDefaults(request, channel) {
  const out = {};
  for (const d of dmaParamDefs(channel)) out[d.key] = d.default;
  const c = channel !== undefined ? dmaControllerFor(channel) : dmaCfg();
  const seed = c && (c.request_defaults || {})[request];
  if (seed && typeof seed === 'object') {
    for (const [k, v] of Object.entries(seed)) {
      const d = dmaDefOf(k, channel);
      if (!d) continue;                       // the data names a parameter that is gone
      try { out[k] = validateParam(d, v, `dma.request_defaults.${request}.${k}`); }
      catch (e) { /* a bad starting value is not worth refusing to load the part for */ }
    }
  }
  return out;
}

const byChannelThenName = (a, b) =>
  (a.channel === b.channel ? String(a.id).localeCompare(String(b.id)) : Number(a.channel) - Number(b.channel));

/** Everything the DMA Settings tab renders, one row per added request. */
export function dmaRequests() {
  if (!dmaControllers().length) return [];
  return (S.dma.requests || []).map(r => ({
    id: r.id,
    request: r.request,
    owner: requestOwner(r.request),
    channel: String(r.channel),
    legalChannels: dmaLegalChannels(r.request),
    params: { ...r.params },
  })).sort(byChannelThenName);
}

const findRequest = id => (S.dma.requests || []).find(r => r.id === id);

// The peripheral that switches a channel's controller, or null when the data names none.
const controllerPid = channel => {
  const c = dmaControllerFor(channel);
  return c && c.controller && M.peripherals[c.controller] ? c.controller : null;
};

/** Is the controller that owns this channel switched on? Only its requests reach the code. */
export const dmaControllerOn = channel => { const c = controllerPid(channel); return !c || isEnabled(c); };

// The first non-neutral choice of the controller's own switch: "Activated" and kin.
function controllerOnChoice(pid) {
  const s = (M.peripherals[pid].settings || []).find(x => x.type !== 'checkboxes');
  const on = s && s.choices.find(c => c !== neutralChoice(s));
  return on ? [s.name, on.name] : null;
}

function switchControllerOn(channel) {
  const pid = controllerPid(channel), on = pid && !isEnabled(pid) && controllerOnChoice(pid);
  if (on) S.periph[pid].settings[on[0]] = on[1];
  return on ? pid : null;
}

/** A format-1 project generated DMA whatever the controller said: switch on each one its
 * requests need, so it opens to the same code, and say so. */
export function normaliseDmaControllers() {
  const out = [];
  for (const r of dmaRequests()) {
    const pid = switchControllerOn(r.channel);
    if (pid) out.push(`${pid} was off with DMA ${r.request} configured; switched on, as the generated code already had it`);
  }
  return out;
}

/**
 * Add a request. The channel comes from the hardware map; pass one only when the
 * part offers more than one and the user picked. Throws on a request this part does
 * not have, and on adding the same request twice - one request line, one user.
 */
export function addDmaRequest(request, channel) {
  const name = String(request);
  const legal = dmaLegalChannels(name);
  if (!legal.length) {
    const all = dmaAllRequests().map(r => r.request);
    throw new Error(`${M.mcu.name} has no DMA request "${name}"${all.length ? ` (has: ${all.join(', ')})` : ''}`);
  }
  const already = findRequest(name);
  if (already) throw new Error(`${name} is already on DMA channel ${already.channel}`);
  const ch = channel === undefined ? legal[0] : String(channel);
  if (!legal.includes(ch)) throw new Error(`DMA request ${name} cannot use channel ${ch} — it is wired to ${legal.join(', ')}`);
  record(`Add DMA ${name}`);
  switchControllerOn(ch);            // asking for a request is asking for its controller
  (S.dma.requests ||= []).push({ id: name, request: name, channel: ch, params: dmaRequestDefaults(name, ch) });
  S.dma.requests.sort(byChannelThenName);
  return name;
}

export function removeDmaRequest(id) {
  const i = (S.dma.requests || []).findIndex(r => r.id === id);
  if (i < 0) throw new Error(`No DMA request "${id}" is configured`);
  record(`Remove DMA ${id}`);
  S.dma.requests.splice(i, 1);
}

/** Move a request to another channel it is actually wired to. */
export function setDmaRequest(id, patch) {
  const r = findRequest(id);
  if (!r) throw new Error(`No DMA request "${id}" is configured`);
  if (!patch || patch.channel === undefined) return;
  const ch = String(patch.channel);
  const legal = dmaLegalChannels(r.request);
  if (!legal.includes(ch)) throw new Error(`DMA request ${r.request} cannot use channel ${ch} — it is wired to ${legal.join(', ')}`);
  record(`DMA ${id} channel`);
  r.channel = ch;
  S.dma.requests.sort(byChannelThenName);
}

/** One DMA_InitTypeDef field, validated exactly like a peripheral parameter. */
export function setDmaParam(id, key, value) {
  const r = findRequest(id);
  if (!r) throw new Error(`No DMA request "${id}" is configured`);
  const d = dmaDefOf(key, r.channel);
  if (!d) {
    const known = dmaParamDefs(r.channel).map(x => x.key).join(', ');
    throw new Error(`DMA has no parameter "${key}"${known ? ` (has: ${known})` : ''}`);
  }
  if (d.readonly) throw new Error(`DMA.${d.name} is fixed by the hardware and cannot be set`);
  const v = validateParam(d, value, `${r.request}.${d.name}`);
  record(`DMA ${id} ${d.name}`);
  (r.params ||= {})[key] = v;
  return v;
}

export function dmaParamValue(id, key) {
  const r = findRequest(id);
  if (!r) return undefined;
  if (r.params && r.params[key] !== undefined) return r.params[key];
  const d = dmaDefOf(key, r.channel);
  return d ? d.default : undefined;
}

/** Run the one-click repair a resource issue carries (`issue.fix`), as one undo step. */
export function applyFix(fix) {
  batch(fix.label, () => {
    const [a, b, c] = fix.args;
    if (fix.op === 'param') setParam(a, b, c);
    else if (fix.op === 'channelParam') setChannelParam(a, b, c, fix.args[3]);
    else if (fix.op === 'dmaParam') setDmaParam(a, b, c);
    else if (fix.op === 'dmaRemove') removeDmaRequest(a);
    else if (fix.op === 'dmaAdd') addDmaRequest(a);
    else if (fix.op === 'dmaAddWord') setDmaParam(addDmaRequest(a), 'psize', 'Word');
    else if (fix.op === 'dmaOn') switchControllerOn(a);
    else if (fix.op === 'dmaParams') for (const [k, v] of Object.entries(b)) setDmaParam(a, k, v);
    else if (fix.op === 'nvic') setNvicVector(a, b);
    else if (fix.op === 'nvicGroup') setNvicGroup(a);
    else if (fix.op === 'setting') setSetting(a, b, c);
    else throw new Error(`Unknown fix "${fix.op}"`);
  });
}

/** The register encoding behind a chosen option, for codegen. */
export function dmaParamRegisterValue(id, key) {
  const r = findRequest(id);
  const d = dmaDefOf(key, r && r.channel);
  if (!d) return undefined;
  const v = dmaParamValue(id, key);
  if (!d.options) return v;
  const hit = d.options.find(o => String(o.name) === String(v));
  return hit ? hit.value : undefined;
}

/**
 * Two requests the user configured on one channel. This is a HARD conflict, not the
 * soft "this channel is shared" warning dmaState() reports about what is merely
 * switched on: the user has explicitly asked for both, and the channel can serve one.
 * codegen turns it into an #error rather than last-wins code.
 */
export function dmaConflicts() {
  const byCh = {};
  for (const r of dmaRequests()) (byCh[r.channel] ||= []).push(r);
  const out = [];
  for (const [channel, rows] of Object.entries(byCh)) {
    if (rows.length < 2) continue;
    const owner = dmaControllerFor(channel);
    out.push({
      channel,
      ids: rows.map(r => r.id),
      owners: [...new Set(rows.map(r => r.owner))],
      text: `${(owner && owner.controller) || 'DMA'} channel ${channel} is configured for ${rows.map(r => r.request).join(' and ')}`
        + ' — one channel serves one request at a time',
    });
  }
  return out.sort((a, b) => Number(a.channel) - Number(b.channel));
}

/**
 * A coupling the data deliberately does not automate (AGENT-1, round 2): SPI1 moving
 * 16-bit frames needs half-word widths on both sides of the transfer. Nothing enforces
 * it, so say so rather than generate a silent mismatch.
 */
function dmaCouplingWarnings() {
  const out = [];
  for (const r of dmaRequests()) {
    if (dmaControllerOn(r.channel)) out.push(...dmaDirectionWarnings(r));
    const ps = (S.periph[r.owner] || {}).params || {};
    const wide = Object.entries(ps).some(([k, v]) => /data|size|frame|width/i.test(k) && /16/.test(String(v)));
    if (!wide) continue;
    const psize = dmaParamValue(r.id, 'psize'), msize = dmaParamValue(r.id, 'msize');
    if (psize === undefined && msize === undefined) continue;
    if (String(psize) === 'Half Word' && String(msize) === 'Half Word') continue;
    const owner = dmaControllerFor(r.channel);
    out.push({
      kind: 'dma', severity: 'warning', owners: [r.owner, owner && owner.controller].filter(Boolean),
      text: `${r.owner} moves 16-bit data but ${r.request} transfers ${psize} / ${msize}`
        + ' — both widths should be Half Word or the transfer is misaligned',
      fix: { label: `Set ${r.request} widths to Half Word`, op: 'dmaParams', args: [r.id, { psize: 'Half Word', msize: 'Half Word' }] },
    });
  }
  return out;
}

function dmaDirectionWarnings(r) {
  const ctrl = dmaControllerFor(r.channel);
  const owners = [r.owner, ctrl.controller];
  const out = [];
  const expected = ctrl.request_defaults?.[r.request]?.dir;
  const actual = dmaParamValue(r.id, 'dir');
  if (expected && actual && actual !== expected && /(_TX|_RX|^(ADC|DAC)\d+)$/.test(r.request)) {
    out.push({
      kind: 'dma', severity: 'warning', owners,
      text: `DMA ${r.request} uses ${actual} but the request expects ${expected}`,
      fix: { label: `Set ${r.request} to ${expected}`, op: 'dmaParam', args: [r.id, 'dir', expected] },
    });
  }
  if (!/^(SPI|USART)\d+_(TX|RX)$/.test(r.request) || !isEnabled(r.owner)) return out;
  const key = r.owner.startsWith('SPI') ? 'direction' : 'mode';
  const mode = paramDefs(r.owner).some(d => d.key === key)
    ? paramValue(r.owner, key) : S.periph[r.owner].settings.Mode;
  const incompatible = r.request.endsWith('_TX') ? /^(Receive only|RX only|1 line RX)\b/i : /^(Transmit only|TX only|1 line TX)\b/i;
  if (incompatible.test(mode)) out.push({
    kind: 'dma', severity: 'warning', owners,
    text: `DMA ${r.request} is incompatible with ${r.owner} ${mode}`,
    fix: { label: `Remove DMA ${r.request}`, op: 'dmaRemove', args: [r.id] },
  });
  return out;
}

/** A request the user configured on a peripheral that is now off: the channel is still
 * set up, but nothing raises the request — the NVIC rule (nvicIssues) for DMA. */
function dmaOwnerOffWarnings() {
  return dmaRequests().filter(r => !dmaOwnerOn(r.request)).map(r => ({
    kind: 'dma', severity: 'warning', channel: r.channel,
    owners: [r.owner, (dmaControllerFor(r.channel) || {}).controller].filter(Boolean),
    text: `DMA ${r.request} is configured but ${[r.owner, M.codegen?.dma_request_owners?.[r.request]?.setting].filter(Boolean).join(' ')} is switched off — nothing will trigger it`,
    fix: { label: `Remove DMA ${r.request}`, op: 'dmaRemove', args: [r.id] },
  }));
}

function dmaManualSteps() {
  return dmaRequests().filter(r => dmaControllerOn(r.channel) && dmaOwnerOn(r.request) &&
    dmaParamDefs(r.channel).some(d => d.request_enable && dmaParamValue(r.id, d.key)) &&
    !dmaEnableRule(r.request)).map(r => ({
    kind: 'manual', severity: 'warning', owners: [r.owner],
    text: `${r.owner}: Enable the ${r.request} DMA request in firmware after configuring the channel and buffer.`,
  }));
}

/** A DMA interrupt needs both halves: the channel's TCIE/HTIE/TEIE and its NVIC vector. */
const dmaInterrupts = r => ['tcie', 'htie', 'teie'].filter(k => dmaParamValue(r.id, k) === true);

export function dmaIrqHandlers(vectors) {
  const handlers = new Map();
  const spec = M.codegen?.dma_irq;
  if (!spec?.status || !spec.clear) return handlers;
  for (const r of dmaRequests()) {
    if (!dmaControllerOn(r.channel)) continue;
    const v = dmaVector(r.channel, vectors);
    if (!v?.enabled || v.fixed || !v.handler || !v.irqn) continue;
    for (const key of dmaInterrupts(r)) {
      const flag = `${v.peripheral}_IT_${key.slice(0, 2).toUpperCase()}${v.channel}`;
      if (!handlers.has(v.handler)) handlers.set(v.handler, new Map());
      handlers.get(v.handler).set(flag, v.peripheral);
    }
  }
  return handlers;
}

function dmaIrqWarnings() {
  const vectors = nvicVectors(), out = [];
  const its = dmaInterrupts;
  const owners = r => [r.owner, (dmaControllerFor(r.channel) || {}).controller].filter(Boolean);
  const live = dmaRequests().filter(r => dmaControllerOn(r.channel));
  for (const r of live) {
    const v = dmaVector(r.channel, vectors);
    if (v && !v.enabled && its(r).length) out.push({
      kind: 'dma', severity: 'warning', channel: r.channel, owners: owners(r),
      text: `DMA ${r.request} enables ${its(r).map(k => k.toUpperCase()).join('/')} but the ${v.name} vector is off in NVIC Settings — ${v.handler || 'the handler'} never runs`,
      fix: { label: `Enable ${v.name} interrupt`, op: 'nvic', args: [v.name, { enabled: true }] },
    });
  }
  for (const v of vectors.filter(x => x.enabled)) {
    const on = live.filter(r => dmaVector(r.channel, vectors)?.name === v.name);
    if (on.length && !on.some(r => its(r).length)) out.push({
      kind: 'dma', severity: 'warning', channel: on[0].channel, owners: owners(on[0]),
      text: `${v.name} interrupt is on but DMA ${on.map(r => r.request).join(', ')} enables no channel interrupt (TC/HT/TE) — ${v.handler || 'the handler'} never runs`,
      fix: { label: `Enable the transfer complete interrupt of ${on[0].request}`, op: 'dmaParam', args: [on[0].id, 'tcie', true] },
    });
  }
  return out;
}

/** Requests on a controller that is off: kept in the project, left out of the code. */
function dmaControllerOffWarnings() {
  const by = {};
  for (const r of dmaRequests()) if (!dmaControllerOn(r.channel)) (by[controllerPid(r.channel)] ||= []).push(r);
  return Object.entries(by).map(([pid, rows]) => ({
    kind: 'dma', severity: 'warning', channel: rows[0].channel,
    owners: [pid, ...new Set(rows.map(r => r.owner))],
    text: `${pid} is switched off, so DMA ${rows.map(r => r.request).join(', ')} ${rows.length > 1 ? 'are' : 'is'} not in the generated code`,
    fix: { label: `Switch ${pid} on`, op: 'dmaOn', args: [rows[0].channel] },
  }));
}

// =============================================================================
//  NVIC — which interrupt vectors are on, and at what priority
// =============================================================================
//  The PFIC is NOT the Cortex-M scheme. `PFIC_IPRIORx` gives every vector a byte and
//  implements TWO of its bits ([5:0] are reserved, fixed to 0 and write-invalid; RM
//  6.5.2.21), and the maximum nesting depth is 2. `nvic.scheme.groups` carries the
//  variants; the ranges come from the ACTIVE group, never from a hardcoded 0-15.
//
//  Where the nesting depth itself is configured is CSR 0x804 (INTSYSCR), written by the
//  SDK startup; `nvic.scheme.startup` records which group that is, nvicIssues() warns
//  when the active group matches none, and nothing here writes the CSR.

const nvicCfg = () => (M && M.nvic) || {};
export const nvicScheme = () => nvicCfg().scheme || null;
export const nvicGroups = () => ((nvicCfg().scheme || {}).groups || []);
export const nvicGroup = () => nvicGroups()[S.nvic.group] || null;
/** `scheme.startup` rows (the SDK startup's CSR 0x804) that select a different group from the active one. */
export const nvicStartupMismatch = () => {
  const g = nvicGroup();
  return g ? ((nvicScheme() || {}).startup || []).filter(r => r.group !== g.name) : [];
};
export const intsyscrHex = r => `0x${Number(r.intsyscr).toString(16).toUpperCase()}`;

/** The EXTI lines the configuration has actually claimed, as numbers. */
function claimedExtiLines() {
  const ex = extiState();
  if (!ex) return [];
  return Object.keys(ex.lines).map(l => Number(String(l).replace(/\D+/g, ''))).filter(Number.isFinite);
}

/**
 * A vector is available when something can raise it.
 *
 * A vector that declares `lines:` is raised by a PIN, not by a peripheral being
 * switched on in the settings - EXTI has no "Mode: Enable", it has pins. So its
 * availability is "at least one of my lines is claimed". That is keyed off the data's
 * own `lines:` key rather than off the peripheral being called EXTI, so a part that
 * groups some other vector the same way gets the same treatment for free.
 */
function vectorAvailable(v) {
  if (v.system) return true;                       // NMI, SysTick, the software interrupt
  if (Array.isArray(v.lines) && v.lines.length === 2) {
    return claimedExtiLines().some(n => n >= v.lines[0] && n <= v.lines[1]);
  }
  if (!v.peripheral) return true;
  if (!M.peripherals[v.peripheral]) return false;  // the part does not have it at all
  return isEnabled(v.peripheral);
}

/** Clamp a priority into the active group's range, or null when there is no group. */
function nvicRange(which) {
  const g = nvicGroup();
  const spec = g && g[which];
  if (!spec) return null;
  return { min: spec.min || 0, max: spec.max === undefined ? 0 : spec.max, bits: spec.bits || 0 };
}

/** Everything the NVIC Settings tab and the System Core overview render. */
export function nvicVectors() {
  const list = nvicCfg().vectors;
  if (!Array.isArray(list)) return [];
  return list.map(v => {
    const st = (S.nvic.vectors || {})[v.name] || {};
    return {
      name: String(v.name),
      vector: v.vector,
      irqn: v.irqn || null,          // IRQn_Type member — NVIC_InitStructure.NVIC_IRQChannel
      handler: v.handler || null,    // the startup-table symbol the user's ISR must be called
      peripheral: v.peripheral || null,
      channel: v.channel === undefined ? null : v.channel,
      description: v.description || '',
      system: !!v.system,
      fixed: !!v.fixed,              // NMI and HardFault cannot be switched off
      // An EXTI vector may cover MANY lines: CH32X035's EXTI7_0 / EXTI15_8 / EXTI25_16
      // carry 26 between them, so `lines: [first, last]` (inclusive) is how one row
      // stands for a group. A vector with no `lines:` is simply not an EXTI group.
      lines: Array.isArray(v.lines) && v.lines.length === 2 ? [v.lines[0], v.lines[1]] : null,
      available: vectorAvailable(v),
      enabled: v.fixed ? true : !!st.enabled,
      preempt: st.preempt === undefined ? (nvicRange('preempt') || { min: 0 }).min : st.preempt,
      sub: st.sub === undefined ? (nvicRange('sub') || { min: 0 }).min : st.sub,
      isr_us: st.isr_us ?? null,     // the user's estimate of the handler's run time, for the Waveforms IRQ lanes
    };
  });
}

const vectorDef = name => (nvicCfg().vectors || []).find(v => String(v.name) === String(name));

/** The vector an ADC raises EOC/JEOC on. H417's ADC1_2 names ADC1 as its peripheral but serves ADC2 too. */
export const adcVector = (pid, vectors = nvicVectors()) => vectors.find(v => v.peripheral === pid)
  || vectors.find(v => /^ADC[\d_]+$/.test(v.name) && v.name.slice(3).split('_').includes(pid.slice(3))) || null;

const TIM_VEC_RE = { up: /_?UP$/, cc: /_?CC$/, trg: /_?TRG(?:_COM)?$/, brk: /_?BRK$/ };
/** The NVIC vector carrying a timer interrupt source ('up' | 'cc' | 'trg' | 'brk'). */
export function timerVectorFor(pid, kind, vectors = nvicVectors()) {
  const mine = vectors.filter(v => v.peripheral === pid);
  if (mine.length <= 1) return mine[0] || null;
  const re = TIM_VEC_RE[kind];
  return (re && mine.find(v => re.test(v.name))) || null;
}

/** The vector of a (global) DMA channel: its controller's name and LOCAL channel number. */
export function dmaVector(channel, vectors = nvicVectors()) {
  const c = dmaControllerFor(channel);
  const local = c && c.mux ? Number(channel) - (c.mux.base || 0) : Number(channel);
  return (c && vectors.find(v => v.peripheral === c.controller && Number(v.channel) === local)) || null;
}

/**
 * The vector an EXTI line raises. Looked up line -> vector, which is the direction
 * every question is actually asked in: "the user made PA3 an external interrupt, which
 * vector has to be on?" Many lines map to one vector, so enabling a second line in the
 * same group enables nothing new - the group is already on.
 */
export function nvicVectorForLine(line) {
  const n = Number(line);
  if (!Number.isFinite(n)) return null;
  return nvicVectors().find(v => v.lines && n >= v.lines[0] && n <= v.lines[1]) || null;
}

/**
 * The vectors the configured external interrupts need, each once. `extiState()` gives
 * the lines; this turns them into the rows the NVIC tab should light up, so the tab
 * lists three vectors rather than twenty-six lines.
 */
export function extiVectorsNeeded() {
  const ex = extiState();
  if (!ex) return [];
  const out = new Map();
  for (const [line, users] of Object.entries(ex.lines)) {
    const num = Number(String(line).replace(/\D+/g, ''));
    const v = nvicVectorForLine(num);
    if (!v) continue;
    const row = out.get(v.name) || { vector: v, lines: [], pins: [] };
    row.lines.push(num);
    row.pins.push(...users.map(u => u.pin));
    out.set(v.name, row);
  }
  return [...out.values()].sort((a, b) => a.vector.vector - b.vector.vector);
}

/** Enable a vector, or set its priority. Validated against the ACTIVE group. */
export function setNvicVector(name, patch) {
  const v = vectorDef(name);
  if (!v) {
    const known = (nvicCfg().vectors || []).map(x => x.name).join(', ');
    throw new Error(`${M.mcu.name} has no interrupt vector "${name}"${known ? ` (has: ${known})` : ''}`);
  }
  const p = patch || {};
  if (v.fixed && p.enabled === false) {
    throw new Error(`${name} cannot be disabled — it is always active on this core`);
  }
  for (const which of ['preempt', 'sub']) {
    if (p[which] === undefined) continue;
    const r = nvicRange(which);
    if (!r) throw new Error(`${M.mcu.name} has no priority grouping data, so ${which} priority cannot be set`);
    const n = Number(p[which]);
    if (!Number.isInteger(n) || n < r.min || n > r.max) {
      throw new Error(`${name}: ${which} priority ${p[which]} is outside ${r.min}-${r.max}`
        + ` for "${(nvicGroup() || {}).name || 'the active grouping'}"`);
    }
  }
  if (p.isr_us != null && !(Number(p.isr_us) > 0 && Number.isFinite(Number(p.isr_us)))) {
    throw new Error(`${name}: ISR time ${p.isr_us} µs must be a positive number`);
  }
  record(`${name} interrupt`);
  const st = ((S.nvic.vectors ||= {})[name] ||= {});
  if (p.enabled !== undefined) st.enabled = !!p.enabled;
  if (p.preempt !== undefined) st.preempt = Number(p.preempt);
  if (p.sub !== undefined) st.sub = Number(p.sub);
  if (p.isr_us === null) delete st.isr_us;
  else if (p.isr_us !== undefined) st.isr_us = Number(p.isr_us);
  return st;
}

/**
 * Change the priority grouping. Priorities already set are clamped into the new
 * group's range rather than silently left out of it - a 1-bit preempt field cannot
 * hold the 3 that a wider grouping allowed.
 */
export function setNvicGroup(index) {
  const groups = nvicGroups();
  const i = Number(index);
  if (!groups[i]) throw new Error(`${M.mcu.name} has no interrupt priority grouping ${index} (it has ${groups.length})`);
  record('Interrupt priority grouping');
  S.nvic.group = i;
  for (const st of Object.values(S.nvic.vectors || {})) {
    for (const which of ['preempt', 'sub']) {
      if (st[which] === undefined) continue;
      const r = nvicRange(which);
      if (r) st[which] = Math.min(Math.max(st[which], r.min), r.max);
    }
  }
  return i;
}

/**
 * Parameters set on a peripheral that is switched OFF. Round-3 P2 is "configuration
 * must reach the C", and this is the one way it silently does not: the generator only
 * emits a section for an enabled peripheral, so a baud rate typed into a USART nobody
 * turned on is a value the user believes they set and the code has never heard of.
 *
 * A warning rather than a conflict - nothing is wrong with the silicon, the user just
 * has not finished. It names the peripheral so the UI can link to it, the same way the
 * NVIC warning does.
 *
 * "The user changed it" is `paramValue() !== d.default`, and that comparison is only
 * true of a parameter the user can actually reach. Two kinds cannot be, and both read
 * as changed until they are skipped here (AGENT-1, BOARD 2026-09-12T20:49Z):
 *
 *   - a `const:` member. `paramValue()` returns `d.const` for it on purpose while
 *     `d.default` is `undefined`, so EVERY const member of a switched-off peripheral
 *     compared unequal - although it is never drawn and cannot be typed into. On
 *     CH32H417 that reported `ADC1 has Dual-ADC mode set` on a disabled ADC1, and
 *     `--strict` exits 2 on a warning, so it failed the gate. The workaround was a
 *     `default:` mirroring every `const:` in `data/sources/H417/peripheral_extras.yaml`;
 *     with this clause those mirrors are AGENT-1's to strip.
 *   - the inapplicable half of a mutually-exclusive pair. `paramApplies()` is what the
 *     Parameter Settings table asks before it draws a row, and asking it here is what
 *     stops `SWPMI has 2 settings changed (Loopback, Loopback)` - one field, counted
 *     once per alternative.
 *
 * Both are the same rule: this loop must consider exactly the parameters the table
 * offers, which is why it now uses the table's own two predicates rather than its own.
 */
function paramReachWarnings() {
  const out = [];
  for (const pid of Object.keys(M.peripherals)) {
    if (isEnabled(pid)) continue;
    const changed = [];
    for (const d of paramDefs(pid)) {
      if (d.readonly || isConstParam(d) || d.derive !== undefined || !paramApplies(pid, d)) continue;
      const v = paramValue(pid, d.key);
      if (v === undefined || String(v) === String(d.default)) continue;
      changed.push(d.name);
    }
    const store = (S.periph[pid] || {}).channelParams || {};
    for (const [ch, vals] of Object.entries(store)) {
      if (vals && Object.keys(vals).length) changed.push(`channel ${ch}`);
    }
    if (!changed.length) continue;
    out.push({
      kind: 'params', severity: 'warning', owners: [pid],
      text: `${pid} has ${changed.length === 1 ? '' : changed.length + ' settings changed ('}`
        + `${changed.join(', ')}${changed.length === 1 ? ' set' : ')'} but is switched off`
        + ' — none of it reaches the generated code until the peripheral is enabled',
    });
  }
  return out;
}

/**
 * An external interrupt the user configured whose vector is not enabled. The pin is
 * routed and the line is claimed, and nothing will ever fire - which is invisible
 * until it is 3am. The mirror of the "enabled but nothing can raise it" warning.
 */
function extiVectorWarnings() {
  const out = [];
  for (const row of extiVectorsNeeded()) {
    if (row.vector.enabled) continue;
    out.push({
      kind: 'nvic', severity: 'warning', owners: [...new Set(['EXTI', row.vector.peripheral].filter(Boolean))],
      text: `${row.pins.join(', ')} ${row.pins.length === 1 ? 'is an external interrupt' : 'are external interrupts'}`
        + ` but ${row.vector.name} is not enabled — nothing will fire.`
        + ` One vector covers line${row.vector.lines[0] === row.vector.lines[1] ? '' : 's'}`
        + ` ${row.vector.lines[0]}${row.vector.lines[0] === row.vector.lines[1] ? '' : `-${row.vector.lines[1]}`},`
        + ' so enabling it once covers all of them',
      fix: { label: `Enable ${row.vector.name}`, op: 'nvic', args: [row.vector.name, { enabled: true }] },
    });
  }
  return out;
}

/** Timer warnings the Waveforms tab shows (a link that carries nothing, outputs held off by MOE), here so Pinout shows them too. */
const timerLinkWarnings = () => [
  ...timerLinks().filter(l => l.warn).map(l => ({
    kind: 'timer', severity: 'warning', owners: [...new Set([l.pid || l.to, l.from])],
    text: `${l.from} → ${l.to}: ${l.warn}`, ...(l.fix && { fix: l.fix }),
  })),
  ...timerMoeWarnings().map(t => ({
    kind: 'timer', severity: 'warning', owners: [t.pid], text: t.moeWarn,
    fix: { label: `Set ${t.pid} MOE on`, op: 'param', args: [t.pid, 'moe', 'Yes'] },
  })),
];

/**
 * ADC set-ups that build but do not do what they look like: no channel ticked (rank 1
 * stays at its reset value, IN0), or a trigger pin routed on the "Regular group
 * external trigger" row while the trigger source is something else, and the reverse.
 * Only ADCs whose sequence length follows the ticked channels are checked.
 */
function adcWarnings(clock) {
  const out = [];
  const warn = (pid, text, fix) => out.push({ kind: 'adc', severity: 'warning', owners: [pid], text, ...(fix && { fix }) });
  const vectors = nvicVectors();
  const itOn = (pid, k) => isEnabled(pid) && String(paramValue(pid, k)) === 'Yes';
  const awdOn = pid => isEnabled(pid) && (M.peripherals[pid].params || []).some(d => d && d.key === 'awd')
    && String(paramValue(pid, 'awd')) !== 'Disabled';
  const adcItUsers = name => Object.keys(M.peripherals).filter(p => /^ADC\d*$/.test(p) && adcVector(p, vectors)?.name === name
    && (itOn(p, 'eocie') || (injectedChannels(p).length && itOn(p, 'jeocie')) || (awdOn(p) && itOn(p, 'awdie'))));
  for (const pid of Object.keys(M.peripherals)) {
    // Raw `params`, not paramDefs(): this runs on every compute() for every peripheral.
    const raw = M.peripherals[pid].params || [];
    if (!raw.some(d => d && d.derive === 'channel_count') || !isEnabled(pid)) continue;
    if (!selectedChannels(pid).length && !injectedChannels(pid).length) {
      warn(pid, `${pid} is on but no channel is ticked — rank 1 stays at IN0 and the sequence converts nothing you chose`);
    }
    const inj = injectedChannels(pid);
    if (inj.length > 4) {
      warn(pid, `${pid} has ${inj.length} injected channels ticked, but the injected sequence holds 4 (JSQ1..JSQ4) — untick ${inj.length - 4}`);
    }
    const jt = raw.find(d => d && d.key === 'jtrig'), ja = raw.find(d => d && d.key === 'jauto');
    if (inj.length && jt && ja && paramValue(pid, 'jauto') === true && String(paramValue(pid, 'jtrig')) !== String(jt.default)) {
      warn(pid, `${pid} auto-injection (JAUTO) runs the injected group after every regular sequence, so the injected external trigger must be off (RM: JEXTTRIG=0 in auto-injection mode)`,
        { label: `Set ${pid} injected trigger to ${jt.default}`, op: 'param', args: [pid, 'jtrig', jt.default] });
    }
    const yes = k => raw.some(d => d && d.key === k) && String(paramValue(pid, k)) === 'Yes';
    const disc = yes('disc'), jdisc = inj.length > 0 && yes('jdisc');
    const off = k => ({ label: `Set ${pid} ${k === 'disc' ? 'DISCEN' : 'JDISCEN'} to No`, op: 'param', args: [pid, k, 'No'] });
    if (disc && jdisc) warn(pid, `${pid} sets both DISCEN and JDISCEN — the RM allows discontinuous mode on one group only`, off('jdisc'));
    if ((disc || jdisc) && inj.length && paramValue(pid, 'jauto') === true) {
      warn(pid, `${pid} auto-injection (JAUTO) cannot run with discontinuous mode (RM)`, off(disc ? 'disc' : 'jdisc'));
    }
    const awd = awdOn(pid);
    if (awd) {
      const hi = Number(paramValue(pid, 'awd_high')), lo = Number(paramValue(pid, 'awd_low'));
      if (lo > hi) {
        warn(pid, `${pid} analog watchdog low threshold (${lo}) is above high threshold (${hi}) — every conversion trips AWD`,
          { label: `Set ${pid} AWD low threshold to ${hi}`, op: 'param', args: [pid, 'awd_low', hi] });
      }
    }
    const vec = adcVector(pid, vectors);
    if (vec && !vec.enabled && (yes('eocie') || (inj.length && yes('jeocie')) || (awd && yes('awdie')))) {
      warn(pid, `${pid} raises an ADC interrupt (EOCIE/JEOCIE/AWDIE) but the ${vec.name} vector is off in NVIC Settings — ${vec.handler || 'the handler'} never runs`,
        { label: `Enable ${vec.name} interrupt`, op: 'nvic', args: [vec.name, { enabled: true }] });
    }
    if (vec && vec.enabled && vec.peripheral === pid && raw.some(d => d && d.key === 'eocie') && !adcItUsers(vec.name).length) {
      warn(pid, `${vec.name} interrupt is on but no ADC on it sets EOCIE, JEOCIE or AWDIE — ${vec.handler || 'the handler'} never runs unless your code enables an ADC interrupt`);
    }
    // ADC_STATR EOC is set when the regular GROUP ends (every RM), so with SCAN and no DMA
    // RDATAR holds only the last rank. A dual pair reads through the master: adcDualWarnings.
    const reg = selectedChannels(pid).length, pr = adcPair(pid);
    if (reg > 1 && !(pr && pr.dual && S.periph[pid].settings.Mode === pr.dual) && !dmaRequests().some(r => r.owner === pid)) {
      const req = dmaAddableRequests().find(r => r.owner === pid);
      warn(pid, `${pid} scans ${reg} regular channels but has no DMA — EOC comes once per sequence, so your code reads only the last channel and the others are overwritten in RDATAR`,
        req && { label: `Add DMA ${req.request}`, op: 'dmaAdd', args: [req.request] });
    }
    if (M.peripherals[pid].adc) {
      const t = adcTiming(pid, M, S, clock());
      for (const w of (t || {}).warnings || []) warn(pid, `${pid}: ${w}`);
      const tr = t && adcTrigger(pid);
      if (tr && tr.hz && t.sequenceUs * tr.hz > 1e6 * (1 + 1e-9)) {
        warn(pid, `${pid}: the ${t.sequenceUs} µs sequence is longer than the ${Math.round(1e9 / tr.hz) / 1000} µs between`
          + ` ${tr.timer} ${tr.event} triggers — the ADC is still converting when the next one arrives`);
      }
    }
    // The injected pair is checked only while injected channels are ticked: jtrig applies only then.
    for (const [name, key, what] of [['Regular group external trigger', 'trig', 'trigger'], ['Injected group external trigger', 'jtrig', 'injected trigger']]) {
      const row = (M.peripherals[pid].settings || []).find(s => s.name === name);
      if (!row || !raw.some(d => d && d.key === key) || (key === 'jtrig' && !inj.length)) continue;
      const trig = String(paramValue(pid, key));
      const pinOn = S.periph[pid].settings[row.name] !== neutralChoice(row).name;
      const pinTrig = trig.startsWith('External pin');
      if (pinOn && !pinTrig) {
        warn(pid, `${pid} routes an external ${what} pin but its ${what} is ${trig} — the pin starts nothing`,
          { label: `Set ${row.name} to ${neutralChoice(row).name}`, op: 'setting', args: [pid, row.name, neutralChoice(row).name] });
      } else if (!pinOn && pinTrig && !/OPA/.test(trig)) {
        warn(pid, `${pid} waits for the external ${what} pin but the ${name} row is Disable — nothing starts a conversion`);
      }
    }
  }
  if (M.peripherals.HSADC && isEnabled('HSADC')) {
    const timing = M.clock?.prescalers?.HSADC ? hsadcTiming(M, S, clock()) : null;
    if (timing?.warning) warn('HSADC', timing.warning);
    const chs = selectedChannels('HSADC');
    if (chs.length > 1) {
      warn('HSADC', `HSADC has ${chs.length} channels ticked, but HSADC_ChannelConfig selects one active channel (CFGR.CHSEL) — all ticked pads are configured as analog inputs and CHSEL is left on ${chs[chs.length - 1]}`);
    }
    const raw = M.peripherals.HSADC.params || [];
    const hsIt = ['it_eoc', 'it_dma_end', 'it_burst_end'].some(k => raw.some(d => d && d.key === k) && String(paramValue('HSADC', k)) === 'Yes');
    const vec = vectors.find(v => v.peripheral === 'HSADC');
    if (vec && !vec.enabled && hsIt) {
      warn('HSADC', `HSADC raises an interrupt (EOC/DMAEnd/BurstEnd) but the ${vec.name} vector is off in NVIC Settings — ${vec.handler || 'the handler'} never runs`,
        { label: `Enable ${vec.name} interrupt`, op: 'nvic', args: [vec.name, { enabled: true }] });
    }
    if (vec && vec.enabled && !hsIt) {
      warn('HSADC', `${vec.name} interrupt is on but HSADC enables none of EOC, DMAEnd or BurstEnd — ${vec.handler || 'the handler'} never runs unless your code enables an HSADC interrupt`);
    }
  }
  return out;
}

/**
 * A dual-ADC pair (RM 11.2.7) that will not run as set: the two Mode rows disagree, the
 * slave has its own trigger, the master's DMA cannot carry both results, or the channels
 * break the chosen mode's rules. DUALMOD codes: 5 and 9 use only the injected group,
 * 3/4/7/8 interleave one regular channel, 1/2/6 convert the regular groups together.
 */
function adcDualWarnings(clock) {
  const out = [];
  const timing = p => adcTiming(p, M, S, clock());
  for (const [master, P] of Object.entries(M.peripherals)) {
    const pair = P.adc && P.adc.dual_slave && adcPair(master);
    if (!pair || !pair.dual) continue;
    const { slave } = pair;
    const warn = (text, fix) => out.push({ kind: 'adc', severity: 'warning', owners: [master, slave], text, ...(fix && { fix }) });
    const modeOf = p => S.periph[p].settings.Mode, mOn = modeOf(master) === pair.dual, sOn = modeOf(slave) === pair.dual;
    if (mOn !== sOn) {
      const off = mOn ? slave : master;
      warn(`${mOn ? master : slave} is ${pair.dual} but ${off} is ${modeOf(off)} — the pair runs in dual mode only when both Mode rows say so`,
        { label: `Set ${off} Mode to ${pair.dual}`, op: 'setting', args: [off, 'Mode', pair.dual] });
      continue;
    }
    if (!mOn) continue;
    if (String(paramValue(slave, 'mode_dual')) !== String(pair.modeName)) {
      warn(`${slave} dual mode is ${paramValue(slave, 'mode_dual')} but ${master} says ${pair.modeName} — ${master}'s DUALMOD decides, the ${slave} bits are reserved`,
        { label: `Set ${slave} dual mode to ${pair.modeName}`, op: 'param', args: [slave, 'mode_dual', pair.modeName] });
    }
    if (!/SWSTART/.test(String(paramValue(slave, 'trig')))) {
      const sw = ((paramDefs(slave).find(d => d.key === 'trig') || {}).options || []).find(o => /SWSTART/.test(o.name));
      warn(`${slave} is the dual-mode slave, so its trigger must be Software (SWSTART) — ${master}'s trigger starts both and a second one makes ${slave} convert on its own (RM 11.2.7)`,
        sw && { label: `Set ${slave} trigger to SWSTART`, op: 'param', args: [slave, 'trig', sw.name] });
    }
    const m = pair.mode;
    const jtrigDef = paramDefs(slave).find(d => d.key === 'jtrig');
    if (m !== 6 && m !== 7 && m !== 8 && jtrigDef && paramApplies(slave, jtrigDef) && !/JSWSTART/.test(String(paramValue(slave, 'jtrig')))) {
      const sw = (jtrigDef.options || []).find(o => /JSWSTART/.test(o.name));
      warn(`${slave} is the dual-mode slave, so its injected trigger must be Software (JSWSTART) — ${master}'s JEXTSEL starts both injected groups (RM 11.2.7)`,
        sw && { label: `Set ${slave} injected trigger to JSWSTART`, op: 'param', args: [slave, 'jtrig', sw.name] });
    }
    if (m === 5 || m === 9) continue;   // injected group only: no regular data to move
    const dma = dmaRequests(), mine = dma.find(r => r.owner === master);
    if (!mine) {
      const req = dmaAddableRequests().find(r => r.owner === master);
      warn(`${pair.modeName} returns ${slave}'s result in the upper half of ${master}_RDATAR — add DMA ${master} to read both (RM 11.2.7 note 1)`,
        req && { label: `Add DMA ${req.request} (Word)`, op: 'dmaAddWord', args: [req.request] });
    } else if (String(dmaParamValue(mine.id, 'psize')) !== 'Word') {
      warn(`${master} DMA moves ${dmaParamValue(mine.id, 'psize')}, but dual mode packs ${slave} into bits 31:16 of ${master}_RDATAR — set the peripheral width to Word or ${slave}'s results are lost`,
        { label: `Set ${mine.request} width to Word`, op: 'dmaParam', args: [mine.id, 'psize', 'Word'] });
    }
    const other = dma.find(r => r.owner === slave);
    if (other) {
      warn(`${other.request} is configured, but in dual mode only ${master} has DMA — ${slave}'s results come through ${master}`,
        { label: `Remove DMA ${other.request}`, op: 'dmaRemove', args: [other.id] });
    }
    const ch = [selectedChannels(master), selectedChannels(slave)];
    if ([3, 4, 7, 8].includes(m)) {
      const gap = m === 3 || m === 7 ? 7 : 14;
      if (ch.some(c => c.length !== 1) || ch[0][0] !== ch[1][0]) {
        warn(`${pair.modeName} converts one regular channel on both ADCs — tick the same single channel on ${master} and ${slave}`);
      }
      for (const p of [master, slave]) {
        const slow = ((timing(p) || {}).perChannel || []).find(c => !(c.samplingCycles < gap));
        if (slow) warn(`${p} samples ${slow.sig} for ${slow.samplingCycles} cycles, but ${pair.modeName} starts the other ADC ${gap} ADC clocks later — keep sampling under ${gap} cycles or the two samples overlap`);
      }
    } else {
      const same = ch[0].filter((c, i) => c === ch[1][i]);
      if (same.length) warn(`${master} and ${slave} both convert ${same.join(', ')} at the same rank — in simultaneous mode one channel cannot be sampled by both ADCs at once`);
      const t = [timing(master), timing(slave)], tr = adcTrigger(master);
      if (t[0] && t[1] && Math.abs(t[0].sequenceUs - t[1].sequenceUs) > 1e-6) {
        const longer = Math.max(t[0].sequenceUs, t[1].sequenceUs);
        if (!(tr && tr.hz && longer * tr.hz <= 1e6)) {
          warn(`${master} takes ${t[0].sequenceUs} µs and ${slave} ${t[1].sequenceUs} µs per sequence — simultaneous mode needs equal sequences, or a trigger interval longer than the longer one`);
        }
      }
    }
  }
  return out;
}

/** A vector the user enabled on a peripheral that is now off. */
function nvicIssues() {
  const out = [];
  for (const v of nvicVectors()) {
    if (!v.enabled || v.available || v.fixed) continue;
    out.push({
      kind: 'nvic', severity: 'warning', owners: [v.peripheral].filter(Boolean),
      text: `${v.name} is enabled but ${v.peripheral ? `${v.peripheral} is switched off` : 'nothing raises it'}`
        + ' — the vector will never fire',
      fix: { label: `Disable ${v.name}`, op: 'nvic', args: [v.name, { enabled: false }] },
    });
  }
  // A part with two cores has a startup per core; one of them matching is enough here, codegen names the other.
  const rows = (nvicScheme() || {}).startup || [], bad = nvicStartupMismatch();
  if (rows.length && bad.length === rows.length && nvicVectors().some(v => v.enabled && !v.fixed)) {
    const r = bad[0], i = nvicGroups().findIndex(g => g.name === r.group);
    out.push({
      kind: 'nvic', severity: 'warning', owners: [],
      text: `Priority grouping "${nvicGroup().name}" is not the one ${r.file} selects (CSR 0x804 = ${intsyscrHex(r)}: "${r.group}")`
        + ' — the core reads every priority byte with the startup\'s layout, so the priorities set here are not the ones it uses',
      ...(i >= 0 && { fix: { label: `Set grouping to ${r.group}`, op: 'nvicGroup', args: [i] } }),
    });
  }
  return out;
}

/** The whole NVIC picture, for the System Core overview. */
export function nvicState() {
  if (!nvicCfg().vectors) return null;
  return {
    controller: nvicCfg().controller || 'NVIC',
    scheme: nvicScheme(),
    groups: nvicGroups(),
    group: S.nvic.group,
    vectors: nvicVectors(),
    extiVectors: extiVectorsNeeded(),
    issues: [...nvicIssues(), ...extiVectorWarnings()],
  };
}

const TIM_IT_SPECS = [
  ['it_update', 'up', 'Update'],
  ['it_cc1', 'cc', 'CC1'],
  ['it_cc2', 'cc', 'CC2'],
  ['it_cc3', 'cc', 'CC3'],
  ['it_cc4', 'cc', 'CC4'],
  ['it_trigger', 'trg', 'Trigger'],
  ['it_com', 'trg', 'COM'],
  ['it_break', 'brk', 'Break'],
];

/**
 * Bidirectional TIM_ITConfig <-> NVIC check: warn when a timer enables an interrupt source
 * whose NVIC vector is off (with a one-click fix), or when a timer NVIC vector is on while
 * none of the sources mapped to that vector are enabled in TIM_ITConfig.
 */
function timerIrqWarnings() {
  const vectors = nvicVectors(), out = [];
  if (!vectors.length) return out;
  for (const [pid, P] of Object.entries(M.peripherals)) {
    if (!/^TIM\d+$/.test(pid) || !isEnabled(pid)) continue;
    const raw = P.params || [];
    const byVec = new Map();
    for (const [key, kind, label] of TIM_IT_SPECS) {
      if (!raw.some(d => d && d.key === key)) continue;
      const vec = timerVectorFor(pid, kind, vectors);
      if (!vec) continue;
      let entry = byVec.get(vec.name);
      if (!entry) { entry = { vec, on: [], all: [] }; byVec.set(vec.name, entry); }
      entry.all.push(label);
      if (String(paramValue(pid, key)) === 'Yes') entry.on.push(label);
    }
    for (const { vec, on, all } of byVec.values()) {
      if (on.length && !vec.enabled) {
        out.push({
          kind: 'nvic', severity: 'warning', owners: [pid],
          text: `${pid} enables ${on.join('/')} interrupt (TIM_ITConfig) but the ${vec.name} vector is off in NVIC Settings — ${vec.handler || 'the handler'} never runs`,
          fix: { label: `Enable ${vec.name} interrupt`, op: 'nvic', args: [vec.name, { enabled: true }] },
        });
      } else if (vec.enabled && !on.length) {
        out.push({
          kind: 'nvic', severity: 'warning', owners: [pid],
          text: `${vec.name} interrupt is on in NVIC Settings, but ${pid} enables none of ${all.join('/')} in TIM_ITConfig — ${vec.handler || 'the handler'} never runs unless your code enables one`,
        });
      }
    }
  }
  return out;
}

/**
 * Timer configuration safety checks:
 *  - CCR > ARR (pulse > period) on an active output-compare channel (with a one-click fix);
 *  - dead time >= shortest output phase on a complementary channel (suppresses one output);
 *  - BDTR Break enabled without an active BKIN pin (with a one-click fix when Break Input exists).
 */
function timerSafetyWarnings() {
  const out = [];
  const restricted = M.codegen?.rcc?.ppre2_restricted_timers;
  const active = restricted?.filter(pid => M.peripherals[pid] && isEnabled(pid));
  if (active?.length) {
    // ADC_PLL reuses these bits, so the saved PPRE2 menu value can be inactive.
    const bits = (rccWord().value >>> 11) & 7;
    if (bits >= 5) out.push({
      kind: 'clock', severity: 'conflict', owners: ['RCC', ...active],
      text: `${active.join(', ')} cannot use PPRE2=${bits.toString(2)}. `
        + (S.clock.preSrc.ADC === 'ADC_PLL'
          ? 'Change the USBHS PLL ADC divider so CFGR0[13:11] is below 101.'
          : 'Select PPRE2 /1 or /2.'),
    });
  }
  for (const [pid, P] of Object.entries(M.peripherals)) {
    if (!/^TIM\d+$/.test(pid) || !isEnabled(pid)) continue;
    const st = (S.periph[pid] || {}).settings || {};
    const ts = paramDefs(pid).find(d => d.key === 'ts');
    if (ts && paramApplies(pid, ts)) {
      const source = ts.options?.find(o => o.name === paramValue(pid, 'ts'));
      const signal = { TIM_TS_TI1F_ED: 'CH1', TIM_TS_TI1FP1: 'CH1', TIM_TS_TI2FP2: 'CH2', TIM_TS_ETRF: 'ETR' }[source?.sdk];
      if (signal) {
        const ic = signal === 'ETR' ? null : channelParamBlocks(pid).find(b => b.struct === 'TIM_ICInitTypeDef');
        const input = requiredSignals(pid).has(signal) && (signal === 'ETR'
          || (ic && activeInstances(pid, ic).instances.some(r => `CH${r.n}` === signal)));
        if (!input) out.push({
          kind: 'params', severity: 'warning', owners: [pid],
          text: `${pid} trigger ${source.name} requires ${signal} routed as an input. `
            + (signal === 'ETR' ? 'Route ETR in firmware or select another trigger.'
              : `Select Input Capture on ${signal} or configure the input in firmware.`),
        });
      }
    }
    const period = Number(paramValue(pid, 'period'));
    const dt = timerDeadtimeNs(pid);
    const f = dt > 0 ? timerFrequency(pid) : null;
    for (const r of activeInstances(pid).instances) {
      const choice = String(st[r.setting] || '');
      if (/input/i.test(choice)) continue;
      const pulse = Number(channelParamValue(pid, r.n, 'pulse'));
      if (Number.isFinite(period) && Number.isFinite(pulse) && pulse > period) {
        out.push({
          kind: 'params', severity: 'warning', owners: [pid],
          text: `${pid} CH${r.n} pulse (${pulse}) exceeds period (${period}) — the output stays stuck and CC${r.n} events never fire`,
          fix: { label: `Set ${pid} CH${r.n} pulse to 50% duty`, op: 'channelParam', args: [pid, r.n, 'pulse', Math.floor(period / 2)] },
        });
      } else if (dt > 0 && f && f.hz > 0 && /CH\dN/.test(choice) && channelParamValue(pid, r.n, 'outputnstate') === 'Enable'
        && Number.isFinite(period) && period > 0 && Number.isFinite(pulse)) {
        const duty = Math.min(Math.max(pulse / (period + 1), 0), 1);
        const minPhaseNs = Math.min(duty, 1 - duty) * (1e9 / f.hz);
        if (duty > 0 && duty < 1 && dt >= minPhaseNs) {
          out.push({
            kind: 'params', severity: 'warning', owners: [pid],
            text: `${pid} CH${r.n} dead time (${Math.round(dt)} ns) is at least the shortest output phase (${Math.round(minPhaseNs)} ns) — one complementary output stays suppressed`,
          });
        }
      }
    }
    if ((P.params || []).some(d => d && d.key === 'bdtr_break') && String(paramValue(pid, 'bdtr_break')) === 'Enabled') {
      const bkinSetting = (P.settings || []).find(s => (s.choices || []).some(c => (c.signals || []).some(sig => /^BKIN/.test(sig))));
      const neutralName = bkinSetting ? neutralChoice(bkinSetting)?.name : null;
      const cur = bkinSetting ? st[bkinSetting.name] : null;
      const active = bkinSetting && cur && cur !== neutralName;
      if (bkinSetting && !active) {
        const firstOn = bkinSetting.choices.find(c => (c.signals || []).includes('BKIN')) || bkinSetting.choices.find(c => c.name !== neutralName);
        out.push({
          kind: 'params', severity: 'warning', owners: [pid],
          text: `${pid} enables BDTR Break input (TIM_Break_Enable) but ${bkinSetting.name} is off — no BKIN pin is configured`,
          ...(firstOn ? { fix: { label: `Enable ${pid} ${bkinSetting.name}`, op: 'setting', args: [pid, bkinSetting.name, firstOn.name] } } : {}),
        });
      }
    }
  }
  return out;
}

/**
 * Bus timing checks across USART/UART, I2C, and SPI:
 *  - USART baud rate unreachable (BRR < 1 or > 65535) or error > 3%;
 *  - I2C PCLK below the RM minimum (2 MHz for Standard mode, 4 MHz for Fast mode);
 *  - SPI/QSPI SCK above datasheet maximum (with one-click prescaler fix) or HSCR Mode 2 below 120 MHz.
 */
let busTimingCacheModel = null;
let busTimingCacheKey = '';
let busTimingCacheIssues = [];
function busTimingWarnings(clock) {
  const candidates = Object.entries(M.peripherals)
    .map(([pid, P]) => ({ pid, P, type: /^(U?S?ART|I2C|QSPI|SPI)\d+$/.exec(pid)?.[1] }))
    .filter(x => x.type);
  const key = JSON.stringify([
    M.mcu && M.mcu.name,
    S.clock,
    candidates.map(({ pid }) => {
      const state = S.periph[pid] || {};
      return [pid, state.settings || {}, state.params || {}];
    }),
  ], (_key, value) => value instanceof Set ? [...value].sort() : value);
  if (busTimingCacheModel === M.peripherals && busTimingCacheKey === key) return busTimingCacheIssues;

  const out = [];
  for (const { pid, P, type } of candidates) {
    if (type === 'USART' || type === 'UART') {
      if (!(P.params || []).some(d => d && d.key === 'baud') || !isEnabled(pid)) continue;
      const b = usartBaud(pid, M, S, clock());
      if (b && (b.brr === null || b.brr > 0xFFFF || Math.abs(b.errorPct) > 3)) {
        const detail = b.brr === null ? b.note
          : b.brr > 0xFFFF ? `BRR ${b.brr} exceeds 16-bit maximum (65535)`
            : `actual ${b.actual} Bd (${b.errorPct > 0 ? '+' : ''}${b.errorPct.toFixed(2)}% error, > 3%)`;
        out.push({
          kind: 'clock', severity: 'warning', owners: [pid],
          text: `${pid} baud ${b.requested} Bd at ${Number(b.clockMhz.toFixed(4))} MHz PCLK: ${detail}`,
        });
      }
    } else if (type === 'I2C') {
      const spdDef = (P.params || []).find(d => d && d.sdk_field === 'I2C_ClockSpeed');
      if (!spdDef || !isEnabled(pid)) continue;
      const hz = Number(paramValue(pid, spdDef.key));
      const mhz = periphClockMhz(pid, M, S, clock());
      if (Number.isFinite(hz) && hz > 0 && mhz) {
        const minMhz = hz > 100000 ? 4 : 2;
        if (mhz < minMhz - 1e-9) {
          const mode = hz > 100000 ? 'Fast mode (> 100 kHz)' : 'Standard mode';
          const canDrop = hz > 100000 && mhz >= 2 - 1e-9 && (!spdDef.min || 100000 >= spdDef.min);
          out.push({
            kind: 'clock', severity: 'warning', owners: [pid],
            text: `${pid} ${mode} (${hz} Hz) requires PCLK >= ${minMhz} MHz (currently ${Number(mhz.toFixed(4))} MHz)`,
            ...(canDrop ? { fix: { label: `Set ${pid} speed to 100 kHz`, op: 'param', args: [pid, spdDef.key, 100000] } } : {}),
          });
        }
      }
    } else if (type === 'SPI' || type === 'QSPI') {
      const defs = P.params || [];
      if ((typeof P.max_sck_mhz !== 'number' && !defs.some(d => d && d.key === 'high_speed'))
        || !isEnabled(pid)) continue;
      const sp = type === 'QSPI' ? qspiClock(pid, clock()) : spiClock(pid, M, S, clock(), true);
      if (sp && sp.warnings && sp.warnings.length) {
        const safe = sp.over ? sp.safePrescaler ?? sp.options?.find(o => !o.over)?.name : null;
        for (const w of sp.warnings) {
          const isOver = sp.over && /datasheet maximum/.test(w);
          out.push({
            kind: 'clock', severity: 'warning', owners: [pid],
            text: `${pid}: ${w}`,
            ...(isOver && safe != null ? { fix: { label: `Set ${pid} prescaler to ${safe}`, op: 'param', args: [pid, 'prescaler', safe] } } : {}),
          });
        }
      }
    }
  }
  busTimingCacheModel = M.peripherals;
  busTimingCacheKey = key;
  busTimingCacheIssues = out;
  return busTimingCacheIssues;
}

export function generatedIrqHandlers(vectors) {
  const handlers = new Map();
  for (const [name, flags] of dmaIrqHandlers(vectors)) {
    handlers.set(name, { spec: M.codegen.dma_irq, flags });
  }
  const spec = M.codegen?.exti;
  if (!spec?.status || !spec.clear) return handlers;
  for (const { bit } of extiRoutes()) {
    const v = vectors.find(v => v.lines && bit >= v.lines[0] && bit <= v.lines[1]);
    if (!v?.enabled || v.fixed || !v.handler || !v.irqn) continue;
    if (!handlers.has(v.handler)) handlers.set(v.handler, { spec, flags: new Map() });
    handlers.get(v.handler).flags.set(`EXTI_Line${bit}`, null);
  }
  return handlers;
}

function manualInterruptSteps(vectors) {
  const enabled = vectors.filter(v => v.enabled && !v.fixed && v.irqn);
  if (!enabled.length) return [];
  const generated = generatedIrqHandlers(enabled);
  return enabled.filter(v => !generated.has(v.handler) &&
    !(v.irqn === 'PIOC_IRQn' && M.peripherals.PIOC && isEnabled('PIOC') && piocProvidesHandler()))
    .map(v => ({
      kind: 'manual', severity: 'warning', owners: [v.peripheral || 'NVIC'],
      text: `${v.name}: Provide ${v.handler || `the startup handler for ${v.irqn}`} in firmware and acknowledge the interrupt source. No handler is generated.`,
    }));
}

export function dfsdmFilters() {
  const spec = M.codegen?.dfsdm_filters;
  if (!spec || !isEnabled('DFSDM')) return [];
  const filters = [];
  for (const [n, handle] of spec.handles.entries()) {
    const get = key => paramValue('DFSDM', `flt${n}_${key}`);
    const mode = get('mode');
    if (mode === 'Disable') continue;
    const channel = get('channel');
    const order = get('order');
    const fosr = get('fosr');
    const iosr = get('iosr');
    const errors = [];
    if (S.periph.DFSDM.settings[`Channel ${channel}`] === 'Disable') errors.push(`enable input channel ${channel}`);
    const max = spec.max_fosr[order];
    if (fosr > max) errors.push(`${order} oversampling must not exceed ${max}`);
    if (mode === 'Continuous' && iosr === 0) errors.push('continuous conversion requires IOSR > 0');
    filters.push({ n, handle, channel, order, fosr, iosr, mode, errors });
  }
  return filters;
}

function dfsdmSteps() {
  return dfsdmFilters().flatMap(f => {
    const owners = ['DFSDM'];
    if (f.errors.length) return f.errors.map(error => ({
      kind: 'mode', severity: 'conflict', owners, text: `${f.handle}: ${error}.`,
    }));
    const start = f.mode === 'Injected' ? 'DFSDM_JcSoftStartConversion' : 'DFSDM_RcSoftStartConversion';
    return [{ kind: 'manual', severity: 'warning', owners,
      text: `DFSDM: Call ${start}(${f.handle}) when the input and data consumer are ready.` }];
  });
}

function canFilterSteps() {
  const steps = [];
  for (const pid of Object.keys(M.codegen?.can_filter_banks || {})) {
    if (!isEnabled(pid)) continue;
    const mode = paramValue(pid, 'rx_filter');
    if (mode === 'Disable') continue;
    steps.push({
      kind: 'manual', severity: 'warning', owners: [pid],
      text: mode === 'Hardware'
        ? `${pid}: Verify silicon revision. Revision A does not support hardware filters. Use Software instead.`
        : `${pid}: Call WCHCube_${pid}_Accept(&msg) after CAN_Receive and discard rejected frames. FIFO0 receives all IDs.`,
    });
  }
  return steps;
}

// Everything above, plus the flat issue list compute() folds into E.
export function resourceState() {
  const exti = extiState();
  const dma = dmaState();
  const nvic = nvicState();
  const hard = dmaConflicts().map(c => {
    const owner = dmaControllerFor(c.channel);
    return {
      kind: 'dma', severity: 'conflict', channel: c.channel,
      owners: [...new Set([owner && owner.controller, ...c.owners].filter(Boolean))],
      text: c.text,
    };
  });
  let clk;   // one clockCalc() for every ADC check: compute() has a 5 ms budget
  const clock = () => clk ||= clockCalc();
  const issues = [
    ...((exti && exti.issues) || []),
    ...((dma && dma.issues) || []),
    ...hard,
    ...dmaCouplingWarnings(),
    ...dmaOwnerOffWarnings(),
    ...dmaManualSteps(),
    ...dmaControllerOffWarnings(),
    ...dmaIrqWarnings(),
    ...manualInterruptSteps(nvic?.vectors || []),
    ...canFilterSteps(),
    ...dfsdmSteps(),
    ...paramReachWarnings(),
    ...timerLinkWarnings(),
    ...timerIrqWarnings(),
    ...timerSafetyWarnings(),
    ...busTimingWarnings(clock),
    ...adcWarnings(clock),
    ...adcDualWarnings(clock),
    ...((nvic && nvic.issues) || []),
  ];
  return { exti, dma, nvic, issues };
}
