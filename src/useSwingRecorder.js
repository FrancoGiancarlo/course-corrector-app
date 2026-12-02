import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SwingRecorder } from './swingRecorder.js';
import { captureSwingVideo } from './swingVideoCapture.js';
import { saveVideo, updateVideoImpacts } from './swingVideoStore.js';
import { ArchiveRecorder } from './archiveRecorder.js';

export function useSwingRecorder(client, videoRef, refreshVideos, poseSource) {
  const [recorder] = useState(() => new SwingRecorder({}));
  const [archiveRecorder] = useState(() => new ArchiveRecorder());
  const pendingWrites = useRef(new Set());
  const connection = useSyncExternalStore(client.subscribe, client.getSnapshot);
  const activeRecorder = connection.status === 'connected' && connection.operatingMode === 'legacy' ? recorder : archiveRecorder;
  const state = useSyncExternalStore(activeRecorder.subscribe, activeRecorder.getSnapshot);
  useEffect(() => archiveRecorder.attach(client, () => captureSwingVideo(videoRef.current?.srcObject, globalThis, poseSource)), [client, archiveRecorder, videoRef, poseSource]);
  useEffect(() => recorder.attach(client, {
    acceptEvent: () => client.state.status === 'connected' && client.state.operatingMode === 'legacy',
    captureVideo: () => captureSwingVideo(videoRef.current?.srcObject, globalThis, poseSource),
    persistVideo: async clip => {
      const write = saveVideo(clip);
      pendingWrites.current.add(write);
      try { await write; await refreshVideos(); }
      finally { pendingWrites.current.delete(write); }
    },
    persistImpacts: async session => {
      const write = updateVideoImpacts(session);
      pendingWrites.current.add(write);
      try { await write; await refreshVideos(); }
      finally { pendingWrites.current.delete(write); }
    },
  }), [client, recorder, videoRef, refreshVideos, poseSource]);
  const needsDownload = state.sessions.some(session => !session.persisted && !session.videoStorageId || ['VIDEO_RECORDING', 'VIDEO_FINALIZING'].includes(session.videoStatus) || session.storageError);
  useEffect(() => {
    if (!needsDownload) return;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [needsDownload]);
  return { ...state, impacts: connection.impacts, retry: archiveRecorder.retry, retrySave: archiveRecorder.retrySave,
    prepareForReset: async () => {
      recorder.dispose();
      archiveRecorder.dispose();
      await Promise.allSettled([...pendingWrites.current, ...archiveRecorder.records.map(record => record.writes), ...recorder.records.map(record => record.impactWrite)]);
    },
    stopVideos: () => { recorder.stopVideos(); archiveRecorder.stopVideos(); } };
}
