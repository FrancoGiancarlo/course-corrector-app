import { downloadSession } from './swingExport.js';
import { SwingVideo } from './SwingVideo.jsx';
import { SwingAccelerationSummary } from './AccelerationDiagnostics.jsx';
import { ImpactStatus, ImpactTimeline } from './ImpactTimeline.jsx';

const stateLabels = {
  DISCONNECTED: 'Connect the ESP32 to begin', READY: 'Ready for the next swing',
  RECORDING_SENSORS_AND_VIDEO: 'Recording sensors and video', RECORDING_VIDEO: 'Finishing video',
  PROCESSING: 'Saving session', COMPLETE: 'Session complete', ERROR: 'Session needs review',
  CONNECTING: 'Connecting', INITIALIZING: 'Checking firmware mode', RECOVERING_PREVIOUS_ARCHIVE: 'Recovering previous archive',
  ACQUIRING_SENSOR_DATA: 'Acquiring sensors', RETRIEVING_ARCHIVE: 'Retrieving sensor archive', VALIDATING_DATA: 'Validating sensor data',
  SAVING_SESSION: 'Saving sensor data', ACKNOWLEDGING_SESSION: 'Acknowledging archive', WAITING_FOR_VIDEO: 'Sensors saved; finishing video',
};
const seconds = ms => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

export function SwingRecorderPanel({ recorder, cameraActive, diagnostics = false, onOpenDiagnostics }) {
  const sessions = [...recorder.sessions].reverse();
  return <section className="panel swing-recorder-panel" aria-label={diagnostics ? 'Swing capture diagnostics' : 'Automatic swing recording'}>
    <div className="club-heading">
      <div><p className="eyebrow">{diagnostics ? 'BLE-triggered capture' : 'Swing library'}</p><h2>{diagnostics ? 'Swing capture diagnostics' : 'Automatic swing recording'}</h2></div>
      <span className="badge badge-neutral" role="status" data-recording-state={recorder.state}>{stateLabels[recorder.state]}</span>
    </div>
    {diagnostics ? <p className="club-note">Sensors: 2 seconds at a target 200 Hz · Video: 5 seconds from the start notification. Hold the club still to let the firmware rearm.</p>
      : <p className="club-note">Swings are captured automatically when your club is connected. Start the camera to include a video.</p>}
    {!cameraActive && <p className="club-warning">Start Camera before swinging to include video. Sensor sessions are still collected when video is unavailable.</p>}
    {recorder.notice && <p className="club-warning" role="alert">{diagnostics ? recorder.notice : 'Capture needs attention. Open Diagnostics for details.'}</p>}
    <ImpactStatus snapshot={recorder.impacts} />
    {recorder.state === 'ERROR' && recorder.retry && <button className="primary-button" onClick={() => recorder.retry()}>Retry archive retrieval / acknowledgment</button>}
    {sessions.length === 0 && <p className="club-note">{diagnostics ? 'Waiting for a swing start event from the ESP32.' : 'Your recorded swings will appear here.'}</p>}
    {!diagnostics && <button className="secondary-button diagnostics-link" onClick={onOpenDiagnostics}>Open Diagnostics</button>}
    {sessions.map(session => {
      const sensorElapsed = session.sensorStatus === 'recording'
        ? session.startReceivedMonoMs === null ? 0 : Math.min(session.sensorDurationMs, recorder.now - session.startReceivedMonoMs)
        : session.actualSensorDurationMs ?? 0;
      const videoElapsed = ['recording', 'VIDEO_RECORDING', 'VIDEO_FINALIZING'].includes(session.videoStatus)
        ? Math.min(session.targetVideoDurationMs, recorder.now - session.startReceivedMonoMs) : session.videoDurationMs;
      const finished = ['COMPLETE', 'ERROR'].includes(session.status);
      return <details className="swing-session" key={session.id} open={!finished || session === sessions[0]}>
        <summary>Swing {session.sessionId} · {stateLabels[session.status]}{diagnostics && ` · ${session.receivedSampleCount}/${session.expectedSampleCount} snapshots`}</summary>
        {diagnostics && <><div className="club-readings">
          <div><span>Sensor elapsed (estimated from receipt)</span><strong>{seconds(sensorElapsed)} / {seconds(session.sensorDurationMs)}</strong><progress aria-label={`Swing ${session.sessionId} sensor progress`} value={sensorElapsed} max={session.sensorDurationMs} /></div>
          <div><span>Video elapsed</span><strong>{seconds(videoElapsed)} / {seconds(session.targetVideoDurationMs)}</strong><progress aria-label={`Swing ${session.sessionId} video progress`} value={videoElapsed} max={session.targetVideoDurationMs} /></div>
          <div><span>Sensor / video state</span><strong>{session.sensorStatus} / {session.videoStatus}</strong></div>
          <div><span>Received / expected snapshots</span><strong>{session.receivedSampleCount} / {session.expectedSampleCount}</strong></div>
          <div><span>Missing snapshots (final)</span><strong>{session.missingSampleCount ?? 'Pending end event'}</strong></div>
          {!session.transfer && <>
            <div><span>Firmware queued / not queued (legacy)</span><strong>{session.firmwareQueuedSamples ?? '—'} / {session.firmwareMissedSamples ?? '—'}</strong></div>
            <div><span>Live notification loss</span><strong>{session.transportMissingSamples ?? '—'}</strong></div>
            <div><span>Received BLE rate (session)</span><strong>{session.receivedHz.toFixed(1)} Hz</strong></div>
          </>}
          <div><span>Effective sensor capture frequency</span><strong>{session.effectiveSensorHz.toFixed(1)} Hz</strong></div>
        </div>
        {session.transfer && <>
          <progress aria-label={`Swing ${session.sessionId} archive retrieval`} max="100" value={session.transfer.completeness} />
          <div className="club-readings">
            <div><span>Target snapshot frequency</span><strong>{session.targetHz} Hz</strong></div>
            <div><span>Captured / expected</span><strong>{session.acquisition.capturedSnapshots} / {session.acquisition.expectedSnapshots}</strong></div>
            <div><span>Acquisition completeness</span><strong>{session.acquisition.completeness.toFixed(1)}%</strong></div>
            <div><span>Retrieved / available snapshots</span><strong>{session.transfer.retrievedSnapshots} / {session.acquisition.capturedSnapshots}</strong></div>
            <div><span>Archive retrieval completeness</span><strong>{session.transfer.completeness.toFixed(1)}%</strong></div>
            <div><span>End-to-end completeness</span><strong>{session.validation.endToEndCompleteness.toFixed(1)}%</strong></div>
            <div><span>Transfer duration / payload throughput</span><strong>{seconds(session.transfer.durationMs)} / {(session.transfer.bytesPerSecond / 1000).toFixed(1)} kB/s</strong></div>
            <div><span>Failed archive attempts</span><strong>{session.transfer.retryCount}</strong></div>
            <div><span>Archive acknowledgment</span><strong>{session.transfer.acknowledgmentStatus}</strong></div>
            <div><span>Sensor validity failures</span><strong>{session.validation.invalidSensors ?? 'Not evaluated'}</strong></div>
            <div><span>Missing event notifications</span><strong>START: {session.events.startMissing ? 'missing' : 'received'} / END: {session.events.endMissing ? 'missing' : 'received / pending'}</strong></div>
            <div><span>Video synchronization</span><strong>{session.applicationStartMs === null ? 'Unavailable — start notification missing' : 'Browser receipt timestamps preserved'}</strong></div>
          </div>
        </>}
        </>}
        {diagnostics && (session.accelerationSummary || finished) && <SwingAccelerationSummary session={session} />}
        {(diagnostics || !finished || !session.video?.blob) && <ImpactTimeline session={session} />}
        {session.errors.length > 0 && (diagnostics
          ? <ul className="club-warning protocol-error">{session.errors.map((error, i) => <li key={i}>{error}</li>)}</ul>
          : <p className="club-warning">This swing needs review. Open Diagnostics for capture details.</p>)}
        {session.storageError && <p className="club-warning" role="alert">{session.storageError}</p>}
        {session.storageError && session.transfer && <button className="secondary-button" onClick={() => recorder.retrySave(session.id)}>Retry saving session / video</button>}
        {finished && <div className="saved-video-actions">
          {diagnostics && <><button className="secondary-button" onClick={() => downloadSession(session, 'csv')}>Export sensor CSV</button>
          <button className="secondary-button" onClick={() => downloadSession(session, 'json')}>Export metadata JSON</button>
          {session.transfer && <button className="secondary-button" onClick={() => downloadSession(session, 'bin')}>Export original binary</button>}</>}
          <span className="club-note">{session.persisted ? 'Saved on this device; available here after reload.' : session.videoStorageId ? 'Video and sensor data saved in Recent swings → View all.' : 'Session is in memory. Export before leaving.'}</span>
        </div>}
        {!diagnostics && !finished && <p className="club-note">Your swing is being recorded and saved automatically.</p>}
        {!diagnostics && finished && !session.video?.blob && <p className="club-note">No video for this swing.</p>}
        {!diagnostics && finished && session.video?.blob && <SwingVideo clip={{ id: session.id, trigger: 'ble-swing', createdAt: session.applicationStartMs,
          duration: session.videoDurationMs / 1000, blob: session.video.blob, swingSession: session }} saved={!!session.videoStorageId || session.persisted} showExports={false} />}
      </details>;
    })}
    {diagnostics && <p className="club-note">BLE snapshots are separate from continuous ADC acquisition. Firmware impact summaries retain onset, peak and duration; they cannot reconstruct the high-rate waveform.</p>}
  </section>;
}
