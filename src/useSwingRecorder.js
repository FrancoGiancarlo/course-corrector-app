import { useEffect, useState, useSyncExternalStore } from 'react';
import { SwingRecorder } from './swingRecorder.js';
import { captureSwingVideo } from './swingVideoCapture.js';
import { saveVideo } from './swingVideoStore.js';

export function useSwingRecorder(client, videoRef, refreshVideos) {
  const [recorder] = useState(() => new SwingRecorder({}));
  const state = useSyncExternalStore(recorder.subscribe, recorder.getSnapshot);
  useEffect(() => recorder.attach(client, {
    captureVideo: () => captureSwingVideo(videoRef.current?.srcObject),
    persistVideo: async clip => { await saveVideo(clip); await refreshVideos(); },
  }), [client, recorder, videoRef, refreshVideos]);
  const needsDownload = state.sessions.some(session => !session.videoStorageId);
  useEffect(() => {
    if (!needsDownload) return;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [needsDownload]);
  return { ...state, stopVideos: recorder.stopVideos };
}
