# store-js

The data layer for [todo-alternative](../overview): tasks, lists and steps,
stored locally in a form that independent devices can later merge.

Plain JavaScript (ES modules), no dependencies, no build step. Runs in browsers
and in Node.

```js
import { TodoStore, IndexedDBBackend, INBOX } from '@todo-alternative/store';

const store = await TodoStore.open({ backend: await IndexedDBBackend.open() });

const id = store.addTask({ title: 'Buy milk', myDay: true });
store.addStep(id, 'Check the fridge first');
store.setImportant(id, true);

store.tasksIn('myday');   // { open: [...], completed: [...] }
store.tasksIn(INBOX);     // the built-in Tasks list
store.counts();           // open tasks per view, for badges
store.subscribe(({ ids, origin }) => { /* redraw */ });
```

With no `backend`, data is kept in memory only, which is what the tests use.

## What is in it

| File | |
| --- | --- |
| `src/todo.js` | `TodoStore`: the task manager's model and its views (My Day, Important, Planned, lists, search), and backup export/import. Start here. |
| `src/replica.js` | `Replica`: holds records, stamps writes, merges records from elsewhere, notifies listeners. Knows nothing about tasks. |
| `src/record.js` | The record format and the merge rule. |
| `src/hlc.js` | The clock that stamps writes. |
| `src/order.js` | Keys for manual ordering. |
| `src/dates.js` | Calendar-date helpers. |
| `src/backends/` | Storage: `indexeddb.js` for browsers, `memory.js` for tests. `memory.js` documents the contract for writing another. |

Why the data is shaped this way is explained in the overview repository's
[data model](../overview/docs/data-model.md) notes.

## Tests

```sh
npm test    # Node's built-in test runner; nothing to install
```

The IndexedDB backend needs a browser, so it is exercised by the web app's
browser tests rather than here.

## Using it from another repository

There is no published package yet. The web app keeps a copy of `src/` (see its
`tools/vendor.mjs`), so after changing anything here, run `npm run vendor`
there.
