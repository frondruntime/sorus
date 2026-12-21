---
title: Classes
description: Read when modeling domain data. Declare a Model.Schema with box fields, derive values on it, write from its methods, decode it from the wire, and hand it the caller's own values, in a decode or an Effect program.
---

The Effect pages are for applications that already use Effect: see
[Schema-checked boxes](./boxes.md).

## Example

A model is a `Model.Schema`: a `Schema.Class` whose instances hold a realm
that its wire form never carries. A `$` field is a `Model.boxField` or a
[`Model.collectionField`](./collections.md), and its wire key drops the `$`;
any other field is plain, `readonly` data. A message's text is a box field
because an edit writes it. The sample decodes, makes, encodes, and restores a
`Message`.

<!-- region chat/classes.ts#class -->

A `Model.context` field holds the service of an Effect tag, such as a
formatter, and is never on the wire.

<!-- region chat/classes.ts#context -->

## Rules

- Build an instance with `Model.decode` from wire data or `Message.make` from
  values in hand: both put its boxes in the given realm, which field
  initializers read as `this.realm`.
- A plain field is never written after decode: it is no box, so no `read`
  tracks it and a write reruns no reader. A value that changes is a `$` field.
- Derive a value with `Computed.make(this.realm, ...)` in a `$` property of
  the class body; a getter, or a method that takes `read`, is not cached.
- A replaced row's computed values need no disposal: nothing registers them,
  so a row nothing references is collected with them.
- A [view](../state/views.md) a model makes over its own collection needs no
  disposal when the model is discarded, the temporary instance
  `Model.restore` decodes included. A test realm is the exception: it keeps
  that view, and its dispose throws ([Testing](../guides/testing.md)).
- Create views over outliving collections outside a restored model. Every
  `Model.restore` adds a registration for each such view its temporary
  instances make, and the collection keeps it until `View.dispose` or
  `Realm.dispose`. See [Views](../state/views.md).
- A context field's tag is a requirement of the decode: pass a `Context`
  holding it to `Model.decode`, or provide it in the Effect program.
- Encoding gives the wire fields alone and reads each `$` field as `read`
  does, so in a computed value it tracks and the value recomputes on a field
  write.

## Answers

| Call | Answers |
| --- | --- |
| `Model.Schema<Self>(identifier)(fields)` | A class whose `$` fields are boxes or collections, checked by its schema. It seals `extend`, `mapFields`, `makeOption`, and `makeEffect`. |
| `Model.boxField(schema)` | A box field of `schema`. |
| `Model.decode(realm, schema, context?)(input)` | The decoded value, or throws `DecodeError` whose `cause` is the `Schema.SchemaError`. |
| `Model.context(tag)` | A field holding the service of `tag`, never on the wire. |
| `Message.make({ ...values, realm })` | An instance from values in hand, each `$` field's value under its wire key, checked even under `{ disableChecks: true }`. |
| `Model.restore(realm, schema, context?)(held, input)` | Decodes `input` and restores it into `held` in place. Throws `DecodeError` as `Model.decode` does, and `sorus/restore-plain-field` when a plain field differs. |

## With Effect

`Schema.decodeUnknownEffect(Message)` decodes in a program, with `RealmService`
and each context tag as requirements: see [Programs](./programs.md).

## See also

- [Schema-checked boxes](./boxes.md): what a `$` field checks on a write.
- [Collection fields](./collections.md): rows by key, as a `$` field.
- [Snapshots](../state/snapshots.md): `read.snapshot` of a model, unencoded.
- [Error messages](../reference/errors.md): every message a model throws.
- [Hooks](../react/hooks.md): reading a model in a component.
