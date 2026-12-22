# Demo tasks

`demo-backup.json` is a backup file of made-up tasks, lists and groups that
uses every part of the data model. Any of the apps can import it. It is for
screenshots, and as an example of the
[backup format](../../overview/docs/formats.md).

> **Do not import it, or a file made as below, into an app that syncs with
> your real tasks.** An import is merged with what is there and sent to all
> your other devices, and there is no undo. Use a fresh browser profile, an
> emulator, or `todo-alt --dir` with an empty directory.

For trying an app by hand, make a file with dates around today instead:

```sh
node tools/make-demo.mjs --today demo-today.json
```

`demo-backup.json` itself is for one fixed moment, its `exportedAt`, in UTC.
On any other day its My Day is empty and its due dates have passed, unless
the app's clock is set to that moment, as the screenshot scripts do.

Importing a newer file over an older one puts the demo tasks back as they
were, with new dates, without adding second copies. Anything you added
stays, including the next occurrence of a repeating task you completed.

The tasks are written in `tools/make-demo.mjs`. After changing them, run
`npm run demo` (the tests fail if the file is out of date). Then refresh the
copies in the apps, and take their screenshots again:

| | Copy | Screenshots |
| --- | --- | --- |
| `web-app` | `npm run vendor` | `npm run screenshots` |
| `cli` | `npm run vendor` | `npm run screenshots` |
| `windows-app` | `npm run vendor` | `tools/make-screenshots.sh`, from WSL |
| `android-app` | `tools/update-vectors.sh` | `tools/make-screenshots.sh` |
| `ios-app` | `tools/update-vectors.sh` | `tools/make-screenshots.sh`, on a Mac |

Last, `tools/update-screenshots.sh` in `web-site` copies the new pictures there.

The screenshot scripts look for the group "Household", the lists "Home" and
"Garden", and the tasks "Fix the garden gate", "Water the greenhouse" and
"Write the quarterly report", with its reminder at 14:00, so keep those.
