import test from 'node:test';
import assert from 'node:assert/strict';
import { captureSwingVideo } from '../src/swingVideoCapture.js';
import { FakeClock } from './fakeClock.mjs';
import { createPoseTimelineSource } from '../src/poseTimeline.js';

function cameraHarness({ errorOnStart = false, noStopEvent = false } = {}) {
  const clock = new FakeClock();
  const clones = [], recorders = [];
  class Track extends EventTarget {
    readyState = 'live';
    clone() { const track = new Track(); clones.push(track); return track; }
    stop() { this.readyState = 'ended'; }
  }
  const sourceTrack = new Track();
  class Stream {
    constructor(tracks) { this.tracks = tracks; }
    getVideoTracks() { return this.tracks; }
    getTracks() { return this.tracks; }
  }
  class Recorder {
    static isTypeSupported(type) { return type === 'video/webm'; }
    constructor(stream, options) { this.stream = stream; this.mimeType = options.mimeType; recorders.push(this); }
    state = 'inactive';
    start() {
      if (errorOnStart) throw new Error('Encoder rejected start');
      this.state = 'recording'; this.onstart();
    }
    stop() {
      this.state = 'inactive';
      if (noStopEvent) return;
      this.ondataavailable?.({ data: new Blob(['real-ish-video'], { type: this.mimeType }) });
      this.onstop?.();
    }
  }
  return { clock, sourceTrack, clones, recorders, source: new Stream([sourceTrack]),
    environment: { ...clock.environment, MediaStream: Stream, MediaRecorder: Recorder } };
}

test('records five seconds, selects supported MIME and stops only cloned tracks', async () => {
  const h = cameraHarness();
  const capture = captureSwingVideo(h.source, h.environment);
  assert.equal(h.recorders[0].mimeType, 'video/webm');
  await h.clock.advance(4999);
  assert.equal(h.recorders[0].state, 'recording');
  await h.clock.advance(1);
  const result = await capture.done;
  assert.equal(result.durationMs, 5000);
  assert.ok(result.blob.size);
  assert.deepEqual(result.errors, []);
  assert.equal(h.sourceTrack.readyState, 'live');
  assert.equal(h.clones[0].readyState, 'ended');
  assert.equal(h.clock.tasks.size, 0);
});

test('camera loss and explicit stop keep partial video and mark failure', async () => {
  for (const sourceLoss of [true, false]) {
    const h = cameraHarness();
    const capture = captureSwingVideo(h.source, h.environment);
    await h.clock.advance(1000);
    if (sourceLoss) { h.sourceTrack.stop(); await h.clock.advance(100); }
    else capture.stop('Camera stopped by user.');
    const result = await capture.done;
    assert.ok(result.blob.size);
    assert.match(result.errors.join(' '), /Camera/);
    assert.ok(result.durationMs < 5000);
    assert.equal(h.clock.tasks.size, 0);
  }
});

test('missing camera, start errors and missing encoder stop callbacks settle without leaks', async () => {
  for (const mode of ['missing-camera', 'start-error', 'no-stop']) {
    const h = cameraHarness({ errorOnStart: mode === 'start-error', noStopEvent: mode === 'no-stop' });
    const capture = captureSwingVideo(mode === 'missing-camera' ? null : h.source, h.environment);
    await h.clock.advance(8000);
    const result = await capture.done;
    assert.ok(result.errors.length);
    assert.equal(h.sourceTrack.readyState, 'live');
    assert.equal(h.clock.tasks.size, 0);
  }
});

test('unmount stops the recorder, detaches listeners and preserves the preview track', async () => {
  const h = cameraHarness();
  const capture = captureSwingVideo(h.source, h.environment);
  await h.clock.advance(500);
  capture.dispose();
  const result = await capture.done;
  assert.match(result.errors.join(' '), /unmount/);
  assert.equal(h.sourceTrack.readyState, 'live');
  assert.equal(h.recorders[0].ondataavailable, null);
  assert.equal(h.clock.tasks.size, 0);
});

test('video capture retains pose frames relative to recorder start and stops collecting at video stop', async () => {
  const h = cameraHarness();
  const source = createPoseTimelineSource();
  await h.clock.advance(1000);
  const capture = captureSwingVideo(h.source, h.environment, source);
  await h.clock.advance(40);
  source.push(Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5 })), h.clock.ms);
  await h.clock.advance(960);
  capture.stop();
  source.push([], h.clock.ms);
  const result = await capture.done;
  assert.equal(result.poseTrack.frames.length, 1);
  assert.equal(result.poseTrack.frames[0].timeMs, 40);
  assert.equal(result.poseTrack.frames[0].metrics.hipDrift, 0);
  assert.equal(result.durationMs, 1000);
});
