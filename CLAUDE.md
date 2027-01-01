# Stone Lamp

A battery night lamp that lights a natural stone from below, and the Android app that controls it. This repository holds both the **app** and the lamp's **firmware**.

| Folder | What is in it |
|---|---|
| `android/` | The app. Open this folder in Android Studio, not the top one |
| `firmware/` | The nRF52840 firmware (Zephyr, nRF Connect SDK) |
| `cli/` | `cli/lamp`: controls the lamp from this Linux computer, for testing |
| `playground/` | Light effects in the browser; its README is the specification of the program format |
| `images/` | Pictures of the lamp |

## How to work with me

- I am learning modern Android here. My last Android work was in the Google G1 days. Go slowly, one small step at a time.
- I write the exercises. Explain the idea, show a small example on something else, and let me write the real piece. Write it for me only when I ask.
- Give exact steps: which file, which line, what to put above or below it, and what I should see afterwards.
- React comparisons help (props, `useState`, re-render).
- I am also new to electronics: plain words, and say why.
- Say what you checked and what you are guessing.

## The lamp

- **Look:** a round, slightly witchy box, matte black with gold flecks. The stone is the centre and every line leads to it. A spiral moves three claws that grip it. 3D printed, designed in FreeCAD.
- **Stone:** about 27-28 mm across and 61 mm tall, probably selenite.
- **Light:** one 5 mm diffused RGB LED (common anode) under the stone.
- **Power:** two 18650 cells in a ready-made parallel pack (about 7000 mAh), charged over USB-C. Low power use matters more than brightness.
- **Brain:** nRF52840 (Bluetooth LE), firmware in Zephyr. The colour program is stored on the lamp, so it plays without the phone.
- **Hand sensing:** four hidden copper foil pads inside the wall, read by an FDC2214 chip. A test on an ESP32 sensed hands at 3-5 cm through the printed wall.
- **Button** next to the USB-C socket. The phone is the main control.

| Lamp is | Short press | Long press |
|---|---|---|
| Off | Plays the saved program | Learning mode (slow blue breathing) |
| Playing | Off | Witch mode |
| Witch mode | Off | Back to the program |
| Learning mode | Off | Forgets all phones (two red blinks), stays in learning mode |

"Off" is a light sleep. The lamp still announces itself about once a second, so the phone can switch it on, and connecting then can take a second or two.

### Where the hardware stands (2027-01-01)

- The test firmware runs on an nRF52840 dev board (XIAO nRF52840 Sense compatible) on a breadboard. LED, button, pairing and programs sent with `cli/lamp` work on the real board.
- Two circuit boards are laid out in KiCad but not ordered. They wait until the FDC2214 works with the nRF52840; the sensor module had not arrived when last reported.
- On this dev board, always keep both DC/DC converters off in firmware (`reg0` disabled, `reg1` in LDO mode). With the stock settings it gets very hot.
- The enclosure and KiCad files are not in this repository. Ask me where they are if you need them.

## What the app should do

1. **Colour programs:** build small programs and send them to the lamp, for example blue 3 s, red 2 s, with gradual fades.
2. **Sleep timer:** choose how long a program runs before the lamp switches itself off, for example 2 hours while falling asleep. The firmware can't do this yet; only colour steps can have a repeat count.
3. **Witch mode:** the hue follows the side my hand is on, and the brightness follows how close it is. Only the app or a long press while the lamp is on starts it, because the sensors use battery. Until the sensor is connected, the firmware shows a fast rainbow instead.

Undecided: a buzzer that gets more annoying as hands come closer, and whether the lamp should accept connections only from remembered phones outside learning mode. Today a stranger can take the only connection for 5 s at a time, and when all 8 places are full, a stranger's refused pairing makes the lamp forget an old phone, usually the least recently used one.

## How the app talks to the lamp

The design and its reasons are in `docs/superpowers/specs/2026-12-30-lamp-protocol-design.md`.

- The Bluetooth LE name is `Stone Lamp`. It accepts one phone at a time, so the app should disconnect soon after I leave it.
- The lamp has its own service, `9c47de7a-3ab5-427c-80b2-ce803309c4c7`. Its values have the same UUID with another first group:

| Value | First group | The phone can | Contents |
|---|---|---|---|
| State | `9c47de7b` | read, write, watch | 1 byte: 0 off, 1 program, 2 Witch mode |
| Program | `9c47de7c` | read, write | The compiled program, at most 512 bytes |
| Info | `9c47de7d` | read | Format version (1 byte, now 1), then the largest program (2 bytes, little-endian) |

- **The phone compiles, the lamp runs bytes.** A program is colour steps (at most 32) or a formula that calculates the next step (at most 4 variables; say so in the app's help). `playground/README.md` describes the bytes, and `playground/lamp.js` is the compiler to port to Kotlin.
- Every write is confirmed. After an error nothing has changed:
  - `0x80`: bad program. `0x81`: unknown state.
  - `0x05` or `0x0f`: not paired, or not encrypted yet. If the lamp has forgotten the phone, encrypting fails; expect this error or a lost connection (not tried with Android yet).
  - `0xfc`: encrypted, but pairing has not finished.
- State read straight after a write can still be the old value for about 0.1 s. Watch State instead of reading it back.
- A good program is saved and starts to play, also when the lamp was off. Programs play forever, except colour steps with a repeat count such as `x10`.
- **Pairing** works only in learning mode, which lasts 60 s and ends after one phone. There is no code to compare. State and Program need it; Info doesn't. Write only after pairing has finished.
- The lamp remembers 8 phones. Outside learning mode it closes a connection that isn't encrypted within 5 s.
- A phone that the lamp has forgotten must forget the lamp in its Bluetooth settings too, before it can pair again.

## The firmware

- Run `make` in `firmware/` to see the targets: `make build`, `make flash`. The build also checks that the heat fix (both DC/DC converters off) is in it.
- Build for `xiao_ble`, not `xiao_ble/nrf52840/sense`: that target ignores `source/boards/xiao_ble.*`, which hold the pins and the heat fix.
- `make test` checks the plain C logic (`program.c`, `player.c`, `modes.c`, `effects.c`, `button.c`) on this computer, against `playground/lamp.js`. `radio.c` and `main.c` have no automated tests; try them on the board.
- If the program format changes, change `playground/lamp.js`, `playground/README.md` and `source/src/program.c` together. If the Bluetooth values change, update "How the app talks to the lamp" above and `cli/`.
- Toolchain notes for all my nRF projects are in `~/nrf/CLAUDE.md`, on my computer only.

## The app

Paths in this section and in the course plan start at `android/`.


- Kotlin and Compose, in a Kotlin Multiplatform project with Android as its only target. I decided to keep it this way.
- It is built with JetBrains' **Kotlin Toolchain** (formerly Amper), **not with a Gradle project I edit**. Settings are in `module.yaml` files; there is no `build.gradle.kts`. Translate Gradle steps from Android guides before giving them to me.
- `shared/src/App.kt`: the screen, `App()`. New composables go here for now.
- `androidApp/src/MainActivity.kt`: starts `App()`. `androidApp/src/AndroidManifest.xml`: permissions (none yet).
- `libs.versions.toml`: library versions.
- Build with `./kotlin build`, run in `android/`. `adb` is in `~/Android/Sdk/platform-tools`, not on PATH.
- Oldest phone to support: Android 10 (API 29). My test phone is a Pixel 11 Pro with Android 17.
- Bluetooth permissions will need two paths: Android 12+ uses `BLUETOOTH_SCAN` and `BLUETOOTH_CONNECT`; Android 10 and 11 need `ACCESS_FINE_LOCATION` to scan. All three are asked for while the app runs.
- Avoid running `sdkmanager`, even with `--version`: here it downloads extra Google tools.

## Course plan

Tick these off as we go, and keep "Now" up to date.

- [x] Run the app on the phone
- [x] State: a button that switches `LampStatus(isOn)` between on and off
- [ ] Colour picker on one screen
- [ ] Program editor with a preview that plays on the phone
- [ ] Bluetooth to the nRF52840 dev board (Nordic's Kotlin BLE library was suggested, not decided)
- [ ] Saved programs, sleep timer, Witch mode

### Now (2026-12-29)

- The build works. The `license-2AB95129` error came from a damaged `package.xml` in Build-Tools 37.0.0; the package was reinstalled and the build at 13:04 on 2026-12-28 succeeded.
- Android 10 is not set yet, so the app still builds for Android 7 (API 24) and up. To do: add `minSdk: 29` under `settings:` > `android:` in `androidApp/module.yaml`, then build to check it (not tested yet).
- Small cleanup: `import android.R` at the top of `shared/src/App.kt` is unused and can be deleted.
- Next step: the colour picker.
