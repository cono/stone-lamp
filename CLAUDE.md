# Stone Lamp

A battery night lamp that lights a natural stone from below, and the Android app that controls it. This repository holds both the **app** and the lamp's **firmware**.

| Folder | What is in it |
|---|---|
| `android/` | The app. Open this folder in Android Studio, not the top one |
| `firmware/` | The nRF52840 firmware (Zephyr, nRF Connect SDK) |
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
| Off | Plays the saved program | Witch mode |
| Playing | Off | Witch mode |
| Witch mode | Back to the program | Nothing |

"Off" is a light sleep. The lamp still announces itself about once a second, so the phone can switch it on, and connecting then can take a second or two.

### Where the hardware stands (2026-12-29)

- The test firmware runs on an nRF52840 dev board (XIAO nRF52840 Sense compatible) on a breadboard. LED, button and phone on/off work on the real board.
- Two circuit boards are laid out in KiCad but not ordered. They wait until the FDC2214 works with the nRF52840; the sensor module had not arrived when last reported.
- On this dev board, always keep both DC/DC converters off in firmware (`reg0` disabled, `reg1` in LDO mode). With the stock settings it gets very hot.
- The enclosure and KiCad files are not in this repository. Ask me where they are if you need them.

## What the app should do

1. **Colour programs:** build small programs and send them to the lamp, for example blue 3 s, red 2 s, with gradual fades.
2. **Sleep timer:** choose how long a program runs before the lamp switches itself off, for example 2 hours while falling asleep. The firmware can't do this yet; it only has a repeat count.
3. **Witch mode:** the hue follows the side my hand is on, and the brightness follows how close it is. In the plan, only the app or a long press starts it, because the sensors use battery. Until the sensor is connected, the firmware shows a fast rainbow instead.

Undecided: a buzzer that gets more annoying as hands come closer, and how to stop strangers from controlling the lamp (there is no pairing or password yet).

## How the app talks to the lamp

This describes the current test firmware and may change for the final lamp.

- The Bluetooth LE name is `Stone Lamp`. It accepts one phone at a time.
- It uses the Nordic UART Service, `6E400001-B5A3-F393-E0A9-E50E24DCCA9E`:
  - write to `6E400002-B5A3-F393-E0A9-E50E24DCCA9E`
  - replies arrive as notifications from `6E400003-B5A3-F393-E0A9-E50E24DCCA9E`
- Commands are lines of text. End each with `\n`; without it the lamp waits 0.4 s before acting. Longest line: 1023 characters.

| Send | The lamp |
|---|---|
| `play blue 3, red 2, yellow 5` | Saves and plays this program forever |
| `play blue 3 fade 2, #ff8000 2 fade 0` | `fade` is the seconds of change to the next colour; 1 if left out |
| `play red 1, white 1 x10` | Plays 10 times, then switches off. `x10` must come last |
| `on`, `off`, `witch`, `status` | Does what it says and answers `Lamp: off`, `Lamp: program` or `Lamp: witch` |
| `witch off` | Leaves Witch mode, back to the program |

- `play` answers `Saved and playing`, or a sentence saying what is wrong.
- Colours: red, orange, yellow, green, cyan, blue, purple, pink, white, black, or `#rrggbb`.
- At most 32 steps, and at most 3600 s for each time. Decimals such as `0.5` work.
- After the last step the program fades back to the first one and repeats. An in-app preview should do the same.

## The firmware

- Run `make` in `firmware/` to see the targets: `make build`, `make flash`. The build also checks that the heat fix (both DC/DC converters off) is in it.
- Build for `xiao_ble`, not `xiao_ble/nrf52840/sense`: that target ignores `source/boards/xiao_ble.*`, which hold the pins and the heat fix.
- `source/src/program.c` reads the colour programs. If the commands change, update "How the app talks to the lamp" above.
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
