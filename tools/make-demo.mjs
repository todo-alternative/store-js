// Made-up tasks, as a backup file that any of the apps can import: for trying
// an app by hand, and for taking screenshots. Between them they use every
// part of the model (test/demo.test.mjs says which).
//
//   node tools/make-demo.mjs                write demo/demo-backup.json
//   node tools/make-demo.mjs --check        exit 1 if it differs from the code
//   node tools/make-demo.mjs --today FILE   write FILE, with dates around today
//
// What a task list shows depends on the day: My Day holds only what was added
// today, and due dates pass. So demo-backup.json is for one fixed moment, its
// `exportedAt`, in UTC. To see it as intended, an app must have its clock set
// to that moment and its time zone to UTC, as the screenshot scripts do. For
// use on an ordinary day, make a file with --today.
//
// Ids are derived from the names below, and every field is stamped with the
// moment of export. So importing a newer file over an older one brings the
// demo tasks up to date, undoing changes made to them, and does not add
// second copies.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TodoStore, INBOX } from '../src/todo.js';
import { addDays, localDate, toJsDate } from '../src/dates.js';
import { formatStamp } from '../src/hlc.js';
import { weekday } from '../src/repeat.js';
import { sha256 } from '../src/sha256.js';

export const file = join(fileURLToPath(new URL('..', import.meta.url)), 'demo', 'demo-backup.json');

const FIXED_NOW = Date.UTC(2026, 9, 14, 10, 0); // a Wednesday
const NODE = 'demodata';

// The sidebar, in order: lists, and groups of them.
const OUTLINE = [
  'Groceries',
  { group: 'Household', lists: ['Home', 'Garden'] },
  { group: 'Office', lists: ['Work', 'Team'] },
  'Lisbon trip',
  'Books to read',
];

// The tasks of each list, in order. Days count from today: 0 is today, -1
// yesterday. A time is [day, 'HH:MM'].
//   added: the day it was created (-10 if not given)
//   due: a day; or { weekday: [..] }, the first of those weekdays from today on
//   remind, done: a time
//   steps: titles, those already done beginning with '+'
const TASKS = {
  [INBOX]: [
    { title: 'Call the dentist', important: true, added: -3, remind: [0, '15:30'] },
    { title: 'Renew passport', due: 21, added: -20, note: 'The old one has to be sent in with the form.\nPhotos: 35 × 45 mm.', steps: ['+Get photos taken', 'Fill in the form', 'Post it'] },
    { title: 'Take vitamins', due: 0, added: -30, repeat: { every: 'day' } },
    { title: 'Find a birthday present for Sam', due: 9, added: -2, remind: [7, '18:00'] },
    { title: 'Return the library books', added: -4 },
    { title: 'Pay the electricity bill', added: -8, done: [-1, '19:10'] },
    { title: 'Back up the family photos', added: -15, done: [-5, '20:45'] },
  ],
  Groceries: [
    { title: 'Olive oil', added: -1 },
    { title: 'Coffee beans', added: -1, important: true },
    { title: 'Lemons', added: -1 },
    { title: 'Tomatoes', added: -1 },
    { title: 'Crème fraîche', added: -1 },
    { title: 'Bread', added: -2, done: [0, '08:40'] },
    { title: 'Eggs', added: -2, done: [0, '08:40'] },
  ],
  Home: [
    { title: 'Fix the garden gate', due: -2, added: -12, note: 'The lower hinge. Screws are in the shed.' },
    { title: 'Book the chimney sweep', due: 1, added: -9 },
    { title: 'Put the bins out', due: { weekday: [4] }, added: -40, repeat: { every: 'week', weekdays: [4] }, remind: ['due', '20:00'] },
    { title: 'Change the water filter', due: 17, added: -70, repeat: { every: 'month', interval: 3 } },
    { title: 'Test the smoke alarms', due: 0, added: -35, repeat: { every: 'month' }, done: [0, '09:05'], steps: ['+Hall', '+Landing', '+Kitchen'] },
    { title: 'Renew the home insurance', due: 46, added: -60, repeat: { every: 'year' } },
  ],
  Garden: [
    { title: 'Water the greenhouse', due: 0, added: -25, repeat: { every: 'day', interval: 2 } },
    { title: 'Plant the tulip bulbs', added: -5, steps: ['+Buy bulbs', 'Clear the front bed', 'Plant them 15 cm deep'] },
    { title: 'Rake the leaves', added: -4 },
    { title: 'Order seed catalogue', added: -14 },
  ],
  Work: [
    {
      title: 'Write the quarterly report', important: true, due: 0, added: -6, remind: [0, '14:00'],
      note: 'Figures are in the shared folder.\nKeep it to two pages this time.',
      steps: ['+Collect the figures', '+Draft the summary', 'Update the charts', 'Send for review'],
    },
    { title: 'Reply to Priya about the offsite', added: -1 },
    { title: 'Send the weekly update', due: { weekday: [5] }, added: -50, repeat: { every: 'week', weekdays: [5] } },
    { title: 'Review the budget', due: 5, added: -11, repeat: { every: 'month' } },
    { title: 'Prepare slides for the customer visit, with the new pricing and the timeline we agreed in September', important: true, due: 6, added: -3 },
    { title: 'Submit expenses', added: -9, done: [-2, '16:20'] },
  ],
  Team: [
    { title: 'Check the support inbox', due: { weekday: [1, 2, 3, 4, 5] }, added: -28, repeat: { every: 'week', weekdays: [1, 2, 3, 4, 5] } },
    { title: 'Plan the team lunch', added: -7 },
    { title: 'One-to-one with Alex', due: 8, added: -21, repeat: { every: 'week', interval: 2 } },
  ],
  'Lisbon trip': [
    { title: 'Book the flights', important: true, due: 2, added: -5 },
    { title: 'Choose a hotel', due: 4, added: -5, note: 'Near Alfama, with a quiet room.', steps: ['+Ask Maria where they stayed', 'Compare three', 'Book'] },
    { title: 'Check the travel insurance', added: -5 },
    { title: 'Agree on dates', added: -12, done: [-5, '21:15'] },
  ],
  'Books to read': [
    { title: 'Middlemarch', added: -45 },
    { title: 'The Left Hand of Darkness', added: -33 },
    { title: 'A Room of One’s Own', added: -18, done: [-9, '22:30'] },
  ],
};

// In My Day today, as arranged there; and yesterday, left unfinished.
const MY_DAY = ['Write the quarterly report', 'Call the dentist', 'Reply to Priya about the offsite', 'Water the greenhouse', 'Rake the leaves', 'Test the smoke alarms'];
const MY_DAY_YESTERDAY = ['Return the library books'];

// Deleted things stay in a backup, marked as deleted.
const DELETED_LIST = 'Old list';
const DELETED_TASK = 'Something deleted';

// The backup, as it would be exported at `now`. Dates are in the time zone
// this runs in.
export async function makeDemo({ now }) {
  const today = localDate(now);
  let clock = now;
  // Set the clock for what is done next. Nothing happens later than now.
  const time = ([day, hhmm]) => toJsDate(addDays(today, day)).setHours(...hhmm.split(':').map(Number), 0, 0);
  const at = (when) => { clock = Math.min(time(when), now); };

  // New ids come from these random bytes: give them a name to come from.
  let name = null;
  const used = new Set();
  const naming = (next, create) => {
    if (used.has(next)) throw new Error(`Two things in the demo are called ${next}`);
    used.add(next);
    name = next;
    const id = create();
    name = null;
    return id;
  };
  const realCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: {
      getRandomValues(array) {
        array.set(sha256(`todo-alternative demo:${name}`).subarray(0, array.length));
        return array;
      },
    },
  });

  try {
    const store = await TodoStore.open({ now: () => clock });
    const lists = new Map([[INBOX, INBOX]]);
    const tasks = new Map();

    at([-90, '12:00']);
    const addList = (list, groupId = null) => lists.set(list, naming(`list:${list}`, () => store.createList(list, { groupId })));
    for (const item of OUTLINE) {
      if (typeof item === 'string') {
        addList(item);
        continue;
      }
      const groupId = naming(`group:${item.group}`, () => store.createGroup(item.group));
      for (const list of item.lists) addList(list, groupId);
    }

    const addTask = (listName, { title, added = -10, due = null, remind = null, repeat = null, note = '', important = false, steps = [] }, minute = 0) => {
      let dueDate = null;
      if (typeof due === 'number') dueDate = addDays(today, due);
      else if (due) for (dueDate = today; !due.weekday.includes(weekday(dueDate));) dueDate = addDays(dueDate, 1);
      let reminder = null;
      if (remind) reminder = remind[0] === 'due' ? toJsDate(dueDate).setHours(...remind[1].split(':').map(Number), 0, 0) : time(remind);
      at([added, `12:${String(minute).padStart(2, '0')}`]);
      const id = naming(`task:${title}`, () => store.addTask({ title, listId: lists.get(listName), important, dueDate, reminder, repeat, note }));
      for (const step of steps) {
        const stepId = naming(`step:${title}/${step.replace(/^\+/, '')}`, () => store.addStep(id, step.replace(/^\+/, '')));
        if (step.startsWith('+')) store.updateStep(stepId, { completed: true });
      }
      tasks.set(title, id);
      return id;
    };
    // A new task goes to the top of its list, and of My Day: last one first.
    for (const [listName, specs] of Object.entries(TASKS)) {
      [...specs].reverse().forEach((spec, i) => addTask(listName, spec, i));
    }

    const addToMyDay = (titles, when) => {
      at(when);
      for (const title of [...titles].reverse()) store.setMyDay(tasks.get(title), true);
    };
    addToMyDay(MY_DAY_YESTERDAY, [-1, '08:00']);
    addToMyDay(MY_DAY, [0, '08:00']);

    for (const spec of Object.values(TASKS).flat()) {
      if (!spec.done) continue;
      at(spec.done);
      store.setCompleted(tasks.get(spec.title), true);
    }

    at([-20, '12:00']);
    addList(DELETED_LIST);
    store.deleteList(lists.get(DELETED_LIST));
    store.deleteTask(addTask(INBOX, { title: DELETED_TASK }));

    clock = now;
    const data = store.exportData();
    const stamp = formatStamp(now, 0, NODE);
    for (const r of data.records) r.s = Object.fromEntries(Object.keys(r.f).map((field) => [field, stamp]));
    return data;
  } finally {
    Object.defineProperty(globalThis, 'crypto', realCrypto);
  }
}

// The contents of demo-backup.json. Changes this process to UTC.
export async function makeDemoFile() {
  process.env.TZ = 'UTC';
  return serialize(await makeDemo({ now: FIXED_NOW }));
}

const serialize = (value) => `${JSON.stringify(value, null, 2)}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [option, target, ...rest] = process.argv.slice(2);
  if (option === '--today' && target && !rest.length) {
    const data = await makeDemo({ now: Date.now() });
    await writeFile(target, serialize(data));
    console.log(`Wrote ${target}: ${data.records.length} records, for ${localDate(Date.now())}`);
  } else if (option === '--check' && !target) {
    if ((await readFile(file, 'utf8').catch(() => null)) !== await makeDemoFile()) {
      console.error('demo/demo-backup.json is out of date. Run node tools/make-demo.mjs');
      process.exit(1);
    }
  } else if (!option) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, await makeDemoFile());
  } else {
    console.error('Usage: node tools/make-demo.mjs [--check | --today FILE]');
    process.exit(2);
  }
}
