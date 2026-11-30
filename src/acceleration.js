export const ACCEL_VALID = 0x02;
export const ACCEL_SCALE_50_FLAG = 0x10;
export const STANDARD_GRAVITY = 9.80665;
export const accelerationCountsPerG = flags => flags & ACCEL_SCALE_50_FLAG ? 50 : 100;

export function accelerationReading(sample) {
  const valid = Boolean(sample && (sample.flags & ACCEL_VALID) &&
    ['x', 'y', 'z'].every(axis => Number.isFinite(sample.accel?.[axis])));
  const magnitudeG = valid ? Math.hypot(sample.accel.x, sample.accel.y, sample.accel.z) : null;
  return { valid, accel: valid ? sample.accel : null,
    countsPerG: Number.isInteger(sample?.flags) ? accelerationCountsPerG(sample.flags) : null,
    magnitudeG, magnitudeMps2: valid ? magnitudeG * STANDARD_GRAVITY : null };
}

// Measurements have already been decoded with their own packet's scale flag.
// Never re-scale saved g values or incorporate the live/idle sample buffer.
export function summarizeSwingAcceleration(session) {
  let validFrames = 0, totalFrames = 0, excludedFrames = 0, peak = null;
  for (const [index, sample] of (session.measurements ?? []).entries()) {
    const relativeMs = (sample.uptimeMs - session.microcontrollerStartMs) >>> 0;
    if ((sample.sessionId !== undefined && sample.sessionId !== session.sessionId) ||
        (sample.connectionId !== undefined && session.connectionId !== undefined && sample.connectionId !== session.connectionId) ||
        !Number.isInteger(sample.uptimeMs) || !Number.isInteger(sample.seq) ||
        (Number.isFinite(session.microcontrollerStartMs) && relativeMs > (session.sensorDurationMs ?? 2000))) {
      excludedFrames++;
      continue;
    }
    totalFrames++;
    const reading = accelerationReading(sample);
    if (!reading.valid) continue;
    validFrames++;
    if (!peak || reading.magnitudeG > peak.magnitudeG) peak = { ...reading, sample, index };
  }
  return {
    sessionId: session.sessionId, available: peak !== null, totalFrames, validFrames,
    unavailableFrames: totalFrames - validFrames, excludedFrames,
    peakAccelerationG: peak?.magnitudeG ?? null,
    peakAccelerationMps2: peak?.magnitudeMps2 ?? null,
    peakAxG: peak?.accel.x ?? null, peakAyG: peak?.accel.y ?? null, peakAzG: peak?.accel.z ?? null,
    peakTimestampMs: peak?.sample.uptimeMs ?? null, peakSequence: peak?.sample.seq ?? null,
    peakFrameIndex: peak?.index ?? null,
    includesGravity: true,
    source: 'Valid recorded telemetry snapshots; fresh and held readings are not distinguished by BLE.',
  };
}
