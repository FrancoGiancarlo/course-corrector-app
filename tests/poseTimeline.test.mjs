import test from 'node:test';
import assert from 'node:assert/strict';
import { createPoseTimelineSource, measurePose, poseFrameAt } from '../src/poseTimeline.js';

function body() {
  const points = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
  points[11] = { x: 0.3, y: 0.3 };
  points[12] = { x: 0.7, y: 0.4 };
  points[23].x = 0.5;
  points[24].x = 0.7;
  return points;
}

test('retains the live hip drift and shoulder tilt definitions, with missing detection distinct from zero', () => {
  assert.deepEqual(measurePose(body()), { hipDrift: 10, shoulderTilt: 14 });
  assert.equal(measurePose([]), null);
});

test('records independent clip-relative timelines, owns landmark data, and stops collecting on cleanup', () => {
  const source = createPoseTimelineSource();
  const first = source.start(1000);
  const points = body();
  source.push(points, 999);
  source.push(points, 1040);
  const second = source.start(1050);
  points[23].x = 0.1;
  source.push(points, 1080);
  const saved = first.stop();
  source.push([], 1120);
  assert.deepEqual(saved.frames.map(frame => frame.timeMs), [40, 80]);
  assert.equal(saved.frames[0].landmarks[23].x, 0.5);
  assert.equal(saved.frames[0].metrics.hipDrift, 10);
  assert.deepEqual(second.stop().frames.map(frame => frame.timeMs), [30, 70]);
  assert.equal(first.stop(), saved);
  // IndexedDB/JSON round trips preserve the complete timeline.
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), saved);
});

test('playback supports backward seeks and clears missing or stale estimates', () => {
  const source = createPoseTimelineSource();
  const recording = source.start(0);
  source.push(body(), 100);
  source.push([], 200);
  source.push(body(), 700);
  const track = recording.stop();
  assert.equal(poseFrameAt(track, 0), null);
  assert.equal(poseFrameAt(track, 0.15), track.frames[0]);
  assert.equal(poseFrameAt(track, 0.3).metrics, null);
  assert.equal(poseFrameAt(track, 0.5), null);
  assert.equal(poseFrameAt(track, 0.8), track.frames[2]);
  assert.equal(poseFrameAt(track, 0.15), track.frames[0]);
  assert.equal(poseFrameAt(track, 1), null);
  assert.equal(poseFrameAt(undefined, 1), null);
  assert.equal(poseFrameAt(track, NaN), null);
});
