import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TodoStore, INBOX, importMsTodo, summarizeMsTodoDump, listMsTodoAccounts, isMsTodoDump, htmlToText, MSTODO_DUMP_SNIPPET } from '../src/index.js';

// A made-up dump in the shape the To Do web app stores.
const EXCHANGE_EMPTY = '<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8">\r\n<meta name="Generator" content="Microsoft Exchange Server">\r\n<!-- converted from text -->\r\n<style><!-- .EmailQuote { margin-left: 1pt; } --></style></head>\r\n<body>\r\n<font size="2"><span style="font-size:11pt;"><div class="PlainText">&nbsp;</div></span></font>\r\n</body>\r\n</html>';
const exchangeNote = (lines) => EXCHANGE_EMPTY.replace('&nbsp;', lines.join('<br>\r\n'));
const utc = (date_time) => ({ date_time, time_zone: 'UTC' });
const noReminder = { reminder_type: 'None', snooze_time: 0, is_snoozed: false };
let n = 0;
const task = (over) => {
  n++;
  const id = `AQMkTASK${String(n).padStart(4, '0')}`;
  return {
    id, local_id: id, remote_id: id, list_id: 'inbox', title: `Task ${n}`, note: '', importance: 0, completed: false, status: 'NotStarted',
    created_at: utc('2026-03-01T10:00:00.000'), last_modified_at: utc('2026-03-01T10:00:00.000'), position: 1000 + n, reminder: noReminder, ...over,
  };
};
const done = (dayStr, over) => task({ completed: true, status: 'Completed', completed_at: utc(`${dayStr}T00:00:00.0000000`), ...over });

function makeDump() {
  n = 0;
  const top = task({ title: 'Top of Tasks', position: 9000, importance: 100, due_date: utc('2026-12-24'), committed_day: { date_time: '2026-11-29', time_zone: 'America/Denver' } });
  const middle = task({ title: '  Middle  ', position: 5000, note: exchangeNote(['First line', 'Second &amp; last']) });
  const bottom = task({ title: 'Bottom', position: 100, note: EXCHANGE_EMPTY, committed_day: { date_time: '2026-11-20', time_zone: 'America/Denver' } });
  const repeating = task({
    title: 'Pay rent', list_id: 'LIST-HOME', position: 50,
    recurrence: { days_of_week: [], interval: 1, start_date: utc('2026-12-01T00:00:00.0000000'), type: 'AbsoluteMonthly' },
    reminder: { reminder_type: 'TimeBased', snooze_time: 0, is_snoozed: false, reminder_date: utc('2026-12-01T15:00:00.0000000') },
  });
  const withSteps = task({
    title: 'Trip', list_id: 'LIST-HOME', position: 60,
    reminder: { reminder_type: 'TimeBased', snooze_time: 0, is_snoozed: false, reminder_date: utc('2026-11-20T08:30:00.0000000') },
  });
  const elsewhere = task({ title: 'Buy stamps', list_id: 'LIST-HOME', position: 40, reminder: { reminder_type: 'LocationBased', snooze_time: 0, is_snoozed: false } });
  return {
    SuiteUxMePhotoCache: { PhotoUrlEntries: [] },
    todo_abc123: {
      lists: [
        { id: 'LIST-HOME', remote_id: 'LIST-HOME', title: 'Home', position: 200 },
        { id: 'inbox', remote_id: 'AQMkINBOX', title: 'Tasks', position: 900, is_default_folder: true },
        { id: 'LIST-WORK', remote_id: 'LIST-WORK', title: 'Work', position: 800 },
      ],
      tasks: [
        bottom, top, middle, repeating, withSteps, elsewhere,
        done('2026-11-28', { title: 'Done lately' }),
        done('2026-11-01', { title: 'Done this month', list_id: 'LIST-WORK' }),
        done('2023-05-05', { title: 'Done long ago' }),
        task({ title: '   ' }),
        task({ title: 'Orphan', list_id: 'NO-SUCH-LIST' }),
      ],
      steps: [
        { id: 'l-2', remote_id: 'step-2', task_id: withSteps.id, title: 'Second', completed: true, position: 20, created_at: utc('2026-03-02T10:00:00.000') },
        { id: 'l-1', remote_id: 'step-1', task_id: withSteps.id, title: 'First', completed: false, position: 10, created_at: utc('2026-03-02T09:00:00.000') },
        { id: 'l-3', remote_id: 'step-3', task_id: 'NO-SUCH-TASK', title: 'Lost', completed: false, position: 30, created_at: utc('2026-03-02T09:00:00.000') },
      ],
      linkedEntities: [{ id: 'l-9' }],
    },
  };
}

const open = async () => TodoStore.open({ now: () => new Date(2026, 10, 29, 9).getTime() });
const titles = (tasks) => tasks.map((t) => t.title);

test('notes written by Exchange become plain text', () => {
  assert.equal(htmlToText(EXCHANGE_EMPTY), '');
  assert.equal(htmlToText(exchangeNote(['First line', 'Second &amp; last'])), 'First line\nSecond & last');
  assert.equal(htmlToText('<div>one</div><div>two<br>three</div><p>a &lt;b&gt; &#233;&#x41; &nbsp;z</p>'), 'one\ntwo\nthree\na <b> éA z');
  assert.equal(htmlToText('plain &amp; simple'), 'plain & simple');
  assert.equal(htmlToText('<script>alert(1)</script><b>bold</b>'), 'bold');
  assert.equal(htmlToText(''), '');
  assert.equal(htmlToText(null), '');
});

test('a dump is recognised and summarised', () => {
  const dump = makeDump();
  assert.ok(isMsTodoDump(dump));
  assert.ok(!isMsTodoDump({ format: 'todo-alternative-export', records: [] }));
  assert.ok(!isMsTodoDump(null) && !isMsTodoDump({ todo_x: { lists: 'no' } }));
  assert.deepEqual(summarizeMsTodoDump(dump), { lists: 3, open: 8, completed: 3, oldestCompleted: '2023-05-05', newestCompleted: '2026-11-28' });
  assert.throws(() => summarizeMsTodoDump({}), /not a Microsoft To Do export/);
});

test('everything comes across, in order', async () => {
  const store = await open();
  const result = await importMsTodo(store, makeDump());
  assert.deepEqual(result, {
    groups: { added: 0, existing: 0 },
    lists: { added: 2, existing: 0 },
    tasks: { added: 9, existing: 0 },
    steps: { added: 2, existing: 0 },
    reminders: 1,
    repeating: 1,
    skippedOldCompleted: 0,
    keptForLater: { repeating: 0, reminders: 1 },
    notImported: { attachments: 1 },
  });

  assert.deepEqual(store.lists().map((l) => l.name), ['Work', 'Home'], 'lists in the order To Do showed them; its default list is our Tasks');
  const inbox = store.tasksIn(INBOX);
  assert.deepEqual(titles(inbox.open), ['Top of Tasks', 'Middle', 'Bottom']);
  assert.deepEqual(titles(inbox.completed), ['Done lately', 'Done long ago']);

  const [top, middle, bottom] = inbox.open;
  assert.deepEqual([top.important, top.dueDate, top.myDay], [true, '2026-12-24', true]);
  assert.equal(top.createdAt, Date.UTC(2026, 2, 1, 10));
  assert.equal(middle.note, 'First line\nSecond & last');
  assert.deepEqual([bottom.note, bottom.myDay], ['', false], 'in My Day only if it was added today');
  assert.deepEqual(titles(store.tasksIn('myday').open), ['Top of Tasks']);
  assert.deepEqual(titles(store.tasksIn('planned').open), ['Pay rent', 'Top of Tasks'], 'a repeating task with no due date is due when its rule starts');

  const completed = inbox.completed[0];
  assert.equal(new Date(completed.completedAt).toDateString(), new Date(2026, 10, 28).toDateString(), 'completed on that day, in local time');

  const home = store.lists().find((l) => l.name === 'Home');
  const [trip, rent, stamps] = store.tasksIn(home.id).open;
  assert.equal(rent.reminder, Date.UTC(2026, 11, 1, 15), 'a reminder still to come is the task\'s reminder: a time in UTC');
  assert.equal(trip.reminder, null, 'one whose time has passed is not');
  assert.equal(stamps.reminder, null, 'nor one that is not at a time');
  assert.deepEqual(titles(store.reminders()), ['Pay rent']);
  assert.equal(store.replica.get(trip.id).f.imported.reminder.reminder_type, 'TimeBased', 'but it is kept as it was');
  assert.equal(store.replica.get(stamps.id).f.imported.reminder.reminder_type, 'LocationBased');
  assert.deepEqual(trip.steps.map((s) => [s.title, s.completed]), [['First', false], ['Second', true]]);
  const record = store.replica.get(rent.id);
  assert.equal(record.f.imported.from, 'microsoft-todo');
  assert.equal(record.f.imported.recurrence.type, 'AbsoluteMonthly', 'the rule is kept as it was, too');
  assert.deepEqual([rent.dueDate, rent.repeat], ['2026-12-01', { every: 'month', interval: 1, monthDay: 1 }]);
  assert.equal(record.f.imported.reminder.reminder_type, 'TimeBased');
  assert.equal(store.replica.get(store.tasksIn(INBOX).open[0].id).f.imported, undefined);
});

test('old completed tasks can be left behind', async () => {
  const store = await open();
  const result = await importMsTodo(store, makeDump(), { completedSince: '2026-11-01' });
  assert.equal(result.skippedOldCompleted, 1);
  assert.equal(result.tasks.added, 8);
  assert.deepEqual(titles(store.tasksIn(INBOX).completed), ['Done lately']);
  assert.equal(store.tasksIn(INBOX).open.length, 3, 'open tasks always come, however old');
  await assert.rejects(importMsTodo(store, makeDump(), { completedSince: 'last week' }), TypeError);
});

test('importing again adds nothing and undoes nothing', async () => {
  const store = await open();
  await importMsTodo(store, makeDump(), { completedSince: '2026-11-01' });
  const [top, middle] = store.tasksIn(INBOX).open;
  store.setCompleted(top.id, true);
  store.updateTask(middle.id, { title: 'Renamed here' });
  store.deleteTask(store.tasksIn(INBOX).open.at(-1).id);
  store.deleteList(store.lists()[0].id);
  const before = JSON.stringify([...store.replica.all()]);

  const again = await importMsTodo(store, makeDump(), { completedSince: '2026-11-01' });
  assert.deepEqual([again.lists, again.tasks, again.steps], [{ added: 0, existing: 2 }, { added: 0, existing: 8 }, { added: 0, existing: 2 }]);
  assert.deepEqual(again.keptForLater, { repeating: 0, reminders: 0 });
  assert.equal(again.reminders, 0);
  assert.equal(JSON.stringify([...store.replica.all()]), before);

  // A later export with more in it adds just the new things.
  const later = makeDump();
  later.todo_abc123.tasks.push(task({ title: 'Added in To Do since', position: 9500 }));
  const more = await importMsTodo(store, later);
  assert.deepEqual(more.tasks, { added: 2, existing: 8 }, 'the new task, and the old completed one now that all history is wanted');
  assert.deepEqual(titles(store.tasksIn(INBOX).open), ['Added in To Do since', 'Renamed here']);
});

test('two devices importing the same export end up with one copy', async () => {
  const a = await open();
  const b = await open();
  await importMsTodo(a, makeDump());
  await importMsTodo(b, makeDump());
  b.importData(JSON.parse(JSON.stringify(a.exportData())));
  assert.equal(b.tasksIn(INBOX).open.length, 3);
  assert.equal(b.lists().length, 2);
  assert.equal([...b.replica.all()].length, [...a.replica.all()].length);
});

test('it joins what is already here', async () => {
  const store = await open();
  const mine = store.createList('Already mine');
  store.addTask({ title: 'Local task' });
  await importMsTodo(store, makeDump());
  assert.deepEqual(store.lists().map((l) => l.name), ['Already mine', 'Work', 'Home']);
  assert.ok(titles(store.tasksIn(INBOX).open).includes('Local task'));
  assert.equal(store.getList(mine).name, 'Already mine');
});

test('the console snippet is valid JavaScript and only reads', () => {
  assert.doesNotThrow(() => new Function(MSTODO_DUMP_SNIPPET));
  assert.ok(!/fetch|XMLHttpRequest|readwrite|\.put\(|\.delete\(|\.clear\(/.test(MSTODO_DUMP_SNIPPET));
});

test('repeat rules of the kinds To Do offers are taken; others are kept for later', async () => {
  n = 0;
  const rule = (type, over = {}) => ({ type, interval: 1, days_of_week: [], start_date: utc('2026-11-02T00:00:00.0000000'), ...over });
  const due = utc('2026-11-30T00:00:00.0000000');
  const tasks = [
    task({ title: 'daily', due_date: due, recurrence: rule('Daily') }),
    task({ title: 'weekdays', due_date: due, recurrence: rule('Weekly', { days_of_week: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] }) }),
    task({ title: 'every 2 weeks', due_date: due, recurrence: rule('Weekly', { interval: 2, days_of_week: ['monday'] }) }),
    task({ title: 'every 3 months', due_date: utc('2026-01-31T00:00:00.0000000'), recurrence: rule('AbsoluteMonthly', { interval: 3 }) }),
    task({ title: 'yearly', due_date: due, recurrence: rule('AbsoluteYearly', { interval: 0 }) }),
    task({ title: 'no due date', recurrence: rule('Daily') }),
    task({ title: 'second Tuesday', due_date: due, recurrence: rule('RelativeMonthly', { days_of_week: ['Tuesday'] }) }),
    task({ title: 'odd day', due_date: due, recurrence: rule('Weekly', { days_of_week: ['Funday'] }) }),
    done('2026-11-28', { title: 'done', due_date: due, recurrence: rule('Daily') }),
  ];
  const dump = { todo_x: { lists: [{ id: 'inbox', title: 'Tasks', is_default_folder: true }], tasks } };
  const store = await open();
  const result = await importMsTodo(store, dump);
  assert.equal(result.repeating, 6);
  assert.equal(result.keptForLater.repeating, 2);
  const byTitle = Object.fromEntries([...store.tasksIn(INBOX).open, ...store.tasksIn(INBOX).completed].map((t) => [t.title, t]));
  assert.deepEqual(byTitle.daily.repeat, { every: 'day', interval: 1 });
  assert.deepEqual(byTitle.weekdays.repeat, { every: 'week', interval: 1, weekdays: [1, 2, 3, 4, 5] });
  assert.deepEqual(byTitle['every 2 weeks'].repeat, { every: 'week', interval: 2, weekdays: [1] });
  assert.deepEqual(byTitle['every 3 months'].repeat, { every: 'month', interval: 3, monthDay: 31 });
  assert.deepEqual(byTitle.yearly.repeat, { every: 'year', interval: 1, monthDay: 30 });
  assert.deepEqual([byTitle['no due date'].dueDate, byTitle['no due date'].repeat], ['2026-11-02', { every: 'day', interval: 1 }]);
  assert.equal(byTitle['second Tuesday'].repeat, null);
  assert.equal(byTitle['second Tuesday'].dueDate, '2026-11-30');
  assert.equal(byTitle['odd day'].repeat, null);
  assert.equal(byTitle.done.repeat, null, 'To Do has made its next occurrence already');
  assert.equal(store.replica.get(byTitle['second Tuesday'].id).f.imported.recurrence.type, 'RelativeMonthly');
});

// Shaped as To Do has it: the group's position is among those of the lists.
function makeGroupedDump() {
  n = 0;
  const list = (title, position, over = {}) => ({ id: `l-${title}`, remote_id: `R-${title}`, title, position, remote_parent_group_id: null, ...over });
  return {
    todo_groups: {
      lists: [
        { id: 'inbox', remote_id: 'R-inbox', title: 'Tasks', position: 0, is_default_folder: true },
        list('B', 400, { parent_group_id: 'l-g1', remote_parent_group_id: 'R-g1' }),
        list('A', 300, { remote_parent_group_id: 'R-g1' }),
        list('C', 100),
        list('D', 350),
        list('Lost', 50, { parent_group_id: 'l-unknown', remote_parent_group_id: 'R-unknown' }),
      ],
      listGroups: [
        { id: 'l-g1', local_id: 'l-g1', remote_id: 'R-g1', title: 'Group X', position: 200, isCollapsed: false },
        { id: 'l-g2', local_id: 'l-g2', remote_id: 'R-g2', title: 'Empty', position: 250 },
      ],
      tasks: [task({ title: 'in A', list_id: 'l-A' })],
    },
  };
}
const shown = (store) => store.outline().map((o) => (o.group ? `${o.group.name}[${o.lists.map((l) => l.name)}]` : o.list.name)).join(' ');

test('groups come across, with their lists, in order', async () => {
  const store = await open();
  const result = await importMsTodo(store, makeGroupedDump());
  assert.deepEqual([result.groups, result.lists], [{ added: 2, existing: 0 }, { added: 5, existing: 0 }]);
  assert.equal(shown(store), 'D Empty[] Group X[B,A] C Lost', 'a list whose group is not in the file is in none');
  assert.deepEqual(titles(store.tasksIn(store.lists().find((l) => l.name === 'A').id).open), ['in A']);

  // Again, after changes here: nothing is undone.
  const groupX = store.outline().find((o) => o.group?.name === 'Group X');
  store.renameGroup(groupX.group.id, 'Mine');
  store.moveList(groupX.lists[0].id, { groupId: null });
  const before = JSON.stringify([...store.replica.all()]);
  assert.deepEqual((await importMsTodo(store, makeGroupedDump())).groups, { added: 0, existing: 2 });
  assert.equal(JSON.stringify([...store.replica.all()]), before);

  // A list added to the group in To Do since goes after those here.
  const later = makeGroupedDump();
  later.todo_groups.lists.push({ id: 'l-E', remote_id: 'R-E', title: 'E', position: 500, parent_group_id: 'l-g1' });
  await importMsTodo(store, later);
  assert.equal(shown(store), 'D Empty[] Mine[A,E] C Lost B');

  // And if the group has been deleted here, it goes in none.
  store.deleteGroup(groupX.group.id);
  later.todo_groups.lists.push({ id: 'l-F', remote_id: 'R-F', title: 'F', position: 600, parent_group_id: 'l-g1' });
  await importMsTodo(store, later);
  assert.equal(store.lists().find((l) => l.name === 'F').groupId, null);
});

test('lists imported before groups were are left where they are, without making an empty group', async () => {
  const store = await open();
  const old = makeGroupedDump();
  delete old.todo_groups.listGroups;
  await importMsTodo(store, old);
  assert.equal(shown(store), 'B D A C Lost');
  const result = await importMsTodo(store, makeGroupedDump());
  assert.equal(shown(store), 'B D A C Lost Empty[]');
  assert.deepEqual(result.groups, { added: 1, existing: 0 });
});

test('a file with two accounts: the one changed last is the default, and either can be chosen', async () => {
  const dump = { ...makeDump(), ...makeGroupedDump() };
  dump.todo_groups.tasks[0].last_modified_at = utc('2026-11-28T12:00:00.000');
  const found = listMsTodoAccounts(dump);
  assert.deepEqual(found.map((a) => [a.id, a.lists, a.open, a.lastChanged]), [
    ['todo_groups', 6, 1, Date.UTC(2026, 10, 28, 12)],
    ['todo_abc123', 3, 8, Date.UTC(2026, 2, 1, 10)],
  ]);
  assert.equal(summarizeMsTodoDump(dump).lists, 6);
  assert.equal(summarizeMsTodoDump(dump, { account: 'todo_abc123' }).lists, 3);
  const store = await open();
  await importMsTodo(store, dump, { account: 'todo_abc123' });
  assert.equal(shown(store), 'Work Home');
  await assert.rejects(importMsTodo(store, dump, { account: 'todo_nobody' }), /No such account/);
  assert.deepEqual(listMsTodoAccounts(null), []);
});
