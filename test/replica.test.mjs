import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Replica, SCHEMA_VERSION } from '../src/replica.js';
import { MemoryBackend } from '../src/backends/memory.js';
import { mergeRecord } from '../src/record.js';

const snapshot = (replica) => JSON.stringify([...replica.all()].sort((a, b) => (a.id < b.id ? -1 : 1)));

test('merge is commutative, associative and idempotent', () => {
  const base = { id: 'x', type: 't', f: { a: 1, b: 1 }, s: { a: '000000001-000-aaaaaaaa', b: '000000001-000-aaaaaaaa' } };
  const p = { id: 'x', type: 't', f: { a: 2 }, s: { a: '000000002-000-bbbbbbbb' } };
  const q = { id: 'x', type: 't', f: { a: 3, c: 9 }, s: { a: '000000002-000-cccccccc', c: '000000001-000-cccccccc' } };
  const m1 = mergeRecord(mergeRecord(base, p), q);
  const m2 = mergeRecord(mergeRecord(base, q), p);
  const m3 = mergeRecord(base, mergeRecord(p, q));
  assert.deepEqual(m1, m2);
  assert.deepEqual(m1, m3);
  assert.deepEqual(m1.f, { a: 3, b: 1, c: 9 });
  assert.equal(mergeRecord(m1, p), m1, 'merging something already seen changes nothing');
  assert.deepEqual(base.f, { a: 1, b: 1 }, 'inputs are not modified');
});

test('writes persist and are loaded on reopen', async () => {
  const backend = new MemoryBackend();
  const a = await Replica.open({ backend });
  a.commit([{ id: 'r1', type: 'thing', fields: { name: 'one', n: 1 } }]);
  a.commit([{ id: 'r1', type: 'thing', fields: { n: 2 } }]);
  await a.flushed();
  const b = await Replica.open({ backend });
  assert.deepEqual(b.get('r1').f, { name: 'one', n: 2 });
  assert.equal(b.deviceId, a.deviceId);
  assert.equal(await backend.getMeta('schemaVersion'), SCHEMA_VERSION);
});

test('a reopened replica stamps new writes after everything it loaded', async () => {
  const backend = new MemoryBackend();
  const a = await Replica.open({ backend, now: () => 5_000_000 });
  a.commit([{ id: 'r', type: 't', fields: { v: 'new clock' } }]);
  await a.flushed();
  // The device's clock has since been set back.
  const b = await Replica.open({ backend, now: () => 1_000_000 });
  b.commit([{ id: 'r', type: 't', fields: { v: 'old clock' } }]);
  assert.ok(b.get('r').s.v > a.get('r').s.v);
});

test('unchanged values are not rewritten', async () => {
  const r = await Replica.open({ backend: new MemoryBackend() });
  r.commit([{ id: 'r', type: 't', fields: { a: 1, tags: ['x'] } }]);
  const before = r.get('r');
  let events = 0;
  r.subscribe(() => events++);
  const ids = r.commit([{ id: 'r', type: 't', fields: { a: 1, tags: ['x'] } }]);
  assert.equal(ids.size, 0);
  assert.equal(events, 0);
  assert.equal(r.get('r'), before);
});

test('two replicas converge whatever order they exchange changes in', async () => {
  let t = 1000;
  const now = () => t++;
  const a = await Replica.open({ backend: new MemoryBackend(), now });
  const b = await Replica.open({ backend: new MemoryBackend(), now });
  a.commit([{ id: 'task', type: 't', fields: { title: 'draft', done: false } }]);
  b.merge([...a.all()]);

  // Concurrent edits: different fields of one record, the same field, and new records.
  a.commit([{ id: 'task', type: 't', fields: { title: 'from a' } }]);
  b.commit([{ id: 'task', type: 't', fields: { done: true } }]);
  b.commit([{ id: 'task', type: 't', fields: { title: 'from b' } }]);
  a.commit([{ id: 'only-a', type: 't', fields: { v: 1 } }]);
  b.commit([{ id: 'only-b', type: 't', fields: { v: 2 } }]);

  const fromA = structuredClone([...a.all()]);
  const fromB = structuredClone([...b.all()]);
  a.merge(fromB);
  b.merge(fromA.reverse());
  b.merge(fromA); // again: no effect
  assert.equal(snapshot(a), snapshot(b));
  assert.deepEqual(a.get('task').f, { title: 'from b', done: true });
});

test('subscribers hear about local and merged changes', async () => {
  const r = await Replica.open({ backend: new MemoryBackend() });
  const other = await Replica.open({ backend: new MemoryBackend() });
  const events = [];
  r.subscribe((e) => events.push([e.origin, [...e.ids]]));
  r.commit([{ id: 'a', type: 't', fields: { v: 1 } }]);
  other.commit([{ id: 'b', type: 't', fields: { v: 1 } }]);
  r.merge([...other.all()]);
  r.merge([...other.all()]);
  assert.deepEqual(events, [['local', ['a']], ['remote', ['b']]]);
});

test('invalid input is rejected', async () => {
  const r = await Replica.open({ backend: new MemoryBackend() });
  r.commit([{ id: 'a', type: 't', fields: { v: 1 } }]);
  assert.throws(() => r.commit([{ id: 'a', type: 'other', fields: { v: 2 } }]), /is a t/);
  assert.throws(() => r.commit([{ id: 'a', type: 't', fields: { v: undefined } }]), TypeError);
  assert.throws(() => r.merge([{ id: 'z', type: 't', f: { v: 1 }, s: { v: 'not a stamp' } }]), TypeError);
  // A record of the wrong type from elsewhere is ignored rather than merged.
  assert.equal(r.merge([{ id: 'a', type: 'other', f: { v: 9 }, s: { v: 'zzzzzzzzz-000-aaaaaaaa' } }]).size, 0);
  assert.equal(r.get('a').f.v, 1);
});

test('data written by newer code is refused', async () => {
  const backend = new MemoryBackend();
  await backend.setMeta('schemaVersion', SCHEMA_VERSION + 1);
  await assert.rejects(Replica.open({ backend }), /schema version/);
});

test('a failed write is reported', async () => {
  const backend = new MemoryBackend();
  const r = await Replica.open({ backend });
  backend.putRecords = async () => { throw new Error('disk full'); };
  const errors = [];
  r.onError((e) => errors.push(e.message));
  r.commit([{ id: 'a', type: 't', fields: { v: 1 } }]);
  await r.flushed();
  assert.deepEqual(errors, ['disk full']);
});

test('tabs sharing a backend see each other and do not lose writes', async () => {
  const backend = new MemoryBackend();
  const tab1 = await Replica.open({ backend, channel: new BroadcastChannel('replica-test') });
  const tab2 = await Replica.open({ backend, channel: new BroadcastChannel('replica-test') });
  const heard = new Promise((resolve) => tab2.subscribe((e) => e.origin === 'peer' && resolve()));

  tab1.commit([{ id: 'r', type: 't', fields: { a: 'from tab 1' } }]);
  // Tab 2 writes another field of the same record before it has heard from tab 1.
  tab2.commit([{ id: 'r', type: 't', fields: { b: 'from tab 2' } }]);
  await heard;
  await Promise.all([tab1.flushed(), tab2.flushed()]);

  assert.deepEqual(tab2.get('r').f, { b: 'from tab 2', a: 'from tab 1' });
  const reopened = await Replica.open({ backend });
  assert.deepEqual({ ...reopened.get('r').f }, { a: 'from tab 1', b: 'from tab 2' });
  await Promise.all([tab1.close(), tab2.close()]);
});
