// In-memory storage backend, for tests and for runtimes with nowhere to
// persist. It also documents the backend contract:
//
//   loadRecords()        -> Promise<record[]>
//   putRecords(records)  -> Promise<void>   must MERGE into what is stored
//   getMeta(key)         -> Promise<value | undefined>
//   setMeta(key, value)  -> Promise<void>
//   close()
//
// putRecords merges rather than overwrites because several store instances
// (browser tabs) can share one backend, and each may be holding a version of a
// record that lacks the other's latest write.

import { mergeRecord } from '../record.js';

export class MemoryBackend {
  constructor() {
    this.records = new Map();
    this.meta = new Map();
  }

  async loadRecords() {
    return [...this.records.values()];
  }

  async putRecords(records) {
    for (const r of records) this.records.set(r.id, mergeRecord(this.records.get(r.id), structuredClone(r)));
  }

  async getMeta(key) {
    return this.meta.get(key);
  }

  async setMeta(key, value) {
    this.meta.set(key, value);
  }

  close() {}
}
