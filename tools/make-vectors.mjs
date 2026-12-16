// Test vectors for ports of this library to other languages (the Android and
// iOS apps). Each file in vectors/ is a set of inputs and the outputs this
// code gives for them; a port is correct when it reproduces them all. The
// rules they exercise are written out in the overview repository's
// docs/formats.md.
//
//   node tools/make-vectors.mjs           write vectors/*.json
//   node tools/make-vectors.mjs --check   exit 1 if they differ from the code
//
// test/vectors.test.mjs runs the check, so a change to the code that changes
// any output fails the tests until the vectors are regenerated (and the ports
// are told).
//
// The output must not depend on when or where this runs, so it uses a fixed
// time zone (UTC) and a seeded source of random bytes in place of the real one.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.TZ = 'UTC';

// Seeded random bytes (xorshift32). Swapped in for crypto.getRandomValues, so
// that ids and node ids come out the same on every run.
let seed = 1;
const realCrypto = globalThis.crypto;
Object.defineProperty(globalThis, 'crypto', {
  configurable: true,
  value: {
    subtle: realCrypto.subtle,
    getRandomValues(array) {
      for (let i = 0; i < array.length; i++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        seed >>>= 0;
        array[i] = seed & 0xff;
      }
      return array;
    },
  },
});

const { Clock, formatStamp, isStamp } = await import('../src/hlc.js');
const { keyBetween, compareOrder, isOrderKey } = await import('../src/order.js');
const { isRecord } = await import('../src/record.js');
const { Replica } = await import('../src/replica.js');
const { MemoryBackend } = await import('../src/backends/memory.js');
const { TodoStore, INBOX } = await import('../src/todo.js');
const { isDate, addDays, dueBucket, localDate } = await import('../src/dates.js');
const { readRepeat, nextDue, weekday, shiftTime } = await import('../src/repeat.js');
const { derivedId } = await import('../src/ids.js');

const root = fileURLToPath(new URL('..', import.meta.url));
export const dir = join(root, 'vectors');

const DAY = 24 * 3600 * 1000;
const NODE = 'testnode';
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const tryIt = (fn) => {
  try {
    return { result: fn() };
  } catch (err) {
    return { error: err.name };
  }
};

// ------------------------------------------------------------ stamps

function stamps() {
  const formats = [
    [0, 0, '00000000'],
    [1, 1, 'abcdefgh'],
    [1764547200000, 0, 'k3v9q0zt'],
    [1764547200123, 35, '0a1b2c3d'],
    [1764547200123, 36, '0a1b2c3d'],
    [36 ** 9 - 1, 46655, 'zzzzzzzz'],
  ].map(([ms, counter, node]) => ({ ms, counter, node, stamp: formatStamp(ms, counter, node) }));

  const strings = [
    '0mj1x2k9a-000-k3v9q0zt', '000000000-000-00000000', 'zzzzzzzzz-zzz-zzzzzzzz',
    '', '0mj1x2k9a-000-k3v9q0z', '0mj1x2k9a-000-k3v9q0ztt', '0MJ1X2K9A-000-K3V9Q0ZT',
    '0mj1x2k9a_000_k3v9q0zt', '0mj1x2k9a-0000-k3v9q0z', ' 0mj1x2k9a-000-k3v9q0zt',
  ];
  const valid = strings.map((s) => ({ stamp: s, valid: isStamp(s) }));
  for (const v of [null, 42, true, ['0mj1x2k9a-000-k3v9q0zt'], {}]) valid.push({ stamp: v, valid: isStamp(v) });

  // Clock runs. Each step either issues a stamp at a wall-clock time, or
  // observes a stamp from elsewhere.
  const run = (steps) => {
    let t = 0;
    const clock = new Clock({ nodeId: NODE, now: () => t });
    return steps.map((s) => {
      if ('observe' in s) {
        clock.observe(s.observe);
        return s;
      }
      t = s.now;
      return { now: s.now, stamp: clock.next() };
    });
  };
  const clock = [
    {
      about: 'Time moving forward; several stamps in one millisecond; the wall clock going back',
      steps: run([{ now: 1764547200000 }, { now: 1764547200000 }, { now: 1764547200000 }, { now: 1764547200001 }, { now: 1764547100000 }, { now: 1764547100000 }, { now: 1764547200002 }]),
    },
    {
      about: 'Observing stamps from other devices: later ones move the clock on, earlier ones do not',
      steps: run([{ now: 1000 }, { observe: formatStamp(5000, 7, 'othernod') }, { now: 2000 }, { observe: formatStamp(1000, 0, 'othernod') }, { now: 3000 }, { observe: formatStamp(5001, 0, 'othernod') }, { now: 6000 }, { now: 6000 }]),
    },
    {
      about: 'The counter overflowing moves to the next millisecond',
      steps: run([{ observe: formatStamp(1000, 46654, 'othernod') }, { now: 1000 }, { now: 1000 }, { now: 1000 }]),
    },
  ];
  return {
    about: 'Stamps (formats.md section 2). `format`: the stamp for ms, counter and node id. `valid`: whether each value is a valid stamp. `clock`: a clock with node id "testnode" and state (0, 0) at the start; each step either issues a stamp at wall-clock time `now`, which must equal `stamp`, or observes a stamp.',
    format: formats,
    valid,
    clock,
  };
}

// ------------------------------------------------------------ order keys

function order() {
  const D = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const pairs = [
    [null, null], ['V', null], [null, 'V'], ['z', null], ['zz', null], ['zzz', null], ['y', null], ['yz', null], ['1', null], ['01', null],
    [null, '1'], [null, '01'], [null, '001'], [null, '2'], [null, '11'], [null, '12'], [null, '0z'], [null, '1z'], [null, 'a'],
    ['1', '2'], ['1', '3'], ['V', 'W'], ['V', 'X'], ['V', 'V1'], ['V1', 'W'], ['Vz', 'W'], ['Vzz', 'W'], ['0z', '1'], ['01', '02'],
    ['1', 'z'], ['y', 'z'], ['yz', 'z'], ['1', '11'], ['11', '12'], ['001', '01'], ['0001', '1'], ['V', 'Vz'], ['V0001', 'V001'],
  ];
  // And some generated pairs, with a bias towards the digits near the ends.
  let s = 12345;
  const rand = (n) => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 8) % n;
  };
  const key = () => {
    const n = 1 + rand(4);
    let k = '';
    for (let i = 0; i < n - 1; i++) k += D[rand(10) < 3 ? [0, 1, 61][rand(3)] : rand(62)];
    return k + D[1 + rand(61)];
  };
  while (pairs.length < 300) {
    let a = rand(5) ? key() : null;
    let b = rand(5) ? key() : null;
    if (a !== null && b !== null) {
      if (a === b) continue;
      if (a > b) [a, b] = [b, a];
    }
    pairs.push([a, b]);
  }
  const between = pairs.map(([before, after]) => ({ before, after, key: keyBetween(before, after) }));

  const errors = [['V', 'V'], ['W', 'V'], ['V0', null], [null, '0'], ['', null], ['V!', 'W'], ['V', 'W0']]
    .map(([before, after]) => ({ before, after, ...tryIt(() => keyBetween(before, after)) }))
    .map(({ before, after, error }) => ({ before, after, error: error ?? 'none' }));

  const sequence = (start, next, n) => {
    const keys = [];
    let k = start;
    for (let i = 0; i < n; i++) keys.push((k = next(k, keys)));
    return keys;
  };
  const sequences = [
    { about: 'Adding at the end 150 times, starting from an empty list: keyBetween(previous, null)', keys: sequence(null, (k) => keyBetween(k, null), 150) },
    { about: 'Adding at the start 150 times, starting from an empty list: keyBetween(null, previous)', keys: sequence(null, (k) => keyBetween(null, k), 150) },
    { about: 'Inserting 60 times just after the first of two items keyed "V" and "W": keyBetween("V", previous), starting with previous = "W"', keys: sequence('W', (k) => keyBetween('V', k), 60) },
    { about: 'Inserting 60 times just before the second of two items keyed "V" and "W": keyBetween(previous, "W"), starting with previous = "V"', keys: sequence('V', (k) => keyBetween(k, 'W'), 60) },
  ];

  const valid = ['V', '1', 'z', '01', 'V1', 'Vz', '000001', '', '0', 'V0', '00', 'V!', 'v ', 'é', null, 5]
    .map((k) => ({ key: k, valid: isOrderKey(k) }));

  const items = [
    { id: 'c', order: 'V' }, { id: 'a', order: 'W' }, { id: 'b', order: 'V' }, { id: 'd', order: 'U' },
    { id: 'e', order: 'Vz' }, { id: 'B', order: 'V' }, { id: 'f', order: 'V0001' }, { id: 'g', order: 'a' }, { id: 'h', order: 'Z' },
  ];
  const sorted = [...items].sort(compareOrder).map((i) => i.id);

  return {
    about: 'Order keys (formats.md section 4). `between`: keyBetween(before, after) = key; null means no neighbour. `errors`: inputs keyBetween must refuse. `sequences`: keys from repeated insertion. `valid`: whether each value is a valid key. `sort`: items sorted by order key then id.',
    between,
    errors,
    sequences,
    valid,
    sort: { items, sorted },
  };
}

// ------------------------------------------------------------ records and merging

const st = (ms, counter = 0, node = 'aaaaaaaa') => formatStamp(ms, counter, node);
const T = 1764547200000; // 2025-12-01T00:00:00Z

function rec(id, type, fields, stamp = st(T)) {
  const f = {};
  const s = {};
  for (const [k, v] of Object.entries(fields)) {
    f[k] = v;
    s[k] = typeof stamp === 'object' ? stamp[k] : stamp;
  }
  return { id, type, f, s };
}

async function records() {
  const good = rec('r1', 'task', { title: 'x' });
  const validity = [
    { about: 'a task', record: good },
    { about: 'a type this version does not know', record: rec('r1', 'label', { colour: 'red' }) },
    { about: 'no fields', record: { id: 'r1', type: 'list', f: {}, s: {} } },
    { about: 'a value with no stamp', record: { id: 'r1', type: 'task', f: { title: 'x', note: 'y' }, s: { title: st(T) } } },
    { about: 'empty id', record: { ...good, id: '' } },
    { about: 'numeric id', record: { ...good, id: 7 } },
    { about: 'no type', record: { id: 'r1', f: good.f, s: good.s } },
    { about: 'empty type', record: { ...good, type: '' } },
    { about: 'no f', record: { id: 'r1', type: 'task', s: {} } },
    { about: 'f is null', record: { ...good, f: null } },
    { about: 'no s', record: { id: 'r1', type: 'task', f: {} } },
    { about: 's is a string', record: { ...good, s: 'x' } },
    { about: 'a stamp that is not a stamp', record: { ...good, s: { title: 'yesterday' } } },
    { about: 'a stamp that is a number', record: { ...good, s: { title: 1764547200000 } } },
    { about: 'null', record: null },
    { about: 'a string', record: 'r1' },
    { about: 'an array', record: [good] },
  ].map((c) => ({ ...c, valid: isRecord(c.record) }));

  const merge = async (about, local, incoming) => {
    const replica = await Replica.open({ backend: new MemoryBackend() });
    replica.merge(local);
    await replica.flushed();
    const changed = [...await replica.mergeDurably(incoming)].sort();
    const result = [...replica.all()].sort(byId);
    return { about, local, incoming, changed, result };
  };

  const base = rec('r1', 'task', { title: 'Buy milk', note: '', important: false }, { title: st(T, 0), note: st(T, 0), important: st(T, 0) });
  const cases = [
    await merge('A record not held locally is taken as it is', [], [base]),
    await merge('A record not held locally keeps even a value with no stamp, as it is', [], [{ id: 'r1', type: 'task', f: { title: 'x', note: 'n' }, s: { title: st(T) } }]),
    await merge('A higher stamp wins, field by field', [base], [rec('r1', 'task', { title: 'Buy oat milk', important: true }, { title: st(T + 5), important: st(T - 5) })]),
    await merge('A higher counter wins in the same millisecond', [base], [rec('r1', 'task', { title: 'later' }, st(T, 1))]),
    await merge('The node id breaks ties of time and counter', [base], [rec('r1', 'task', { title: 'b node' }, st(T, 0, 'bbbbbbbb')), rec('r1', 'task', { note: 'a node' }, st(T, 0, '0aaaaaaa'))]),
    await merge('An equal stamp keeps the local value', [base], [rec('r1', 'task', { title: 'something else' }, st(T, 0))]),
    await merge('A field not held locally is added', [base], [rec('r1', 'task', { dueDate: '2025-12-24', futureField: { any: ['json', 1.5, null] } }, st(T - DAY))]),
    await merge('An incoming value with no stamp is ignored when the record is held', [base], [{ id: 'r1', type: 'task', f: { title: 'x', note: 'ignored' }, s: { title: st(T + 1) } }]),
    await merge('A record of a different type with the same id is ignored', [base], [rec('r1', 'list', { name: 'A list' }, st(T + 9))]),
    await merge('Invalid records are skipped; valid ones in the same batch still merge', [base], [{ id: 'r1', type: 'task', f: { title: 'bad' }, s: { title: 'not a stamp' } }, null, rec('r2', 'step', { taskId: 'r1', title: 'ok' })]),
    await merge('Several versions of one record in one batch all merge', [], [rec('r1', 'task', { title: 'one' }, st(T + 1)), rec('r1', 'task', { title: 'two', note: 'n' }, st(T + 3)), rec('r1', 'task', { title: 'three' }, st(T + 2))]),
    await merge('Merging what is already held changes nothing', [base], [base]),
    await merge('Types and fields this version does not know are kept, with their values exactly', [], [rec('x9', 'label', { colour: 'red', weight: 0.1, big: 9007199254740991, nested: { a: [1, { b: true }] }, text: 'Ünïcödé ✓ 🙂 "quoted" \\ /', none: null })]),
    await merge('Deletion is a field like any other: a later edit to another field does not undo it', [rec('r1', 'task', { title: 'x', deleted: true }, { title: st(T), deleted: st(T + 10) })], [rec('r1', 'task', { title: 'y' }, st(T + 20))]),
    await merge('An earlier deletion does not win over a later restore', [rec('r1', 'task', { deleted: false }, st(T + 10))], [rec('r1', 'task', { deleted: true }, st(T + 5))]),
  ];

  return {
    about: 'Records and merging (formats.md section 1). `valid`: whether each value is a valid record. `merge`: starting from the `local` records, merging `incoming` (skipping invalid ones) gives `result` (sorted by id); `changed` is the ids of records that changed.',
    valid: validity,
    merge: cases,
  };
}

// ------------------------------------------------------------ dates

function dates() {
  const valid = ['2026-12-01', '2024-02-29', '2025-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00',
    '2026-1-01', '26-01-01', '2026-01-01T00:00', ' 2026-01-01', '0001-01-01', '9999-12-31', '2100-02-29', '2000-02-29', '', null, 20261201]
    .map((date) => ({ date, valid: isDate(date) }));
  const add = [['2026-12-01', 1], ['2026-12-31', 1], ['2026-03-01', -1], ['2024-02-28', 1], ['2025-02-28', 1], ['2026-03-28', 2], ['2026-10-24', 2], ['2026-01-01', 365], ['2026-01-15', -30]]
    .map(([date, days]) => ({ date, days, result: addDays(date, days) }));
  const today = '2026-12-01';
  const buckets = ['2026-11-30', '2025-12-01', '2026-12-01', '2026-12-02', '2026-12-03', '2027-01-01']
    .map((dueDate) => ({ dueDate, today, bucket: dueBucket(dueDate, today) }));
  const local = [0, T, T + DAY - 1, Date.UTC(2026, 11, 1, 23, 59, 59, 999)].map((ms) => ({ ms, date: localDate(ms) }));
  return {
    about: 'Calendar dates (formats.md section 5.1). `valid`: whether each value is a valid date. `addDays`: date plus days. `dueBucket`: how Planned groups a due date relative to today ("overdue" is shown as Earlier). `localDate`: the date at an instant, in UTC (ports should test this with their time zone set to UTC).',
    valid,
    addDays: add,
    dueBucket: buckets,
    localDate: local,
  };
}

// ------------------------------------------------------------ repeating tasks

function repeat() {
  const read = [
    { every: 'day', interval: 1 }, { every: 'week', interval: 2, weekdays: [5, 1, 1, 9, -1, 'x', 2.5] }, { every: 'week', interval: 1, weekdays: [] },
    { every: 'week', weekdays: 'mon' }, { every: 'month', interval: 0, monthDay: 31, weekdays: [1] }, { every: 'year', interval: 999, monthDay: 29 },
    { every: 'year', interval: 1000, monthDay: 32 }, { every: 'day', interval: 1.5, monthDay: 3 }, { every: 'day', interval: '2' },
    { every: 'Day' }, { every: 'fortnight' }, {}, [], 'day', null, 7, { interval: 1 },
  ].map((value) => ({ value, rule: readRepeat(value) }));
  const weekdays = ['2026-12-01', '2026-12-06', '2000-01-01', '2000-02-29', '1900-03-01', '0001-01-01', '9999-12-31']
    .map((date) => ({ date, weekday: weekday(date) }));
  const weekdaysOnly = [1, 2, 3, 4, 5];
  const next = [
    [{ every: 'day', interval: 1 }, '2026-12-31'], [{ every: 'day', interval: 3 }, '2024-02-27'], [{ every: 'day', interval: 999 }, '2026-12-01'],
    [{ every: 'week', interval: 1 }, '2026-12-01'], [{ every: 'week', interval: 2 }, '2026-12-29'],
    ...['2026-12-01', '2026-12-04', '2026-12-05', '2026-12-06'].map((d) => [{ every: 'week', interval: 1, weekdays: weekdaysOnly }, d]),
    [{ every: 'week', interval: 2, weekdays: [1, 4] }, '2026-12-03'], [{ every: 'week', interval: 2, weekdays: [1, 4] }, '2026-12-01'],
    [{ every: 'week', interval: 3, weekdays: [0] }, '2026-12-06'], [{ every: 'week', interval: 1, weekdays: [6] }, '2026-12-05'],
    [{ every: 'month', interval: 1, monthDay: 31 }, '2026-01-31'], [{ every: 'month', interval: 1, monthDay: 31 }, '2026-02-28'],
    [{ every: 'month', interval: 1, monthDay: 31 }, '2026-03-31'], [{ every: 'month', interval: 1 }, '2026-02-28'],
    [{ every: 'month', interval: 1, monthDay: 30 }, '2024-01-30'], [{ every: 'month', interval: 3, monthDay: 15 }, '2026-11-15'],
    [{ every: 'month', interval: 13, monthDay: 10 }, '2026-12-10'], [{ every: 'month', interval: 1, monthDay: 5 }, '2026-12-20'],
    [{ every: 'year', interval: 1, monthDay: 29 }, '2024-02-29'], [{ every: 'year', interval: 1, monthDay: 29 }, '2027-02-28'],
    [{ every: 'year', interval: 4, monthDay: 29 }, '2096-02-29'], [{ every: 'year', interval: 1, monthDay: 1 }, '9999-01-01'],
    [{ every: 'day', interval: 1 }, '9999-12-31'],
  ].map(([rule, date]) => ({ rule, date, next: nextDue(rule, date) }));
  const shift = [[T + 9 * 3_600_000, 7], [T + 9 * 3_600_000, -1], [T + 1500.5, 1], [T, 0]].map(([ms, days]) => ({ ms, days, result: shiftTime(ms, days) }));
  const ids = ['repeat:3f0c4d1e-0000-4000-8000-000000000000', 'repeat:', 'mstodo:task:AQMkTASK0001', 'é'].map((source) => ({ source, id: derivedId(source) }));
  return {
    about: 'Repeating tasks (formats.md section 5.7). `read`: each stored value as a rule, or null. `weekday`: the day of the week of each date, Sunday 0. `next`: the due date of the occurrence after one due on `date`, or null. `shiftTime`: a time moved on by whole days keeping its local time of day, in UTC (ports should test this with their time zone set to UTC). `derivedId`: the id derived from each string.',
    read,
    weekday: weekdays,
    next,
    shiftTime: shift,
    derivedId: ids,
  };
}

// ------------------------------------------------------------ the model's reads

async function model() {
  const now = Date.UTC(2026, 11, 1, 15, 0, 0);
  const today = '2026-12-01';
  const r = [
    rec('L1', 'list', { name: 'Groceries', order: 'V', createdAt: 100, deleted: false }),
    rec('L2', 'list', { name: 'Work', order: 'W', createdAt: 200, deleted: false }),
    rec('L3', 'list', { name: 'Deleted list', order: 'X', createdAt: 300, deleted: true }),
    rec('L4', 'list', { name: 7, order: 'not a key!', createdAt: 'yesterday' }),
    rec('L5', 'list', { name: 'Same key as Groceries', order: 'V', createdAt: 150, deleted: 'false' }),
    rec('L0', 'list', { name: 'Same key as Groceries, lower id', order: 'V', createdAt: 150, deleted: 0 }),
    rec('G1', 'group', { name: 'House', order: 'Vz', createdAt: 400, deleted: false }),
    rec('G2', 'group', { name: 'Deleted group', order: 'A', createdAt: 410, deleted: true }),
    rec('G3', 'group', { name: ['no'], order: 5, createdAt: null }),
    rec('G4', 'group', { name: 'Empty, same key as Work', order: 'W', createdAt: 420, deleted: false }),
    rec('L6', 'list', { name: 'Second in House', groupId: 'G1', order: 'b', createdAt: 500, deleted: false }),
    rec('L7', 'list', { name: 'First in House', groupId: 'G1', order: 'A', createdAt: 510, deleted: false }),
    rec('L8', 'list', { name: 'Deleted, in House', groupId: 'G1', order: 'B', createdAt: 520, deleted: true }),
    rec('L9', 'list', { name: 'In a deleted group: in none', groupId: 'G2', order: 'Y', createdAt: 530, deleted: false }),
    rec('La', 'list', { name: 'In a group that does not exist: in none', groupId: 'nowhere', order: 'Z', createdAt: 540, deleted: false }),
    rec('Lb', 'list', { name: 'Group id that is a list: in none', groupId: 'L1', order: 'Za', createdAt: 550, deleted: false }),
    rec('Lc', 'list', { name: 'Group id that is not a string: in none', groupId: 7, order: 'Zb', createdAt: 560, deleted: false }),
    rec('Ld', 'list', { name: 'Same key as Second in House', groupId: 'G1', order: 'b', createdAt: 570, deleted: false }),
    rec('t43', 'task', { listId: 'L7', title: 'In a list in a group', note: '', order: 'V', createdAt: 5 }),
    rec('t01', 'task', { listId: INBOX, title: 'Inbox task', note: 'remember the Milk', important: false, completedAt: null, myDay: null, dueDate: null, order: 'V', createdAt: 1000, deleted: false }),
    rec('t02', 'task', { listId: INBOX, title: 'Inbox task above', note: '', important: true, completedAt: null, myDay: today, dueDate: '2026-12-01', order: 'U', createdAt: 900, deleted: false }),
    rec('t03', 'task', { listId: INBOX, title: 'Done earlier', note: '', important: true, completedAt: 5000, myDay: today, dueDate: '2026-11-01', order: 'W', createdAt: 800, deleted: false }),
    rec('t04', 'task', { listId: INBOX, title: 'Done later', note: '', important: false, completedAt: 6000, myDay: null, dueDate: null, order: 'X', createdAt: 700, deleted: false }),
    rec('t05', 'task', { listId: 'L1', title: 'Bread', note: '', important: 'false', completedAt: null, myDay: '2026-11-30', dueDate: '2026-12-02', order: 'V', createdAt: 1100, deleted: false }),
    rec('t06', 'task', { listId: 'L1', title: 'Eggs', note: 5, important: 0, completedAt: 0, myDay: null, dueDate: '2026-02-30', order: 'W', createdAt: 1200, deleted: false }),
    rec('t07', 'task', { listId: 'L3', title: 'In a deleted list', note: '', important: true, completedAt: null, myDay: today, dueDate: null, order: 'V', createdAt: 1300, deleted: false }),
    rec('t08', 'task', { listId: 'nowhere', title: 'In a list that does not exist', note: '', important: true, completedAt: null, myDay: today, dueDate: null, order: 'V', createdAt: 1400, deleted: false }),
    rec('t09', 'task', { listId: '', title: 'Empty list id: the Tasks list', note: '', important: [], completedAt: '6000', myDay: null, dueDate: '2026-12-25', order: 'Va', createdAt: 600, deleted: null }),
    rec('t10', 'task', { listId: 'L2', title: 'Deleted task', note: '', important: true, completedAt: null, myDay: today, dueDate: '2026-12-01', order: 'V', createdAt: 1500, deleted: true }),
    rec('t11', 'task', { listId: 'L2', title: 'Report', note: '', important: {}, completedAt: null, myDay: today, dueDate: '2026-12-01', order: 'V', createdAt: 1500, deleted: false }),
    rec('t12', 'task', { listId: 'L2', title: 'Same key as Report', note: '', important: false, completedAt: null, myDay: null, dueDate: '2026-12-01', order: 'V', createdAt: 1500, deleted: 'no' }),
    rec('t13', 'task', { listId: 'L2', title: 'Same key as Report, kept', note: '', important: false, completedAt: null, myDay: null, dueDate: '2026-12-01', order: 'V', createdAt: 1500 }),
    rec('t14', 'task', { title: 'Only a title' }),
    rec('t15', 'task', { listId: 'L1', title: 'ÉCLAIRS', note: '', completedAt: 6000, order: 'V1', createdAt: 1600 }),
    rec('t16', 'task', { listId: 'L5', title: 'In L5, whose deleted is the string "false"', order: 'V', createdAt: 1 }),
    rec('t17', 'task', { listId: 'L2', title: 'Completed, same time as another', completedAt: 6000, order: 'U', createdAt: 1 }),
    rec('t18', 'task', { listId: INBOX, title: 'Added two days ago', myDay: '2026-11-29', order: 'V2', createdAt: now - 2 * 86_400_000 }),
    rec('t19', 'task', { listId: INBOX, title: 'Added eight days ago', order: 'V3', createdAt: now - 8 * 86_400_000 }),
    rec('t20', 'task', { listId: 'L1', title: 'Placed second in My Day', myDay: today, myDayOrder: 'W', order: 'A', createdAt: 50 }),
    rec('t21', 'task', { listId: 'L2', title: 'Placed first in My Day, though last in its list', myDay: today, myDayOrder: 'V', order: 'z', createdAt: 40 }),
    rec('t22', 'task', { listId: INBOX, title: 'Same place in My Day as t20: by list order, then id', myDay: today, myDayOrder: 'W', order: 'B', createdAt: 9000 }),
    rec('t23', 'task', { listId: INBOX, title: 'A place in My Day that is not a key: as if it had none', myDay: today, myDayOrder: 'not a key!', order: 'C', createdAt: 9500 }),
    rec('t24', 'task', { listId: INBOX, title: 'A place in My Day left from yesterday', myDay: '2026-11-30', myDayOrder: 'A', order: 'D', createdAt: 30 }),
    rec('t25', 'task', { listId: INBOX, title: 'Done, with a place in My Day', completedAt: 7000, myDay: today, myDayOrder: 'A', order: 'E', createdAt: 20 }),
    rec('t26', 'task', { listId: INBOX, title: 'Reminder to come', reminder: now + 3_600_000, order: 'F', createdAt: 10 }),
    rec('t27', 'task', { listId: 'L1', title: 'Reminder sooner, in a list', reminder: now + 60_000, order: 'B', createdAt: 11 }),
    rec('t28', 'task', { listId: INBOX, title: 'Reminder whose time has passed', reminder: now - 86_400_000, order: 'G', createdAt: 12 }),
    rec('t29', 'task', { listId: INBOX, title: 'Reminder at the same time as t26: newest first', reminder: now + 3_600_000, order: 'H', createdAt: 13 }),
    rec('t30', 'task', { listId: INBOX, title: 'Done, with a reminder to come', completedAt: 8000, reminder: now + 120_000, order: 'I', createdAt: 14 }),
    rec('t31', 'task', { listId: INBOX, title: 'Reminder that is a string: none', reminder: '2026-12-01T16:00:00Z', order: 'J', createdAt: 15 }),
    rec('t32', 'task', { listId: INBOX, title: 'Reminder that is a date: none', reminder: '2026-12-02', order: 'K', createdAt: 16 }),
    rec('t33', 'task', { listId: INBOX, title: 'Reminder at time 0: a time like any other', reminder: 0, order: 'L', createdAt: 17 }),
    rec('t34', 'task', { listId: INBOX, title: 'Reminder that is true: none', reminder: true, order: 'M', createdAt: 18 }),
    rec('t35', 'task', { listId: INBOX, title: 'Reminder with a fraction of a millisecond', reminder: now + 1500.5, order: 'N', createdAt: 19 }),
    rec('t36', 'task', { listId: 'L3', title: 'Reminder, in a deleted list', reminder: now + 60_000, order: 'W', createdAt: 20 }),
    rec('t37', 'task', { listId: INBOX, title: 'Reminder, deleted', reminder: now + 60_000, order: 'O', createdAt: 21, deleted: true }),
    rec('t38', 'task', { listId: INBOX, title: 'Repeats on weekdays', dueDate: '2026-12-01', repeat: { every: 'week', interval: 1, weekdays: [1, 2, 3, 4, 5] }, order: 'P', createdAt: 22 }),
    rec('t39', 'task', { listId: INBOX, title: 'Repeat with stray values', dueDate: '2026-12-01', repeat: { every: 'month', interval: -2, weekdays: [3], monthDay: 0, extra: true }, order: 'Q', createdAt: 23 }),
    rec('t40', 'task', { listId: INBOX, title: 'Repeat that is not a rule: none', repeat: { every: 'hourly', interval: 1 }, order: 'R', createdAt: 24 }),
    rec('t41', 'task', { listId: INBOX, title: 'Repeat that is a string: none', repeat: 'daily', order: 'S', createdAt: 25 }),
    rec('t42', 'task', { listId: INBOX, title: 'Repeats, with no due date', repeat: { every: 'year', interval: 2, monthDay: 29 }, order: 'T', createdAt: 26 }),
    rec('s1', 'step', { taskId: 't01', title: 'Second step', completed: false, order: 'W', createdAt: 1, deleted: false }),
    rec('s2', 'step', { taskId: 't01', title: 'First step: eclairs', completed: 'yes', order: 'V', createdAt: 2, deleted: false }),
    rec('s3', 'step', { taskId: 't01', title: 'Deleted step', completed: false, order: 'U', createdAt: 3, deleted: true }),
    rec('s4', 'step', { taskId: 't07', title: 'Step of a hidden task', completed: false, order: 'V', createdAt: 4, deleted: false }),
    rec('s5', 'step', { taskId: 'nothing', title: 'Orphan step', completed: false, order: 'V', createdAt: 5, deleted: false }),
    rec('s6', 'step', { taskId: 't01', title: 'Same key as second', completed: 1, order: 'W', createdAt: 6 }),
    rec('x1', 'label', { name: 'A type the model does not know', order: 'A' }),
  ];
  const store = await TodoStore.open({ now: () => now });
  store.replica.merge(r);
  const ids = (tasks) => tasks.map((t) => t.id);
  const view = (v) => ({ open: ids(store.tasksIn(v).open), completed: ids(store.tasksIn(v).completed) });
  const views = {};
  for (const v of ['myday', 'important', 'planned', INBOX, ...store.lists().map((l) => l.id), 'L3', 'nowhere']) views[v] = view(v);
  const search = {};
  for (const q of ['milk', 'MILK', '  milk  ', 'éclairs', 'eclairs', 'step', 'report', '', '   ', 'no such thing']) {
    const res = store.search(q);
    search[q] = { open: ids(res.open), completed: ids(res.completed) };
  }
  const suggestions = store.suggestions().map(({ group, tasks }) => ({ group, tasks: ids(tasks) }));
  const tasks = {};
  for (const t of [...store.tasksIn(INBOX).open, ...store.tasksIn(INBOX).completed, ...store.tasksIn('L1').open, ...store.tasksIn('L1').completed, ...store.tasksIn('L2').open, ...store.tasksIn('L2').completed, ...store.tasksIn('L7').open]) {
    tasks[t.id] = { ...t, steps: t.steps };
  }
  return {
    about: 'Reading the model (formats.md section 5.2 to 5.4, and 5.6). Given `records`, with today being `today` (and the time `now`), the visible lists are `lists`, in the order shown; `outline` is the same with their groups, each item being { list: id } or { group, lists: ids }; `tasks` are the visible tasks as read, with their visible steps; `views` gives the ids of the open and completed tasks in each view, in order; `counts` the open tasks per view; `search` the results for each query; `suggestions` the My Day suggestions, as the ids in each non-empty group, in order; `reminders` the ids of the open tasks with a reminder, in order, whether or not its time has passed. Views for ids that are not visible lists are included: they are empty.',
    now,
    today,
    records: r,
    lists: store.lists(),
    outline: store.outline().map((o) => (o.group ? { group: o.group, lists: ids(o.lists) } : { list: o.list.id })),
    tasks,
    views,
    counts: store.counts(),
    search,
    suggestions,
    reminders: ids(store.reminders()),
  };
}

// ------------------------------------------------------------ the model's writes

async function actions() {
  // A scenario is a list of steps. Each step calls one TodoStore method, at
  // wall-clock time `now`; for methods that create something, the id it
  // creates is `returns`. Ports supply those ids in that order from their id
  // source. `changed` is every record that changed, as it is afterwards.
  const run = async (about, initial, steps) => {
    let t = Date.UTC(2026, 11, 1, 9, 0, 0);
    const store = await TodoStore.open({ now: () => t });
    store.replica.clock.nodeId = NODE;
    if (initial.length) store.replica.merge(initial);
    let changedIds = new Set();
    store.subscribe(({ ids }) => { for (const id of ids) changedIds.add(id); });
    const out = [];
    const created = new Map();
    // '$x' is the id created as '$x'; 'next of $x' that of the occurrence after it.
    const resolve = (v) => {
      if (typeof v === 'string' && v.startsWith('next of ')) return derivedId(`repeat:${resolve(v.slice(8))}`);
      return typeof v === 'string' && created.has(v) ? created.get(v) : v;
    };
    for (const step of steps) {
      t += 60_000;
      changedIds = new Set();
      const args = step.args.map((a) => (a && typeof a === 'object' && !Array.isArray(a)
        ? Object.fromEntries(Object.entries(a).map(([k, v]) => [k, resolve(v)]))
        : resolve(a)));
      const result = store[step.op](...args);
      if (step.as) created.set(step.as, result);
      out.push({
        now: t,
        op: step.op,
        args,
        ...(result !== undefined ? { returns: result } : {}),
        changed: [...changedIds].sort().map((id) => store.replica.get(id)),
      });
    }
    return { about, node: NODE, initial, steps: out, final: [...store.replica.all()].sort(byId) };
  };

  const scenarios = [
    await run('Lists: create, rename (including to the same name, and to blank), reorder, delete', [], [
      { op: 'createList', args: ['  Groceries  '], as: '$a' },
      { op: 'createList', args: [''], as: '$b' },
      { op: 'createList', args: ['Work'], as: '$c' },
      { op: 'renameList', args: ['$b', 'Home'] },
      { op: 'renameList', args: ['$b', ' Home '] },
      { op: 'renameList', args: ['$b', '   '] },
      { op: 'moveList', args: ['$c', { before: '$a' }] },
      { op: 'moveList', args: ['$c', { before: null }] },
      { op: 'moveList', args: ['$a', { before: '$c' }] },
      { op: 'deleteList', args: ['$b'] },
      { op: 'renameList', args: ['$b', 'Gone'] },
    ]),
    await run('Groups: create, rename, put lists in and take them out, reorder among the lists, delete (its lists take its place, in order)', [], [
      { op: 'createList', args: ['One'], as: '$1' },
      { op: 'createGroup', args: [' House '], as: '$g' },
      { op: 'createList', args: ['Two'], as: '$2' },
      { op: 'createGroup', args: ['  '], as: '$h' },
      { op: 'renameGroup', args: ['$h', ' Work '] },
      { op: 'renameGroup', args: ['$h', ' '] },
      { op: 'createList', args: ['In House', { groupId: '$g' }], as: '$3' },
      { op: 'moveList', args: ['$2', { groupId: '$g' }] },
      { op: 'moveList', args: ['$1', { before: '$2', groupId: '$g' }] },
      { op: 'moveList', args: ['$2', { before: '$3' }] },
      { op: 'moveList', args: ['$2', { before: '$h' }] },
      { op: 'moveList', args: ['$3', { before: '$g', groupId: null }] },
      { op: 'moveList', args: ['$3', { before: '$h', groupId: null }] },
      { op: 'moveGroup', args: ['$h', { before: '$g' }] },
      { op: 'moveGroup', args: ['$h', { before: '$3' }] },
      { op: 'moveGroup', args: ['$h', { before: '$h' }] },
      { op: 'moveGroup', args: ['$g', { before: null }] },
      { op: 'moveGroup', args: ['$g', { before: '$h' }] },
      { op: 'deleteGroup', args: ['$g'] },
      { op: 'deleteGroup', args: ['$g'] },
      { op: 'renameGroup', args: ['$g', 'Gone'] },
      { op: 'deleteGroup', args: ['$h'] },
    ]),
    await run('Groups: where two devices gave a group and a list the same key, moving between them or deleting a group there renumbers all the groups and lists that are in no group', [
      rec('a', 'list', { name: 'a', groupId: null, order: 'V', createdAt: 1, deleted: false }),
      rec('b', 'group', { name: 'b', order: 'V', createdAt: 2, deleted: false }),
      rec('c', 'list', { name: 'c', order: 'W', createdAt: 3, deleted: false }),
      rec('d', 'list', { name: 'd', groupId: 'b', order: 'V', createdAt: 4, deleted: false }),
      rec('e', 'group', { name: 'e', order: 'W', createdAt: 5, deleted: false }),
      rec('f', 'list', { name: 'f', groupId: 'e', order: 'V', createdAt: 6, deleted: false }),
      rec('g', 'list', { name: 'g', groupId: 'gone', order: 'W', createdAt: 7, deleted: false }),
    ], [
      { op: 'deleteGroup', args: ['e'] },
      { op: 'moveList', args: ['d', { before: 'b', groupId: null }] },
    ]),
    await run('Groups: moving a list out between a list and a group with the same key', [
      rec('a', 'list', { name: 'a', order: 'V', createdAt: 1, deleted: false }),
      rec('b', 'group', { name: 'b', order: 'V', createdAt: 2, deleted: false }),
      rec('d', 'list', { name: 'd', groupId: 'b', order: 'V', createdAt: 4, deleted: false }),
    ], [
      { op: 'moveList', args: ['d', { before: 'b', groupId: null }] },
    ]),
    await run('Tasks: create in a list and in views, edit, complete, star, My Day, move between lists, delete', [], [
      { op: 'createList', args: ['Groceries'], as: '$l' },
      { op: 'addTask', args: [{ title: ' Milk ' }], as: '$t1' },
      { op: 'addTask', args: [{ title: 'Bread', listId: '$l' }], as: '$t2' },
      { op: 'addTask', args: [{ title: 'Eggs', listId: '$l', important: true, myDay: true, dueDate: '2026-12-03', note: 'free range' }], as: '$t3' },
      { op: 'addTask', args: [{ title: '   ' }] },
      { op: 'updateTask', args: ['$t1', { title: 'Oat milk', note: 'two cartons' }] },
      { op: 'updateTask', args: ['$t1', { title: 'Oat milk', note: 'two cartons' }] },
      { op: 'updateTask', args: ['$t1', { title: '  ' }] },
      { op: 'updateTask', args: ['$t1', { dueDate: '2026-12-02' }] },
      { op: 'updateTask', args: ['$t1', { dueDate: null }] },
      { op: 'updateTask', args: ['$t1', { listId: '$l' }] },
      { op: 'updateTask', args: ['$t1', { listId: '$l' }] },
      { op: 'setCompleted', args: ['$t2', true] },
      { op: 'setCompleted', args: ['$t2', true] },
      { op: 'setImportant', args: ['$t2', true] },
      { op: 'setMyDay', args: ['$t2', true] },
      { op: 'setMyDay', args: ['$t2', true] },
      { op: 'setMyDay', args: ['$t3', false] },
      { op: 'setMyDay', args: ['$t3', false] },
      { op: 'setCompleted', args: ['$t2', false] },
      { op: 'deleteTask', args: ['$t3'] },
      { op: 'setImportant', args: ['$t3', false] },
    ]),
    await run('Task order: new tasks go to the top of the open tasks; moving within a list', [], [
      { op: 'addTask', args: [{ title: 'one' }], as: '$1' },
      { op: 'addTask', args: [{ title: 'two' }], as: '$2' },
      { op: 'addTask', args: [{ title: 'three' }], as: '$3' },
      { op: 'moveTask', args: ['$3', { before: null }] },
      { op: 'moveTask', args: ['$1', { before: '$2' }] },
      { op: 'moveTask', args: ['$2', { before: '$2' }] },
      { op: 'setCompleted', args: ['$1', true] },
      { op: 'addTask', args: [{ title: 'four' }], as: '$4' },
      { op: 'moveTask', args: ['$4', { before: 'no such task' }] },
    ]),
    await run('My Day order: tasks go to the top of My Day when added to it; moving within My Day leaves the order in the list alone', [], [
      { op: 'addTask', args: [{ title: 'one', myDay: true }], as: '$1' },
      { op: 'addTask', args: [{ title: 'two' }], as: '$2' },
      { op: 'addTask', args: [{ title: 'three', myDay: true }], as: '$3' },
      { op: 'setMyDay', args: ['$2', true] },
      { op: 'moveInMyDay', args: ['$2', { before: null }] },
      { op: 'moveInMyDay', args: ['$1', { before: '$3' }] },
      { op: 'moveInMyDay', args: ['$3', { before: '$3' }] },
      { op: 'moveInMyDay', args: ['$3', { before: 'no such task' }] },
      { op: 'setMyDay', args: ['$1', false] },
      { op: 'moveInMyDay', args: ['$1', { before: '$2' }] },
      { op: 'setMyDay', args: ['$1', true] },
      { op: 'setCompleted', args: ['$1', true] },
      { op: 'addTask', args: [{ title: 'four', myDay: true }], as: '$4' },
      { op: 'moveTask', args: ['$4', { before: null }] },
    ]),
    await run('Steps: add, edit, complete, reorder, delete', [], [
      { op: 'addTask', args: [{ title: 'Trip' }], as: '$t' },
      { op: 'addStep', args: ['$t', ' Book train '], as: '$s1' },
      { op: 'addStep', args: ['$t', 'Pack'], as: '$s2' },
      { op: 'addStep', args: ['$t', '  '] },
      { op: 'addStep', args: ['no such task', 'x'] },
      { op: 'updateStep', args: ['$s1', { completed: true }] },
      { op: 'updateStep', args: ['$s1', { title: 'Book the train', completed: true }] },
      { op: 'moveStep', args: ['$s2', { before: '$s1' }] },
      { op: 'deleteStep', args: ['$s1'] },
    ]),
    await run('Moving between two items that two devices gave the same key renumbers every sibling', [
      rec('a', 'task', { listId: INBOX, title: 'a', note: '', important: false, completedAt: null, myDay: null, dueDate: null, order: 'V', createdAt: 1, deleted: false }),
      rec('b', 'task', { listId: INBOX, title: 'b', note: '', important: false, completedAt: null, myDay: null, dueDate: null, order: 'V', createdAt: 2, deleted: false }),
      rec('c', 'task', { listId: INBOX, title: 'c', note: '', important: false, completedAt: null, myDay: null, dueDate: null, order: 'W', createdAt: 3, deleted: false }),
      rec('d', 'task', { listId: INBOX, title: 'd', note: '', important: false, completedAt: null, myDay: null, dueDate: null, order: 'U', createdAt: 4, deleted: false }),
    ], [
      { op: 'moveTask', args: ['c', { before: 'b' }] },
    ]),
    await run('Moving within My Day when a task there has no place of its own (it was added before there were any) gives every open task there one', [
      rec('a', 'task', { listId: INBOX, title: 'a', note: '', important: false, completedAt: null, myDay: '2026-12-01', dueDate: null, order: 'V', createdAt: 1, deleted: false }),
      rec('b', 'task', { listId: INBOX, title: 'b', note: '', important: false, completedAt: null, myDay: '2026-12-01', myDayOrder: 'V', dueDate: null, order: 'W', createdAt: 2, deleted: false }),
      rec('c', 'task', { listId: INBOX, title: 'c', note: '', important: false, completedAt: null, myDay: '2026-12-01', myDayOrder: 'W', dueDate: null, order: 'X', createdAt: 3, deleted: false }),
      rec('d', 'task', { listId: INBOX, title: 'd', note: '', important: false, completedAt: 5, myDay: '2026-12-01', dueDate: null, order: 'Y', createdAt: 4, deleted: false }),
    ], [
      { op: 'moveInMyDay', args: ['c', { before: 'b' }] },
      { op: 'moveInMyDay', args: ['a', { before: 'c' }] },
    ]),
    await run('Moving within My Day between two tasks that two devices gave the same place renumbers every open task there', [
      rec('a', 'task', { listId: INBOX, title: 'a', note: '', important: false, completedAt: null, myDay: '2026-12-01', myDayOrder: 'V', dueDate: null, order: 'V', createdAt: 1, deleted: false }),
      rec('b', 'task', { listId: INBOX, title: 'b', note: '', important: false, completedAt: null, myDay: '2026-12-01', myDayOrder: 'V', dueDate: null, order: 'W', createdAt: 2, deleted: false }),
      rec('c', 'task', { listId: INBOX, title: 'c', note: '', important: false, completedAt: null, myDay: '2026-12-01', myDayOrder: 'W', dueDate: null, order: 'X', createdAt: 3, deleted: false }),
    ], [
      { op: 'moveInMyDay', args: ['c', { before: 'b' }] },
    ]),
    await run('Reminders: set when a task is created or later, moved, cleared; completing and reopening leave them alone', [], [
      { op: 'addTask', args: [{ title: 'Call the dentist', reminder: Date.UTC(2026, 11, 1, 15, 0, 0) }], as: '$t1' },
      { op: 'addTask', args: [{ title: 'Water the plants' }], as: '$t2' },
      { op: 'setReminder', args: ['$t2', Date.UTC(2026, 11, 2, 8, 30, 0)] },
      { op: 'setReminder', args: ['$t2', Date.UTC(2026, 11, 2, 8, 30, 0)] },
      { op: 'setReminder', args: ['$t1', Date.UTC(2026, 11, 1, 15, 10, 0)] },
      { op: 'setCompleted', args: ['$t1', true] },
      { op: 'setCompleted', args: ['$t1', false] },
      { op: 'setReminder', args: ['$t2', null] },
      { op: 'setReminder', args: ['$t2', null] },
      { op: 'setReminder', args: ['no such task', Date.UTC(2026, 11, 2, 8, 30, 0)] },
      { op: 'deleteTask', args: ['$t1'] },
      { op: 'setReminder', args: ['$t1', Date.UTC(2026, 11, 3, 8, 0, 0)] },
    ]),
    await run('Repeating: set when a task is created or later (making it due today if it had no due date), changed, moved with the due date, stopped by clearing the due date or the rule', [], [
      { op: 'addTask', args: [{ title: 'Pay rent', dueDate: '2026-12-31', repeat: { every: 'month' } }], as: '$t1' },
      { op: 'addTask', args: [{ title: 'Stretch', repeat: { every: 'day', interval: 2 } }], as: '$t2' },
      { op: 'addTask', args: [{ title: 'Water plants' }], as: '$t3' },
      { op: 'setRepeat', args: ['$t3', { every: 'week', weekdays: [4, 1, 4] }] },
      { op: 'setRepeat', args: ['$t3', { every: 'week', interval: 1, weekdays: [1, 4] }] },
      { op: 'updateTask', args: ['$t1', { dueDate: '2027-01-15' }] },
      { op: 'updateTask', args: ['$t3', { dueDate: '2026-12-10' }] },
      { op: 'setRepeat', args: ['$t3', { every: 'year', weekdays: null }] },
      { op: 'updateTask', args: ['$t2', { dueDate: null }] },
      { op: 'setRepeat', args: ['$t3', null] },
      { op: 'setRepeat', args: ['$t3', null] },
      { op: 'setRepeat', args: ['no such task', { every: 'day' }] },
    ]),
    await run('Repeating: completing makes the next occurrence, with an id derived from the completed one\'s and floor stamps; steps come too, not done; the reminder moves with the due date; completing again after reopening makes nothing', [], [
      { op: 'createList', args: ['Home'], as: '$l' },
      { op: 'addTask', args: [{ title: 'Bins out', listId: '$l', dueDate: '2026-12-04', reminder: Date.UTC(2026, 11, 4, 7, 30), note: 'green one', important: true, myDay: true, repeat: { every: 'week', weekdays: [1, 5] } }], as: '$t' },
      { op: 'addStep', args: ['$t', 'Recycling'], as: '$s1' },
      { op: 'addStep', args: ['$t', 'Rubbish'], as: '$s2' },
      { op: 'updateStep', args: ['$s1', { completed: true }] },
      { op: 'setCompleted', args: ['$t', true] },
      { op: 'setCompleted', args: ['$t', false] },
      { op: 'setCompleted', args: ['$t', true] },
      { op: 'setCompleted', args: ['next of $t', true] },
    ]),
    await run('Repeating: the next occurrence already made by another device, and since edited there, is left alone; one with no due date counts from today; a rule whose next date is after 9999 makes nothing', [
      rec('a', 'task', { listId: INBOX, title: 'Vitamins', note: '', important: false, completedAt: null, myDay: null, dueDate: '2026-11-30', reminder: null, repeat: { every: 'day', interval: 1 }, order: 'V', createdAt: 1, deleted: false }),
      rec(derivedId('repeat:a'), 'task', { title: 'Vitamins D', completedAt: 5 }),
      rec('b', 'task', { listId: INBOX, title: 'No due date', note: '', important: false, completedAt: null, myDay: null, dueDate: null, reminder: null, repeat: { every: 'week', interval: 1 }, order: 'W', createdAt: 2, deleted: false }),
      rec('c', 'task', { listId: INBOX, title: 'The end of time', note: '', important: false, completedAt: null, myDay: null, dueDate: '9999-12-31', reminder: null, repeat: { every: 'day', interval: 1 }, order: 'X', createdAt: 3, deleted: false }),
    ], [
      { op: 'setCompleted', args: ['a', true] },
      { op: 'setCompleted', args: ['b', true] },
      { op: 'setCompleted', args: ['c', true] },
    ]),
  ];
  return {
    about: 'Writes (formats.md section 5.5). Each scenario opens an empty store whose clock has node id "testnode", merges `initial`, then runs `steps`: TodoStore method `op` with `args`, at wall-clock time `now` (ms). Where a step creates something, `returns` is its id: supply these ids, in order, from the id generator. `changed` is every record that changed (as it is afterwards), sorted by id; `final` is every record at the end. Dates are in UTC.',
    scenarios,
  };
}

export async function makeVectors() {
  seed = 1;
  return {
    'stamps.json': stamps(),
    'order.json': order(),
    'records.json': await records(),
    'dates.json': dates(),
    'repeat.json': repeat(),
    'model.json': await model(),
    'actions.json': await actions(),
  };
}

export const serialize = (value) => `${JSON.stringify(value, null, 2)}\n`;

// Files whose content differs from what the code produces now.
export async function differences() {
  const diff = [];
  for (const [name, value] of Object.entries(await makeVectors())) {
    const current = await readFile(join(dir, name), 'utf8').catch(() => null);
    if (current !== serialize(value)) diff.push(name);
  }
  return diff;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const diff = await differences();
    if (diff.length) {
      console.error(`Out of date: ${diff.join(', ')}. Run node tools/make-vectors.mjs`);
      process.exit(1);
    }
  } else {
    await mkdir(dir, { recursive: true });
    for (const [name, value] of Object.entries(await makeVectors())) await writeFile(join(dir, name), serialize(value));
  }
}
