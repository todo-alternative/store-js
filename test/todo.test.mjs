import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TodoStore, INBOX, SUGGESTION_GROUPS, MemoryBackend, addDays, localDate, dueBucket, isDate } from '../src/index.js';

const DAY = 86_400_000;

// A store with a controllable clock that ticks 1 ms per reading.
async function makeStore(opts = {}) {
  const clock = { t: new Date(2026, 10, 29, 9, 0, 0).getTime() };
  const store = await TodoStore.open({ now: () => clock.t++, ...opts });
  return { store, clock };
}

const titles = (tasks) => tasks.map((t) => t.title);

test('new tasks go to the top of the Tasks list', async () => {
  const { store } = await makeStore();
  store.addTask({ title: 'first' });
  store.addTask({ title: '  second  ' });
  assert.equal(store.addTask({ title: '   ' }), null);
  assert.deepEqual(titles(store.tasksIn(INBOX).open), ['second', 'first']);
  assert.equal(store.counts()[INBOX], 2);
});

test('completing moves a task to the completed group, newest first', async () => {
  const { store } = await makeStore();
  const a = store.addTask({ title: 'a' });
  const b = store.addTask({ title: 'b' });
  store.addTask({ title: 'c' });
  store.setCompleted(a, true);
  store.setCompleted(b, true);
  let view = store.tasksIn(INBOX);
  assert.deepEqual(titles(view.open), ['c']);
  assert.deepEqual(titles(view.completed), ['b', 'a']);
  assert.equal(store.counts()[INBOX], 1);
  store.setCompleted(a, false);
  view = store.tasksIn(INBOX);
  assert.deepEqual(titles(view.open), ['c', 'a']);
  assert.equal(store.getTask(a).completedAt, null);
});

test('lists: create, rename, reorder, delete', async () => {
  const { store } = await makeStore();
  const work = store.createList('Work');
  const home = store.createList('Home');
  const misc = store.createList('');
  assert.deepEqual(store.lists().map((l) => l.name), ['Work', 'Home', 'Untitled list']);
  store.renameList(misc, 'Misc');
  store.renameList(home, '   ');
  store.moveList(misc, { before: work });
  store.moveList(work, { before: null });
  assert.deepEqual(store.lists().map((l) => l.name), ['Misc', 'Home', 'Work']);

  const t = store.addTask({ title: 'report', listId: work, important: true });
  store.addStep(t, 'outline');
  assert.equal(store.counts().important, 1);
  store.deleteList(work);
  assert.deepEqual(store.lists().map((l) => l.name), ['Misc', 'Home']);
  assert.equal(store.getTask(t), null, 'tasks of a deleted list are gone');
  assert.equal(store.counts().important, 0);
  assert.throws(() => store.addTask({ title: 'x', listId: work }), /No such list/);
  assert.equal(store.hasList(INBOX), true);
  assert.equal(store.getList(INBOX), null);
});

// The sidebar as text: 'One', 'House[Two,Three]'
const shown = (store) => store.outline().map((o) => (o.group ? `${o.group.name}[${o.lists.map((l) => l.name)}]` : o.list.name)).join(' ');

test('groups of lists', async () => {
  const { store } = await makeStore();
  const one = store.createList('One');
  const house = store.createGroup('House');
  const two = store.createList('Two');
  assert.equal(shown(store), 'One House[] Two');
  const three = store.createList('Three', { groupId: house });
  store.moveList(two, { groupId: house, before: three });
  assert.equal(shown(store), 'One House[Two,Three]');
  assert.deepEqual(store.lists().map((l) => l.name), ['One', 'Two', 'Three'], 'lists() is in the order shown');
  store.moveList(two);
  assert.equal(shown(store), 'One House[Three,Two]', 'it stays in its group unless told otherwise');
  store.moveGroup(house, { before: one });
  assert.equal(shown(store), 'House[Three,Two] One');
  const four = store.createList('Four');
  assert.equal(shown(store), 'House[Three,Two] One Four');
  store.moveList(four, { before: one });
  store.deleteList(three);
  assert.equal(shown(store), 'House[Two] Four One');

  const t = store.addTask({ title: 'x', listId: two });
  store.moveList(one, { groupId: house });
  store.deleteGroup(house);
  assert.equal(shown(store), 'Two One Four', 'its lists take its place');
  assert.ok(store.getTask(t), 'and keep their tasks');
  assert.throws(() => store.moveList(two, { groupId: house }), /No such group/);
  assert.throws(() => store.createList('x', { groupId: house }), /No such group/);
});

test('groups: a list put in a group that another device deletes is in no group, not lost', async () => {
  const { store: a } = await makeStore();
  const group = a.createGroup('House');
  const list = a.createList('Garden');
  const { store: b } = await makeStore();
  b.importData(a.exportData());
  a.deleteGroup(group);
  b.moveList(list, { groupId: group });
  a.importData(b.exportData());
  b.importData(a.exportData());
  assert.equal(shown(a), 'Garden');
  assert.equal(shown(b), 'Garden');
  a.moveList(list);
  assert.equal(a.getList(list).groupId, null);
});

test('moving a task between lists puts it at the top', async () => {
  const { store } = await makeStore();
  const work = store.createList('Work');
  store.addTask({ title: 'existing', listId: work });
  const t = store.addTask({ title: 'mover' });
  store.updateTask(t, { listId: work });
  assert.deepEqual(titles(store.tasksIn(work).open), ['mover', 'existing']);
  assert.deepEqual(store.tasksIn(INBOX).open, []);
});

test('manual reordering', async () => {
  const { store } = await makeStore();
  const ids = {};
  for (const name of ['d', 'c', 'b', 'a']) ids[name] = store.addTask({ title: name });
  const order = () => titles(store.tasksIn(INBOX).open).join('');
  assert.equal(order(), 'abcd');
  store.moveTask(ids.d, { before: ids.a });
  assert.equal(order(), 'dabc');
  store.moveTask(ids.d, { before: ids.c });
  assert.equal(order(), 'abdc');
  store.moveTask(ids.a, { before: null });
  assert.equal(order(), 'bdca');
  store.moveTask(ids.b, { before: ids.b });
  store.moveTask(ids.b, { before: ids.d });
  assert.equal(order(), 'bdca');
});

test('reordering between two items that share an order key renumbers', async () => {
  const { store } = await makeStore();
  const a = store.addTask({ title: 'a' });
  const b = store.addTask({ title: 'b' });
  const c = store.addTask({ title: 'c' });
  // As if two devices had each put a task at the same position.
  store.replica.commit([a, b].map((id) => ({ id, type: 'task', fields: { order: 'V' } })));
  const [first, second] = store.tasksIn(INBOX).open.filter((t) => t.id !== c);
  store.moveTask(c, { before: second.id });
  assert.deepEqual(store.tasksIn(INBOX).open.map((t) => t.id), [first.id, c, second.id]);
});

test('My Day empties itself the next day', async () => {
  const { store, clock } = await makeStore();
  const a = store.addTask({ title: 'today thing', myDay: true });
  const b = store.addTask({ title: 'other' });
  store.setMyDay(b, true);
  store.setCompleted(b, true);
  assert.deepEqual(titles(store.tasksIn('myday').open), ['today thing']);
  assert.deepEqual(titles(store.tasksIn('myday').completed), ['other']);
  assert.equal(store.getTask(a).myDay, true);
  store.setMyDay(a, false);
  assert.equal(store.counts().myday, 0);
  store.setMyDay(a, true);

  clock.t += DAY;
  assert.deepEqual(store.tasksIn('myday'), { open: [], completed: [] });
  assert.equal(store.getTask(a).myDay, false);
  assert.equal(store.tasksIn(INBOX).open.length, 1, 'the task itself is still in its list');
});

test('My Day is arranged by hand, separately from the lists', async () => {
  const { store, clock } = await makeStore();
  const list = store.createList('Work');
  const a = store.addTask({ title: 'a', listId: list });
  const b = store.addTask({ title: 'b', listId: list });
  const c = store.addTask({ title: 'c' });
  const myDay = () => titles(store.tasksIn('myday').open);

  // Each goes to the top as it is added, whenever it was created.
  for (const id of [b, c, a]) store.setMyDay(id, true);
  assert.deepEqual(myDay(), ['a', 'c', 'b']);
  store.addTask({ title: 'd', myDay: true });
  assert.deepEqual(myDay(), ['d', 'a', 'c', 'b']);

  store.moveInMyDay(b, { before: a });
  assert.deepEqual(myDay(), ['d', 'b', 'a', 'c']);
  store.moveInMyDay(store.tasksIn('myday').open[0].id, { before: null });
  assert.deepEqual(myDay(), ['b', 'a', 'c', 'd']);
  // The list is as it was, and moving within the list does not disturb My Day.
  assert.deepEqual(titles(store.tasksIn(list).open), ['b', 'a']);
  store.moveTask(a, { before: b });
  assert.deepEqual(titles(store.tasksIn(list).open), ['a', 'b']);
  assert.deepEqual(myDay(), ['b', 'a', 'c', 'd']);

  // Adding one that is already there does not move it; a task that left
  // and came back is at the top; one not in My Day cannot be moved in it.
  store.setMyDay(c, true);
  assert.deepEqual(myDay(), ['b', 'a', 'c', 'd']);
  store.setMyDay(c, false);
  store.moveInMyDay(c, { before: b });
  store.setMyDay(c, true);
  assert.deepEqual(myDay(), ['c', 'b', 'a', 'd']);

  // Completed tasks keep their place for when they are reopened.
  store.setCompleted(b, true);
  assert.deepEqual(myDay(), ['c', 'a', 'd']);
  store.setCompleted(b, false);
  assert.deepEqual(myDay(), ['c', 'b', 'a', 'd']);

  // Tomorrow's My Day starts afresh: yesterday's places mean nothing.
  clock.t += DAY;
  assert.deepEqual(myDay(), []);
  store.setMyDay(a, true);
  store.setMyDay(c, true);
  assert.deepEqual(myDay(), ['c', 'a']);
});

test('tasks put in My Day before it could be arranged come last, and get a place when anything is moved', async () => {
  const { store } = await makeStore();
  const today = store.today();
  const old = (id, createdAt) => ({ id, type: 'task', f: { listId: INBOX, title: id, myDay: today, order: 'V', createdAt }, s: { listId: '000000001-000-aaaaaaaa', title: '000000001-000-aaaaaaaa', myDay: '000000001-000-aaaaaaaa', order: '000000001-000-aaaaaaaa', createdAt: '000000001-000-aaaaaaaa' } });
  store.replica.merge([old('older', 1), old('newer', 2)]);
  const placed = store.addTask({ title: 'placed', myDay: true });
  const myDay = () => titles(store.tasksIn('myday').open);
  assert.deepEqual(myDay(), ['placed', 'newer', 'older']);
  store.moveInMyDay('older', { before: placed });
  assert.deepEqual(myDay(), ['older', 'placed', 'newer']);
  assert.ok(store.tasksIn('myday').open.every((t) => t.myDayOrder));
  store.moveInMyDay('newer', { before: placed });
  assert.deepEqual(myDay(), ['older', 'newer', 'placed']);
});

test('My Day suggestions: yesterday, due dates, then recently added', async () => {
  const { store, clock } = await makeStore();
  const groups = () => store.suggestions().map(({ group, tasks }) => [group, titles(tasks)]);
  const today = store.today();

  store.addTask({ title: 'old, no date' });
  clock.t += 10 * DAY;
  const day0 = store.today();
  store.addTask({ title: 'left in My Day', myDay: true });
  store.addTask({ title: 'left in My Day, due long ago', myDay: true, dueDate: today });
  const done = store.addTask({ title: 'finished in My Day', myDay: true });
  store.setCompleted(done, true);
  const removed = store.addTask({ title: 'taken out of My Day', myDay: true });
  store.setMyDay(removed, false);
  store.addTask({ title: 'due later', dueDate: addDays(day0, 5) });
  store.addTask({ title: 'due sooner', dueDate: addDays(day0, 3) });
  store.addTask({ title: 'due tomorrow', dueDate: addDays(day0, 2) });
  store.addTask({ title: 'due day 0', dueDate: day0 });
  store.addTask({ title: 'new' });

  clock.t += DAY;
  const day1 = store.today();
  store.addTask({ title: 'already in My Day', myDay: true, dueDate: day1 });
  assert.deepEqual(groups(), [
    ['yesterday', ['left in My Day, due long ago', 'left in My Day']],
    ['overdue', ['due day 0']],
    ['upcoming', ['due tomorrow', 'due sooner', 'due later']],
    ['recent', ['new', 'taken out of My Day']],
  ]);

  const due = store.tasksIn(INBOX).open.find((t) => t.title === 'due tomorrow');
  store.updateTask(due.id, { dueDate: day1 });
  assert.deepEqual(groups()[2], ['today', ['due tomorrow']]);

  // Adding a suggestion to My Day takes it out of the suggestions.
  const left = store.suggestions()[0].tasks[0];
  store.setMyDay(left.id, true);
  assert.deepEqual(groups()[0], ['yesterday', ['left in My Day']]);

  // Over a week on, yesterday's My Day was empty and nothing is recent.
  clock.t += 8 * DAY;
  assert.deepEqual(groups().map(([g]) => g), ['overdue']);
  assert.deepEqual(SUGGESTION_GROUPS, ['yesterday', 'overdue', 'today', 'upcoming', 'recent']);
});

test('Important and Planned show open tasks only', async () => {
  const { store } = await makeStore();
  const today = store.today();
  const later = store.addTask({ title: 'later', dueDate: addDays(today, 10) });
  store.addTask({ title: 'overdue', dueDate: addDays(today, -2), important: true });
  store.addTask({ title: 'today', dueDate: today });
  const done = store.addTask({ title: 'done', dueDate: today, important: true });
  store.addTask({ title: 'no date' });
  store.setCompleted(done, true);
  assert.deepEqual(titles(store.tasksIn('planned').open), ['overdue', 'today', 'later']);
  assert.deepEqual(titles(store.tasksIn('important').open), ['overdue']);
  assert.deepEqual(store.tasksIn('planned').completed, []);
  store.updateTask(later, { dueDate: null });
  assert.equal(store.counts().planned, 2);
  assert.throws(() => store.updateTask(later, { dueDate: '2026-02-30' }), TypeError);
});

test('reminders: set, moved, cleared, and only acted on while the task is open', async () => {
  const { store, clock } = await makeStore();
  const at = clock.t + 3_600_000;
  const a = store.addTask({ title: 'a', reminder: at });
  const b = store.addTask({ title: 'b' });
  const c = store.addTask({ title: 'c' });
  assert.deepEqual([store.getTask(a).reminder, store.getTask(b).reminder], [at, null]);
  assert.equal(store.replica.get(b).f.reminder, null, 'written from the start, so that the field has a stamp');

  store.setReminder(b, at - 1000);
  store.setReminder(c, at - 1000);
  assert.deepEqual(titles(store.reminders()), ['c', 'b', 'a'], 'soonest first, then newest');

  // Completing leaves the reminder as it is: it only stops counting.
  store.setCompleted(b, true);
  assert.deepEqual(titles(store.reminders()), ['c', 'a']);
  assert.equal(store.getTask(b).reminder, at - 1000);
  store.setCompleted(b, false);
  assert.deepEqual(titles(store.reminders()), ['c', 'b', 'a'], 'reopened, it counts again');

  // Nothing happens to it when its time passes.
  clock.t = at + DAY;
  assert.deepEqual(titles(store.reminders()), ['c', 'b', 'a']);
  assert.equal(store.getTask(a).reminder, at);

  // Snoozing is setting it again.
  store.setReminder(a, clock.t + 600_000);
  assert.equal(store.reminders().at(-1).id, a);
  store.setReminder(c, null);
  store.deleteTask(b);
  assert.deepEqual(titles(store.reminders()), ['a']);

  const stamp = store.replica.get(a).s.reminder;
  store.setReminder(a, store.getTask(a).reminder);
  assert.equal(store.replica.get(a).s.reminder, stamp, 'setting it to what it is writes nothing');
  assert.doesNotThrow(() => store.setReminder('no such task', at));
  assert.throws(() => store.setReminder(a, '2026-12-01T15:00'), TypeError);
  assert.throws(() => store.setReminder(a, NaN), TypeError);
  assert.throws(() => store.addTask({ title: 'x', reminder: Infinity }), TypeError);

  // A value from elsewhere that is not a time reads as none.
  const { s } = store.replica.get(a);
  store.replica.merge([{ id: a, type: 'task', f: { reminder: 'soon' }, s: { reminder: s.reminder.replace(/^./, 'z') } }]);
  assert.equal(store.getTask(a).reminder, null);
  assert.deepEqual(store.reminders(), []);
});

test('steps', async () => {
  const { store } = await makeStore();
  const t = store.addTask({ title: 'trip' });
  const s1 = store.addStep(t, 'book flights');
  const s2 = store.addStep(t, 'pack');
  const s3 = store.addStep(t, 'passport');
  assert.equal(store.addStep(t, ' '), null);
  store.updateStep(s1, { completed: true });
  store.updateStep(s2, { title: 'pack bags' });
  store.moveStep(s3, { before: s1 });
  store.deleteStep(s2);
  assert.deepEqual(store.getTask(t).steps.map((s) => [s.title, s.completed]), [['passport', false], ['book flights', true]]);
  store.deleteTask(t);
  assert.equal(store.getTask(t), null);
  store.updateStep(s1, { title: 'ignored' }); // no error
});

test('editing a task', async () => {
  const { store } = await makeStore();
  const t = store.addTask({ title: 'draft' });
  store.updateTask(t, { title: ' final ', note: 'line 1\nline 2' });
  store.updateTask(t, { title: '' });
  store.setImportant(t, true);
  const task = store.getTask(t);
  assert.equal(task.title, 'final');
  assert.equal(task.note, 'line 1\nline 2');
  assert.equal(task.important, true);
  store.updateTask('missing', { title: 'x' }); // no error
});

test('search covers titles, notes and steps', async () => {
  const { store } = await makeStore();
  const a = store.addTask({ title: 'Buy Milk' });
  const b = store.addTask({ title: 'Errands', note: 'milk and eggs' });
  const c = store.addTask({ title: 'Shopping' });
  store.addStep(c, 'oat MILK');
  store.addTask({ title: 'Unrelated' });
  store.setCompleted(b, true);
  const found = store.search(' milk ');
  assert.deepEqual(found.open.map((t) => t.id), [c, a]);
  assert.deepEqual(found.completed.map((t) => t.id), [b]);
  assert.deepEqual(store.search(''), { open: [], completed: [] });
});

test('defaults for a task added from each view', async () => {
  const { store } = await makeStore();
  const work = store.createList('Work');
  assert.deepEqual(store.defaultsFor('myday'), { listId: INBOX, myDay: true });
  assert.deepEqual(store.defaultsFor('important'), { listId: INBOX, important: true });
  assert.deepEqual(store.defaultsFor('planned'), { listId: INBOX, dueDate: store.today() });
  assert.deepEqual(store.defaultsFor(work), { listId: work });
  assert.deepEqual(store.defaultsFor('gone'), { listId: INBOX });
});

test('subscribers are told of changes, and views are fresh by then', async () => {
  const { store } = await makeStore();
  const seen = [];
  store.subscribe(() => seen.push(store.tasksIn(INBOX).open.length));
  store.addTask({ title: 'a' });
  store.addTask({ title: 'b' });
  assert.deepEqual(seen, [1, 2]);
});

test('data survives closing and reopening', async () => {
  const backend = new MemoryBackend();
  const { store } = await makeStore({ backend });
  const list = store.createList('Kept');
  const t = store.addTask({ title: 'kept task', listId: list });
  store.addStep(t, 'kept step');
  store.deleteTask(store.addTask({ title: 'deleted task' }));
  await store.close();
  const again = await TodoStore.open({ backend });
  assert.deepEqual(again.lists().map((l) => l.name), ['Kept']);
  assert.deepEqual(again.getTask(t).steps.map((s) => s.title), ['kept step']);
  assert.deepEqual(again.tasksIn(INBOX).open, []);
});

test('export and import merge two devices without losing either side', async () => {
  const phone = (await makeStore()).store;
  const laptop = (await makeStore()).store;
  const shared = phone.addTask({ title: 'shared' });
  laptop.importData(JSON.parse(JSON.stringify(phone.exportData())));

  phone.updateTask(shared, { note: 'note from phone' });
  phone.addTask({ title: 'phone only' });
  laptop.setImportant(shared, true);
  laptop.deleteTask(laptop.addTask({ title: 'made and deleted on laptop' }));
  const groceries = laptop.createList('Groceries');
  laptop.addTask({ title: 'laptop only', listId: groceries });

  const fromPhone = JSON.parse(JSON.stringify(phone.exportData()));
  const fromLaptop = JSON.parse(JSON.stringify(laptop.exportData()));
  assert.ok(phone.importData(fromLaptop) > 0);
  laptop.importData(fromPhone);
  assert.equal(laptop.importData(fromPhone), 0, 'importing the same file again changes nothing');

  for (const store of [phone, laptop]) {
    const task = store.getTask(shared);
    assert.equal(task.note, 'note from phone');
    assert.equal(task.important, true);
    assert.deepEqual(titles(store.tasksIn(INBOX).open).sort(), ['phone only', 'shared']);
    assert.deepEqual(titles(store.tasksIn(store.lists()[0].id).open), ['laptop only']);
  }
  assert.throws(() => phone.importData({ records: [] }), /Not a todo-alternative export/);
  assert.throws(() => phone.importData({ ...fromPhone, records: [{ id: 1 }] }), /invalid records/);
});

test('date helpers', () => {
  assert.equal(localDate(new Date(2026, 0, 31, 23, 59).getTime()), '2026-01-31');
  assert.equal(addDays('2026-01-31', 1), '2026-02-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
  assert.equal(addDays('2026-12-31', 7), '2027-01-07');
  assert.equal(dueBucket('2026-01-01', '2026-01-02'), 'overdue');
  assert.equal(dueBucket('2026-01-02', '2026-01-02'), 'today');
  assert.equal(dueBucket('2026-01-03', '2026-01-02'), 'tomorrow');
  assert.equal(dueBucket('2026-01-04', '2026-01-02'), 'later');
  assert.ok(isDate('2028-02-29'));
  assert.ok(!isDate('2026-02-29') && !isDate('2026-1-1') && !isDate(20260101));
});
