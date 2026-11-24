import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveService, decodeMetadata, decodePage, validateArchive } from '../src/archiveService.js';
import { metadata, page, firmware } from './archiveFixtures.mjs';

const expected = { sessionId: 7, first: 0, total: 400 };
test('firmware metadata fields, flags, lengths, versions and status', () => {
  assert.deepEqual(decodeMetadata(metadata({ flags: 3 })), { sessionId: 7, startMs: 1000, endMs: 3000, captured: 400, expected: 400, state: 2, archiveOnly: true, acknowledged: true });
  for (const [offset, value] of [[0, 0xa2], [1, 2], [2, 3], [20, 4], [3, 4]]) {
    const v = metadata(); v.setUint8(offset, value); assert.throws(() => decodeMetadata(v));
  }
  for (const length of [0, 3, 20, 23, 25]) assert.throws(() => decodeMetadata(new DataView(new ArrayBuffer(length))));
});
test('page decodes signed raw ADC, scaling, byte offsets, and invalid sensors without losing raw bytes', () => {
  const source = page(), padded = new Uint8Array(270); padded.set(new Uint8Array(source.buffer), 7);
  const frames = decodePage(new DataView(padded.buffer, 7, 256), expected);
  assert.equal(frames.length, 4); assert.equal(frames[0].raw.length, 60);
  assert.equal(frames[0].adc[0], -32768); assert.equal(frames[0].accel.x, -0.1); assert.equal(frames[0].gyro.x, 12.3);
  const invalid = decodePage(page({ flags: 0 }), expected)[0];
  assert.equal(invalid.adc, null); assert.equal(invalid.accel, null); assert.equal(invalid.gyro, null); assert.equal(invalid.benchmark, null);
  assert.equal(invalid.rawAdc[0], -32768);
});
test('rejects wrong session, index, duplicate pages, counts, frame size, inconsistent packets and truncated long reads', () => {
  for (const [offset, value] of [[4, 8], [8, 4], [10, 0], [10, 5], [12, 399], [14, 59], [16, 0x12], [38, 200], [57, 0]]) {
    const v = page(); if ([16, 57].includes(offset)) v.setUint8(offset, value); else v.setUint16(offset, value, true);
    assert.throws(() => decodePage(v, expected));
  }
  assert.throws(() => decodePage(page(), { ...expected, first: 4 }), /index/);
  for (const length of [3, 15, 20, 22, 244, 255]) assert.throws(() => decodePage(new DataView(page().buffer, 0, length), expected));
});
for (const captured of [400, 390]) test(`retrieves ${captured} snapshots and distinguishes acquisition from retrieval completeness`, async () => {
  const mock = firmware({ captured, startMs: 0xfffffff0 });
  const archive = new ArchiveService(mock.control, mock.data, { sleep: async () => {} });
  const meta = await archive.metadata();
  const frames = await archive.retrieve(meta);
  const result = validateArchive(meta, frames);
  assert.equal(frames.length, captured); assert.equal(frames[6].seq, 0);
  assert.equal(frames[4].uptimeMs, 4); assert.equal(frames[4].relativeMs, 20);
  assert.equal(result.acquisitionCompleteness, captured / 4);
  assert.equal(result.retrievalCompleteness, 100); assert.equal(result.endToEndCompleteness, captured / 4);
  assert.equal(mock.log.filter(entry => entry[0] === 'write' && entry[1] === 2).length, Math.ceil(captured / 4));
  assert.equal(mock.ack, false);
});
test('queue serializes simultaneous callers, retries entire write/read pairs and survives failures', async () => {
  const mock = firmware(); mock.failReads = 2;
  const delays = [], failures = [];
  const archive = new ArchiveService(mock.control, mock.data, { sleep: async ms => delays.push(ms), onFailure: e => failures.push(e) });
  await Promise.all([archive.metadata(), archive.page(7, 0, 400), archive.setMode(1)]);
  assert.deepEqual(delays, [100, 200]); assert.equal(failures.length, 2);
  assert.ok(mock.log.every((item, i) => item[0] === (i % 2 ? 'read' : 'write')));
  mock.failReads = 5;
  await assert.rejects(archive.metadata(), /Read failed/);
  mock.failReads = 0; await archive.metadata();
});
test('bad page retry never advances its index and permanent truncation is actionable', async () => {
  const mock = firmware({ captured: 8 }); const read = mock.data.readValue; let reads = 0;
  mock.data.readValue = async () => { const v = await read(); return ++reads === 1 ? new DataView(v.buffer, 0, 22) : v; };
  const archive = new ArchiveService(mock.control, mock.data, { sleep: async () => {} });
  await archive.retrieve(decodeMetadata(metadata({ captured: 8 })));
  const indices = mock.log.filter(x => x[0] === 'write' && x[1] === 2).map(x => x[6]);
  assert.deepEqual(indices, [0, 0, 4]);
  mock.data.readValue = async () => new DataView((await read()).buffer, 0, 22);
  await assert.rejects(archive.page(7, 0, 8), /long-read support/);
});
test('busy replies retry, bad mode and ACK echoes fail, disconnected queue stops', async () => {
  const mock = firmware(); let current = true;
  const archive = new ArchiveService(mock.control, mock.data, { current: () => current, sleep: async () => {} });
  const read = mock.data.readValue; let busy = true;
  mock.data.readValue = async () => { const v = await read(); if (busy) { busy = false; return new DataView(Uint8Array.from([0xaf, 1, 3, 0]).buffer); } return v; };
  await archive.setMode(1);
  mock.data.readValue = async () => { const v = await read(); v.setUint8(3, 0); return v; };
  await assert.rejects(archive.setMode(1), /confirm/);
  mock.data.readValue = async () => { const v = await read(); v.setUint32(4, 99, true); return v; };
  await assert.rejects(archive.acknowledge(7), /session ID/);
  current = false; const length = mock.log.length;
  await assert.rejects(archive.metadata(), /connection ended/); assert.equal(mock.log.length, length);
});
test('validation rejects duplicate and reversed sequences/timestamps and counts invalid sensors separately', () => {
  const meta = decodeMetadata(metadata({ captured: 4 }));
  let frames = decodePage(page({ total: 4 }), { ...expected, total: 4 });
  frames[1].seq = frames[0].seq; assert.throws(() => validateArchive(meta, frames), /Duplicate/);
  frames = decodePage(page({ total: 4 }), { ...expected, total: 4 });
  frames[1].uptimeMs = 999; assert.throws(() => validateArchive(meta, frames), /timestamp/);
  frames = decodePage(page({ total: 4, flags: 0 }), { ...expected, total: 4 });
  const result = validateArchive(meta, frames);
  assert.equal(result.invalidSensors, 4); assert.equal(result.integrityValid, true); assert.equal(result.valid, false);
});
