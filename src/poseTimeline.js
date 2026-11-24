const POSE_CONNECTIONS = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24], [23, 25], [25, 27],
  [27, 29], [29, 31], [24, 26], [26, 28], [28, 30], [30, 32],
];

// Keep the same normalized-image measurements used by the live camera.
export function measurePose(landmarks = []) {
  if (landmarks.length < 25) return null;
  return {
    hipDrift: Number((((landmarks[23].x + landmarks[24].x) / 2 - 0.5) * 100).toFixed(1)),
    shoulderTilt: Number((Math.atan2(landmarks[12].y - landmarks[11].y,
      landmarks[12].x - landmarks[11].x) * 180 / Math.PI).toFixed(1)),
  };
}

export function drawPose(canvas, video, landmarks = []) {
  const context = canvas?.getContext('2d');
  if (!context || !video) return;
  const width = video.videoWidth || 640;
  const height = video.videoHeight || 360;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.clearRect(0, 0, width, height);
  context.lineWidth = 3;
  context.strokeStyle = 'rgba(122, 209, 255, 0.85)';
  context.fillStyle = 'rgba(255, 209, 112, 0.95)';
  for (const [startIndex, endIndex] of POSE_CONNECTIONS) {
    const start = landmarks[startIndex];
    const end = landmarks[endIndex];
    if (!start || !end) continue;
    context.beginPath();
    context.moveTo(start.x * width, start.y * height);
    context.lineTo(end.x * width, end.y * height);
    context.stroke();
  }
  landmarks.forEach(landmark => {
    context.beginPath();
    context.arc(landmark.x * width, landmark.y * height, 4, 0, Math.PI * 2);
    context.fill();
  });
}

export function createPoseTimelineSource() {
  const recordings = new Set();
  return {
    push(landmarks, timestamp) {
      for (const recording of recordings) {
        if (timestamp < recording.startedAt) continue;
        recording.track.frames.push({
          timeMs: timestamp - recording.startedAt,
          // Own the data before MediaPipe releases its inference result.
          landmarks: landmarks.map(point => ({ ...point })),
          metrics: measurePose(landmarks),
        });
      }
    },
    start(startedAt) {
      const recording = { startedAt, track: { version: 1, frames: [] } };
      recordings.add(recording);
      return {
        stop() {
          recordings.delete(recording);
          return recording.track;
        },
      };
    },
  };
}

// Do not bridge tracking gaps or show a pose from a future video frame.
export function poseFrameAt(track, timeSeconds) {
  const frames = track?.frames;
  if (!frames?.length || !Number.isFinite(timeSeconds)) return null;
  const timeMs = timeSeconds * 1000;
  let low = 0, high = frames.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (frames[middle].timeMs <= timeMs) low = middle + 1;
    else high = middle;
  }
  const frame = frames[low - 1];
  return frame && timeMs - frame.timeMs <= 250 ? frame : null;
}
