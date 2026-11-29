// A replica: one device's (or one browser tab's) copy of the record set.
//
// It holds every record in memory, which keeps reads synchronous and simple; a
// personal task list is small. Writes update memory at once and are persisted
// to the backend in the background.
//
// The replica knows nothing about tasks or lists. It only knows records,
// stamps and merging, which is the part that a sync mechanism plugs into:
// `merge()` accepts records from anywhere, and `subscribe()` reports what
// changed.

import { Clock } from './hlc.js';
import { isRecord, mergeRecord, sameValue } from './record.js';
import { newId } from './ids.js';

export const SCHEMA_VERSION = 1;

export class Replica {
  // backend: see backends/memory.js for the contract.
  // channel: optional BroadcastChannel-like object connecting replicas that
  //   share the same backend (browser tabs), so each sees the others' writes.
  static async open({ backend, channel = null, now = Date.now } = {}) {
    if (!backend) throw new TypeError('Replica.open needs a backend');
    const stored = await backend.getMeta('schemaVersion');
    if (stored !== undefined && stored > SCHEMA_VERSION) {
      throw new Error(`Stored data is schema version ${stored}; this code understands up to ${SCHEMA_VERSION}`);
    }
    if (stored === undefined) await backend.setMeta('schemaVersion', SCHEMA_VERSION);

    // Identifies this installation. Not used yet; sync will need it.
    let deviceId = await backend.getMeta('deviceId');
    if (!deviceId) {
      deviceId = newId();
      await backend.setMeta('deviceId', deviceId);
    }

    const replica = new Replica({ backend, channel, now, deviceId });
    for (const r of await backend.loadRecords()) replica._adopt(r);
    return replica;
  }

  constructor({ backend, channel, now, deviceId }) {
    this.backend = backend;
    this.channel = channel;
    this.deviceId = deviceId;
    this.clock = new Clock({ now });
    this.records = new Map();
    this.listeners = new Set();
    this.errorListeners = new Set();
    this._writes = Promise.resolve();
    if (channel) {
      channel.onmessage = (e) => {
        // Already persisted by the sender, which shares our backend.
        if (Array.isArray(e.data?.records)) this._mergeIn(e.data.records, { persist: false, origin: 'peer' });
      };
    }
  }

  get(id) {
    return this.records.get(id);
  }

  all() {
    return this.records.values();
  }

  // Local write. `changes` is a list of { id, type, fields }; all of them get
  // the same stamp, so one user action is one point in time. Fields whose value
  // would not change are skipped. Returns the ids actually changed.
  commit(changes) {
    const stamp = this.clock.next();
    const written = [];
    for (const { id, type, fields } of changes) {
      const current = this.records.get(id);
      if (current && current.type !== type) throw new Error(`Record ${id} is a ${current.type}, not a ${type}`);
      let next = null;
      for (const [field, value] of Object.entries(fields)) {
        if (value === undefined) throw new TypeError(`Field ${field} is undefined; use null to clear a field`);
        if (current && field in current.s && sameValue(current.f[field], value)) continue;
        next ??= current
          ? { id, type, f: { ...current.f }, s: { ...current.s } }
          : { id, type, f: {}, s: {} };
        next.f[field] = value;
        next.s[field] = stamp;
      }
      if (next) {
        this.records.set(id, next);
        written.push(next);
      }
    }
    return this._changed(written, { persist: true, origin: 'local' });
  }

  // Records from elsewhere: an import, or (later) a sync. Returns the ids of
  // records that changed as a result.
  merge(records) {
    for (const r of records) if (!isRecord(r)) throw new TypeError('merge: not a valid record');
    return this._mergeIn(records, { persist: true, origin: 'remote' });
  }

  // fn({ ids: Set<string>, origin: 'local' | 'remote' | 'peer' })
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // Called with the error if a background write to the backend fails.
  onError(fn) {
    this.errorListeners.add(fn);
    return () => this.errorListeners.delete(fn);
  }

  // Resolves once every write made so far has reached the backend.
  flushed() {
    return this._writes;
  }

  async close() {
    await this._writes;
    if (this.channel) {
      this.channel.onmessage = null;
      this.channel.close?.();
    }
    this.backend.close();
  }

  _adopt(record) {
    this.records.set(record.id, record);
    for (const stamp of Object.values(record.s)) this.clock.observe(stamp);
  }

  _mergeIn(records, { persist, origin }) {
    const changed = [];
    for (const incoming of records) {
      if (!isRecord(incoming)) continue;
      const current = this.records.get(incoming.id);
      if (current && current.type !== incoming.type) continue;
      const merged = mergeRecord(current, incoming);
      if (merged !== current) {
        this._adopt(merged);
        changed.push(merged);
      }
    }
    return this._changed(changed, { persist, origin });
  }

  _changed(records, { persist, origin }) {
    const ids = new Set(records.map((r) => r.id));
    if (!records.length) return ids;
    if (persist) {
      this._writes = this._writes
        .then(() => this.backend.putRecords(records))
        .catch((err) => { for (const fn of this.errorListeners) fn(err); });
      this.channel?.postMessage({ records });
    }
    for (const fn of [...this.listeners]) fn({ ids, origin });
    return ids;
  }
}
