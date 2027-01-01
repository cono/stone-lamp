/* The lamp's C code against the playground, which is the reference. Run with `make test`. */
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
function reference(bytes) {
  const source = bytes[0] === 1 ? new Player(bytes).source : new Machine(bytes, randomNumbers());
  if (bytes[0] === 1) source.played = 0; // the Player has already taken a step
  const steps = [];
  let ms = 0;
  while (steps.length < STEPS) {
    const step = source.step(ms / 1000);
    if (!step) break;
    const fade = Math.round(step.fade * 1000), hold = Math.round(step.hold * 1000);
    steps.push({ color: step.color, fade, hold });
    ms += fade + hold;
  }
  return steps;
}

function compare(programs) { // [name, bytes]
  const lines = host(['steps', String(STEPS)], programs.map(([, bytes]) => bytes));
  let at = 0;
  for (const [name, bytes] of programs) {
    reference(bytes).forEach((want, i) => {
      const line = lines[at++], [r, g, b, fade, hold] = line.split(' ').map(Number);
      const where = `${name}, step ${i}: lamp "${line}", playground ${JSON.stringify(want)}`;
      assert.deepEqual([fade, hold], [want.fade, want.hold], where);
      [r, g, b].forEach((x, c) => assert.ok(Math.abs(x - want.color[c]) <= 0.0001, where));
    });
    assert.equal(lines[at++], 'end', name);
  }
  assert.equal(at, lines.length);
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

  // Random bytes, half of them opcodes so that some get far into the check.
  const random = randomNumbers(), pick = (n) => Math.floor(random() * n);
  const codes = Object.values(OPS).map(([code]) => code);
  for (let i = 0; i < 2000; i++) {
    const kind = 1 + pick(2);
    const length = kind === 1 && pick(2) ? 3 + 9 * pick(4) : 1 + pick(12);
    programs.push(Uint8Array.from({ length }, (_, at) =>
      (at === 0 ? kind : pick(2) ? codes[pick(codes.length)] : pick(256))));
  }

  const want = programs.map((p) => (check(p) ? 'bad' : 'ok'));
  assert.ok(want.filter((x) => x === 'ok').length > 50);
  const got = host(['check'], programs);
  assert.equal(got.length, want.length);
  programs.forEach((p, i) => assert.equal(got[i], want[i], `program ${i}: ${Buffer.from(p).toString('hex')}`));
});

test('steps of no length still take time', () => {
  const zero = Uint8Array.of(1, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0);
  const lines = host(['steps', String(STEPS)], [zero], 1000);
  assert.deepEqual(lines, [...Array(STEPS).fill('1.000000 0.000000 0.000000 0 20'), 'end']);
});
