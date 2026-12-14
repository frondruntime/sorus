import { expect, test } from "bun:test";
import { Effect, Schema, SchemaGetter } from "effect";
import { Realm } from "../../../sorus/src/index.ts";
import { Form } from "../../src/index.ts";

test("disposing a realm settles a submission waiting for validation", async () => {
  const realm = Realm.make();
  const waitingForValidation = Schema.String.pipe(
    Schema.decode({
      decode: SchemaGetter.checkEffect(() => Effect.never),
      encode: SchemaGetter.passthrough(),
    }),
  );
  class Example extends Form.Class({
    name: "example",
    fields: {
      value: Form.field(waitingForValidation, { initial: "value" }),
    },
  }) {}
  const form = Example.make(realm);
  const submission = Effect.runFork(form.submit());
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(Realm.untracked(realm, (read) => read(form.$isValidating))).toBe(true);
    expect(submission.pollUnsafe()).toBeUndefined();

    Realm.dispose(realm);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(submission.pollUnsafe()).toBeDefined();
  } finally {
    submission.interruptUnsafe();
    Realm.dispose(realm);
  }
});
