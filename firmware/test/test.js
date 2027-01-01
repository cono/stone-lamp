/* The lamp's C code: programs against the playground, which is the reference, and the button,
 * modes and light signals against their tables. Run with `make test`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { compileFormula, compileSteps, check, Machine, Player, OPS } = require('../../playground/lamp.js');
const EXAMPLES = require('../../playground/examples.js');

const HOST = path.join(__dirname, '..', 'build-host', 'host');
const STEPS = 500;

/* Sends many programs to one process, returns the lines it prints. */
function host(args, programs, timeout = 30000) {
  const input = programs.map((p) => Buffer.from(p).toString('hex') + '\n').join('');
  const run = spawnSync(HOST, args, { input, timeout, encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(run.error, undefined);
  assert.equal(run.stderr, ''); // the sanitizers report here
  assert.equal(run.status, 0);
  return run.stdout.split('\n').slice(0, -1);
}

/* The same numbers as in host.c. */
function randomNumbers() {
  let x = 1;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return (x >>> 8) / 16777216;
  };
}

/* What the playground does with a program: the same steps the lamp should take. */
function reference(bytes, count) {
  const source = bytes[0] === 1 ? new Player(bytes).source : new Machine(bytes, randomNumbers());
  if (bytes[0] === 1) source.played = 0; // the Player has already taken a step
  const steps = [];
  let ms = 0;
  while (steps.length < count) {
    const step = source.step(ms / 1000);
    if (!step) break;
    const fade = Math.round(step.fade * 1000), hold = Math.round(step.hold * 1000);
    steps.push({ color: step.color, fade, hold });
    ms += fade + hold;
  }
  return steps;
}

function compare(programs, count = STEPS) { // programs are [name, bytes]
  const lines = host(['steps', String(count)], programs.map(([, bytes]) => bytes));
  let at = 0;
  for (const [name, bytes] of programs) {
    reference(bytes, count).forEach((want, i) => {
      const line = lines[at++], [r, g, b, fade, hold] = line.split(' ').map(Number);
      const where = `${name}, step ${i}: lamp "${line}", playground ${JSON.stringify(want)}`;
      assert.deepEqual([fade, hold], [want.fade, want.hold], where);
      [r, g, b].forEach((x, c) => assert.ok(Math.abs(x - want.color[c]) <= 0.0001, where));
    });
    assert.equal(lines[at++], 'end', name);
  }
  assert.equal(at, lines.length);
}

/* Random bytes, half of them opcodes so that some get far into the check. */
function randomBytes() {
  const random = randomNumbers(), pick = (n) => Math.floor(random() * n);
  const codes = Object.values(OPS).map(([code]) => code);
  return Array.from({ length: 2000 }, () => {
    const kind = 1 + pick(2);
    const length = kind === 1 && pick(2) ? 3 + 9 * pick(4) : 1 + pick(12);
    return Uint8Array.from({ length }, (_, at) =>
      (at === 0 ? kind : pick(2) ? codes[pick(codes.length)] : pick(256)));
  });
}

/* Random bytes are almost never an accepted formula, so these are built to be one:
 * any instruction that fits the stack, then a colour, then the stack is emptied.
 */
function randomFormulas() {
  const random = randomNumbers(), pick = (n) => Math.floor(random() * n);
  return Array.from({ length: 2000 }, () => {
    const bytes = [2];
    let depth = 0;
    const emit = (name) => {
      const [code, pops, pushes] = OPS[name];
      bytes.push(code);
      depth += pushes - pops;
      if (name === 'U8') bytes.push(pick(256));
      if (name === 'F32') bytes.push(pick(256), pick(256), pick(256), pick(256)); // also infinite and NaN
      if (name === 'LOAD' || name === 'STORE') bytes.push(pick(4));
    };
    for (let i = pick(40); i >= 0; i--) {
      const fits = Object.keys(OPS).filter((name) => {
        const [, pops, pushes] = OPS[name];
        return pops <= depth && depth + pushes - pops <= 16;
      });
      emit(fits[pick(fits.length)]);
    }
    while (depth < 3) emit('TIME');
    emit(pick(2) ? 'HSV' : 'RGB');
    while (depth) emit('STORE');
    return Uint8Array.from(bytes);
  });
}

test('every example takes the same steps', () => {
  const programs = [];
  for (const [kind, compile] of [['steps', compileSteps], ['formula', compileFormula]]) {
    for (const [name, text] of Object.entries(EXAMPLES[kind])) programs.push([name, compile(text)]);
  }
  compare(programs);
});

test('awkward maths gives the same answers', () => {
  compare(['1/0', '1%0', 'sqrt(-1)', 'exp(1000)', '-1 % 360', '1 % -360', '5 % exp(1000)',
    'min(sqrt(-1), 1)', 'min(1, sqrt(-1))', 'max(1, sqrt(-1))', 'max(sqrt(-1), 1)',
    '(-1)^0.5', '1^sqrt(-1)', '(-1)^exp(1000)'].map((text) => [text,
    // x is the value as it is remembered, the others as it is used at once
    compileFormula(`x = ${text}\nrgb(${text}, x, x/360)\nhold(${text})`)]));
});

test('huge numbers give the same remainder and the same hue', () => {
  compare(['rgb((exp(50) % 7)/7, 0, 0)', 'hsv(exp(50), 1, 1)'].map((text) => [text, compileFormula(text)]));
});

// Dividing by -0 through a negative power gives -infinity, so the sign of a zero shows.
test('min and max order -0 before 0', () => {
  compare(['min(0, -0)', 'min(-0, 0)', 'max(0, -0)', 'max(-0, 0)'].map((text) =>
    [text, compileFormula(`rgb(${text}^(-1) < 0, ${text}^(-1) > 0, 0)`)]));
});

// Raw bytes can hold a "signaling" not-a-number, which C's powf treats differently.
test('anything to the power of 0 is 1', () => {
  const nan = [OPS.F32[0], 0x01, 0x00, 0x80, 0x7f], zero = [OPS.U8[0], 0];
  compare([['signaling NaN ^ 0',
    Uint8Array.of(2, ...nan, ...zero, OPS.POW[0], ...zero, ...zero, OPS.RGB[0])]]);
});

// The playground calculates in double and rounds to float once, and so must the lamp.
test('random numbers are the same', () => {
  compare(['x = random(0.1, 7.3); rgb(floor(x*1000000)%2, 0, 0)',
    'x = random(0-exp(88.7), exp(88.7)); rgb(x>0, x<0, x==0)'].map((text) => [text, compileFormula(text)]));
});

test('operators and functions that no example uses', () => {
  compare([['all', compileFormula(`n = n + 1
a = (n < 3) + (n <= 3)*2 + (n > 5)*4 + (n >= 5)*8 + (n == 4)*16 + (n != 4)*32
b = (n > 2 and n < 9) + (n < 2 or n > 8)*2 + (not (n % 3))*4
c = floor(n/3) + min(n, 7) + max(-n, -4) + abs(-n) + 2^(n % 5) + cos(t) + exp(-n) + sqrt(n)
rgb(a/63, b/7, c/200)
fade(n/7)
hold(-n)`)]]);
});

test('check refuses the same programs', () => {
  const formula = (filler) => [2, OPS.U8[0], 0, OPS.U8[0], 0, OPS.U8[0], 0, OPS.HSV[0], ...filler];
  const store = [OPS.U8[0], 0, OPS.STORE[0], 0];
  const programs = [
    [], [1], [2], [9], [2, 0xee], [2, OPS.ADD[0]], [2, OPS.F32[0], 0], [2, OPS.LOAD[0], 4],
    [2, OPS.STORE[0]], [2, OPS.TIME[0]], [1, 0, 0, 5], [1, 0, 0],
    formula([]),
    formula(Array(126).fill(store).flat()),                                   // 512 bytes
    formula(Array(101).fill([OPS.U8[0], 0, OPS.NEG[0], OPS.STORE[0], 0]).flat()), // 513 bytes
    [1, 0, 0, ...Array(32 * 9).fill(1)], [1, 0, 0, ...Array(33 * 9).fill(1)],
    [...formula([]), ...Array(16).fill([OPS.TIME[0]]).flat(), ...Array(16).fill([OPS.STORE[0], 0]).flat()],
    [...formula([]), ...Array(17).fill([OPS.TIME[0]]).flat(), ...Array(17).fill([OPS.STORE[0], 0]).flat()],
  ].map((p) => Uint8Array.from(p));
  assert.equal(programs[13].length, 512);
  assert.equal(programs[14].length, 513);

  programs.push(...randomBytes());

  const want = programs.map((p) => (check(p) ? 'bad' : 'ok'));
  assert.ok(want.filter((x) => x === 'ok').length > 50);
  const got = host(['check'], programs);
  assert.equal(got.length, want.length);
  programs.forEach((p, i) => assert.equal(got[i], want[i], `program ${i}: ${Buffer.from(p).toString('hex')}`));
});

test('random programs that are accepted take the same steps', () => {
  const formulas = randomFormulas();
  assert.ok(formulas.every((p) => !check(p)));
  const programs = [...randomBytes().filter((p) => !check(p)), ...formulas];
  compare(programs.map((p) => [Buffer.from(p).toString('hex'), p]), 8);
});

test('steps of no length still take time', () => {
  const zero = Uint8Array.of(1, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0);
  const lines = host(['steps', String(STEPS)], [zero], 5000); // room for a busy computer
  assert.deepEqual(lines, [...Array(STEPS).fill('1.000000 0.000000 0.000000 0 20'), 'end']);
});

/* Calls the lamp's player `count` times, `every` ms apart. Lines are "r g b next_ms", with "end"
 * in front when the program has ended. A next_ms of 0 means the player did not set it.
 */
function play(programs, every, count, start = 0) {
  const lines = host(['play', String(every), String(count), String(start)], programs);
  assert.equal(lines.length, programs.length * count);
  return programs.map((_, i) => lines.slice(i * count, (i + 1) * count));
}

const ENDED = 'end 0.000000 0.000000 0.000000 0';

test('every example shows the same colours', () => {
  const programs = [];
  for (const [kind, compile] of [['steps', compileSteps], ['formula', compileFormula]]) {
    for (const [name, text] of Object.entries(EXAMPLES[kind])) programs.push([name, compile(text)]);
  }
  const every = 20, count = 60000 / every + 1;
  const got = play(programs.map(([, bytes]) => bytes), every, count);
  programs.forEach(([name, bytes], p) => {
    const player = new Player(bytes, randomNumbers());
    got[p].forEach((line, i) => {
      // The playground adds up seconds, so a step can end a hair late there: ask 1 ns later.
      const want = player.colorAt(i * every / 1000 + 1e-9);
      const where = `${name}, at ${i * every} ms: lamp "${line}", playground ${JSON.stringify(want)}`;
      if (!want) return assert.equal(line, ENDED, where);
      line.split(' ').slice(0, 3).forEach((x, c) =>
        assert.ok(Math.abs(Number(x) - want[c]) <= 0.0001, where));
    });
  });
});

test('the player says when to call it again', () => {
  // red for 1 s, 2 s of fade and 1 s of blue, then both again without fades before red
  const program = compileSteps('red 1 fade 2, blue 1 fade 0 x2');
  const [seconds] = play([program], 1000, 11);
  assert.equal(seconds[0], '1.000000 0.000000 0.000000 1000'); // the rest of the hold
  assert.equal(seconds[1], '1.000000 0.000000 0.000000 20');   // a fade starts
  assert.equal(seconds[2], '0.500000 0.000000 0.500000 20');
  assert.equal(seconds[3], '0.000000 0.000000 1.000000 1000');
  assert.notEqual(seconds[7].split(' ')[0], 'end');
  assert.deepEqual(seconds.slice(8), Array(3).fill(ENDED));    // and it stays ended
  const [, late] = play([program], 2990, 2)[0];
  assert.equal(late.split(' ')[3], '10'); // only 10 ms of the fade are left
});

// After a month the time in the formula moves in steps of a quarter of a second.
test('a program still plays after a month', () => {
  const names = ['Breathing', 'Drifting sea'], month = 30 * 24 * 3600 * 1000;
  const got = play(names.map((name) => compileFormula(EXAMPLES.formula[name])), 7, 1000, month);
  got.forEach((lines, p) => {
    for (const line of lines) {
      const values = line.split(' ').map(Number), where = `${names[p]}: "${line}"`;
      assert.equal(values.length, 4, where);
      assert.ok(values.slice(0, 3).every((x) => x >= 0 && x <= 1), where);
      assert.ok(values[3] >= 1 && values[3] <= 20, where);
    }
    assert.ok(new Set(lines.map((l) => l.slice(0, l.lastIndexOf(' ')))).size > 10, `${names[p]} stands still`);
  });
});

// In the order of the enums in modes.h and effects.h. The first three modes are the State byte.
const MODES = ['OFF', 'PROGRAM', 'WITCH', 'LEARN'];
const EVENTS = ['SHORT', 'LONG', 'PAIRED', 'LEARN_TIMEOUT', 'PROGRAM_ENDED', 'NEW_PROGRAM'];
const ACTIONS = ['NONE', 'FORGET_PHONES', 'SHOW_PAIRED'];
const EFFECTS = ['WITCH', 'LEARN', 'FORGOTTEN', 'PAIRED'];

test('the button, the phone and the lamp change the mode by the table', () => {
  const table = { // one column for each of EVENTS, "mode+action"
    OFF: ['PROGRAM', 'LEARN', 'OFF', 'OFF', 'OFF', 'PROGRAM'],
    PROGRAM: ['OFF', 'WITCH', 'PROGRAM', 'PROGRAM', 'OFF', 'PROGRAM'],
    WITCH: ['OFF', 'PROGRAM', 'WITCH', 'WITCH', 'WITCH', 'PROGRAM'],
    LEARN: ['OFF', 'LEARN+FORGET_PHONES', 'OFF+SHOW_PAIRED', 'OFF', 'LEARN', 'LEARN'],
  };
  const pairs = MODES.flatMap((mode, m) => EVENTS.map((event, e) => [m, e]));
  const lines = host(['mode'], pairs);
  assert.equal(lines.length, pairs.length);
  pairs.forEach(([m, e], i) => {
    const [mode, action = 'NONE'] = table[MODES[m]][e].split('+');
    assert.equal(lines[i], `${MODES.indexOf(mode)} ${ACTIONS.indexOf(action)}`, `${MODES[m]}, ${EVENTS[e]}`);
  });
});

test('a 5 s press is one long press and no short one', () => {
  assert.deepEqual(host(['button', '5000'], [[]]), ['long 800']);
});

/* Asks for a light signal `count` times, `every` ms apart. */
function signal(name, every, count, start = 0) {
  const lines = host(['effect', String(every), String(count), String(start)], [[EFFECTS.indexOf(name)]]);
  assert.equal(lines.length, count);
  return lines.map((line) => {
    if (line === ENDED) return null;
    const [r, g, b, next] = line.split(' ').map(Number);
    return { color: [r, g, b], next };
  });
}

function near(got, want, where) {
  got.forEach((x, c) => assert.ok(Math.abs(x - want[c]) <= 0.0001, `${where}: ${got} instead of ${want}`));
}

const LONG_RUN = 5184000000; // 60 days, more than 32 bits hold, and a whole number of 4 s

test('witch mode is the rainbow, one turn in 4 s', () => {
  signal('WITCH', 1000, 5).forEach((s, i) => // red, then a quarter turn at a time
    near(s.color, [[1, 0, 0], [0.5, 1, 0], [0, 1, 1], [0.5, 0, 1], [1, 0, 0]][i], `at ${i} s`));
  // Red, yellow, green, cyan, blue, purple: in each sixth of a turn one channel goes up or down.
  signal('WITCH', 1, 4000).forEach((s, ms) => {
    const at = ms * 6 / 4000, up = at % 1, down = 1 - up;
    near(s.color, [[1, up, 0], [down, 1, 0], [0, 1, up], [0, down, 1], [up, 0, 1], [1, 0, down]][Math.floor(at)],
      `at ${ms} ms`);
    assert.ok(s.next >= 1 && s.next <= 20);
  });
});

test('learning mode breathes blue and never ends', () => {
  const breath = signal('LEARN', 20, 401); // two breaths
  breath.forEach((s, i) => {
    assert.deepEqual(s.color.slice(0, 2), [0, 0]);
    assert.ok(s.color[2] >= 0.0499 && s.color[2] <= 0.3501, `${s.color[2]} at ${i * 20} ms`);
    assert.ok(s.next >= 1 && s.next <= 20);
  });
  [[0, 0.05], [1000, 0.2], [2000, 0.35], [3000, 0.2], [4000, 0.05], [6000, 0.35]].forEach(([ms, blue]) =>
    near(breath[ms / 20].color, [0, 0, blue], `at ${ms} ms`));
});

test('witch mode and learning mode are as smooth after two months', () => {
  for (const name of ['WITCH', 'LEARN']) {
    assert.deepEqual(signal(name, 7, 600, LONG_RUN + 1001), signal(name, 7, 600, 1001), name);
  }
});

test('forgotten phones are two red blinks', () => {
  signal('FORGOTTEN', 1, 1000).forEach((s, ms) => {
    if (ms >= 800) return assert.equal(s, null, `at ${ms} ms`);
    near(s.color, [Math.floor(ms / 200) % 2 ? 0 : 0.6, 0, 0], `at ${ms} ms`);
    assert.equal(s.next, 200 - ms % 200, `at ${ms} ms`); // the next change
  });
});

test('a new phone is two green swells', () => {
  const swells = signal('PAIRED', 1, 1300);
  swells.forEach((s, ms) => {
    if (ms >= 1200) return assert.equal(s, null, `at ${ms} ms`);
    assert.deepEqual([s.color[0], s.color[2]], [0, 0]);
    assert.ok(s.color[1] >= 0 && s.color[1] <= 0.4001, `${s.color[1]} at ${ms} ms`);
    assert.ok(s.next >= 1 && s.next <= 20);
  });
  [[0, 0], [150, 0.2], [300, 0.4], [450, 0.2], [600, 0], [900, 0.4], [1199, 0]].forEach(([ms, green]) =>
    near(swells[ms].color, [0, green, 0], `at ${ms} ms`));
});

test('a one-time signal stays ended', () => {
  for (const name of ['FORGOTTEN', 'PAIRED']) assert.deepEqual(signal(name, 1000, 3, LONG_RUN), [null, null, null]);
});
