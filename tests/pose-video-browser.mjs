// Optional browser integration check: uses the existing local Playwright setup.
// Real camera recording/IndexedDB/playback, with deterministic pose inference.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '../.camera-check.local/node_modules/playwright/index.mjs';

const root = resolve('dist');
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
  if (!path.startsWith(root + sep)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/vision_bundle-*.js', route => route.fulfill({ contentType: 'text/javascript', body: `
    export const FilesetResolver = { forVisionTasks: async () => ({}) };
    export const PoseLandmarker = { createFromOptions: async () => ({
      close() {}, detectForVideo() {
        const landmarks = Array.from({length: 33}, (_, i) => ({ x: 0.4 + i % 2 * 0.2, y: 0.15 + i / 45, z: 0, visibility: 1 }));
        landmarks[11] = {x: 0.3, y: 0.3, visibility: 1};
        landmarks[12] = {x: 0.7, y: 0.4, visibility: 1};
        landmarks[23].x = 0.5; landmarks[24].x = 0.7;
        return {landmarks: window.noBody ? [] : [landmarks], close() {}};
      }
    }) };
  ` }));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button', { name: 'Start Camera', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.video-stats').textContent.includes('14'));
  await page.getByRole('button', { name: 'Record 8s test', exact: true }).click();
  await page.getByRole('button', { name: /Stop & save/ }).waitFor();
  await page.waitForTimeout(900);
  await page.evaluate(() => { window.noBody = true; });
  await page.waitForTimeout(650);
  await page.evaluate(() => { window.noBody = false; });
  await page.waitForTimeout(650);
  await page.getByRole('button', { name: /Stop & save/ }).click();
  await page.getByText('Video saved.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Stop Camera', exact: true }).click();
  const readClips = () => page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('course-corrector-videos', 1);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const clips = await new Promise(resolve => {
      db.transaction('videos').objectStore('videos').getAll().onsuccess = e => resolve(e.target.result);
    });
    db.close();
    return clips.map(({ blob, ...clip }) => ({ ...clip, bytes: blob.size }));
  });
  const [clip] = await readClips();
  assert.ok(clip.bytes > 0);
  assert.ok(clip.poseTrack.frames.length > 15);
  const tracked = clip.poseTrack.frames.find(frame => frame.timeMs > 300 && frame.metrics);
  const missing = clip.poseTrack.frames.find(frame => frame.timeMs > 1000 && !frame.metrics);
  assert.ok(tracked && missing);
  assert.deepEqual(tracked.metrics, { hipDrift: 10, shoulderTilt: 14 });
  await page.reload();
  assert.deepEqual((await readClips())[0].poseTrack, clip.poseTrack);
  await page.getByRole('button', { name: /View all/ }).click();
  const player = page.getByLabel('Recorded swing video');
  await player.evaluate(video => video.play());
  await page.waitForFunction(() => document.querySelector('.saved-pose-metrics').textContent.includes('10.0%'));
  await player.evaluate(video => video.pause());
  const seek = async frame => {
    await player.evaluate((video, time) => new Promise(resolve => {
      video.addEventListener('seeked', resolve, { once: true });
      video.currentTime = time;
    }), (frame.timeMs + 1) / 1000);
  };
  const ink = () => page.locator('.saved-pose-overlay').evaluate(canvas =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 === 3 && v));
  await seek(tracked);
  assert.match(await page.locator('.saved-pose-metrics').innerText(), /10.0%[\s\S]*14.0°/);
  assert.equal(await ink(), true);
  await seek(missing);
  assert.match(await page.locator('.saved-pose-metrics').innerText(), /No body estimate/);
  assert.equal(await ink(), false);
  await seek(tracked);
  assert.equal(await ink(), true);
  await page.getByRole('button', { name: 'Hide pose overlay' }).click();
  assert.equal(await ink(), false);
  assert.match(await page.locator('.saved-pose-metrics').innerText(), /10.0%/);
  await page.getByRole('button', { name: 'Show pose overlay' }).click();
  assert.equal(await ink(), true);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download pose data' }).click();
  const download = await downloadEvent;
  assert.match(download.suggestedFilename(), /-pose.json$/);
  assert.deepEqual(JSON.parse(await readFile(await download.path(), 'utf8')), clip.poseTrack);
  await page.getByRole('button', { name: 'Toggle fullscreen' }).click();
  assert.equal(await page.evaluate(() => document.fullscreenElement?.className), 'saved-video-stage');
  assert.equal(await ink(), true);
  await page.evaluate(() => document.exitFullscreen());
  await page.screenshot({ path: '.camera-check.local/pose-library-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('.shot-menu').evaluate(menu => menu.scrollWidth <= menu.clientWidth), true);
  assert.equal(await page.locator('.saved-pose-overlay').evaluate(canvas => {
    const overlay = canvas.getBoundingClientRect();
    const video = canvas.previousElementSibling.getBoundingClientRect();
    return Math.abs(overlay.width - video.width) < 1 && Math.abs(overlay.height - video.height) < 1;
  }), true);
  await page.screenshot({ path: '.camera-check.local/pose-library-mobile.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log('PASS: pose capture, tracking loss, reload, playback, backward seeks, overlay toggle, JSON download, fullscreen and mobile layout');
} finally {
  await browser?.close();
  await new Promise(done => server.close(done));
}
