import { positiveVolts } from './archiveService.js';
import { STRAIN_LABELS } from './telemetryDecoder.js';
import { impactFlagLabels, impactVideoTimeMs } from './impactDetection.js';

const volts = counts => `${positiveVolts(counts).toFixed(5)} V`;
const ms = value => `${value.toFixed(3)} ms`;

export function ImpactStatus({ snapshot }) {
  if (!snapshot) return null;
  if (snapshot.status === 'unsupported') return <p className="club-note">Impact detection is unavailable on this firmware. Swing capture remains available.</p>;
  if (snapshot.status === 'error') return <p className="club-warning">Impact retrieval: {snapshot.error}</p>;
  const meta = snapshot.metadata;
  if (!meta) return <p className="club-note">Checking firmware impact detection…</p>;
  return <p className="club-note">Firmware impact detector: {meta.configValid ? 'positive strain excursions' : 'configuration invalid'}.
    {' '}Trigger {volts(meta.triggerCounts)}; release {volts(meta.releaseCounts)}. {meta.count}/{meta.capacity} events retained.
    {meta.overwritten > 0 && ` ${meta.overwritten} records overwritten on the device; earlier impacts may be unavailable.`}</p>;
}

export function ImpactTimeline({ session, onSeek }) {
  const events = session.impacts ?? [], duration = session.sensorDurationMs;
  const percent = time => time / duration * 100;
  const seekButton = (event, field, label) => {
    const videoMs = impactVideoTimeMs(session, event[field]);
    return onSeek && <button className="secondary-button" disabled={videoMs === null}
      title={videoMs === null ? 'Outside this clip or video timing unavailable' : 'Approximate video position; BLE and encoder latency are unknown'}
      onClick={() => onSeek(videoMs / 1000)}>View {label} in video</button>;
  };
  return <section className="impact-timeline" aria-label="Firmware impacts on swing timeline">
    <h3>Firmware impacts</h3>
    {session.impactStatus === 'unsupported' ? <p className="club-note">Not supported by this firmware.</p>
      : !session.impactMetadata ? <p className="club-note">Impact data has not been retrieved for this swing.</p>
        : <>
          <p className="club-note">Trigger {volts(session.impactMetadata.triggerCounts)}; release {volts(session.impactMetadata.releaseCounts)} (firmware configuration).
            {!session.impactMetadata.configValid && ' Detector configuration invalid.'}
            {' '}Positive voltage excursions are impact candidates, not force measurements.</p>
          {session.impactMetadata.overwritten > 0 && <p className="club-warning">The device has overwritten {session.impactMetadata.overwritten} impact records. This swing’s impact list may be incomplete.</p>}
          <div className="impact-axis"><span>Swing start · 0 ms</span><span>{duration} ms</span></div>
          {events.map(event => <div key={event.key} className="impact-track" role="img"
            aria-label={`Impact ${event.eventId}: onset ${ms(event.onsetMs)}, peak ${ms(event.peakMs)}, duration ${ms(event.durationMs)}`}>
            <span className="impact-interval" style={{ left: `${percent(event.visibleStartMs)}%`, width: `${percent(event.visibleEndMs - event.visibleStartMs)}%` }} />
            {event.onsetMs >= 0 && event.onsetMs <= duration && <span className="impact-onset" style={{ left: `${percent(event.onsetMs)}%` }} title={`Onset ${ms(event.onsetMs)}`} />}
            {event.peakMs >= 0 && event.peakMs <= duration && <span className="impact-peak" style={{ left: `${percent(event.peakMs)}%` }} title={`Peak ${ms(event.peakMs)}`} />}
          </div>)}
          {!events.length && <p className="club-note">No retrieved impacts overlap this swing.</p>}
          {!!events.length && <p className="club-note">Line: onset · diamond: strongest peak · band: observed duration. Times are relative to firmware swing start.</p>}
          {events.map(event => <details className="impact-detail" key={event.key}>
            <summary>Impact {event.eventId} · peak at {ms(event.peakMs)} · {ms(event.durationMs)} duration</summary>
            <p className="club-note">Onset {ms(event.onsetMs)}; end {ms(event.endMs)}. Strongest: AIN{event.strongestChannel} ({STRAIN_LABELS[event.strongestChannel - 1]}).
              {' '}Event trigger {volts(event.triggerCounts)}; release {volts(event.releaseCounts)}.</p>
            <p className={event.flags ? 'club-warning' : 'club-note'}>{impactFlagLabels(event.flags).join(' · ') || 'No quality flags reported.'}</p>
            <p className="club-note">{event.samples} observed samples · largest gap {event.maxGapUs} µs. Channel maxima can occur at different times.</p>
            <div className="impact-channels"><table><thead><tr><th>Channel</th><th>Crossed trigger</th><th>Positive peak above baseline</th></tr></thead>
              <tbody>{event.peakCounts.map((counts, i) => <tr key={i}>
                <td>AIN{i + 1} · {STRAIN_LABELS[i]}</td><td>{event.channelMask & (1 << i) ? 'Yes' : 'No'}{!(event.enabledMask & (1 << i)) && ' (disabled)'}</td><td>{volts(counts)}</td>
              </tr>)}</tbody></table></div>
            <div className="saved-video-actions">{seekButton(event, 'onsetMs', 'onset')}{seekButton(event, 'peakMs', 'peak')}</div>
          </details>)}
          {onSeek && !!events.length && <p className="club-note">Video alignment is approximate, using the saved start-notification and recorder timestamps. BLE and encoder latency are unknown.</p>}
        </>}
    {session.impactError && <p className="club-warning">Impact retrieval: {session.impactError}</p>}
  </section>;
}
