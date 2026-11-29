// IndexedDB storage backend, for browsers. See memory.js for the contract.

import { mergeRecord } from '../record.js';

const RECORDS = 'records';
const META = 'meta';

const request = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
});

export class IndexedDBBackend {
  static async open(name = 'todo-alternative') {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    };
    const db = await request(req);
    // Let a newer version of the app (in another tab) upgrade the database.
    db.onversionchange = () => db.close();
    return new IndexedDBBackend(db);
  }

  constructor(db) {
    this.db = db;
  }

  loadRecords() {
    return request(this.db.transaction(RECORDS).objectStore(RECORDS).getAll());
  }

  putRecords(records) {
    const tx = this.db.transaction(RECORDS, 'readwrite');
    const store = tx.objectStore(RECORDS);
    for (const r of records) {
      const get = store.get(r.id);
      get.onsuccess = () => store.put(mergeRecord(get.result, r));
    }
    return done(tx);
  }

  getMeta(key) {
    return request(this.db.transaction(META).objectStore(META).get(key));
  }

  setMeta(key, value) {
    const tx = this.db.transaction(META, 'readwrite');
    tx.objectStore(META).put(value, key);
    return done(tx);
  }

  close() {
    this.db.close();
  }
}
