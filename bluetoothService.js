// Protocol from the supplied service for the already-flashed Course Corrector ESP32.
export const SERVICE_UUID = 'a9081000-17c4-4e70-8c24-174219c76510';
export const TELEMETRY_UUID = 'a9081001-17c4-4e70-8c24-174219c76510';
// Verified against CourseCorrector_Swing_BLE/TelemetryProtocol.h.
export const SWING_EVENT_UUID = 'a9081002-17c4-4e70-8c24-174219c76510';
import { createAssembler, decodeSwingEvent } from './src/telemetryDecoder.js';
export { STRAIN_LABELS, decodePacket, createAssembler, decodeSwingEvent } from './src/telemetryDecoder.js';
import { ArchiveService } from './src/archiveService.js';
import { ImpactArchive } from './src/impactDetection.js';
export const ARCHIVE_CONTROL_UUID = 'a9081003-17c4-4e70-8c24-174219c76510';
export const ARCHIVE_DATA_UUID = 'a9081004-17c4-4e70-8c24-174219c76510';

// Counts complete snapshots received in a rolling second, independently of ADC rate.
export class ReceivedRate {
  constructor(startedAt) { this.startedAt = startedAt; this.times = []; this.head = 0; }
  add(now) { this.times.push(now); }
  value(now) {
    while (this.head < this.times.length && this.times[this.head] <= now - 1000) this.head++;
    if (this.head > 512) { this.times = this.times.slice(this.head); this.head = 0; }
    const duration = Math.min(1000, now - this.startedAt);
    return duration > 0 ? (this.times.length - this.head) * 1000 / duration : 0;
  }
}

export function bluetoothSupport(environment = globalThis) {
  if (!environment.isSecureContext) return 'Bluetooth needs HTTPS or localhost. Open the app on a secure address.';
  if (!environment.navigator?.bluetooth?.requestDevice) {
    return 'Web Bluetooth is unavailable here. Open this app in Chrome or Edge on Windows with Bluetooth enabled.';
  }
  return '';
}

function connectionError(error, stage) {
  if (error.name === 'NotFoundError' && stage === 'choosing') return 'No ESP32 selected. Click Connect ESP32 to try again.';
  if (error.name === 'NotFoundError') return 'The ESP32 is missing the required BLE service, telemetry or swing event characteristic. Check the firmware UUIDs.';
  if (error.name === 'SecurityError' || error.name === 'NotAllowedError') return 'Bluetooth permission was blocked. Allow Bluetooth for this site and open it directly in Chrome or Edge.';
  if (error.name === 'NetworkError') return 'The ESP32 could not be reached. Keep it nearby, enable Bluetooth, and close other apps connected to it.';
  return error.message || 'Bluetooth connection failed. Try reconnecting the ESP32.';
}

// A single firmware target. Transport state lives outside React for lifecycle testing.
export class ClubBluetooth {
  constructor(environment = globalThis) {
    this.environment = environment;
    this.listeners = new Set();
    this.telemetryListeners = new Set();
    this.eventListeners = new Set();
    this.connectionListeners = new Set();
    this.impactListeners = new Set();
    this.connectionId = 0;
    this.attempt = null;
    this.rememberedDevice = null;
    this.publishTimer = null;
    this.state = {
      status: 'disconnected', deviceName: '', error: '', notice: '', canReconnect: false,
      sample: null, stats: { good: 0, missing: 0, invalid: 0 }, lastReceivedAt: null, protocolError: '',
      receivedHz: 0, invalidEvents: 0, eventError: '', connectionId: 0,
      operatingMode: 'unknown', ready: false, archiveState: 'Unknown', failedReads: 0,
    };
    this.snapshot = this.state;
  }

  now = () => (this.environment.performance ?? globalThis.performance).now();
  getSnapshot = () => this.snapshot;
  subscribeTelemetry = listener => { this.telemetryListeners.add(listener); return () => this.telemetryListeners.delete(listener); };
  subscribeSwingEvents = listener => { this.eventListeners.add(listener); return () => this.eventListeners.delete(listener); };
  subscribeConnection = listener => { this.connectionListeners.add(listener); return () => this.connectionListeners.delete(listener); };
  subscribeImpacts = listener => { this.impactListeners.add(listener); return () => this.impactListeners.delete(listener); };
  refreshImpacts = async () => {
    const attempt = this.attempt, impacts = this.impacts;
    if (!attempt || !impacts || this.state.status !== 'connected') return;
    const snapshot = await impacts.refresh();
    if (this.attempt !== attempt) return;
    this.impactSnapshot = { ...snapshot, connectionId: attempt.id };
    this.update({ impacts: this.impactSnapshot }, true);
    this.emit(this.impactListeners, this.impactSnapshot);
  };
  emit(listeners, value) {
    for (const listener of listeners) {
      try { listener(value); }
      catch (error) { this.update({ error: `Recording listener failed: ${error.message}` }, true); }
    }
  }
  subscribe = listener => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  publish = () => {
    clearTimeout(this.publishTimer);
    this.publishTimer = null;
    this.snapshot = this.state;
    for (const listener of this.listeners) listener();
  };
  update(patch, throttle = false) {
    const previousStatus = this.state.status;
    this.state = { ...this.state, ...patch };
    if (this.state.status !== previousStatus) this.emit(this.connectionListeners, this.state);
    if (!throttle) this.publish();
    else if (!this.publishTimer) this.publishTimer = setTimeout(this.publish, 100);
  }

  release(attempt) {
    if (!attempt) return;
    clearInterval(attempt.rateTimer);
    clearInterval(attempt.impactTimer);
    attempt.telemetry?.removeEventListener('characteristicvaluechanged', attempt.onValue);
    attempt.events?.removeEventListener('characteristicvaluechanged', attempt.onEvent);
    attempt.device?.removeEventListener('gattserverdisconnected', attempt.onDisconnect);
    // A cancelled attempt completing late must not disconnect a newer one to this device.
    if (this.attempt?.device !== attempt.device && attempt.device?.gatt?.connected) attempt.device.gatt.disconnect();
  }

  disconnect = (notice = 'ESP32 disconnected.') => {
    const attempt = this.attempt;
    this.attempt = null;
    this.archive = null;
    this.impacts = null;
    this.impactSnapshot = null;
    this.initializing = false;
    this.release(attempt);
    this.update({ status: 'disconnected', impacts: null, ready: false, operatingMode: 'unknown', sample: null, lastReceivedAt: null, receivedHz: 0, error: '', protocolError: '', notice });
  };

  dispose = () => {
    this.disconnect('');
    clearTimeout(this.publishTimer);
  };

  initializeArchive = async () => {
    const attempt = this.attempt, archive = this.archive;
    if (!archive || !attempt || this.initializing) return;
    this.initializing = true;
    this.update({ status: 'initializing', ready: false, error: '' });
    try {
      const metadata = await archive.metadata();
      this.update({ operatingMode: metadata.archiveOnly ? 'archive' : 'legacy', archiveState: ['None', 'Capturing', 'Complete', 'Aborted'][metadata.state] });
      if (metadata.state === 1) throw new Error('Firmware is capturing. Keep the club still, then retry initialization.');
      if (metadata.state === 2 && !metadata.acknowledged) {
        this.update({ status: 'recovering' });
        if (!this.recoverArchive) throw new Error('Session storage is not ready. Retry initialization.');
        await this.recoverArchive(archive, metadata);
      }
      archive.check();
      await archive.setMode(1);
      archive.check();
      this.update({ status: 'connected', operatingMode: 'archive', ready: true, error: '',
        notice: metadata.state === 3 ? 'Previous acquisition was aborted; firmware cannot retrieve it. Archive-only mode verified.' : 'Archive-only mode verified. Ready for a swing.' });
    } catch (error) {
      if (this.attempt === attempt) this.update({ status: 'initialization-error', ready: false, error: error.message });
    } finally { if (this.attempt === attempt) this.initializing = false; }
  };

  useLegacyMode = async () => {
    if (!this.archive || this.initializing) return;
    const archive = this.archive;
    try {
      const metadata = await archive.metadata();
      if (metadata.state === 1 || (metadata.state === 2 && !metadata.acknowledged)) throw new Error('Recover and save the outstanding archive before selecting legacy mode.');
      await archive.setMode(0);
      archive.check();
      this.update({ status: 'connected', operatingMode: 'legacy', ready: true, error: '', notice: 'Explicit legacy mode: live notifications may be lost. Reconnect to restore archive-only mode.' });
    } catch (error) { this.update({ error: error.message }); }
  };

  connect = async (reuse = false) => {
    if (this.attempt) return;
    const unsupported = bluetoothSupport(this.environment);
    if (unsupported) { this.update({ error: unsupported }); return; }
    const attempt = {};
    attempt.id = ++this.connectionId;
    this.attempt = attempt;
    let stage = reuse && this.rememberedDevice ? 'connecting' : 'choosing';
    this.update({ status: stage, error: '', notice: '', protocolError: '', sample: null,
      operatingMode: 'unknown', ready: false, archiveState: 'Unknown', failedReads: 0,
      stats: { good: 0, missing: 0, invalid: 0 }, lastReceivedAt: null,
      receivedHz: 0, invalidEvents: 0, eventError: '', connectionId: attempt.id });
    const current = () => this.attempt === attempt;
    try {
      // Invoke the chooser before any await to preserve the button's user activation.
      attempt.device = stage === 'connecting' ? this.rememberedDevice
        : await this.environment.navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE_UUID] }] });
      if (!current()) return;
      this.rememberedDevice = attempt.device;
      stage = 'connecting';
      this.update({ status: stage, deviceName: attempt.device.name || 'Course Corrector ESP32', canReconnect: true });
      attempt.onDisconnect = () => {
        if (current()) this.disconnect('Connection lost. Power on the ESP32 and click Reconnect ESP32.');
      };
      attempt.device.addEventListener('gattserverdisconnected', attempt.onDisconnect);
      const server = await attempt.device.gatt.connect();
      if (!current()) return;
      const service = await server.getPrimaryService(SERVICE_UUID);
      if (!current()) return;
      attempt.telemetry = await service.getCharacteristic(TELEMETRY_UUID);
      if (!current()) return;
      attempt.events = await service.getCharacteristic(SWING_EVENT_UUID);
      if (!current()) return;
      attempt.control = await service.getCharacteristic(ARCHIVE_CONTROL_UUID);
      if (!current()) return;
      attempt.data = await service.getCharacteristic(ARCHIVE_DATA_UUID);
      if (!current()) return;
      if (!attempt.control.properties.write || !attempt.data.properties.read) throw new Error('Firmware archive characteristics require write with response and read support.');
      if (!attempt.telemetry.properties.notify || !attempt.events.properties.notify) throw new Error('Both ESP32 telemetry and swing event characteristics must support notifications.');
      const rate = new ReceivedRate(this.now());
      const accept = createAssembler(
        value => {
          const sample = { ...value, receivedAt: Date.now(), receivedMonoMs: this.now(), connectionId: attempt.id };
          rate.add(sample.receivedMonoMs);
          this.emit(this.telemetryListeners, sample);
          this.update({ sample, lastReceivedAt: sample.receivedAt, protocolError: '' }, true);
        },
        stats => this.update({ stats }, true),
        protocolError => this.update({ protocolError }, true),
      );
      attempt.onValue = event => { if (current()) accept(event.target.value); };
      attempt.onEvent = notification => {
        if (!current()) return;
        let event;
        try { event = decodeSwingEvent(notification.target.value); }
        catch (error) {
          this.update({ invalidEvents: this.state.invalidEvents + 1, eventError: error.message }, true);
          return;
        }
        this.update({ eventError: '' }, true);
        this.emit(this.eventListeners, { ...event, mode: this.state.operatingMode, receivedAt: Date.now(), receivedMonoMs: this.now(), connectionId: attempt.id });
      };
      attempt.telemetry.addEventListener('characteristicvaluechanged', attempt.onValue);
      attempt.events.addEventListener('characteristicvaluechanged', attempt.onEvent);
      await attempt.telemetry.startNotifications();
      if (!current()) return;
      await attempt.events.startNotifications();
      if (!current()) return;
      if (!attempt.device.gatt.connected) throw new Error('BLE disconnected during setup. Try reconnecting the ESP32.');
      attempt.rateTimer = setInterval(() => this.update({ receivedHz: rate.value(this.now()) }, true), 100);
      this.archive = new ArchiveService(attempt.control, attempt.data, { current,
        onFailure: () => this.update({ failedReads: this.state.failedReads + 1 }, true) });
      this.impacts = new ImpactArchive(this.archive);
      await this.initializeArchive();
      if (!current()) return;
      // Optional summaries cannot prevent archive initialization or camera capture.
      void this.refreshImpacts();
      attempt.impactTimer = setInterval(() => { void this.refreshImpacts(); }, 1000);
    } catch (error) {
      if (!current()) return;
      this.attempt = null;
      this.release(attempt);
      this.update({ status: 'disconnected', error: connectionError(error, stage), sample: null, lastReceivedAt: null });
    } finally {
      if (!current()) this.release(attempt);
    }
  };
}
