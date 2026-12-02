import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveService, decodeImpactMetadata, decodeImpactEvent, positiveVolts } from '../src/archiveService.js';
import { ImpactArchive, alignImpact, applyImpacts, impactOffsetMs, impactVideoTimeMs, impactFlagLabels } from '../src/impactDetection.js';
import { impactMetadata, impactEvent, impactError } from './impactFixtures.mjs';
import { firmware } from './archiveFixtures.mjs';

function harness() {
  const mock = firmware();
  const originalWrite = mock.control.writeValueWithResponse, originalRead = mock.data.readValue;
  let command;
  mock.meta = () => impactMetadata(); mock.event = id => impactEvent({ id });
  mock.control.writeValueWithResponse = async bytes => { command = bytes.slice(); await originalWrite(bytes); };
  mock.data.readValue = async () => {
    const old = await originalRead();
    return command[0] === 5 ? mock.meta() : command[0] === 6 ? mock.event(new DataView(command.buffer).getUint32(1, true)) : old;
  };
  const archive = new ArchiveService(mock.control, mock.data, { sleep: async () => {}, current: () => mock.connected });
  return { mock, archive, impacts: new ImpactArchive(archive) };
}
test('64-byte metadata decodes firmware thresholds, masks, counters and all channel peaks', () => {
  const m = decodeImpactMetadata(impactMetadata());
  assert.deepEqual([m.bootId, m.oldestId, m.newestId, m.count, m.capacity], [123, 1, 2, 2, 128]);
  assert.deepEqual([m.triggerCounts, m.releaseCounts, m.quietUs, m.refractoryUs, m.validFrames, m.invalidFrames, m.enabledMask, m.confirmSamples, m.state], [411, 177, 2000, 20000, 18000, 3, 255, 2, 1]);
  assert.deepEqual(m.peakCounts, [100, 101, 102, 103, 104, 105, 106, 107]);
  assert.equal(positiveVolts(m.triggerCounts), 411 * 5 / 32768);
  assert.equal(decodeImpactMetadata(impactMetadata({ count: 0 })).oldestId, 0);
  assert.equal(decodeImpactMetadata(impactMetadata({ oldestId: 0xffffffff })).newestId, 1);
});
test('event decoder retains exact u64 timestamps, unsigned peaks and physical channel order', () => {
  const onset = 9007199254740993123n;
  const view = impactEvent({ onset }); view.setUint16(40, 65535, true);
  const e = decodeImpactEvent(view, 1);
  assert.equal(e.onsetUs, onset.toString()); assert.equal(e.peakUs, (onset + 255n).toString());
  assert.equal(e.endUs, (onset + 2100n).toString()); assert.equal(e.peakCounts[0], 65535);
  assert.deepEqual(e.peakCounts.slice(1), [501, 502, 503, 504, 505, 506, 507]);
  assert.deepEqual([e.samples, e.maxGapUs, e.channelMask, e.strongestChannel, e.enabledMask, e.triggerCounts, e.releaseCounts], [40, 333, 255, 8, 255, 411, 177]);
  assert.equal(impactFlagLabels(e.flags).length, 4); assert.doesNotThrow(() => JSON.stringify(e));
  const padded = new Uint8Array(70); padded.set(new Uint8Array(view.buffer), 3);
  assert.deepEqual(decodeImpactEvent(padded.subarray(3, 67)), e);
});
test('decoders reject truncation, versions, bad types/IDs, invalid masks and backwards times', () => {
  for (const decode of [decodeImpactMetadata, decodeImpactEvent]) {
    for (const length of [0, 3, 20, 63, 65]) assert.throws(() => decode(new DataView(new ArrayBuffer(length))));
    for (const status of [1, 2, 3]) assert.throws(() => decode(impactError(status)), e => e.status === status);
  }
  for (const [offset, value] of [[0, 0xa5], [1, 2], [3, 16], [4, 0], [56, 0], [57, 9], [58, 0], [59, 1]]) {
    const v = impactEvent(); v.setUint8(offset, value); assert.throws(() => decodeImpactEvent(v));
  }
  assert.throws(() => decodeImpactEvent(impactEvent(), 2), /ID mismatch/);
  assert.throws(() => decodeImpactEvent(impactEvent({ peak: 1n })), /Invalid/);
  assert.throws(() => decodeImpactEvent(impactEvent({ end: 1n })), /Invalid/);
  const bad = impactMetadata(); bad.setUint16(20, 129, true); assert.throws(() => decodeImpactMetadata(bad));
});
test('commands 5/6 share write/read serialization with all swing commands and retries', async () => {
  const { mock, archive } = harness(); mock.failReads = 1;
  await Promise.all([archive.impactMetadata(), archive.page(7, 0, 400), archive.impactEvent(2), archive.metadata(), archive.setMode(1), archive.acknowledge(7)]);
  assert.ok(mock.log.every((entry, i) => entry[0] === (i % 2 ? 'read' : 'write')));
  assert.deepEqual(mock.log.find(e => e[1] === 6), ['write', 6, 2, 0, 0, 0]);
  assert.equal(mock.log.filter(e => e[1] === 5).length, 2);
});
test('polling deduplicates by boot and ID, coalesces refreshes and resets after reboot', async () => {
  const { mock, impacts } = harness();
  const first = impacts.refresh(); assert.equal(impacts.refresh(), first); await first;
  await impacts.refresh();
  assert.equal(mock.log.filter(e => e[1] === 6).length, 2);
  mock.meta = () => impactMetadata({ bootId: 456 });
  const next = await impacts.refresh();
  assert.deepEqual(next.events.map(e => e.key), ['456:1', '456:2']);
  assert.equal(mock.log.filter(e => e[1] === 6).length, 4);
});
test('missing overwritten records refresh bounds and ID wrap skips zero', async () => {
  const { mock, impacts } = harness(); let moved = false;
  mock.meta = () => impactMetadata({ oldestId: moved ? 3 : 1, overwritten: moved ? 2 : 0 });
  mock.event = id => { if (id === 1) { moved = true; return impactError(2); } return impactEvent({ id }); };
  const result = await impacts.refresh();
  assert.equal(result.status, 'supported'); assert.equal(result.metadata.overwritten, 2);
  assert.deepEqual(result.events.map(e => e.eventId), [3, 4]);
  mock.meta = () => impactMetadata({ oldestId: 0xffffffff, bootId: 456 }); mock.event = id => impactEvent({ id });
  assert.deepEqual((await impacts.refresh()).events.map(e => e.eventId), [0xffffffff, 1]);
});
test('boot change during record reads never labels new records with the previous boot', async () => {
  const { mock, impacts } = harness(); let reads = 0;
  mock.meta = () => impactMetadata({ bootId: ++reads === 1 ? 123 : 456 });
  assert.deepEqual((await impacts.refresh()).events.map(e => e.key), ['456:1', '456:2']);
});
test('old firmware is probed once; truncation, busy and disconnect do not disable swing archive', async () => {
  const { mock, archive, impacts } = harness(); mock.meta = () => impactError(1);
  assert.equal((await impacts.refresh()).status, 'unsupported');
  await impacts.refresh(); assert.equal(mock.log.filter(e => e[1] === 5).length, 1);
  assert.equal((await archive.metadata()).sessionId, 7);
  const h = harness(); h.mock.meta = () => new DataView(impactMetadata().buffer, 0, 20);
  assert.equal((await h.impacts.refresh()).status, 'error'); assert.match(h.impacts.snapshot.error, /long-read/);
  let busy = true; h.mock.meta = () => { if (busy) { busy = false; return impactError(3); } return impactMetadata(); };
  assert.equal((await h.impacts.refresh()).status, 'supported');
  h.mock.connected = false; const length = h.mock.log.length;
  assert.equal((await h.impacts.refresh()).status, 'error'); assert.equal(h.mock.log.length, length);
});
test('firmware timing preserves submilliseconds, overlap before start and u32 wrap at long uptime', () => {
  const session = { impactBootId: 123, microcontrollerStartMs: 0xfffffff0, sensorDurationMs: 2000 };
  const onset = (7n * 0x100000000n + 0xfffffff0n + 25n) * 1000n + 123n;
  const event = { ...decodeImpactEvent(impactEvent({ onset })), bootId: 123 };
  const aligned = alignImpact(event, session);
  assert.equal(aligned.onsetMs, 25.123); assert.equal(aligned.peakMs, 25.378);
  assert.ok(Math.abs(aligned.durationMs - 2.1) < 1e-10);
  const before = BigInt(session.microcontrollerStartMs) * 1000n - 1000n;
  const overlap = alignImpact({ ...event, ...decodeImpactEvent(impactEvent({ onset: before })) }, session);
  assert.equal(overlap.onsetMs, -1); assert.equal(overlap.visibleStartMs, 0); assert.equal(overlap.visibleEndMs, 1.1);
  assert.equal(impactOffsetMs('999999', 1000), -0.0010000000000000009);
  assert.equal(alignImpact({ ...event, bootId: 456 }, session), null);
  assert.equal(alignImpact(event, { ...session, microcontrollerStartMs: 20000 }), null);
  assert.equal(alignImpact(event, { ...session, sensorDurationMs: 10 }), null);
});
test('session merging preserves retrieved overwritten events and rejects another boot or connection', () => {
  const h = { connectionId: 1, microcontrollerStartMs: 1000, sensorDurationMs: 2000 };
  const event = { ...decodeImpactEvent(impactEvent()), bootId: 123, key: '123:1' };
  const snapshot = { connectionId: 1, status: 'supported', metadata: decodeImpactMetadata(impactMetadata()), events: [event], error: '' };
  assert.equal(applyImpacts(h, snapshot), true); assert.equal(applyImpacts(h, snapshot), false);
  assert.equal(h.impacts.length, 1);
  applyImpacts(h, { ...snapshot, events: [], metadata: { ...snapshot.metadata, overwritten: 128 } });
  assert.equal(h.impacts.length, 1);
  assert.equal(applyImpacts({ connectionId: 3 }, snapshot), false);
  applyImpacts(h, { ...snapshot, connectionId: 2 }); // Same boot can enrich a saved swing on reconnect.
  assert.equal(h.impacts.length, 1);
  assert.equal(applyImpacts(h, { ...snapshot, metadata: { ...snapshot.metadata, bootId: 456 } }), false);
  assert.equal(JSON.parse(JSON.stringify(h)).impacts[0].onsetUs, '1100123');
});
test('video mapping uses existing receipt/recorder origin only, never impact delivery time', () => {
  const session = { startReceivedMonoMs: 100, video: { recorderStartMonoMs: 120 }, videoDurationMs: 5000 };
  assert.equal(impactVideoTimeMs(session, 100.123), 80.12299999999999);
  assert.equal(impactVideoTimeMs(session, 10), null);
  assert.equal(impactVideoTimeMs(session, 6000), null);
  assert.equal(impactVideoTimeMs({ ...session, startReceivedMonoMs: null }, 500), null);
  assert.equal(impactVideoTimeMs({ ...session, video: {} }, 500), null);
});
