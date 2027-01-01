# Playground

Try lamp programs in the browser: open `index.html`. Nothing to install. Tests: `node --test`.

The lamp runs these same bytes. This file describes the format, and `lamp.js` is the reference: the tests in `firmware/test/` compare the lamp's C code with it. To send a program to a real lamp from Linux, see [`cli/`](../cli/README.md).

| File | What is in it |
|---|---|
| `lamp.js` | Text to bytes (the phone's job, to be moved to Kotlin) and bytes to light (the lamp's job, in C in `firmware/source/src/`) |
| `examples.js` | Example programs |
| `index.html` | The page |

## One idea behind both kinds of program

A program produces **steps**: fade to a colour, hold it, ask for the next step. Simple programs read the next step from a list. Formulas calculate it. The player is the same for both.

## Bytes

The first byte says which kind follows. Numbers are little-endian. At most 512 bytes.

**1: colour steps**, at most 32. `01`, repeats (2 bytes, 0 = forever), then 9 bytes for each step:
red, green, blue, fade in ms (3 bytes), hold in ms (3 bytes).
Here the fade leads *to* the colour, while people write the fade that comes *after* it. The compiler moves it over.

**2: formula.** `02`, then instructions for a stack machine:

| Code | Name | Stack before → after |
|---|---|---|
| `01` n | U8 | → n (0 to 255) |
| `02` 4 bytes | F32 | → number |
| `03` i | LOAD | → variable i (0 to 3) |
| `04` i | STORE | a → |
| `05` | TIME | → seconds since the start |
| `10` to `15` | ADD SUB MUL DIV MOD POW | a b → result |
| `16` | NEG | a → -a |
| `20` to `25` | LT LE GT GE EQ NE | a b → 1 or 0 |
| `26` `27` | AND OR | a b → 1 or 0 |
| `28` | NOT | a → 1 or 0 |
| `29` | IF | test yes no → yes or no |
| `30` to `35` | SIN COS EXP SQRT ABS FLOOR | a → result |
| `36` `37` | MIN MAX | a b → result |
| `38` | RANDOM | from to → number between them |
| `40` | HSV | hue saturation brightness → |
| `41` | RGB | red green blue → |
| `42` | FADE | seconds → |
| `43` | HOLD | seconds → |

## Rules

- All numbers are 32-bit floats. The stack holds 16 values, and a program can have 4 variables, with any names.
- Variables are 0 at the start. For another first value, use `t`, which is 0 only in the first step: `v = if(t == 0, 1, v*0.99)`.
- The whole formula runs once per step. Variables keep their values, the outputs don't: fade and hold go back to 0.
- There are no jumps, so every program ends. `if` calculates both answers and keeps one.
- For the same reason, one check when the program arrives (`check()`) proves that the stack stays within bounds. The machine itself then needs no checks.
- Dividing by 0 gives 0. A result that is not a number, or is infinite, is stored in a variable as 0.
- `%` never gives a negative result for a positive divisor, so `-10 % 360` is 350.
- Times are rounded to whole milliseconds, and in both kinds of program a step lasts at least 0.02 s. Longer steps wake the chip less often.
