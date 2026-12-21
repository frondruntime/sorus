---
title: Testing
description: Read when writing tests. Make a test realm per test, record what a select changes to, check what a collection still holds, hold every stop in using, and test programs on TestClock.
---

## Example

A test makes its own realm with `testRealm` from `@frondruntime/sorus/testing`.
`ChatUnderTest` is the chat's model with a connection, `$canSend`, and the
messages; the first test records `$canSend` across updates.

<!-- region chat/testing.test.ts#realm -->

A collection that dropped a row keeps nothing for its key, and `retainedKeys`
checks it where a count of rows cannot.

<!-- region chat/testing.test.ts#retained -->

## Rules

- One realm per test, made with `using realm = testRealm()`. A realm made at
  module level carries state from one test into the next.
- Read with `Realm.untracked`, write with `Realm.update` or a model method that
  calls it. The testing entry adds no reader or writer, so a test runs the
  same calls as application code.
- Hold every stop in `using`, the realm first: `record` for a watch, `held` for
  the rest. `using` disposes in reverse order, and a stop function called at
  the end is skipped when an assertion fails.
- Stop every watch, autorun, `Source.observe`, `Collection.onRowChange`
  listener, view, and `Realm.onUpdate` listener, and apply or drop every stage.
  The realm's dispose throws one `sorus/test-realm-not-at-rest` naming each one left.
- A test realm holds open views strongly so its report does not depend on garbage collection. Dispose each remaining view with `View.dispose`. `Model.restore` stops the views of the decoded root and rows merged in place, and rollback of the enclosing update stops every view made for the restore. Adopted instances and removed or replaced held rows retain their views after a successful restore.
- Check a collection with `retainedKeys`, never its private fields: they change
  without notice.

## Answers

| Call | Answers |
| --- | --- |
| `testRealm(options?)` | A realm that is disposed with its `using` scope. Used after its dispose, it throws `sorus/realm-disposed`. |
| `record(realm, select, options?)` | `values`, each value `select` changed to, oldest first, rerun once per update; and `stop`, which `using` also runs. |
| `held(stop)` | A `Disposable` that runs `stop` when its `using` scope ends. |
| `retainedKeys($items)` | A copy of the set of keys `$items` keeps a row, a box, or a computed value for. Throws for a value Sorus did not make. |

## With Effect

`Model.decode(realm, Model)(json)` decodes into the test's realm, and a
program takes it as `Program.watchScoped(realm, ...)` does; close every
program's scope before the dispose. A program that sleeps runs on `TestClock`
from `effect/testing`, and the test waits on a `Deferred` or on
`Program.changes`, never on `TestClock.adjust`.

## See also

- [Stages](../state/stages.md): a stage left open in a test realm.
- [Reacting](../state/reacting.md): when a watch reruns.
- [Programs](../effect/programs.md): `Program.*` and `Source.observeScoped`.
- [Error messages](../reference/errors.md): `sorus/test-realm-not-at-rest`.
