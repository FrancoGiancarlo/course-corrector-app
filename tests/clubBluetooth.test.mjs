import test from 'node:test';
import assert from 'node:assert/strict';
import { ClubBluetooth, bluetoothSupport, decodePacket, createAssembler, SERVICE_UUID, TELEMETRY_UUID,
  SWING_EVENT_UUID, ARCHIVE_CONTROL_UUID, ARCHIVE_DATA_UUID, decodeSwingEvent, ReceivedRate } from '../bluetoothService.js';
import { packet, snapshot } from './bleFixtures.mjs';
import { metadata } from './archiveFixtures.mjs';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function harness() {
  const telemetry = new EventTarget();
  telemetry.properties = { notify: true };
  telemetry.startNotifications = async () => telemetry;
  const events = new EventTarget();
  events.properties = { notify: true };
  events.startNotifications = async () => events;
  let command, mode = 0;
  const control = { properties: { write: true }, writeValueWithResponse: async bytes => { command = bytes; if (bytes[0] === 4) mode = bytes[1]; } };
  const data = { properties: { read: true }, readValue: async () => {
    if (command[0] >= 5) return new DataView(Uint8Array.from([0xaf, 1, 1, 0]).buffer);
    const view = new DataView(new ArrayBuffer(command[0] === 1 ? 24 : 4));
    view.setUint8(0, command[0] === 1 ? 0xa1 : 0xa4); view.setUint8(1, 1); view.setUint8(3, mode);
    if (command[0] === 1) view.setUint16(18, 400, true);
    return view;
  } };
  const service = { getCharacteristic: async (uuid) => {
    if (uuid === ARCHIVE_CONTROL_UUID) return control;
    if (uuid === ARCHIVE_DATA_UUID) return data;
    assert.ok([TELEMETRY_UUID, SWING_EVENT_UUID].includes(uuid));
    return uuid === TELEMETRY_UUID ? telemetry : events;
  } };
  const device = new EventTarget();
  device.name = 'CourseCorrector';
  let disconnects = 0;
  device.gatt = {
    connected: false,
    connect: async () => { device.gatt.connected = true; return device.gatt; },
    getPrimaryService: async (uuid) => { assert.equal(uuid, SERVICE_UUID); return service; },
    disconnect: () => {
      disconnects++;
      device.gatt.connected = false;
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
  };
  let selections = 0;
  const environment = { isSecureContext: true, navigator: { bluetooth: {
    requestDevice: async (options) => {
      selections++;
      assert.deepEqual(options, { filters: [{ services: [SERVICE_UUID] }] });
      return device;
    },
  } } };
  const client = new ClubBluetooth(environment);
  return { client, environment, device, telemetry, events, service, control, data,
    get selections() { return selections; }, get disconnects() { return disconnects; },
    notify(value = packet()) {
      telemetry.value = value;
      telemetry.dispatchEvent(new Event('characteristicvaluechanged'));
    },
    snapshot(seq = 42, flags = 15) { snapshot(seq, flags).forEach(value => this.notify(value)); },
  };
}

test('detects insecure and unsupported environments before opening chooser', async () => {
  assert.match(bluetoothSupport({ isSecureContext: false }), /HTTPS/);
  assert.match(bluetoothSupport({ isSecureContext: true, navigator: {} }), /Chrome or Edge/);
  const h = harness();
  h.environment.isSecureContext = false;
  await h.client.connect();
  assert.equal(h.selections, 0);
  assert.equal(h.client.state.status, 'disconnected');
});

test('connects only to the flashed protocol, receives snapshots and reconnects without another chooser', async () => {
  const h = harness();
  await h.client.connect();
  assert.equal(h.client.state.status, 'connected');
  h.snapshot();
  assert.equal(h.client.state.stats.good, 1);
  assert.equal(h.client.state.sample.seq, 42);
  h.client.disconnect();
  assert.equal(h.disconnects, 1);
  assert.equal(h.client.state.sample, null);
  h.snapshot();
  assert.equal(h.client.state.stats.good, 1);
  await h.client.connect(true);
  assert.equal(h.selections, 1);
  assert.equal(h.client.state.stats.good, 0);
  h.snapshot();
  assert.equal(h.client.state.stats.good, 1); // No duplicate notification listeners.
  h.client.dispose();
});

test('bad packets do not replace valid samples, later valid packets clear protocol errors', async () => {
  const h = harness();
  await h.client.connect();
  h.snapshot();
  const sample = h.client.state.sample;
  h.notify(new DataView(new ArrayBuffer(2)));
  assert.equal(h.client.state.sample, sample);
  assert.equal(h.client.state.stats.invalid, 1);
  assert.match(h.client.state.protocolError, /20-byte/);
  h.snapshot(43, 31);
  assert.equal(h.client.state.stats.good, 2);
  assert.equal(h.client.state.protocolError, '');
  h.client.dispose();
});

test('radio loss clears live readings and preserves manual reconnect', async () => {
  const h = harness();
  await h.client.connect();
  h.snapshot();
  h.device.gatt.disconnect();
  assert.equal(h.client.state.status, 'disconnected');
  assert.equal(h.client.state.sample, null);
  assert.equal(h.client.state.lastReceivedAt, null);
  assert.equal(h.client.state.canReconnect, true);
  assert.match(h.client.state.notice, /Connection lost/);
  h.snapshot();
  assert.equal(h.client.state.stats.good, 1);
  h.client.dispose();
});

test('unsupported impacts do not block initialization, legacy mode, telemetry or reconnect', async () => {
  const h = harness();
  try {
    await h.client.connect(); await h.client.refreshImpacts();
    assert.equal(h.client.state.ready, true); assert.equal(h.client.impactSnapshot.status, 'unsupported');
    await h.client.useLegacyMode(); h.snapshot();
    assert.equal(h.client.state.operatingMode, 'legacy'); assert.equal(h.client.state.stats.good, 1);
    h.client.disconnect(); assert.equal(h.client.impactSnapshot, null);
    await h.client.connect(true); await h.client.refreshImpacts();
    assert.equal(h.client.impactSnapshot.connectionId, 2); assert.equal(h.client.state.ready, true);
  } finally { h.client.dispose(); }
});

test('impact completion from a disconnected generation cannot publish into a reconnect', async () => {
  const h = harness();
  try {
    await h.client.connect(); await h.client.refreshImpacts();
    const pending = deferred(); h.client.impacts = { refresh: () => pending.promise };
    const oldRead = h.client.refreshImpacts(); h.client.disconnect();
    await h.client.connect(true); await h.client.refreshImpacts();
    const current = h.client.impactSnapshot;
    pending.resolve({ status: 'supported', events: [{ key: 'stale' }] }); await oldRead;
    assert.equal(h.client.impactSnapshot, current);
  } finally { h.client.dispose(); }
});

test('chooser cancellation and missing firmware have distinct actionable messages', async () => {
  const h = harness();
  const error = Object.assign(new Error(), { name: 'NotFoundError' });
  h.environment.navigator.bluetooth.requestDevice = async () => { throw error; };
  await h.client.connect();
  assert.match(h.client.state.error, /No ESP32 selected/);
  h.environment.navigator.bluetooth.requestDevice = async () => h.device;
  h.service.getCharacteristic = async () => { throw error; };
  await h.client.connect();
  assert.match(h.client.state.error, /firmware UUIDs/);
  assert.equal(h.device.gatt.connected, false);
});

test('failed subscription and incompatible properties release the connection', async () => {
  for (const failure of ['properties', 'subscription']) {
    const h = harness();
    if (failure === 'properties') h.telemetry.properties.notify = false;
    else h.telemetry.startNotifications = async () => { throw new Error('Subscription failed'); };
    await h.client.connect();
    assert.equal(h.client.state.status, 'disconnected');
    assert.equal(h.device.gatt.connected, false);
    assert.ok(h.client.state.error);
    h.snapshot();
    assert.equal(h.client.state.stats.good, 0);
  }
});

test('cancelled chooser cannot take over a new connection', async () => {
  const h = harness();
  const choice = deferred();
  h.environment.navigator.bluetooth.requestDevice = () => choice.promise;
  const oldConnect = h.client.connect();
  h.client.disconnect();
  h.environment.navigator.bluetooth.requestDevice = async () => h.device;
  await h.client.connect();
  choice.resolve(h.device);
  await oldConnect;
  assert.equal(h.client.state.status, 'connected');
  assert.equal(h.device.gatt.connected, true);
  h.client.dispose();
});

test('late GATT completion after cancellation releases its connection', async () => {
  const h = harness();
  const connection = deferred();
  h.device.gatt.connect = () => connection.promise;
  const connect = h.client.connect();
  await Promise.resolve(); // Chooser completed, GATT connection pending.
  h.client.disconnect();
  h.device.gatt.connected = true;
  connection.resolve(h.device.gatt);
  await connect;
  assert.equal(h.device.gatt.connected, false);
  assert.equal(h.client.state.status, 'disconnected');
});

test('late subscription completion cannot revive disposed client', async () => {
  const h = harness();
  const subscription = deferred();
  const reached = deferred();
  h.telemetry.startNotifications = () => { reached.resolve(); return subscription.promise; };
  const connect = h.client.connect();
  await reached.promise;
  h.client.dispose();
  subscription.resolve();
  await connect;
  h.snapshot();
  assert.equal(h.client.state.status, 'disconnected');
  assert.equal(h.client.state.stats.good, 0);
  assert.equal(h.device.gatt.connected, false);
});

test('burst notifications are published in batches, and cleanup clears the timer', async () => {
  const h = harness();
  await h.client.connect();
  let publications = 0;
  const unsubscribe = h.client.subscribe(() => publications++);
  for (let i = 0; i < 100; i++) h.snapshot(i);
  assert.equal(publications, 0);
  assert.equal(h.client.state.stats.good, 100);
  await new Promise((resolve) => setTimeout(resolve, 130));
  assert.equal(publications, 1);
  h.snapshot();
  h.client.dispose();
  assert.equal(h.client.publishTimer, null);
  unsubscribe();
});
test('decodes signed ADC, IMU scaling, unsigned benchmark values and buffer offsets', () => {
  const bytes = new Uint8Array(30);
  bytes.set(new Uint8Array(packet(1).buffer), 5);
  assert.deepEqual(decodePacket(new DataView(bytes.buffer, 5, 20)).adc, [-32768, -1, 0, 1, 32767, 100, -100, 16384]);
  assert.deepEqual(decodePacket(packet(2)), {
    type: 2, flags: 15, seq: 42, uptimeMs: 1000,
    accel: { x: -0.1, y: 0, z: 1 }, gyro: { x: 12.3, y: -12.3, z: 3276.7 },
  });
  assert.deepEqual(decodePacket(packet(3)).benchmark, { sps: 123456, valid: 4000000000, errors: 7, ageMs: 1500 });
});

test('honors each sensor validity bit independently', () => {
  for (let flags = 0; flags < 32; flags++) {
    assert.equal(decodePacket(packet(1, 0, flags)).adc !== null, Boolean(flags & 1));
    assert.equal(decodePacket(packet(2, 0, flags)).accel !== null, Boolean(flags & 2));
    assert.equal(decodePacket(packet(2, 0, flags)).gyro !== null, Boolean(flags & 4));
    assert.equal(decodePacket(packet(3, 0, flags)).benchmark !== null, Boolean(flags & 8));
  }
});

test('rejects malformed lengths, old protocol, unknown versions/types and reserved flags', () => {
  for (const value of [null, new Uint8Array(19), new DataView(new ArrayBuffer(19)), new DataView(new ArrayBuffer(21))]) {
    assert.throws(() => decodePacket(value), /20-byte/);
  }
  for (const header of [0x01, 0x10, 0x14, 0x21, 0xff]) {
    const value = packet();
    value.setUint8(0, header);
    assert.throws(() => decodePacket(value), /header/);
  }
  assert.throws(() => decodePacket(packet(1, 0, 32)), /header/);
});

test('assembles reordered parts exactly once, rejects inconsistent flags and ignores duplicates', () => {
  const samples = [];
  let stats;
  const accept = createAssembler(sample => samples.push(sample), value => { stats = value; });
  accept(packet(3));
  accept(packet(1));
  accept(packet(1));
  accept(packet(2, 42, 0));
  assert.equal(samples.length, 0);
  assert.deepEqual(stats, { good: 0, missing: 0, invalid: 1 });
  accept(packet(2));
  snapshot().forEach(accept);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].adc[0], -32768);
  assert.equal(samples[0].accel.x, -0.1);
  assert.equal(samples[0].benchmark.sps, 123456);
  assert.deepEqual(stats, { good: 1, missing: 0, invalid: 1 });
});

test('counts incomplete and skipped snapshots immediately without mixing sequences', () => {
  const samples = [];
  let stats;
  const accept = createAssembler(sample => samples.push(sample), value => { stats = value; });
  accept(packet(1, 10));
  accept(packet(2, 10));
  accept(packet(3, 12));
  assert.deepEqual(stats, { good: 0, missing: 2, invalid: 0 });
  accept(packet(3, 10)); // Late part cannot resurrect the incomplete snapshot.
  assert.equal(samples.length, 0);
  accept(packet(1, 12));
  accept(packet(2, 12));
  assert.equal(samples.length, 1);
  assert.equal(samples[0].seq, 12);
  assert.deepEqual(stats, { good: 1, missing: 2, invalid: 0 });
});

test('sequence rollover accepts zero and ignores duplicates and older notifications', () => {
  const samples = [];
  let stats;
  const accept = createAssembler(sample => samples.push(sample), value => { stats = value; });
  for (const seq of [65535, 0, 65535, 0, 1]) snapshot(seq).forEach(accept);
  assert.deepEqual(samples.map(sample => sample.seq), [65535, 0, 1]);
  assert.deepEqual(stats, { good: 3, missing: 0, invalid: 0 });
});

test('partial, invalid and duplicate packets never refresh the live reading timestamp', async () => {
  const h = harness();
  await h.client.connect();
  h.notify(packet(1));
  assert.equal(h.client.state.lastReceivedAt, null);
  assert.equal(h.client.state.sample, null);
  h.snapshot();
  const timestamp = h.client.state.lastReceivedAt;
  const sample = h.client.state.sample;
  h.snapshot();
  h.notify(packet(1, 43));
  h.notify(new DataView(new ArrayBuffer(2)));
  assert.equal(h.client.state.lastReceivedAt, timestamp);
  assert.equal(h.client.state.sample, sample);
  assert.equal(h.client.state.stats.good, 1);
  h.client.dispose();
});

test('reconnection discards partial snapshots from the previous session', async () => {
  const h = harness();
  await h.client.connect();
  h.notify(packet(1));
  h.client.disconnect();
  await h.client.connect(true);
  h.notify(packet(2));
  h.notify(packet(3));
  assert.equal(h.client.state.sample, null);
  h.notify(packet(1));
  assert.equal(h.client.state.stats.good, 1);
  h.client.dispose();
});

test('disconnect during notification setup cannot report connected', async () => {
  const h = harness();
  h.telemetry.startNotifications = async () => { h.device.gatt.connected = false; };
  await h.client.connect();
  assert.equal(h.client.state.status, 'disconnected');
  assert.match(h.client.state.error, /disconnected during setup/);
  h.client.dispose();
});

// Golden bytes from ccEncodeSwingEvent, not generated by the JavaScript decoder.
const startEventBytes = [0x11, 0, 0, 0, 42, 0, 0, 0, 0xe8, 3, 0, 0, 0xd0, 7, 0, 0, 0xc8, 0, 0, 0];
test('decodes firmware START/END offsets, unsigned fields and reserved header', () => {
  assert.deepEqual(decodeSwingEvent(new DataView(Uint8Array.from(startEventBytes).buffer)), {
    type: 'SWING_START', sessionId: 42, uptimeMs: 1000, sensorDurationMs: 2000, targetHz: 200,
  });
  const backing = new Uint8Array(30);
  backing.set([0x12, 0, 0, 0, 255, 255, 255, 255, 0xb8, 0x0b, 0, 0, 0x8f, 1, 0, 0, 1, 0, 0, 0], 4);
  assert.deepEqual(decodeSwingEvent(new DataView(backing.buffer, 4, 20)), {
    type: 'SWING_END', sessionId: 0xffffffff, uptimeMs: 3000, queuedSamples: 399, missedSamples: 1,
  });
  for (const [offset, value] of [[0, 0x13], [0, 0x21], [1, 1], [2, 1], [3, 1]]) {
    const view = new DataView(Uint8Array.from(startEventBytes).buffer);
    view.setUint8(offset, value);
    assert.throws(() => decodeSwingEvent(view), /Invalid swing/);
  }
  for (const value of [null, new Uint8Array(19), new DataView(new ArrayBuffer(19))]) assert.throws(() => decodeSwingEvent(value), /20-byte/);
  const zero = new DataView(Uint8Array.from(startEventBytes).buffer);
  zero.setUint32(12, 0, true);
  assert.throws(() => decodeSwingEvent(zero), /positive/);
});

test('delivers every snapshot and swing event immediately while React snapshots stay throttled', async () => {
  const h = harness();
  const samples = [], events = [];
  h.client.subscribeTelemetry(sample => samples.push(sample));
  h.client.subscribeSwingEvents(event => events.push(event));
  await h.client.connect();
  const before = h.client.getSnapshot();
  for (let i = 0; i < 400; i++) h.snapshot(i);
  assert.equal(samples.length, 400);
  assert.equal(samples[0].flags, 15);
  assert.equal(samples[0].connectionId, 1);
  assert.equal(typeof samples[0].receivedMonoMs, 'number');
  assert.equal(h.client.getSnapshot(), before);
  h.events.value = new DataView(Uint8Array.from(startEventBytes).buffer);
  h.events.dispatchEvent(new Event('characteristicvaluechanged'));
  assert.equal(events.length, 1);
  assert.equal(events[0].sessionId, 42);
  h.events.value = new DataView(new ArrayBuffer(3));
  h.events.dispatchEvent(new Event('characteristicvaluechanged'));
  assert.equal(h.client.state.invalidEvents, 1);
  h.client.disconnect();
  h.events.dispatchEvent(new Event('characteristicvaluechanged'));
  assert.equal(h.client.state.invalidEvents, 1);
  assert.equal(events.length, 1);
  h.client.dispose();
});

test('second subscription failure cleans up both listeners and the GATT connection', async () => {
  const h = harness();
  h.events.startNotifications = async () => { throw new Error('Event subscription failed'); };
  await h.client.connect();
  assert.equal(h.client.state.status, 'disconnected');
  assert.equal(h.device.gatt.connected, false);
  h.snapshot();
  assert.equal(h.client.state.stats.good, 0);
  h.client.dispose();
});

test('received rate measures complete snapshot arrivals and falls to zero when stalled', () => {
  const rate = new ReceivedRate(0);
  for (let i = 1; i <= 200; i++) rate.add(i * 5);
  assert.equal(rate.value(1000), 200);
  assert.equal(rate.value(1500), 100);
  assert.equal(rate.value(2000), 0);
  for (let i = 1; i <= 10; i++) rate.add(2000 + i * 100);
  assert.equal(rate.value(3000), 10);
});

test('connect recovers previous archive before enabling mode and restores mode on reconnect', async () => {
  const h = harness(), order = [];
  const read = h.data.readValue, write = h.control.writeValueWithResponse;
  let pending = true;
  h.data.readValue = async () => pending ? metadata({ flags: 0 }) : read();
  h.control.writeValueWithResponse = async bytes => { order.push(bytes[0]); await write(bytes); };
  h.client.recoverArchive = async (archive, meta) => {
    assert.equal(h.client.state.ready, false); assert.equal(meta.captured, 400);
    order.push('recover/save/ack'); pending = false;
  };
  await h.client.connect();
  assert.deepEqual(order.filter(command => command !== 5), [1, 'recover/save/ack', 4]);
  assert.equal(h.client.state.operatingMode, 'archive'); assert.equal(h.client.state.ready, true);
  h.client.disconnect(); await h.client.connect(true);
  assert.deepEqual(order.filter(command => command !== 5).slice(-2), [1, 4]); h.client.dispose();
});
test('failed recovery blocks readiness and mode switch; explicit legacy refuses outstanding data', async () => {
  const h = harness();
  h.data.readValue = async () => metadata({ flags: 0 });
  h.client.recoverArchive = async () => { throw new Error('Storage failed'); };
  await h.client.connect();
  assert.equal(h.client.state.status, 'initialization-error'); assert.equal(h.client.state.ready, false);
  assert.match(h.client.state.error, /Storage failed/);
  await h.client.useLegacyMode(); assert.match(h.client.state.error, /outstanding archive/);
  h.client.dispose();
});
test('mode refusal has no silent fallback; user can explicitly select verified legacy mode', async () => {
  const h = harness(); const write = h.control.writeValueWithResponse;
  h.control.writeValueWithResponse = async bytes => {
    if (bytes[0] === 4 && bytes[1] === 1) throw Object.assign(new Error('Mode unsupported'), { status: 1 });
    await write(bytes);
  };
  await h.client.connect();
  assert.equal(h.client.state.status, 'initialization-error'); assert.equal(h.client.state.ready, false);
  await h.client.useLegacyMode();
  assert.equal(h.client.state.status, 'connected'); assert.equal(h.client.state.operatingMode, 'legacy');
  h.client.dispose();
});
