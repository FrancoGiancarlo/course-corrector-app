// Optional UI integration check: local Playwright + system Chrome, mocked GATT.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';
import { snapshot, swingEvent } from './bleFixtures.mjs';
import { impactMetadata, impactEvent } from './impactFixtures.mjs';
import { chromium } from '../.camera-check.local/node_modules/playwright/index.mjs';

const root = resolve('dist');
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
  if (!path.startsWith(root + sep)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' })[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/models/**', (route) => route.abort());
  await page.route('https://cdn.jsdelivr.net/**', (route) => route.abort());
  // Deterministic inference lets the real recording/archive flow verify pose persistence.
  await page.route('**/vision_bundle-*.js', route => route.fulfill({ contentType: 'text/javascript', body: `
    export const FilesetResolver = { forVisionTasks: async () => ({}) };
    export const PoseLandmarker = { createFromOptions: async () => ({ close() {}, detectForVideo() {
      const points = Array.from({length: 33}, (_, i) => ({x: 0.4 + i % 2 * 0.2, y: 0.15 + i / 45, z: 0, visibility: 1}));
      points[11] = {x: 0.3, y: 0.3}; points[12] = {x: 0.7, y: 0.4};
      points[23].x = 0.5; points[24].x = 0.7;
      return {landmarks: [points], close() {}};
    } }) };
  ` }));
  await page.addInitScript(() => {
    const telemetry = new EventTarget();
    telemetry.properties = { notify: true };
    telemetry.startNotifications = async () => telemetry;
    const events = new EventTarget();
    events.properties = { notify: true };
    events.startNotifications = async () => events;
    const mock = {
      selections: 0, cancelNext: false, cameraRequests: 0, mode: 0, archiveState: 0, ack: false, frames: [], sessionId: 42, startMs: 1000,
      event(bytes) {
        const view = new DataView(Uint8Array.from(bytes).buffer);
        mock.sessionId = view.getUint32(4, true);
        if (bytes[0] === 0x11) { mock.archiveState = 1; mock.startMs = view.getUint32(8, true); mock.ack = false; }
        else mock.archiveState = 2;
        events.value = new DataView(Uint8Array.from(bytes).buffer);
        events.dispatchEvent(new Event('characteristicvaluechanged'));
      },
      emit(packets) {
        for (const bytes of packets) {
          telemetry.value = new DataView(Uint8Array.from(bytes).buffer);
          telemetry.dispatchEvent(new Event('characteristicvaluechanged'));
        }
      },
    };
    let command;
    const control = { properties: { write: true }, writeValueWithResponse: async bytes => {
      command = bytes.slice();
      if (bytes[0] === 4) mock.mode = bytes[1];
      if (bytes[0] === 3) {
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open('course-corrector-sessions', 1);
          request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
        });
        const saved = await new Promise(resolve => { db.transaction('sessions').objectStore('sessions').getAll().onsuccess = e => resolve(e.target.result); });
        db.close();
        if (!saved.some(s => s.sessionId === mock.sessionId && s.measurements.length === mock.frames.length && s.validation.integrityValid)) throw new Error('ACK before durable sensor commit');
        mock.ack = true;
      }
    } };
    const data = { properties: { read: true }, readValue: async () => {
      const request = new DataView(command.buffer);
      if (command[0] === 5) return new DataView(Uint8Array.from(mock.impactMetadata ?? [0xaf, 1, 1, 0]).buffer);
      if (command[0] === 6) return new DataView(Uint8Array.from(mock.impactEvents?.[request.getUint32(1, true)] ?? [0xaf, 1, 2, 0]).buffer);
      if (command[0] === 2) {
        const first = request.getUint16(5, true), count = Math.min(4, mock.frames.length - first);
        const view = new DataView(new ArrayBuffer(16 + count * 60));
        view.setUint8(0, 0xa2); view.setUint8(1, 1); view.setUint32(4, mock.sessionId, true);
        [first, count, mock.frames.length, 60].forEach((n, i) => view.setUint16(8 + 2 * i, n, true));
        for (let i = 0; i < count; i++) mock.frames[first + i].forEach((packet, j) => new Uint8Array(view.buffer).set(packet, 16 + i * 60 + j * 20));
        await new Promise(resolve => setTimeout(resolve, mock.readDelay || 1));
        if (mock.truncateOnce) { mock.truncateOnce = false; return new DataView(view.buffer, 0, 22); }
        return view;
      }
      const view = new DataView(new ArrayBuffer(command[0] === 1 ? 24 : command[0] === 3 ? 8 : 4));
      view.setUint8(0, command[0] === 1 ? 0xa1 : command[0] === 3 ? 0xa3 : 0xa4); view.setUint8(1, 1); view.setUint8(3, mock.mode | (mock.ack ? 2 : 0));
      if (command[0] === 1) {
        view.setUint32(4, mock.sessionId, true); view.setUint32(8, mock.startMs, true); view.setUint32(12, mock.startMs + 2000, true);
        view.setUint16(16, mock.frames.length, true); view.setUint16(18, 400, true); view.setUint8(20, mock.archiveState);
      }
      if (command[0] === 3) view.setUint32(4, mock.sessionId, true);
      return view;
    } };
    const device = new EventTarget();
    device.name = 'CourseCorrector';
    device.gatt = {
      connected: false,
      connect: async () => { mock.mode = 0; device.gatt.connected = true; return device.gatt; },
      getPrimaryService: async (service) => {
        if (service !== 'a9081000-17c4-4e70-8c24-174219c76510') throw new Error('Wrong ESP32 service');
        return { getCharacteristic: async (uuid) => {
          if (uuid === 'a9081003-17c4-4e70-8c24-174219c76510') return control;
          if (uuid === 'a9081004-17c4-4e70-8c24-174219c76510') return data;
          if (uuid === 'a9081002-17c4-4e70-8c24-174219c76510') return events;
          if (uuid !== 'a9081001-17c4-4e70-8c24-174219c76510') throw new Error('Unexpected characteristic');
          return telemetry;
        } };
      },
      disconnect: () => { device.gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); },
    };
    mock.drop = () => device.gatt.disconnect();
    window.bleMock = mock;
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (...args) => { mock.cameraRequests++; return getUserMedia(...args); };
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async (options) => {
      if (JSON.stringify(options) !== JSON.stringify({ filters: [{ services: ['a9081000-17c4-4e70-8c24-174219c76510'] }] })) throw new Error('Unexpected device filter');
      mock.selections++;
      if (mock.cancelNext) { mock.cancelNext = false; throw new DOMException('Cancelled', 'NotFoundError'); }
      return device;
    } } });
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  await page.goto(url);
  const practiceTab = page.getByRole('tab', { name: 'Practice', exact: true });
  const libraryTab = page.getByRole('tab', { name: 'Swing Library', exact: true });
  const libraryPanel = page.getByRole('tabpanel', { name: 'Swing Library', exact: true });
  const diagnosticsTab = page.getByRole('tab', { name: 'Diagnostics', exact: true });
  const practice = page.getByRole('tabpanel', { name: 'Practice', exact: true });
  const diagnostics = page.getByRole('tabpanel', { name: 'Diagnostics', exact: true });
  assert.equal(await practiceTab.getAttribute('aria-selected'), 'true');
  assert.equal(await diagnostics.isVisible(), false);
  assert.equal(await libraryPanel.isVisible(), false);
  assert.equal(await practice.locator('.swing-recorder-panel').count(), 0);
  assert.equal(await practice.locator('.club-readings').count(), 0);
  assert.equal(await practice.getByText('FPS', { exact: true }).count(), 0);
  await practiceTab.focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await libraryTab.getAttribute('aria-selected'), 'true');
  assert.equal(await libraryPanel.isVisible(), true);
  await page.keyboard.press('ArrowRight');
  assert.equal(await diagnosticsTab.getAttribute('aria-selected'), 'true');
  assert.equal(await practice.isVisible(), false);
  await page.keyboard.press('Home');
  assert.equal(await practiceTab.getAttribute('aria-selected'), 'true');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await diagnosticsTab.getAttribute('aria-selected'), 'true');
  await libraryTab.click();
  await page.getByRole('button', { name: 'Open Diagnostics', exact: true }).click();
  const panel = diagnostics.getByRole('region', { name: 'Bluetooth diagnostics' });
  const button = (name) => panel.getByRole('button', { name, exact: true });
  const emit = packets => page.evaluate(bytes => window.bleMock.emit(bytes),
    packets.map(value => [...new Uint8Array(value.buffer, value.byteOffset, value.byteLength)]));
  const metric = label => panel.locator('.club-readings > div').filter({ has: page.getByText(label, { exact: true }) }).locator('strong');
  assert.equal(await panel.getByRole('combobox').count(), 0);
  for (const label of ['Start stream', 'Stop stream', 'Request sample']) assert.equal(await button(label).count(), 0);
  await page.evaluate(() => { window.bleMock.cancelNext = true; });
  await button('Connect ESP32').click();
  await panel.getByRole('alert').filter({ hasText: 'No ESP32 selected' }).waitFor();
  await button('Connect ESP32').click();
  await panel.getByText(/Archive-only mode verified/).waitFor();
  await panel.getByText('Live telemetry · Waiting for snapshots', { exact: true }).waitFor();
  await emit(snapshot().slice(0, 2));
  assert.equal(await metric('Acceleration X / Y / Z (g)').innerText(), 'N/A');
  await emit(snapshot().slice(2));
  await panel.getByText('-0.10 / 0.00 / 1.00', { exact: true }).waitFor();
  assert.equal(await metric('Gyroscope X / Y / Z (°/s)').innerText(), '12.30 / -12.30 / 3276.70');
  assert.equal(await metric('Complete snapshots').innerText(), '1');
  await panel.getByText('123.456 kSPS/channel', { exact: true }).waitFor();
  await panel.getByText('4000000000 / 7', { exact: true }).waitFor();
  const rows = panel.getByRole('table', { name: 'Strain gauge readings' }).locator('tbody tr');
  assert.equal(await rows.count(), 8);
  assert.deepEqual(await rows.first().locator('th, td').allTextContents(), ['AIN1', 'Strain7', '-32768', '-5.0000']);
  assert.deepEqual(await rows.last().locator('th, td').allTextContents(), ['AIN8', 'Strain2', '16384', '2.5000']);
  await emit([new DataView(new ArrayBuffer(3))]);
  await panel.getByRole('alert').filter({ hasText: '20-byte' }).waitFor();
  assert.equal(await metric('Invalid packets').innerText(), '1');
  await emit(snapshot(44));
  await panel.getByRole('alert').waitFor({ state: 'hidden' });
  assert.equal(await metric('Live sequence gaps (includes archived slots)').innerText(), '1');
  await panel.getByText('Live telemetry · Stalled', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await metric('Acceleration X / Y / Z (g)').innerText(), 'N/A');
  assert.deepEqual(await rows.first().locator('th, td').allTextContents(), ['AIN1', 'Strain7', '—', '—']);
  assert.equal(await metric('Measured live ADC rate').innerText(), 'Not available');
  // Fresh packets with invalid sensor flags must not restore old readings.
  await emit(snapshot(45, 4));
  await panel.getByText('Live telemetry · Receiving', { exact: true }).waitFor();
  assert.equal(await metric('Acceleration X / Y / Z (g)').innerText(), 'N/A');
  assert.equal(await metric('Gyroscope X / Y / Z (°/s)').innerText(), '12.30 / -12.30 / 3276.70');
  assert.equal(await rows.first().locator('td').nth(1).innerText(), '—');
  await page.evaluate(() => window.bleMock.drop());
  await panel.getByText(/Connection lost/).waitFor();
  assert.equal(await panel.getByRole('table').count(), 0);
  await button('Reconnect ESP32').click();
  await panel.getByText(/Archive-only mode verified/).waitFor();
  await emit(snapshot(0));
  await panel.getByText('-0.10 / 0.00 / 1.00', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.bleMock.selections), 2);
  assert.equal(await metric('Complete snapshots').innerText(), '1');
  assert.equal(await metric('Invalid packets').innerText(), '0');
  const accelerometer = panel.getByRole('region', { name: 'Live accelerometer' });
  const high = snapshot(1, 31);
  [20000, -19975, 50].forEach((value, i) => high[1].setInt16(8 + 2 * i, value, true));
  await emit(high);
  await accelerometer.getByText('+400.00 g', { exact: true }).waitFor();
  await accelerometer.getByText('-399.50 g', { exact: true }).waitFor();
  assert.equal(await accelerometer.getByText('50 counts/g', { exact: true }).count(), 1);
  assert.equal(await accelerometer.getByText('±400 g (v5 configuration)', { exact: true }).count(), 1);
  assert.equal(await accelerometer.getByText(`${Math.hypot(400, -399.5, 1).toFixed(2)} g`, { exact: true }).count(), 1);
  assert.equal(await panel.getByRole('alert').count(), 0);
  await emit(snapshot(2, 29));
  await accelerometer.getByText('Unavailable — invalid sensor reading', { exact: true }).waitFor();
  assert.equal(await accelerometer.getByText('N/A', { exact: true }).count(), 5);
  await emit(snapshot(3, 31));
  await accelerometer.getByText('VALID', { exact: true }).waitFor();
  await page.screenshot({ path: '.camera-check.local/bluetooth-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: '.camera-check.local/bluetooth-mobile.png', fullPage: true });
  await button('Disconnect ESP32').click();
  await panel.getByText('ESP32 disconnected.', { exact: true }).waitFor();
  assert.equal(await panel.getByText('Live telemetry', { exact: false }).count(), 0);

  // Real MediaRecorder and browser storage, fake camera, inference and GATT.
  await page.evaluate(({ meta, event }) => {
    window.bleMock.impactMetadata = meta; window.bleMock.impactEvents = { 1: event };
  }, { meta: [...new Uint8Array(impactMetadata({ count: 1 }).buffer)], event: [...new Uint8Array(impactEvent().buffer)] });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await practiceTab.click();
  await page.getByRole('button', { name: 'Start Camera', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.video-empty'));
  await page.evaluate(() => { window.originalPreview = document.querySelector('.pose-video'); window.originalStream = window.originalPreview.srcObject; });
  await diagnosticsTab.click();
  await button('Reconnect ESP32').click();
  await panel.getByText(/Archive-only mode verified/).waitFor();
  const capturePanel = diagnostics.getByRole('region', { name: 'Swing capture diagnostics' });
  const libraryCapture = libraryPanel.getByRole('region', { name: 'Automatic swing recording' });
  const emitEvent = bytes => page.evaluate(value => window.bleMock.event(value), bytes);
  await emitEvent(swingEvent(1, 42, 1000));
  await emitEvent(swingEvent(1, 42, 1000)); // Duplicate must not restart recording.
  await capturePanel.locator('[data-recording-state="ACQUIRING_SENSOR_DATA"]').waitFor();
  await practiceTab.click();
  await libraryTab.click();
  assert.equal(await libraryCapture.locator('.club-readings').count(), 0);
  assert.equal(await libraryCapture.getByText(/snapshots/).count(), 0);
  await diagnosticsTab.click();
  assert.equal(await page.evaluate(() => document.querySelector('.pose-video') === window.originalPreview && window.originalPreview.srcObject === window.originalStream && window.originalStream.getVideoTracks()[0].readyState === 'live'), true);
  const packets = Array.from({ length: 400 }, (_, i) => {
    const parts = snapshot(i, 31, 1000 + i * 5);
    if (i === 123) [20000, 0, 0].forEach((value, axis) => parts[1].setInt16(8 + 2 * axis, value, true));
    return parts.map(view => [...new Uint8Array(view.buffer)]);
  });
  await page.evaluate(groups => { window.bleMock.frames = groups; }, packets);
  await page.waitForTimeout(2000);
  await emitEvent(swingEvent(2, 42, 3000, 400, 0));
  await capturePanel.getByText('400 / 400', { exact: true }).first().waitFor();
  await libraryTab.click();
  await libraryCapture.getByLabel('Recorded swing video').waitFor({ timeout: 12000 });
  const player = libraryCapture.getByLabel('Recorded swing video');
  await player.evaluate(video => video.play());
  await page.waitForFunction(() => document.querySelector('.swing-session video').currentTime > 0);
  await libraryCapture.getByText('10.0%', { exact: true }).waitFor();
  assert.equal(await libraryCapture.getByText('14.0°', { exact: true }).count(), 1);
  await player.evaluate(video => video.pause());
  const impacts = libraryCapture.getByRole('region', { name: 'Firmware impacts on swing timeline' });
  await impacts.getByText(/Impact 1 · peak at 100.378 ms/).click();
  assert.equal(await impacts.locator('.impact-track').count(), 1);
  assert.equal(await impacts.locator('.impact-onset').count(), 1);
  assert.equal(await impacts.locator('.impact-peak').count(), 1);
  assert.equal(await impacts.locator('.impact-interval').count(), 1);
  assert.equal(await impacts.locator('tbody tr').count(), 8);
  assert.match(await impacts.innerText(), /Incomplete data.*Duration limit.*Clipped positive peak.*Diagnostic interruption/);
  assert.match(await impacts.innerText(), /0.06271 V/);
  await impacts.getByRole('button', { name: 'View peak in video' }).click();
  assert.ok(await player.evaluate(video => video.currentTime >= 0 && video.currentTime < 0.2));
  await page.screenshot({ path: '.camera-check.local/library-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: '.camera-check.local/library-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 320, height: 812 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await diagnosticsTab.click();
  await capturePanel.getByText(/Saved on this device; available here/).waitFor();
  assert.equal(await page.evaluate(() => window.bleMock.cameraRequests), 1);
  const csvDownload = page.waitForEvent('download');
  await capturePanel.getByRole('button', { name: 'Export sensor CSV', exact: true }).click();
  const csv = await readFile(await (await csvDownload).path(), 'utf8');
  assert.equal(csv.trim().split('\r\n').length, 401);
  const jsonDownload = page.waitForEvent('download');
  await capturePanel.getByRole('button', { name: 'Export metadata JSON', exact: true }).click();
  const metadata = JSON.parse(await readFile(await (await jsonDownload).path(), 'utf8'));
  assert.equal(metadata.sessionId, 42);
  assert.equal(metadata.receivedSampleCount, 400);
  assert.equal(metadata.missingSampleCount, 0);
  assert.equal(metadata.valid, true);
  assert.ok(metadata.videoDurationMs >= 4500 && metadata.videoDurationMs < 6500, JSON.stringify(metadata.video));
  assert.ok(metadata.video.poseTrack.frames.length > 10);
  assert.deepEqual(metadata.video.poseTrack.frames[0].metrics, { hipDrift: 10, shoulderTilt: 14 });
  assert.equal(metadata.transfer.acknowledged, true);
  assert.equal(metadata.validation.endToEndCompleteness, 100);
  assert.equal(metadata.accelerationSummary.peakAccelerationG, 400);
  assert.equal(metadata.accelerationSummary.peakSequence, 123);
  assert.equal(metadata.accelerationSummary.peakTimestampMs, 1615);
  assert.equal(metadata.accelerationSummary.validFrames, 400);
  assert.equal(metadata.impacts.length, 1); assert.equal(metadata.impacts[0].key, '123:1');
  assert.equal(metadata.impacts[0].onsetUs, '1100123'); assert.equal(metadata.impacts[0].onsetMs, 100.123);
  assert.equal(metadata.impactMetadata.triggerCounts, 411);
  const accelerationSummary = capturePanel.getByRole('region', { name: 'Swing 42 acceleration summary' });
  assert.equal(await accelerationSummary.getByText('400.00 g', { exact: true }).count(), 1);
  assert.equal(await accelerationSummary.getByText('3922.66 m/s²', { exact: true }).count(), 1);
  const binaryDownload = page.waitForEvent('download');
  await capturePanel.getByRole('button', { name: 'Export original binary', exact: true }).click();
  assert.equal((await readFile(await (await binaryDownload).path())).length, 24000);
  await capturePanel.locator('[data-recording-state="READY"]').waitFor();
  await page.screenshot({ path: '.camera-check.local/swing-recording-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: '.camera-check.local/swing-recording-mobile.png', fullPage: true });
  // Reload proves samples and video share a durable library entry.
  await page.reload();
  assert.equal(await practiceTab.getAttribute('aria-selected'), 'true');
  await libraryTab.click();
  const library = page.getByRole('region', { name: 'Automatic swing recording' });
  await library.locator('summary').filter({ hasText: 'Swing 42' }).waitFor();
  assert.equal(await library.locator('.impact-track').count(), 1);
  assert.equal(await library.getByText(/snapshots/).count(), 0);
  await library.getByLabel('Recorded swing video').evaluate(video => video.play());
  await library.getByText('10.0%', { exact: true }).waitFor();
  assert.equal(await library.getByText('14.0°', { exact: true }).count(), 1);
  await diagnosticsTab.click();
  await capturePanel.getByText(/Swing 42.*400\/400 snapshots/).waitFor();
  assert.equal(await accelerationSummary.getByText('400.00 g', { exact: true }).count(), 1);
  const persistedDownload = page.waitForEvent('download');
  await capturePanel.getByRole('button', { name: 'Export sensor CSV', exact: true }).click();
  assert.equal((await readFile(await (await persistedDownload).path(), 'utf8')).trim().split('\r\n').length, 401);
  // Recovery on connect with missing START/END, one truncated long read and 390/400 acquisition.
  await page.evaluate(groups => {
    Object.assign(window.bleMock, { frames: groups.slice(0, 390), archiveState: 2, sessionId: 43, truncateOnce: true });
  }, Array.from({ length: 400 }, (_, i) => snapshot(i, i === 0 ? 13 : 15, 1000 + i * 5).map(view => [...new Uint8Array(view.buffer)])));
  await page.getByRole('button', { name: 'Connect ESP32', exact: true }).click();
  await panel.getByText(/Archive-only mode verified/).waitFor();
  const recovered = capturePanel.locator('.swing-session').filter({ hasText: 'Swing 43' });
  await recovered.getByText('97.5%', { exact: true }).first().waitFor();
  await recovered.getByText('100.0%', { exact: true }).waitFor();
  assert.equal(await recovered.getByLabel('Recorded swing video').count(), 0);
  assert.equal(await page.evaluate(() => window.bleMock.ack), true);
  const recoveredDownload = page.waitForEvent('download');
  await recovered.getByRole('button', { name: 'Export metadata JSON', exact: true }).click();
  const recoveredMeta = JSON.parse(await readFile(await (await recoveredDownload).path(), 'utf8'));
  assert.equal(recoveredMeta.transfer.retryCount, 1);
  assert.equal(recoveredMeta.applicationStartMs, null);
  assert.equal(recoveredMeta.valid, false);
  assert.equal(recoveredMeta.accelerationSummary.validFrames, 389);
  assert.equal(recoveredMeta.accelerationSummary.unavailableFrames, 1);
  assert.equal(recoveredMeta.accelerationSummary.peakAccelerationG, Math.hypot(-0.1, 0, 1));
  await capturePanel.getByText(/Swing 42.*400\/400 snapshots/).click();
  assert.equal(await accelerationSummary.getByText('400.00 g', { exact: true }).count(), 1);
  console.log('PASS: Practice, Swing Library, and Diagnostics isolated; keyboard tab navigation, uninterrupted camera and capture across all three tabs, desktop/mobile layout, exports retained in Diagnostics.');
  console.log('PASS: archive 400/400 and 390/400, truncated-read retry, persist-before-ACK, automatic 5s MediaRecorder, playback, CSV/JSON/binary exports, reload persistence, reconnect mode reset, missing-event recovery.');

  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reset session' }).click();
  await page.getByText('Session reset. All saved videos and swing history have been cleared.', { exact: true }).waitFor();
  assert.equal(await practiceTab.getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('.swing-session').count(), 0);
  assert.equal(await page.locator('.saved-video').count(), 0);
  await page.reload();
  await libraryTab.click();
  assert.equal(await library.locator('.swing-session').count(), 0);
  await diagnosticsTab.click();
  assert.equal(await capturePanel.locator('.swing-session').count(), 0);
  console.log('PASS: reset clears automatic session videos and sensor-only history, returns to Practice, and remains empty after reload');

  const unsupported = await browser.newPage();
  await unsupported.route('**/models/**', (route) => route.abort());
  await unsupported.route('https://cdn.jsdelivr.net/**', (route) => route.abort());
  await unsupported.addInitScript(() => Object.defineProperty(navigator, 'bluetooth', { value: undefined }));
  await unsupported.goto(url);
  await unsupported.getByRole('tabpanel', { name: 'Practice', exact: true }).getByText(/Web Bluetooth is unavailable here/).waitFor();
  assert.equal(await unsupported.getByRole('button', { name: 'Connect ESP32', exact: true }).isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log('PASS: Chrome BLE UI, single firmware filter, chooser cancellation, snapshot assembly, strain/IMU/benchmark display, invalid/stale/unavailable data, disconnect/reconnect, mobile layout, unsupported browser. GATT is mocked; hardware still needs validation.');
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
