import { SWING_VIDEO_DURATION_MS } from './swingVideoCapture.js';
import { summarizeSwingAcceleration } from './acceleration.js';
import { applyImpacts } from './impactDetection.js';

export const elapsed32 = (later, earlier) => (later - earlier) >>> 0;
const END_DRAIN_MS = 250;
const END_TIMEOUT_GRACE_MS = 30000;

// Preserve timestamped diagnostics and summarize valid recorded acceleration.
export class SwingRecorder {
  constructor({ captureVideo, persistVideo, environment = globalThis }) {
    this.environment = environment;
    this.captureVideo = captureVideo;
    this.persistVideo = persistVideo;
    this.listeners = new Set();
    this.records = [];
    this.recentSamples = [];
    this.connected = false;
    this.connectionId = null;
    this.disposed = false;
    this.notice = '';
    this.state = 'DISCONNECTED';
    this.snapshot = { state: this.state, sessions: [], notice: '', now: this.now() };
  }
  now = () => this.environment.performance.now();
  getSnapshot = () => this.snapshot;
  subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  publish = () => {
    if (this.disposed) return;
    const active = this.records.filter(record => !record.completed);
    this.state = active.some(record => !record.sensorClosed) ? 'RECORDING_SENSORS_AND_VIDEO'
      : active.some(record => !record.videoDone) ? 'RECORDING_VIDEO'
        : active.length ? 'PROCESSING' : this.terminalState ?? (this.connected ? 'READY' : 'DISCONNECTED');
    this.snapshot = { state: this.state, sessions: this.records.map(record => record.session), notice: this.notice, now: this.now() };
    for (const listener of this.listeners) listener();
  };
  attach(client, options = {}) {
    this.client = client;
    this.acceptEvent = options.acceptEvent ?? (() => true);
    if (options.captureVideo) this.captureVideo = options.captureVideo;
    if (options.persistVideo) this.persistVideo = options.persistVideo;
    this.persistImpacts = options.persistImpacts;
    this.disposed = false;
    const subscriptions = [client.subscribeTelemetry(this.onSample), client.subscribeSwingEvents(this.onEvent), client.subscribeConnection(this.onConnection)];
    if (client.subscribeImpacts) subscriptions.push(client.subscribeImpacts(this.onImpacts));
    this.onConnection(client.getSnapshot());
    // Rendering and elapsed clocks run at 10 Hz regardless of notification rate.
    this.timer = this.environment.setInterval(this.publish, 100);
    return () => { subscriptions.forEach(unsubscribe => unsubscribe()); this.dispose(); };
  }
  onConnection = state => {
    if (this.disposed) return;
    const lost = this.connectionId !== null && (state.connectionId !== this.connectionId || state.status === 'disconnected');
    if (lost) {
      for (const record of this.records) if (!record.sensorClosed) {
        record.session.errors.push('BLE disconnected before sensor collection finished.');
        this.closeSensors(record);
      }
      this.recentSamples = [];
    }
    this.connectionId = state.connectionId;
    this.connected = state.status === 'connected';
    this.terminalState = null;
    this.publish();
  };
  onEvent = event => {
    if (!this.acceptEvent()) return;
    if (this.disposed) return;
    if (event.connectionId !== this.connectionId) return;
    if (event.type === 'SWING_START') this.start(event);
    else this.end(event);
  };
  onImpacts = snapshot => {
    if (this.disposed) return;
    for (const record of this.records) {
      if (!applyImpacts(record.session, snapshot)) continue;
      if (record.finishing && this.persistImpacts) {
        record.impactWrite = (record.impactWrite ?? Promise.resolve()).catch(() => {}).then(async () => {
          await record.videoWrite;
          if (record.session.videoStorageId) await this.persistImpacts(record.session);
        }).catch(error => {
          record.session.storageError = `Impact metadata not saved: ${error.message}`; this.publish();
        });
      }
    }
    this.publish();
  };
  start(event) {
    const existing = this.records.find(record => record.session.connectionId === event.connectionId && record.session.sessionId === event.sessionId);
    if (existing) {
      if (existing.session.microcontrollerStartMs !== event.uptimeMs) this.notice = 'Conflicting swing ID received. Reconnect after an ESP32 reboot.';
      return; // Duplicate START cannot restart the camera or reset buffers.
    }
    const expected = event.sensorDurationMs * event.targetHz / 1000;
    if (!Number.isInteger(expected) || expected < 1 || expected > 20000 || event.sensorDurationMs > 60000) {
      this.notice = 'Unsupported swing duration/rate. Sensor sessions are limited to 60 seconds and 20,000 snapshots.';
      this.terminalState = 'ERROR'; this.publish(); return;
    }
    const previous = this.records.findLast(record => record.session.connectionId === event.connectionId);
    if (previous && elapsed32(event.sessionId, previous.session.sessionId) >= 0x80000000) {
      this.notice = 'Ignored an older swing start event.'; this.publish(); return;
    }
    for (const record of this.records) if (!record.sensorClosed && !record.endEvent) {
      record.session.errors.push('A new swing started before SWING_END arrived.');
      this.closeSensors(record);
    }
    const session = {
      id: this.environment.crypto.randomUUID(), sessionId: event.sessionId, connectionId: event.connectionId,
      microcontrollerStartMs: event.uptimeMs, microcontrollerEndMs: null,
      applicationStartMs: event.receivedAt, applicationEndMs: null,
      startReceivedMonoMs: event.receivedMonoMs, endReceivedMonoMs: null,
      sensorDurationMs: event.sensorDurationMs, actualSensorDurationMs: null,
      targetVideoDurationMs: SWING_VIDEO_DURATION_MS, videoDurationMs: 0,
      targetHz: event.targetHz, receivedHz: 0, effectiveSensorHz: 0,
      expectedSampleCount: expected, receivedSampleCount: 0, missingSampleCount: null,
      firmwareQueuedSamples: null, firmwareMissedSamples: null, transportMissingSamples: null,
      sequenceGaps: 0, invalidSensorSnapshots: 0, measurements: [],
      sensorStatus: 'recording', videoStatus: 'recording', status: 'RECORDING_SENSORS_AND_VIDEO',
      complete: false, valid: false, errors: [], video: null, videoStorageId: null, storageError: '',
      timingNote: 'MCU uptime and browser monotonic/wall clocks are separate; BLE receipt includes unknown latency.',
    };
    const record = { session, seen: new Set(), sensorClosed: false, videoDone: false, completed: false };
    applyImpacts(session, this.client?.impactSnapshot);
    this.records.push(record);
    this.terminalState = null;
    this.notice = '';
    record.timeout = this.environment.setTimeout(() => {
      session.errors.push('Timed out waiting for SWING_END; sensor data may be incomplete.');
      this.closeSensors(record);
    }, event.sensorDurationMs + END_TIMEOUT_GRACE_MS);
    // Start capture synchronously on event delivery, before any persistence work.
    try {
      record.capture = this.captureVideo();
      record.capture.done.then(result => {
        if (this.disposed) return;
        session.video = result;
        session.videoDurationMs = result.durationMs;
        session.errors.push(...result.errors);
        session.videoStatus = result.errors.length ? 'error' : 'finished';
        record.videoDone = true;
        this.maybeFinish(record);
        this.publish();
      }).catch(error => this.videoFailed(record, error));
    } catch (error) { this.videoFailed(record, error); }
    // A short cross-characteristic delivery reordering can place telemetry first.
    for (const sample of this.recentSamples) this.collect(record, sample);
    this.publish();
  }
  videoFailed(record, error) {
    if (this.disposed) return;
    record.session.errors.push(`Video recording failed: ${error.message}`);
    record.session.videoStatus = 'error';
    record.videoDone = true;
    this.maybeFinish(record);
    this.publish();
  }
  end(event) {
    const record = this.records.find(item => item.session.connectionId === event.connectionId && item.session.sessionId === event.sessionId);
    if (!record) { this.notice = `SWING_END for ${event.sessionId} arrived without SWING_START. No session was fabricated.`; this.publish(); return; }
    if (record.endEvent || record.sensorClosed) return;
    const session = record.session;
    const duration = elapsed32(event.uptimeMs, session.microcontrollerStartMs);
    if (duration >= 0x80000000) { this.notice = 'Ignored a swing end timestamp preceding its start.'; this.publish(); return; }
    record.endEvent = event;
    this.environment.clearTimeout(record.timeout);
    session.microcontrollerEndMs = event.uptimeMs;
    session.actualSensorDurationMs = duration;
    session.endReceivedMonoMs = event.receivedMonoMs;
    session.sensorEndReceivedAt = event.receivedAt;
    session.firmwareQueuedSamples = event.queuedSamples;
    session.firmwareMissedSamples = event.missedSamples;
    session.sensorStatus = 'draining';
    if (event.queuedSamples + event.missedSamples !== session.expectedSampleCount) session.errors.push('Firmware sample counters do not match the expected slot count.');
    // END never touches the independent video timer. Allow late notification callbacks.
    record.drainTimer = this.environment.setTimeout(() => this.closeSensors(record), END_DRAIN_MS);
    this.publish();
  }
  onSample = sample => {
    if (!this.acceptEvent()) return;
    if (this.disposed) return;
    this.recentSamples.push(sample);
    if (this.recentSamples.length > 512) this.recentSamples.splice(0, 256);
    for (const record of this.records) if (!record.sensorClosed) this.collect(record, sample);
  };
  collect(record, sample) {
    const session = record.session;
    const relativeMs = elapsed32(sample.uptimeMs, session.microcontrollerStartMs);
    if (sample.connectionId !== session.connectionId || relativeMs >= session.sensorDurationMs || record.seen.has(sample.seq)) return;
    const previous = session.measurements.at(-1);
    if (previous) {
      const step = (sample.seq - previous.seq + 65536) % 65536;
      if (step > 0 && step < 32768) session.sequenceGaps += step - 1;
    }
    record.seen.add(sample.seq);
    session.measurements.push({ ...sample, relativeMs });
    session.receivedSampleCount++;
    if ((sample.flags & 7) !== 7) session.invalidSensorSnapshots++;
    const span = sample.receivedMonoMs - session.measurements[0].receivedMonoMs;
    session.receivedHz = span > 0 ? (session.receivedSampleCount - 1) * 1000 / span : 0;
    session.effectiveSensorHz = session.receivedSampleCount * 1000 / session.sensorDurationMs;
  }
  closeSensors(record) {
    if (record.sensorClosed) return;
    record.sensorClosed = true;
    this.environment.clearTimeout(record.timeout);
    this.environment.clearTimeout(record.drainTimer);
    const session = record.session;
    session.sensorStatus = record.endEvent ? 'finished' : 'incomplete';
    session.accelerationSummary = summarizeSwingAcceleration(session);
    session.missingSampleCount = Math.max(0, session.expectedSampleCount - session.receivedSampleCount);
    session.transportMissingSamples = session.firmwareQueuedSamples === null ? null : Math.max(0, session.firmwareQueuedSamples - session.receivedSampleCount);
    if (session.missingSampleCount) session.errors.push(`${session.missingSampleCount} expected telemetry snapshots were not received.`);
    if (session.receivedSampleCount > session.expectedSampleCount || (session.firmwareQueuedSamples !== null && session.receivedSampleCount > session.firmwareQueuedSamples)) session.errors.push('Received snapshot count exceeds firmware counters.');
    if (session.invalidSensorSnapshots) session.errors.push(`${session.invalidSensorSnapshots} snapshots contain unavailable sensors.`);
    this.maybeFinish(record);
    this.publish();
  }
  async maybeFinish(record) {
    if (this.disposed) return;
    const session = record.session;
    session.status = !record.sensorClosed ? 'RECORDING_SENSORS_AND_VIDEO' : !record.videoDone ? 'RECORDING_VIDEO' : 'PROCESSING';
    if (!record.sensorClosed || !record.videoDone || record.finishing) return;
    record.finishing = true;
    session.applicationEndMs = Date.now();
    session.complete = Boolean(record.endEvent && session.video?.blob && session.videoStatus === 'finished');
    session.valid = session.complete && session.errors.length === 0;
    this.publish();
    // Store raw samples beside the video in the existing IndexedDB library.
    if (session.video?.blob && this.persistVideo) {
      try {
        const metadata = { ...session, status: session.valid ? 'COMPLETE' : 'ERROR', video: { ...session.video, blob: undefined,
          mimeType: session.video.blob.type, bytes: session.video.blob.size }, videoStorageId: session.id };
        record.videoWrite = this.persistVideo({ id: session.id, kind: 'video', trigger: 'ble-swing', createdAt: session.applicationStartMs,
          duration: session.videoDurationMs / 1000, blob: session.video.blob, swingSession: metadata });
        await record.videoWrite;
        session.videoStorageId = session.id;
      } catch (error) {
        session.storageError = `Not saved to the video library: ${error.message} Download this session before leaving.`;
      }
    }
    if (this.disposed) return;
    record.completed = true;
    session.status = session.valid ? 'COMPLETE' : 'ERROR';
    this.terminalState = session.status;
    this.publish();
    this.environment.clearTimeout(this.readyTimer);
    this.readyTimer = this.environment.setTimeout(() => { this.terminalState = null; this.publish(); }, 1000);
  }
  stopVideos = () => {
    for (const record of this.records) if (!record.videoDone) record.capture?.stop('Camera stopped before the five-second video finished.');
  };
  dispose() {
    this.disposed = true;
    this.environment.clearInterval(this.timer);
    this.environment.clearTimeout(this.readyTimer);
    for (const record of this.records) {
      this.environment.clearTimeout(record.timeout);
      this.environment.clearTimeout(record.drainTimer);
      if (!record.videoDone) record.capture?.dispose();
    }
  }
}
