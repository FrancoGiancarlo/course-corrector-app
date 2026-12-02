import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveRecorder } from '../src/archiveRecorder.js';
import { ArchiveService } from '../src/archiveService.js';
import { firmware } from './archiveFixtures.mjs';
import { FakeClock } from './fakeClock.mjs';
import { decodeImpactMetadata, decodeImpactEvent } from '../src/archiveService.js';
import { impactMetadata, impactEvent } from './impactFixtures.mjs';

function harness(options = {}) {
  const clock = new FakeClock(), mock = firmware(options), saved = [], captures = [];
  const client = { state: { status: 'connected', operatingMode: 'archive', connectionId: 1, failedReads: 0 },
    getSnapshot() { return this.state; }, update(patch) { Object.assign(this.state, patch); },
    subscribeConnection: () => () => {}, subscribeSwingEvents: () => () => {} };
  client.archive = new ArchiveService(mock.control, mock.data, { current: () => mock.connected, sleep: async () => {}, onFailure: () => client.state.failedReads++ });
  const recorder = new ArchiveRecorder({ environment: clock.environment, list: async () => [],
    persist: async s => { if (options.failSave) throw new Error('Disk full'); saved.push(structuredClone(s)); },
    captureVideo: () => {
      let resolve;
      const done = new Promise(yes => { resolve = yes; });
      const capture = { done, stop() { resolve({ errors: [], blob: new Blob(['video']), durationMs: 5000 }); }, dispose() {} };
      captures.push(capture); return capture;
    },
  });
  const detach = recorder.attach(client);
  const start = (id = 7) => recorder.onEvent({ type: 'SWING_START', mode: 'archive', sessionId: id, uptimeMs: 1000, connectionId: 1, sensorDurationMs: 2000, targetHz: 200, receivedAt: 1234, receivedMonoMs: clock.ms });
  return { clock, mock, client, recorder, detach, saved, captures, start, options };
}
test('persist committed raw/decoded archive before ACK, with independent video and state transitions', async () => {
  const h = harness(); await h.recorder.loaded; h.start(); h.start();
  assert.equal(h.captures.length, 1);
  const states = []; h.recorder.subscribe(() => states.push(h.recorder.getSnapshot().state));
  const write = h.mock.control.writeValueWithResponse;
  h.mock.control.writeValueWithResponse = async bytes => {
    if (bytes[0] === 3) {
      assert.equal(h.saved.at(-1).measurements.length, 400);
      assert.equal(h.saved.at(-1).measurements[0].raw.length, 60);
      assert.equal(h.saved.at(-1).transfer.acknowledged, false);
      assert.equal(h.saved.at(-1).videoStatus, 'VIDEO_RECORDING');
    }
    await write(bytes);
  };
  await h.recorder.runRecovery(h.client.archive, await h.client.archive.metadata());
  const s = h.recorder.records[0].session;
  assert.equal(s.transfer.acknowledged, true); assert.equal(s.status, 'WAITING_FOR_VIDEO');
  assert.deepEqual(states.filter((v, i) => v !== states[i - 1]).slice(0, 5), ['RETRIEVING_ARCHIVE', 'VALIDATING_DATA', 'SAVING_SESSION', 'ACKNOWLEDGING_SESSION', 'COMPLETE']);
  h.captures[0].stop(); await h.clock.flush(); await h.recorder.records[0].writes;
  assert.equal(s.status, 'COMPLETE'); assert.equal(h.saved.at(-1).video.blob.size, 5);
  h.detach();
});

test('late impacts enrich and persist acknowledged swings without recapturing video or changing measurements', async () => {
  const h = harness(); await h.recorder.loaded; h.start();
  await h.recorder.runRecovery(h.client.archive, await h.client.archive.metadata());
  const record = h.recorder.records[0], original = record.session.measurements;
  const event = { ...decodeImpactEvent(impactEvent()), bootId: 123, key: '123:1' };
  const snapshot = { status: 'supported', connectionId: 1, metadata: decodeImpactMetadata(impactMetadata()), events: [event], error: '' };
  h.recorder.onImpacts(snapshot); await record.writes;
  assert.equal(record.session.impacts.length, 1); assert.equal(record.session.impacts[0].onsetMs, 100.123);
  assert.equal(record.session.measurements, original); assert.equal(h.captures.length, 1);
  assert.equal(h.saved.at(-1).impacts[0].key, '123:1');
  const savedCount = h.saved.length; h.recorder.onImpacts(snapshot); await record.writes;
  assert.equal(h.saved.length, savedCount);
  const saved = h.saved.at(-1); h.detach();
  const next = new ArchiveRecorder({ environment: h.clock.environment, list: async () => [saved], persist: async s => h.saved.push(structuredClone(s)) });
  const detach = next.attach(h.client); await next.loaded;
  next.onImpacts({ ...snapshot, connectionId: 2, events: [event, { ...event, key: '123:2', eventId: 2 }] });
  await next.records[0].writes;
  assert.equal(h.saved.at(-1).impacts.length, 2); assert.equal(h.saved.at(-1).impactBootId, 123);
  next.onImpacts({ ...snapshot, metadata: { ...snapshot.metadata, bootId: 456 } });
  assert.equal(next.records[0].session.impactBootId, 123); detach();
});
test('failed persistence never ACKs, retry preserves all 390 frames with 97.5% acquisition', async () => {
  const h = harness({ captured: 390, failSave: true });
  await h.recorder.loaded;
  const meta = await h.client.archive.metadata();
  await assert.rejects(h.recorder.runRecovery(h.client.archive, meta), /Disk full/);
  assert.equal(h.mock.ack, false); assert.equal(h.recorder.state, 'ERROR');
  h.options.failSave = false;
  await h.recorder.retry();
  const s = h.recorder.records[0].session;
  assert.equal(s.measurements.length, 390); assert.equal(s.acquisition.completeness, 97.5);
  assert.equal(s.transfer.completeness, 100); assert.equal(s.validation.endToEndCompleteness, 97.5);
  assert.equal(s.valid, false); assert.equal(h.mock.ack, true); assert.equal(s.persisted, true);
  h.detach();
});
test('missing START and END recover through metadata without fabricated video timing', async () => {
  const h = harness(); await h.recorder.poll();
  const s = h.recorder.records[0].session;
  assert.equal(h.captures.length, 0); assert.equal(s.applicationStartMs, null);
  assert.equal(s.videoStatus, 'VIDEO_UNAVAILABLE'); assert.equal(s.events.startMissing, true); assert.equal(s.events.endMissing, true);
  assert.equal(s.measurements.length, 400); assert.equal(h.mock.ack, true);
  h.detach();
});
test('no page reads during capture; lost END is recovered after physical capture window', async () => {
  const h = harness(); h.start();
  await h.recorder.poll(); assert.equal(h.mock.log.length, 0);
  h.clock.ms = 2250;
  await h.recorder.poll(); assert.equal(h.mock.ack, true);
  assert.equal(h.recorder.records[0].session.events.endMissing, true);
  h.detach();
});
test('overlapping swing never replaces a recording; duplicate END does not re-retrieve', async () => {
  const h = harness(); h.start(); h.start(8);
  assert.equal(h.captures.length, 1); assert.equal(h.recorder.records[1].session.videoStatus, 'VIDEO_UNAVAILABLE');
  assert.match(h.recorder.records[1].session.errors[0], /overlaps/);
  h.detach();
});
test('failed ACK response is confirmed by later metadata only after durable data exists', async () => {
  const h = harness(); const read = h.mock.data.readValue;
  h.mock.data.readValue = async () => { const v = await read(); if (v.getUint8(0) === 0xa3) throw new Error('ACK response lost'); return v; };
  await assert.rejects(h.recorder.runRecovery(h.client.archive, await h.client.archive.metadata()), /ACK response lost/);
  assert.equal(h.mock.ack, true); assert.equal(h.recorder.records[0].session.transfer.acknowledged, false);
  await h.recorder.retry();
  assert.equal(h.recorder.records[0].session.transfer.acknowledged, true);
  assert.equal(h.saved.at(-1).transfer.acknowledged, true);
  h.detach();
});
test('unmount or disconnect during persistence prevents acknowledgment', async () => {
  for (const action of ['unmount', 'disconnect']) {
    const h = harness();
    h.recorder.persist = async () => { if (action === 'unmount') h.detach(); else h.mock.connected = false; };
    await assert.rejects(h.recorder.runRecovery(h.client.archive, await h.client.archive.metadata()));
    assert.equal(h.mock.ack, false); h.detach();
  }
});
test('aborted acquisition is reported and never requested as pages or acknowledged', async () => {
  const h = harness({ state: 3, captured: 100 }); await h.recorder.poll();
  assert.equal(h.recorder.state, 'ERROR'); assert.equal(h.mock.ack, false);
  assert.equal(h.mock.log.some(x => x[0] === 'write' && x[1] === 2), false);
  assert.equal(h.saved[0].sensorStatus, 'aborted'); h.detach();
});
test('reload restores sensor-only sessions and marks interrupted video unavailable', async () => {
  const h = harness(); h.start(); await h.recorder.runRecovery(h.client.archive, await h.client.archive.metadata());
  const saved = h.saved.at(-1); h.detach();
  const next = new ArchiveRecorder({ environment: h.clock.environment, list: async () => [saved] });
  const detach = next.attach(h.client); await next.loaded;
  const s = next.records[0].session;
  assert.equal(s.videoStatus, 'VIDEO_UNAVAILABLE'); assert.equal(s.measurements.length, 400);
  assert.equal(s.id, saved.id); detach();
});

test('v4 and v5 full archives persist acceleration summaries before ACK and coexist after reload', async () => {
  const history = [];
  for (const flags of [15, 31, 29]) {
    const h = harness({ flags }); await h.recorder.loaded;
    const write = h.mock.control.writeValueWithResponse;
    h.mock.control.writeValueWithResponse = async bytes => {
      if (bytes[0] === 3) {
        assert.equal(h.saved.at(-1).accelerationSummary.totalFrames, 400);
        assert.equal(h.saved.at(-1).accelerationSummary.validFrames, flags === 29 ? 0 : 400);
      }
      return write(bytes);
    };
    await h.recorder.runRecovery(h.client.archive, await h.client.archive.metadata());
    const saved = h.saved.at(-1);
    saved.id = `history-${flags}`;
    assert.equal(saved.accelerationSummary.peakAccelerationG, flags === 29 ? null : Math.hypot(flags === 31 ? -0.2 : -0.1, 0, flags === 31 ? 2 : 1));
    assert.equal(h.mock.ack, true);
    history.push(saved); h.detach();
  }
  // Older records did not have derived summaries. Derive them without re-scaling g.
  delete history[0].accelerationSummary;
  const h = harness(); h.detach();
  const next = new ArchiveRecorder({ environment: h.clock.environment, list: async () => structuredClone(history) });
  const detach = next.attach(h.client); await next.loaded;
  assert.deepEqual(next.records.map(r => r.session.accelerationSummary.validFrames), [400, 400, 0]);
  assert.equal(next.records[0].session.accelerationSummary.peakAccelerationG, Math.hypot(-0.1, 0, 1));
  assert.equal(next.records[1].session.accelerationSummary.peakAccelerationG, Math.hypot(-0.2, 0, 2));
  assert.equal(next.records[2].session.accelerationSummary.unavailableFrames, 400);
  detach();
});

test('slow archive transfer outlives completed video without losing its Blob or acknowledging early', async () => {
  const h = harness(); h.start();
  const meta = await h.client.archive.metadata();
  const retrieve = h.client.archive.retrieve.bind(h.client.archive);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  h.client.archive.retrieve = async (...args) => { await pending; return retrieve(...args); };
  const recovery = h.recorder.runRecovery(h.client.archive, meta);
  h.clock.ms = 5000; h.captures[0].stop();
  await h.clock.flush(); await h.recorder.records[0].writes;
  assert.equal(h.saved.at(-1).videoStatus, 'VIDEO_COMPLETE');
  assert.equal(h.saved.at(-1).sensorPersisted, false); assert.equal(h.mock.ack, false);
  h.clock.ms = 8000; release(); await recovery;
  assert.equal(h.saved.at(-1).measurements.length, 400);
  assert.equal(h.saved.at(-1).video.blob.size, 5);
  assert.equal(h.saved.at(-1).status, 'COMPLETE');
  const writes = h.saved.length;
  await h.recorder.poll(); await h.recorder.poll();
  assert.equal(h.saved.length, writes, 'acknowledged archives must not be rewritten each poll');
  h.detach();
});

test('failed later page retains earlier validated raw frames and is not acknowledged', async () => {
  const h = harness();
  const page = h.client.archive.page.bind(h.client.archive);
  h.client.archive.page = async (id, first, total) => {
    if (first === 4) throw new Error('Page unavailable');
    return page(id, first, total);
  };
  await assert.rejects(h.recorder.runRecovery(h.client.archive, await h.client.archive.metadata()), /Page unavailable/);
  assert.equal(h.recorder.records[0].session.measurements.length, 4);
  assert.equal(h.recorder.records[0].session.measurements[0].raw.length, 60);
  assert.equal(h.mock.ack, false); h.detach();
});
