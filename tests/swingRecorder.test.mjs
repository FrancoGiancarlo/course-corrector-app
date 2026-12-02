import test from 'node:test';
import assert from 'node:assert/strict';
import { SwingRecorder } from '../src/swingRecorder.js';
import { sessionCsv, sessionMetadata } from '../src/swingExport.js';
import { FakeClock } from './fakeClock.mjs';
import { decodeImpactMetadata, decodeImpactEvent } from '../src/archiveService.js';
import { impactMetadata, impactEvent } from './impactFixtures.mjs';

function harness({ cameraError = false, storageError = false } = {}) {
  const clock = new FakeClock();
  const captures = [], saved = [];
  const engine = new SwingRecorder({ environment: clock.environment,
    captureVideo() {
      const start = clock.ms;
      let resolve;
      const done = new Promise(yes => { resolve = yes; });
      const finish = error => resolve({ blob: cameraError ? null : new Blob(['video'], { type: 'video/webm' }),
        durationMs: clock.ms - start, requestedMonoMs: start, actualStartMonoMs: start,
        stoppedMonoMs: clock.ms, errors: error ? [error] : [] });
      const timer = clock.environment.setTimeout(() => finish(cameraError ? 'Camera unavailable' : null), cameraError ? 0 : 5000);
      const capture = { done, stop(reason) { clock.environment.clearTimeout(timer); finish(reason); }, dispose() { this.stop('Unmounted'); } };
      captures.push(capture);
      return capture;
    },
    async persistVideo(clip) { if (storageError) throw new Error('Library full'); saved.push(structuredClone(clip)); },
  });
  const client = { getSnapshot: () => ({ status: 'connected', connectionId: 1 }),
    subscribeTelemetry: () => () => {}, subscribeSwingEvents: () => () => {}, subscribeConnection: () => () => {} };
  const detach = engine.attach(client);
  const event = (type, id, uptimeMs, extra = {}) => engine.onEvent({ type, sessionId: id, uptimeMs, connectionId: 1,
    receivedAt: 100000 + clock.ms, receivedMonoMs: clock.ms, ...extra });
  return { clock, engine, captures, saved, detach,
    start(id = 1, uptime = 1000) { event('SWING_START', id, uptime, { sensorDurationMs: 2000, targetHz: 200 }); },
    end(id = 1, uptime = 3000, queued = 400, missed = 0) { event('SWING_END', id, uptime, { queuedSamples: queued, missedSamples: missed }); },
    sample(seq, uptimeMs, flags = 15, connectionId = 1) {
      engine.onSample({ seq: seq & 65535, uptimeMs: uptimeMs >>> 0, flags, connectionId, receivedAt: 100000 + clock.ms,
        receivedMonoMs: clock.ms, adc: flags & 1 ? [0, -1, 2, 3, 4, 5, 6, 7] : null,
        accel: flags & 2 ? { x: 0, y: 0, z: 1 } : null, gyro: flags & 4 ? { x: 1, y: 2, z: 3 } : null,
        benchmark: { sps: 82000, valid: 82000, errors: 0, ageMs: 500 } });
    },
  };
}

test('400 snapshots are retained at 200 Hz; END at 2s does not stop video before 5s', async () => {
  const h = harness();
  h.start();
  let renders = 0;
  h.engine.subscribe(() => renders++);
  for (let i = 0; i < 400; i++) { h.sample(i, 1000 + i * 5); await h.clock.advance(5); }
  h.end();
  await h.clock.advance(250);
  const s = h.engine.records[0].session;
  assert.equal(s.measurements.length, 400);
  assert.equal(s.receivedHz, 200);
  assert.equal(s.effectiveSensorHz, 200);
  assert.equal(s.sensorStatus, 'finished');
  assert.equal(s.videoStatus, 'recording');
  assert.equal(h.engine.state, 'RECORDING_VIDEO');
  assert.equal(h.saved.length, 0);
  assert.ok(renders < 30);
  await h.clock.advance(2749);
  assert.equal(s.videoStatus, 'recording');
  await h.clock.advance(1);
  assert.equal(s.videoDurationMs, 5000);
  assert.equal(s.status, 'COMPLETE');
  assert.equal(s.valid, true);
  assert.equal(h.saved.length, 1);
  assert.equal(h.saved[0].swingSession.measurements.length, 400);
  await h.clock.advance(1000);
  assert.equal(h.engine.state, 'READY');
  h.detach();
});

test('late legacy impacts update clip metadata without adding a second video or restarting capture', async () => {
  const h = harness(), updates = [];
  h.engine.persistImpacts = async session => updates.push(structuredClone(session));
  h.start(); h.end(); await h.clock.advance(5000);
  const snapshot = { connectionId: 1, status: 'supported', metadata: decodeImpactMetadata(impactMetadata()),
    events: [{ ...decodeImpactEvent(impactEvent()), bootId: 123, key: '123:1' }], error: '' };
  h.engine.onImpacts(snapshot); await h.engine.records[0].impactWrite;
  assert.equal(updates.length, 1); assert.equal(updates[0].impacts[0].peakMs, 100.378);
  assert.equal(h.saved.length, 1); assert.equal(h.captures.length, 1);
  h.engine.onImpacts(snapshot); await h.engine.records[0].impactWrite;
  assert.equal(updates.length, 1); h.detach();
});

test('missing samples, sequence rollover, duplicate snapshots and firmware drops stay distinct', async () => {
  const h = harness();
  h.start();
  for (const i of [0, 1, 3]) { h.sample(65534 + i, 1000 + i * 5); h.sample(65534 + i, 1000 + i * 5); await h.clock.advance(5); }
  h.sample(100, 999); h.sample(101, 3000); // Outside MCU window.
  h.end(1, 3000, 398, 2);
  await h.clock.advance(5000);
  const s = h.engine.records[0].session;
  assert.equal(s.receivedSampleCount, 3);
  assert.equal(s.missingSampleCount, 397);
  assert.equal(s.firmwareMissedSamples, 2);
  assert.equal(s.transportMissingSamples, 395);
  assert.equal(s.sequenceGaps, 1);
  assert.equal(s.status, 'ERROR');
  assert.equal(s.videoDurationMs, 5000);
  h.detach();
});

test('duplicate events do not restart recordings and overlapping videos retain separate IDs', async () => {
  const h = harness();
  h.start(); h.start();
  h.sample(1, 1000);
  await h.clock.advance(2000); h.end(); h.end();
  await h.clock.advance(500); h.start(2, 3500); h.sample(2, 3500);
  assert.equal(h.captures.length, 2);
  await h.clock.advance(2000); h.end(2, 5500);
  await h.clock.advance(500);
  assert.equal(h.engine.records[0].session.videoStatus, 'finished');
  assert.equal(h.engine.records[1].session.videoStatus, 'recording');
  await h.clock.advance(2500);
  assert.equal(h.saved.length, 2);
  assert.notEqual(h.saved[0].id, h.saved[1].id);
  assert.equal(h.saved[1].swingSession.measurements[0].uptimeMs, 3500);
  h.detach();
});

test('late END after video completion, telemetry callback reordering and MCU rollover', async () => {
  const h = harness();
  h.sample(65535, 0xfffffff0); // Arrives just before START on the other characteristic.
  h.start(1, 0xfffffff0);
  h.sample(0, 4);
  await h.clock.advance(5000);
  assert.equal(h.saved.length, 0);
  h.end(1, (0xfffffff0 + 2000) >>> 0, 400, 0);
  h.sample(1, 9); // Accepted during bounded drain after END.
  await h.clock.advance(250);
  const s = h.engine.records[0].session;
  assert.equal(s.actualSensorDurationMs, 2000);
  assert.deepEqual(s.measurements.map(x => x.relativeMs), [0, 20, 25]);
  assert.equal(h.saved.length, 1);
  h.detach();
});

test('lost END times out without losing data or extending the video', async () => {
  const h = harness();
  h.start(); h.sample(1, 1000);
  await h.clock.advance(32000);
  const s = h.engine.records[0].session;
  assert.equal(s.sensorStatus, 'incomplete');
  assert.equal(s.videoDurationMs, 5000);
  assert.equal(s.complete, false);
  assert.equal(s.firmwareMissedSamples, null);
  assert.match(s.errors.join(' '), /Timed out/);
  assert.equal(h.saved.length, 1);
  h.detach();
});

test('disconnection closes sensors but video continues; reconnect isolates sessions after reboot', async () => {
  const h = harness();
  h.start(); h.sample(1, 1000);
  h.engine.onConnection({ status: 'disconnected', connectionId: 1 });
  h.engine.onConnection({ status: 'connected', connectionId: 2 });
  h.engine.onEvent({ type: 'SWING_START', sessionId: 1, uptimeMs: 10, sensorDurationMs: 2000, targetHz: 200,
    connectionId: 2, receivedAt: 1234, receivedMonoMs: 0 });
  h.sample(2, 15, 15, 2);
  await h.clock.advance(5000);
  assert.equal(h.engine.records[0].session.measurements.length, 1);
  assert.match(h.engine.records[0].session.errors.join(' '), /disconnected/);
  assert.equal(h.engine.records[1].session.measurements.length, 1);
  assert.equal(h.captures.length, 2);
  h.detach();
  assert.equal(h.clock.tasks.size, 0);
});

test('missing camera and full storage preserve exportable sensor data', async () => {
  for (const options of [{ cameraError: true }, { storageError: true }]) {
    const h = harness(options);
    h.start(); h.sample(1, 1000, 4); h.end();
    await h.clock.advance(5000);
    const s = h.engine.records[0].session;
    assert.equal(s.measurements.length, 1);
    assert.equal(s.invalidSensorSnapshots, 1);
    assert.equal(s.videoStorageId, null);
    if (options.storageError) assert.match(s.storageError, /Library full/);
    const csv = sessionCsv(s).trim().split('\r\n');
    assert.equal(csv.length, 2);
    assert.equal(csv[0].split(',').length, csv[1].split(',').length);
    assert.match(csv[0], /AIN1_Strain7_raw/);
    const metadata = sessionMetadata(s);
    assert.equal(metadata.measurements, undefined);
    assert.equal(metadata.video?.blob, undefined);
    assert.equal(metadata.exportedSampleCount, 1);
    assert.equal(metadata.clockDomains.synchronized, false);
    h.detach();
  }
});

test('orphan ends, malformed start sizes and new start without END are visible', async () => {
  const h = harness();
  h.end();
  assert.match(h.engine.notice, /without SWING_START/);
  h.start(); h.sample(1, 1000);
  h.start(2, 3500);
  assert.match(h.engine.records[0].session.errors.join(' '), /before SWING_END/);
  h.engine.onEvent({ type: 'SWING_START', sessionId: 3, connectionId: 1, sensorDurationMs: 0xffffffff, targetHz: 200 });
  assert.match(h.engine.notice, /Unsupported/);
  h.detach();
  await h.clock.flush();
  assert.equal(h.saved.length, 0);
  assert.equal(h.clock.tasks.size, 0);
});
