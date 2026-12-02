import { useEffect, useRef, useState } from 'react';
import { downloadSession } from './swingExport.js';
import { drawPose, poseFrameAt } from './poseTimeline.js';
import { ImpactTimeline } from './ImpactTimeline.jsx';

export function SwingVideo({ clip, onDelete, deleting = false, saved = false, showExports = true }) {
  const playerRef = useRef(null);
  const downloadRef = useRef(null);
  const canvasRef = useRef(null);
  const stageRef = useRef(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showPose, setShowPose] = useState(true);
  const [poseFrame, setPoseFrame] = useState(null);
  const [fullscreenError, setFullscreenError] = useState('');
  const poseTrack = clip.poseTrack ?? clip.swingSession?.video?.poseTrack;
  const hasPoseData = Boolean(poseTrack?.frames?.length);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(clip.blob);
    playerRef.current.src = objectUrl;
    downloadRef.current.href = objectUrl;
    return () => URL.revokeObjectURL(objectUrl);
  }, [clip.blob]);
  useEffect(() => {
    const video = playerRef.current;
    const canvas = canvasRef.current;
    let callback;
    const frameCallbacks = typeof video.requestVideoFrameCallback === 'function';
    const draw = (time = video.currentTime) => {
      const frame = poseFrameAt(poseTrack, time);
      drawPose(canvas, video, showPose ? frame?.landmarks : []);
      setPoseFrame(frame);
    };
    const cancel = () => {
      if (callback === undefined) return;
      if (frameCallbacks) video.cancelVideoFrameCallback(callback);
      else cancelAnimationFrame(callback);
      callback = undefined;
    };
    const tick = (_now, metadata) => {
      draw(metadata?.mediaTime ?? video.currentTime);
      callback = undefined;
      if (!video.paused && !video.ended) schedule();
    };
    const schedule = () => {
      if (callback !== undefined) return;
      callback = frameCallbacks ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
    };
    const update = () => draw();
    const play = () => { draw(); schedule(); };
    const pause = () => { cancel(); draw(); };
    const seeking = () => {
      cancel();
      drawPose(canvas, video);
      setPoseFrame(null);
    };
    const seeked = () => { draw(); if (!video.paused) schedule(); };
    const handlers = { loadeddata: update, loadedmetadata: update, timeupdate: update,
      play, pause, ended: pause, seeking, seeked, resize: update };
    Object.entries(handlers).forEach(([name, handler]) => video.addEventListener(name, handler));
    draw();
    if (!video.paused) schedule();
    return () => {
      cancel();
      Object.entries(handlers).forEach(([name, handler]) => video.removeEventListener(name, handler));
    };
  }, [poseTrack, showPose]);
  const extension = clip.blob.type.includes('mp4') ? 'mp4' : 'webm';
  const filename = `swing-${new Date(clip.createdAt).toISOString().replace(/[:.]/g, '-')}.${extension}`;
  const downloadPose = () => {
    const blob = new Blob([JSON.stringify(poseTrack, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename.replace(/\.(mp4|webm)$/, '-pose.json');
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const toggleFullscreen = async () => {
    try {
      setFullscreenError('');
      if (document.fullscreenElement === stageRef.current) await document.exitFullscreen();
      else await stageRef.current.requestFullscreen();
    } catch {
      setFullscreenError('Fullscreen is unavailable. You can still review the video here.');
    }
  };

  return (
    <article className="saved-video">
      <div className="saved-video-heading">
        <div><strong>{clip.trigger === 'ble-swing' ? `Swing ${clip.swingSession.sessionId}` : 'Recording test'}</strong><p>{new Date(clip.createdAt).toLocaleString()} · {clip.duration.toFixed(1)}s · {(clip.blob.size / 1024 / 1024).toFixed(1)} MB</p></div>
        <span className="badge badge-neutral">{onDelete || saved ? 'Saved on this device' : 'Not saved yet'}</span>
      </div>
      <div className="saved-video-stage" ref={stageRef}>
        <div className="saved-video-picture">
          <video ref={playerRef} controls controlsList="nofullscreen" playsInline preload="auto" aria-label="Recorded swing video" />
          <canvas ref={canvasRef} className="saved-pose-overlay" aria-hidden="true" />
        </div>
        <div className="saved-pose-metrics" aria-label="Recorded body estimation metrics">
          <div><span>Hip drift</span><strong>{poseFrame?.metrics ? `${poseFrame.metrics.hipDrift.toFixed(1)}%` : '—'}</strong></div>
          <div><span>Shoulder tilt</span><strong>{poseFrame?.metrics ? `${poseFrame.metrics.shoulderTilt.toFixed(1)}°` : '—'}</strong></div>
          <span className="saved-pose-status">{hasPoseData
            ? poseFrame?.metrics ? 'Recorded body estimation' : 'No body estimate at this time'
            : poseTrack ? 'No pose frames were captured. Enable tracking before recording.' : 'Pose data was not saved with this clip. New recordings retain it.'}</span>
        </div>
        <div className="saved-video-actions">
          {hasPoseData && <button className="secondary-button" aria-pressed={showPose} onClick={() => setShowPose(value => !value)}>{showPose ? 'Hide pose overlay' : 'Show pose overlay'}</button>}
          {document.fullscreenEnabled && <button className="secondary-button" onClick={toggleFullscreen}>Toggle fullscreen</button>}
        </div>
      </div>
      {fullscreenError && <p className="club-warning" role="alert">{fullscreenError}</p>}
      {clip.swingSession && <ImpactTimeline session={clip.swingSession} onSeek={seconds => { playerRef.current.currentTime = seconds; }} />}
      <div className="saved-video-actions">
        <a ref={downloadRef} className="primary-button" download={filename}>Download video</a>
        {hasPoseData && <button className="secondary-button" onClick={downloadPose}>Download pose data</button>}
        {clip.swingSession && showExports && <>
          <button className="secondary-button" onClick={() => downloadSession(clip.swingSession, 'csv')}>Export sensor CSV</button>
          <button className="secondary-button" onClick={() => downloadSession(clip.swingSession, 'json')}>Export metadata JSON</button>
        </>}
        {onDelete && (confirmDelete ? <>
          <span>Delete this saved video?</span>
          <button className="secondary-button" disabled={deleting} onClick={() => onDelete(clip.id)}>Delete permanently</button>
          <button className="tertiary-button" onClick={() => setConfirmDelete(false)}>Keep video</button>
        </> : <button className="secondary-button" disabled={deleting} onClick={() => setConfirmDelete(true)}>Delete video</button>)}
      </div>
    </article>
  );
}
