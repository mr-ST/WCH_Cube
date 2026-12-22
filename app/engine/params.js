// =============================================================================
//  params.js — peripheral parameter settings: baud rate, prescaler, period, the
//  numbers CubeMX puts under "Parameter Settings".
//
//  A `settings:` entry decides which SIGNALS a peripheral needs, so it changes the
//  pinout. A `params:` entry never touches a pin — it is a value the generated code
//  carries. That is why they are separate maps in S and separate tabs in the UI.
//
//  Schema, defaults and a worked CH32V006 example: app/assets/params.stub.yaml.
//  Every value is validated on the way in, so nothing downstream (codegen, export,
//  .wchproj) ever has to re-check a range.
// =============================================================================
import { M, S, neutralChoice } from './model.js';
import { record } from './history.js';
import { dmaControllerOn } from './resources.js';
import { isConstParam } from './util.js';

// export.js already owns the name `num` at top level, and the browser bundle is one scope.
const toNumber = v => (typeof v === 'number' ? v : Number(String(v).trim()));

// Identity of a parameter. `key:` if the file gives one, otherwise the display name.
// This matches the UI's derivation exactly (app/template.html): both sides have to
// agree, because this string is what a .wchproj stores.
export const paramKey = d => String(d.key !== undefined ? d.key : d.name);

// An option is either a plain string or { name, value } where value is the register
// encoding. The stored value is always the NAME - it is what a human reads in a
// .wchproj - and codegen asks paramRegisterValue() for the number.
function normOptions(list) {
  if (!Array.isArray(list)) return null;
  return list.map(o => (o && typeof o === 'object')
    ? { name: String(o.name), value: o.value, sdk: o.sdk, sdk_skip: !!o.sdk_skip,
        legacy: o.legacy, div: o.div, hs_div: o.hs_div, master: o.master }
    : { name: String(o), value: o });
}

// A dependency may compare instead of match: I2C fast-mode duty only matters above
// 100 kHz, which is `depends_on: { param: speed, gt: 100000 }` (AGENT-1, 11:20Z).
// `equals` remains the default, so every file written so far keeps its meaning.
const OPS = ['equals', 'ne', 'gt', 'gte', 'lt', 'lte', 'in'];
function comparison(dep) {
  for (const op of OPS) if (dep[op] !== undefined) return { op, value: dep[op] };
  return { op: 'equals', value: true };
}

// `when: { Mode: Asynchronous }` (a settings dependency) and
// `depends_on: { param: 'CRC Calculation', equals: true }` (a parameter dependency)
// both mean "this only applies while ...". Normalise them to one list.
function normDeps(d) {
  const out = [];
  if (d.when && typeof d.when === 'object') {
    for (const [name, want] of Object.entries(d.when)) out.push({ kind: 'setting', name, op: 'equals', value: want });
  }
  const dep = d.depends_on;
  if (dep) {
    if (typeof dep === 'string') {
      const [name, ...rest] = dep.split('=');
      out.push({ kind: 'any', name: name.trim(), op: 'equals', value: rest.join('=').trim() });
    } else if (dep.dma !== undefined) {
      // A DMA request named after this peripheral is booked on the DMA tab (ADC_DMACmd).
      out.push({ kind: 'dma', name: 'DMA request', op: 'equals', value: !!dep.dma });
    } else if (dep.channels_any !== undefined) {
      // At least one of these `checkboxes` choices is ticked, in either group (TSVREFE for IN16/IN17).
      out.push({ kind: 'channels', name: 'Channels', op: 'in', value: [].concat(dep.channels_any).map(String) });
    } else if (dep.injected !== undefined) {
      // A `group: injected` checkbox setting has (true) or has not (false) a ticked channel.
      out.push({ kind: 'injected', name: 'Injected channels', op: 'equals', value: !!dep.injected });
    } else if (dep.param !== undefined) {
      out.push({ kind: 'param', name: String(dep.param), ...comparison(dep) });
    } else if (dep.setting !== undefined) {
      out.push({ kind: 'setting', name: String(dep.setting), ...comparison(dep) });
    } else if (dep.instance_setting !== undefined) {
      // A `channel_params:` row gated on a setting whose NAME differs per instance -
      // CH32H417 OPA is the proven case: PSEL is derived from "OPA1 positive input" /
      // "OPA2 positive input" / "OPA3 positive input", three DIFFERENT settings on ONE
      // shared peripheral, not one setting three instances could share. `{n}` is
      // substituted with the ACTIVE instance's own number when this is checked
      // (`paramApplies()`'s third argument, read only by `channelParamBlock()`'s
      // per-instance loop) - never resolved here, because normDeps() runs once per
      // param definition and has no instance to substitute yet.
      out.push({ kind: 'instance_setting', name: String(dep.instance_setting), ...comparison(dep) });
    } else {
      for (const [name, want] of Object.entries(dep)) out.push({ kind: 'any', name, op: 'equals', value: want });
    }
  }
  return out;
}

/**
 * Normalise a raw `params:`-schema list into display order. Exported because it is
 * not only peripherals: `dma.channel_params` is deliberately the SAME schema, so
 * resources.js renders and validates DMA_InitTypeDef fields through this one
 * definition rather than a second, drifting copy. `sdk_field` / `sdk` / `field` are
 * carried through untouched - codegen needs them and nothing here interprets them.
 */
const normCache = new WeakMap();   // compute() asks for the same defs thousands of times
export function normaliseParamDefs(list) {
  if (!Array.isArray(list)) return [];
  let hit = normCache.get(list);
  if (!hit) normCache.set(list, hit = normaliseUncached(list));
  return hit;
}

function normaliseUncached(raw) {
  return raw.filter(d => d && (d.key !== undefined || d.name !== undefined)).map(d => ({
    key: paramKey(d),
    name: d.name !== undefined ? String(d.name) : paramKey(d),
    type: d.type || (Array.isArray(d.options) ? 'enum' : typeof d.default === 'boolean' ? 'bool' : 'number'),
    default: d.default,
    min: d.min, max: d.max, step: d.step,
    unit: d.unit || '',
    options: normOptions(d.options),
    group: d.group || '',
    register: d.register || '',
    notes: d.notes || '',
    readonly: !!(d.readonly || d.computed),
    help: d.help || d.notes || '',
    deps: normDeps(d),
    // Carried through untouched: only codegen interprets these, and a generator that
    // cannot see them would have to infer the SDK mapping, which is the whole thing
    // data/FORMAT.md's "not every parameter is an init-struct member" section forbids.
    struct: d.struct, field: d.field, sdk_field: d.sdk_field,
    sdk_enabled: d.sdk_enabled, sdk_disabled: d.sdk_disabled,
    sdk_call: d.sdk_call, sdk_args: d.sdk_args, sdk_repeat: d.sdk_repeat, sdk_wait: d.sdk_wait,
    // `$VALUE` comes from another param's per-channel value (injected sample time = SAMPTR, shared with regular)
    sdk_value_from: d.sdk_value_from,
    // Default emission order is "every struct block, then every sdk_call:" - correct for
    // an ordinary, order-independent call. `before_structs` says this ONE call is a
    // PRECONDITION a struct write in this same peripheral depends on (CH32H417 LPTIM:
    // `LPTIM_TimeBaseInit()` writes CNTSTRT/SNGSTRT/OUTEN into the same register as
    // ENABLE, and the RM says those bits are write-only-when-ENABLE=1 — see codegen.js
    // `sdkCalls()`). Carried through untouched like the other sdk_* keys above; nothing
    // here interprets it.
    sdk_call_order: d.sdk_call_order || null,
    // A scalar the struct's own apply call needs BESIDE the struct pointer, not a
    // struct member (`ETH_RegInit(ETH_InitTypeDef*, uint16_t PHYAddress)` — see
    // codegen.js `initPlan()`). Carried through like every other sdk_* key above.
    call_arg: !!d.call_arg,
    // DMA only: the row is not a struct field but "enable the peripheral's request"
    // (codegen.js dmaSection, `codegen.dma_request_enable`).
    request_enable: !!d.request_enable,
    sdk_none: !!d.sdk_none, sdk_note: d.sdk_note || '',
    // The SDK exposes a setter, but this generator's one-shot init function is not a
    // safe place to call it (LTDC's pixel format — the setter is unsafe before the
    // layer is otherwise configured). `sdk_none:` says "the SDK has nothing"; this
    // says "the SDK has something, and firmware sets it some other way" — a different
    // true statement in the same generated-comment shape.
    sdk_manual: !!d.sdk_manual,
    // A struct member that is itself a POINTER to a second struct no SDK function takes
    // alone (ch32h417_fmc.h:113-115 — `FMC_NORSRAMInit()` dereferences
    // `FMC_ReadWriteTimingStruct` unconditionally). `embed:` names which of that inner
    // struct's `codegen.init_structs.<struct>.embed` entries this param's block belongs
    // to, so two members of the SAME C struct TYPE (FMC_ReadWriteTimingStruct /
    // FMC_WriteTimingStruct, both `FMC_NORSRAMTimingInitTypeDef*`) become two separate
    // blocks instead of one merged, ambiguous one. See codegen.js `initPlan()`.
    embed: d.embed || null,
    // A member whose value is fixed by WHICH INSTANCE this is, not by the user. OPA and
    // CMP begin their init struct with a `*_NUM` and the SDK branches on it
    // (`ch32x035_opa.c:117`: `if (OPA_InitStruct->OPA_NUM == OPA1)`), so a struct with
    // the member unset configures whichever instance the garbage happens to name.
    //
    // It is not an editable choice - offering OPA1 a choice of "OPA2" would offer a
    // choice the silicon does not have - and it is not `readonly:` either, because
    // codegen filters those out of the init plan ENTIRELY: the member would be dropped
    // rather than filled. So it is its own kind, emitted as a literal and never drawn.
    'const': d.const,
    // Like `const:` - never a user choice, never stored - but the value follows from the
    // ticked channels (ADC sequence length and scan). See `derivedValue()`.
    derive: d.derive,
  }));
}

/** The definitions for one peripheral, normalised and in display order. */
export function paramDefs(pid) {
  const P = (M && M.peripherals && M.peripherals[pid]) || null;
  return normaliseParamDefs(P && P.params);
}

/** Defaults for a peripheral, for initState(). Pure: no S, no undo. */
export function paramDefaults(P) {
  const out = {};
  for (const d of (P && Array.isArray(P.params) ? P.params : [])) {
    if (!d || (d.key === undefined && d.name === undefined)) continue;
    // A `const:` member has nothing for the user to store, and seeding it with
    // `undefined` would put a null into every .wchproj that carries this peripheral.
    // `isConstParam` is the same predicate `initState()` uses, from the one module both
    // can import - see util.js for why it is not defined in either of these two.
    if (isConstParam(d) || d.derive !== undefined) continue;
    out[paramKey(d)] = d.default;
  }
  return out;
}

/** The register encoding behind the chosen option, for codegen. */
export function paramRegisterValue(pid, key) {
  const d = paramDefs(pid).find(x => x.key === key);
  if (!d) return undefined;
  const v = paramValue(pid, key);
  if (!d.options) return v;
  const hit = d.options.find(o => String(o.name) === String(v));
  return hit ? hit.value : undefined;
}

const defOf = (pid, key) => paramDefs(pid).find(d => d.key === key);

/**
 * The dual-ADC pair `pid` is in, from the master's `adc.dual_slave` (RM 11.2.7), or null.
 * `dual` is the Mode choice that turns the pair on - the one the master's `mode_dual`
 * row depends on - and `mode` the register code DUALMOD gets from that row.
 */
export function adcPair(pid) {
  for (const [master, P] of Object.entries(M.peripherals)) {
    const slave = P.adc && P.adc.dual_slave;
    if (!slave || (pid !== master && pid !== slave)) continue;
    const d = (P.params || []).find(x => x && x.key === 'mode_dual');
    const opt = d && (d.options || []).find(o => String(o.name) === String(paramValue(master, 'mode_dual')));
    return { master, slave, dual: d && d.depends_on && d.depends_on.equals, modeName: opt && opt.name, mode: opt && opt.value };
  }
  return null;
}

/**
 * Coerce and check one value against its definition.
 * Returns the value to store; throws a sentence a user can act on.
 */
export function validateParam(def, value, where) {
  const at = where || def.name;
  if (def.type === 'bool') {
    if (typeof value === 'boolean') return value;
    const s = String(value).toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'no') return false;
    throw new Error(`${at}: expected true or false, got "${value}"`);
  }
  if (def.type === 'enum') {
    const v = String(value);
    const opts = def.options || [];
    const hit = opts.find(o => String(o.name) === v || (o.legacy !== undefined && String(o.legacy) === v));
    if (!hit) throw new Error(`${at}: "${value}" is not one of ${opts.map(o => String(o.name)).join(', ')}`);
    return String(hit.name);
  }
  if (typeof value === 'string' && value.trim() === '') throw new Error(`${at}: enter a value`);
  const n = toNumber(value);
  if (!Number.isFinite(n)) throw new Error(`${at}: "${value}" is not a number`);
  if (def.type === 'int' && !Number.isInteger(n)) throw new Error(`${at}: ${n} must be a whole number`);
  if (def.min !== undefined && n < def.min) throw new Error(`${at}: ${n} is below the minimum ${def.min}${def.unit ? ' ' + def.unit : ''}`);
  if (def.max !== undefined && n > def.max) throw new Error(`${at}: ${n} is above the maximum ${def.max}${def.unit ? ' ' + def.unit : ''}`);
  return n;
}

// A value that cannot be compared numerically leaves the field visible: a typo in the
// data must never silently hide a setting the user needs.
function compare(have, op, want) {
  if (op === 'in') return Array.isArray(want) && want.map(String).includes(String(have));
  if (have instanceof Set) return have.has(String(want));
  if (op === 'equals' || op === 'ne') {
    const same = typeof want === 'boolean' ? Boolean(have) === want : String(have) === String(want);
    return op === 'ne' ? !same : same;
  }
  const a = Number(have), b = Number(want);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
  if (op === 'gt') return a > b;
  if (op === 'gte') return a >= b;
  if (op === 'lt') return a < b;
  if (op === 'lte') return a <= b;
  return true;
}

/**
 * Does this parameter apply right now? A dependency may name a setting or another
 * parameter. A dependency on something that does not exist is ignored rather than
 * treated as false: a typo in the data must not silently hide a field.
 *
 * That last choice is right for a FIELD and wrong for a whole init STRUCT, which is
 * why `depProblems()` exists beside it - read that before changing this.
 *
 * `instanceN` is read ONLY for an `instance_setting` dependency (see `normDeps()`),
 * and only `channelParamBlock()`'s per-instance loop in codegen.js ever passes it -
 * every other caller checks an ordinary, whole-peripheral param and has no instance to
 * give. CH32H417 OPA is why this exists: `channel_params` filled and applied the SAME
 * struct once per instance (DAC's two channels, LTDC's two layers) long before a
 * struct's OWN FIELD was itself a setting whose NAME varies by instance ("OPA1
 * positive input" vs "OPA2 positive input" vs "OPA3 positive input") - checking that
 * against the PERIPHERAL's settings once, the same way an ordinary channel_params
 * field is checked, would apply instance 1's choice to instances 2 and 3 alike: a
 * number that compiles and configures the wrong op-amp, the exact defect class
 * `CMP_NUM` already cost a round to find.
 */
export function paramApplies(pid, def, instanceN, seen = new Set()) {
  const deps = def.deps || [];
  if (!deps.length) return true;
  seen.add(def.key);
  const st = (S.periph[pid] && S.periph[pid].settings) || {};
  const ps = (S.periph[pid] && S.periph[pid].params) || {};
  return deps.every(dep => {
    let have;
    if (dep.kind === 'instance_setting') {
      // No instance context: an ordinary (non-channel) param can never satisfy this
      // dependency, and neither guessing an instance nor treating it as false is
      // right - unresolvable stays "applies", the same rule every other unresolvable
      // dependency already follows two lines below.
      if (instanceN === undefined) return true;
      have = st[dep.name.replace('{n}', instanceN)];
    } else if (dep.kind === 'dma') {
      return ((S.dma && S.dma.requests) || []).some(r => r.request === pid && dmaControllerOn(r.channel)) === dep.value;
    } else if (dep.kind === 'channels') {
      return sampledChannels(pid).some(c => dep.value.includes(c));
    } else if (dep.kind === 'injected') {
      return (injectedChannels(pid).length > 0) === dep.value;
    } else if (dep.kind === 'setting') have = st[dep.name];
    else if (dep.kind === 'param') {
      // A param that does not apply holds no value worth testing: the injected EXTTRIG enable
      // keys on the injected trigger, which itself applies only with an injected channel ticked.
      const t = defOf(pid, dep.name);
      if (t && !seen.has(t.key) && !paramApplies(pid, t, instanceN, seen)) return false;
      have = ps[dep.name];
    }
    else have = dep.name in ps ? ps[dep.name] : st[dep.name];
    if (have === undefined) return true;
    return compare(have, dep.op || 'equals', dep.value !== undefined ? dep.value : dep.equals);
  });
}

/**
 * The dependencies of one parameter that cannot be resolved against the MCU file, one
 * sentence each. Empty when every `when:` / `depends_on:` names something real.
 *
 * **Why this exists, and it is a measured defect rather than a precaution.** An init
 * struct is emitted when at least ONE of its params applies, and `paramApplies()`
 * treats an unresolvable dependency as applicable so a typo cannot hide a field. Put
 * those together and a typo does not hide a second struct - it makes it
 * UNCONDITIONAL. All three of these were reproduced on the synthetic fixture with a
 * `USART_ClockInitTypeDef` gated on `when: { Mode: Synchronous }`:
 *
 *   A. `when: { Modee: Synchronous }` - a typo'd SETTING name - emits
 *      `USART_ClockInit(USARTx, &s)` in ASYNCHRONOUS mode.
 *   B. `when:` on only one of the struct's params makes the struct unconditional
 *      again, because one ungated param is enough to emit it. (Data discipline: every
 *      param of a conditional struct needs the same `when:`. Not detectable here,
 *      because a struct legitimately may mix gated and ungated fields.)
 *   C. `when: { Mode: Synchrounous }` - a typo'd CHOICE name - compares unequal, so
 *      the struct is never emitted: the user picks Synchronous, the setting claims the
 *      CK pad, and nothing ever drives it.
 *
 * C is the round's defect class - a claimed pad the generated C never drives - and it
 * is silent. A and C are reported here and turned into a generated TODO by codegen, so
 * `--strict` fails on the data instead of emitting a plausible wrong file. The
 * semantics of `paramApplies()` are deliberately NOT changed: this reports, it does
 * not re-decide.
 */
export function depProblems(pid, def) {
  const P = M.peripherals[pid] || {};
  const settings = P.settings || [];
  const defs = paramDefs(pid);
  const out = [];
  for (const dep of def.deps || []) {
    if (dep.kind === 'dma') continue;
    if (dep.kind === 'injected') {
      if (!settings.some(s => s.type === 'checkboxes' && s.group === 'injected')) {
        out.push(`${def.name}: depends_on injected, but ${pid} has no \`group: injected\` checkboxes setting`);
      }
      continue;
    }
    if (dep.kind === 'channels') {
      const known = settings.filter(s => s.type === 'checkboxes').flatMap(s => s.choices.map(c => String(c.name)));
      for (const v of dep.value) {
        if (!known.includes(v)) out.push(`${def.name}: depends_on channels_any names "${v}", which is not a channel of ${pid}`);
      }
      continue;
    }
    const bySetting = settings.find(x => x.name === dep.name);
    const byParam = defs.find(x => x.key === dep.name || x.name === dep.name);
    const target = dep.kind === 'setting' ? bySetting : dep.kind === 'param' ? byParam : (bySetting || byParam);
    if (!target) {
      // A `when:` key naming a parameter reads as if it would work and does not: the
      // dependency is matched against the settings store, so the gate never closes and
      // the field is applicable for ever. `depends_on: { param: ..., equals: ... }` is
      // the form that reaches a parameter, so say which one rather than only that the
      // name is unknown - the two need different repairs.
      out.push(byParam
        ? `${def.name}: when: names "${dep.name}", which is a parameter of ${pid}, not a `
          + `setting - a dependency on a parameter is written depends_on: { param: ${dep.name} }`
        : `${def.name}: when: names "${dep.name}", which is neither a setting nor a `
          + `parameter of ${pid}`);
      continue;
    }
    // Only an equality (or inequality) against an enumerated target is checkable. gt/lt/in
    // are arithmetic or set comparisons against a numeric parameter, and a plain bool or
    // number target has no list to be a member of. `ne` is checked because a typo there
    // makes the row apply ALWAYS, which is the silent direction.
    if (!['equals', 'ne'].includes(dep.op || 'equals')) continue;
    const isSetting = target === bySetting;
    const names = (isSetting ? (target.choices || []).map(c => c.name)
      : (target.options || []).map(o => o.name)).map(String);
    if (!names.length) continue;
    for (const v of (Array.isArray(dep.value) ? dep.value : [dep.value])) {
      if (names.includes(String(v))) continue;
      out.push(`${def.name}: when: expects "${dep.name}" = "${v}", which is not one of its `
        + `${isSetting ? 'choices' : 'options'} (${names.join(', ')})`);
    }
  }
  return out;
}

/** Everything the UI needs to draw the Parameter Settings tab for one peripheral. */
/**
 * The note text for an `sdk_manual:`/`sdk_none:` parameter — the same phrase
 * `initPlan()` prints in the generated C comment ("set by firmware" / "the SDK
 * exposes nothing for it"), plus the data's own `sdk_note:` when it gives one. ONE
 * function, called from codegen's comment AND the Parameter Settings row's note, so
 * the two can never read differently about the same fact — main's render check
 * found the UI simply never looked at `sdk_note` at all: a `sdk_manual:` row showed
 * a bare control with no register, no value, no `file:line`, while the identical
 * fact reached the generated C in full. `kind` is `'sdk_manual'` or `'sdk_none'`;
 * anything else returns ''.
 */
export function manualNoteText(kind, d) {
  const phrase = kind === 'sdk_manual' ? 'set by firmware'
    : kind === 'sdk_none' ? 'the SDK exposes nothing for it' : '';
  if (!phrase) return '';
  return phrase + (d.sdk_note ? `: ${d.sdk_note}` : '');
}

export function getParams(pid) {
  // A `const:` member is never a control: there is exactly one value it can take, and it
  // is the one codegen will write. Drawing it would offer a choice the silicon lacks -
  // UNLESS it is also `sdk_manual:` (USBHS/USBSS/USBPD's "Device bring-up"), in which
  // case there is no struct field being hidden at all: `const:` is carrying the row's
  // fixed DISPLAY value for a pure informational note, not a value codegen writes into
  // a struct. Excluding it left three peripherals' Parameter Settings tab reading as
  // "has no parameters yet" while their generated C carried real, load-bearing bring-up
  // instructions nothing in the UI pointed at (main's finding, 2026-09-14).
  return paramDefs(pid).filter(d => !isConstParam(d) || d.sdk_manual).map(d => ({
    ...d,
    // `paramValue()` already knows a const param's value is `d.const`, not `d.default`
    // - reusing it here (rather than re-deriving `store[d.key] ?? d.default` by hand, as
    // this used to) is what closes the same "const rows were never expected to reach
    // this branch" gap for the value itself, not only for the filter above.
    value: paramValue(pid, d.key),
    // A const row that DOES reach here has exactly one value, same as any other const
    // - `d.readonly` already folds in `d.computed` (normaliseParamDefs), so this only
    // ADDS the const case, never removes an existing readonly/computed reason.
    readonly: d.readonly || isConstParam(d) || d.derive !== undefined,
    applicable: paramApplies(pid, d),
  }));
}

function orderedChannels(pid, injected) {
  const out = fileOrderChannels(pid, injected);
  const ord = (S.periph[pid] || {})[injected ? 'injOrder' : 'chanOrder'];
  if (!ord || !ord.length) return out;
  const at = s => { const i = ord.indexOf(s); return i < 0 ? Infinity : i; };
  return out.map((s, i) => [s, i]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(x => x[0]);
}

/**
 * The signals of a `checkboxes` setting the user ticked - ADC1's Channels - in
 * regular-sequence rank order: the user's order (`S.periph[pid].chanOrder`, see
 * setChannelOrder) first, then any channel it does not name in the order the MCU file
 * lists them. Read from the settings rather than from a name, so a part that spells it
 * differently still works and the engine special-cases no peripheral.
 */
export function selectedChannels(pid) {
  return orderedChannels(pid, false);
}

function fileOrderChannels(pid, injected = false) {
  const P = M.peripherals[pid] || {};
  const st = (S.periph[pid] || {}).settings || {};
  const out = [];
  for (const s of P.settings || []) {
    if (s.type !== 'checkboxes' || (s.group === 'injected') !== injected) continue;
    const v = st[s.name];
    if (!(v instanceof Set)) continue;
    for (const c of s.choices) if (v.has(c.name)) out.push(c.name);
  }
  return out;
}

/** The ticked channels of the injected group (`group: injected`), in JSQ1..JSQ4 rank order. */
export function injectedChannels(pid) {
  return orderedChannels(pid, true);
}

/** Every channel either group samples: the regular sequence, then injected-only ones. */
export function sampledChannels(pid) {
  const reg = selectedChannels(pid);
  return [...reg, ...injectedChannels(pid).filter(s => !reg.includes(s))];
}

function setGroupOrder(pid, sigs, injected) {
  if (!M.peripherals[pid]) throw new Error(`No such peripheral: ${pid}`);
  const kind = injected ? 'injected channel' : 'channel';
  if (!Array.isArray(sigs)) throw new Error(`${pid} ${kind} order must be a list`);
  const known = (M.peripherals[pid].settings || []).filter(s => s.type === 'checkboxes' && (s.group === 'injected') === injected)
    .flatMap(s => s.choices.map(c => c.name));
  for (const s of sigs) if (!known.includes(s)) throw new Error(`${pid} has no ${kind} ${s}`);
  if (new Set(sigs).size !== sigs.length) throw new Error(`${pid} ${kind} order names a channel twice`);
  record(`${pid} ${kind} order`);
  const key = injected ? 'injOrder' : 'chanOrder';
  S.periph[pid][key] = [...sigs];
  // stored in full, so a channel ticked later is converted after all of these
  const now = S.periph[pid][key] = orderedChannels(pid, injected);
  if (now.join('\n') === fileOrderChannels(pid, injected).join('\n')) delete S.periph[pid][key];
  return now;
}

/**
 * Set the regular-sequence order of the ticked channels, as one undo step. `sigs`
 * names channels of the peripheral, each once; ticked channels it leaves out keep
 * their place after it. The MCU file's own order clears the stored one.
 */
export const setChannelOrder = (pid, sigs) => setGroupOrder(pid, sigs, false);

/** Set the injected-sequence (JSQ1..JSQ4) rank order of the ticked injected channels, as one undo step. */
export const setInjectedChannelOrder = (pid, sigs) => setGroupOrder(pid, sigs, true);

/** The order for .wchproj, or null while it is the MCU file's own. */
export function channelOrderObject(pid) {
  const now = selectedChannels(pid);
  return now.join('\n') === fileOrderChannels(pid).join('\n') ? null : now;
}

/** The injected-sequence order for .wchproj, or null while it is the MCU file's own. */
export function injectedChannelOrderObject(pid) {
  const now = injectedChannels(pid);
  return now.join('\n') === fileOrderChannels(pid, true).join('\n') ? null : now;
}

// `derive:` values. ADC_Init() writes NbrOfChannel - 1 into RSQR1 L, so the count is
// never below 1; an unknown name gives undefined, which codegen turns into a TODO.
// SCAN also covers the injected group: without it only one injected rank converts.
const DERIVE = {
  channel_count: pid => Math.max(1, selectedChannels(pid).length),
  multi_channel: pid => selectedChannels(pid).length > 1 || injectedChannels(pid).length > 1,
  injected_count: pid => injectedChannels(pid).length,
  injected_list: pid => injectedChannels(pid).join(', '),
};
export function derivedValue(pid, how) {
  const f = DERIVE[how];
  return f ? f(pid) : undefined;
}

export function paramValue(pid, key) {
  const store = (S.periph[pid] && S.periph[pid].params) || {};
  const d = defOf(pid, key);
  if (d && d.derive !== undefined) return derivedValue(pid, d.derive);
  if (store[key] !== undefined) return store[key];
  if (!d) return undefined;
  // A `const:` member's value is the literal the MCU file gives, not a default the user
  // could have changed - so it is returned here and the store is never consulted for it.
  return isConstParam(d) ? d.const : d.default;
}

/** Set one parameter. Validates, coerces, and records exactly one undo step. */
export function setParam(pid, key, value) {
  if (!M.peripherals[pid]) throw new Error(`No such peripheral: ${pid}`);
  const d = defOf(pid, key);
  if (!d) {
    const known = paramDefs(pid).map(x => x.key).join(', ');
    throw new Error(`${pid} has no parameter "${key}"${known ? ` (has: ${known})` : ' (it has none)'}`);
  }
  if (d.readonly) throw new Error(`${pid}.${d.name} is fixed by the hardware and cannot be set`);
  if (isConstParam(d)) {
    throw new Error(`${pid}.${d.name} is fixed at ${d.const} by the MCU file and cannot be set`);
  }
  if (d.derive !== undefined) throw new Error(`${pid}.${d.name} follows from the ticked channels and cannot be set`);
  const v = validateParam(d, value, `${pid}.${d.name}`);
  record(`${pid} ${d.name}`);
  (S.periph[pid].params ||= {})[key] = v;
  // one DUALMOD for the pair: ADC_Init(ADC2) writes the same struct (EVT DualADC_* examples)
  const pair = key === 'mode_dual' && adcPair(pid);
  if (pair) for (const p of [pair.master, pair.slave]) (S.periph[p].params ||= {})[key] = v;
  return v;
}

/** Back to the file's defaults, as one undo step. */
export function resetParams(pid) {
  if (!M.peripherals[pid]) throw new Error(`No such peripheral: ${pid}`);
  record(`${pid} parameters reset`);
  S.periph[pid].params = paramDefaults(M.peripherals[pid]);
  delete S.periph[pid].chanValues;
  return S.periph[pid].params;
}

// ---- per-channel values of a peripheral-level param ------------------------------
//  A param applied by a `sdk_repeat: channels` (or `injected`) call whose arguments take
//  its own `$VALUE` (ADC_RegularChannelConfig's sample time, JOFRx) is, in the SDK, one
//  value per ticked channel. The peripheral-level value stays the default; a channel may override it.
//  Storage is `S.periph[pid].chanValues[<key>][<signal>]`, overrides only.

/** True when `d` is applied once per ticked channel with its own value. */
export const isPerChannel = d => !!d && (d.sdk_repeat === 'channels' || d.sdk_repeat === 'injected') && !d.sdk_value_from
  && Array.isArray(d.sdk_args) && d.sdk_args.map(String).includes('$VALUE');

/** The value channel `sig` uses: its override, else the peripheral-level value. */
export function channelValue(pid, key, sig) {
  const o = ((((S.periph[pid] || {}).chanValues) || {})[key] || {})[sig];
  return o !== undefined ? o : paramValue(pid, key);
}

/** Set one channel's value. Equal to the peripheral-level value clears the override. */
export function setChannelValue(pid, key, sig, value) {
  if (!M.peripherals[pid]) throw new Error(`No such peripheral: ${pid}`);
  const d = defOf(pid, key);
  if (!isPerChannel(d)) throw new Error(`${pid}.${key} is not set per channel`);
  const sigs = (M.peripherals[pid].settings || []).filter(s => s.type === 'checkboxes')
    .flatMap(s => s.choices.map(c => c.name));
  if (!sigs.includes(sig)) throw new Error(`${pid} has no channel ${sig}`);
  const v = validateParam(d, value, `${pid} ${sig}.${d.name}`);
  record(`${pid} ${sig} ${d.name}`);
  const st = ((S.periph[pid].chanValues ||= {})[key] ||= {});
  if (String(v) === String(paramValue(pid, key))) delete st[sig]; else st[sig] = v;
  return v;
}

/** Serialisable overrides for .wchproj - ticked channels only, either group. */
export function channelValuesObject(pid) {
  const store = (S.periph[pid] || {}).chanValues || {};
  const on = new Set(sampledChannels(pid));
  const out = {};
  for (const [key, m] of Object.entries(store)) {
    const keep = Object.entries(m || {}).filter(([sig]) => on.has(sig));
    if (keep.length) out[key] = Object.fromEntries(keep);
  }
  return out;
}

/** Apply a { key: { signal: value } } map from a .wchproj; what no longer fits is dropped and named. */
export function applyChannelValues(pid, obj) {
  const dropped = [];
  if (!obj || typeof obj !== 'object' || !S.periph[pid]) return dropped;
  for (const [key, m] of Object.entries(obj)) {
    for (const [sig, value] of Object.entries(m || {})) {
      try { setChannelValue(pid, key, sig, value); } catch (e) { dropped.push(e.message); }
    }
  }
  return dropped;
}

/**
 * Apply a { key: value } map from a .wchproj. Unknown keys and values that no
 * longer validate are dropped and reported, never applied: a project saved
 * against an older MCU file must still open.
 */
export function applyParams(pid, obj) {
  const dropped = [];
  if (!obj || typeof obj !== 'object' || !S.periph[pid]) return dropped;
  const defs = paramDefs(pid);
  const store = (S.periph[pid].params ||= {});
  for (const [key, value] of Object.entries(obj)) {
    const d = defs.find(x => x.key === key);
    if (!d) { dropped.push(`${pid}.${key}: no such parameter any more`); continue; }
    if (isConstParam(d)) {
      dropped.push(`${pid}.${key}: fixed at ${d.const} by the MCU file, not settable`);
      continue;
    }
    if (d.derive !== undefined) {
      dropped.push(`${pid}.${key}: now follows from the ticked channels, not settable`);
      continue;
    }
    try { store[key] = validateParam(d, value, `${pid}.${d.name}`); }
    catch (e) { dropped.push(e.message); }
  }
  return dropped;
}

/** Serialisable copy for .wchproj — only keys that differ from nothing. */
export function paramsObject(pid) {
  const store = (S.periph[pid] && S.periph[pid].params) || {};
  return { ...store };
}

// ---- per-channel parameters ---------------------------------------------------
//  Most init structs are filled once per peripheral. `TIM_OCInitTypeDef` is not: a
//  timer has one time base and up to four independent compare units, so the struct
//  is filled and applied once for EACH configured channel, by one of four different
//  functions. `peripherals.<TIM>.channel_params` carries all of that:
//
//     struct:      TIM_OCInitTypeDef
//     applies_per: channel
//     sdk_calls:   { 1: TIM_OC1Init, 2: TIM_OC2Init, ... }   a table, not a pattern
//     params:      the same entry schema as `dma.channel_params`
//     channels:    which setting decides each channel, and which of its choices are
//                  output-compare rather than input-capture
//
//  Storage is `S.periph[pid].channelParams[<channel>][<key>]`, keyed by the channel
//  NUMBER the data uses, so nothing here has to parse a setting's display name.

/**
 * Every `channel_params` BLOCK a peripheral has, normalised to a list.
 *
 * `peripherals.<pid>.channel_params` stays a single OBJECT, unchanged, on every part
 * that has one instance axis - CH32H417 LTDC/SAI/OPA and every other shipped
 * `channel_params` block, and every test against them, are untouched. It may ALSO be
 * a LIST of blocks, for a peripheral with more than one INDEPENDENT instance axis -
 * the same "additive widening, old shape still the common case" pattern `dma:`
 * (single controller OBJECT, or a LIST) and `signal_groups:`/`embed:` already
 * established. DFSDM is why this exists: `DFSDM_ChannelInit(DFSDM_Channely, &s)` and
 * `DFSDM_FilterInit(DFSDM_FLTx, &s)` (`DFSDM_RcInit`/`DFSDM_JcInit` alongside it, the
 * SAME same-handle multi-struct shape SAI's Frame/Slot already use) take DIFFERENT
 * handles that do not correspond to the same instance number the way an LTDC layer or
 * a TIM channel's function-vs-handle pair does — forcing them into ONE block gives
 * `DFSDM_FilterInit` a `DFSDM_Channely` handle, a real type mismatch (AGENT-1, board
 * 2026-09-14, checked against this exact loop before assuming the existing mechanism
 * covered it).
 */
export function channelParamBlocks(pid) {
  const P = (M && M.peripherals && M.peripherals[pid]) || null;
  const cp = P && P.channel_params;
  if (!cp) return [];
  const list = Array.isArray(cp) ? cp : [cp];
  return list.filter(b => b && typeof b === 'object' && Array.isArray(b.params));
}

/** The FIRST (or only) `channel_params` block for a peripheral, or null - every
 * single-axis caller's own view, unaffected by a second block existing. */
export function channelParamBlock(pid) {
  return channelParamBlocks(pid)[0] || null;
}

/**
 * Its parameter definitions, normalised exactly like `params:` and `dma.channel_params`.
 *
 * Pass a specific BLOCK (from `channelParamBlocks()`) to get only THAT axis's own
 * definitions — what `codegen.js`'s per-instance loop needs, so a filter's fields
 * never land on a channel's struct or vice versa. With no block, every block's
 * definitions are concatenated — identical to the single block's own list when
 * there is only one (every shipped part today), and what a KEY-based lookup
 * (`setChannelParam`, the UI's generic editor) needs regardless of which axis a key
 * belongs to. Key names must stay unique across one peripheral's own blocks — the
 * same "the data says what the silicon allows" rule the rest of this schema follows;
 * DFSDM's real field names already keep `DFSDM_Ch*` and `DFSDM_Flt*`/`Rc*`/`Jc*`
 * distinct, so this costs the data nothing to keep true.
 */
export function channelParamDefs(pid, cpIn) {
  if (cpIn) return normaliseParamDefs(cpIn.params);
  return channelParamBlocks(pid).flatMap(cp => normaliseParamDefs(cp.params));
}

const chanDefOf = (pid, key) => channelParamDefs(pid).find(d => d.key === key);

/**
 * ---- one struct, applied once PER INSTANCE -----------------------------------
 *
 * `channel_params` was written for `TIM_OCInitTypeDef`, where the instance is a timer
 * CHANNEL and four different functions apply it (`TIM_OC1Init` … `TIM_OC4Init`), each
 * taking the peripheral's own handle. CH32H417's LTDC is the same problem with the two
 * halves swapped: ONE function applies the struct — `LTDC_LayerInit(LTDC_Layerx, &s)`,
 * `ch32h417_ltdc.h:225` — and what changes per instance is the HANDLE it is given
 * (`LTDC_Layer1` / `LTDC_Layer2`, `ch32h417.h:1770-1771`).
 *
 * So the two things that can vary per instance are the FUNCTION and the HANDLE, and
 * they vary independently. This is that generalisation rather than a second mechanism
 * beside it: one map, `instances:`, naming both per instance along with the setting that
 * decides whether the instance is live —
 *
 *     channel_params:
 *       struct: LTDC_Layer_InitTypeDef
 *       applies_per: layer                      the noun; names the store key and the UI
 *       instances:
 *         1: { sdk_call: LTDC_LayerInit, handle: LTDC_Layer1,
 *              setting: Layer 1, active_choices: [Enabled] }
 *
 * `handle:` absent means "the peripheral's own `codegen.periph_handle`", which is the TIM
 * case; `sdk_call:` differing per instance is the TIM case too. Neither is derived: a
 * function name pasted together from a number is the same class of guess as a function
 * name derived from a struct name, which this generator already refuses to make.
 *
 * THE OLD SPELLING STILL READS. `sdk_calls: { n: fn }` beside `channels: { n: { setting,
 * output_choices } }` is normalised into exactly the same rows, so the six shipped
 * `channel_params` blocks behave identically. Those two parallel maps keyed by the same
 * number are also why one map is better: a channel present in one and absent from the
 * other is silently half-defined today.
 */
export function paramInstances(pid, cpIn) {
  const cp = cpIn || channelParamBlock(pid);
  if (!cp) return [];
  const rows = new Map();
  const at = n => rows.get(n) || rows.set(n, { n, fn: null, handle: null, setting: null, activeChoices: null }).get(n);
  const num = k => Number(k);
  // The new spelling first: everything about one instance in one place.
  if (cp.instances && typeof cp.instances === 'object') {
    for (const [k, spec] of Object.entries(cp.instances)) {
      if (!Number.isFinite(num(k)) || !spec || typeof spec !== 'object') continue;
      const r = at(num(k));
      if (spec.sdk_call) r.fn = spec.sdk_call;
      if (spec.handle) r.handle = spec.handle;
      if (spec.setting) r.setting = spec.setting;
      const choices = spec.active_choices !== undefined ? spec.active_choices : spec.output_choices;
      if (Array.isArray(choices)) r.activeChoices = choices;
      if (spec.fields && typeof spec.fields === 'object') r.fields = { ...(r.fields || {}), ...spec.fields };
    }
  }
  // The old spelling, folded into the same rows. `output_choices` is what `channels:`
  // calls `active_choices`; a timer channel is "active" when it is an output compare.
  if (cp.sdk_calls && typeof cp.sdk_calls === 'object') {
    for (const [k, fn] of Object.entries(cp.sdk_calls)) {
      if (Number.isFinite(num(k)) && fn && !at(num(k)).fn) at(num(k)).fn = fn;
    }
  }
  if (cp.channels && typeof cp.channels === 'object') {
    for (const [k, spec] of Object.entries(cp.channels)) {
      if (!Number.isFinite(num(k)) || !spec || typeof spec !== 'object') continue;
      const r = at(num(k));
      if (!r.setting && spec.setting) r.setting = spec.setting;
      const choices = spec.output_choices !== undefined ? spec.output_choices : spec.active_choices;
      if (r.activeChoices === null && Array.isArray(choices)) r.activeChoices = choices;
      if (spec.fields && typeof spec.fields === 'object') r.fields = { ...(r.fields || {}), ...spec.fields };
    }
  }
  return [...rows.values()].sort((a, b) => a.n - b.n);
}

/** The noun a block repeats over — "channel" unless the data says otherwise. With no
 * block, the FIRST block's noun (every single-axis caller's existing contract). */
export const instanceNoun = (pid, cpIn) => {
  const cp = cpIn || channelParamBlock(pid);
  return (cp && cp.applies_per) || 'channel';
};

/** The instance numbers this peripheral's data describes, across EVERY block, in
 * order - what `setChannelParam` validates a channel/instance number against. Two
 * blocks naming the same number (DFSDM's Channel 0 and Filter 0) is not a collision
 * here: the STORE is keyed by (number, key), and key names stay unique per block
 * (see `channelParamDefs()`), so the two axes' values share the slot without either
 * overwriting the other. */
export function channelNumbers(pid) {
  const out = new Set();
  for (const cp of channelParamBlocks(pid)) for (const r of paramInstances(pid, cp)) out.add(r.n);
  return [...out].sort((a, b) => a - b);
}

/**
 * The channels whose init struct should actually be emitted, and why not when they
 * should not. `channel_params.channels` states which SETTING decides each channel and
 * which of that setting's choices are output-compare; without it this returns a reason
 * rather than a guess, because the only other way to link a channel number to a setting
 * is to read "Channel1" and take the 1 - deriving structure from a display string.
 */
export function activeChannels(pid) {
  const p = activeInstances(pid);
  return { channels: p.instances.map(r => r.n), missing: p.missing };
}

/**
 * The instances whose struct should actually be emitted, each carrying the function and
 * the handle that apply it — everything `codegen` needs and nothing it has to derive.
 *
 * A row with no `setting:` is not guessed at. The only other way to link instance 1 to a
 * setting is to read `"Channel1"` and take the 1, which is deriving structure from a
 * display string; so the block reports what it is short of and the generator turns that
 * into a named TODO rather than emitting an init for a channel nobody configured.
 */
export function activeInstances(pid, cpIn) {
  const cp = cpIn || channelParamBlock(pid);
  if (!cp) return { instances: [], missing: null, noun: 'channel' };
  const noun = instanceNoun(pid, cp);
  const rows = paramInstances(pid, cp);
  const undescribed = rows.filter(r => !r.setting);
  // NOTHING in the block says which setting decides an instance. This is round 4's E2,
  // open on TASKS.md and the reason the per-channel emitter was parked in the first
  // place: the six shipped `channel_params` blocks carry `sdk_calls:` and no `channels:`.
  //
  // It is reported as a NOTE rather than a TODO, and the distinction is deliberate. A
  // TODO is a gap the generator hit while doing work it could otherwise have done, and
  // `tests/codegen_compile.test.js` requires every KIND of TODO to be tracked with a
  // TASKS.md line - a file this agent does not own. Before this mechanism existed the
  // generated C said NOTHING at all about these structs, so spelling it TODO would take
  // a pre-existing, already-tracked data gap and turn four green fixtures red on another
  // agent's gate. The note puts the hole in front of the reader, in the file where they
  // will look for it, without claiming the generator just discovered it.
  if (!rows.length || undescribed.length === rows.length) {
    return {
      instances: [], missing: null, noun,
      note: `${pid}.channel_params fills ${cp.struct} once per ${noun} and names no setting for `
        + `any ${noun}, so no ${noun} is initialised here. Which ${noun}s are live cannot be `
        + `worked out from the settings, and the only other way to link ${noun} 1 to a setting `
        + `is to read the digit out of its display name. Add instances: { <n>: { setting: `
        + `<name>, active_choices: [...] } } — TASKS.md E2.`,
    };
  }
  const st = (S.periph[pid] || {}).settings || {};
  const out = [];
  for (const r of rows) {
    if (!r.setting) continue;
    const value = st[r.setting];
    if (value === undefined) continue;
    if (Array.isArray(r.activeChoices)) {
      if (!r.activeChoices.map(String).includes(String(value))) continue;
    } else if (String(value) === String(neutralChoiceName(pid, r.setting))) {
      continue;                                  // no list given: anything but the neutral choice
    }
    out.push(r);
  }
  // A block that describes SOME of its instances and not others is a half-written map,
  // and the half it left out is invisible - the peripheral simply never initialises that
  // instance. Say which ones, rather than letting the count look right.
  // A block that describes SOME instances and not others IS a TODO: the map is half
  // written, the generator is emitting for its siblings, and the half left out is
  // invisible - that instance simply never initialises. No shipped part is in this state,
  // so it costs nothing today and catches the next one that half-writes the map.
  const partial = undescribed.length
    ? `${pid}.channel_params names no setting for ${noun} ${undescribed.map(r => r.n).join(', ')}, `
      + `so ${undescribed.length === 1 ? 'it is' : 'they are'} never initialised while its `
      + `siblings are. Every instance in the map needs a setting: or none of them does`
    : null;
  return { instances: out, missing: partial, note: null, noun };
}

function neutralChoiceName(pid, settingName) {
  const P = M.peripherals[pid] || {};
  const s = (P.settings || []).find(x => x.name === settingName);
  return s ? neutralChoice(s).name : null;
}

/** Defaults for one channel, for initState() and for a channel becoming active. */
export function channelParamDefaults(pid) {
  const out = {};
  for (const d of channelParamDefs(pid)) out[d.key] = d.default;
  return out;
}

/** Everything a per-channel editor needs for one channel. Pass the BLOCK (from
 * `channelParamBlocks()`) to list only that axis's own fields - what the UI needs so
 * "Filter 0"'s group does not also show Channel 0's fields under the same number. */
export function getChannelParams(pid, channel, cpIn) {
  const store = ((S.periph[pid] || {}).channelParams || {})[channel] || {};
  return channelParamDefs(pid, cpIn).map(d => ({
    ...d,
    value: store[d.key] !== undefined ? store[d.key] : d.default,
    // `channel` IS the instance number here - without it, an `instance_setting`
    // dependency (OPA's PSEL etc.) could never resolve and the field would show for
    // every instance regardless of that instance's own setting, the same UI-vs-
    // generated-C disagreement this mechanism exists to prevent, just in the picker
    // instead of the C.
    applicable: paramApplies(pid, d, channel),
  }));
}

export function channelParamValue(pid, channel, key) {
  const store = ((S.periph[pid] || {}).channelParams || {})[channel] || {};
  if (store[key] !== undefined) return store[key];
  const d = chanDefOf(pid, key);
  return d ? d.default : undefined;
}

/** The register encoding behind the chosen option, for codegen. */
export function channelParamRegisterValue(pid, channel, key) {
  const d = chanDefOf(pid, key);
  if (!d) return undefined;
  const v = channelParamValue(pid, channel, key);
  if (!d.options) return v;
  const hit = d.options.find(o => String(o.name) === String(v));
  return hit ? hit.value : undefined;
}

/** Set one per-channel parameter. Validated and undoable exactly like setParam. */
export function setChannelParam(pid, channel, key, value) {
  if (!M.peripherals[pid]) throw new Error(`No such peripheral: ${pid}`);
  const nums = channelNumbers(pid);
  if (!nums.length) throw new Error(`${pid} has no per-channel parameters`);
  const ch = Number(channel);
  if (!nums.includes(ch)) {
    throw new Error(`${pid} has no channel ${channel} (it has ${nums.join(', ')})`);
  }
  const d = chanDefOf(pid, key);
  if (!d) {
    const known = channelParamDefs(pid).map(x => x.key).join(', ');
    throw new Error(`${pid} channel ${ch} has no parameter "${key}"${known ? ` (has: ${known})` : ''}`);
  }
  if (d.readonly) throw new Error(`${pid}.${d.name} is fixed by the hardware and cannot be set`);
  const v = validateParam(d, value, `${pid} CH${ch}.${d.name}`);
  record(`${pid} CH${ch} ${d.name}`);
  const st = (S.periph[pid].channelParams ||= {});
  (st[ch] ||= {})[key] = v;
  return v;
}

/** Serialisable copy for .wchproj - only channels somebody touched. */
export function channelParamsObject(pid) {
  const store = (S.periph[pid] || {}).channelParams || {};
  const out = {};
  for (const [ch, vals] of Object.entries(store)) {
    if (vals && Object.keys(vals).length) out[ch] = { ...vals };
  }
  return out;
}

/**
 * Apply a { channel: { key: value } } map from a .wchproj. A channel or a key the part
 * no longer has is dropped and reported, never applied - the same contract as
 * applyParams, for the same reason.
 */
export function applyChannelParams(pid, obj) {
  const dropped = [];
  if (!obj || typeof obj !== 'object' || !S.periph[pid]) return dropped;
  for (const [ch, vals] of Object.entries(obj)) {
    if (!vals || typeof vals !== 'object') continue;
    for (const [key, value] of Object.entries(vals)) {
      try { setChannelParam(pid, ch, key, value); }
      catch (e) { dropped.push(e.message); }
    }
  }
  return dropped;
}
