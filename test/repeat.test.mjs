import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TodoStore, INBOX, MemoryBackend, readRepeat, nextDue, weekday, derivedId } from '../src/index.js';
import { sha256 } from '../src/sha256.js';

const DAY = 86_400_000;

async function makeStore(opts = {}) {
  const clock = { t: new Date(2026, 11, 1, 9, 0, 0).getTime() };
  const store = await TodoStore.open({ now: () => clock.t++, ...opts });
  return { store, clock };
}

const titles = (tasks) => tasks.map((t) => t.title);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

test('sha256 agrees with Web Crypto', async () => {
  for (const s of ['', 'abc', 'repeat:3f0c', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'é'.repeat(100)]) {
    const want = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
    assert.equal(hex(sha256(s)), hex(want), JSON.stringify(s));
  }
  assert.equal(derivedId('mstodo:task:x'), derivedId('mstodo:task:x'));
  assert.match(derivedId('a'), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

test('reading a stored rule', () => {
  assert.deepEqual(readRepeat({ every: 'week', interval: 2, weekdays: [5, 1, 1, 9, 'x'] }), { every: 'week', interval: 2, weekdays: [1, 5] });
  assert.deepEqual(readRepeat({ every: 'month', interval: 0, monthDay: 31, weekdays: [1] }), { every: 'month', interval: 1, monthDay: 31 });
  assert.deepEqual(readRepeat({ every: 'day', interval: 1.5, monthDay: 3 }), { every: 'day', interval: 1 });
  assert.deepEqual(readRepeat({ every: 'year', monthDay: 32 }), { every: 'year', interval: 1 });
  for (const v of [null, 'day', [], {}, { every: 'fortnight' }, { every: 'Day' }]) assert.equal(readRepeat(v), null);
});

test('the next due date', () => {
  assert.equal(weekday('2026-12-01'), 2, 'a Tuesday');
  assert.equal(weekday('2000-01-01'), 6);
  const cases = [
    [{ every: 'day', interval: 1 }, '2026-12-31', '2027-01-01'],
    [{ every: 'day', interval: 3 }, '2024-02-27', '2024-03-01'],
    [{ every: 'week', interval: 1 }, '2026-12-01', '2026-12-08'],
    [{ every: 'week', interval: 2 }, '2026-12-29', '2027-01-12'],
    [{ every: 'week', interval: 1, weekdays: [1, 2, 3, 4, 5] }, '2026-12-01', '2026-12-02'],
    [{ every: 'week', interval: 1, weekdays: [1, 2, 3, 4, 5] }, '2026-12-04', '2026-12-07', 'Friday to Monday'],
    [{ every: 'week', interval: 1, weekdays: [1, 2, 3, 4, 5] }, '2026-12-05', '2026-12-07', 'from a Saturday'],
    [{ every: 'week', interval: 2, weekdays: [1, 4] }, '2026-12-03', '2026-12-14', 'Thursday to Monday two weeks on'],
    [{ every: 'week', interval: 2, weekdays: [0] }, '2026-12-06', '2026-12-20'],
    [{ every: 'month', interval: 1, monthDay: 31 }, '2026-01-31', '2026-02-28'],
    [{ every: 'month', interval: 1, monthDay: 31 }, '2026-02-28', '2026-03-31', 'back to the 31st'],
    [{ every: 'month', interval: 1 }, '2026-02-28', '2026-03-28', 'no monthDay: the due date\'s day'],
    [{ every: 'month', interval: 1, monthDay: 30 }, '2024-01-30', '2024-02-29'],
    [{ every: 'month', interval: 3, monthDay: 15 }, '2026-11-15', '2027-02-15'],
    [{ every: 'year', interval: 1, monthDay: 29 }, '2024-02-29', '2025-02-28'],
    [{ every: 'year', interval: 1, monthDay: 29 }, '2027-02-28', '2028-02-29'],
    [{ every: 'year', interval: 4, monthDay: 29 }, '2096-02-29', '2100-02-28'],
    [{ every: 'year', interval: 1, monthDay: 1 }, '9999-01-01', null],
    [{ every: 'day', interval: 1 }, '9999-12-31', null],
  ];
  for (const [rule, from, next, why] of cases) assert.equal(nextDue(rule, from), next, `${JSON.stringify(rule)} from ${from}${why ? `: ${why}` : ''}`);
});

test('making a task repeat, changing and stopping it', async () => {
  const { store } = await makeStore();
  const id = store.addTask({ title: 'Water plants' });
  store.setRepeat(id, { every: 'week', weekdays: [4, 1, 4] });
  assert.deepEqual(store.getTask(id).repeat, { every: 'week', interval: 1, weekdays: [1, 4] });
  assert.equal(store.getTask(id).dueDate, store.today(), 'a repeating task needs a due date: today');
  assert.equal(store.nextDueDate(id), '2026-12-03');

  store.setRepeat(id, { every: 'month', interval: 2, weekdays: null });
  assert.deepEqual(store.getTask(id).repeat, { every: 'month', interval: 2, monthDay: 1 });
  store.updateTask(id, { dueDate: '2026-12-31' });
  assert.deepEqual(store.getTask(id).repeat, { every: 'month', interval: 2, monthDay: 31 }, 'the day of the month follows the due date');
  assert.equal(store.nextDueDate(id), '2027-02-28');

  store.updateTask(id, { dueDate: null });
  assert.equal(store.getTask(id).repeat, null, 'no due date, no repeating');
  store.setRepeat(id, { every: 'day' });
  store.setRepeat(id, null);
  assert.equal(store.getTask(id).repeat, null);
  assert.equal(store.nextDueDate(id), null);

  for (const bad of [{}, { every: 'fortnight' }, { every: 'day', interval: 0 }, { every: 'day', interval: 1000 }, { every: 'day', weekdays: [1] }, { every: 'week', weekdays: [7] }]) {
    assert.throws(() => store.setRepeat(id, bad), TypeError, JSON.stringify(bad));
  }
  assert.throws(() => store.addTask({ title: 'x', repeat: { every: 'hour' } }), TypeError);

  const added = store.addTask({ title: 'Pay rent', dueDate: '2026-12-05', repeat: { every: 'month' } });
  assert.deepEqual(store.getTask(added).repeat, { every: 'month', interval: 1, monthDay: 5 });
  assert.equal(store.replica.get(store.addTask({ title: 'plain' })).f.repeat, null, 'every new task has the field');
});

test('completing a repeating task creates the next one', async () => {
  const { store } = await makeStore();
  const listId = store.createList('Home');
  const reminder = new Date(2026, 11, 4, 8, 30).getTime();
  const id = store.addTask({ title: 'Bins out', listId, dueDate: '2026-12-04', reminder, note: 'green one', important: true, myDay: true, repeat: { every: 'week' } });
  const s1 = store.addStep(id, 'Recycling');
  store.addStep(id, 'Rubbish');
  store.updateStep(s1, { completed: true });

  store.setCompleted(id, true);
  const view = store.tasksIn(listId);
  assert.deepEqual(titles(view.open), ['Bins out']);
  assert.deepEqual(titles(view.completed), ['Bins out']);
  const next = view.open[0];
  assert.equal(next.id, derivedId(`repeat:${id}`));
  assert.equal(next.dueDate, '2026-12-11');
  assert.equal(next.reminder, new Date(2026, 11, 11, 8, 30).getTime(), 'the reminder moves on as far as the due date, at the same time of day');
  assert.deepEqual([next.note, next.important, next.myDay, next.listId], ['green one', true, false, listId]);
  assert.deepEqual(next.repeat, { every: 'week', interval: 1 });
  assert.deepEqual(next.steps.map((s) => [s.title, s.completed]), [['Recycling', false], ['Rubbish', false]], 'steps come too, not done');
  assert.equal(store.getTask(id).steps[0].completed, true, 'the completed occurrence keeps its own');

  // Reopening and completing again does not make another.
  store.setCompleted(id, false);
  store.setCompleted(id, true);
  assert.equal(store.tasksIn(listId).open.length, 1);

  // Stopping it ends the series.
  store.setRepeat(next.id, null);
  store.setCompleted(next.id, true);
  assert.equal(store.tasksIn(listId).open.length, 0);
});

test('a task due long ago repeats from its due date, as To Do does', async () => {
  const { store } = await makeStore();
  const id = store.addTask({ title: 'Stretch', dueDate: '2026-11-20', repeat: { every: 'day' } });
  store.setCompleted(id, true);
  assert.equal(store.tasksIn(INBOX).open[0].dueDate, '2026-11-21');
});

test('two devices completing the same occurrence make one next occurrence, and edits to it stand', async () => {
  const a = (await makeStore()).store;
  const clockB = { t: new Date(2026, 11, 1, 9, 0, 0).getTime() };
  const b = await TodoStore.open({ backend: new MemoryBackend(), now: () => clockB.t++ });
  const id = a.addTask({ title: 'Vitamins', dueDate: '2026-12-01', repeat: { every: 'day' } });
  b.replica.merge([...a.replica.all()]);

  // A completes it, then renames the next one and completes that too.
  a.setCompleted(id, true);
  const nextId = derivedId(`repeat:${id}`);
  a.updateTask(nextId, { title: 'Vitamins (D)' });
  a.setCompleted(nextId, true);

  // B, not yet synced, completes the first one later.
  clockB.t += 3_600_000;
  b.setCompleted(id, true);

  // Sync both ways.
  b.replica.merge([...a.replica.all()]);
  a.replica.merge([...b.replica.all()]);
  const snapshot = (s) => JSON.stringify([...s.replica.all()].sort((x, y) => (x.id < y.id ? -1 : 1)));
  assert.equal(snapshot(a), snapshot(b), 'both hold the same');
  for (const s of [a, b]) {
    const next = s.getTask(nextId);
    assert.deepEqual([next.title, next.completed], ['Vitamins (D)', true], 'B\'s late creation does not undo A\'s edits');
    assert.deepEqual(titles(s.tasksIn(INBOX).open), ['Vitamins (D)']);
    assert.equal(s.tasksIn(INBOX).open[0].dueDate, '2026-12-03');
    assert.equal(s.tasksIn(INBOX).completed.length, 2);
  }
});

test('a deleted next occurrence stays deleted', async () => {
  const { store } = await makeStore();
  const id = store.addTask({ title: 'Call Mum', dueDate: '2026-12-06', repeat: { every: 'week', weekdays: [0] } });
  const other = await TodoStore.open({ now: () => new Date(2026, 11, 7, 9).getTime() });
  other.replica.merge([...store.replica.all()]);
  store.setCompleted(id, true);
  store.deleteTask(derivedId(`repeat:${id}`));
  other.setCompleted(id, true);
  store.replica.merge([...other.replica.all()]);
  assert.deepEqual(store.tasksIn(INBOX).open, []);
});

test('provisional writes lose to every real write and only fill in what is missing', async () => {
  const { store } = await makeStore();
  const { replica } = store;
  replica.commit([{ id: 'r', type: 'task', fields: { title: 'real' } }]);
  replica.commit([{ id: 'r', type: 'task', provisional: true, fields: { title: 'provisional', note: 'filled in' } }]);
  assert.deepEqual(replica.get('r').f, { title: 'real', note: 'filled in' });
  assert.equal(replica.get('r').s.note, `000000000-000-${replica.clock.nodeId}`);
});
