/**
 * Minimal in-memory IndexedDB implementation used only by the Node tests.
 * It implements the small surface that database.js relies on.
 */

class FakeStore {
  constructor(keyPath) {
    this.keyPath = keyPath;
    this.values = new Map();
    this.indexes = new Map();
  }

  createIndex(name, keyPath) {
    this.indexes.set(name, { keyPath });
    return { name, keyPath };
  }
}

class FakeIndex {
  constructor(requestStore, keyPath) {
    this.requestStore = requestStore;
    this.keyPath = keyPath;
  }

  matching(range) {
    const store = this.requestStore.store;
    const wanted = range && Object.prototype.hasOwnProperty.call(range, 'only') ? range.only : undefined;
    return [...store.values.entries()].filter(([, value]) => {
      if (wanted === undefined) return true;
      return value[this.keyPath] === wanted;
    });
  }

  getAll(range) {
    return this.requestStore.queue(() => this.matching(range).map(([, value]) => structuredClone(value)));
  }

  getAllKeys(range) {
    return this.requestStore.queue(() => this.matching(range).map(([key]) => key));
  }
}

class FakeTransaction {
  constructor(db, names) {
    this.db = db;
    this.stores = names;
    this.mode = 'readwrite';
    this.pending = 0;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    this.error = null;
  }

  objectStore(name) {
    if (!this.db.stores.has(name)) throw new Error(`Unknown object store: ${name}`);
    return new FakeRequestStore(this, this.db.stores.get(name));
  }
}

class FakeRequestStore {
  constructor(transaction, store) {
    this.transaction = transaction;
    this.store = store;
  }

  index(name) {
    const definition = this.store.indexes.get(name);
    if (!definition) throw new Error(`Unknown index: ${name}`);
    return new FakeIndex(this, definition.keyPath);
  }

  queue(provider) {
    const tx = this.transaction;
    const request = { result: undefined, error: null, onsuccess: null, onerror: null };
    tx.pending += 1;
    queueMicrotask(() => {
      try {
        request.result = provider();
        request.onsuccess?.({ target: request });
      } catch (error) {
        request.error = error;
        tx.error = error;
        request.onerror?.({ target: request });
      } finally {
        tx.pending -= 1;
        if (tx.pending === 0) {
          queueMicrotask(() => {
            if (tx.pending === 0) tx.oncomplete?.({ target: tx });
          });
        }
      }
    });
    return request;
  }

  put(value) {
    return this.queue(() => {
      const key = value[this.store.keyPath];
      this.store.values.set(key, structuredClone(value));
      return key;
    });
  }

  get(key) {
    return this.queue(() => {
      const value = this.store.values.get(key);
      return value ? structuredClone(value) : undefined;
    });
  }

  getAll() {
    return this.queue(() => [...this.store.values.values()].map((value) => structuredClone(value)));
  }

  getAllKeys() {
    return this.queue(() => [...this.store.values.keys()]);
  }

  delete(key) {
    return this.queue(() => { this.store.values.delete(key); });
  }

  clear() {
    return this.queue(() => { this.store.values.clear(); });
  }
}

class FakeDatabase {
  constructor(name, version) {
    this.name = name;
    this.version = version;
    this.stores = new Map();
    this.objectStoreNames = { contains: (storeName) => this.stores.has(storeName) };
    this.onversionchange = null;
  }

  createObjectStore(name, options = {}) {
    const store = new FakeStore(options.keyPath);
    this.stores.set(name, store);
    return store;
  }

  transaction(names) {
    const list = Array.isArray(names) ? names : [names];
    const transaction = new FakeTransaction(this, list);
    queueMicrotask(() => {
      if (transaction.pending === 0) transaction.oncomplete?.({ target: transaction });
    });
    return transaction;
  }

  close() { /* no-op */ }
}

export function installFakeIndexedDB() {
  const databases = new Map();

  const indexedDB = {
    open(name, version) {
      const request = { onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null, result: null, error: null };
      queueMicrotask(() => {
        const existing = databases.get(name);
        const db = existing || new FakeDatabase(name, version);
        databases.set(name, db);
        if (!existing) {
          request.result = db;
          request.onupgradeneeded?.({ target: request });
        } else {
          request.result = db;
        }
        request.onsuccess?.({ target: request });
      });
      return request;
    },
  };

  globalThis.indexedDB = indexedDB;
  globalThis.IDBKeyRange = { only: (value) => ({ only: value }) };
  return {
    reset() {
      databases.clear();
    },
  };
}
