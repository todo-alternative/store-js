import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { file, makeDemo, makeDemoFile } from '../tools/make-demo.mjs';
import { TodoStore, SUGGESTION_GROUPS, INBOX } from '../src/todo.js';

process.env.TZ = 'UTC';
const HOUR = 3_600_000;

async function load(data) {
  let now = Date.parse(data.exportedAt);
  const store = await TodoStore.open({ now: () => now });
  store.importData(data);
  return { store, setNow: (ms) => { now = ms; } };
}

const allTasks = (store) => [INBOX, ...store.lists().map((l) => l.id)].flatMap((id) => {
  const { open, completed } = store.tasksIn(id);
  return [...open, ...completed];
});

test('demo-backup.json matches the code', async () => {
  assert.equal(await readFile(file, 'utf8'), await makeDemoFile(), 'Regenerate with: npm run demo (and refresh the copies in the apps)');
});

test('the demo tasks use every part of the model', async () => {
  const data = JSON.parse(await readFile(file, 'utf8'));
  const { store } = await load(data);
  const now = Date.parse(data.exportedAt);
  const tasks = allTasks(store);
  const some = (what, fn) => assert.ok(tasks.some(fn), `no task ${what}`);

  assert.ok(store.outline().some((o) => o.list), 'a list in no group');
  assert.ok(store.outline().some((o) => o.lists?.length > 1), 'a group of lists');
  some('with a note', (t) => t.note);
  some('that is important', (t) => t.important);
  some('with some steps done and some not', (t) => t.steps.some((s) => s.completed) && t.steps.some((s) => !s.completed));
  some('with a reminder to come', (t) => t.reminder > now);
  for (const every of ['day', 'week', 'month', 'year']) some(`repeating by the ${every}`, (t) => t.repeat?.every === every);
  some('repeating at a longer interval', (t) => t.repeat?.interval > 1);
  some('repeating on chosen weekdays', (t) => t.repeat?.weekdays?.length > 1);
  some('that repeats and was completed', (t) => t.repeat && t.completed);
  assert.ok(store.tasksIn('myday').open.length && store.tasksIn('myday').completed.length, 'My Day has open and completed tasks');
  assert.deepEqual(store.suggestions().map((s) => s.group), SUGGESTION_GROUPS);
  assert.deepEqual(new Set(data.records.filter((r) => r.f.deleted).map((r) => r.type)), new Set(['list', 'task']));
});

test('importing a later demo brings the tasks up to date without second copies', async () => {
  const first = await makeDemo({ now: Date.UTC(2026, 9, 14, 10) });
  const { store, setNow } = await load(first);
  const before = allTasks(store).length;
  const report = store.tasksIn('myday').open[0];

  setNow(Date.UTC(2026, 9, 14, 11));
  store.updateTask(report.id, { title: 'Changed' });
  store.deleteTask(store.tasksIn('myday').open[1].id);

  const later = Date.UTC(2026, 9, 20, 9);
  setNow(later + HOUR);
  assert.equal(store.tasksIn('myday').open.length, 0);
  store.importData(await makeDemo({ now: later }));
  assert.equal(allTasks(store).length, before);
  assert.equal(store.getTask(report.id).title, report.title);
  assert.equal(store.tasksIn('myday').open.length, 5);
});

test('a demo can be made at any time of any day', async () => {
  for (let i = 0; i < 400; i++) {
    const now = Date.UTC(2027, 0, 1) + i * 25 * HOUR;
    const data = await makeDemo({ now });
    const { store } = await load(data);
    assert.equal(store.tasksIn('myday').open.length, 5);
    for (const r of data.records) assert.ok(r.f.createdAt <= now && !(r.f.completedAt > now), `${r.f.title ?? r.f.name} is from the future`);
  }
});
