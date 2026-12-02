// Optional browser integration check; setup is documented in README.md.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';

process.env.PLAYWRIGHT_BROWSERS_PATH ||= resolve('.camera-check.local/browsers');
const { firefox } = await import('../.camera-check.local/node_modules/playwright/index.mjs');

const root = resolve('dist');
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname === '/src/swingVideoStore.js' ? resolve('src/swingVideoStore.js')
    : resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
  if (!path.startsWith(root + sep) && path !== resolve('src/swingVideoStore.js')) {
    res.writeHead(403).end(); return;
  }
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' })[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
let browser;
try {
  browser = await firefox.launch({ headless: true, firefoxUserPrefs: {
    'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true,
  } });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Prove recording is independent of model/network availability.
  await page.route('**/models/**', (route) => route.abort());
  await page.route('https://cdn.jsdelivr.net/**', (route) => route.abort());
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  assert.equal(await page.getByRole('button', { name: /Simulate swing/i }).count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /simulat|shortcut|press [1890qwe]/i);
  const expectedSnapshots = [];
  const expectedPatterns = [];
  const readPixels = point => point.locator('rect').evaluateAll(nodes => nodes.map(node => ({
    x: node.getAttribute('x'), y: node.getAttribute('y'), width: node.getAttribute('width'),
    height: node.getAttribute('height'), fill: node.getAttribute('fill'),
  })));
  for (const [key, label] of [['8', 'Toe side'], ['9', 'Center'], ['0', 'Heel side'], ['1', 'Center'], ['q', 'Toe side'], ['w', 'Center'], ['e', 'Heel side']]) {
    const positions = [];
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press(key);
      const point = page.locator('.impact-point').last();
      assert.match(await point.locator('title').textContent(), new RegExp(label));
      const position = await point.evaluate(node => ({
        x: Number(node.dataset.x),
        y: Number(node.dataset.y),
      }));
      if (label === 'Center') assert.ok(Math.hypot(position.x, position.y) <= 18);
      else {
        assert.ok(label === 'Toe side' ? position.x > 18 : position.x < -18);
        assert.ok(Math.abs(position.y) <= 18);
      }
      positions.push(JSON.stringify(position));
      expectedSnapshots.push(position);
      const pixels = await readPixels(point);
      assert.ok(pixels.length > 20, 'impact should have a blocky multi-cell footprint');
      assert.ok(new Set(pixels.map(pixel => pixel.fill)).size > 1, 'response levels should vary');
      assert.equal(await point.locator('circle, radialGradient').count(), 0);
      assert.ok(pixels.every(pixel => Number(pixel.width) <= 11 && Number(pixel.height) <= 11.5));
      const speed = await page.evaluate(() => JSON.parse(localStorage.getItem('course-corrector-strike-history')).at(-1).clubSpeed);
      const [minimum, maximum] = key === '1' ? [3, 7] : ['q', 'w', 'e'].includes(key) ? [5, 15] : [50, 99];
      assert.ok(speed >= minimum && speed <= maximum, `Unexpected speed ${speed} for key ${key}`);
      expectedPatterns.push(pixels);
    }
    assert.ok(new Set(positions).size > 1, `${label} impacts should vary`);
  }
  assert.equal(await page.locator('.heatmap-panel .impact-point').count(), 1);
  assert.match(await page.locator('.heatmap-panel .impact-point title').textContent(), /^Shot 42:/);
  for (const tag of ['input', 'textarea', 'select', 'div']) {
    await page.evaluate(tag => {
      const field = document.createElement(tag);
      field.id = 'shortcut-input-check';
      if (tag === 'div') field.contentEditable = 'true';
      document.body.append(field);
      field.focus();
    }, tag);
    await page.keyboard.press('8');
    await page.keyboard.press('9');
    await page.keyboard.press('0');
    await page.keyboard.press('1');
    await page.keyboard.press('q');
    await page.keyboard.press('w');
    await page.keyboard.press('e');
    await page.locator('#shortcut-input-check').evaluate(field => field.remove());
  }
  await page.evaluate(() => {
    for (const option of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'isComposing']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '8', [option]: true }));
    }
    const prevented = new KeyboardEvent('keydown', { key: '8', cancelable: true });
    prevented.preventDefault();
    window.dispatchEvent(prevented);
  });
  assert.equal(await page.locator('.heatmap-panel .impact-point').count(), 1);
  assert.match(await page.locator('.heatmap-panel .impact-point title').textContent(), /^Shot 42:/);
  await page.keyboard.down('8');
  await page.keyboard.down('8');
  await page.keyboard.up('8');
  assert.equal(await page.locator('.heatmap-panel .impact-point').count(), 1);
  assert.equal(await page.locator('.impact-point title').last().textContent().then(text => text.startsWith('Shot 43:')), true);
  await page.getByRole('button', { name: /View all/ }).click();
  assert.equal(await page.locator('.shot-snapshot').count(), 43);
  assert.match(await page.locator('.shot-snapshot').first().getAttribute('aria-label'), /^Shot 43 /);
  for (let i = 0; i < expectedSnapshots.length; i++) {
    const card = page.getByRole('article', { name: `Shot ${i + 1} snapshot`, exact: true });
    assert.equal(await card.locator('.impact-point').count(), 1);
    const position = await card.locator('.impact-point').evaluate(node => ({
      x: Number(node.dataset.x),
      y: Number(node.dataset.y),
    }));
    assert.deepEqual(position, expectedSnapshots[i]);
    assert.deepEqual(await readPixels(card.locator('.impact-point')), expectedPatterns[i]);
    assert.equal(await card.locator('.snapshot-metrics dd').count(), 4);
  }
  const ids = await page.locator('svg [id]').evaluateAll(nodes => nodes.map(node => node.id));
  assert.equal(new Set(ids).size, ids.length, 'snapshot gradients and clips must not share IDs');
  await page.screenshot({ path: '.camera-check.local/strike-snapshots-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('.shot-menu').evaluate(menu => menu.scrollWidth <= menu.clientWidth), true);
  await page.screenshot({ path: '.camera-check.local/strike-snapshots-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.reload();
  assert.equal(await page.locator('.heatmap-panel .impact-point').count(), 1);
  assert.match(await page.locator('.heatmap-panel .impact-point title').textContent(), /^Shot 43:/);
  await page.getByRole('button', { name: /View all/ }).click();
  assert.equal(await page.locator('.shot-snapshot').count(), 43);
  const restored = await page.getByRole('article', { name: 'Shot 1 snapshot', exact: true }).locator('.impact-point').evaluate(node => ({
    x: Number(node.dataset.x),
    y: Number(node.dataset.y),
  }));
  assert.deepEqual(restored, expectedSnapshots[0]);
  assert.deepEqual(await readPixels(page.getByRole('article', { name: 'Shot 1 snapshot', exact: true }).locator('.impact-point')), expectedPatterns[0]);
  // Older snapshots without a stored pixel pattern get a deterministic fallback.
  await page.evaluate(() => {
    const key = 'course-corrector-strike-history';
    const shots = JSON.parse(localStorage.getItem(key));
    delete shots[0].impactPattern;
    localStorage.setItem(key, JSON.stringify(shots));
  });
  await page.reload();
  await page.getByRole('button', { name: /View all/ }).click();
  assert.deepEqual(await readPixels(page.getByRole('article', { name: 'Shot 1 snapshot', exact: true }).locator('.impact-point')), expectedPatterns[0]);
  // Coarse snapshots already saved before the resolution change keep their geometry.
  await page.evaluate(() => {
    const key = 'course-corrector-strike-history';
    const shots = JSON.parse(localStorage.getItem(key));
    shots[0].impactPattern = { version: 1, cells: [{ column: 10, row: 5, level: 2 }] };
    localStorage.setItem(key, JSON.stringify(shots));
  });
  await page.reload();
  await page.getByRole('button', { name: /View all/ }).click();
  assert.deepEqual(await readPixels(page.getByRole('article', { name: 'Shot 1 snapshot', exact: true }).locator('.impact-point')),
    [{ x: '260', y: '140', width: '22', height: '23', fill: '#c7bc70' }]);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  console.log('PASS: finer pixels, normal 50-99 mph and center 3-7 mph and Q/W/E 5-15 mph shortcuts, preserved coarse snapshots');
  console.log('PASS: latest-only live map, exact per-shot snapshots, unique SVG resources, responsive cards, and reload persistence');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reset session' }).click();
  await page.getByText('Session reset. All saved videos and swing history have been cleared.', { exact: true }).waitFor();
  assert.equal(await page.locator('.impact-point').count(), 0);
  await page.keyboard.press('9');
  assert.match(await page.locator('.impact-point title').textContent(), /^Shot 1: Center,/);
  console.log('PASS: hidden regional shortcuts, randomized impacts, typing/modifier/repeat guards, and numbering after reset');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reset session' }).click();
  await page.getByText('Session reset. All saved videos and swing history have been cleared.', { exact: true }).waitFor();
  await page.reload();
  assert.equal(await page.locator('.impact-point').count(), 0);
  await page.getByRole('button', { name: /View all/ }).click();
  assert.equal(await page.locator('.shot-snapshot').count(), 0);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  const recordButton = page.getByRole('button', { name: 'Record 8s test', exact: true });
  assert.equal(await recordButton.isDisabled(), true);
  await page.getByRole('button', { name: 'Start Camera', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.video-empty'));
  await recordButton.click();
  await page.getByRole('button', { name: /Cancel \(/ }).click();
  assert.match(await page.locator('.recording-info').innerText(), /0\/10/);
  await recordButton.click();
  await page.getByText('Video saved.', { exact: false }).waitFor({ timeout: 20000 });
  assert.match(await page.locator('.recording-info').innerText(), /1\/10/);
  console.log('PASS: countdown cancellation and automatic 8-second recording without pose model');

  await page.getByRole('button', { name: /View all/ }).click();
  const player = page.getByLabel('Recorded swing video');
  await player.evaluate((video) => video.play());
  await page.waitForFunction(() => document.querySelector('.saved-video video').currentTime > 0);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download video' }).click();
  const download = await downloadEvent;
  assert.match(download.suggestedFilename(), /\.webm$/);
  assert.equal(await download.failure(), null);
  await page.reload();
  await page.getByRole('button', { name: /View all/ }).click();
  await page.getByLabel('Recorded swing video').waitFor();
  assert.equal(await page.locator('.saved-video').count(), 1);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.keyboard.press('8');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Reset session' }).click();
  assert.match(await page.locator('.recording-info').innerText(), /1\/10/);
  assert.equal(await page.locator('.shot-number').count(), 1);
  console.log('PASS: video playback, download, reload persistence, and cancelled reset preserves history');

  await page.getByRole('button', { name: 'Start Camera', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.video-empty'));
  await recordButton.click();
  await page.getByRole('button', { name: /Stop & save/ }).waitFor();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Stop Camera', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.recording-info').textContent.includes('2/10'));
  console.log('PASS: stopping the camera finalizes an active recording');

  const capacity = await page.evaluate(async () => {
    const store = await import('/src/swingVideoStore.js');
    const [original] = await store.listVideos();
    const writes = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
      store.saveVideo({ ...original, id: `capacity-${i}`, createdAt: Date.now() + i })));
    const saved = await store.listVideos();
    const rejectEmpty = await store.saveVideo({ ...original, id: 'empty', blob: new Blob([]) }).then(() => false, () => true);
    const rejectOversized = await store.saveVideo({ ...original, id: 'huge', blob: new Blob([new Uint8Array(store.MAX_VIDEO_BYTES + 1)]) }).then(() => false, () => true);
    return { count: saved.length, rejected: writes.filter((r) => r.status === 'rejected').length,
      originalPreserved: saved.some((clip) => clip.id === original.id), rejectEmpty, rejectOversized };
  });
  assert.deepEqual(capacity, { count: 10, rejected: 4, originalPreserved: true, rejectEmpty: true, rejectOversized: true });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.recording-info').textContent.includes('10/10'));
  await page.getByRole('button', { name: 'Start Camera', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.video-empty'));
  assert.equal(await recordButton.isDisabled(), true);
  await page.getByRole('button', { name: /View all/ }).click();
  await page.getByRole('button', { name: 'Delete video', exact: true }).first().click();
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.saved-video').length === 9);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  assert.equal(await recordButton.isEnabled(), true);
  console.log('PASS: atomic 10-video cap, validation, full-library controls, and deletion');

  // Inject a failed IndexedDB write and confirm the clip remains downloadable.
  await page.evaluate(() => {
    window.originalTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      if (args[1] === 'readwrite') throw new DOMException('Test quota', 'QuotaExceededError');
      return window.originalTransaction.apply(this, args);
    };
  });
  await recordButton.click();
  await page.getByRole('button', { name: /Stop & save/ }).waitFor();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Stop & save/ }).click();
  await page.getByRole('button', { name: 'Recover unsaved video' }).click();
  assert.equal(await page.locator('.unsaved-video video').count(), 1);
  await page.locator('.unsaved-video video').evaluate((video) => video.play());
  await page.evaluate(() => { IDBDatabase.prototype.transaction = window.originalTransaction; });
  await page.getByRole('button', { name: 'Retry saving video' }).click();
  await page.waitForFunction(() => !document.querySelector('.unsaved-video'));
  assert.equal(await page.locator('.saved-video').count(), 10);
  console.log('PASS: quota failure recovery and successful retry');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  for (const [width, height] of [[1366, 768], [1280, 600], [390, 844], [320, 740]]) {
    await page.setViewportSize({ width, height });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `page overflow at ${width}`);
    const overflow = await page.locator('.video-panel').evaluate((panel) => panel.scrollHeight - panel.clientHeight);
    assert.ok(overflow < 3, `camera panel overflow at ${width}: ${overflow}`);
    assert.equal(await page.locator('.video-stage').evaluate((stage) => {
      const bounds = stage.getBoundingClientRect();
      const panel = stage.closest('.video-panel').getBoundingClientRect();
      return bounds.left >= panel.left && bounds.right <= panel.right;
    }), true, `preview outside panel at ${width}`);
  }
  await page.screenshot({ path: '.camera-check.local/video-mobile.png', fullPage: true });
  await page.getByRole('button', { name: /View all/ }).click();
  assert.equal(await page.locator('.shot-menu').evaluate((menu) => menu.scrollWidth <= menu.clientWidth), true);
  await page.screenshot({ path: '.camera-check.local/video-library.png', fullPage: true });
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  // Confirmed reset removes both saved videos and the retained strike snapshots.
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.recording-info').textContent.includes('10/10'));
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reset session' }).click();
  await page.getByText('Session reset. All saved videos and swing history have been cleared.', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('.recording-info').textContent.includes('0/10'));
  assert.equal(await page.evaluate(async () => (await (await import('/src/swingVideoStore.js')).listVideos()).length), 0);
  await page.reload();
  await page.getByRole('button', { name: /View all/ }).click();
  assert.equal(await page.locator('.saved-video').count(), 0);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  assert.equal(await page.locator('.impact-point').count(), 0);
  console.log('PASS: reset clears the full video library and strike history and stays empty after reload');

  // A reset during countdown or capture must not save a late onstop callback.
  for (const capture of [false, true]) {
    await page.getByRole('button', { name: 'Start Camera', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.video-empty'));
    await recordButton.click();
    if (capture) {
      await page.getByRole('button', { name: /Stop & save/ }).waitFor();
      await page.waitForTimeout(800);
    }
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Reset session' }).click();
    await page.getByText('Session reset. All saved videos and swing history have been cleared.', { exact: true }).waitFor();
    await page.waitForTimeout(1200);
    assert.equal(await page.getByRole('button', { name: 'Start Camera', exact: true }).count(), 1);
    assert.equal(await page.evaluate(async () => (await (await import('/src/swingVideoStore.js')).listVideos()).length), 0);
  }
  console.log('PASS: reset discards countdown and active video capture without recreating deleted videos');

  // Storage failures must not claim a successful reset; the next reset can retry.
  await page.evaluate(() => {
    window.originalTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      if (args[1] === 'readwrite') throw new DOMException('Test storage failure', 'UnknownError');
      return window.originalTransaction.apply(this, args);
    };
  });
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reset session' }).click();
  await page.getByRole('alert').filter({ hasText: 'Reset could not clear all history' }).waitFor();
  await page.evaluate(() => { IDBDatabase.prototype.transaction = window.originalTransaction; });
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reset session' }).click();
  await page.getByText('Session reset. All saved videos and swing history have been cleared.', { exact: true }).waitFor();
  console.log('PASS: failed storage reset reports an error and supports retry');
  assert.deepEqual(errors, []);
  console.log('PASS: desktop/mobile layout and no uncaught browser errors');
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
