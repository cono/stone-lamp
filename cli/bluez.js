/* Bluetooth LE through BlueZ, the Linux Bluetooth service. No npm packages:
 * `busctl` talks to the service, and `bluetoothctl` runs while searching,
 * because a search only lasts as long as the program that asked for it.
 */
'use strict';

const { execFileSync, spawn } = require('node:child_process');

const NAME = 'Stone Lamp';
const COMMAND_MS = 10000; /* no command may take longer */
const TRIES = 3; /* a connection often fails once when the signal is weak */
const POLL_MS = 500;
const ADAPTER = 'org.bluez.Adapter1', DEVICE = 'org.bluez.Device1';
const SERVICE = 'org.bluez.GattService1', VALUE = 'org.bluez.GattCharacteristic1';

/* The message is meant for the person. */
class BluetoothError extends Error {
  name = 'BluetoothError';
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const command = (run, file, args) => run(file, args, {
  encoding: 'utf8', timeout: COMMAND_MS, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'pipe'],
});

/* One busctl command. Returns what it answered, if anything. */
function busctl(args, run = execFileSync) {
  try {
    const out = command(run, 'busctl', ['--json=short', '--timeout=9', ...args]);
    return out.trim() ? JSON.parse(out) : null;
  } catch (error) {
    const why = String(error.stderr || error.message).trim().replace(/^Call failed: /, '');
    throw new BluetoothError(`Bluetooth problem: ${why}`);
  }
}

/* A method of something BlueZ knows: an adapter, a device or a value. */
const call = (path, type, method, args = [], run = execFileSync) =>
  busctl(['call', 'org.bluez', path, type, method, ...args], run);

const managedObjects = (run) =>
  busctl(['call', 'org.bluez', '/', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects'], run);

/* [path, properties] of everything of one kind. */
const ofKind = (objects, kind) => Object.entries(objects.data[0])
  .filter(([, kinds]) => kinds[kind])
  .map(([path, kinds]) => [path, kinds[kind]]);

/* Throws if Bluetooth can't be used. Ask this first: other commands hang for
 * minutes when the service is off.
 */
function ready(run = execFileSync) {
  let state;
  try {
    state = command(run, 'systemctl', ['is-active', 'bluetooth']);
  } catch (error) {
    state = error.stdout; /* it "fails" for every answer but "active" */
  }
  if (String(state).trim() !== 'active') {
    throw new BluetoothError('The Bluetooth service is not running. Start it with: sudo systemctl start bluetooth');
  }
  const adapters = ofKind(managedObjects(run), ADAPTER);
  if (adapters.length === 0) throw new BluetoothError('This computer has no Bluetooth adapter.');
  if (!adapters.some(([, adapter]) => adapter.Powered.data)) {
    throw new BluetoothError('Bluetooth is switched off. Switch it on with: bluetoothctl power on');
  }
}

/* The first device with this service, and where its values are: UUID -> path.
 * BlueZ only lists them after a connection. Null if there is none.
 */
function findPaths(objects, serviceUuid) {
  const wanted = serviceUuid.toLowerCase();
  const service = ofKind(objects, SERVICE).find(([, it]) => it.UUID.data.toLowerCase() === wanted);
  if (!service) return null;
  const [servicePath, { Device }] = service;
  const values = new Map(ofKind(objects, VALUE)
    .filter(([, it]) => it.Service.data === servicePath)
    .map(([path, it]) => [it.UUID.data.toLowerCase(), path]));
  return { device: Device.data, values };
}

/* Searches for the lamp. Returns its device path. */
async function find(seconds = 15) {
  ready();
  const scanner = spawn('bluetoothctl', [], { stdio: ['pipe', 'ignore', 'ignore'] });
  let broken = null;
  scanner.on('error', (error) => { broken = error; });
  scanner.stdin.on('error', () => {}); /* it has gone; `broken` or the time limit tells */
  try {
    scanner.stdin.write('scan on\n');
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
      await sleep(POLL_MS);
      if (broken) throw new BluetoothError(`Can't run bluetoothctl: ${broken.message}`);
      const lamp = ofKind(managedObjects(), DEVICE).find(([, it]) => it.Name?.data === NAME);
      if (lamp) return lamp[0];
    }
    throw new BluetoothError(`Can't find "${NAME}". Is it powered, close by, and not connected to a phone?`);
  } finally {
    scanner.kill(); /* the search stops with it */
  }
}

/* Connects and waits until the lamp's services are known. Takes 5 to 15 s, or 30 with a weak signal. */
async function connect(devicePath, run = execFileSync) {
  for (let tries = 1; ; tries++) {
    try {
      call(devicePath, DEVICE, 'Connect', [], run);
      const end = Date.now() + COMMAND_MS;
      while (!busctl(['get-property', 'org.bluez', devicePath, DEVICE, 'ServicesResolved'], run).data) {
        if (Date.now() > end) throw new BluetoothError('the lamp did not say what it offers');
        await sleep(POLL_MS);
      }
      return;
    } catch (error) {
      try {
        disconnect(devicePath, run); /* or BlueZ goes on trying, and the lamp takes one connection only */
      } catch {
        /* the first problem is the one to report */
      }
      if (tries === TRIES) {
        throw new BluetoothError(`Can't connect to the lamp. Is it powered, close by, and not connected to a phone? (${error.message})`);
      }
      await sleep(POLL_MS);
    }
  }
}

/* The bytes of one value. */
function read(path) {
  return Uint8Array.from(call(path, VALUE, 'ReadValue', ['a{sv}', '0']).data[0]);
}

/* Writes bytes and waits for the lamp to confirm them. */
function write(path, bytes) {
  call(path, VALUE, 'WriteValue',
    ['aya{sv}', String(bytes.length), ...Array.from(bytes, String), '1', 'type', 's', 'request']);
}

function disconnect(devicePath, run = execFileSync) {
  call(devicePath, DEVICE, 'Disconnect', [], run);
}

module.exports = { BluetoothError, ready, findPaths, find, connect, read, write, disconnect };
