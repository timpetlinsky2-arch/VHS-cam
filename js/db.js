// Album storage in IndexedDB, on this device only.
// "tapes" holds metadata + thumbnail, "blobs" holds the video file itself.

const DB_NAME = 'vhs-cam';
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('tapes', { keyPath: 'id', autoIncrement: true });
      db.createObjectStore('blobs');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

export async function addTape(meta, blob) {
  const db = await open();
  const tx = db.transaction(['tapes', 'blobs'], 'readwrite');
  const req = tx.objectStore('tapes').add(meta);
  let id;
  req.onsuccess = () => {
    id = req.result;
    tx.objectStore('blobs').put(blob, id);
  };
  await done(tx);
  return id;
}

export async function listTapes() {
  const db = await open();
  const tx = db.transaction('tapes', 'readonly');
  const req = tx.objectStore('tapes').getAll();
  await done(tx);
  return req.result.sort((a, b) => b.created - a.created);
}

export async function getBlob(id) {
  const db = await open();
  const tx = db.transaction('blobs', 'readonly');
  const req = tx.objectStore('blobs').get(id);
  await done(tx);
  return req.result;
}

export async function deleteTape(id) {
  const db = await open();
  const tx = db.transaction(['tapes', 'blobs'], 'readwrite');
  tx.objectStore('tapes').delete(id);
  tx.objectStore('blobs').delete(id);
  await done(tx);
}
