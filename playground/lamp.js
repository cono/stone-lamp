/* Lamp programs: text -> bytes (done on the phone) and bytes -> light (done on the lamp).
 * No page code in here, so the compiler can move to Kotlin and the Machine to C.
 * The byte format is described in README.md.
 */
(function (root) {
'use strict';

const KIND_STEPS = 1, KIND_FORMULA = 2;
const MAX_BYTES = 512, MAX_STACK = 16, MAX_VARS = 4, MAX_STEPS = 32;
const MAX_SECONDS = 3600, MIN_STEP_MS = 20;

/* name: [opcode, values taken from the stack, values put back] */
const OPS = {
  U8: [0x01, 0, 1], F32: [0x02, 0, 1], LOAD: [0x03, 0, 1], STORE: [0x04, 1, 0], TIME: [0x05, 0, 1],
  ADD: [0x10, 2, 1], SUB: [0x11, 2, 1], MUL: [0x12, 2, 1], DIV: [0x13, 2, 1],
  MOD: [0x14, 2, 1], POW: [0x15, 2, 1], NEG: [0x16, 1, 1],
  LT: [0x20, 2, 1], LE: [0x21, 2, 1], GT: [0x22, 2, 1], GE: [0x23, 2, 1],
  EQ: [0x24, 2, 1], NE: [0x25, 2, 1], AND: [0x26, 2, 1], OR: [0x27, 2, 1],
  NOT: [0x28, 1, 1], IF: [0x29, 3, 1],
  SIN: [0x30, 1, 1], COS: [0x31, 1, 1], EXP: [0x32, 1, 1], SQRT: [0x33, 1, 1],
  ABS: [0x34, 1, 1], FLOOR: [0x35, 1, 1], MIN: [0x36, 2, 1], MAX: [0x37, 2, 1],
  RANDOM: [0x38, 2, 1],
  HSV: [0x40, 3, 0], RGB: [0x41, 3, 0], FADE: [0x42, 1, 0], HOLD: [0x43, 1, 0],
};
const BY_CODE = new Map(Object.entries(OPS).map(([name, [code, pops, pushes]]) =>
  [code, { name, pops, pushes, extra: { U8: 1, F32: 4, LOAD: 1, STORE: 1 }[name] || 0 }]));

const FUNCTIONS = ['sin', 'cos', 'exp', 'sqrt', 'abs', 'floor', 'min', 'max', 'random', 'if'];
const OUTPUTS = ['hsv', 'rgb', 'fade', 'hold'];
const CONSTANTS = { pi: Math.PI, tau: 2 * Math.PI };

/* Operators from loosest to tightest. */
const LEVELS = [
  { or: 'OR' },
  { and: 'AND' },
  { '<': 'LT', '<=': 'LE', '>': 'GT', '>=': 'GE', '==': 'EQ', '!=': 'NE' },
  { '+': 'ADD', '-': 'SUB' },
  { '*': 'MUL', '/': 'DIV', '%': 'MOD' },
];

class LampError extends Error {}

/* ---------- Formula: infix text -> postfix bytes ---------- */

function tokenize(text) {
  const tokens = [];
  const pattern = /([ \t\r]+|#[^\n]*)|(\n|;)|(\d+\.?\d*|\.\d+)|([a-z_]\w*)|(<=|>=|==|!=|[-+*\/%^<>=(),])/iy;
  let line = 1;
  while (pattern.lastIndex < text.length) {
    const at = pattern.lastIndex, m = pattern.exec(text);
    if (!m) throw new LampError(`Line ${line}: I don't understand "${text[at]}"`);
    if (m[2]) tokens.push({ type: 'end', text: m[2] === ';' ? ';' : 'end of line', line });
    else if (m[3]) tokens.push({ type: 'number', text: m[3], line });
    else if (m[4]) tokens.push({ type: 'name', text: m[4].toLowerCase(), line });
    else if (m[5]) tokens.push({ type: 'sign', text: m[5], line });
    if (m[2] === '\n') line++;
  }
  tokens.push({ type: 'end', text: 'end of line', line });
  return tokens;
}

function compileFormula(text) {
  const tokens = tokenize(text), bytes = [KIND_FORMULA];
  const vars = new Map(), assigned = new Set(), reads = [];
  let pos = 0, hasColor = false;

  const fail = (message, token = tokens[pos]) => {
    throw new LampError(`Line ${token.line}: ${message}`);
  };
  const emit = (name, ...extra) => bytes.push(OPS[name][0], ...extra);
  const isNext = (s) => tokens[pos].type !== 'end' && tokens[pos].text === s;
  const accept = (s) => isNext(s) && !!++pos;
  const expect = (s) => { if (!accept(s)) fail(`expected "${s}" but found "${tokens[pos].text}"`); };
  const slot = (name, token) => {
    if (!vars.has(name)) {
      if (vars.size === MAX_VARS) fail(`too many variables, ${MAX_VARS} is the most`, token);
      vars.set(name, vars.size);
    }
    return vars.get(name);
  };

  function number(value) {
    if (Number.isInteger(value) && value <= 255) return emit('U8', value);
    if (!Number.isFinite(Math.fround(value))) fail('that number is too big');
    emit('F32', ...new Uint8Array(new Float32Array([value]).buffer)); // little-endian
  }

  /* Arguments leave their values on the stack, then the operation follows: that is postfix. */
  function call(token) {
    const op = token.text.toUpperCase(), wanted = OPS[op][1];
    let count = 0;
    expect('(');
    if (!isNext(')')) do { binary(0); count++; } while (accept(','));
    expect(')');
    if (count !== wanted) fail(`${token.text} needs ${wanted} value${wanted > 1 ? 's' : ''}, not ${count}`, token);
    emit(op);
  }

  function primary() {
    const token = tokens[pos];
    if (accept('(')) { binary(0); expect(')'); return; }
    if (token.type === 'number') { pos++; return number(Number(token.text)); }
    if (token.type !== 'name') fail(`expected a value but found "${token.text}"`);
    pos++;
    if (FUNCTIONS.includes(token.text)) return call(token);
    if (OUTPUTS.includes(token.text)) fail(`${token.text}(...) must stand on its own line`, token);
    if (token.text === 't') return emit('TIME');
    if (token.text in CONSTANTS) return number(CONSTANTS[token.text]);
    reads.push(token);
    emit('LOAD', slot(token.text, token));
  }

  function unary() {
    if (accept('-')) { unary(); emit('NEG'); return; }
    if (accept('not')) { unary(); emit('NOT'); return; }
    primary();
    if (accept('^')) { unary(); emit('POW'); }
  }

  function binary(level) {
    if (level === LEVELS.length) return unary();
    binary(level + 1);
    while (tokens[pos].type !== 'end' && Object.hasOwn(LEVELS[level], tokens[pos].text)) {
      const op = LEVELS[level][tokens[pos++].text];
      binary(level + 1);
      emit(op);
    }
  }

  while (pos < tokens.length) {
    const token = tokens[pos++];
    if (token.type === 'end') continue;
    if (token.type !== 'name') fail(`a line can't start with "${token.text}"`, token);
    if (OUTPUTS.includes(token.text)) {
      call(token);
      hasColor ||= token.text === 'hsv' || token.text === 'rgb';
    } else {
      if (token.text === 't' || token.text in CONSTANTS || FUNCTIONS.includes(token.text) ||
          ['and', 'or', 'not'].includes(token.text)) {
        fail(`"${token.text}" is a reserved name`, token);
      }
      expect('=');
      binary(0);
      assigned.add(token.text);
      emit('STORE', slot(token.text, token));
    }
    if (tokens[pos].type !== 'end') fail(`unexpected "${tokens[pos].text}"`);
  }
  for (const token of reads) {
    if (!assigned.has(token.text)) fail(`"${token.text}" never gets a value`, token);
  }
  if (!hasColor) throw new LampError('Set a colour with hsv(hue, saturation, brightness) or rgb(r, g, b)');
  return finish(bytes);
}

/* ---------- Simple steps: "blue 3 fade 2, #ff8000 5 x10" -> bytes ---------- */

const COLORS = {
  red: 0xff0000, orange: 0xff6e00, yellow: 0xffbe00, green: 0x00ff00, cyan: 0x00ffff,
  blue: 0x0000ff, purple: 0xa000ff, pink: 0xff3c8c, white: 0xffffff, black: 0x000000,
};

function compileSteps(text) {
  let body = text.trim().toLowerCase(), repeats = 0;
  const last = body.match(/[\s,;]x(\d+)$/);
  if (last) {
    repeats = Number(last[1]);
    if (repeats < 1 || repeats > 65535) throw new LampError('Repeats go from x1 to x65535');
    body = body.slice(0, last.index);
  }
  const parts = body.split(/,|;|\n|->/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new LampError('Write at least one colour, like: blue 3');
  if (parts.length > MAX_STEPS) throw new LampError(`Too many steps, ${MAX_STEPS} is the most`);

  const steps = parts.map((part) => {
    const m = part.match(/^(\S+)\s+(\d+\.?\d*|\.\d+)s?(?:\s+fade\s+(\d+\.?\d*|\.\d+)s?)?$/);
    if (!m) throw new LampError(`"${part}": write a colour and seconds, like: blue 3 fade 1`);
    const color = /^#[0-9a-f]{6}$/.test(m[1]) ? parseInt(m[1].slice(1), 16)
      : Object.hasOwn(COLORS, m[1]) ? COLORS[m[1]] : null;
    if (color === null) throw new LampError(`I don't know the colour "${m[1]}"`);
    const hold = Math.round(m[2] * 1000), fade = Math.round((m[3] ?? 1) * 1000);
    if (Math.max(hold, fade) > MAX_SECONDS * 1000) throw new LampError(`${MAX_SECONDS} s is the longest time`);
    return { color, hold, fade };
  });
  if (steps.every((s) => s.hold + s.fade === 0)) throw new LampError('The program lasts 0 seconds');

  /* People write the fade that follows a colour. The lamp stores the fade that leads to it. */
  const bytes = [KIND_STEPS, repeats & 255, repeats >> 8];
  steps.forEach((s, i) => {
    const fade = steps.at(i - 1).fade;
    bytes.push(s.color >> 16, (s.color >> 8) & 255, s.color & 255);
    for (const ms of [fade, s.hold]) bytes.push(ms & 255, (ms >> 8) & 255, ms >> 16);
  });
  return finish(bytes);
}

function finish(bytes) {
  if (bytes.length > MAX_BYTES) throw new LampError(`Too long: ${bytes.length} bytes, ${MAX_BYTES} is the most`);
  const result = Uint8Array.from(bytes), problem = check(result);
  if (problem) throw new LampError(problem);
  return result;
}

/* ---------- The lamp's side ---------- */

/* Run once when a program arrives. There are no jumps, so one pass proves that
 * the stack never overflows or runs empty, and the Machine needs no checks.
 * Returns null when fine, otherwise a message.
 */
function check(bytes) {
  if (bytes.length > MAX_BYTES) return 'Program too long';
  if (bytes[0] === KIND_STEPS) {
    const size = bytes.length - 3;
    return size >= 9 && size % 9 === 0 && size / 9 <= MAX_STEPS ? null : 'Damaged steps';
  }
  if (bytes[0] !== KIND_FORMULA) return 'Unknown kind of program';
  let depth = 0, hasColor = false;
  for (let i = 1; i < bytes.length;) {
    const op = BY_CODE.get(bytes[i]);
    if (!op) return `Unknown opcode ${bytes[i]}`;
    if (i + op.extra >= bytes.length) return 'Program is cut off';
    if ((op.name === 'LOAD' || op.name === 'STORE') && bytes[i + 1] >= MAX_VARS) return 'No such variable';
    if (depth < op.pops) return 'Stack runs empty';
    depth += op.pushes - op.pops;
    if (depth > MAX_STACK) return 'Formula is nested too deeply';
    hasColor ||= op.name === 'HSV' || op.name === 'RGB';
    i += 1 + op.extra;
  }
  return depth !== 0 ? 'Values left on the stack' : hasColor ? null : 'No colour';
}

const f32 = Math.fround;
const clamp = (x, low, high) => (x > low ? (x < high ? x : high) : low); // NaN gives low
/* `a % b` is exact for any size. The sign then follows the divisor. */
function floorMod(a, b) {
  if (b === 0) return 0;
  if (!Number.isFinite(b)) return NaN;
  const rest = a % b;
  return rest && (rest < 0) !== (b < 0) ? rest + b : rest;
}

/* Every step ends up here: times in whole milliseconds, and never too short. */
function makeStep(color, fade, hold) {
  const fadeMs = Math.round(fade * 1000);
  const holdMs = Math.max(Math.round(hold * 1000), MIN_STEP_MS - fadeMs);
  return { color, fade: fadeMs / 1000, hold: holdMs / 1000 };
}

function hsv(h, s, v) {
  h = floorMod(Number.isFinite(h) ? h : 0, 360) / 60;
  s = clamp(s, 0, 1);
  v = clamp(v, 0, 1);
  const part = (n) => {
    const k = (n + h) % 6;
    return v - v * s * clamp(Math.min(k, 4 - k), 0, 1);
  };
  return [part(5), part(3), part(1)];
}

/* Runs a formula once: that gives one step, {color, fade, hold}. */
class Machine {
  constructor(bytes, random = Math.random) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset);
    this.random = random;
    this.vars = new Float32Array(MAX_VARS); // all start at 0
    this.stack = new Float32Array(MAX_STACK);
  }

  step(seconds) {
    const { bytes, view, vars, stack: s } = this;
    const out = { color: [0, 0, 0], fade: 0, hold: 0 };
    let n = 0; // values on the stack
    for (let i = 1; i < bytes.length;) {
      const op = BY_CODE.get(bytes[i++]);
      n -= op.pops;
      const a = s[n], b = s[n + 1], c = s[n + 2];
      let r;
      switch (op.name) {
        case 'U8': r = bytes[i]; break;
        case 'F32': r = view.getFloat32(i, true); break;
        case 'LOAD': r = vars[bytes[i]]; break;
        case 'STORE': vars[bytes[i]] = Number.isFinite(a) ? a : 0; break;
        case 'TIME': r = seconds; break;
        case 'ADD': r = a + b; break;
        case 'SUB': r = a - b; break;
        case 'MUL': r = a * b; break;
        case 'DIV': r = b === 0 ? 0 : a / b; break;
        case 'MOD': r = floorMod(a, b); break;
        case 'POW': r = a ** b; break;
        case 'NEG': r = -a; break;
        case 'LT': r = a < b; break;
        case 'LE': r = a <= b; break;
        case 'GT': r = a > b; break;
        case 'GE': r = a >= b; break;
        case 'EQ': r = a === b; break;
        case 'NE': r = a !== b; break;
        case 'AND': r = a !== 0 && b !== 0; break;
        case 'OR': r = a !== 0 || b !== 0; break;
        case 'NOT': r = a === 0; break;
        case 'IF': r = a !== 0 ? b : c; break;
        case 'SIN': r = Math.sin(a); break;
        case 'COS': r = Math.cos(a); break;
        case 'EXP': r = Math.exp(a); break;
        case 'SQRT': r = Math.sqrt(a); break;
        case 'ABS': r = Math.abs(a); break;
        case 'FLOOR': r = Math.floor(a); break;
        case 'MIN': r = Math.min(a, b); break;
        case 'MAX': r = Math.max(a, b); break;
        case 'RANDOM': r = a + (b - a) * this.random(); break;
        case 'HSV': out.color = hsv(a, b, c); break;
        case 'RGB': out.color = [a, b, c].map((x) => clamp(x, 0, 1)); break;
        case 'FADE': out.fade = clamp(a, 0, MAX_SECONDS); break;
        case 'HOLD': out.hold = clamp(a, 0, MAX_SECONDS); break;
      }
      if (op.pushes) s[n++] = f32(r);
      i += op.extra;
    }
    return makeStep(out.color, out.fade, out.hold);
  }
}

/* Reads the next row of a simple program. Gives the same kind of step as Machine. */
class StepList {
  constructor(bytes) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset);
    this.count = (bytes.length - 3) / 9;
    this.repeats = this.view.getUint16(1, true); // 0 = forever
    this.played = 0;
  }

  step() {
    if (this.repeats && this.played >= this.count * this.repeats) return null;
    const at = 3 + 9 * (this.played++ % this.count), byte = (i) => this.view.getUint8(at + i);
    const seconds = (i) => (byte(i) | (byte(i + 1) << 8) | (byte(i + 2) << 16)) / 1000;
    return makeStep([byte(0) / 255, byte(1) / 255, byte(2) / 255], seconds(3), seconds(6));
  }
}

/* Plays either kind: fades to the step's colour, stays there, asks for the next step. */
class Player {
  constructor(bytes, random) {
    const problem = check(bytes);
    if (problem) throw new LampError(problem);
    this.source = bytes[0] === KIND_STEPS ? new StepList(bytes) : new Machine(bytes, random);
    this.from = [0, 0, 0];
    this.start = 0;
    this.now = this.source.step(0);
  }

  /* The colour `seconds` after the start, or null when the program has ended.
   * Time may only move forward.
   */
  colorAt(seconds) {
    while (this.now && seconds >= this.start + this.now.fade + this.now.hold) {
      this.start += this.now.fade + this.now.hold;
      this.from = this.now.color;
      this.now = this.source.step(this.start);
    }
    if (!this.now) return null;
    const { color, fade } = this.now, part = fade ? Math.min((seconds - this.start) / fade, 1) : 1;
    return color.map((to, i) => this.from[i] + (to - this.from[i]) * part);
  }
}

/* One line of text per instruction, to look at. */
function listing(bytes) {
  const hex = (a) => Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(' ');
  const rows = [], view = new DataView(bytes.buffer, bytes.byteOffset);
  if (bytes[0] === KIND_STEPS) {
    rows.push([hex(bytes.slice(0, 3)), 'steps, repeats ' + (view.getUint16(1, true) || 'forever')]);
    const list = new StepList(bytes);
    for (let i = 0; i < list.count; i++) {
      const at = 3 + 9 * i;
      list.played = i;
      list.repeats = 0;
      const s = list.step();
      rows.push([hex(bytes.slice(at, at + 9)), `fade ${s.fade} s to #${hex(bytes.slice(at, at + 3)).replaceAll(' ', '')}, hold ${s.hold} s`]);
    }
    return rows;
  }
  rows.push([hex(bytes.slice(0, 1)), 'formula']);
  for (let i = 1; i < bytes.length;) {
    const op = BY_CODE.get(bytes[i]);
    const value = op.name === 'F32' ? ' ' + Number(view.getFloat32(i + 1, true).toPrecision(6))
      : op.extra ? ' ' + bytes[i + 1] : '';
    rows.push([hex(bytes.slice(i, i + 1 + op.extra)), op.name + value]);
    i += 1 + op.extra;
  }
  return rows;
}

const api = { OPS, LampError, compileFormula, compileSteps, check, Machine, Player, listing };
if (typeof module !== 'undefined') module.exports = api;
else root.Lamp = api;
})(this);
