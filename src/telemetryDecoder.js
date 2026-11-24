export const STRAIN_LABELS = Object.freeze(['Strain7', 'Strain8', 'Strain5', 'Strain6', 'Strain3', 'Strain4', 'Strain1', 'Strain2']);

export function decodePacket(view) {
  if (!(view instanceof DataView) || view.byteLength !== 20) throw new Error('Expected a 20-byte telemetry packet.');
  const type = view.getUint8(0) & 15;
  const version = view.getUint8(0) >> 4;
  const flags = view.getUint8(1);
  if (version !== 1 || type < 1 || type > 3 || flags & 0xf0) throw new Error('Invalid telemetry header. Expected Course Corrector BLE v1.');
  const seq = view.getUint16(2, true);
  const vector = (offset, scale) => Object.fromEntries(['x', 'y', 'z'].map((axis, i) => [axis, view.getInt16(offset + 2 * i, true) / scale]));
  if (type === 1) return { type, flags, seq, adc: flags & 1 ? Array.from({ length: 8 }, (_, i) => view.getInt16(4 + 2 * i, true)) : null };
  if (type === 2) return { type, flags, seq, uptimeMs: view.getUint32(4, true), accel: flags & 2 ? vector(8, 100) : null, gyro: flags & 4 ? vector(14, 10) : null };
  return { type, flags, seq, benchmark: flags & 8 ? { sps: view.getUint32(4, true), valid: view.getUint32(8, true), errors: view.getUint32(12, true), ageMs: view.getUint32(16, true) } : null };
}

// Emit only complete snapshots with matching sequence and flags; never mix readings.
export function createAssembler(onSample, onStats = () => {}, onInvalid = () => {}) {
  let pending = null, lastSeq = null, good = 0, missing = 0, invalid = 0;
  const report = () => onStats({ good, missing, invalid });
  return view => {
    let packet;
    try { packet = decodePacket(view); }
    catch (error) { ++invalid; onInvalid(error.message); report(); return; }
    if (!pending || pending.seq !== packet.seq) {
      if (lastSeq !== null) {
        const step = (packet.seq - lastSeq + 65536) % 65536;
        if (step === 0 || step >= 32768) return; // Duplicate or stale sequence.
        missing += step - 1;
      }
      if (pending && !pending.complete) ++missing;
      pending = { seq: packet.seq, flags: packet.flags, parts: {}, complete: false };
      lastSeq = packet.seq;
    }
    if (pending.flags !== packet.flags) {
      ++invalid;
      onInvalid('Snapshot flags disagree. Waiting for a complete matching snapshot.');
      report();
      return;
    }
    if (pending.complete || pending.parts[packet.type]) return;
    pending.parts[packet.type] = packet;
    const { 1: adc, 2: motion, 3: rate } = pending.parts;
    if (adc && motion && rate) {
      pending.complete = true;
      ++good;
      onSample({ seq: packet.seq, flags: packet.flags, uptimeMs: motion.uptimeMs, adc: adc.adc, accel: motion.accel, gyro: motion.gyro, benchmark: rate.benchmark });
    }
    report();
  };
}

export function decodeSwingEvent(view) {
  if (!(view instanceof DataView) || view.byteLength !== 20) throw new Error('Expected a 20-byte swing event.');
  const header = view.getUint8(0);
  if (![0x11, 0x12].includes(header) || view.getUint8(1) || view.getUint16(2, true)) {
    throw new Error('Invalid swing event version, type or reserved bytes.');
  }
  const event = { type: header === 0x11 ? 'SWING_START' : 'SWING_END',
    sessionId: view.getUint32(4, true), uptimeMs: view.getUint32(8, true) };
  if (header === 0x11) {
    const sensorDurationMs = view.getUint32(12, true), targetHz = view.getUint32(16, true);
    if (!sensorDurationMs || !targetHz) throw new Error('Swing duration and target rate must be positive.');
    return { ...event, sensorDurationMs, targetHz };
  }
  return { ...event, queuedSamples: view.getUint32(12, true), missedSamples: view.getUint32(16, true) };
}

