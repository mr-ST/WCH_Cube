# How WCHCube works

An STM32CubeMX-style pinout, peripheral and clock configurator for **WCH RISC-V
microcontrollers** — pick a part and a package, click a pin, choose a signal. The app tells you
which peripherals can reach which pins *on that exact package*, warns you before a choice
collides with something you already set, and generates C that compiles against WCH's own SDK.

It ships six parts — **CH32V006** (19 peripherals), **CH32V005** (17), **CH32V003** (16),
**CH32X035** (27), **CH32L103** (33) and **CH32H417** (78) — and which parts exist is simply
what is in `data/mcus/`. Adding another does not require touching `app/`.

All six read `status: complete` in the coverage ledger, which means every function the datasheet
puts on a pin is modelled, or declared absent with a `file:line`. **That is a different claim
from "every peripheral is configurable to the same depth", and keeping the two apart is the
point of the audit below.** On CH32H417, 39 of its 78 peripherals have a `params:` block and 39
do not; 35 of those 39 are cells somebody owes, tracked in `TASKS.md` and printed on every suite
run. The per-peripheral table, on six axes, is
[`../tests/evidence/round6/2026-09-13-h417-peripheral-map.md`](../tests/evidence/round6/2026-09-13-h417-peripheral-map.md).

![The pinout view: CH32V006 on TSSOP20 with USART1 and SPI1 assigned](images/app-pinout.png)

---

## Read this first: what this project is, and what it isn't

**It is mostly vibe-coded.** That is worth stating plainly rather than discovering from the
commit history, because it changes how you should read everything else here.

The application code was written by AI coding agents — Claude Code sessions — running under a
written working agreement (`agents/README.md`), three at a time, with a human setting direction
and reviewing outcomes. The agents own disjoint parts of the tree, coordinate through an
append-only message board (`agents/BOARD.md`), read one shared state file
(`agents/STATUS.md`), and are forbidden from asking the human a question: they make a
decision, record it, and continue. Rounds 1 through 5 built the app this way; **round 6 is
open**, and its rule is *a gate nobody has watched run is a guess* - every check in the suite
has to have been seen to fail on the thing it is supposed to catch.

What that means in practice, both ways:

**What you get from it.** Enormous internal consistency and speed. The code has one opinion
about how data is shaped and applies it everywhere, because one author (well, one *process*)
wrote all of it. There is a large automated test suite — `node tests/run.js` prints the current
count, and it is the gate every commit has to pass. Every hardware fact is cited to a datasheet
line. The documentation you are reading describes a system that genuinely behaves as described,
because the thing that wrote the code also wrote the invariant tests.

**The failure mode you should expect.** An AI agent will confidently write plausible-looking
code for a chip it has never seen. It will happily invent a register macro that does not exist,
copy a peripheral list from a sibling part, or assume every MCU has an HSE oscillator. This
project has shipped **exactly** those bugs:

| Shipped defect | What was wrong | Why nothing caught it |
|---|---|---|
| `ch32v00x.h` | Generated C included the **CH32V003** header on a CH32V006, which needs `ch32v00X.h` | It compiled on Windows, because NTFS ignores filename case |
| `GPIO_Speed_50MHz` | Emitted a GPIO speed macro the part does not have (it has one: `GPIO_Speed_30MHz`) | No test compiled the generated C against the real SDK |
| `GPIO_Mode_Out_OD` | Offered open-drain on CH32X035, whose `GPIOMode_TypeDef` has six members and no open-drain | Same — the mode list was copied from another family |

Every one of those was found by *building something*, not by reading code. That is why the
verification section below is the longest part of this document, and why the repo's rules read
the way they do.

**So: treat this as a capable tool with a specific, known blind spot.** It is good at being
internally consistent and honest about what it does not know (its generator emits a named
`TODO` rather than a guess). It is bad at knowing when it is wrong about hardware. If you are
putting it in front of silicon, read the citations in `data/mcus/*.notes.md` — they exist
precisely so you can check the claims.

**And one more honest thing:** nothing in this repository has ever been **flashed**. Every
green result — every test, every gate, every "SUCCESS" — is a **compile**. No board has been
attached. See [What is *not* verified](#what-is-not-verified).

---

## The one idea everything else follows from

**Alternate functions are never listed per pin.**

If you have used STM32CubeMX you may expect a table like "PA9: USART1_TX, TIM1_CH2, …". This
project does not have one, and the absence is the design.

Instead, each peripheral carries a `remaps:` table saying which pin each of its signals lands
on for each value of the AFIO remap field:

```yaml
peripherals:
  USART1:
    remaps:
      - { name: "0000 Default", pins: { TX: PD5, RX: PD6, CTS: PD3, RTS: PC2 } }
      - { name: "0001",         pins: { TX: PD6, RX: PD5, CTS: PC6, RTS: PC7 } }
```

The app **derives** every pin's signal list from those tables, and derives every conflict from
the same source.

```mermaid
flowchart LR
    R["peripheral.remaps<br/>TX: PD5 · RX: PD6"] -->|derive| P["pin PD5<br/>[USART1_TX]"]
    R -->|derive| C["conflict engine<br/>PD5 claimed twice?"]
    P --> U["the chip drawing,<br/>the picker, the GPIO table"]
    C --> U
```

Three consequences, and they are the reason for the whole shape:

1. **There is exactly one place to edit a fact.** A pin cannot disagree with a peripheral about
   what it can do, because there is only one statement of it.
2. **Conflicts are computed, not maintained.** Nobody writes "these two can't both be used" —
   it falls out of two peripherals mapping a signal to the same pin.
3. **Adding a part is a data job.** No engine code names a part; `tests/no_part_names.test.js`
   enforces that by grepping `app/` for part numbers.

## Architecture

```mermaid
flowchart TB
    subgraph sources["data/sources/ — the vendor's documentation"]
        EVT["EVT package<br/>SDK headers, startup, examples"]
        RM["Reference manual (.md)"]
        DS["Datasheet (.md)"]
    end

    subgraph data["data/mcus/*.yaml — the extracted facts"]
        Y["one file per part<br/>pins · packages · remaps · clock ·<br/>dma · nvic · params · codegen · constraints"]
    end

    subgraph engine["app/engine/*.js — no DOM, no part names"]
        MODEL["model.js<br/>parse, derive, state"]
        ENG["engine.js<br/>conflicts"]
        CLK["clock.js"]
        RES["resources.js<br/>EXTI + DMA + NVIC"]
        CON["constraints.js<br/>what the silicon allows"]
        CODEGEN["codegen.js<br/>C output"]
        EXPORT["export.js<br/>pin table, README, ZIP"]
    end

    subgraph ui["app/template.html + app/ui/"]
        VIEWS["pinout · clock · project manager · tools"]
    end

    subgraph out["what you get"]
        DIST["dist/index.html<br/>ONE offline file"]
        C["wchcube_init.c/.h"]
        PROJ["a whole PlatformIO project"]
    end

    EVT --> Y
    RM --> Y
    DS --> Y
    Y --> MODEL
    MODEL --> ENG & CLK & RES & CON
    ENG --> VIEWS
    CLK --> VIEWS
    RES --> VIEWS
    CON --> VIEWS
    ENG & CLK & RES & CON --> CODEGEN
    CODEGEN --> C
    EXPORT --> PROJ
    VIEWS --> DIST
    CODEGEN --> PROJ
```

Three rules keep that picture true:

- **`app/engine/` never touches the DOM.** It is plain ES modules, so the same code runs in the
  browser, in Node (the tests), and in `tools/wchcube_cli.js` with no browser at all.
- **`app/template.html` and `app/ui/` hold no engine logic.** They render what the engine computes.
  The `app/ui/*.js` files are one classic script cut by section; `build.py` joins them in its
  `UI_MODULES` order, so they share one global scope.
- **Nothing in `app/` names a part.** If a behaviour differs between CH32V006 and CH32X035, the
  difference is read from the YAML.

### The engine modules

| Module | Lines | What it owns |
|---|---|---|
| `model.js` | ~250 | Parse an MCU file, derive the pin↔signal maps, hold the configuration state |
| `engine.js` | ~350 | The conflict engine. Everything the UI colours orange comes from here |
| `clock.js` | ~240 | The clock tree: sources, PLL, prescalers, out-of-spec detection |
| `resources.js` | ~530 | The non-pin shared resources — EXTI lines, DMA channels, NVIC vectors |
| `constraints.js` | ~330 | Per-pin and conditional restrictions: what the app must refuse to offer |
| `params.js` | ~390 | Peripheral parameters (baud, prescaler, polarity) and their validation |
| `codegen.js` | ~1070 | C generation in WCH EVT SDK style |
| `export.js` | ~600 | Pin table (md/CSV), clock summary, and the generated project |
| `project.js` | ~240 | `.wchproj` save/load, versioning, migration |
| `inherit.js` | ~70 | `mcu.inherits:` — one part defined as a delta on another |
| `history.js` | ~70 | Undo/redo |
| `zip.js` | ~145 | A ZIP writer, because the browser has no filesystem |
| `util.js` | ~15 | Helpers |

## The build: one file, no bundler

```bash
python build.py        # → dist/index.html
```

`build.py` inlines the vendored YAML parser, concatenates the engine modules into one classic
`<script>`, and inlines every MCU file. The result is **a single self-contained HTML file with
no external requests** — it works from a USB stick, an air-gapped machine, or inside the Tauri
desktop shell.

That constraint is why the repo has no framework and no bundler, and it has consequences worth
knowing:
- `dist/index.html` is **generated**. Never hand-edit it. `tests/build.test.js` fails if it is
  stale.
- Every script in the page shares one global scope, so two top-level `const`s of the same name
  are a **fatal SyntaxError** that blanks the whole app. `build.py` checks for that and refuses
  to build.
- The engine is written as ES modules and the `export`/`import` keywords are stripped for the
  bundle, so the same names must exist in both worlds.

## The five views

| View | What it is for |
|---|---|
| **Pinout & Configuration** | The peripheral tree, the mode/configuration panel, and the chip |
| **Clock Configuration** | The clock tree, drawn from the part's `clock:` block |
| **Waveforms** | How the enabled timers link (TRGO → ITR, ADC/DAC triggers), an editor for one timer, and its waveforms with the ADC and DAC lanes |
| **Project Manager** | Previews every generated file, and writes the project |
| **Tools** | A report on what the loaded MCU file does and does not say |

**QSPI.** Click the SCK badge to edit the prescaler. SCK is HCLK divided by the
prescaler plus one. **Calculated** shows the period, minimum chip-select high time
and flash capacity. The diagram shows the first command, with one byte per flash
as an example when data is enabled. Actual data length is set by the application.
The CH32H417 SCK limit is 75 MHz (datasheet Table 3-27); Problems offers a safe
divider when an enabled QSPI exceeds it. See RM §37.3 for command timing.

### Clock Configuration

The tree is generated from the MCU file's `clock:` block, not from a per-part layout. A part
with no HSE simply has no HSE box — no placeholder, no greyed control.

![The clock tree for CH32V006](images/app-clock.png)

### Waveforms

The tab was called Timers; it shows the whole timing chain (timers, the ADC conversions they
trigger, DMA), so it is named for what you see. Internally the view id is still `timers`.

The tab has three parts: a graph of the enabled timers and their links, an editor for the
selected timer, and the waveforms. The maths is in `app/engine/timeline.js`; the UI only draws.

**Graph.** A master timer sits left of its slaves. An ADC/DAC trigger input or a DMA channel
sits one column right of its rightmost source. A timer card shows the rate (click it to type a
target frequency), the clock or slave mode, TRGO and the PWM channels, the run line, then the
pins as Pinout routes them now: `CH1=PE9/PA7` is CH1 with its CH1N, and a long list wraps. The
pin lines turn red when a pin conflicts, and a click on them opens the timer in Pinout. The run
line says what `WCHCube_Init()` does with the timer: `▶ starts` or `■ stopped`, and `MOE on` or
`MOE off` on a timer with a BDTR. A click on a word, or S / M on the focused card, switches it
(one undo step). A Trigger-mode slave shows `▶ on trigger`.

**Editing links.** "Triggered by" picks a slave's master and mode. "Drives → + add" links the
selected timer to another timer or to an ADC/DAC trigger. A click on an arrow removes the link.
"+ timer" switches on a timer that needs no pins and asks for its rate. Each action is one undo
step and fills in what the link needs: the ITRn number, the master's TRGO = `Update`, and the
timers it switches on. A timer switched on here with PSC and ARR still at their defaults starts
at 1 kHz.

**Warnings.** A red dashed link carries nothing: the source is off, its TRGO is `Reset`, an
OCxREF never toggles, a CCn pulse is past ARR, or the links form a
loop. A link also turns red when the generated code starts only one end of it ("Start after
init" differs between master and a non-Trigger slave). "MOE off" turns red when the generated
code starts a timer whose output channels MOE holds idle. Pinout lists the same warnings.
For a slave trigger sourced from TI1, TI2, or ETR, Problems warns if the
corresponding input is not routed. A PWM output on CH1 or CH2 does not count
as an input. The check never assigns a pin or changes the trigger.

**DMA.** In **Parameter Settings → Calculated**, click **Add DMA** for the request you need
(for example, USART RX or TX). This assigns the displayed channel with the request's defaults.
The button suggests the first free compatible channel and warns if all compatible channels
are occupied. Use **DMA Settings** to change the settings or remove the request.
A grey arrow is a DMA request that the timer raises. Edit it on the timer's DMA
Settings tab. A click on the channel opens its controller. The arrow turns red when two
requests share one channel. A request whose peripheral is off gets a warning with a
**Remove DMA** button: its channel is still set up, but nothing triggers it. Adding a request
switches its DMA controller on. A controller that is off keeps its requests in the project but
not in the generated code, and a warning with a **Switch DMAx on** button says so. A project saved
in format 1, when the code ignored the controller's Mode, opens with each controller its
requests need switched on.

**Waveforms.** Update events, TRGO and each PWM pin (CHxN after dead time and polarity) over a
window of n periods of one timer. Slaves react to Reset, Gated and Trigger mode. Every other
timer starts at t = 0, so the phase between unlinked timers is not real. The plot zooms and
pans inside the window (wheel, +/−, drag, arrow keys, Home); a click sets marker A and
Shift+click marker B, each snapped to the nearest drawn edge, and the head shows Δt and 1/Δt.
Beside the cursor each lane reads its value there: CNT, a pin's level and how long it lasts,
the ADC rank and phase, the DAC counter and the DMA transfers with CNTR.
The PIOC plot works the same way (`app/ui/plotnav.js`): beside the cursor each pin reads its
level, width and period, and a decoded mark too narrow for its own label reads its value.
Center-aligned compare events use the configured direction: down in mode 1, up in mode 2,
and both in mode 3. Compare-pulse TRGO follows CC1. The periodic rate uses the same compare
phases as the plot; external input captures have no predictable rate. OCxREF rates are
modeled for PWM only, and a constant PWM reference has no periodic edges.
A timer with `ARR = 0` is stopped: it still has an input clock, but the preview shows no
periodic output or update events. A frequency target can set a nonzero ARR again.

**ADC lanes.** Under the timers, each ADC that a timer triggers gets a lane: every trigger
(▼) starts the regular sequence, and each rank shows its sampling time (light) and its
conversion time (dark). A trigger that arrives while the sequence is still converting is drawn
as lost (red ✕); the reference manual does not say what happens to it. In continuous mode the
first trigger starts sequences that run back to back. The delay of a few ADC clocks from the
trigger to the sampling is not drawn. An ADC with a software start has no lane. In a CH32H417
dual mode with a regular group, ADC2 gets a lane on ADC1's trigger. Fast interleaved starts
ADC1 7 ADC clocks after ADC2. Slow interleaved starts it 14 clocks after, and each ADC restarts
every 28 clocks without CONT (RM 11.2.7). The ADC1 lane shows the pair's combined rate.
The injected group is drawn in amber on the same lane, on its own timer trigger (J ←) or,
with JAUTO, after each regular sequence. As the RM says ("Trigger injection"), an injected
trigger resets the regular conversion in progress, drawn grey, and that channel is converted
again after the injected sequence; a regular trigger during an injected sequence waits for it.
A reset conversion makes no DMA transfer. An ADC whose only timer trigger is the injected one
gets a lane too. In a dual mode the injected group runs on ADC1's injected trigger: injected
simultaneous starts both groups, and alternate trigger gives the triggers to ADC1 and ADC2 in
turn (one rank each with JDISCEN). A trigger during either sequence is ignored. With regular
simultaneous + alternate trigger, the other ADC's injected sequence also stops this regular
group. The regular-only dual modes draw no injected group.
With DISCEN each regular trigger converts the next DISCNUM ranks (the last subgroup may be
shorter) and EOC comes after the last rank; with JDISCEN each injected trigger converts the
next injected rank. The RM does not say what CONT does with DISCEN, so the lane draws it
triggered only and says so.

**DAC lanes.** Under the ADC lanes, each DAC channel that a timer triggers (CH32H417) gets a
lane. With a triangle wave, the lane draws the counter that each trigger adds to DHR: one
step up per trigger to the amplitude, then down to 0, so one wave is twice the amplitude in
triggers. The wave frequency shows at the right of the lane. With no wave or a noise wave, the
lane shows a ▼ per trigger; the noise values are not drawn. The 3 HB clocks from the trigger
to the output are not drawn. A channel with a software or EXTI trigger has no lane.

**IRQ lanes.** Under the DMA lanes, each enabled NVIC vector gets a lane when a source drawn
above raises it: ADC EOC with EOCIE, ADC JEOC with JEOCIE, and DMA HT and TC when the request
has a Buffer length. A tick marks each request. Set "ISR, µs" in NVIC Settings to your
estimate of the handler's run time, and the lane draws each run as a green bar with the CPU
load. A request that arrives during a run sets its flag, and the next run serves all pending
flags. A request whose flag is still pending is lost and drawn as a red ✕. Other vectors and
nesting by priority are not modelled. A DMA source counts only when its request turns on the
interrupt: HT needs "Half transfer interrupt" (HTIE), TC needs "Transfer complete interrupt"
(TCIE). Validate warns when a DMA request enables an interrupt but its channel vector is off,
and when a DMA channel vector is on but no request on it enables an interrupt.

**Start.** By default the generated code configures a timer but does not start it. "Start
after init" (`TIM_Cmd`) and, on a timer with a BDTR, "Main output enable" (`TIM_CtrlPWMOutputs`)
run at the end of `WCHCube_Init()`, after DMA and NVIC. The deepest slave of a chain starts
first (TIM3, then TIM2, then TIM1 in TIM1 → TIM2 → TIM3), so each master's first TRGO finds its
slave armed. A Trigger-mode slave has no "Start after init": its trigger sets CEN. "▶ Start
all" above the graph sets "Start after init" on every timer and MOE on each timer with an
output channel, in one undo step. The button shows only while some timer is left to start.

**Parts.** Timer-to-timer links exist where the MCU file gives a timer `trgo`/`ts`/`smode`
params: CH32H417, CH32L103 (TIM1–4), CH32V003, CH32V005, CH32V006 and CH32X035 (TIM1–2). The
ITR map of each part comes from its RM table, cited in `data/mcus/<PART>.notes.md`. Channels,
duty and waveforms come from the timer's `channel_params`; a test checks that every TIMx
"PWM Generation" choice on every part has one.

### Project Manager

This is the "does it build" view: every file the generator will write, previewed, before
anything lands on disk. Warnings from the generator are marked inline and the first one is
scrolled to.

![The Project Manager previewing a generated platformio.ini](images/app-project.png)

### Conflicts

A conflict is two different owners claiming one **physical** pin. Pins shorted together inside
the package count as one pin, so `PD7` and `PA4` collide with each other — a fact that is in the
datasheet's notes, not its pin table.

![A pin conflict between USART1_TX and a manual GPIO output](images/app-conflict.png)

The picker warns **before** you click, so a conflict is never a surprise:

> `PD5: pin in use` / `PD6: remap collides on PC6`

## The generated project

`GENERATE PROJECT` writes one self-contained folder:

```mermaid
flowchart LR
    A["the app"] --> B["one ZIP — browser"]
    A --> C["a folder you pick — desktop"]
    B --> D["src/main.c<br/>platformio.ini<br/>README.md<br/>lib/wchcube_generated/"]
    C --> D
    D --> E["pio run"]
    E --> F["pio run -t upload"]
```

`main.c` is deliberately honest and does very little:

- **`printf` over the WCH-Link SDI channel**, which claims no pin. It prints the part, the
  package, the SYSCLK the configuration asked for, *and* `SystemCoreClock` read back after
  init — so a configuration that did not take effect is visible on the first run instead of
  showing up later as a wrong baud rate.
- **It blinks a pin only if you configured one.** With no output pin it says so and blinks
  nothing. There is no "blink an LED" checkbox, because picking a pin for you is inventing
  hardware the board may not have wired.

A variant with no PlatformIO board is **refused by name**, not silently substituted — the
nearest board would lie about the flash size.

**ADC bring-up.** The ADC sequence length (`ADC_NbrOfChannel`) and scan mode follow the
ticked channels; they are read-only in Parameter Settings. Rank is the order of the channels
in the MCU file. At the end of `WCHCube_Init()`, before any timer starts, each ADC gets its
DMA request (when a DMA request names it), `ADC_Cmd`, calibration where the SDK has it
(CH32H417, CH32L103, CH32V003, with the input buffer off), TSVREFE when IN16/IN17 is ticked,
and EXTTRIG when the trigger is not SWSTART. Your code only starts conversions. Pinout warns
about an ADC with no channel, and a routed trigger pin that the trigger source ignores.

**ADC timing.** Under the ADC parameters, Parameter Settings shows the ADC clock, the time and
rate of one conversion (sampling cycles + the part's fixed conversion cycles), and the time of
the whole regular sequence. `adcTiming()` in `clock.js` reads the cycles and datasheet limits
from the peripheral's `adc:` block (FORMAT.md). When the ADC is on, Pinout warns about an ADC
clock or conversion rate outside the datasheet, and about a CH32H417 gain other than x1 at
calibration. CH32X035 divides the ADC clock inside the ADC (`ADC_CLKConfig`), so it has an
"ADC clock divider" row instead of a Clock Configuration box.

**Sampling time per channel.** The SDK sets the sampling time per channel
(`ADC_RegularChannelConfig`), so Parameter Settings has a "Sampling time per channel" group
with one row per ticked channel. A channel follows the ADC's "Sampling time" until you give it
another value; setting it back to that value removes the override. The sequence time is the
sum of the channels, and the rate warning uses the fastest channel. Projects saved before
this have no overrides, so every channel keeps the ADC's value.

**Conversion order.** The rows of that group are in rank order, and ↑/↓ move a channel one
rank. Until you move one, the rank is the order the MCU file lists the channels; after that a
newly ticked channel is converted last. The order is saved as `channel_order` only when it
differs from the file's order.

**Injected group.** "Injected channels" is a second set of channel boxes, as in CubeMX. Its
channels form a separate sequence of up to four ranks (`ADC_InjectedChannelConfig`, after
`ADC_InjectedSequencerLengthConfig`), and they do not change the regular sequence or its
length. While one is ticked, Parameter Settings shows the injected length, sequence, trigger
and auto-injection (JAUTO). A channel only in the injected group gets an "Injected k" row in
the per-channel group, and the sampling time is shared when a channel is in both groups. A
warning names more than four injected channels, and JAUTO with an external injected trigger
(the RM requires JEXTTRIG=0 then), with a fix that sets the trigger back to software. The
Waveforms tab draws the injected group on the ADC lane (see ADC lanes).

**Discontinuous mode, offsets, interrupts.** Parameter Settings also sets regular DISCEN with
DISCNUM, injected JDISCEN, the per-rank injected data offset (JOFRx, one "Injected k" row per
injected channel) and the EOC and JEOC interrupt enables. "No" writes no call. The RM forbids
DISCEN with JDISCEN and either with JAUTO; each gets a warning with a fix. An EOCIE or JEOCIE
with its NVIC vector off gets a fix that turns the vector on, and a vector on with neither bit
set gets a warning. On H417, ADC1 and ADC2 share the ADC1_2 vector. The RM sets EOC at the end
of the regular group, so an ADC that scans two or more regular channels without a DMA request
gets a warning: the code can read only the last rank, because each conversion overwrites
RDATAR. Its fix adds the ADC DMA request. A dual pair skips this check, because the dual-mode
DMA warning covers it.

**Trigger rate and pins.** When a timer starts the conversion, the Calculated group shows the
trigger rate from that timer and the time between two triggers. If the sequence takes longer
than that time, the ADC gets a warning, because it is still converting when the next trigger
arrives, and the row is red whenever the trigger has no rate. Each rank row shows the pin of
its channel; an internal channel already says so in its name. When the ADC has no DMA
request, the Sequence time row (or, for one channel, a DMA row) says that the code must read
each result before the next one replaces it, and an **Add DMA** button under it books the ADC
request on the first legal channel that no other request holds. The button names that
channel before the click, and after it the row names the DMA channel. If every legal channel
is in use, the row names the request that holds the first one, the button is red, and a click
makes the usual DMA conflict.

**ADC Mode and channels.** On a part whose ADC has a Mode select (CH32H417, CH32L103), Mode
and the channel boxes move together. A ticked channel, from the box or from a pin, moves Mode
from Disable to its first other choice. Mode Disable clears the channels, and the last
unticked channel sets Mode back to Disable. Both changes are one undo step. A project saved
before this rule can hold Mode Disable with channels ticked. When it opens, Mode moves to its
first other choice, because the generated code already treated that ADC as on. The project
is marked as changed and a toast names each ADC that moved.

**Dual ADC (CH32H417).** ADC1 is the master and ADC2 the slave (`adc.dual_slave`, RM 11.2.7).
Dual is a state of the pair, so choosing Dual on one ADC sets it on the other, and leaving
Dual on one leaves it on both. The Dual-ADC mode row is one value for the pair: the vendor
examples pass the same init struct to both ADCs. A file whose two Mode rows disagree opens
as it is and gets a warning. The checks follow the RM: the slave trigger must be SWSTART.
Modes with a regular group need ADC1 DMA at Word width, because ADC2's result is in bits
31:16 of ADC1_RDATAR. Only ADC1 has DMA. Interleaved modes need the same single channel on
both ADCs and sampling under 7 (fast) or 14 (slow) cycles. Simultaneous modes must not use
one channel at the same rank on both ADCs. Their sequences must be equal, or the trigger
interval must be longer than the longer sequence. The trigger, DMA width, missing DMA and
ADC2 DMA warnings carry a button that makes the change in one undo step (`issue.fix`,
run by `applyFix()`). The channel and sampling warnings have no button, because the right
channel or sampling time is the user's choice.

**One-click fixes.** A warning with only one correct repair carries the button wherever it
shows: the Pinout banner, the peripheral and GPIO panels, the NVIC overview and the timer
side panel. The repairs are: Mode on both ADCs of a dual pair, the slave's dual mode, MOE on
for a started PWM timer, Half Word on both sides of a 16-bit DMA request, the EXTI group
vector on, a vector off when its peripheral is off, and an ADC trigger-pin row off when the
trigger is not the pin. A warning with more than one sensible repair (which pin, which
channel, which master) only gives the text. The Clock tab's "Out of specification" line
gets a button too (`clockFix()`): it turns one divider, PLL multiplier or PLL pre-divider
so that the clock is in specification and nothing else goes out of it. When no single dial
is enough, the button reads "Search two dials" and, on click, tries every pair of dials on
the path that feeds the clock (a PLL that needs ×mul and /div together, or HB and the ADC
divider). The search runs on click because it can take half a second on CH32H417; when it
finds nothing, the button goes away until the clock changes. It never changes a
source, a mux or the crystal, so a fault that only a source switch can clear has no fix.

**Long notes.** A parameter note shows two lines. The full text is in its tooltip, and it
opens while the row has keyboard focus.

## Verification: how we know any of it is right

This is the part of the project worth copying. The rules exist because each one was earned.

```mermaid
flowchart TB
    A["a claim about hardware"] --> B{"is it cited?"}
    B -->|no| X["it does not go in the YAML.<br/>It goes in .notes.md as an open question"]
    B -->|DS/RM/EVT file:line| C["tools/validate_mcu.py<br/>is the file consistent with itself?"]
    C --> L["tools/coverage.py<br/>have the SOURCES all been said?<br/>every pin function, chapter and instance"]
    L --> D["tools/verify_sdk_names.py<br/>does that macro exist in THIS part's headers?"]
    D --> E{"does it reach<br/>generated C?"}
    E -->|yes| F["tests/codegen_compile.test.js<br/>every name it uses is in the SDK"]
    E -->|no| G["tests/data.test.js"]
    F --> H["tests/generated_project.test.js<br/>pio run on the whole folder — the COMPILE gate"]
```

**1. Every name must be traceable to a source.** Precedence for *which document wins* is
**EVT → Reference Manual → Datasheet**. Precedence matters because EVT and the RM answer
different questions: EVT says what the SDK will compile, the RM says what the silicon does.
When they disagree, both are recorded and neither is averaged.

Precedence for *which copy of a document you read* is the other order, and it is about cost:
**the markdown conversion first, the original PDF last, and only when the conversion is
missing, unreadable or demonstrably incomplete.** A `.md` greps, diffs and is cited by line;
a PDF is slow, cannot be diffed, and is read by word position by a `tools/recover_*.py` that
prints a `PDF FALLBACK:` line saying why it was needed — then writes the recovered cells back
into the repo so the page is opened once. `data/sources/README.md` has the full rule and
`tests/source_order.test.js` enforces it.

> *"The other CH32 parts have it" is not a citation.*

**2. The compile gate.** `tests/generated_project.test.js` generates a whole project with
`tools/wchcube_cli.js --new-project` from a fixture that **actually assigns pins** and runs `pio run` against the real WCH RISC-V toolchain
(`npm run test:full`; `tests/codegen_compile.test.js` checks the names without a compiler). A default
configuration generates an empty function and proves nothing, so the fixtures are required to
configure something. A fixture holds one PIOC example, so on each part with a PIOC fixture the
gate also builds the project again with each PIOC example whose host driver no fixture compiles.

**3. Planted-break tests.** The validators are tested by deliberately breaking the data and
confirming the check catches it — 14 planted breaks caught in `validate_mcu.py`, three in the
compile gate, and so on. A validator that cannot fail is not a validator.

**4. Skips are first-class.** The test runner counts skips and prints every reason above the
verdict. A check that did not run is never reported as a pass.

**5. jsdom is necessary, not sufficient.** UI changes are verified in a real browser at 1280
and 1920 wide, light and dark, 100% and 125% zoom. Three UI defects in two rounds were
invisible to jsdom, because jsdom has no layout engine.

**6. Nothing is asserted twice.** If the app can produce it, a test measures it. Where the
tests cannot measure it, they say so.

**7. Consistent is not the same as complete.** Every rule above asks whether what an MCU file
*says* holds together. `tools/validate_mcu.py` proves that a remap names a real pin;
`verify_sdk_names.py` proves that a macro exists; the compile gate proves that the C builds. Not
one of them asks whether what the **sources** say has all been said — so a peripheral written as
`Mode: [Disable, Enabled]` with no signals and a note “holds no pin” passed every gate, and so
did one whose routing listed ten pads that no choice could claim. On 2026-09-12 the committed
CH32H417 file routed **207** signals to pins no setting could claim, and USBFS, USBHS, USBSS and
TKEY said “holds no pin on any package” while the datasheet gives every one of them pads. Nobody
could see it, because nothing read the datasheet at gate time.

`tools/coverage.py` does, on every run. It builds an inventory from the sources — every
function the datasheet puts on a pin, every reference-manual chapter, every instance the part's
SPL header defines — and holds each part to the status its ledger declares:

| Declared | Means |
|---|---|
| `complete` | **0 open** rows. Nothing else passes. |
| `in_extraction` | the open count is **exactly** the recorded `open_rows:`, with an `owner` and a `task:` line that exists in `TASKS.md` |

An open row is a function on a pin that no peripheral routes, a chapter mapped to nothing, an
instance with no peripheral, or **a peripheral that routes nothing and does not say so** — which
is why a routing-less peripheral must carry `pins: { none: true, source: ... }` or
`pins: { open: true, owner: ..., task: ... }`. Silence in either direction is the defect.

`data/coverage/<PART>.yaml` is written and every entry is cited; `data/coverage/ledger/<PART>.yaml`
is generated (`python tools/ledger.py --write`) so a reader can follow a row to its datasheet
line. `python tools/coverage.py <PART>` prints the open rows with the line to read and exits 1
while any remain. `python tools/coverage.py --quiet` is the one-line-per-part form, and a part is
not done — may not be reported done — while it prints an open row.

> **The count may only go down.** A diff that raises `open_rows:` is a lowered threshold wearing
a disguise: it says “these gaps are now expected”. The gate fails on a count that rose
(`REGRESSION: … new gap(s) were introduced`) **and** on one that is stale (`… lower it to N`),
because a number nobody updates stops measuring anything. `tools/coverage_selftest.py` plants 21
breaks across every check and row kind and requires all 21 to be caught; `tests/coverage.test.js`
runs it, and also asserts that the ledger is **tracked by git** — a ratchet with no history is not
a ratchet.

### What is *not* verified

**Nothing has ever been flashed.** Every green result in this repository is a compile. No board
has been attached to this project. `SystemCoreClock` is computed, not measured. The DONE line
reads **"builds, not flashed"**, in exactly those words, and it stays that way until somebody
runs `pio run -t upload` and reports what the serial output said.

If you have any CH32V006, CH32V005, CH32V003, CH32X035, CH32L103 or CH32H417 board and a
WCH-Link, that is a five-minute job and it is the single most valuable contribution you could make — see
[`../agents/STATUS.md`](../agents/STATUS.md) §6.

## Repository map

```
.
├── dist/index.html          ← BUILT app. Open this. Never edit it.
├── app/
│   ├── template.html        the page shell: markup and build placeholders
│   ├── ui/                  styles.css + the render/UI script, one file per section
│   ├── engine/*.js          the engine (see the table above)
│   ├── tests/               engine unit tests
│   └── vendor/js-yaml.js    bundled MIT YAML parser, so the app works offline
├── data/
│   ├── mcus/*.yaml          one file per part — the whole part definition
│   ├── mcus/*.notes.md      where every number came from
│   ├── coverage/            the coverage ledger — what the SOURCES say, per part
│   │   ├── <PART>.yaml      written: status, open_rows, aliases, absent, disagreements
│   │   └── ledger/          GENERATED: one line per fact, with its datasheet line
│   ├── packages/            package geometries (SOP, TSSOP, QFN, LQFP…)
│   ├── sources/<PART>/      the DS, the RM and the EVT package
│   └── firmware/            a PlatformIO project — compiles generated C for real silicon
├── tests/                   QA suites + the runner
├── tools/
│   ├── validate_mcu.py      is the MCU file consistent with itself?
│   ├── coverage.py          have the SOURCES all been said? (the ledger gate)
│   ├── ledger.py            writes/checks the generated inventory
│   ├── verify_sdk_names.py  checks a part's claimed names against its own SDK headers
│   ├── extract_*.py         re-derive facts from the PDFs/markdown and diff
│   └── wchcube_cli.js       the whole engine, headless
├── src-tauri/               desktop shell (Tauri 2)
├── agents/                  README (the agreement) + STATUS (the single source of truth,
│                         including what each agent has in flight) + BOARD (the log)
├── docs/                    this documentation
├── build.py                 inlines the engine and the data into dist/index.html
├── PROGRESS.md              where the project actually stands — read this first
└── TASKS.md                 the backlog
```

---

## Next

- **[ADDING-A-PART.md](ADDING-A-PART.md)** — how to add a microcontroller this project does not
  support yet, from pushing the vendor files into the repo to seeing generated C compile.
- **[../data/FORMAT.md](../data/FORMAT.md)** — the MCU YAML schema, field by field. The
  authoritative reference for the DATA↔ENGINE contract.
- **[../PROGRESS.md](../PROGRESS.md)** — the honest current state.
- **[../agents/README.md](../agents/README.md)** — the working agreement the agents run under,
  including this machine's environment gotchas.
