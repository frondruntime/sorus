---
title: Recipes
description: Read when asking how to load server data, change it, give a model a service, or wrap a third-party client, or when checking a habit from another state library against what Sorus does instead.
---

Each recipe is the shortest code that answers a common question, with the
mistakes it avoids next to it.

## Load server data

A request library owns when to ask, retry, and refetch; Sorus holds the
answer. A value a screen loads while it is shown is `Computed.fromPromise`
([Async state](./async-state.md)). A list a refetch replaces goes through
`write.replaceAll` on a collection made with `equals`, or
`Collection.reconcile`, so an unchanged row keeps its object and reruns
no reader ([Live data](./live-data.md)). Data checked against a schema decodes into a model with `Model.decode`, and a refetch
restores into the held model with `Model.restore`
([Classes](../effect/classes.md)).

| Pitfall | Instead |
| --- | --- |
| A plain field for a value the server changes | `Model.boxField` or `Model.collectionField`. `Model.restore` throws `sorus/restore-plain-field` when a plain field differs. |
| A loading flag and an error field beside the value | One status union the request writes once ([Async state](./async-state.md)). |
| Replacing the whole list on each refetch | `write.replaceAll` on a collection with `equals`, or `Collection.reconcile`: unchanged rows keep their objects. |
| Awaiting inside `Realm.update` | Await outside, then one `Realm.update` per step. |

## Change server data

Send the change, then write the server's answer. A request that fails has
written nothing to the realm, so there is nothing to undo; one that timed out
may still have changed the server, so refetch and restore to learn what it kept.

<!-- region chat/recipes.ts#change -->

To show the change before the server answers, write it in a visible stage,
which a failure takes off ([Stages](../state/stages.md)).

| Pitfall | Instead |
| --- | --- |
| Writing the guess, then writing the old value back on failure | A visible stage: `Stage.drop` takes the guess off, and a write made meanwhile by someone else stays. |
| Writing the guess as the final value | Restore the server's answer: it holds what the server kept, such as a trimmed text. |
| Two edits of one item in flight at once | Answers restore in arrival order, so an older answer can land last: allow one save at a time per item, or have the server refuse a stale revision. |

## Give a model a service

A value the model needs but the server does not send, such as a formatter
or a client, is a context field: the caller provides it, and it never goes
on the wire.

<!-- region chat/recipes.ts#service -->

| Pitfall | Instead |
| --- | --- |
| A service that captures a setting the user can change | Methods that take `read` and read the setting from a box. A model keeps its first service for life, and `Model.restore` does not write it ([Classes](../effect/classes.md)). |
| A module-level singleton the model imports | `Model.context(Service)`, provided at decode, so a test provides another. A service that reads a box takes it from the caller, since a box belongs to one realm. |

## Wrap a third-party client

A client that pushes values, such as a price feed or a presence channel,
subscribes while something reads the value and stops when the last reader
leaves.

<!-- region chat/recipes.ts#sdk -->

| Pitfall | Instead |
| --- | --- |
| A client made at module level | Pass it in, so a test hands in a fake one and no import opens a connection. |
| Subscribing at startup and never stopping | `Source.onObserved` with the client's stop call as the cleanup ([Lifecycles](../state/lifecycles.md)). |
| One `Realm.update` for each field of one event | One update per event, so a reader sees all of it or none of it. |
| The client object kept in a box | The values in boxes; the client stays in the closure. |

## Write this instead

| Habit | In Sorus |
| --- | --- |
| A `useEffect` that fetches into `useState` | `Computed.fromPromise`, read with `useValue` ([Async state](./async-state.md)). |
| A copy of shared state in component state | A box in the realm, read with `useValue` ([Hooks](../react/hooks.md)). |
| A store class with mutable fields | A model with `$` box fields ([Classes](../effect/classes.md)). |
| A cache invalidated after a write | Restore the server's answer into the held model. |
| Writing a guess and undoing it by hand | A visible stage ([Stages](../state/stages.md)). |
| An SDK client created on import | A client passed in and subscribed with `Source.onObserved`. |
| A formatter captured once | A context field whose methods take `read`. |
| Several writes for one event | One `Realm.update`. |

Coming from MobX, [Coming from MobX](../start/mobx.md) maps each call.

## See also

- [Async state](./async-state.md): a value loaded from a promise.
- [Live data](./live-data.md): a socket, a refetch, and an aborted request.
- [Stages](../state/stages.md): optimistic writes.
- [Classes](../effect/classes.md): models, context fields, and restore.
