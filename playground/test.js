const test = require('node:test');
const assert = require('node:assert/strict');
const { compileFormula, compileSteps, check, Machine, Player, OPS } = require('./lamp.js');
const EXAMPLES = require('./examples.js');

const hex = (bytes) => Buffer.from(bytes).toString('hex');

/* Runs `x = <text>` once and returns x. */
const value = (text, t = 0) => {
  const m = new Machine(compileFormula(`x = ${text}\nrgb(0,0,0)`), () => 0.5);
  m.step(t);
  return m.vars[0];
};

test('known programs give known bytes (reuse these in Kotlin and C)', () => {
  assert.equal(hex(compileFormula('hsv(30, 1, 0.5)')), '02' + '011e' + '0101' + '020000003f' + '40');
  assert.equal(hex(compileFormula('a = a + 2*t; rgb(a, 0, -1); hold(1)')),
    '02' + '0300' + '0102' + '05' + '12' + '10' + '0400' + '0300' + '0100' + '0101' + '16' + '41' + '0101' + '43');
  assert.equal(hex(compileSteps('blue 3 fade 2, #ff8000 0.5 x10')),
    '010a00' + '0000ffe80300b80b00' + 'ff8000d00700f40100');
});

test('infix is converted with the usual precedence', () => {
  for (const text of ['1+2*3', '(1+2)*3', '10-4-3', '100/5/2', '-3+5', '2*-3', '7%4+1', '1+2<4', '1.5*4-0.25']) {
    assert.equal(value(text), Number(eval(text)), text);
  }
  assert.equal(value('-2^2'), -4);
  assert.equal(value('2^3^2'), 512);
  assert.equal(value('2^-1'), 0.5);
  assert.equal(value('1 or 0 and 0'), 1);
  assert.equal(value('not 0 and 1'), 1);
});

test('functions', () => {
  assert.equal(value('min(3, 2) + max(3, 2)'), 5);
  assert.equal(value('if(t > 1, 10, 20)', 2), 10);
  assert.equal(value('if(t > 1, 10, 20)', 0), 20);
  assert.equal(value('random(2, 4)'), 3);
  assert.equal(value('floor(-1.5) + abs(-4) + sqrt(9)'), 5);
  assert.ok(Math.abs(value('sin(pi/2) + cos(0) + exp(0)') - 3) < 1e-6);
});

test('awkward maths never leaves the lamp without a number', () => {
  assert.equal(value('1/0'), 0);
  assert.equal(value('1%0'), 0);
  assert.equal(value('-1 % 360'), 359);
  assert.equal(value('sqrt(-1)'), 0);
  assert.equal(value('exp(1000)'), 0);
  const step = new Machine(compileFormula('hsv(sqrt(-1), 5, sqrt(-1)); hold(-3)')).step(0);
  assert.deepEqual(step, { color: [0, 0, 0], fade: 0, hold: 0.02 });
});

test('% is exact also for huge numbers', () => {
  assert.equal(value('exp(50) % 7'), 2);
  assert.equal(value('5 % exp(1000)'), 0); // an infinite divisor gives no number
});

test('mistakes are explained', () => {
  const says = (text, pattern) => assert.throws(() => compileFormula(text), pattern);
  says('x = 1', /Set a colour/);
  says('rgb(1, 2)', /Line 1: rgb needs 3 values, not 2/);
  says('\nrgb(1, 2, y)', /Line 2: "y" never gets a value/);
  says('t = 1', /reserved/);
  says('rgb(1, 2, 3', /expected "\)"/);
  says('x = 1 2', /unexpected "2"/);
  says('x = 1 $ 2', /don't understand "\$"/);
  says('x = hold(1)', /own line/);
  says('x = ' + '1+('.repeat(20) + '1' + ')'.repeat(20) + '\nrgb(x,x,x)', /nested too deeply/);
  says('a=1;b=1;c=1;d=1;e=1;rgb(a,b,c)', /too many variables, 4 is the most/);
  says('rgb(0,0,0)\n'.repeat(80), /Too long/);
  assert.throws(() => compileSteps('mauve 3'), /mauve/);
  assert.throws(() => compileSteps('blue 0 fade 0'), /0 seconds/);
  assert.throws(() => compileSteps('blue'), /colour and seconds/);
});

test('the lamp refuses damaged bytes', () => {
  assert.match(check(Uint8Array.of(9)), /Unknown kind/);
  assert.match(check(Uint8Array.of(2, 0xee)), /Unknown opcode/);
  assert.match(check(Uint8Array.of(2, OPS.ADD[0])), /runs empty/);
  assert.match(check(Uint8Array.of(2, OPS.F32[0], 0)), /cut off/);
  assert.match(check(Uint8Array.of(2, OPS.LOAD[0], 4)), /No such variable/);
  assert.match(check(Uint8Array.of(2, OPS.TIME[0])), /left on the stack/);
  assert.match(check(Uint8Array.of(1, 0, 0, 5)), /Damaged/);
});

test('steps fade, hold and stop after the last repeat', () => {
  const p = new Player(compileSteps('red 1 fade 2, blue 1 fade 0 x2'));
  assert.deepEqual(p.colorAt(0.5), [1, 0, 0]);       // blue's fade is 0, so red starts at once
  assert.deepEqual(p.colorAt(2), [0.5, 0, 0.5]);     // halfway from red to blue
  assert.deepEqual(p.colorAt(3.5), [0, 0, 1]);
  assert.deepEqual(p.colorAt(4.5), [1, 0, 0]);
  assert.equal(p.colorAt(8), null);                  // each round lasts 4 s
});

test('a step lasts at least 0.02 s, also in simple programs', () => {
  const p = new Player(Uint8Array.of(1,0,0, 255,0,0, 0,0,0, 0,0,0));
  assert.deepEqual(p.colorAt(1), [1, 0, 0]);
});

test('times are whole milliseconds', () => {
  const step = new Machine(compileFormula('rgb(0,0,0); fade(0.0104); hold(0.0206)')).step(0);
  assert.deepEqual([step.fade, step.hold], [0.01, 0.021]);
});

test('variables survive from one step to the next', () => {
  const p = new Player(compileFormula('n = n + 1; rgb(n/4, 0, 0); hold(1)'));
  assert.deepEqual([0, 1, 2].map((t) => p.colorAt(t)[0]), [0.25, 0.5, 0.75]);
});

test('variables start at 0, and t == 0 can give another first value', () => {
  const run = (text) => {
    const m = new Machine(compileFormula(text + '; rgb(v, v, v)'));
    return [0, 0.02, 0.04].map((t) => { m.step(t); return m.vars[0]; });
  };
  assert.deepEqual(run('v = v * 0.5'), [0, 0, 0]);
  assert.deepEqual(run('v = if(t == 0, 1, v * 0.5)'), [1, 0.5, 0.25]);
});

test('every example compiles and plays for a minute', () => {
  for (const [kind, compile] of [['steps', compileSteps], ['formula', compileFormula]]) {
    for (const [name, text] of Object.entries(EXAMPLES[kind])) {
      const p = new Player(compile(text)), seen = new Set();
      for (let t = 0; t < 60; t += 0.02) {
        const c = p.colorAt(t);
        if (!c) break;
        assert.ok(c.every((x) => x >= 0 && x <= 1), name);
        seen.add(c.join());
      }
      assert.ok(seen.size > 1, `${name} does not change`);
    }
  }
});
