# Lamp test on the breadboard, nRF52840

What it tries: the agreed LED, the button, light programs sent over Bluetooth and kept without power, and pairing, so that strangers can't control the lamp.

**State:** tried on the real board on 2027-01-01, with the button and with [`cli/lamp`](../cli/README.md) from a Linux computer. The phone app doesn't talk to it yet.

## You need

- The nRF52840 board and its two yellow pin strips, and a soldering iron
- The LED, resistors, breadboard and stand from the ESP32 test (rows 14 to 17 stay as they were)
- 6 jumper wires, a USB-C cable that carries data
- A push button. No button? Use a loose wire, see "Button"

## 1. Solder the pin strips

The pins must be soldered. If they only sit in the holes, contact comes and goes and the test misleads you.

1. Push both strips into the breadboard, long ends down: rows 24 to 30, one in column g, one in column c.
2. Lay the board on top, chips up, USB-C at row 30.
3. Solder all 14 pins, about 2 seconds each. Check that no two pins are joined by solder.

Do not connect a battery to the board in this test.

## 2. Put the program on the board, before wiring

1. Plug the board straight into the computer with a cable that carries data.
2. Run `make flash` in this folder. It builds the program and then waits for the board.
3. Press the tiny RST button twice, quickly. A USB drive appears and the program is copied. Don't touch the board or the cable until `make` has finished. The LED then shows red, green, blue.

If it says `NOT flashed`, try another cable and repeat. The board can always be flashed again.

This program is for boards with SoftDevice `S140 7.x`; the file `INFO_UF2.TXT` on the drive says which one yours has. For `S140 6.x` see "For building it yourself".

## 3. Wire it

Unplug USB first, then follow the picture.

![Wiring](wiring.png)

Use **3V3**, never 5V, for the LED. A pin of this chip may only see 3.6 V at most.

Plug in USB. The LED shows red, green, blue for half a second each, then goes dark. That is right: the lamp is now off and waiting. If the colours come in another order, swap the wires in column j.

## 4. Button

| Lamp is | Short press | Long press (0.8 s) |
|---|---|---|
| Off | Plays the saved program | Learning mode: slow blue breathing |
| Playing | Off | Witch mode |
| Witch mode | Off | Back to the program |
| Learning mode | Off | Forgets all phones: two red blinks, then learning starts again |

There is no hand sensor yet, so Witch mode shows a fast rainbow instead.

Without a button: put one wire in j3 and one in a5, and touch their free ends together.

## 5. Bluetooth

Only phones and computers that paired with the lamp can control it.

1. With the lamp off, hold the button until the light breathes blue. This is learning mode. It lasts 60 seconds.
2. Pair: from Linux with `cli/lamp pair`, from a phone with an app such as **nRF Connect**. Two green pulses mean that it worked.

[`cli/README.md`](../cli/README.md) lists the commands for sending programs. Serial Bluetooth Terminal, which the first test used, no longer works: the lamp now has its own Bluetooth service.

- The lamp remembers 8 phones. A ninth replaces an old one, usually the one that has gone unused the longest.
- It takes one connection at a time.
- Outside learning mode it refuses to pair, and closes a connection from a stranger after 5 seconds. The light doesn't react.
- After "forget all phones", a phone must also forget the lamp in its own Bluetooth settings before it can pair again.
- If you see a pairing that you didn't start, forget all phones and then cut the power for a moment.
- If a program can't be saved, the lamp plays it but says nothing. It is then gone after a power cut.

## 6. What to try

1. LED: do the colours and the fade look right in the stone?
2. Send a program. Unplug USB, plug it in again, press the button. The same program should play, and the computer should still be paired.
3. Walk away with the phone. Where does it stop connecting?

## Why it works this way

- **Sleep:** when the lamp is off, the chip sleeps and wakes about once a second to say "I'm here" for a moment. Your phone needs to catch one of those, so connecting can take a second or two, or longer with a weak signal.
- **Do not measure battery life with this board.** It has its own voltage regulator, memory chip and charger that the lamp will not have, and some of its power saving is switched off here because I can't confirm which parts it has.
- **S140 6.x or 7.x:** boards like this are sold with one of two versions of Nordic's radio software. Our program must start right behind it, and the two versions differ in size.
- **LED on when the pin is low:** the long leg sits on 3V3, and current flows when the pin pulls the other end down. In the real lamp transistors do this, and there high means on.

## For building it yourself (optional)

Source is in `source/`. It uses nRF Connect SDK v3.4.3, which contains Zephyr, Nordic's counterpart to ESP-IDF. Pins and polarity are in `source/boards/xiao_ble.overlay`.

    make build    # also checks that the board won't get hot
    make test     # tests the logic on this computer, needs gcc and Node

For a board with `S140 6.x`, in `make shell` (not tried with this version):

    west build -p always -d build-s140v6 -b xiao_ble source -- -DEXTRA_DTC_OVERLAY_FILE=s140v6.overlay
