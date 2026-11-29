/**
 * IndexedDB storage for InstaTrack.
 * Scans are append-only; account summaries are derived from the scan list.
 */

const DB_NAME = 'instrack';
const DB_VERSION = 1;
let dbPromise = null;
let lastOrder = 0;

/** Monotonic order keeps same-millisecond scans in the order they were saved. */
function nextOrder() {
  lastOrder = Math.max(Date.now(), lastOrder + 1);
  return lastOrder;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Database request failed.'));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Database transaction failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('Database transaction was aborted.'));
  });
}

function makeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function openDatabase() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('IndexedDB is unavailable. Private browsing modes may block local storage.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('scans')) {
        const scans = db.createObjectStore('scans', { keyPath: 'id' });
        scans.createIndex('by-username', 'username', { unique: false });
        scans.createIndex('by-order', 'order', { unique: false });
      }
      if (!db.objectStoreNames.contains('accounts')) {
        db.createObjectStore('accounts', { keyPath: 'username' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Could not open the local database.'));
    request.onblocked = () => reject(new Error('Close other tabs using InstaTrack and reload the page.'));
  }).catch((error) => {
    dbPromise = null;
    throw error;
  });

  return dbPromise;
}

/** Save a scan and update the account summary in one transaction. */
export async function saveScan(result) {
  const db = await openDatabase();
  const existing = await getAccount(result.username);
  const scannedAt = new Date().toISOString();

  const record = {
    id: makeId(),
    username: result.username,
    displayName: result.displayName ?? null,
    profilePictureUrl: result.profilePictureUrl ?? null,
    followers: result.followers ?? null,
    following: result.following ?? null,
    mediaCount: result.mediaCount ?? null,
    source: result.source ?? 'business-discovery',
    unavailable: {
      following: result.unavailable?.following ?? '',
      profilePicture: result.unavailable?.profilePicture ?? '',
    },
    scannedAt,
    retrievedAt: result.retrievedAt ?? scannedAt,
    order: nextOrder(),
  };

  const transaction = db.transaction(['scans', 'accounts'], 'readwrite');
  transaction.objectStore('scans').put(record);
  transaction.objectStore('accounts').put({
    username: record.username,
    displayName: record.displayName ?? existing?.displayName ?? null,
    profilePictureUrl: record.profilePictureUrl ?? existing?.profilePictureUrl ?? null,
    firstScannedAt: existing?.firstScannedAt ?? scannedAt,
    lastScannedAt: scannedAt,
    lastScanId: record.id,
  });
  await transactionDone(transaction);

  return record;
}

function sortScansAscending(scans) {
  return scans.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.id).localeCompare(String(b.id)));
}

export async function getAccount(username) {
  const db = await openDatabase();
  const transaction = db.transaction('accounts', 'readonly');
  return (await requestToPromise(transaction.objectStore('accounts').get(username))) || null;
}

export async function getAccounts() {
  const db = await openDatabase();
  const transaction = db.transaction('accounts', 'readonly');
  const accounts = await requestToPromise(transaction.objectStore('accounts').getAll());
  return accounts.sort((a, b) => String(b.lastScannedAt).localeCompare(String(a.lastScannedAt)));
}

/** All scans for one username, oldest first. */
export async function getScansForAccount(username) {
  const db = await openDatabase();
  const transaction = db.transaction('scans', 'readonly');
  const index = transaction.objectStore('scans').index('by-username');
  const scans = await requestToPromise(index.getAll(IDBKeyRange.only(username)));
  return sortScansAscending(scans);
}

/** All scans across all accounts, newest first. */
export async function getAllScans() {
  const db = await openDatabase();
  const transaction = db.transaction('scans', 'readonly');
  const scans = await requestToPromise(transaction.objectStore('scans').getAll());
  return sortScansAscending(scans).reverse();
}

export async function getLatestScan(username) {
  const scans = await getScansForAccount(username);
  return scans.length ? scans[scans.length - 1] : null;
}

export async function deleteAccount(username) {
  const db = await openDatabase();
  const transaction = db.transaction(['scans', 'accounts'], 'readwrite');
  const scansStore = transaction.objectStore('scans');
  const keys = await requestToPromise(
    scansStore.index('by-username').getAllKeys(IDBKeyRange.only(username)),
  );
  keys.forEach((key) => scansStore.delete(key));
  transaction.objectStore('accounts').delete(username);
  await transactionDone(transaction);
}

export async function clearHistory() {
  const db = await openDatabase();
  const transaction = db.transaction(['scans', 'accounts'], 'readwrite');
  transaction.objectStore('scans').clear();
  transaction.objectStore('accounts').clear();
  await transactionDone(transaction);
}
