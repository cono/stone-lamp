/* Bluetooth LE through BlueZ, the Linux Bluetooth service. No npm packages:
 * `busctl` talks to the service, and `bluetoothctl` stays open while searching,
 * pairing and watching, because those only last as long as the program that
 * asked for them.
 */
'use strict';

const { execFileSync, spawn } = require('node:child_process');

const NAME = 'Stone Lamp';
const COMMAND_MS = 10000; /* no command may take longer */
const TRIES = 3; /* a connection often fails once when the signal is weak */
const POLL_MS = 500;
const ANSWER_MS = 50; /* how often to look at what bluetoothctl has printed */
const PAIR_MS = 60000;
const STOP_MS = 2000; /* for bluetoothctl to stop notifications */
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

/* The value of one property of a device. */
const property = (devicePath, name, run) =>
  busctl(['get-property', 'org.bluez', devicePath, DEVICE, name], run).data;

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
    if (!String(state ?? '').trim()) {
      const why = String(error.stderr || error.message).trim();
      throw new BluetoothError(`Can't ask systemctl about the Bluetooth service: ${why}`);
    }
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
 * With `devicePath`, only that device is looked at. BlueZ only lists them after
 * a connection. Null if there is none.
 */
function findPaths(objects, serviceUuid, devicePath) {
  const wanted = serviceUuid.toLowerCase();
  const service = ofKind(objects, SERVICE).find(([, it]) => it.UUID.data.toLowerCase() === wanted &&
    (!devicePath || it.Device.data === devicePath));
  if (!service) return null;
  const [servicePath, { Device }] = service;
  const values = new Map(ofKind(objects, VALUE)
    .filter(([, it]) => it.Service.data === servicePath)
    .map(([path, it]) => [it.UUID.data.toLowerCase(), path]));
  return { device: Device.data, values };
}

/* The lamps BlueZ knows, also ones that are not here now. `live` is true for
 * one that is here: a search hears it (only then it has a signal strength,
 * RSSI), or it is connected.
 */
const known = (run) => ofKind(managedObjects(run), DEVICE)
  .filter(([, it]) => it.Name?.data === NAME)
  .map(([path, it]) => ({
    path, paired: Boolean(it.Paired?.data), live: it.RSSI !== undefined || Boolean(it.Connected?.data),
  }));

const CONTROL = /\x1b\[[0-9;]*[A-Za-z]/g; /* colours and cursor moves */

/* Every bluetoothctl still open, ended however this program ends. */
const shells = new Set();
process.on('exit', () => shells.forEach((child) => child.kill()));

/* A bluetoothctl that stays open and takes commands. It is `detached`, so a
 * Ctrl+C reaches only this program, which then ends it in its own time.
 */
function openShell(args, start) {
  const child = start('bluetoothctl', args, { stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  shells.add(child);
  let output = '';
  const shell = {
    stdout: child.stdout,
    stopped: null, /* why it is no longer running */
    send(line) {
      output = ''; /* so that `until` sees only what follows */
      child.stdin.write(`${line}\n`);
    },
    /* The text that matches, or null if it doesn't show up in time. */
    async until(pattern, ms) {
      for (const end = Date.now() + ms; ; await sleep(ANSWER_MS)) {
        const found = output.replace(CONTROL, '').match(pattern);
        if (found) return found[0];
        if (shell.stopped) throw new BluetoothError(shell.stopped);
        if (Date.now() >= end) return null;
      }
    },
    close() {
      shells.delete(child);
      child.kill();
    },
  };
  child.on('error', (error) => { shell.stopped = `Can't run bluetoothctl: ${error.message}`; });
  child.on('exit', () => { shell.stopped ??= 'bluetoothctl stopped'; });
  child.stdin.on('error', () => {}); /* it has gone; `stopped` or a time limit tells */
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (text) => { output = (output + text).slice(-4000); });
  return shell;
}

/* Waits until bluetoothctl can do what a pairing or watching needs. */
async function openAgent(start) {
  const shell = openShell(['--agent', 'NoInputNoOutput'], start);
  try {
    if (!await shell.until(/Agent registered/, COMMAND_MS)) {
      throw new BluetoothError('bluetoothctl did not get ready');
    }
  } catch (error) {
    shell.close();
    throw error;
  }
  return shell;
}

/* Searches for a lamp that is here now, not just remembered. Returns its device path. */
async function find(seconds = 15, { run = execFileSync, spawn: start = spawn } = {}) {
  ready(run);
  const scanner = openShell([], start);
  try {
    scanner.send('scan on');
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
      await sleep(POLL_MS);
      if (scanner.stopped) throw new BluetoothError(`${scanner.stopped} before the lamp was found`);
      const lamp = known(run).find((it) => it.live);
      if (lamp) return lamp.path;
    }
    throw new BluetoothError(`Can't find "${NAME}". Is it powered, close by, and not connected to a phone?`);
  } finally {
    scanner.close(); /* the search stops with it */
  }
}

/* Pairs with a lamp in learning mode. BlueZ connects by itself, and stays connected. */
async function pair(devicePath, { spawn: start = spawn, ms = PAIR_MS } = {}) {
  const address = devicePath.split('/dev_')[1].replaceAll('_', ':');
  const end = Date.now() + ms;
  const shell = await openAgent(start);
  try {
    for (let tries = 1; ; tries++) {
      shell.send(`pair ${address}`);
      const answer = await shell.until(/Pairing successful|Failed to pair: .*\n|Device \S+ not available/, end - Date.now());
      if (answer === 'Pairing successful') return;
      if (answer === null) {
        shell.send(`cancel-pairing ${address}`);
        await sleep(POLL_MS); /* time to hear it */
        throw new BluetoothError('Pairing took too long. Is the lamp still breathing blue, and close by?');
      }
      if (/AlreadyExists/.test(answer)) {
        throw new BluetoothError('This computer is already paired with the lamp. To pair again, first run: cli/lamp forget');
      }
      /* Only this one means that the lamp refused. BlueZ connects first, then pairs, and the
       * others come from a connection that failed ("Failed") or broke ("AuthenticationCanceled").
       */
      if (/AuthenticationFailed/.test(answer)) {
        throw new BluetoothError('The lamp did not accept the pairing. It must be off, then hold its button ' +
          `for about a second until it breathes blue, and run: cli/lamp pair (${answer.trim()})`);
      }
      if (tries === TRIES) {
        throw new BluetoothError(`Can't connect to the lamp. Is it powered, close by, and not connected to a phone? (${answer.trim()})`);
      }
      await sleep(POLL_MS);
    }
  } finally {
    shell.close();
  }
}

/* Removes a device, and its pairing, from this computer. */
function forget(devicePath, run = execFileSync) {
  const adapter = devicePath.slice(0, devicePath.lastIndexOf('/'));
  call(adapter, ADAPTER, 'RemoveDevice', ['o', devicePath], run);
}

/* Connects and waits until the lamp's services are known. Takes 5 to 15 s, or 30 with a weak signal. */
async function connect(devicePath, run = execFileSync) {
  for (let tries = 1; ; tries++) {
    try {
      call(devicePath, DEVICE, 'Connect', [], run);
      const end = Date.now() + COMMAND_MS;
      while (!property(devicePath, 'ServicesResolved', run)) {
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
function read(path, run = execFileSync) {
  return Uint8Array.from(call(path, VALUE, 'ReadValue', ['a{sv}', '0'], run).data[0]);
}

/* Writes bytes and waits for the lamp to confirm them. */
function write(path, bytes, run = execFileSync) {
  call(path, VALUE, 'WriteValue',
    ['aya{sv}', String(bytes.length), ...Array.from(bytes, String), '1', 'type', 's', 'request'], run);
}

/* Takes what bluetoothctl prints, in pieces of any size, and calls `onValue`
 * with each new value of `path`. A value is printed as a heading and then
 * lines of hex, 16 bytes to a line. One of exactly 16, 32... bytes is only
 * passed on when the next line shows that it has ended.
 */
function valueParser(path, onValue) {
  let unfinished = '', value = null;
  const done = () => {
    if (value?.length) onValue(Uint8Array.from(value));
    value = null;
  };
  return (text) => {
    const lines = (unfinished + text).split('\n');
    unfinished = lines.pop();
    for (const printed of lines) {
      /* bluetoothctl draws its prompt first, then returns to the line's start and overwrites it */
      const line = printed.replace(CONTROL, '').replace(/\r+$/, '').split('\r').at(-1);
      const row = value && line.match(/^  ([0-9a-f]{2}(?: [0-9a-f]{2}){0,15})(?:\s|$)/);
      if (row) {
        const bytes = row[1].split(' ');
        value.push(...bytes.map((byte) => parseInt(byte, 16)));
        if (bytes.length < 16) done();
      } else {
        done();
        if (line.endsWith(`Attribute ${path} Value:`)) value = [];
      }
    }
  };
}

/* Calls `onValue` with each value the lamp sends, until `signal` aborts. Needs
 * a connection. `onStart` runs once nothing can be missed any more.
 */
async function watch(path, onValue, {
  signal, onStart, run = execFileSync, spawn: start = spawn, pollMs = POLL_MS,
} = {}) {
  const devicePath = path.slice(0, path.indexOf('/service'));
  let shell;
  try {
    shell = await openAgent(start);
    shell.stdout.on('data', valueParser(path, onValue));
    shell.send(`gatt.select-attribute ${path}`);
    shell.send('gatt.notify on');
    const answer = await shell.until(/Notify started|Failed to start notify: .*\n/, COMMAND_MS);
    if (answer !== 'Notify started') {
      throw new BluetoothError(`Can't watch the lamp: ${answer?.trim() ?? 'no answer from bluetoothctl'}`);
    }
    onStart?.();
    while (!signal?.aborted) {
      await sleep(pollMs);
      if (shell.stopped) throw new BluetoothError(shell.stopped);
      let connected = false;
      try {
        connected = property(devicePath, 'Connected', run);
      } catch {
        /* BlueZ no longer knows it: gone as well */
      }
      if (!connected) throw new BluetoothError('The lamp went away: the connection is closed.');
    }
    shell.send('gatt.notify off');
    await shell.until(/Notify stopped|Failed to stop notify/, STOP_MS);
  } catch (error) {
    await sleep(ANSWER_MS); /* a Ctrl+C also ends a busctl that was running: let it be heard */
    if (!signal?.aborted) throw error;
  } finally {
    shell?.close();
  }
}

function disconnect(devicePath, run = execFileSync) {
  call(devicePath, DEVICE, 'Disconnect', [], run);
}

module.exports = {
  BluetoothError, ready, managedObjects, findPaths, known, find, connect, pair, forget,
  read, write, valueParser, watch, disconnect,
};
