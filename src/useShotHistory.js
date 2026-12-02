import { useCallback, useRef, useState } from 'react';

const STORAGE_KEY = 'course-corrector-strike-history';

function loadHistory() {
  try {
    const shots = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(shots)) throw new Error('Saved strike history could not be read.');
    return { shots, error: '' };
  } catch (error) {
    return { shots: [], error: `Cannot load strike snapshots: ${error.message}` };
  }
}

export function clearShotHistory() {
  localStorage.removeItem(STORAGE_KEY);
}

export function useShotHistory() {
  const [history, setHistory] = useState(loadHistory);
  const current = useRef(history);
  const appendShot = useCallback(create => {
    const shots = [...current.current.shots, create(current.current.shots.length)];
    let error = '';
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(shots)); }
    catch (cause) { error = `Strike snapshots are only available until this page closes: ${cause.message}`; }
    current.current = { shots, error };
    setHistory(current.current);
  }, []);
  return { ...history, appendShot };
}
