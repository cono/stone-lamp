const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const {
  BluetoothError, ready, findPaths, find, connect, read, write, pair, forget, watch, valueParser,
} = require('./bluez.js');
const { parseCommand, stateName, explain, perform } = require('./lamp');
const { compileFormula, compileSteps } = require('../playground/lamp.js');

const SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

const s = (data) => ({ type: 's', data });
const o = (data) => ({ type: 'o', data });

/* The shape busctl prints for GetManagedObjects, cut down to what matters. */
const managed = (paths) => ({ type: 'a{oa{sa{sv}}}', data: [paths] });

const DEVICE = '/org/bluez/hci0/dev_00_11_22_33_44_55';
const OTHER = '/org/bluez/hci0/dev_66_77_88_99_AA_BB';
const characteristic = (uuid, service) =>
  ({ 'org.bluez.GattCharacteristic1': { UUID: s(uuid), Service: o(service) } });
const objects = managed({
  '/org/bluez/hci0': { 'org.bluez.Adapter1': { Powered: { type: 'b', data: true } } },
  [`${OTHER}/service0001`]: { 'org.bluez.GattService1': { UUID: s('0000180a-0000-1000-8000-00805f9b34fb'), Device: o(OTHER) } },
  [`${OTHER}/service0001/char0002`]: characteristic('00002a29-0000-1000-8000-00805f9b34fb', `${OTHER}/service0001`),
  [DEVICE]: { 'org.bluez.Device1': { Name: s('Stone Lamp') } },
  [`${DEVICE}/service000a`]: { 'org.bluez.GattService1': { UUID: s(SERVICE.toUpperCase()), Device: o(DEVICE) } },
  [`${DEVICE}/service000a/char000b`]: characteristic(RX.toUpperCase(), `${DEVICE}/service000a`),
  [`${DEVICE}/service000a/char000d`]: characteristic(TX, `${DEVICE}/service000a`),
});

test('findPaths gives the device and its values under lower-case UUIDs', () => {
  assert.deepEqual(findPaths(objects, SERVICE.toUpperCase()), {
    device: DEVICE,
    values: new Map([[RX, `${DEVICE}/service000a/char000b`], [TX, `${DEVICE}/service000a/char000d`]]),
  });
});

test('findPaths gives null when no device has the service', () => {
  assert.equal(findPaths(objects, '9c47de7a-3ab5-427c-80b2-ce803309c4c7'), null);
});

/* Stands in for execFileSync. `systemctl is-active` fails unless the answer is "active". */
const computer = ({ service = 'active', adapter = { Powered: { type: 'b', data: true } } } = {}) => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, options });
    if (command === 'systemctl') {
      if (service === 'active') return 'active\n';
      throw Object.assign(new Error('Command failed'), { status: 3, stdout: `${service}\n` });
    }
    return JSON.stringify(managed(adapter ? { '/org/bluez/hci0': { 'org.bluez.Adapter1': adapter } } : {}));
  };
  return { run, calls };
};

const fails = (run, message) => assert.throws(() => ready(run), (e) => e instanceof BluetoothError && message.test(e.message));

test('ready() passes when the service and the adapter are on, with time limits', () => {
  const { run, calls } = computer();
  ready(run);
  assert.deepEqual(calls.map((c) => c.command), ['systemctl', 'busctl']);
  for (const c of calls) assert.ok(c.options.timeout > 0 && c.options.timeout <= 10000);
});

test('ready() says how to start the service, and asks nothing else of it', () => {
  const { run, calls } = computer({ service: 'inactive' });
  fails(run, /sudo systemctl start bluetooth/);
  assert.deepEqual(calls.map((c) => c.command), ['systemctl']);
});

test('ready() says how to power the adapter on', () => {
  fails(computer({ adapter: { Powered: { type: 'b', data: false } } }).run, /bluetoothctl power on/);
});

test('ready() says when there is no adapter', () => {
  fails(computer({ adapter: null }).run, /no Bluetooth adapter/);
});

/* Stands in for busctl: the first `failures` tries to connect don't work. */
const radio = (failures) => {
  const methods = [];
  const run = (command, args, options) => {
    assert.ok(options.timeout > 0 && options.timeout <= 10000);
    if (args.includes('get-property')) return '{"type":"b","data":true}';
    methods.push(args.at(-1));
    if (args.at(-1) === 'Connect' && failures-- > 0) {
      throw Object.assign(new Error('Command failed'), { stderr: 'Call failed: le-connection-abort-by-local\n' });
    }
    return '';
  };
  return { run, methods };
};

test('connect() tries again when a weak signal drops the first try', async () => {
  const { run, methods } = radio(1);
  await connect(DEVICE, run);
  assert.deepEqual(methods, ['Connect', 'Disconnect', 'Connect']);
});

test('connect() gives up after three tries, and leaves nothing half open', async () => {
  const { run, methods } = radio(Infinity);
  await assert.rejects(connect(DEVICE, run), (e) => e instanceof BluetoothError &&
    /Can't connect.*powered.*le-connection-abort-by-local/.test(e.message));
  assert.deepEqual(methods, ['Connect', 'Disconnect', 'Connect', 'Disconnect', 'Connect', 'Disconnect']);
});

test('findPaths looks only at the device it is given', () => {
  assert.equal(findPaths(objects, SERVICE, OTHER), null);
  assert.equal(findPaths(objects, SERVICE, DEVICE).device, DEVICE);
});

test('ready() passes on what systemctl says when it gives no answer', () => {
  const run = () => {
    throw Object.assign(new Error('Command failed'), { stdout: '', stderr: 'Failed to connect to bus\n' });
  };
  fails(run, /systemctl.*Failed to connect to bus/);
});

test('connect() waits until the lamp has said what it offers', async () => {
  const answers = [false, false, true];
  let asked = 0;
  const run = (command, args) => {
    if (!args.includes('get-property')) return '';
    asked++;
    return JSON.stringify({ type: 'b', data: answers.shift() });
  };
  await connect(DEVICE, run);
  assert.equal(asked, 3);
});

const VALUE_PATH = `${DEVICE}/service000a/char000b`;
const recorder = (answer = '') => {
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    return answer;
  };
  return { run, calls };
};
const busctlCall = ['busctl', '--json=short', '--timeout=9', 'call', 'org.bluez'];

test('read() asks for the value and gives its bytes', () => {
  const { run, calls } = recorder('{"type":"ay","data":[[2,0,255]]}\n');
  assert.deepEqual(read(VALUE_PATH, run), Uint8Array.of(2, 0, 255));
  assert.deepEqual(calls, [[...busctlCall, VALUE_PATH, 'org.bluez.GattCharacteristic1', 'ReadValue', 'a{sv}', '0']]);
});

test('write() sends the bytes and asks for a confirmation', () => {
  const { run, calls } = recorder();
  write(VALUE_PATH, Uint8Array.of(2, 238), run);
  assert.deepEqual(calls, [[...busctlCall, VALUE_PATH, 'org.bluez.GattCharacteristic1', 'WriteValue',
    'aya{sv}', '2', '2', '238', '1', 'type', 's', 'request']]);
});

test('forget() removes that device from its adapter, and nothing else', () => {
  const { run, calls } = recorder();
  forget(DEVICE, run);
  assert.deepEqual(calls, [[...busctlCall, '/org/bluez/hci0', 'org.bluez.Adapter1', 'RemoveDevice', 'o', DEVICE]]);
});

/* Stands in for a running bluetoothctl. `answer` is what it prints after a line. */
const shell = (answer = () => null, greeting = 'Agent registered\n') => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), lines: [], killed: false,
    kill() { this.killed = true; },
  });
  child.stdin.on('data', (data) => {
    for (const line of String(data).split('\n').filter(Boolean)) {
      child.lines.push(line);
      const reply = answer(line, child);
      if (reply) child.stdout.write(reply);
    }
  });
  const spawn = (command, args) => {
    child.started = [command, ...args];
    setImmediate(() => greeting && child.stdout.write(greeting));
    return child;
  };
  return { spawn, child };
};

/* The service is on, and BlueZ knows no device. */
const quiet = computer().run;

test('find() says when bluetoothctl stops before the lamp is found', async () => {
  const { spawn, child } = shell((line, it) => { setImmediate(() => it.emit('exit', 1)); });
  await assert.rejects(find(15, { run: quiet, spawn }),
    (e) => e instanceof BluetoothError && /bluetoothctl stopped/.test(e.message));
  assert.equal(child.killed, true);
});

const ADDRESS = '00:11:22:33:44:55';

test('pair() pairs the address of the device with an agent that asks nothing', async () => {
  const { spawn, child } = shell((line) => line.startsWith('pair ') && 'Pairing successful\n');
  await pair(DEVICE, { spawn });
  assert.deepEqual(child.started, ['bluetoothctl', '--agent', 'NoInputNoOutput']);
  assert.deepEqual(child.lines, [`pair ${ADDRESS}`]);
  assert.equal(child.killed, true);
});

test('pair() tries again after a lost connection, but not after a refusal', async () => {
  const answers = ['Failed to pair: org.bluez.Error.ConnectionAttemptFailed\n',
    'Failed to pair: org.bluez.Error.AuthenticationFailed\n'];
  const { spawn, child } = shell((line) => line.startsWith('pair ') && answers.shift());
  await assert.rejects(pair(DEVICE, { spawn }), (e) => e instanceof BluetoothError &&
    /did not accept.*off.*breathes blue.*cli\/lamp pair/s.test(e.message));
  assert.equal(child.lines.length, 2);
  assert.equal(child.killed, true);
});

test('pair() tries again when the connection breaks before or during pairing', async () => {
  const answers = ['Failed to pair: org.bluez.Error.Failed\n',
    'Failed to pair: org.bluez.Error.AuthenticationCanceled\n', 'Pairing successful\n'];
  const { spawn, child } = shell((line) => line.startsWith('pair ') && answers.shift());
  await pair(DEVICE, { spawn });
  assert.equal(child.lines.length, 3);
});

test('pair() calls only AuthenticationFailed a refusal', async () => {
  for (const error of ['AuthenticationTimeout', 'AuthenticationRejected', 'InProgress']) {
    const answers = [`Failed to pair: org.bluez.Error.${error}\n`, 'Pairing successful\n'];
    const { spawn, child } = shell((line) => line.startsWith('pair ') && answers.shift());
    await pair(DEVICE, { spawn });
    assert.equal(child.lines.length, 2, error);
  }
  const { spawn, child } = shell((line) => line.startsWith('pair ') && 'Failed to pair: org.bluez.Error.AlreadyExists\n');
  await assert.rejects(pair(DEVICE, { spawn }), /already paired.*cli\/lamp forget/);
  assert.equal(child.lines.length, 1);
});

test('pair() gives up when nothing answers, and ends bluetoothctl', async () => {
  const { spawn, child } = shell();
  await assert.rejects(pair(DEVICE, { spawn, ms: 50 }), /took too long/);
  assert.deepEqual(child.lines, [`pair ${ADDRESS}`, `cancel-pairing ${ADDRESS}`]);
  assert.equal(child.killed, true);
});

/* Recorded from bluetoothctl 5.88 with the lamp, the address changed. */
const PROMPT = '\x1b[0;94m[Stone Lamp:/service000c/char000d]> \x1b[0m';
const SAMPLE_PATH = `${DEVICE}/service000c/char000d`;
const SAMPLE = `\r\x1b[K\r[\x1b[0;93mCHG\x1b[0m] Attribute ${SAMPLE_PATH} Value:\n` +
  `${PROMPT}\r\x1b[K\r  4c 61 6d 70 3a 20 6f 66 66 0a                    Lamp: off.      \n${PROMPT}`;
const LAMP_OFF = Uint8Array.from(Buffer.from('Lamp: off\n'));

test('valueParser finds the value in what bluetoothctl prints, however it is cut', () => {
  for (const size of [SAMPLE.length, 7, 1]) {
    const values = [];
    const feed = valueParser(SAMPLE_PATH, (value) => values.push(value));
    for (let i = 0; i < SAMPLE.length; i += size) feed(SAMPLE.slice(i, i + size));
    assert.deepEqual(values, [LAMP_OFF], `pieces of ${size}`);
  }
});

test('valueParser ignores other values', () => {
  const values = [];
  valueParser(`${DEVICE}/service000c/char0010`, (value) => values.push(value))(SAMPLE);
  assert.deepEqual(values, []);
});

test('valueParser joins a value that takes more than one line', () => {
  const values = [];
  const row = Array(16).fill('41').join(' ');
  valueParser(SAMPLE_PATH, (value) => values.push(value.length))(
    `[CHG] Attribute ${SAMPLE_PATH} Value:\n${PROMPT}\r  ${row}  AAAAAAAAAAAAAAAA\n` +
    `${PROMPT}\r  42 43  BC\n${PROMPT}`);
  assert.deepEqual(values, [18]);
});

/* A lamp that stays connected until told otherwise. */
const link = () => {
  const lamp = { connected: true };
  lamp.run = () => JSON.stringify({ type: 'b', data: lamp.connected });
  return lamp;
};
const notifying = (line) => line === 'gatt.notify on' && 'Notify started\n';

test('watch() gives each value, and stops notifications when told to stop', async () => {
  const { spawn, child } = shell(notifying);
  const stop = new AbortController(), values = [];
  await watch(SAMPLE_PATH, (value) => { values.push(value); stop.abort(); }, {
    spawn, run: link().run, signal: stop.signal, onStart: () => child.stdout.write(SAMPLE),
  });
  assert.deepEqual(values, [LAMP_OFF]);
  assert.deepEqual(child.lines, [`gatt.select-attribute ${SAMPLE_PATH}`, 'gatt.notify on', 'gatt.notify off']);
  assert.equal(child.killed, true);
});

test('watch() says when the lamp goes away', async () => {
  const { spawn, child } = shell(notifying);
  const lamp = link();
  await assert.rejects(watch(SAMPLE_PATH, () => {}, {
    spawn, run: lamp.run, onStart: () => { lamp.connected = false; }, pollMs: 10,
  }), (e) => e instanceof BluetoothError && /lamp went away/.test(e.message));
  assert.equal(child.killed, true);
});

test('watch() says when notifications can not be started', async () => {
  const { spawn, child } = shell((line) =>
    line === 'gatt.notify on' && 'Failed to start notify: org.bluez.Error.NotPermitted\n');
  await assert.rejects(watch(SAMPLE_PATH, () => {}, { spawn, run: link().run }),
    (e) => e instanceof BluetoothError && /NotPermitted/.test(e.message));
  assert.equal(child.killed, true);
});

const noFile = () => assert.fail('no file should be read');

test('steps and formula give the same bytes as the playground', () => {
  assert.deepEqual(parseCommand(['steps', 'blue 3'], noFile), { name: 'steps', bytes: compileSteps('blue 3') });
  const readFile = (file) => (file === 'fire.txt' ? 'hsv(t, 1, 1)\nhold(1)\n' : assert.fail(file));
  assert.deepEqual(parseCommand(['formula', 'fire.txt'], readFile),
    { name: 'formula', bytes: compileFormula('hsv(t, 1, 1)\nhold(1)\n') });
});

test('raw takes any bytes written in hex, and nothing else', () => {
  assert.deepEqual(parseCommand(['raw', '02ee'], noFile).bytes, Uint8Array.of(2, 238));
  for (const bad of [['02e'], ['zz'], [''], [], ['02', 'ee']]) {
    assert.throws(() => parseCommand(['raw', ...bad], noFile), /cli\/lamp/, String(bad));
  }
});

test('the State commands carry the State byte', () => {
  for (const [name, byte] of [['off', 0], ['on', 1], ['witch', 2]]) {
    assert.deepEqual(parseCommand([name], noFile), { name, bytes: Uint8Array.of(byte) });
  }
  for (const name of ['pair', 'forget', 'status', 'watch', 'read']) {
    assert.deepEqual(parseCommand([name], noFile), { name });
  }
});

test('State 0, 1 and 2 have names', () => {
  assert.deepEqual([0, 1, 2].map(stateName), ['off', 'program', 'witch']);
  assert.match(stateName(7), /unknown.*7/);
});

test('refusals from the lamp are said in plain words', () => {
  const said = (why) => explain(new BluetoothError(`Bluetooth problem: ${why}`));
  assert.equal(said('Operation failed with ATT error: 0x80'), 'The lamp refused this program');
  assert.equal(said('Operation failed with ATT error: 0x81'), 'The lamp refused this state');
  assert.equal(said('Operation failed with ATT error: 0xfc'),
    'The lamp does not trust this computer yet. Pair again: cli/lamp pair');
  const notPaired = "Not paired. Hold the lamp's button for a second while it is off, then run: cli/lamp pair";
  for (const why of ['Not paired', 'Operation failed with ATT error: 0x05', 'Not Authorized']) {
    assert.equal(said(why), notPaired, why);
  }
  assert.equal(said('le-connection-abort-by-local'), 'Bluetooth problem: le-connection-abort-by-local');
});

/* These stop before Bluetooth is touched, so they run anywhere. */
const lamp = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'lamp'), ...args],
  { encoding: 'utf8', timeout: 10000 });

test('no command or an unknown one shows the help and fails', () => {
  for (const args of [[], ['dance']]) {
    const { status, stderr } = lamp(...args);
    assert.equal(status, 1);
    for (const name of ['pair', 'forget', 'on', 'off', 'witch', 'status', 'watch', 'steps', 'formula', 'read', 'raw']) {
      assert.match(stderr, new RegExp(`cli/lamp ${name}\\b`));
    }
  }
});

test('a compile mistake shows the compiler message and fails', () => {
  const { status, stderr } = lamp('steps', 'mauve 3');
  assert.equal(status, 1);
  assert.equal(stderr, 'I don\'t know the colour "mauve"\n');
});

const NOT_PAIRED = "Not paired. Hold the lamp's button for a second while it is off, then run: cli/lamp pair";
const STALE = '/org/bluez/hci0/dev_10_00_00_00_00_01';
const LIVE = '/org/bluez/hci0/dev_10_00_00_00_00_02';

/* A lamp as BlueZ lists it. It has an RSSI only while a search hears it. */
const entry = ({ paired = false, heard = false } = {}) => ({
  'org.bluez.Device1': {
    Name: s('Stone Lamp'), Paired: { type: 'b', data: paired },
    ...(heard && { RSSI: { type: 'n', data: -60 } }),
  },
});

/* A computer whose BlueZ knows these lamps, and can reach none of them. */
const knows = (lamps) => {
  const methods = [];
  const run = (command, args) => {
    if (command === 'systemctl') return 'active\n';
    if (args.includes('GetManagedObjects')) {
      return JSON.stringify(managed({ '/org/bluez/hci0': { 'org.bluez.Adapter1': { Powered: { type: 'b', data: true } } }, ...lamps }));
    }
    const at = args.indexOf('org.bluez.Device1');
    methods.push(`${args[at + 1]} ${args[at - 1]}`);
    if (args[at + 1] === 'Connect') throw Object.assign(new Error('Command failed'), { stderr: 'Call failed: out of reach' });
    return '';
  };
  return { run, methods };
};

test('without a pairing, a command stops at once: no search, no connection', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const name of ['on', 'off', 'witch', 'status', 'watch', 'read', 'steps', 'formula', 'raw']) {
    const { run, methods } = knows({ [STALE]: entry({ heard: true }) });
    const spawn = () => assert.fail(`${name} started bluetoothctl`);
    await assert.rejects(perform({ name, bytes: Uint8Array.of(1) }, { run, spawn }),
      (e) => e instanceof BluetoothError && e.message === NOT_PAIRED, name);
    assert.deepEqual(methods, [], name);
  }
});

test('a command connects to the paired lamp, whatever else has its name', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { run, methods } = knows({ [STALE]: entry({ heard: true }), [LIVE]: entry({ paired: true }) });
  const spawn = () => assert.fail('a paired lamp needs no search');
  await assert.rejects(perform({ name: 'status' }, { run, spawn }), /Can't connect/);
  assert.deepEqual([...new Set(methods)], [`Connect ${LIVE}`, `Disconnect ${LIVE}`]);
});

test('find() takes the lamp that is heard now, not an old entry', async () => {
  const { run } = knows({ [STALE]: entry(), [LIVE]: entry({ heard: true }) });
  assert.equal(await find(15, { run, spawn: shell().spawn }), LIVE);
});

test('find() does not give an old entry when no lamp is heard', async () => {
  const { run } = knows({ [STALE]: entry() });
  await assert.rejects(find(1, { run, spawn: shell().spawn }), /Can't find/);
});

test('pair says "Connecting..." before it searches', async (t) => {
  const happened = [];
  t.mock.method(console, 'error', (text) => happened.push(text));
  const { run } = knows({});
  const spawn = () => {
    happened.push('search');
    throw new BluetoothError('enough');
  };
  await assert.rejects(perform({ name: 'pair' }, { run, spawn }), /enough/);
  assert.deepEqual(happened, ['Connecting...', 'search']);
});

test('the example files compile, and include every example of the playground', () => {
  const PLAYGROUND = require('../playground/examples.js');
  for (const [kind, compile] of Object.entries({ steps: compileSteps, formula: compileFormula })) {
    const folder = path.join(__dirname, 'examples', kind);
    const files = new Map(fs.readdirSync(folder)
      .map((name) => [name, fs.readFileSync(path.join(folder, name), 'utf8').trim()]));
    for (const [name, text] of files) assert.doesNotThrow(() => compile(text), name);
    for (const [name, text] of Object.entries(PLAYGROUND[kind])) {
      const file = `${name.toLowerCase().replaceAll(' ', '-')}.txt`;
      assert.equal(files.get(file), text, file);
    }
  }
});
