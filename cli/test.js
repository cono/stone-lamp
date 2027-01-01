const test = require('node:test');
const assert = require('node:assert/strict');
const { BluetoothError, ready, findPaths, connect } = require('./bluez.js');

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
