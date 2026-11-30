import { useEffect, useRef, useState } from 'react';
import { usePoseCamera } from './usePoseCamera';
import { useSwingVideos } from './useSwingVideos';
import { SwingVideo } from './SwingVideo';
import { clearVideos, MAX_VIDEOS } from './swingVideoStore';
import { clearSessions } from './sessionStorage';
import { useClubBluetooth } from './useClubBluetooth';
import { useSwingRecorder } from './useSwingRecorder';
import { SwingRecorderPanel } from './SwingRecorderPanel';
import BluetoothPanel from '../BluetoothPanel';
import brandLogo from './assets/nice-on-golf-emblem.svg';

const workspaceTabs = [
  { id: 'practice', label: 'Practice' },
  { id: 'library', label: 'Swing Library' },
  { id: 'diagnostics', label: 'Diagnostics' },
];

const shotBlueprints = [
  { x: -62, y: 34, clubSpeed: 103.4, faceAngle: -2.8, confidence: 94 },
  { x: 24, y: -20, clubSpeed: 105.1, faceAngle: 0.8, confidence: 97 },
  { x: 54, y: 30, clubSpeed: 101.6, faceAngle: 3.1, confidence: 89 },
  { x: -22, y: -34, clubSpeed: 106.8, faceAngle: -1.2, confidence: 96 },
  { x: 12, y: 10, clubSpeed: 107.5, faceAngle: 0.2, confidence: 98 },
  { x: -38, y: 18, clubSpeed: 102.3, faceAngle: -2.1, confidence: 92 },
  { x: 60, y: -36, clubSpeed: 100.2, faceAngle: 3.5, confidence: 86 },
  { x: -8, y: 6, clubSpeed: 108.1, faceAngle: -0.1, confidence: 99 },
  { x: 36, y: -42, clubSpeed: 99.6, faceAngle: 2.4, confidence: 85 },
  { x: -56, y: -18, clubSpeed: 104.9, faceAngle: -2.9, confidence: 91 },
  { x: 10, y: 26, clubSpeed: 109.4, faceAngle: 0.5, confidence: 96 },
  { x: -30, y: 40, clubSpeed: 101.1, faceAngle: -1.7, confidence: 88 },
  { x: 68, y: 8, clubSpeed: 98.8, faceAngle: 3.7, confidence: 84 },
  { x: -70, y: -6, clubSpeed: 103.7, faceAngle: -3.2, confidence: 87 },
  { x: 6, y: -48, clubSpeed: 107.2, faceAngle: 0.4, confidence: 95 },
  { x: -12, y: 52, clubSpeed: 100.7, faceAngle: -0.8, confidence: 90 },
];

const createShot = (blueprint, index) => {
  const distance = Math.hypot(blueprint.x, blueprint.y);
  const centered = distance <= 18;
  const intensity = Math.min(distance / 42, 1);
  const side = blueprint.x >= 0 ? 'Toe side' : 'Heel side';
  const bias =
    blueprint.faceAngle > 0.9
      ? 'Fade bias'
      : blueprint.faceAngle < -0.9
        ? 'Draw bias'
        : 'Neutral flight';
  const score = Math.max(72, Math.round(100 - distance * 0.5 - Math.abs(blueprint.faceAngle) * 7));

  return {
    id: `shot-${index + 1}`,
    index: index + 1,
    ...blueprint,
    distance,
    centered,
    intensity,
    side,
    bias,
    score,
    createdAt: Date.now(),
    timestamp: `${9 + Math.floor(index / 3)}:${(12 + index * 4).toString().padStart(2, '0')}`,
  };
};

function Workspace({ onReset, resetMessage }) {
  const club = useClubBluetooth();
  const [shots, setShots] = useState([]);
  const [nextBlueprintIndex, setNextBlueprintIndex] = useState(0);
  const [showLogo, setShowLogo] = useState(true);
  const [showShotMenu, setShowShotMenu] = useState(false);
  const [activeTab, setActiveTab] = useState('practice');
  const [resetting, setResetting] = useState(false);
  const resetInProgress = useRef(false);
  const openDiagnostics = () => {
    setActiveTab('diagnostics');
    document.getElementById('diagnostics-tab')?.focus();
  };
  const handleTabKeyDown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = workspaceTabs.findIndex(tab => tab.id === activeTab);
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? workspaceTabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + workspaceTabs.length) % workspaceTabs.length;
    const next = workspaceTabs[nextIndex].id;
    setActiveTab(next);
    document.getElementById(`${next}-tab`)?.focus();
  };
  const previewPanelRef = useRef(null);
  const fullscreenButtonRef = useRef(null);
  const [isPreviewFullscreen, setIsPreviewFullscreen] = useState(false);
  const [fullscreenBusy, setFullscreenBusy] = useState(false);
  const [fullscreenError, setFullscreenError] = useState('');
  const {
    videoRef, canvasRef, poseSource, cameraActive, cameraPending, cameraConnected,
    cameraStatus, modelStatus, poseStatus, poseCount, videoMetrics, videoError,
    cameraDetails, cameras, selectedCamera, setSelectedCamera, bodyFraming,
    startCamera, stopCamera, resumeCamera,
  } = usePoseCamera();
  const recording = useSwingVideos(videoRef, poseSource);
  const swingRecorder = useSwingRecorder(club.client, videoRef, recording.refresh, poseSource);
  const recentEntries = [...shots, ...recording.videos].sort((a, b) => b.createdAt - a.createdAt).slice(0, 3);
  const stopCameraAndRecording = () => {
    swingRecorder.stopVideos();
    recording.stopRecording();
    stopCamera();
  };

  useEffect(() => {
    let wasPreviewFullscreen = false;
    const syncFullscreen = () => {
      const isFullscreen = document.fullscreenElement === previewPanelRef.current;
      setIsPreviewFullscreen(isFullscreen);
      if (wasPreviewFullscreen && !isFullscreen) {
        fullscreenButtonRef.current?.focus({ preventScroll: true });
      }
      wasPreviewFullscreen = isFullscreen;
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);

  const togglePreviewFullscreen = async () => {
    setFullscreenError('');
    setFullscreenBusy(true);
    try {
      if (document.fullscreenElement === previewPanelRef.current) {
        await document.exitFullscreen();
      } else if (previewPanelRef.current?.requestFullscreen && document.fullscreenEnabled) {
        // Expand the whole panel so the canvas and guidance stay with the video.
        await previewPanelRef.current.requestFullscreen();
      } else {
        setFullscreenError('Fullscreen is unavailable in this browser or embedded view.');
      }
    } catch (error) {
      console.warn('Preview fullscreen error:', error);
      setFullscreenError('The browser could not change fullscreen mode. Try the fullscreen button again.');
    } finally {
      setFullscreenBusy(false);
    }
  };

  const videoNotice = (() => {
    if (videoError) {
      return { tone: 'error', label: 'Camera / tracking needs attention', message: videoError };
    }
    if (bodyFraming) {
      const tone = bodyFraming.status === 'ready' ? 'ready'
        : ['checking', 'waiting'].includes(bodyFraming.status) ? 'neutral' : 'warning';
      return { tone, label: bodyFraming.label, message: bodyFraming.message };
    }
    if (cameraPending) {
      return { tone: 'neutral', label: 'Connecting your camera', message: 'Allow camera access in your browser if prompted.' };
    }
    if (cameraStatus === 'paused') {
      return { tone: 'warning', label: 'Video playback paused', message: 'Click Play preview beside the camera to resume.' };
    }
    if (modelStatus === 'loading') {
      return { tone: 'neutral', label: 'Preparing pose tracking', message: 'You can start the camera while the model loads.' };
    }
    return { tone: 'neutral', label: 'Ready to check your form', message: 'Start Camera, then step back until your head, hands and feet are visible.' };
  })();

  const simulateDetection = () => {
    const blueprint = shotBlueprints[nextBlueprintIndex % shotBlueprints.length];
    const nextShot = createShot(blueprint, shots.length);
    setShots((currentShots) => [...currentShots, nextShot]);
    setNextBlueprintIndex((currentIndex) => currentIndex + 1);
  };

  const resetSession = async () => {
    if (resetInProgress.current || !window.confirm('Reset session and permanently delete all saved videos, swing sessions, and simulated swings in this browser? Any recording in progress will be discarded, and the camera and smart club will disconnect. Download anything you want to keep first.')) return;
    resetInProgress.current = true;
    setResetting(true);
    try {
      const pending = [recording.prepareForReset(), swingRecorder.prepareForReset()];
      club.disconnect();
      stopCamera();
      await Promise.all(pending);
      // Wait for both stores, including failures, before mounting a new workspace.
      const results = await Promise.allSettled([clearVideos(), clearSessions()]);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
      onReset({ error: false, text: 'Session reset. All saved videos and swing history have been cleared.' });
    } catch (error) {
      onReset({ error: true, text: `Reset could not clear all history: ${error.message} Please retry Reset session. Any remaining history is shown below.` });
    }
  };

  const totalShots = shots.length;
  const latestShot = totalShots > 0 ? shots[shots.length - 1] : null;
  const centerHits = shots.filter((shot) => shot.centered).length;
  const centerRate = totalShots > 0 ? Math.round((centerHits / totalShots) * 100) : 0;
  const averageSpeed = totalShots > 0
    ? (shots.reduce((sum, shot) => sum + shot.clubSpeed, 0) / totalShots).toFixed(1)
    : '0.0';
  const averageOffset = totalShots > 0
    ? (shots.reduce((sum, shot) => sum + shot.distance, 0) / totalShots).toFixed(1)
    : '0.0';
  const consistencyScore = totalShots > 0
    ? Math.round(shots.reduce((sum, shot) => sum + shot.score, 0) / totalShots)
    : 0;
  const biasCounts = shots.reduce(
    (counts, shot) => {
      counts[shot.bias] += 1;
      return counts;
    },
    {
      'Fade bias': 0,
      'Draw bias': 0,
      'Neutral flight': 0,
    }
  );
  const pieSegments = [
    { label: 'Fade bias', count: biasCounts['Fade bias'], color: '#ff8d56' },
    { label: 'Draw bias', count: biasCounts['Draw bias'], color: '#68c5ff' },
    { label: 'Neutral flight', count: biasCounts['Neutral flight'], color: '#ffe08d' },
  ];
  const pieGradient = totalShots > 0
    ? (() => {
        let runningPercent = 0;
        const segments = pieSegments
          .filter((segment) => segment.count > 0)
          .map((segment) => {
            const start = runningPercent;
            runningPercent += (segment.count / totalShots) * 100;
            return `${segment.color} ${start}% ${runningPercent}%`;
          });

        return `conic-gradient(${segments.join(', ')})`;
      })()
    : 'conic-gradient(rgba(255,255,255,0.1) 0% 100%)';

  return (
    <>
    {resetting && <p className="reset-notice" role="status">Clearing videos and session history…</p>}
    <div className="app-shell" inert={resetting} aria-busy={resetting}>
      <header className="topbar">
        <div className="brand">
          <div className="brand-lockup">
            {showLogo && (
              <img className="brand-logo" src={brandLogo} alt="" width="56" height="56"
                onError={() => setShowLogo(false)} />
            )}
            <p className="brand-name"><span>Nice On</span><span>Golfing Solutions</span></p>
          </div>
          <div className="brand-title">
            <p className="eyebrow">Practice studio</p>
            <h1>Course Corrector</h1>
          </div>
        </div>
        <div className={`video-notice video-notice--${videoNotice.tone}`}
          role={videoError ? 'alert' : 'status'} aria-atomic="true">
          <span className="video-notice-symbol" aria-hidden="true">
            {videoNotice.tone === 'ready' ? '✓' : ['warning', 'error'].includes(videoNotice.tone) ? '!' : '◎'}
          </span>
          <div className="video-notice-copy">
            <strong>{videoNotice.label}</strong>
            <p>{videoNotice.message}</p>
          </div>
        </div>
        <div className="header-actions">
          <span className={`device-status ${club.status === 'connected' ? 'club-online' : ''}`}><i />{club.status === 'connected' ? 'Smart club connected' : 'Smart club offline'}</span>
          <button className="secondary-button" onClick={resetSession} disabled={resetting}>Reset session</button>
          <button className="primary-button" onClick={simulateDetection}>
            <span aria-hidden="true">+</span> Simulate swing
          </button>
        </div>
      </header>

      {resetMessage && <p className="reset-notice" role={resetMessage.error ? 'alert' : 'status'}>{resetMessage.text}</p>}

      <div className="workspace-tabs" role="tablist" aria-label="App workspace" onKeyDown={handleTabKeyDown}>
        {workspaceTabs.map(tab => <button key={tab.id} id={`${tab.id}-tab`} role="tab"
          aria-selected={activeTab === tab.id} aria-controls={`${tab.id}-panel`} tabIndex={activeTab === tab.id ? 0 : -1}
          onClick={() => setActiveTab(tab.id)}>{tab.label}</button>)}
      </div>

      {/* Keep the preview mounted so tab changes cannot interrupt capture. */}
      <main id="practice-panel" className="workspace-panel" role="tabpanel" aria-labelledby="practice-tab" hidden={activeTab !== 'practice'} tabIndex={0}>
      <BluetoothPanel club={club} />
      <div className="dashboard-grid">
        <section className="session-overview" aria-label="Session overview">
          <article className="score-card">
            <div className="score-ring" style={{ '--score': `${consistencyScore}%` }}>
              <strong>{totalShots ? consistencyScore : '—'}</strong>
            </div>
            <div><span className="stat-label">Consistency</span><p>{totalShots ? 'Session score / 100' : 'Your session starts here'}</p></div>
          </article>
          <article className="summary-stat"><span className="stat-label">Total swings</span><strong>{totalShots.toString().padStart(2, '0')}</strong><span className="stat-note">Simulated session</span></article>
          <article className="summary-stat"><span className="stat-label">Center hits</span><strong>{totalShots ? centerRate : '—'}<small>{totalShots ? '%' : ''}</small></strong><span className="stat-note">{centerHits} on the sweet spot</span></article>
          <article className="summary-stat"><span className="stat-label">Avg. club speed</span><strong>{totalShots ? averageSpeed : '—'}<small>mph</small></strong><span className="stat-note">Across all swings</span></article>
          <article className="summary-stat"><span className="stat-label">Avg. strike offset</span><strong>{totalShots ? averageOffset : '—'}<small>px</small></strong><span className="stat-note">Distance from center</span></article>
        </section>

        <section className="panel heatmap-panel">
          <div className="panel-header">
            <div><p className="eyebrow">01 / Strike analysis</p><h2>Impact map</h2></div>
            <span className="badge badge-neutral">{latestShot ? `Latest: ${latestShot.bias}` : 'Simulation'}</span>
          </div>
          <div className="impact-visual">
            <div className="map-grid" aria-hidden="true" />
            <span className="map-direction map-heel">HEEL</span>
            <span className="map-direction map-toe">TOE</span>
            <div className="club-face-wrap">
              <svg className="club-face" viewBox="0 0 520 280" role="img" aria-label={`Right-handed driver club face with ${totalShots} simulated strikes`}>
                <defs>
                  <linearGradient id="driver-metal" x1="0" y1="0" x2="0.2" y2="1">
                    <stop offset="0" stopColor="#71828b" /><stop offset="0.12" stopColor="#354b59" />
                    <stop offset="0.6" stopColor="#243743" /><stop offset="1" stopColor="#13232e" />
                  </linearGradient>
                  <linearGradient id="driver-rim" x1="0" y1="0" x2="0.8" y2="1">
                    <stop offset="0" stopColor="#a1b3bb" /><stop offset="0.5" stopColor="#5c7482" /><stop offset="1" stopColor="#263e4c" />
                  </linearGradient>
                  <clipPath id="driver-face-clip">
                    <path d="M57 74 C109 39 182 26 282 21 C384 16 449 32 479 78 C501 112 502 174 469 209 C431 246 335 259 239 255 C145 251 79 235 47 203 C17 172 19 109 57 74Z" />
                  </clipPath>
                  {shots.map((shot) => <radialGradient id={`strike-${shot.id}`} key={shot.id}>
                    <stop offset="0" stopColor={shot.x >= 0 ? '#ffd4a5' : '#b6ecff'} stopOpacity="0.95" />
                    <stop offset="0.35" stopColor={shot.x >= 0 ? '#ff8d56' : '#68c5ff'} stopOpacity="0.65" />
                    <stop offset="1" stopColor={shot.x >= 0 ? '#ff8d56' : '#68c5ff'} stopOpacity="0" />
                  </radialGradient>)}
                </defs>
                <path d="M30 135 7 92 Q1 80 12 75 L24 70 Q34 66 39 77 L58 116Z" fill="#263b48" stroke="#637d8c" strokeWidth="2" />
                <path d="M57 74 C109 39 182 26 282 21 C384 16 449 32 479 78 C501 112 502 174 469 209 C431 246 335 259 239 255 C145 251 79 235 47 203 C17 172 19 109 57 74Z" fill="url(#driver-metal)" stroke="url(#driver-rim)" strokeWidth="5" />
                <g clipPath="url(#driver-face-clip)">
                  {[65, 90, 115, 140, 165, 190, 215, 240].map((y) => <path key={y} d={`M48 ${y} Q260 ${y - 13} 478 ${y - 7}`} fill="none" stroke="#a1b7c1" strokeOpacity="0.23" strokeWidth="1.5" />)}
                  <path d="M260 46V233M74 140H454" stroke="#c7dfe8" strokeOpacity="0.35" strokeDasharray="3 6" />
                  <ellipse cx="260" cy="140" rx="48" ry="44" fill="#b7ebcd08" stroke="#b7ebcd88" />
                  <path d="M252 140h16m-8-8v16" stroke="#b7ebcd" strokeWidth="1.5" />
                {shots.map((shot) => (
                  <circle key={shot.id} className="impact-point" cx={260 + shot.x * 1.9} cy={140 + shot.y * 1.5}
                    r={25 + shot.intensity * 14} fill={`url(#strike-${shot.id})`}>
                    <title>{`Shot ${shot.index}: ${shot.side}, ${shot.bias}`}</title>
                  </circle>
                ))}
                </g>
              </svg>
            </div>
            <div className="map-caption">{totalShots ? `${totalShots} strikes mapped` : 'Waiting for swing'}</div>
            <div className="legend-row"><span>Toe side</span><div className="legend-bar" /><span>Heel side</span></div>
          </div>
        </section>

        <section className="panel video-panel" ref={previewPanelRef} aria-label="Live pose capture">
          <div className="panel-header">
            <div><p className="eyebrow">02 / Movement analysis</p><h2>Live pose capture</h2></div>
            <div className="preview-header-actions">
              <span className={`badge ${cameraActive ? 'badge-live' : 'badge-neutral'}`}><i />{cameraActive ? 'Live' : 'Camera standby'}</span>
              <button className="secondary-button fullscreen-button" ref={fullscreenButtonRef}
                onClick={togglePreviewFullscreen} disabled={fullscreenBusy} aria-pressed={isPreviewFullscreen}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <path d={isPreviewFullscreen ? 'M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6' : 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6'} />
                </svg>
                {isPreviewFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              </button>
            </div>
          </div>
          {isPreviewFullscreen && (
            <div className={`video-notice fullscreen-notice video-notice--${videoNotice.tone}`}
              role={videoError ? 'alert' : 'status'} aria-atomic="true">
              <span className="video-notice-symbol" aria-hidden="true">
                {videoNotice.tone === 'ready' ? '✓' : ['warning', 'error'].includes(videoNotice.tone) ? '!' : '◎'}
              </span>
              <div className="video-notice-copy"><strong>{videoNotice.label}</strong><p>{videoNotice.message}</p></div>
            </div>
          )}
          {fullscreenError && <p className="fullscreen-error" role="alert">{fullscreenError}</p>}
          <div className="camera-workspace">
          <div className="video-stage">
            <video className="pose-video" ref={videoRef} muted playsInline />
            <canvas className="pose-canvas" ref={canvasRef} />
            <div className="viewfinder" aria-hidden="true"><span /><span /><span /><span /></div>
            {!cameraActive && (
              <div className="video-empty">
                <svg className="camera-symbol" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <rect x="6" y="13" width="36" height="27" rx="6" /><path d="m16 13 3-6h10l3 6" /><circle cx="24" cy="26" r="7" />
                </svg>
                <strong>{cameraPending ? 'Connecting your camera' : cameraStatus === 'paused' ? 'Playback paused' : 'Find your form'}</strong>
                <p>{cameraPending ? 'Allow camera access if prompted.' : cameraStatus === 'paused' ? 'Click Play preview to start the video.' : 'Start your camera and keep your full body in frame.'}</p>
              </div>
            )}
            <span className={`video-stage-label ${recording.phase === 'recording' ? 'recording-label' : ''}`}>
              {recording.phase === 'countdown' ? `GET READY · ${recording.seconds}`
                : recording.phase === 'recording' ? `RECORDING · ${recording.seconds}s`
                  : cameraActive ? 'POSE TRACKING' : 'LIVE PREVIEW'}
            </span>
          </div>
          <div className="camera-sidebar">
          <div className="video-controls">
            <div className="video-actions">
              <button className={cameraConnected ? 'secondary-button' : 'primary-button'} onClick={cameraConnected ? stopCameraAndRecording : startCamera}>
                {cameraPending ? 'Cancel camera' : cameraConnected ? 'Stop Camera' : 'Start Camera'}
              </button>
              {cameraStatus === 'paused' && <button className="secondary-button" onClick={resumeCamera}>Play preview</button>}
              <button className="primary-button"
                disabled={recording.phase === 'saving' || (recording.phase === 'idle' &&
                  (!cameraActive || !recording.loaded || !recording.supported || !!recording.unsaved || recording.videos.length >= MAX_VIDEOS))}
                onClick={recording.phase === 'idle' ? recording.startTest : recording.stopRecording}>
                {recording.phase === 'countdown' ? `Cancel (${recording.seconds})`
                  : recording.phase === 'recording' ? `Stop & save (${recording.seconds}s)`
                    : recording.phase === 'saving' ? 'Saving video…' : 'Record 8s test'}
              </button>
            </div>
          </div>
          {cameras.length > 1 && (
            <label className="camera-selector">Camera
              <select value={selectedCamera} disabled={cameraConnected} onChange={(event) => setSelectedCamera(event.target.value)}>
                <option value="">Browser default</option>
                {cameras.map((camera, index) => <option key={camera.deviceId} value={camera.deviceId}>{camera.label || `Camera ${index + 1}`}</option>)}
              </select>
            </label>
          )}
          <div className="video-stats">
            <article><span>Hip drift</span><strong>{videoMetrics.hipDrift}<small>%</small></strong></article>
            <article><span>Shoulder tilt</span><strong>{videoMetrics.shoulderTilt}<small>°</small></strong></article>
          </div>
          </div>
          <div className="recording-info">
            <p>{recording.phase === 'countdown' ? `Get ready. Recording starts in ${recording.seconds} seconds.`
              : recording.phase === 'recording' ? `Recording now. ${recording.seconds} seconds remaining.`
                : 'Video test: 3s countdown, then 8s capture. No impact detection needed.'}</p>
            <p>{recording.videos.length}/{MAX_VIDEOS} videos saved{recording.videos.length >= MAX_VIDEOS ? ' · Library full. Delete a video in View all to record again.' : ''}</p>
            {!recording.supported && <p role="alert">This browser does not support video recording.</p>}
            {recording.notice && <p role="status">{recording.notice}</p>}
            {recording.error && <p className="recording-error" role="alert">{recording.error}</p>}
            {!recording.loaded && <button className="tertiary-button" onClick={recording.refresh}>Retry video storage</button>}
            {recording.unsaved && <button className="secondary-button" onClick={() => setShowShotMenu(true)}>Recover unsaved video</button>}
          </div>
          </div>
        </section>

        <section className="panel recent-panel">
          <div className="panel-header"><div><h2>Recent swings</h2><p className="panel-subtitle">Your last three, at a glance.</p></div>
            <button className="tertiary-button" onClick={() => setShowShotMenu(true)}>View all <span aria-hidden="true">↗</span></button>
          </div>
          <div className="recent-table-wrap">
            <table className="recent-table">
              <thead><tr><th>Swing</th><th>Type / Bias</th><th>Speed / Length</th><th>Result</th></tr></thead>
              <tbody>
                {recentEntries.map((shot) => shot.kind === 'video' ? <tr key={shot.id}>
                  <td><button className="tertiary-button video-row-button" onClick={() => setShowShotMenu(true)}>View video</button></td>
                  <td>{shot.trigger === 'ble-swing' ? `Swing ${shot.swingSession.sessionId}` : 'Recording test'}</td><td>{shot.duration.toFixed(1)}s</td><td>Saved</td>
                </tr> : <tr key={shot.id}>
                  <td><span className="shot-number">{shot.index.toString().padStart(2, '0')}</span><span className="shot-side">{shot.side}</span></td>
                  <td><span className={`flight-dot ${shot.bias === 'Fade bias' ? 'dot-fade' : shot.bias === 'Draw bias' ? 'dot-draw' : 'dot-neutral'}`} />{shot.bias}</td>
                  <td>{shot.clubSpeed.toFixed(1)} <small>mph</small></td><td className="table-score">{shot.score}<small> / 100</small></td>
                </tr>)}
                {!recentEntries.length && <tr><td colSpan="4" className="table-empty"><span aria-hidden="true">↗</span><div><strong>A fresh start.</strong><p>Record a video test or simulate a swing.</p></div></td></tr>}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel flight-panel">
          <div className="panel-header"><div><h2>Flight profile</h2><p className="panel-subtitle">See where your session is leaning.</p></div><span className="badge badge-neutral">{totalShots} swings</span></div>
          <div className="flight-distribution">
            {pieSegments.map((segment) => <div className="flight-distribution-row" key={segment.label}>
              <span>{segment.label.replace(' bias', '')}</span>
              <div className="distribution-track"><div style={{ width: `${totalShots ? segment.count / totalShots * 100 : 0}%`, background: segment.color }} /></div>
              <strong>{totalShots ? Math.round(segment.count / totalShots * 100) : 0}<small>%</small></strong>
            </div>)}
          </div>
          <p className="flight-note">For right-handed players: fade moves right, draw moves left.</p>
        </section>
      </div>
      </main>
      <section id="library-panel" className="workspace-panel" role="tabpanel" aria-labelledby="library-tab" hidden={activeTab !== 'library'} tabIndex={0}>
        <SwingRecorderPanel recorder={swingRecorder} cameraActive={cameraActive} onOpenDiagnostics={openDiagnostics} />
      </section>
      <section id="diagnostics-panel" className="workspace-panel diagnostics-workspace" role="tabpanel" aria-labelledby="diagnostics-tab" hidden={activeTab !== 'diagnostics'} tabIndex={0}>
        <div className="workspace-heading"><h2>Diagnostics</h2><p>Connection health, camera tracking, and sensor capture details. Recording continues while you’re here.</p></div>
        <BluetoothPanel club={club} diagnostics />
        <section className="panel" aria-label="Camera diagnostics">
          <div className="panel-header"><h2>Camera &amp; tracking</h2><span className={`badge ${cameraActive ? 'badge-live' : 'badge-neutral'}`}>{cameraActive ? 'Camera active' : 'Camera inactive'}</span></div>
          <div className="club-readings">
            <div><span>Camera state</span><strong>{cameraStatus}</strong></div>
            <div><span>Model</span><strong>{modelStatus === 'ready' ? 'Pose ready' : modelStatus === 'error' ? 'Unavailable' : 'Loading...'}</strong></div>
            <div><span>Tracking status</span><strong>{poseStatus}</strong></div>
            <div><span>Poses tracked</span><strong>{poseCount} / 1</strong></div>
            <div><span>FPS</span><strong>{videoMetrics.fps}</strong></div>
          </div>
          {videoError && <p className="club-warning">{videoError}</p>}
          {cameraDetails ? <details className="camera-diagnostics"><summary>Camera details</summary><pre>{JSON.stringify(cameraDetails, null, 2)}</pre></details>
            : <p className="club-note">Start the camera in Practice to inspect camera details.</p>}
        </section>
        <SwingRecorderPanel recorder={swingRecorder} cameraActive={cameraActive} diagnostics />
      </section>
      <footer className="app-footer"><span><i />{cameraActive ? 'Camera connected' : 'Ready to practice'}</span><span>Live pose analysis · Simulated swing data</span></footer>

      {showShotMenu && (
        <div className="menu-overlay" onClick={() => setShowShotMenu(false)}>
          <section className="shot-menu" onClick={(event) => event.stopPropagation()}>
            <div className="shot-menu-header">
              <div>
                <p className="eyebrow">Detailed View</p>
                <h2>Recent swings &amp; videos</h2>
              </div>
              <button className="secondary-button" onClick={() => setShowShotMenu(false)}>
                Close
              </button>
            </div>

            <section className="video-library" aria-label="Saved swing videos">
              <h3>Saved videos · {recording.videos.length}/{MAX_VIDEOS}</h3>
              <p className="storage-note">Stored in this browser on this device. Reset session permanently deletes all saved videos and swing history. Download any you want to keep first.</p>
              <p className="storage-note">New recordings retain the pose overlay, hip drift and shoulder tilt when camera tracking is available. Download pose data alongside the original video to keep these measurements.</p>
              {recording.error && <p className="recording-error" role="alert">{recording.error}</p>}
              {recording.unsaved && <div className="unsaved-video">
                <p role="alert">This recording is only in memory. Download it or retry saving before leaving.</p>
                <SwingVideo clip={recording.unsaved} />
                <button className="secondary-button" disabled={recording.phase === 'saving' || recording.videos.length >= MAX_VIDEOS} onClick={recording.retrySave}>Retry saving video</button>
                <button className="tertiary-button" disabled={recording.phase === 'saving'} onClick={() => {
                  if (window.confirm('Discard this unsaved recording? Download it first if you want to keep it.')) recording.discardUnsaved();
                }}>Discard unsaved recording</button>
              </div>}
              {!recording.videos.length && <p className="storage-note">Start Camera, then choose Record 8s test. Your video will appear here after it saves.</p>}
              {recording.videos.map((clip) => <SwingVideo key={clip.id} clip={clip} onDelete={recording.removeVideo} deleting={recording.deleting} />)}
            </section>
            <h3 className="simulation-heading">Simulated swing data</h3>
            <div className="shot-menu-chart-panel">
              <div className="bias-chart-block">
                <div className="bias-pie-chart" style={{ background: pieGradient }}>
                  <div className="bias-pie-hole">
                    <strong>{totalShots}</strong>
                    <span>shots</span>
                  </div>
                </div>
              </div>

              <div className="bias-legend">
                {pieSegments.map((segment) => (
                  <div className="bias-legend-item" key={segment.label}>
                    <span className="bias-swatch" style={{ background: segment.color }} />
                    <span>{segment.label}</span>
                    <strong>{segment.count}</strong>
                  </div>
                ))}
              </div>
            </div>

            <div className="shot-menu-list">
              {shots
                .slice()
                .reverse()
                .map((shot) => (
                  <article className="shot-menu-item" key={`${shot.id}-menu`}>
                    <div>
                      <strong>Shot {shot.index}</strong>
                      <p>{shot.timestamp} session time</p>
                    </div>
                    <div className="shot-menu-metrics">
                      <span>{shot.bias}</span>
                      <span>{shot.side}</span>
                      <span>{shot.clubSpeed.toFixed(1)} mph</span>
                      <span>{shot.score} consistency</span>
                    </div>
                  </article>
                ))}
            </div>
          </section>
        </div>
      )}
    </div>
    </>
  );
}

export default function App() {
  const [workspace, setWorkspace] = useState({ version: 0, message: null });
  return <Workspace key={workspace.version} resetMessage={workspace.message}
    onReset={message => setWorkspace(current => ({ version: current.version + 1, message }))} />;
}
