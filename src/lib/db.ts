import type { Guide, Step } from './types';

// Stockage local (IndexedDB), partagé entre le service worker et les pages de l'extension.
// Aucune donnée ne quitte le navigateur.

const DB_NAME = 'scribe-libre';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('guides')) {
        const guides = db.createObjectStore('guides', { keyPath: 'id' });
        guides.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('steps')) {
        const steps = db.createObjectStore('steps', { keyPath: 'id' });
        steps.createIndex('guideId', 'guideId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function listGuides(): Promise<Guide[]> {
  const db = await openDb();
  const guides = await promisify(db.transaction('guides').objectStore('guides').getAll() as IDBRequest<Guide[]>);
  return guides.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getGuide(id: string): Promise<Guide | undefined> {
  const db = await openDb();
  return promisify(db.transaction('guides').objectStore('guides').get(id) as IDBRequest<Guide | undefined>);
}

export async function putGuide(guide: Guide): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('guides', 'readwrite');
  tx.objectStore('guides').put(guide);
  await done(tx);
}

export async function deleteGuide(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['guides', 'steps'], 'readwrite');
  tx.objectStore('guides').delete(id);
  const index = tx.objectStore('steps').index('guideId');
  const keys = await promisify(index.getAllKeys(id));
  for (const key of keys) tx.objectStore('steps').delete(key);
  await done(tx);
}

export async function getSteps(guideId: string): Promise<Step[]> {
  const db = await openDb();
  const steps = await promisify(
    db.transaction('steps').objectStore('steps').index('guideId').getAll(guideId) as IDBRequest<Step[]>,
  );
  return steps.sort((a, b) => a.order - b.order);
}

export async function putStep(step: Step): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('steps', 'readwrite');
  tx.objectStore('steps').put(step);
  await done(tx);
}

export async function putSteps(steps: Step[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('steps', 'readwrite');
  for (const step of steps) tx.objectStore('steps').put(step);
  await done(tx);
}

export async function deleteStep(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('steps', 'readwrite');
  tx.objectStore('steps').delete(id);
  await done(tx);
}

/** Recompte les étapes et met à jour la date de modification du guide. */
export async function touchGuide(guideId: string, patch: Partial<Guide> = {}): Promise<Guide | undefined> {
  const guide = await getGuide(guideId);
  if (!guide) return undefined;
  const steps = await getSteps(guideId);
  const updated: Guide = { ...guide, ...patch, stepCount: steps.length, updatedAt: Date.now() };
  await putGuide(updated);
  return updated;
}
