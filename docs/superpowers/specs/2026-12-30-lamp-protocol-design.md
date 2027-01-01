# Lamp protocol: design

Status: approved on 2027-01-01.

## Why

The text commands were made for testing by hand. The real lamp needs a protocol for an app, light effects made with maths, and protection from strangers. The firmware should stay small: the phone does the hard work, the lamp runs bytes.

## Goals

- Two kinds of program: colour steps, and a formula that calculates the next step.
- The app talks to the lamp through named Bluetooth values, not lines of text.
- Only phones that learned the lamp can control it, and a stranger can never change its light.

## Not now

- The hand sensor. Witch mode keeps today's rainbow as a stand-in.
- Sleep timer, several phones at once.
- The Kotlin app and the Kotlin port of the compiler. They follow as steps of the Android course.

## Approaches considered

| Choice | Picked | Instead of, and why |
|---|---|---|
| Effects | Stack machine on the lamp, compiled on the phone | Reading formulas on the lamp: more firmware. Fixed effects only: people can't invent their own |
| Messages | Our own Bluetooth service | Binary messages over the serial-style channel: both sides must cut a stream into messages. Text: needs a parser |
| Access | Pairing, only in learning mode | Open to all: anyone can change the light. Confirming each request on the lamp: a stranger could make it blink at 3 a.m. |

## Programs

The format, opcodes, limits and rules in `playground/README.md` are the specification, and `playground/lamp.js` is the reference. This work makes that format real, so the README stops calling it an experiment.

On the lamp:

- `check()` runs once when a program arrives or is loaded from flash. A program that fails is never played.
- One player serves both kinds: fade to the colour, hold it, ask for the next step. It updates the LED every 20 ms during a fade and sleeps during a hold.
- Turning the lamp on starts the program from the beginning, with all variables at 0.
- Programs play forever. The one exception is a colour-step program with a repeat count, such as `x10`: it plays 10 times, then the lamp turns off.
- The text parser and the old serial-style service are removed.
- A new lamp has the program `blue 3, red 2, yellow 5`. The program saved by the old firmware is ignored; its format is different.

## Bluetooth service

Service `9c47de7a-3ab5-427c-80b2-ce803309c4c7`. The values use the same UUID with the first group changed:

| Value | First group | Phone can | Contents |
|---|---|---|---|
| State | `9c47de7b` | read, write, watch | 1 byte: 0 off, 1 program, 2 witch |
| Program | `9c47de7c` | read, write | Program bytes, 512 at most |
| Info | `9c47de7d` | read | Format version (1 byte, now 1), then the largest program in bytes (2 bytes, little-endian) |

- State and Program need an encrypted connection, so an unpaired phone can't use them. Info is open to all.
- Every write is confirmed. A bad one fails with an error and changes nothing: `0x80` for a program that `check()` refuses, `0x81` for an unknown state.
- A good program is saved and starts playing, also when the lamp was off. Sending the program that is already saved doesn't write to flash again.
- Watching State reports every change, whether it came from the button, the phone or the end of a program.
- The name stays `Stone Lamp`. One phone at a time. The app disconnects soon after the person leaves it.

## Button and learning mode

| Lamp is | Short press | Long press (0.8 s) |
|---|---|---|
| Off | On, plays the saved program | Learning mode |
| On, program | Off | Witch mode |
| On, witch | Off | Back to the program |
| Learning mode | Cancel, off | Forget all phones, stay in learning mode |

A long press acts while the button is still held, as today. Letting go afterwards does nothing, and holding longer doesn't count as a second long press. So nobody erases the phones by holding on too long while entering learning mode.

Learning mode:

- Slow, dim blue breathing.
- A connected phone is disconnected first, because there is room for only one.
- The lamp announces itself quickly, so the phone finds it soon.
- It ends after the first phone pairs (two soft green pulses), after 60 s, or on a short press. The lamp is then off.
- A long press forgets all phones: the lamp blinks red twice when they are erased, then the blue breathing and the 60 s start again. If a phone is connected or halfway through pairing at that moment, it is disconnected.

Outside learning mode:

- Pairing requests are refused, and the light doesn't react.
- A connection that isn't encrypted within 5 s is closed, so a stranger can't keep the only place for long. A stranger who reconnects again and again can still get in the way; the button always works.

The lamp remembers 8 phones. A ninth replaces the oldest. A phone that has forgotten the lamp can pair again in learning mode. A phone the lamp has forgotten must also forget the lamp in its Bluetooth settings before it can pair again.

Pairing has no code to compare, because the lamp has no screen. Someone with special equipment nearby during that minute could interfere. That is acceptable for a lamp.

## Command-line tool

`cli/` holds a small tool that plays the phone's part from a Linux computer, so the lamp can be tested before the app exists.

| Command | What it does |
|---|---|
| `pair`, `forget` | Pairs with a lamp in learning mode; removes the pairing on the computer |
| `on`, `off`, `witch`, `status` | Writes or reads State |
| `watch` | Prints State changes until stopped |
| `steps 'blue 3, red 2'` | Compiles colour steps and sends them |
| `formula FILE` | Compiles a formula and sends it |
| `read` | Reads the program back and lists its instructions |
| `raw HEX` | Sends exact bytes, to test that the lamp refuses bad ones |

- It is written in JavaScript for Node and uses the compiler in `playground/lamp.js`, so there is no second compiler. The firmware's C code only runs bytes; it can't turn text into bytes.
- It uses the computer's own Bluetooth service (BlueZ), without npm packages.
- To the lamp it is a phone like any other: it must pair, and it takes the only place while connected. Each command connects, does its work and disconnects.

## How we check it

- The checker, the machine and the player are plain C without Zephyr, so they compile and run on the computer. The tests run the same programs through C and `lamp.js` and compare bytes accepted, steps and colours.
- The button table is tested the same way, row by row.
- On the real board, through the command-line tool: a program of about 500 bytes, longer than one Bluetooth packet, arrives whole and survives a power cut. (The Bluetooth simulator is not installed on this computer.)
- On the real board, with the command-line tool and once more with a phone: pair in learning mode, get refused outside it, pair again after "forget" on the phone, erase all phones and see the old one refused, stay paired after a power cut, and pair a second phone.
- `make build` still confirms that both DC/DC converters are off. With them on, the dev board gets very hot.

## Left to the builder

File layout, names in the code, exact brightness and speed of the breathing and pulses, and how the C and JS results are compared.

Documents to update with the code: `CLAUDE.md` (button table and "How the app talks to the lamp"), `firmware/README.md` (button and phone sections; Serial Bluetooth Terminal no longer works, use nRF Connect) and `playground/README.md`.
