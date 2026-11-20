import { downloadSession } from './swingExport.js';
import { SwingVideo } from './SwingVideo.jsx';

const stateLabels = {
  DISCONNECTED: 'Connect the ESP32 to begin', READY: 'Ready for the next swing',
  RECORDING_SENSORS_AND_VIDEO: 'Recording sensors and video', RECORDING_VIDEO: 'Finishing video',
  PROCESSING: 'Saving session', COMPLETE: 'Session complete', ERROR: 'Session needs review',
};
const seconds = ms => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

export function SwingRecorderPanel({ recorder, cameraActive }) {
  const sessions = [...recorder.sessions].reverse();
  return <section className="panel swing-recorder-panel" aria-label="Automatic swing recording">
    <div className="club-heading">
      <div><p className="eyebrow">BLE-triggered capture</p><h2>Automatic swing recording</h2></div>
      <span className="badge badge-neutral" role="status" data-recording-state={recorder.state}>{stateLabels[recorder.state]}</span>
    </div>
    <p className="club-note">Sensors: 2 seconds at a target 200 Hz · Video: 5 seconds from the start notification. Hold the club still to let the firmware rearm.</p>
    {!cameraActive && <p className="club-warning">Start Camera before swinging to include video. Sensor sessions are still collected when video is unavailable.</p>}
    {recorder.notice && <p className="club-warning" role="alert">{recorder.notice}</p>}
    {sessions.length === 0 && <p className="club-note">Waiting for a swing start event from the ESP32.</p>}
    {sessions.map(session => {
      const sensorElapsed = session.sensorStatus === 'recording'
        ? Math.min(session.sensorDurationMs, recorder.now - session.startReceivedMonoMs)
        : session.actualSensorDurationMs ?? Math.min(session.sensorDurationMs, recorder.now - session.startReceivedMonoMs);
      const videoElapsed = session.videoStatus === 'recording'
        ? Math.min(session.targetVideoDurationMs, recorder.now - session.startReceivedMonoMs) : session.videoDurationMs;
      const finished = ['COMPLETE', 'ERROR'].includes(session.status);
      return <details className="swing-session" key={session.id} open={!finished || session === sessions[0]}>
        <summary>Swing {session.sessionId} · {stateLabels[session.status]} · {session.receivedSampleCount}/{session.expectedSampleCount} snapshots</summary>
        <div className="club-readings">
          <div><span>Sensor elapsed (estimated from receipt)</span><strong>{seconds(sensorElapsed)} / {seconds(session.sensorDurationMs)}</strong><progress aria-label={`Swing ${session.sessionId} sensor progress`} value={sensorElapsed} max={session.sensorDurationMs} /></div>
          <div><span>Video elapsed</span><strong>{seconds(videoElapsed)} / {seconds(session.targetVideoDurationMs)}</strong><progress aria-label={`Swing ${session.sessionId} video progress`} value={videoElapsed} max={session.targetVideoDurationMs} /></div>
          <div><span>Sensor / video state</span><strong>{session.sensorStatus} / {session.videoStatus}</strong></div>
          <div><span>Received / expected snapshots</span><strong>{session.receivedSampleCount} / {session.expectedSampleCount}</strong></div>
          <div><span>Missing snapshots (final)</span><strong>{session.missingSampleCount ?? 'Pending end event'}</strong></div>
          <div><span>Firmware queued / dropped</span><strong>{session.firmwareQueuedSamples ?? '—'} / {session.firmwareMissedSamples ?? '—'}</strong></div>
          <div><span>Queued but not received</span><strong>{session.transportMissingSamples ?? '—'}</strong></div>
          <div><span>Received BLE rate (session)</span><strong>{session.receivedHz.toFixed(1)} Hz</strong></div>
          <div><span>Received snapshots / sensor window</span><strong>{session.effectiveSensorHz.toFixed(1)} Hz</strong></div>
        </div>
        {session.errors.length > 0 && <ul className="club-warning">{session.errors.map((error, i) => <li key={i}>{error}</li>)}</ul>}
        {session.storageError && <p className="club-warning" role="alert">{session.storageError}</p>}
        {finished && <div className="saved-video-actions">
          <button className="secondary-button" onClick={() => downloadSession(session, 'csv')}>Export sensor CSV</button>
          <button className="secondary-button" onClick={() => downloadSession(session, 'json')}>Export metadata JSON</button>
          <span className="club-note">{session.videoStorageId ? 'Video and sensor data saved in Recent swings → View all.' : 'Session is in memory. Export before leaving.'}</span>
        </div>}
        {finished && session.video?.blob && <SwingVideo clip={{ id: session.id, trigger: 'ble-swing', createdAt: session.applicationStartMs,
          duration: session.videoDurationMs / 1000, blob: session.video.blob, swingSession: session }} saved={!!session.videoStorageId} showExports={false} />}
      </details>;
    })}
    <p className="club-note">BLE snapshots are separate from continuous ADC acquisition. Clock timestamps are preserved for later synchronization; no swing speed or impact estimates are computed here.</p>
  </section>;
}
