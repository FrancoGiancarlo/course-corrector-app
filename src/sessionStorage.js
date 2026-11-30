// Separate from the bounded video library: sensor-only archives must be durable
// even when all ten video slots are occupied. Resolve only on transaction commit.
const DB_NAME = 'course-corrector-sessions';
async function transact(mode, action) {
  const db = await new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('Persistent session storage is unavailable.'));
    const request = indexedDB.open(DB_NAME, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore('sessions', { keyPath: 'id' });
    request.onerror = () => reject(request.error);
    request.onblocked = () => { blocked = true; reject(new Error('Close other Course Corrector tabs and retry.')); };
    request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result); };
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('sessions', mode);
      const request = action(tx.objectStore('sessions'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || request.error || new Error('Session storage transaction failed.'));
    });
  } finally { db.close(); }
}
export const saveSession = session => transact('readwrite', store => store.put(session));
export const listSessions = () => transact('readonly', store => store.getAll());
export const clearSessions = () => transact('readwrite', store => store.clear());
