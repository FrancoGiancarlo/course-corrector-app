import { MAX_VIDEO_BYTES } from './swingVideoStore.js';

export const SWING_VIDEO_DURATION_MS = 5000;

// Uses cloned tracks from the existing preview; never requests a second camera.
export function captureSwingVideo(source, environment = globalThis, poseSource) {
  const now = () => environment.performance.now();
  const requestedAt = Date.now(), requestedMonoMs = now();
  let recorder, stream, timer, watchdog, monitor, finished = false, stopMonoMs;
  let recorderStartMonoMs = null, startEventMonoMs = null, bytes = 0;
  const chunks = [], errors = [];
  let poseRecording;
  let resolve;
  const done = new Promise(yes => { resolve = yes; });
  const tracks = source?.getVideoTracks() ?? [];
  const addError = message => { if (message && !errors.includes(message)) errors.push(message); };
  const ended = () => stop('Camera disconnected during swing recording.');
  const finish = () => {
    if (finished) return;
    finished = true;
    environment.clearTimeout(timer);
    environment.clearTimeout(watchdog);
    environment.clearInterval(monitor);
    tracks.forEach(track => track.removeEventListener('ended', ended));
    if (recorder) recorder.ondataavailable = recorder.onstop = recorder.onerror = recorder.onstart = null;
    stream?.getTracks().forEach(track => track.stop());
    const blob = new Blob(chunks, { type: recorder?.mimeType || chunks[0]?.type || 'video/webm' });
    if (!blob.size) addError('No playable video data was produced.');
    resolve({ blob: blob.size ? blob : null, poseTrack: poseRecording?.stop(), errors, requestedAt, requestedMonoMs, recorderStartMonoMs, startEventMonoMs,
      stoppedMonoMs: stopMonoMs ?? now(), completedMonoMs: now(),
      durationMs: recorderStartMonoMs === null ? 0 : Math.max(0, (stopMonoMs ?? now()) - recorderStartMonoMs) });
  };
  function stop(reason) {
    if (finished) return;
    addError(reason);
    stopMonoMs ??= now();
    poseRecording?.stop();
    environment.clearTimeout(timer);
    if (!watchdog) watchdog = environment.setTimeout(() => {
      addError('Video encoder did not finish within three seconds.');
      finish();
    }, 3000);
    try { if (recorder?.state !== 'inactive') recorder?.stop(); }
    catch (error) { addError(error.message); finish(); }
  }
  try {
    if (!environment.MediaRecorder) throw new Error('MediaRecorder is unavailable in this browser.');
    if (!tracks.some(track => track.readyState === 'live')) throw new Error('Start Camera before swinging. Sensor data will still be retained.');
    stream = new environment.MediaStream(tracks.map(track => track.clone()));
    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']
      .find(type => environment.MediaRecorder.isTypeSupported(type));
    recorder = new environment.MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 2_500_000 });
    // Event dispatch time is not the timestamp of the first encoded frame.
    recorder.onstart = () => { startEventMonoMs = now(); };
    recorder.ondataavailable = event => {
      if (!event.data.size) return;
      chunks.push(event.data);
      bytes += event.data.size;
      if (bytes >= MAX_VIDEO_BYTES) stop('Video reached the 25 MB clip limit before recording finished.');
    };
    recorder.onerror = () => stop('MediaRecorder failed during swing recording.');
    recorder.onstop = finish;
    tracks.forEach(track => track.addEventListener('ended', ended));
    recorderStartMonoMs = now();
    poseRecording = poseSource?.start(recorderStartMonoMs);
    recorder.start(250);
    timer = environment.setTimeout(() => stop(), SWING_VIDEO_DURATION_MS);
    // Calling track.stop() does not emit ended, so also observe source lifetime.
    monitor = environment.setInterval(() => {
      if (!tracks.some(track => track.readyState === 'live')) ended();
    }, 100);
  } catch (error) { addError(error.message); finish(); }
  return { done, stop, dispose() { stop('Recording interrupted by page unmount.'); finish(); } };
}
