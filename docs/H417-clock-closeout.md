# CH32H417 clock audit closeout and bench checklist

This follow-up records what is in `main` after [#178](https://github.com/mr-ST/WCH_Cube/pull/178).
It does not replace the historical audit or claim that firmware has run on a board.

## Status against the audit

| Audit item | Current implementation |
|---|---|
| 1–3. Core/bus order, HB2 and limits | `SYSCLK → HPRE → V5F → FPRE → HCLK/V3F`. HB, HB1 and HB2 run from HCLK; PPRE2 is part of the ADC path and has a separate restriction for active TIM1/8/9/10. Normal limits are 400 MHz on V5F and 160 MHz on HCLK. The main PLL checks 5–32 MHz input and 100–600 MHz output. |
| 4–5. Main PLL inputs and divider | Six inputs; `/1…64` is a separate control. |
| 6–7. SYSCLK and USBHS PLL | SYSCLK includes ETH PLL, USBSS PLL and SerDes PLL `/2`. USBHS PLL has four input paths and checks the reference against the REFSEL codes. |
| 8. HSE and secondary PLLs | Crystal HSE is modeled at 5–32 MHz. For bypass, the generator enforces the RM's stricter 25 MHz ceiling. ETH PLL requires 25 MHz. USBSS REFSEL is encoded; the SerDes-specific reference range remains unqualified. |
| 9. ADC from USBHS PLL | Both ADCSRC paths are modeled. USBHS PLL uses the encoded divisor plus five; the ADC ceiling is 80 MHz. |
| 10. MCO, RTC/LSI, RCC generation | The Clock tree shares the MCO and RTC selectors with RCC and RTC. MCO drives PB0 (AF0); UTMI is expected at 60 MHz (RM Fig. 3-2, 480 MHz / 8 before UTMION). RTC shows the input before the prescaler: LSE, LSI (25–60 kHz, typically 40 kHz) or HSE `/512`. Enable external oscillators in RCC. Generated code configures the MCO source, pin and oscillator/PLL startup order. |

[GPHA/LTDC](https://github.com/mr-ST/WCH_Cube/pull/177) and
[HSADC](https://github.com/mr-ST/WCH_Cube/pull/178) also distinguish bus,
input and operating clocks where applicable. These are configuration and
build results, not electrical measurements. Performance mode is opt-in for
planning (DS Table 3-2, note 5). Its 500 MHz V5F and 200 MHz HCLK limits are
independent: at 500 MHz only FPRE /4 fits, giving 125 MHz HCLK. Normal remains
the default for new and legacy projects.

Performance firmware requires explicit confirmation of internal VDDK regulation,
commercial-grade operation, ambient temperature at most 70 °C and adequate
cooling. The project stores this confirmation. Switch to Normal to clear it
before reusing the project on a different board. External VDDK is not supported.
After switching to HSI the generator sets SYS_CFGR0[6:4] to 101 and checks
readback before starting PLLs (RM §2.4.3). Readback is not a voltage measurement.
The generator blocks HCLK above 150 MHz in both modes for Flash reads (RM §46.4.1).
The solver and its HCLK preset use the same Flash ceiling. Manual edits can
still explore the electrical limits without producing buildable firmware.
Clock lists clock specification issues separately from firmware blockers.
If the Flash read limit is exceeded and Performance board conditions are
unconfirmed, Clock shows both blockers. The generator still reports the first
blocker, with the Flash read limit taking precedence.

**Clock → Solve / presets…** offers three internal-oscillator profiles
(V5F / HCLK): Direct HSI **25 / 25 MHz**, Normal **400 / 100 MHz** and
Performance **500 / 125 MHz**. The latter two use the main PLL fed by HSI.
Each profile changes the system clock and core/bus dividers in one undo step.
It leaves HSE and peripheral selections intact, so check the clock warnings
for any active peripherals. The Performance profile does not confirm board
conditions; use the existing checkbox if the board meets them.

Flash erase/write has separate limits: 60 MHz at /1, 120 MHz at /2.
Generated RCC startup bounds each register wait by a poll count. On timeout,
`WCHCube_RCC_Error` identifies the stage; `WCHCube_Init()` skips GPIO and
peripheral setup, and the generated `main()` returns a failure. The SDK
`SystemInit()` runs before `main()` and is not changed by this guard.

## References other than 25 MHz

- **USBSS PLL:** RM 1.8 §3.4.14 defines eight codes in `PLLCFGR2[6:4]`, despite
  the two-bit width in the field name. The SDK's `RCC_USBSSPLLReferConfig`
  addresses that same field. The EVT device example relies on the reset
  selection (25 MHz); WCHCube programs the matching code before PLL enable.
  Crystal HSE values 20/24/25/30/32 MHz give codes 0/1/2/3/4 in the generated
  register and a modeled USBSS output of 125 MHz. A field code for 40/60/80 MHz
  does not make those frequencies valid at the HSE pins. The regression
  covers 26 MHz (no reference code), 40 MHz (outside the HSE range), and
  32 MHz in bypass (over the RM bypass limit).
- **SerDes PLL:** The controller uses the raw PLL divided by 40 (RM §20.2.3).
  At 25 MHz HSE the EVT examples `SerDes/FullDuxTrans` (×50) and
  `SerDes/AcquireConfig` (×56) give 31.25 and 35 MHz respectively.
  This divider does not apply to SYSCLK or MCO. RM §3.4.14 gives the 16 multipliers; EVT
  `RCC_GetClocksFreq` calculates the divided branch from
  `HSE_VALUE × multiplier / 2`. The examples use 25 MHz HSE. Neither the
  generic HSE range nor that formula qualifies another reference or VCO rate
  for SerDes. Leave the model and its limits unchanged pending better evidence
  or bench measurements. Do not copy the main PLL's 5–32 MHz input range
  onto SerDes.
- **SDK caveat:** new CH32H417 PlatformIO exports pass the configured HSE
  in Hz to the SDK as `HSE_VALUE` via the regenerated `clock.ini`. For an
  older export, follow the one-time setup in the generated project's
  README. For separately built firmware, set `HSE_VALUE` for each core's
  build and SDK compilation units. Otherwise SDK clock readbacks and driver
  timing can use 25 MHz even when the REFSEL bits are correct. Verify the SDK
  value before treating a clock measurement as a model defect.

Sources: [RM 1.8](../data/sources/H417/Datasheets/CH32H417RM.md)
§§3.3.2, 3.4.3, 3.4.14; [DS 1.9](../data/sources/H417/Datasheets/CH32H417DS0.md)
§3.3 (HSE and PLL characteristics); EVT
[RCC implementation](../data/sources/H417/Evt/EXAM/SRC/Peripheral/src/ch32h417_rcc.c)
and [device header](../data/sources/H417/Evt/EXAM/SRC/Peripheral/inc/ch32h417.h).

## Bench checklist — not run

For UTMI, select `UTMI clock` on MCO with a valid USBHS PLL reference.
Check USBHS PLL lock, UTMION and MCO code 8, then measure PB0 (expected 60 MHz).

Use a board with a known 25 MHz crystal for the initial baseline. Record the
board revision, oscillator, supply domains, SDK version, commit and exported
project. Use separate firmware images for the cases below. Let the generated
startup own the clocks once; check that secondary-core startup does not
reconfigure them. Use a debugger for register snapshots and a scope or
counter on bonded output pins. Check board pin availability before wiring a
probe. Log observations and the measurement tolerance; do not mark a case
passed from a build or a frequency reported by the SDK alone.

| Case | Configure and measure | Pass criterion |
|---|---|---|
| Main PLL 400/100 | HSE 25 MHz, main PLL ×16, HPRE `/1`, FPRE `/4`. Read `SWS`, HPRE and FPRE after startup and each core's reported clock. Route TIM2 PWM with PSC=99, ARR=999 and CCR=500 to a bonded channel; measure its frequency. | V5F 400 MHz; V3F/HCLK 100 MHz; timer output 1 kHz within crystal and instrument tolerance. No clock-startup hang. |
| USBHS PLL 240/120 | SYSCLK from USBHS PLL 480 MHz, HPRE `/2`, FPRE `/2`. Repeat the readback and TIM2 PWM with PSC=119, ARR=999 and CCR=500. | V5F 240 MHz; V3F/HCLK 120 MHz; timer output 1 kHz. USBHS PLL lock and SYSCLK switch both complete. |
| SerDes SYSCLK and MCO | HSE 25 MHz, SerDes ×32, SYSCLK `SERDES_PLL/2`, HPRE `/1`, FPRE `/4`. Select MCO `SERDES_PLL/16`. Read the PLL ready flag, `SYSPLL_SEL` and `SWS`, and probe PB0 (AF0). | Ready set, `SYSPLL_SEL=6`, `SWS=2`; PB0 is 50 MHz, consistent with 800 MHz raw PLL and 400 MHz SYSCLK. V5F/HCLK are 400/100 MHz. The MCO reading alone does not prove SYSCLK selected SerDes. |
| RTC retention on VBAT | Use a 32.768 kHz LSE, prescaler 32767, and a board-supported VBAT supply. After `WCHCube_RTC_Ready=1`, set and record the RTC counter. Remove main power for a measured interval without back-powering through the debug interface. Restore power and read the counter and `RTCSEL`. Run the check without initial application code rewriting the counter. | `RTCSEL` remains LSE, the boot does not reset or rewrite the retained domain, and the counter advances by the elapsed interval within one tick plus measurement and crystal tolerance. LSI and HSE/512 are not VBAT-retention substitutes. |
| Ethernet built-in PHY | Select the internal PHY with HSE 25 MHz. Read `WCHCube_ETH_Ready` and check link with a known-good 10/100 peer; read PHY status if management is available. | The MAC reset completes, `WCHCube_ETH_Ready=1`, and the peer and PHY indicate link. `Ready` alone is not a link or traffic test. |
| Ethernet external RGMII | Use a board with an external PHY and an active RXC path. Power and release the PHY in `ETH_BeforeReset` as required by its datasheet. Check PHY identification over MDIO, link with a gigabit peer, and ETH1G configured at 125 MHz. Measure RXC at the negotiated 1 Gbps link. | MAC reset completes, PHY ID is correct, the link negotiates at 1 Gbps, and RXC measures 125 MHz. No packet/DMA result is implied. |

After the 25 MHz baseline, use a known crystal supported by both board and
device for a separate USBSS test. For a 24 MHz example, verify
`USBSSPLL_REFSEL=001b`, `USBSS_PLLRDY`, and `HSE_VALUE=24000000`; use a
SuperSpeed-capable board, peer and cable to verify the negotiated speed with
application firmware. WCHCube only configures the clock; it does not provide
USB enumeration firmware. Defer non-25 MHz SerDes experiments until the
reference/VCO conditions for the board are known.
