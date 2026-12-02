import { decodePacket } from './telemetryDecoder.js';
import { packetView, protocolFailure } from './protocolDiagnostics.js';

export const elapsed32 = (later, earlier) => (later - earlier) >>> 0;
export class ArchiveError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
function header(view, type, length) {
  const fail = (reason, status) => { throw new ArchiveError(protocolFailure(view,
    { characteristic: 'Archive Data', types: [type, 0xaf], archive: true, length: length ?? 'at least 4 bytes' }, reason).message, status); };
  if (!(view instanceof DataView) || view.byteLength < 4) fail('Truncated archive header.');
  if (view.getUint8(1) !== 1) fail('Unsupported archive protocol version.');
  const status = view.getUint8(2);
  if (status || view.getUint8(0) === 0xaf) fail(`Archive ${['error', 'malformed request', 'unavailable session/index', 'busy'][status] ?? 'unknown status'} (${status}).`, status);
  if (view.getUint8(0) !== type) fail('Unexpected archive response type.');
  if (length !== undefined && view.byteLength !== length) fail(`Archive response length ${view.byteLength}; expected ${length}. Check browser/OS GATT long-read support if truncated.`);
  return view.getUint8(3);
}
export function decodeMetadata(view) {
  view = packetView(view);
  const flags = header(view, 0xa1, 24);
  const metadata = { sessionId: view.getUint32(4, true), startMs: view.getUint32(8, true), endMs: view.getUint32(12, true),
    captured: view.getUint16(16, true), expected: view.getUint16(18, true), state: view.getUint8(20),
    archiveOnly: Boolean(flags & 1), acknowledged: Boolean(flags & 2) };
  if (flags & ~3 || metadata.state > 3 || !metadata.expected || metadata.captured > metadata.expected) throw new ArchiveError('Invalid archive metadata.');
  return metadata;
}
export const positiveVolts = counts => counts * 5 / 32768;
const peaks = (view, offset) => Array.from({ length: 8 }, (_, i) => view.getUint16(offset + i * 2, true));
export function decodeImpactMetadata(value) {
  const view = packetView(value), flags = header(view, 0xa5, 64);
  const metadata = {
    configValid: Boolean(flags & 1), bootId: view.getUint32(4, true),
    oldestId: view.getUint32(8, true), newestId: view.getUint32(12, true), overwritten: view.getUint32(16, true),
    count: view.getUint16(20, true), capacity: view.getUint16(22, true),
    triggerCounts: view.getUint16(24, true), releaseCounts: view.getUint16(26, true),
    quietUs: view.getUint32(28, true), refractoryUs: view.getUint32(32, true),
    validFrames: view.getUint32(36, true), invalidFrames: view.getUint32(40, true),
    enabledMask: view.getUint8(44), confirmSamples: view.getUint8(45), state: view.getUint8(46),
    peakCounts: peaks(view, 48),
  };
  if (flags & ~1 || view.getUint8(47) || !metadata.capacity || metadata.count > metadata.capacity || metadata.state > 3 ||
      (metadata.count ? !metadata.oldestId || !metadata.newestId : metadata.oldestId || metadata.newestId)) throw new ArchiveError('Invalid impact metadata.');
  // IDs wrap from UINT32_MAX to 1; zero is never an event ID.
  if (metadata.count && ((metadata.oldestId - 1 + metadata.count - 1) % 0xffffffff) + 1 !== metadata.newestId) throw new ArchiveError('Invalid impact retained ID range.');
  return metadata;
}
export function decodeImpactEvent(value, expectedId) {
  const view = packetView(value), flags = header(view, 0xa6, 64);
  const onset = view.getBigUint64(8, true), peak = view.getBigUint64(16, true), end = view.getBigUint64(24, true);
  const event = {
    eventId: view.getUint32(4, true), flags,
    // Decimal strings preserve all u64 bits through JSON and IndexedDB.
    onsetUs: onset.toString(), peakUs: peak.toString(), endUs: end.toString(),
    samples: view.getUint32(32, true), maxGapUs: view.getUint32(36, true), peakCounts: peaks(view, 40),
    channelMask: view.getUint8(56), strongestChannel: view.getUint8(57), enabledMask: view.getUint8(58),
    triggerCounts: view.getUint16(60, true), releaseCounts: view.getUint16(62, true),
  };
  if (!event.eventId || (expectedId !== undefined && event.eventId !== expectedId)) throw new ArchiveError('Impact event ID mismatch.');
  if (flags & ~15 || view.getUint8(59) || peak < onset || end < peak || !event.samples ||
      event.strongestChannel < 1 || event.strongestChannel > 8 || !event.channelMask || (event.channelMask & ~event.enabledMask)) throw new ArchiveError('Invalid impact event.');
  return event;
}
export function decodeFrame(view) {
  view = packetView(view);
  if (!view || view.byteLength !== 60) throw protocolFailure(view,
    { characteristic: 'Archive Data (telemetry frame payload)', types: [0x11, 0x12, 0x13], length: '60 bytes' }, 'Expected a 60-byte archive frame.');
  const parts = [0, 20, 40].map((offset, i) => decodePacket(new DataView(view.buffer, view.byteOffset + offset, 20), 'Archive Data (telemetry frame payload)', i + 1));
  const [adc, imu, rate] = parts;
  const mismatch = parts.findIndex(part => part.seq !== adc.seq || part.flags !== adc.flags);
  if (mismatch !== -1) throw protocolFailure(new DataView(view.buffer, view.byteOffset + mismatch * 20, 20),
    { characteristic: 'Archive Data (telemetry frame payload)', types: [0x11 + mismatch], length: '20 bytes' }, 'Archive snapshot packet order, sequence or flags disagree.');
  return { seq: adc.seq, flags: adc.flags, uptimeMs: imu.uptimeMs, adc: adc.adc, accel: imu.accel, gyro: imu.gyro, benchmark: rate.benchmark,
    // Retain original codes even when validity flags make decoded values unavailable.
    rawAdc: Array.from({ length: 8 }, (_, i) => view.getInt16(4 + i * 2, true)),
    raw: new Uint8Array(view.buffer, view.byteOffset, 60).slice() };
}
export function decodePage(view, { sessionId, first, total }) {
  view = packetView(view);
  header(view, 0xa2);
  if (view.byteLength < 16) throw new ArchiveError('Truncated archive page header.');
  if (view.getUint32(4, true) !== sessionId) throw new ArchiveError('Archive session ID mismatch.');
  if (view.getUint16(8, true) !== first) throw new ArchiveError('Archive index mismatch (duplicate or stale page).');
  const count = view.getUint16(10, true);
  if (view.getUint16(12, true) !== total) throw new ArchiveError('Archive total changed during retrieval.');
  if (count < 1 || count > 4 || first + count > total) throw new ArchiveError('Invalid archive page frame count.');
  if (view.getUint16(14, true) !== 60) throw new ArchiveError('Unsupported archive frame size.');
  header(view, 0xa2, 16 + count * 60);
  return Array.from({ length: count }, (_, i) => decodeFrame(new DataView(view.buffer, view.byteOffset + 16 + i * 60, 60)));
}

// Each queued job owns its entire write/read/validation/retry cycle. A failed job
// does not poison the queue; a disconnected generation can never issue more I/O.
export class ArchiveService {
  constructor(control, data, { current = () => true, retries = 3, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), onFailure = () => {} } = {}) {
    Object.assign(this, { control, data, current, retries, sleep, onFailure });
    this.tail = Promise.resolve();
  }
  check() { if (!this.current()) throw new ArchiveError('Archive connection ended. Reconnect and retry.'); }
  request(bytes, decode) {
    const job = this.tail.then(async () => {
      for (let attempt = 0; ; attempt++) {
        this.check();
        try {
          await this.control.writeValueWithResponse(bytes);
          this.check();
          const view = await this.data.readValue();
          this.check();
          return decode(view);
        } catch (error) {
          this.onFailure(error);
          this.check();
          if (attempt >= this.retries || error.status === 1 || error.status === 2) throw error;
          await this.sleep(100 * 2 ** attempt);
        }
      }
    });
    this.tail = job.catch(() => {});
    return job;
  }
  metadata() { return this.request(new Uint8Array([1]), decodeMetadata); }
  impactMetadata() { return this.request(new Uint8Array([5]), decodeImpactMetadata); }
  impactEvent(eventId) {
    const bytes = new Uint8Array(5);
    bytes[0] = 6; new DataView(bytes.buffer).setUint32(1, eventId, true);
    return this.request(bytes, view => decodeImpactEvent(view, eventId));
  }
  setMode(mode) {
    return this.request(new Uint8Array([4, mode]), view => {
      const flags = header(view, 0xa4, 4);
      if ((flags & 1) !== mode) throw new ArchiveError('Firmware did not confirm the requested operating mode.');
      return mode;
    });
  }
  acknowledge(sessionId) {
    const request = new Uint8Array(5);
    request[0] = 3; new DataView(request.buffer).setUint32(1, sessionId, true);
    return this.request(request, view => {
      header(view, 0xa3, 8);
      if (view.getUint32(4, true) !== sessionId) throw new ArchiveError('Acknowledgment session ID mismatch.');
      return true;
    });
  }
  page(sessionId, first, total) {
    const request = new Uint8Array(7), view = new DataView(request.buffer);
    request[0] = 2; view.setUint32(1, sessionId, true); view.setUint16(5, first, true);
    return this.request(request, response => decodePage(response, { sessionId, first, total }));
  }
  async retrieve(metadata, onProgress = () => {}) {
    if (metadata.state !== 2) throw new ArchiveError('Only completed firmware archives can be retrieved.');
    const frames = [];
    while (frames.length < metadata.captured) {
      const page = await this.page(metadata.sessionId, frames.length, metadata.captured);
      frames.push(...page);
      onProgress(frames.length, page);
    }
    return frames;
  }
}

export function validateArchive(metadata, frames) {
  const issues = [], durationMs = 2000;
  let sequenceGaps = 0, invalidSensors = 0, unavailableRates = 0, staleRates = 0;
  if (frames.length !== metadata.captured) throw new ArchiveError('Retrieved count does not match captured count.');
  frames.forEach((sample, i) => {
    sample.relativeMs = elapsed32(sample.uptimeMs, metadata.startMs);
    // millis() at the final sample can round to 2000; allow that boundary.
    if (sample.relativeMs > durationMs) throw new ArchiveError('Snapshot timestamp is outside the capture window.');
    if (i) {
      const step = (sample.seq - frames[i - 1].seq) & 0xffff;
      if (!step || step >= 0x8000) throw new ArchiveError('Duplicate or out-of-order archived sequence.');
      if (sample.relativeMs < frames[i - 1].relativeMs) throw new ArchiveError('Archive timestamps moved backwards.');
      sequenceGaps += step - 1;
    }
    if ((sample.flags & 7) !== 7) invalidSensors++;
    if (!(sample.flags & 8)) unavailableRates++;
    // Diagnostic threshold, not an additional firmware validity bit.
    if (sample.benchmark?.ageMs > 2000) staleRates++;
  });
  const missing = metadata.expected - metadata.captured;
  if (sequenceGaps > missing) throw new ArchiveError('Sequence gaps exceed missing acquisition slots.');
  if (missing) issues.push(`${missing} scheduled snapshots were not captured (incomplete acquisition).`);
  if (invalidSensors) issues.push(`${invalidSensors} captured snapshots have invalid or stale sensors.`);
  if (unavailableRates) issues.push(`${unavailableRates} snapshots have no valid ADC rate measurement.`);
  if (staleRates) issues.push(`${staleRates} ADC rate measurements are older than the application's 2-second diagnostic threshold.`);
  return { valid: !issues.length, integrityValid: true, issues, sequenceGaps, invalidSensors, unavailableRates, staleRates,
    acquisitionCompleteness: metadata.captured / metadata.expected * 100,
    retrievalCompleteness: metadata.captured ? frames.length / metadata.captured * 100 : 100,
    endToEndCompleteness: frames.length / metadata.expected * 100 };
}
