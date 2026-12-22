---
title: Views
description: Read when a list sorts or filters a collection, or a value follows a collection by group. Make a sorted, filtered order, the keys of each group, or a count and total per group, kept a row at a time.
---

## Example

A view is kept up to date a row at a time: a write to one of 10,000 rows
moves that row's key, and nothing sorts or sums the other 9,999.
`View.ordered` keeps keys sorted and filtered, `View.grouped` the keys of
each group, and `View.totals` a count and total per group.

<!-- region chat/views.ts#timeline -->

`compare` and `filter` are factories whose reads are tracked, and `range`
gives the keys at ranks for a list that scrolls. `View.totals` keeps the
unread messages, with arithmetic the caller gives.

<!-- region chat/views.ts#totals -->

## Rules

- Keep what `compare` and `filter` read to boxes that rarely change: a write to one `compare` reads sorts every row again, `O(n log n)`; one only `filter` reads filters again, `O(n)`; a row write is `O(log n)`.
- The comparator and predicate `compare` and `filter` return, `groupOf`, and `project` read no observable, answer the same for a row every time, and see rows replaced, never mutated: a changed answer throws `sorus/view-out-of-step` or drifts a total silently.
- A view lives as long as its collection, not as long as its realm: the collection holds the view's listener and the realm holds the view weakly, so a collection nothing references is collected with its views, disposed or not. A test realm is the exception: `testRealm` holds every view until `View.dispose`, so its report does not depend on garbage collection ([Testing](../guides/testing.md)).
- Call `View.dispose` when the owner of a view over an outliving collection ends, or create and dispose the view outside the model. A service collection or another model's collection keeps the view and its callbacks registered until `View.dispose` or `Realm.dispose`. This applies when a box value is replaced or a row is removed.
- Known limitation. Each `Model.restore` leaves one registration per such view made by a temporary decoded instance in its constructor or initializer. Discarding an instance from `Model.decode` has the same effect. Create those views outside restored models so the application can dispose them. Private and published views produce the same restore writes, so automatic disposal needs an explicit ownership API.
- `View.totals` needs exact arithmetic, because `add` and `subtract` must undo each other: floating-point amounts drift, so keep cents as integers or use bigints.
- `View.grouped` copies a group's keys when one joins or leaves: a group of 10,000 keys copies 50 million keys while it fills. It fits many small groups, such as orders per customer.
- Sort, group, and total by plain fields: a view sees rows replaced, never a write to a `Model.boxField` inside a row, so a sum over a box field is a `Computed.make`.

## Answers

| Call | Answers |
| --- | --- |
| `View.ordered($items, { compare, filter?, name? })` | A view of `$items`'s keys sorted by `compare(read)`'s comparator, kept by `filter(read)`'s predicate, or every key when it returns `undefined`. |
| `view.size`, `view.totalSize` | Computed values of the count of keys that pass the filter, and of every key. |
| `view.keys` | A computed value of every key that passes the filter, in order; it reruns on any change to that order. |
| `view.range(start, end)` | A computed value of the keys at ranks `start` up to, not including, `end`, clamped to `size`. |
| `View.grouped($items, { groupOf, name? })` | A view of `$items`'s keys by `groupOf(row, key)`, or out of every group for `undefined`. |
| `view.group(group)` | A computed value of the group's keys, in the order they joined; empty for a group with none. |
| `view.groups` | A computed value of the groups that hold a key. |
| `View.totals($items, { project, arithmetic, name? })` | A view of a count and total per group: `project(row, key)` gives `{ group, value }`, or `undefined` to leave the row out. `arithmetic` is `{ zero, add, subtract, equals? }`. |
| `view.group(group)` | A computed value of `{ count, total }` for the group. |
| `View.dispose(view)` | Stops the view. A second call does nothing. Calling or accessing `size`, `totalSize`, `keys`, `range`, `group`, or `groups` on the view afterward throws `sorus/view-disposed`. A computed value obtained from one of them before disposal does not throw and does not follow later row writes: `size`, `totalSize`, `keys`, and `range` read the last confirmed order, or, after a disposal inside an update or one at which a confirmed factory, comparator, or filter throws, the order and filter of the last row write: a comparator or filter changed since then, in that update or an earlier one, is not applied. |
| `View.status(view)` | `"open"`, or `"disposed"` after `View.dispose` or `Realm.dispose`. |

`name` names the view in errors and in `testRealm`, and its computed values
for `Source.inspect`, such as `<name>.size`.

## With Effect

`View.orderedScoped`, `View.groupedScoped`, and `View.totalsScoped` from
`sorus-effect` take the arguments of the plain calls and dispose the view
when the scope closes.

## See also

- [Collections](./collections.md): `Collection.onRowChange`, which every view listens with.
- [Stages](./stages.md): reading a view over staged rows.
- [Realms](./realms.md): `Realm.dispose`.
- [Error messages](../reference/errors.md): the view errors.
