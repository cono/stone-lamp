# Lamp test on the breadboard, nRF52840

What it tries: the agreed LED, the button, a colour program sent from the phone and kept without power, and switching the lamp on from the phone while it sleeps.

**State:** the program builds, and its logic and Bluetooth were tried in a simulator. It has not run on a real board yet.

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

1. Plug the board into the computer. Press the tiny RST button twice, quickly. A USB drive should appear.
2. Open `INFO_UF2.TXT` on that drive and find the SoftDevice line.
   - `S140 7.x`: copy `stone-lamp-for-S140-7.uf2` onto the drive.
   - `S140 6.x`: copy `stone-lamp-for-S140-6.uf2`.
   - Anything else, or no drive: stop and send me what you see.
3. The drive disappears by itself. That is normal: the lamp program has started.

Took the wrong file? Press RST twice again and copy the other one.

## 3. Wire it

Unplug USB first, then follow the picture.

![Wiring](wiring.png)

Use **3V3**, never 5V, for the LED. A pin of this chip may only see 3.6 V at most.

Plug in USB. The LED shows red, green, blue for half a second each, then goes dark. That is right: the lamp is now off and waiting. If the colours come in another order, swap the wires in column j.

## 4. Button

| Lamp is | Short press | Long press (0.8 s) |
|---|---|---|
| Off | Plays the saved program | Witch mode |
| Playing | Off | Witch mode |
| Witch mode | Back to the program | Nothing |

There is no hand sensor yet, so Witch mode shows a fast rainbow instead.

Without a button: put one wire in j3 and one in a5, and touch their free ends together.

## 5. Phone (Android)

1. Install **Serial Bluetooth Terminal** by Kai Morich from the Play Store.
2. In the app: menu, Devices, Bluetooth LE, Scan. Tap **Stone Lamp**. You do not pair it in Android's own Bluetooth settings.
3. Type a line and send it:

| You send | The lamp |
|---|---|
| `play blue 3, red 2, yellow 5` | Plays and saves this program, forever |
| `play blue 3 fade 2, red 2 fade 0` | Fade = seconds of gradual change to the next colour. Without it, 1 second |
| `play red 1, white 1 x10` | Plays it 10 times, then switches off |
| `on`, `off`, `witch`, `status` | Does what it says |

Colours: red, orange, yellow, green, cyan, blue, purple, pink, white, black, or any colour as `#ff8000`. At most 32 steps.

Anyone nearby can connect: this test has no password. The real lamp needs one decided.

## 6. What to try

1. LED: do the colours and the fade look right in the stone?
2. Send a program. Unplug USB, plug it in again, press the button. The same program should play.
3. Send `off`, close the app, wait a minute. Open it, connect, send `on`. How many seconds did it take?
4. Walk away with the phone. Where does it stop connecting?

## Why it works this way

- **Sleep:** when the lamp is off, the chip sleeps and wakes about once a second to say "I'm here" for a moment. Your phone needs to catch one of those, so connecting can take a second or two.
- **Do not measure battery life with this board.** It has its own voltage regulator, memory chip and charger that the lamp will not have, and some of its power saving is switched off here because I can't confirm which parts it has.
- **Two files:** boards like this are sold with one of two versions of Nordic's radio software. Our program must start right behind it, and the two versions differ in size.
- **LED on when the pin is low:** the long leg sits on 3V3, and current flows when the pin pulls the other end down. In the real lamp transistors do this, and there high means on.

## For building it yourself (optional)

Source is in `source/`. It uses Zephyr 4.5.1, Nordic's counterpart to ESP-IDF. Pins and polarity are in `source/boards/xiao_ble.overlay`.

    west build -b xiao_ble source
    west build -b xiao_ble source -- -DEXTRA_DTC_OVERLAY_FILE=s140v6.overlay
