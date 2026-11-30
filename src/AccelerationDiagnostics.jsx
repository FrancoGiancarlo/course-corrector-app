import { accelerationReading, summarizeSwingAcceleration } from './acceleration.js';

const number = (value, unit = '', signed = false) => Number.isFinite(value)
  ? `${signed && value > 0 ? '+' : ''}${value.toFixed(2)}${unit ? ` ${unit}` : ''}` : 'N/A';

export function LiveAccelerometer({ sample, connected, stale }) {
  const reading = accelerationReading(connected && !stale ? sample : null);
  const encoding = accelerationReading(connected ? sample : null).countsPerG;
  const status = !connected ? 'Disconnected' : stale ? 'Unavailable — stale telemetry'
    : !sample ? 'Waiting for measurements' : reading.valid ? 'VALID' : 'Unavailable — invalid sensor reading';
  return <section className="acceleration-diagnostics" aria-label="Live accelerometer">
    <h3>Live accelerometer</h3>
    <div className="club-readings">
      {['x', 'y', 'z'].map(axis => <div key={axis}><span>Acceleration {axis.toUpperCase()} (g)</span><strong>{number(reading.accel?.[axis], 'g', true)}</strong></div>)}
      <div><span>Acceleration magnitude (g)</span><strong>{number(reading.magnitudeG, 'g')}</strong></div>
      <div><span>Acceleration magnitude (m/s²)</span><strong>{number(reading.magnitudeMps2, 'm/s²')}</strong></div>
      <div><span>Sensor status</span><strong>{status}</strong></div>
      <div><span>Measurement range</span><strong>{encoding === 50 ? '±400 g (v5 configuration)' : encoding === 100 ? 'Legacy — range not reported' : 'N/A'}</strong></div>
      <div><span>BLE encoding</span><strong>{encoding ? `${encoding} counts/g` : 'N/A'}</strong></div>
      <div><span>Last measurement timestamp (MCU)</span><strong>{connected && Number.isInteger(sample?.uptimeMs) ? `${sample.uptimeMs} ms` : 'N/A'}</strong></div>
    </div>
    <p className="club-note">Magnitude includes gravity. At rest it should generally be near 1 g; rotating the PCB changes the axes. Timestamps identify telemetry snapshots, not necessarily fresh sensor conversions.</p>
  </section>;
}

export function SwingAccelerationSummary({ session }) {
  const summary = session.accelerationSummary ?? summarizeSwingAcceleration(session);
  return <section className="acceleration-diagnostics" aria-label={`Swing ${session.sessionId} acceleration summary`}>
    <h3>Swing {session.sessionId} — Acceleration summary</h3>
    <div className="club-readings">
      <div><span>Maximum acceleration (g)</span><strong>{number(summary.peakAccelerationG, 'g')}</strong></div>
      <div><span>Maximum acceleration (m/s²)</span><strong>{number(summary.peakAccelerationMps2, 'm/s²')}</strong></div>
      <div><span>X / Y / Z at peak (g)</span><strong>{summary.available ? [summary.peakAxG, summary.peakAyG, summary.peakAzG].map(value => number(value, '', true)).join(' / ') : 'N/A'}</strong></div>
      <div><span>Peak timestamp (MCU)</span><strong>{summary.peakTimestampMs === null ? 'N/A' : `${summary.peakTimestampMs} ms`}</strong></div>
      <div><span>Peak sequence number</span><strong>{summary.peakSequence ?? 'N/A'}</strong></div>
      <div><span>Valid acceleration samples</span><strong>{summary.validFrames} / {summary.totalFrames}</strong></div>
      <div><span>Unavailable acceleration samples</span><strong>{summary.unavailableFrames}</strong></div>
    </div>
    <p className="club-note">Peak among valid recorded samples; includes gravity and is not swing speed. Missing samples can hide a higher peak. BLE does not distinguish fresh readings from readings held briefly by firmware.</p>
  </section>;
}
