# Lamp Protocol Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The lamp runs compiled programs, talks through its own paired Bluetooth service, and can be tested from this Linux computer.

**Architecture:** Plain C files without Zephyr hold all decisions (program machine, player, button modes, light effects), so they are tested on the computer against `playground/lamp.js`. Thin Zephyr files around them do Bluetooth, flash and the LED. A Node tool plays the phone's part through BlueZ.

**Tech Stack:** C, Zephyr (nRF Connect SDK v3.4.3), Node 24 without npm packages, BlueZ 5.88 (`busctl`, `bluetoothctl`), gcc.

**Spec:** `docs/superpowers/specs/2026-12-30-lamp-protocol-design.md`. Byte format: `playground/README.md`, reference `playground/lamp.js`.

## Global Constraints

- Programs: at most 512 bytes, stack 16, 4 variables, 32 colour steps, 3600 s per time, and a step lasts at least 0.02 s.
- Service `9c47de7a-3ab5-427c-80b2-ce803309c4c7`; State, Program and Info replace the first group with `9c47de7b`, `9c47de7c`, `9c47de7d`.
- State: 0 off, 1 program, 2 witch. Info: `01 00 02` (version 1, then 512 little-endian).
- Errors: `0x80` bad program, `0x81` unknown state. A failed write changes nothing.
- Name `Stone Lamp`, one connection, 8 remembered phones.
- Long press 800 ms, learning mode 60 s, unencrypted connection closed after 5 s.
- Build only for `xiao_ble`, through `make build`. Both DC/DC converters stay off.
- No npm packages. No sudo from the tools. Never run `make flash` without the user at the board.
- Plain words in comments and messages, as in the existing code.

## Review Focus

1. **Bytes whose steps all last 0 s** (sent with `raw`): the lamp must not hang. Task 2.
2. **A lamp left on for a month:** `t` is a 32-bit float and gets coarse; the program must keep playing with valid colours and sane waits. Task 3.
3. **A remembered phone with its app open reconnects during learning mode:** it must not take the only place from the new phone. Task 6.
4. **Two programs sent quickly, or one sent while a fade plays:** the last one wins, and no half-replaced program ever runs. Task 5.
5. **The computer's Bluetooth service is off:** the tool must say so at once and not hang, as `bluetoothctl` does. Task 1.

## Files

| File | Responsibility |
|---|---|
| `cli/lamp` | Commands and messages |
| `cli/bluez.js` | Find, connect, read, write, pair, watch through BlueZ |
| `cli/test.js` | Tests that need no radio |
| `firmware/source/src/program.{c,h}` | Check bytes, give the next step (replaces the text parser) |
| `firmware/source/src/player.{c,h}` | Colour at a moment, and how long to sleep |
| `firmware/source/src/modes.{c,h}` | The button and mode table |
| `firmware/source/src/effects.{c,h}` | Witch rainbow, blue breathing, red blinks, green pulses |
| `firmware/source/src/store.{c,h}` | Saved program in flash |
| `firmware/source/src/radio.{c,h}` | Service, advertising, pairing |
| `firmware/source/src/main.c` | The loop that joins them |
| `firmware/test/host.c`, `firmware/test/test.js` | Run the plain C on the computer, compare with `lamp.js` |

`button.{c,h}` stay as they are.

---

### Task 1: Reach the lamp from this computer

Proves the BlueZ approach against the firmware that is on the board today, before anything depends on it. Pairing can't be proved yet, because today's firmware has none.

**Files:** Create `cli/bluez.js`, `cli/test.js`

**Interfaces produced** (`cli/bluez.js`):
- `class BluetoothError extends Error`, whose message is meant for the person
- `ready(run = execFileSync) -> void`, throws `BluetoothError` if the service or adapter is off
- `findPaths(objects, serviceUuid) -> {device, values: Map<uuid, path>} | null`, pure; `objects` is the JSON from `busctl --json=short call org.bluez / org.freedesktop.DBus.ObjectManager GetManagedObjects`
- `async find(seconds = 15) -> devicePath`, by the name `Stone Lamp`
- `async connect(devicePath) -> void`, returns when `ServicesResolved` is true
- `read(path) -> Uint8Array`, `write(path, bytes) -> void` (confirmed write: option `type` = `request`)
- `disconnect(devicePath) -> void`

- [ ] **Step 1: Write failing tests** in `cli/test.js`, with a small hand-written `objects` sample:
  - `findPaths` returns the device and lower-case UUIDs; returns `null` when the service is missing
  - `ready()` with a fake `run` that reports `inactive` throws `/sudo systemctl start bluetooth/`
  - `ready()` with a fake adapter whose `Powered` is false throws `/bluetoothctl power on/`
- [ ] **Step 2:** Run `node --test cli/test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `ready` asks `systemctl is-active bluetooth` before any D-Bus call. Every child process gets a timeout of 10 s or less. Scanning needs a program that stays open: run `bluetoothctl` with piped input, send `scan on`, poll `GetManagedObjects` every 0.5 s, then end it.
- [ ] **Step 4:** Run `node --test cli/test.js`. Expected: PASS.
- [ ] **Step 5: Try it on the board.** Ask the user to run `! sudo systemctl start bluetooth` and power the board. With a throwaway script outside the repository: find, connect, and write `off\n`, then `on\n`, to `6e400002-b5a3-f393-e0a9-e50e24dcca9e`. Expected: the light goes off, then on. **If this can't be made to work, stop and return to the user:** the design's choice of BlueZ tools is then wrong.
- [ ] **Step 6: Commit** `Add BlueZ access for the command-line tool`

### Task 2: The program machine in C

**Files:** Create `firmware/source/src/program.{c,h}` (replace contents), `firmware/test/host.c`, `firmware/test/test.js`. Modify `playground/lamp.js`, `playground/test.js`, `playground/README.md`, `firmware/Makefile`, `firmware/.gitignore`.

The firmware itself doesn't build between this task and Task 5; only `make test` must pass. Do Tasks 2 to 5 on a branch.

**Interfaces produced** (`program.h`):
```c
#define PROGRAM_MAX_BYTES 512
#define PROGRAM_MAX_VARS 4
#define PROGRAM_MAX_STACK 16
#define PROGRAM_MAX_STEPS 32
#define STEP_MIN_MS 20
struct step { float color[3]; uint32_t fade_ms, hold_ms; };
typedef float (*random_fn)(void); /* 0 to 1 */
struct program_run { const uint8_t *bytes; size_t len; random_fn random; float vars[PROGRAM_MAX_VARS]; uint32_t played; };
bool program_check(const uint8_t *bytes, size_t len);
void program_start(struct program_run *r, const uint8_t *bytes, size_t len, random_fn random);
bool program_step(struct program_run *r, uint64_t t_ms, struct step *out); /* false = ended */
```

- [ ] **Step 1: Make two rules explicit in the reference.** In `playground/test.js` add failing tests:
  - `new Player(Uint8Array.of(1,0,0, 255,0,0, 0,0,0, 0,0,0))` answers `colorAt(1)` with `[1, 0, 0]` and returns. Today it loops forever, so run this one test with `timeout 10`.
  - a formula with `fade(0.0104)` and `hold(0.0206)` gives a step with `fade` 0.01 and `hold` 0.021.
- [ ] **Step 2: Change `lamp.js`:** both kinds of step round times to whole milliseconds, then lengthen the hold if fade plus hold is under 20 ms. Add the rounding to the README's rules. Run `node --test playground/test.js`. Expected: PASS.
- [ ] **Step 3: Write the host program and the comparison.** `host.c` is called as `host check` or `host steps N`, reads hex from stdin, and prints `ok`/`bad`, or one line per step: `r g b fade_ms hold_ms`, colours with `%.6f`, and `end`. Both sides use the same random numbers, which fit a float exactly: `x = x * 1664525 + 1013904223` (unsigned 32-bit, start 1), value `(x >> 8) / 16777216`. Tests:
  - every entry in `examples.js`: 500 steps agree, times exactly and colours within 0.0001
  - the awkward maths from `playground/test.js` (divide by 0, `sqrt(-1)`, `exp(1000)`, `-1 % 360`, `min(sqrt(-1), 1)`, `max(1, sqrt(-1))`, `(-1)^0.5`, `1^sqrt(-1)`) agree
  - `check` agrees on every damaged program in `playground/test.js`, on empty input, on 513 bytes, and on 2000 random byte strings that start with 1 or 2
  - the all-zero steps from Step 1 end within a second
- [ ] **Step 4:** Add `make test` ("Test the lamp's logic on this computer"): compile with `gcc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined` into `build-host/` with `-lm`, then run `node --test test/test.js`. Keep the whole run under a minute by sending many programs to one process. Run it. Expected: FAIL.
- [ ] **Step 5: Implement `program.c`.** Follow `check()`, `Machine` and `StepList` line by line. Where C differs from JS: use `fmodf` and add the divisor when the signs differ for MOD; MIN, MAX and POW must give "not a number" when JS does, which `fminf`, `fmaxf` and `powf` don't; read F32 with `memcpy`.
- [ ] **Step 6:** Run `make test`. Expected: PASS.
- [ ] **Step 7: Commit** `Run lamp programs in C, checked against the playground`

### Task 3: The player

**Files:** Create `firmware/source/src/player.{c,h}`. Modify `host.c`, `test.js`.

**Interfaces produced:**
```c
struct player { struct program_run run; float from[3]; struct step now; uint64_t start_ms; bool ended; };
void player_start(struct player *p, const uint8_t *bytes, size_t len, random_fn random);
/* t_ms since the start, only moving forward. False = ended, colour is black.
 * *next_ms: 20 or less during a fade, the rest of the hold during a hold. */
bool player_color(struct player *p, uint64_t t_ms, float color[3], uint32_t *next_ms);
```

- [ ] **Step 1: Write failing tests** through a new mode `host play EVERY_MS COUNT`, printing `r g b next_ms`:
  - all examples agree with `Player.colorAt` every 20 ms for 60 s, within 0.0001
  - `red 1 fade 2, blue 1 fade 0 x2` gives `next_ms` 1000 at 0 ms, 20 at 1000 ms, and `end` at 8000 ms
  - a month in (`host play` takes a start time as a third argument): the breathing and sea examples give colours from 0 to 1 and `next_ms` from 1 to 20 for 1000 calls. Start the run there; don't play the month.
- [ ] **Step 2:** `make test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `program_step` gets the step's start time, not the current time, as `Player` does.
- [ ] **Step 4:** `make test`. Expected: PASS. **Commit** `Add the player for both kinds of program`

### Task 4: Modes and effects

**Files:** Create `firmware/source/src/modes.{c,h}`, `firmware/source/src/effects.{c,h}`. Modify `host.c`, `test.js`.

**Interfaces produced:**
```c
enum mode { MODE_OFF, MODE_PROGRAM, MODE_WITCH, MODE_LEARN }; /* the first three are the State byte */
enum event { EVENT_SHORT, EVENT_LONG, EVENT_PAIRED, EVENT_LEARN_TIMEOUT, EVENT_PROGRAM_ENDED, EVENT_NEW_PROGRAM };
enum action { ACTION_NONE, ACTION_FORGET_PHONES, ACTION_SHOW_PAIRED };
struct change { enum mode mode; enum action action; };
struct change mode_next(enum mode mode, enum event event);

enum effect { EFFECT_WITCH, EFFECT_LEARN, EFFECT_FORGOTTEN, EFFECT_PAIRED };
/* False when a one-time effect has ended. */
bool effect_color(enum effect e, uint64_t t_ms, float color[3], uint32_t *next_ms);
```

- [ ] **Step 1: Write failing tests.** One row per pair, through `host mode`:

| Mode | SHORT | LONG | PAIRED | LEARN_TIMEOUT | PROGRAM_ENDED | NEW_PROGRAM |
|---|---|---|---|---|---|---|
| OFF | PROGRAM | LEARN | OFF | OFF | OFF | PROGRAM |
| PROGRAM | OFF | WITCH | PROGRAM | PROGRAM | OFF | PROGRAM |
| WITCH | OFF | PROGRAM | WITCH | WITCH | WITCH | PROGRAM |
| LEARN | OFF | LEARN + FORGET_PHONES | OFF + SHOW_PAIRED | OFF | LEARN | LEARN |

  Effects: WITCH is today's rainbow, one turn in 4 s. LEARN is blue only, between 0.05 and 0.35, one breath in 4 s, and never ends. FORGOTTEN is red at 0.6, 200 ms on and 200 ms off, twice, and ends at 800 ms. PAIRED is two green swells up to 0.4, 600 ms each, and ends at 1200 ms. Also feed `button_update` one 5 s press: exactly one LONG and no SHORT.
- [ ] **Step 2:** `make test`, expected FAIL. **Step 3:** implement. **Step 4:** `make test`, expected PASS.
- [ ] **Step 5: Commit** `Add the button table and the light signals`

### Task 5: New service and storage, without pairing

**Files:** Create `store.{c,h}`, `radio.{c,h}`. Modify `main.c`, `led.{c,h}`, `CMakeLists.txt`, `prj.conf`.

**Interfaces produced:**
```c
/* store.h */
size_t store_load(uint8_t *bytes, size_t size);          /* 0 = nothing valid saved */
int store_save(const uint8_t *bytes, size_t len);
/* radio.h: callbacks run in the Bluetooth thread, so they only leave a note and wake the loop */
struct radio_callbacks { void (*wake)(void); };
int radio_init(const struct radio_callbacks *cb);
void radio_set_mode(enum mode mode);                     /* speed, and reports State to a watching phone */
bool radio_take_state(uint8_t *state);                   /* written by the phone since last asked */
size_t radio_take_program(uint8_t *bytes, size_t size);  /* 0 = none */
void radio_set_program(const uint8_t *bytes, size_t len);/* what the phone reads */
/* led.h */
void led_set(const float color[3]);                      /* 0 to 1, squared as today */
```

- [ ] **Step 1: Store.** Use the new key `lamp/bytes`, delete the old `lamp/program`, and accept only what `program_check` accepts.
- [ ] **Step 2: Radio.** Move the connection and advertising code out of `main.c`, keep its timings, and replace NUS with the service. The Program write refuses an offset other than 0, runs `program_check`, and copies the bytes to a pending buffer under a mutex; a newer write replaces an older pending one, and a read returns the newest. A State write must be 1 byte from 0 to 2. Config: remove `CONFIG_BT_ZEPHYR_NUS`; add `CONFIG_FPU=y` and `CONFIG_BT_ATT_PREPARE_COUNT=30` (512 bytes in 18-byte pieces from a phone with the smallest packets).
- [ ] **Step 3: Main loop.** The player runs from its own copy of the bytes, which only the loop changes. A new program is copied, saved if it differs, and started from the beginning. Writing the State the lamp is already in changes nothing. Leaving OFF for PROGRAM starts the program from the beginning. Random numbers come from `sys_rand32_get() >> 8`, divided by 16777216. Learning mode shows its light and ends after 60 s, but can't pair yet.
- [ ] **Step 4:** Run `make test` and `make build` at the same time. Expected: both pass, `Heat fix is in`, and RAM use under 50%.
- [ ] **Step 5: Commit** `Replace text commands with the lamp's own Bluetooth service`

### Task 6: Pairing and learning mode

**Files:** Modify `radio.{c,h}`, `main.c`, `prj.conf`.

**Interfaces produced:** `bool radio_take_paired(void)`, `int radio_forget_phones(void)`

- [ ] **Step 1: Config.** `CONFIG_BT_SMP=y`, `CONFIG_BT_SETTINGS=y`, `CONFIG_BT_SMP_APP_PAIRING_ACCEPT=y`, `CONFIG_BT_MAX_PAIRED=8`, `CONFIG_BT_KEYS_OVERWRITE_OLDEST=y`, `CONFIG_BT_SMP_ALLOW_UNAUTH_OVERWRITE=y` (a phone that forgot the lamp can pair again; only learning mode lets it get that far).
- [ ] **Step 2: Permissions.** State, Program and the watch setting need encryption. Info doesn't.
- [ ] **Step 3: Rules.**
  - `pairing_accept` returns `BT_SECURITY_ERR_PAIR_NOT_ALLOWED` unless the lamp is learning. Register no other authentication callback, so phones show no code.
  - Connections not encrypted after 5 s are closed; 30 s in learning mode, because a person must agree on the phone.
  - Entering learning mode disconnects the current phone and advertises fast.
  - In learning mode, a connection that becomes encrypted without a new pairing is an already remembered phone: disconnect it.
  - `pairing_complete` with `bonded` true raises `EVENT_PAIRED`; that phone stays connected. With `bonded` false, disconnect and keep learning.
  - Leaving learning mode closes a connection that is not encrypted.
  - Forgetting calls `bt_unpair(BT_ID_DEFAULT, BT_ADDR_LE_ANY)` and disconnects whoever is connected. The red blinks start only after it succeeds, then learning and its 60 s start again.
- [ ] **Step 4:** Run `make test` and `make build` at the same time. Expected: both pass.
- [ ] **Step 5: Commit** `Let only phones paired in learning mode control the lamp`

### Task 7: The command-line tool

**Files:** Create `cli/lamp` (executable), `cli/README.md`. Modify `cli/bluez.js`, `cli/test.js`.

**Interfaces produced:** `parseCommand(argv, readFile) -> {name, bytes?}`; in `bluez.js`, `async pair(devicePath)`, `forget(devicePath)`, `async watch(path, onValue)`

- [ ] **Step 1: Write failing tests:**
  - `steps 'blue 3'` and `formula FILE` give the same bytes as `lamp.js`; compile mistakes print its message and exit with 1
  - `raw 02ee` gives `[2, 238]`; `raw 02e` and `raw zz` are refused
  - State 0, 1, 2 print `off`, `program`, `witch`; an unknown command prints the help and exits with 1
  - BlueZ errors holding `0x80` and `0x81` become `The lamp refused this program` and `The lamp refused this state`; an authentication error becomes `Not paired. Hold the lamp's button for a second while it is off, then run: cli/lamp pair`
  - the parser for `bluetoothctl` output finds the value in a recorded `[CHG] Attribute` sample
- [ ] **Step 2:** `node --test cli/test.js`, expected FAIL.
- [ ] **Step 3: Implement** the commands from the spec's table. `pair` and `watch` keep `bluetoothctl --agent NoInputNoOutput` open with piped input. Every command disconnects at the end, also after an error or Ctrl+C.
- [ ] **Step 4:** `node --test cli/test.js`, expected PASS. **Commit** `Add the command-line tool`

### Task 8: Try it on the real board, and update the documents

**Files:** Modify `CLAUDE.md`, `README.md`, `firmware/README.md`, `playground/README.md`, `playground/index.html` if it calls the format an experiment.

- [ ] **Step 1:** Ask the user to run `! make -C firmware flash` and stay at the board.
- [ ] **Step 2: Go through this list with the user,** and write each real result down:

| Do | Expect |
|---|---|
| `cli/lamp pair` with the lamp off, not learning | Refused, and the light doesn't react |
| Hold the button for 1 s while off | Blue breathing |
| `cli/lamp pair` | Two green pulses, then off |
| `cli/lamp steps 'blue 3, red 2'`, then `read` | It plays, and the same steps are listed |
| `cli/lamp formula` with the candle | Flicker |
| `cli/lamp raw 02ee` | Refused, and the candle keeps playing |
| `watch`, then press the button | Each change is printed |
| A formula of about 500 bytes, cut the power, press the button, `read` | The same program, still paired |
| `cli/lamp forget`, learning mode, `pair` | Pairs again |
| Learning mode, let go, hold again | Two red blinks, then blue breathing |
| `cli/lamp on` after that | Refused |
| Leave learning mode alone | Off after 60 s |
| Connect with nRF Connect on the phone outside learning mode | Disconnected after about 5 s |
| Pair the phone, then the computer | Both can control the lamp, one at a time |
| Touch the board after 2 minutes | Cool |

- [ ] **Step 3: Update the documents:** the button table and "How the app talks to the lamp" in `CLAUDE.md`, `cli/` and `playground/` in its folder table, button and phone sections in `firmware/README.md` (nRF Connect or `cli/lamp`, no Serial Bluetooth Terminal), "experiment" out of `playground/README.md` and the main README.
- [ ] **Step 4:** Run `make -C firmware test`, `make -C firmware build`, `node --test cli/test.js` and `node --test playground/test.js` at the same time. Expected: all pass. **Commit** `Describe the new lamp protocol`
