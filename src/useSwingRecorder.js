import { useEffect, useState, useSyncExternalStore } from 'react';
import { SwingRecorder } from './swingRecorder.js';
import { captureSwingVideo } from './swingVideoCapture.js';
import { saveVideo } from './swingVideoStore.js';
import { ArchiveRecorder } from './archiveRecorder.js';

export function useSwingRecorder(client, videoRef, refreshVideos, poseSource) {
  const [recorder] = useState(() => new SwingRecorder({}));
  const [archiveRecorder] = useState(() => new ArchiveRecorder());
  const connection = useSyncExternalStore(client.subscribe, client.getSnapshot);
  const activeRecorder = connection.status === 'connected' && connection.operatingMode === 'legacy' ? recorder : archiveRecorder;
  const state = useSyncExternalStore(activeRecorder.subscribe, activeRecorder.getSnapshot);
  useEffect(() => archiveRecorder.attach(client, () => captureSwingVideo(videoRef.current?.srcObject, globalThis, poseSource)), [client, archiveRecorder, videoRef, poseSource]);
  useEffect(() => recorder.attach(client, {
    acceptEvent: () => client.state.status === 'connected' && client.state.operatingMode === 'legacy',
    captureVideo: () => captureSwingVideo(videoRef.current?.srcObject, globalThis, poseSource),
    persistVideo: async clip => { await saveVideo(clip); await refreshVideos(); },
  }), [client, recorder, videoRef, refreshVideos, poseSource]);
  const needsDownload = state.sessions.some(session => !session.persisted && !session.videoStorageId || ['VIDEO_RECORDING', 'VIDEO_FINALIZING'].includes(session.videoStatus) || session.storageError);
  useEffect(() => {
    if (!needsDownload) return;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [needsDownload]);
  return { ...state, retry: archiveRecorder.retry, retrySave: archiveRecorder.retrySave,
    stopVideos: () => { recorder.stopVideos(); archiveRecorder.stopVideos(); } };
}
