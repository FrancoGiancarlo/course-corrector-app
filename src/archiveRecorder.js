import { elapsed32, validateArchive } from './archiveService.js';
import { saveSession, listSessions } from './sessionStorage.js';
import { summarizeSwingAcceleration } from './acceleration.js';
import { applyImpacts } from './impactDetection.js';

const terminalVideo = status => !['VIDEO_RECORDING', 'VIDEO_FINALIZING'].includes(status);

// Sensor acquisition/transfer and video have separate lifetimes. UI snapshots run
// at 10 Hz; complete validated pages stay in service-owned buffers.
export class ArchiveRecorder {
  constructor({ captureVideo, persist = saveSession, list = listSessions, environment = globalThis } = {}) {
    Object.assign(this, { captureVideo, persist, list, environment });
    this.records = []; this.listeners = new Set(); this.state = 'DISCONNECTED'; this.notice = '';
    this.snapshot = { state: this.state, sessions: [], notice: '', now: 0 };
    this.disposed = true;
  }
  now = () => this.environment.performance.now();
  subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  getSnapshot = () => this.snapshot;
  publish = () => {
    if (this.disposed) return;
    this.snapshot = { state: this.state, sessions: this.records.map(r => r.session), notice: this.notice, now: this.now() };
    for (const listener of this.listeners) listener();
  };
  attach(client, captureVideo) {
    this.client = client; this.captureVideo = captureVideo ?? this.captureVideo; this.disposed = false;
    const lifetime = this.lifetime = {};
    const recover = (archive, meta) => this.runRecovery(archive, meta);
    client.recoverArchive = recover;
    const unsub = [client.subscribeConnection(this.onConnection), client.subscribeSwingEvents(this.onEvent)];
    if (client.subscribeImpacts) unsub.push(client.subscribeImpacts(this.onImpacts));
    this.onConnection(client.getSnapshot());
    this.timer = this.environment.setInterval(this.publish, 100);
    this.pollTimer = this.environment.setInterval(() => { void this.poll(); }, 1000);
    this.loaded = this.list().then(async sessions => {
      if (this.disposed || this.lifetime !== lifetime) return;
      for (const session of sessions) {
        if (this.records.some(r => r.session.id === session.id)) continue;
        session.accelerationSummary = summarizeSwingAcceleration(session);
        if (!terminalVideo(session.videoStatus)) {
          session.videoStatus = 'VIDEO_UNAVAILABLE';
          session.video.status = session.videoStatus;
          session.errors.push('Browser closed before video was finalized.');
          session.status = session.transfer.acknowledged ? 'COMPLETE' : 'ERROR';
        }
        if (!['COMPLETE', 'ERROR'].includes(session.status)) {
          session.status = 'ERROR';
          session.errors.push('Page closed before the session outcome was confirmed. Saved measurements remain available; reconnect to inspect the firmware archive.');
        }
        this.records.push({ session, historical: true, writes: Promise.resolve() });
      }
      this.records.sort((a, b) => a.session.createdAt - b.session.createdAt);
      this.publish();
    }).catch(error => { if (!this.disposed) { this.notice = `Cannot load saved sessions: ${error.message}`; this.publish(); } });
    return () => {
      if (client.recoverArchive === recover) client.recoverArchive = null;
      unsub.forEach(fn => fn()); this.dispose();
    };
  }
  onConnection = connection => {
    if (connection.status === 'disconnected') {
      this.state = 'DISCONNECTED';
      for (const record of this.records) if (!record.historical && !record.session.transfer.acknowledged) {
        record.session.errors.push('BLE disconnected. Reconnect to recover a completed archive; interrupted firmware captures are not recoverable.');
        record.session.status = 'ERROR';
        record.session.sensorStatus = 'interrupted';
      }
    } else if (['choosing', 'connecting'].includes(connection.status)) this.state = 'CONNECTING';
    else if (connection.status === 'initializing') this.state = 'INITIALIZING';
    else if (connection.status === 'recovering') this.state = 'RECOVERING_PREVIOUS_ARCHIVE';
    else if (connection.status === 'initialization-error') this.state = 'ERROR';
    else if (connection.status === 'connected') { this.state = 'READY'; this.notice = ''; }
    this.publish();
  };
  find(meta) {
    return this.records.find(r => !r.historical && r.session.connectionId === this.client.state.connectionId &&
      r.session.sessionId === meta.sessionId && (meta.startMs === undefined || r.session.microcontrollerStartMs === meta.startMs));
  }
  onImpacts = snapshot => {
    if (this.disposed) return;
    for (const record of this.records) {
      if ((record.historical && record.session.impactBootId === undefined) || !applyImpacts(record.session, snapshot)) continue;
      // Save late-finalized impacts even after sensor ACK / video completion.
      if (record.session.persisted) void this.save(record).catch(error => {
        record.session.storageError = `Impact metadata not saved: ${error.message}`; this.publish();
      });
    }
    this.publish();
  };
  create(meta, event) {
    const id = this.environment.crypto.randomUUID();
    const session = {
      id, applicationSessionId: id, sessionId: meta.sessionId, firmwareSessionId: meta.sessionId,
      connectionId: this.client.state.connectionId, createdAt: Date.now(),
      microcontrollerStartMs: meta.startMs, microcontrollerEndMs: null,
      applicationStartMs: event?.receivedAt ?? null, applicationEndMs: null,
      startReceivedMonoMs: event?.receivedMonoMs ?? null,
      timestamps: { firmwareStartMs: meta.startMs, firmwareEndMs: null, applicationStartMs: event?.receivedAt ?? null, applicationEndMs: null },
      sensorDurationMs: event?.sensorDurationMs ?? 2000, targetHz: event?.targetHz ?? 200,
      targetVideoDurationMs: 5000, videoDurationMs: 0, effectiveSensorHz: 0,
      expectedSampleCount: meta.expected, receivedSampleCount: 0, missingSampleCount: null,
      acquisition: { targetFrequencyHz: event?.targetHz ?? 200, durationMs: 2000, expectedSnapshots: meta.expected,
        capturedSnapshots: 0, missingSnapshots: null, completeness: 0 },
      transfer: { mode: 'archive', retrievedSnapshots: 0, retryCount: 0, durationMs: 0, completeness: 0, acknowledged: false, acknowledgmentStatus: 'pending', bytesPerSecond: 0 },
      validation: { valid: false, integrityValid: false, endToEndCompleteness: 0, issues: [] },
      events: { startMissing: !event, endMissing: false },
      measurements: [], sensorStatus: 'recording', videoStatus: event ? 'VIDEO_RECORDING' : 'VIDEO_UNAVAILABLE',
      video: { durationMs: 5000, storageReference: null, status: event ? 'VIDEO_RECORDING' : 'VIDEO_UNAVAILABLE', blob: null },
      status: 'ACQUIRING_SENSOR_DATA', errors: event ? [] : ['SWING_START was not received. Video is unavailable; browser start timing is unknown.'],
      storageError: '', persisted: false, valid: false,
      timingNote: 'MCU uptime, browser receipt and video clocks are separate and unsynchronized.',
    };
    const record = { session, writes: Promise.resolve(), waitUntil: this.now() + session.sensorDurationMs + 250 };
    applyImpacts(session, this.client.impactSnapshot);
    this.records.push(record);
    return record;
  }
  onEvent = event => {
    if (this.disposed || event.connectionId !== this.client.state.connectionId || event.mode !== 'archive') return;
    if (event.type === 'SWING_START') {
      const existing = this.find({ sessionId: event.sessionId });
      if (existing) return;
      const previous = this.records.findLast(r => !r.historical && r.session.connectionId === event.connectionId);
      if (previous && elapsed32(event.sessionId, previous.session.sessionId) >= 0x80000000) return;
      if (event.sensorDurationMs !== 2000 || event.targetHz !== 200) {
        this.notice = 'Unexpected capture duration/rate; archive metadata recovery will preserve the data.'; return;
      }
      const overlap = this.records.some(r => !terminalVideo(r.session.videoStatus));
      const record = this.create({ sessionId: event.sessionId, startMs: event.uptimeMs, expected: 400 }, event);
      this.state = 'ACQUIRING_SENSOR_DATA'; this.client.update({ ready: false });
      if (overlap) {
        record.session.videoStatus = 'VIDEO_UNAVAILABLE';
        record.session.video.status = 'VIDEO_UNAVAILABLE';
        record.session.errors.push('Video overlaps an earlier swing. Existing recording continues; this session is sensor-only.');
      } else {
        try {
          record.capture = this.captureVideo();
          record.capture.done.then(result => this.finishVideo(record, result)).catch(error => this.finishVideo(record, { errors: [error.message], blob: null, durationMs: 0 }));
        } catch (error) { void this.finishVideo(record, { errors: [error.message], blob: null, durationMs: 0 }); }
      }
      this.publish();
    } else {
      const record = this.find({ sessionId: event.sessionId });
      if (record?.endEvent || record?.session.transfer.acknowledged) return;
      if (record) {
        record.endEvent = event; record.waitUntil = 0;
        record.session.sensorStatus = 'finished';
        record.session.microcontrollerEndMs = event.uptimeMs;
        // END A/B mean archived/uncaptured only in archive mode.
        record.session.endCounters = { captured: event.queuedSamples, uncaptured: event.missedSamples };
      }
      void this.poll(true);
    }
  };
  async finishVideo(record, result) {
    if (this.disposed) return;
    const s = record.session;
    s.videoStatus = 'VIDEO_FINALIZING'; this.publish();
    s.video = { ...s.video, ...result, storageReference: result.blob ? s.id : null, status: result.errors.length ? 'VIDEO_ERROR' : 'VIDEO_COMPLETE' };
    s.videoDurationMs = result.durationMs;
    s.errors.push(...result.errors);
    s.videoStatus = s.video.status;
    this.finalize(record);
    try { await this.save(record); }
    catch (error) { s.storageError = `Video/session save failed: ${error.message}. Retry saving before leaving.`; }
    this.publish();
  }
  save(record) {
    if (this.disposed) return Promise.resolve();
    const copy = structuredClone(record.session);
    copy.persisted = true; copy.storageError = '';
    copy.sensorPersisted = copy.validation.integrityValid && copy.measurements.length === copy.acquisition.capturedSnapshots;
    const write = record.writes.catch(() => {}).then(() => this.persist(copy));
    record.writes = write;
    return write.then(() => { record.session.persisted = true; record.session.sensorPersisted = copy.sensorPersisted; record.session.storageError = ''; });
  }
  finalize(record) {
    const s = record.session;
    if (!s.transfer.acknowledged || !terminalVideo(s.videoStatus)) return;
    s.status = 'COMPLETE'; s.applicationEndMs = Date.now(); s.timestamps.applicationEndMs = s.applicationEndMs;
    s.valid = s.validation.valid;
  }
  async poll(force = false) {
    const client = this.client;
    if (this.disposed || this.busy || client.state.status !== 'connected' || client.state.operatingMode !== 'archive' || (!force && this.state === 'ERROR')) return;
    if (this.records.some(r => !r.historical && r.session.connectionId === client.state.connectionId && r.session.sensorStatus === 'recording' && r.waitUntil > this.now())) return;
    this.busy = true;
    const archive = client.archive;
    try {
      const meta = await archive.metadata();
      if (this.disposed) return;
      client.update({ archiveState: ['None', 'Capturing', 'Complete', 'Aborted'][meta.state] }, true);
      if (meta.state === 1) {
        const record = this.find(meta) ?? this.create(meta);
        record.waitUntil = this.now() + 1000;
        this.state = 'ACQUIRING_SENSOR_DATA'; client.update({ ready: false });
      } else if (meta.state === 2 && !meta.acknowledged) await this.recover(archive, meta);
      else if (meta.state === 3) {
        this.notice = 'Firmware acquisition was aborted. Its partial archive is unavailable through this protocol.';
        this.state = 'ERROR';
        const record = this.find(meta) ?? this.create(meta);
        record.session.sensorStatus = 'aborted'; record.session.status = 'ERROR';
        record.session.acquisition.capturedSnapshots = meta.captured;
        record.session.errors.push(this.notice);
        await this.save(record);
      } else if (meta.state === 2 && meta.acknowledged) {
        // ACK may have reached firmware while its response was lost.
        const record = this.find(meta);
        if (record?.session.validation.integrityValid && record.session.sensorPersisted && !record.session.transfer.acknowledged) {
          record.session.transfer.acknowledged = true; record.session.transfer.acknowledgmentStatus = 'confirmed by metadata';
          this.finalize(record); await this.save(record); this.state = 'READY'; client.update({ ready: true });
        }
      } else if (this.records.some(r => !r.historical && r.session.connectionId === client.state.connectionId && r.session.sensorStatus === 'recording')) {
        throw new Error('Firmware archive disappeared. It may have rebooted; reconnect before another swing.');
      }
    } catch (error) { if (client.archive === archive) this.fail(error); }
    finally { this.busy = false; this.publish(); }
  }
  async runRecovery(archive, meta) {
    if (this.busy) throw new Error('Archive recovery is already running.');
    this.busy = true;
    try { await this.recover(archive, meta); }
    catch (error) { if (this.client.archive === archive) this.fail(error); throw error; }
    finally { this.busy = false; }
  }
  async recover(archive, meta) {
    const record = this.find(meta) ?? this.create(meta), s = record.session;
    const check = () => { archive.check(); if (this.disposed) throw new Error('Session manager unmounted; archive was not acknowledged.'); };
    check();
    s.sensorStatus = 'finished'; s.events.endMissing = !record.endEvent;
    s.microcontrollerEndMs = meta.endMs; s.timestamps.firmwareEndMs = meta.endMs;
    s.actualSensorDurationMs = elapsed32(meta.endMs, meta.startMs);
    s.acquisition.capturedSnapshots = meta.captured; s.acquisition.expectedSnapshots = meta.expected;
    s.expectedSampleCount = meta.expected;
    s.acquisition.missingSnapshots = s.missingSampleCount = meta.expected - meta.captured;
    s.acquisition.completeness = meta.captured / meta.expected * 100;
    s.effectiveSensorHz = meta.captured * 1000 / s.sensorDurationMs;
    const started = this.now(), failures = this.client.state.failedReads;
    this.state = s.status = 'RETRIEVING_ARCHIVE'; this.client.update({ ready: false }); this.publish();
    try {
      s.measurements = []; s.transfer.retrievedSnapshots = s.receivedSampleCount = 0;
      s.accelerationSummary = null;
      s.transfer.completeness = 0; s.validation.integrityValid = false;
      s.measurements = await archive.retrieve(meta, (count, page) => {
        s.measurements.push(...page);
        s.transfer.retrievedSnapshots = s.receivedSampleCount = count;
        s.transfer.completeness = meta.captured ? count / meta.captured * 100 : 100;
        s.transfer.durationMs = this.now() - started;
        s.transfer.retryCount = this.client.state.failedReads - failures;
      });
      check();
      this.state = s.status = 'VALIDATING_DATA'; this.publish();
      s.validation = validateArchive(meta, s.measurements);
      s.accelerationSummary = summarizeSwingAcceleration(s);
      s.transfer.completeness = s.validation.retrievalCompleteness;
      s.transfer.durationMs = Math.max(0, this.now() - started);
      s.transfer.retryCount = this.client.state.failedReads - failures;
      s.transfer.bytesPerSecond = s.transfer.durationMs ? s.transfer.retrievedSnapshots * 60000 / s.transfer.durationMs : 0;
      s.validation.issues.forEach(issue => { if (!s.errors.includes(issue)) s.errors.push(issue); });
      if (s.endCounters && (s.endCounters.captured !== meta.captured || s.endCounters.uncaptured !== meta.expected - meta.captured)) {
        throw new Error('SWING_END counters disagree with archive metadata. Archive retained for review; not acknowledged.');
      }
      this.state = s.status = 'SAVING_SESSION'; this.publish();
      await this.save(record);
      check();
      this.state = s.status = 'ACKNOWLEDGING_SESSION'; this.publish();
      s.transfer.acknowledgmentStatus = 'pending response';
      await archive.acknowledge(meta.sessionId);
      check();
      s.transfer.acknowledged = true; s.transfer.acknowledgmentStatus = 'confirmed';
      s.status = 'COMPLETE';
      // COMPLETE here describes sensor transfer; final session waits for video.
      if (!terminalVideo(s.videoStatus)) s.status = 'WAITING_FOR_VIDEO';
      this.finalize(record);
      await this.save(record);
      check();
      this.state = 'COMPLETE'; this.publish();
      this.state = 'READY'; this.client.update({ ready: this.client.state.status === 'connected', archiveState: 'Complete / acknowledged' });
    } catch (error) {
      s.status = 'ERROR'; s.storageError = error.message;
      throw error;
    } finally {
      if (!s.transfer.acknowledged) {
        s.transfer.durationMs = Math.max(0, this.now() - started);
        s.transfer.retryCount = this.client.state.failedReads - failures;
      }
      this.publish();
    }
  }
  fail(error) { if (!this.disposed) { this.state = this.client.state.status === 'disconnected' ? 'DISCONNECTED' : 'ERROR'; this.notice = error.message; this.client.update({ ready: false }); this.publish(); } }
  retry = () => {
    this.notice = '';
    if (this.client.state.status === 'initialization-error') return this.client.initializeArchive();
    return this.poll(true);
  };
  retrySave = async id => {
    const record = this.records.find(r => r.session.id === id);
    if (!record) return;
    try { this.finalize(record); await this.save(record); }
    catch (error) { record.session.storageError = error.message; }
    this.publish();
  };
  stopVideos = () => { for (const r of this.records) if (!terminalVideo(r.session.videoStatus)) r.capture?.stop('Camera stopped before video finished.'); };
  dispose() {
    this.disposed = true;
    this.environment.clearInterval(this.timer); this.environment.clearInterval(this.pollTimer);
    for (const r of this.records) r.capture?.dispose();
  }
}
