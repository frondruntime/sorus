import { expect, test } from "bun:test";
import { Cause, Effect, Exit, Schema, SchemaGetter } from "effect";
import { Realm } from "../../sorus/src/index.ts";
import { Form } from "../src/index.ts";

const never = Schema.String.pipe(
  Schema.decode({
    decode: SchemaGetter.checkEffect(() => Effect.never),
    encode: SchemaGetter.passthrough(),
  }),
);

class Waiting extends Form.Class({
  name: "waiting",
  fields: {
    value: Form.field(never, { initial: "value" }),
  },
}) {}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("L5-3: validate waiting for a validation settles interrupted when the realm is disposed", async () => {
  const realm = Realm.make();
  const form = Waiting.make(realm);
  const validation = Effect.runPromiseExit(form.validate());
  await tick();
  Realm.dispose(realm);
  const exit = await validation;
  expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
});

test("L5-3: validating a form whose realm is already disposed settles at once", async () => {
  const realm = Realm.make();
  const form = Waiting.make(realm);
  Realm.dispose(realm);
  for (const call of [() => form.submit(), () => form.validate(), () => form.reveal()]) {
    const exit = await Effect.runPromiseExit(call());
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
  }
});

test("L5-3: a validation that finishes leaves no dispose listener behind", async () => {
  const realm = Realm.make();
  class Quick extends Form.Class({
    name: "quick",
    fields: {
      value: Form.field(Schema.String, { initial: "value" }),
    },
  }) {}
  const form = Quick.make(realm);
  try {
    expect(await Effect.runPromise(form.submit())).toEqual({ value: "value" });
    await Effect.runPromise(form.validate());
  } finally {
    Realm.dispose(realm);
  }
});

test("L5-5: a change in a removed item leaves the rejection of its former list, and a live item still clears it", () => {
  const realm = Realm.make();
  try {
    class Example extends Form.Class({
      name: "example",
      fields: {
        items: Form.list(Form.field(Schema.String)),
      },
    }) {}
    const form = Example.make(realm);
    const list = form.fields.items;
    const removedKey = list.add("a");
    list.add("b");
    const removed = Realm.untracked(realm, (read) => read(list.$items)[0]?.part);
    const live = Realm.untracked(realm, (read) => read(list.$items)[1]?.part);
    if (removed === undefined || live === undefined) throw new Error("the test requires two items");
    list.remove(removedKey);
    form.reject("Needs attention");
    const issues = () => Realm.untracked(realm, (read) => read(form.$issues));
    removed.change("x");
    expect(issues()).toEqual([{ path: [], code: "Needs attention", params: {} }]);
    live.change("y");
    expect(issues()).toEqual([]);
  } finally {
    Realm.dispose(realm);
  }
});
