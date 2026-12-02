import { STRAIN_LABELS } from '../bluetoothService.js';
import { accelerationReading, summarizeSwingAcceleration } from './acceleration.js';

export function sessionMetadata(session) {
  const { measurements, video, ...metadata } = session;
  return { ...metadata, exportedSampleCount: measurements.length,
    accelerationSummary: session.accelerationSummary ?? summarizeSwingAcceleration(session),
    video: video ? { ...video, blob: undefined, mimeType: video.blob?.type ?? video.mimeType,
      bytes: video.blob?.size ?? video.bytes } : null,
    units: { acceleration: 'g', accelerationMagnitudeMps2: 'm/s² (includes gravity)', gyroscope: 'degrees/second', adc: 'signed raw ADC code',
      impactTimestamps: 'uint64 boot microseconds (decimal strings)', impactPeakCounts: 'positive baseline-relative counts; volts = counts * 5 / 32768',
      impactRelativeTimes: 'milliseconds relative to firmware swing start (signed u32 modular alignment)',
      measuredAdcRate: 'samples/second/channel', receivedHz: 'complete snapshots/second at browser',
      effectiveSensorHz: 'received snapshots divided by requested MCU window duration' },
    clockDomains: { application: 'Unix milliseconds', browserMonotonic: 'performance.now() milliseconds',
      microcontroller: 'uint32 uptime milliseconds (wraps)', synchronized: false },
  };
}

export function sessionCsv(session) {
  const columns = ['session_id', 'sequence', 'flags', 'mcu_uptime_ms', 'sensor_relative_ms', 'browser_received_unix_ms', 'browser_received_monotonic_ms',
    'accel_x_g', 'accel_y_g', 'accel_z_g', 'gyro_x_dps', 'gyro_y_dps', 'gyro_z_dps',
    ...STRAIN_LABELS.map((label, i) => `AIN${i + 1}_${label}_raw`), 'adc_sps_per_channel', 'adc_valid_frames', 'adc_failed_frames', 'adc_window_age_ms',
    'accel_valid', 'accel_counts_per_g', 'accel_magnitude_g', 'accel_magnitude_mps2'];
  const rows = session.measurements.map(sample => {
    const acceleration = accelerationReading(sample);
    return [session.sessionId, sample.seq, sample.flags, sample.uptimeMs, sample.relativeMs,
    sample.receivedAt, sample.receivedMonoMs, ...['x', 'y', 'z'].map(axis => acceleration.accel?.[axis]),
    ...['x', 'y', 'z'].map(axis => sample.gyro?.[axis]), ...Array.from({ length: 8 }, (_, i) => (sample.rawAdc ?? sample.adc)?.[i]),
    sample.benchmark?.sps, sample.benchmark?.valid, sample.benchmark?.errors, sample.benchmark?.ageMs,
    acceleration.valid, acceleration.countsPerG, acceleration.magnitudeG, acceleration.magnitudeMps2]
    .map(value => value ?? '').join(',');
  });
  return [columns.join(','), ...rows].join('\r\n') + '\r\n';
}

export function downloadSession(session, format) {
  const csv = format === 'csv';
  const binary = format === 'bin';
  const blob = new Blob(binary ? session.measurements.map(sample => sample.raw) : [csv ? sessionCsv(session) : JSON.stringify(sessionMetadata(session), null, 2)],
    { type: binary ? 'application/octet-stream' : csv ? 'text/csv;charset=utf-8' : 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `swing-${session.sessionId}-${session.id}.${binary ? 'bin' : csv ? 'csv' : 'json'}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
