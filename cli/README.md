# Lamp command-line tool

Plays the phone's part from a Linux computer, to try the lamp without the app. It needs Node and BlueZ (the Linux Bluetooth service), and no npm packages. Run it from the top folder of the repository.

## First steps

1. The Bluetooth service must be running: `sudo systemctl start bluetooth`.
2. Put the lamp in learning mode: switch it off, then hold its button for about a second, until it breathes blue.
3. Within a minute, run `cli/lamp pair`.
4. Try `cli/lamp on`.

A connection can take half a minute when the signal is weak. The lamp takes one connection at a time, so close any phone app first.

## Commands

| Example | What it does |
|---|---|
| `cli/lamp pair` | Pairs with a lamp in learning mode |
| `cli/lamp forget` | Removes the lamp from this computer. The lamp does not need to be near |
| `cli/lamp on` | Plays the program |
| `cli/lamp off` | Switches the light off |
| `cli/lamp witch` | Starts Witch mode |
| `cli/lamp status` | Prints `off`, `program` or `witch` |
| `cli/lamp watch` | Prints the state, then each change, until Ctrl+C |
| `cli/lamp steps 'blue 3, red 2'` | Sends colour steps |
| `cli/lamp formula cli/examples/formula/rainbow.txt` | Sends a formula from a file |
| `cli/lamp read` | Lists the instructions of the program in the lamp |
| `cli/lamp raw 02ee` | Sends exact bytes, to see that the lamp refuses bad ones |

Steps and formulas are written as in [`playground/`](../playground/README.md).

[`examples/`](examples) has programs to start from: `formula/` and `steps/`. The `steps` command takes text, not a file, so let the shell read it:

```
cli/lamp steps "$(cat cli/examples/steps/sunset.txt)"
```

## If something goes wrong

| You see | Do this |
|---|---|
| `The Bluetooth service is not running` | `sudo systemctl start bluetooth` |
| `Bluetooth is switched off` | `bluetoothctl power on` |
| `Can't find "Stone Lamp"` or `Can't connect to the lamp` | Check that it has power, is close, and no phone is connected to it. Then try again |
| `The lamp did not accept the pairing` | The lamp was not in learning mode. See step 2 above |
| `Not paired` or `The lamp does not trust this computer yet` | `cli/lamp forget`, then pair again |
| A paired computer can no longer connect | The lamp may have forgotten it. `cli/lamp forget`, then pair again |
| `The lamp has no lamp service` | The lamp has old firmware: run `make flash` in `firmware/` |

Tests, which need no lamp: `node --test cli/test.js`.
