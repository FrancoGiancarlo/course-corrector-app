import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePacket, decodeSwingEvent, createAssembler } from '../src/telemetryDecoder.js';
import { decodeFrame, decodePage, decodeMetadata } from '../src/archiveService.js';
import { accelerationReading, summarizeSwingAcceleration, STANDARD_GRAVITY } from '../src/acceleration.js';
import { sessionCsv, sessionMetadata } from '../src/swingExport.js';
import { packet, snapshot } from './bleFixtures.mjs';
import { page, metadata } from './archiveFixtures.mjs';

function imu(axes, flags = 0x1f, seq = 42, time = 1000) {
  const view = packet(2, seq, flags, time);
  axes.forEach((value, i) => view.setInt16(8 + i * 2, value * (flags & 0x10 ? 50 : 100), true));
  return view;
}
function frame(axes, flags = 0x1f, seq = 42, time = 1000) {
  const parts = snapshot(seq, flags, time);
  parts[1] = imu(axes, flags, seq, time);
  const bytes = new Uint8Array(60);
  parts.forEach((part, i) => bytes.set(new Uint8Array(part.buffer), i * 20));
  return bytes;
}
const session = measurements => ({ id: 'app-session', sessionId: 5, microcontrollerStartMs: 1000,
  sensorDurationMs: 2000, measurements });

test('valid 0x12 v1 headers decode v4 /100 and v5 /50 with unchanged gyro and signed LE extremes', () => {
  for (const flags of [0x0f, 0x1f]) {
    const decoded = decodePacket(imu([3, -4, 0], flags));
    assert.deepEqual(decoded.accel, { x: 3, y: -4, z: 0 });
    assert.deepEqual(decoded.gyro, { x: 12.3, y: -12.3, z: 3276.7 });
    assert.equal(accelerationReading(decoded).magnitudeG, 5);
    assert.equal(accelerationReading(decoded).magnitudeMps2, 5 * STANDARD_GRAVITY);
  }
  assert.deepEqual(decodePacket(imu([400, -399.5, -400])).accel, { x: 400, y: -399.5, z: -400 });
  const raw = imu([0, 0, 0]);
  raw.setInt16(8, -32768, true); raw.setInt16(10, 32767, true);
  assert.deepEqual(decodePacket(raw).accel, { x: -655.36, y: 655.34, z: 0 });
});

test('validity is independent of scale; missing/nonfinite readings are unavailable, real zeros remain valid', () => {
  for (const flags of [0, 0x10, 0x1d]) {
    const decoded = decodePacket(imu([100, 0, 0], flags));
    assert.equal(decoded.accel, null);
    assert.equal(accelerationReading(decoded).magnitudeG, null);
    assert.equal(accelerationReading(decoded).countsPerG, flags & 0x10 ? 50 : 100);
  }
  for (const accel of [null, { x: NaN, y: 0, z: 0 }, { x: 1, y: Infinity, z: 0 }, { x: 1, y: 2 }, { x: '3', y: 4, z: 0 }]) {
    assert.equal(accelerationReading({ flags: 2, accel }).valid, false);
  }
  assert.equal(accelerationReading(decodePacket(imu([0, 0, 0], 0x12))).magnitudeG, 0);
  assert.equal(accelerationReading(null).magnitudeG, null);
});

test('DataView, Uint8Array slices and ArrayBuffer respect nonzero packet offsets', () => {
  const padded = new Uint8Array(47);
  padded.set(new Uint8Array(imu([400, -400, 1]).buffer), 9);
  for (const input of [padded.subarray(9, 29), new DataView(padded.buffer, 9, 20), padded.slice(9, 29).buffer]) {
    assert.deepEqual(decodePacket(input).accel, { x: 400, y: -400, z: 1 });
  }
});

test('malformed headers report characteristic, type, version, flags, length and first four bytes', () => {
  for (const header of [0x02, 0x22, 0x14, 0xa2]) {
    const input = imu([1, 0, 0]); input.setUint8(0, header);
    assert.throws(() => decodePacket(input), error => {
      assert.match(error.message, /Characteristic: Sensor Telemetry/);
      assert.match(error.message, /Expected packet types: 0x11, 0x12, 0x13/);
      assert.ok(error.message.includes(`received version: ${header >> 4}`));
      assert.match(error.message, /Flags: 0x1F/);
      assert.match(error.message, /Packet length: 20/);
      assert.ok(error.message.includes(`First four bytes: 0x${header.toString(16).padStart(2, '0').toUpperCase()} 0x1F 0x2A 0x00`));
      return true;
    });
  }
  for (const length of [0, 3, 19, 21]) assert.throws(() => decodePacket(new Uint8Array(length)), /Packet length:/);
  assert.throws(() => decodeSwingEvent(imu([0, 0, 1])), /Characteristic: Swing Events/);
  assert.throws(() => decodePacket(page()), /Characteristic: Sensor Telemetry/);
  assert.throws(() => decodeMetadata(imu([0, 0, 1])), /Characteristic: Archive Data/);
  const wrongVersion = metadata(); wrongVersion.setUint8(1, 2);
  assert.throws(() => decodeMetadata(wrongVersion), /received version: 2/);
});

test('v5 complete live snapshots accept all flags, retain sequence integrity and recover after malformed input', () => {
  const samples = [], errors = [];
  const accept = createAssembler(s => samples.push(s), () => {}, error => errors.push(error));
  accept(packet(1, 41, 0x1f)); accept(packet(2, 42, 0x1f)); accept(packet(3, 41, 0x1f));
  assert.equal(samples.length, 0);
  snapshot(43, 0x1f).forEach(accept);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].seq, 43);
  assert.equal(samples[0].accel.z, 2);
  accept(new Uint8Array(3));
  snapshot(44, 0x1f).forEach(accept);
  assert.equal(samples.length, 2);
  assert.equal(errors.length, 1);
});

test('60-byte archive layout decodes high g at 28/30/32 and rejects mismatched sequences/flags', () => {
  const padded = new Uint8Array(80); padded.set(frame([400, -400, 1]), 7);
  const decoded = decodeFrame(padded.subarray(7, 67));
  assert.deepEqual(decoded.accel, { x: 400, y: -400, z: 1 });
  assert.deepEqual([...decoded.raw], [...padded.subarray(7, 67)]);
  const corrupt = frame([1, 0, 0]); corrupt[22]++;
  assert.throws(() => decodeFrame(corrupt), /sequence or flags disagree/);
  const flags = frame([1, 0, 0]); flags[41] = 0x0f;
  assert.throws(() => decodeFrame(flags), /sequence or flags disagree/);
  const version = frame([1, 0, 0]); version[20] = 0x22;
  assert.throws(() => decodeFrame(version), /received version: 2/);
});

test('multi-frame pages strip A2 headers and support mixed per-frame scales and nonzero offsets', () => {
  const input = page({ total: 4 });
  const bytes = new Uint8Array(input.buffer);
  [frame([3, 4, 0], 15, 0), frame([400, -400, 0], 31, 1), frame([70, 0, 0], 29, 2), frame([0, 0, 1], 31, 3)]
    .forEach((f, i) => bytes.set(f, 16 + i * 60));
  const padded = new Uint8Array(270); padded.set(bytes, 5);
  const frames = decodePage(padded.subarray(5, 261), { sessionId: 7, first: 0, total: 4 });
  assert.deepEqual(frames.map(f => accelerationReading(f).magnitudeG), [5, Math.hypot(400, -400), null, 1]);
});

test('swing peak includes only valid in-window measurements from the same session/connection', () => {
  const samples = [decodeFrame(frame([3, 4, 0], 15, 1, 1010)), decodeFrame(frame([400, 0, 0], 31, 2, 1020)),
    decodeFrame(frame([400, 400, 400], 29, 3, 1030)), decodeFrame(frame([400, 400, 400], 31, 4, 999)),
    { ...decodeFrame(frame([400, 400, 400], 31, 5, 1040)), sessionId: 6 },
    { ...decodeFrame(frame([400, 400, 400], 31, 6, 1050)), connectionId: 2 }];
  const summary = summarizeSwingAcceleration({ ...session(samples), connectionId: 1 });
  assert.equal(summary.sessionId, 5);
  assert.equal(summary.peakAccelerationG, 400);
  assert.equal(summary.peakAccelerationMps2, 400 * STANDARD_GRAVITY);
  assert.equal(summary.peakAxG, 400); assert.equal(summary.peakAyG, 0); assert.equal(summary.peakAzG, 0);
  assert.equal(summary.peakTimestampMs, 1020); assert.equal(summary.peakSequence, 2);
  assert.equal(summary.validFrames, 2); assert.equal(summary.unavailableFrames, 1); assert.equal(summary.excludedFrames, 3);
});

test('empty/all-unavailable sessions have null peaks; mixed session history and MCU rollover stay independent', () => {
  for (const samples of [[], [decodeFrame(frame([400, 0, 0], 29))]]) {
    const result = summarizeSwingAcceleration(session(samples));
    assert.equal(result.available, false); assert.equal(result.peakAccelerationG, null);
    assert.equal(result.peakSequence, null); assert.equal(result.unavailableFrames, samples.length);
  }
  const history = [session([decodeFrame(frame([3, 4, 0], 15))]), { ...session([decodeFrame(frame([400, 0, 0], 31))]), sessionId: 6 }];
  assert.deepEqual(JSON.parse(JSON.stringify(history)).map(s => summarizeSwingAcceleration(s).peakAccelerationG), [5, 400]);
  assert.equal(summarizeSwingAcceleration({ ...session([decodeFrame(frame([0, 0, 1], 31, 0, 4))]), microcontrollerStartMs: 0xfffffff0 }).validFrames, 1);
});

test('CSV and JSON export correct units, encoding, unavailable values and retained peak identity', () => {
  const saved = session([decodeFrame(frame([400, -400, 0], 31)), decodeFrame(frame([80, 0, 0], 29, 43))]);
  const [headers, ...rows] = sessionCsv(saved).trim().split('\r\n').map(row => row.split(','));
  const column = name => headers.indexOf(name);
  assert.equal(rows[0][column('accel_x_g')], '400');
  assert.equal(rows[0][column('accel_y_g')], '-400');
  assert.equal(rows[0][column('accel_counts_per_g')], '50');
  assert.equal(rows[1][column('accel_x_g')], '');
  assert.equal(rows[1][column('accel_magnitude_g')], '');
  assert.equal(rows[1][column('accel_valid')], 'false');
  const exported = JSON.parse(JSON.stringify(sessionMetadata(saved)));
  assert.equal(exported.accelerationSummary.peakSequence, 42);
  assert.equal(exported.accelerationSummary.peakAccelerationG, Math.hypot(400, -400));
  assert.equal(exported.accelerationSummary.includesGravity, true);
});
