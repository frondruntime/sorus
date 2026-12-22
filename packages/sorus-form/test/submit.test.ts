import { describe, expect, test } from "bun:test";
import { Box, Computed, Realm, Source } from "@frondruntime/sorus";
import type { ObservableRealm } from "@frondruntime/sorus/internal";
import { record, testRealm } from "@frondruntime/sorus/testing";
import { Cause, Data, Effect, Exit, Fiber } from "effect";
import { Form, FormSubmittingError } from "../src/index.ts";
import { later, Required, sleep } from "./helpers.ts";

const peek = Source.peek;

class Failed extends Data.TaggedError("Failed")<Record<never, never>> {}

class SignIn extends Form.Class({
  name: "sign-in",
  fields: {
    email: Form.field(Required, { initial: "a@b" }),
    slow: Form.field(
      later(10, "taken", () => false),
      { initial: "x" },
    ),
  },
}) {}

describe("submit(run)", () => {
  test("holds $isSubmitting from validation to the end of run, and answers what run answers", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const seen: Array<boolean> = [];
    const answer = await Effect.runPromise(
      form.submit((value) =>
        Effect.sync(() => {
          seen.push(peek(form.$isSubmitting), peek(form.fields.email.$isSubmitting));
          return value.email.length;
        }),
      ),
    );
    expect(answer).toBe(3);
    expect(seen).toEqual([true, true]);
    expect(peek(form.$isSubmitting)).toBe(false);
    expect(peek(form.$submitCount)).toBe(1);
    Realm.dispose(realm);
  });

  test("reset inside run writes the fields and keeps the hold", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const { email } = form.fields;
    email.change("c@d");
    const seen: Array<unknown> = [];
    await Effect.runPromise(
      form.submit(() =>
        Effect.sync(() => {
          form.reset();
          seen.push(peek(email.$value), peek(form.$isSubmitting));
        }),
      ),
    );
    expect(seen).toEqual(["a@b", true]);
    expect(peek(form.$isSubmitting)).toBe(false);
  });

  test("a second submit while one holds the form fails with FormSubmittingError, and the first goes on", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const first = Effect.runFork(form.submit(() => Effect.sleep(20).pipe(Effect.as("sent"))));
    await sleep(1);
    expect(peek(form.$isSubmitting)).toBe(true);
    expect(peek(form.$isBusy)).toBe(true);
    const seconds: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
      form.submit(),
      form.submit(() => Effect.succeed("again")),
    ];
    for (const second of seconds) {
      const exit = await Effect.runPromiseExit(second);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        expect(error).toBeInstanceOf(FormSubmittingError);
        expect((error as FormSubmittingError)._tag).toBe("FormSubmittingError");
      }
    }
    // The refused submits counted nothing.
    expect(peek(form.$submitCount)).toBe(1);
    expect(await Effect.runPromise(Fiber.join(first))).toBe("sent");
    expect(peek(form.$isSubmitting)).toBe(false);
    Realm.dispose(realm);
  });

  test("a submit refused during validation: the second click of F15 starts nothing", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    let runs = 0;
    const run = () => Effect.sync(() => runs++);
    const first = Effect.runFork(form.submit(run));
    await sleep(1);
    // Still validating the slow field: the form is already held.
    expect(peek(form.$isValidating)).toBe(true);
    expect(peek(form.$isSubmitting)).toBe(true);
    const exit = await Effect.runPromiseExit(form.submit(run));
    expect(Exit.isFailure(exit)).toBe(true);
    await Effect.runPromise(Fiber.join(first));
    expect(runs).toBe(1);
    Realm.dispose(realm);
  });

  test("a run that fails releases the form and fails the submit with its error", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const exit = await Effect.runPromiseExit(form.submit(() => Effect.fail(new Failed())));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(Failed);
    expect(peek(form.$isSubmitting)).toBe(false);
    Realm.dispose(realm);
  });

  test("invalid input fails with FormInvalidError, never runs, and releases the form", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    form.fields.email.change("");
    let ran = false;
    const exit = await Effect.runPromiseExit(form.submit(() => Effect.sync(() => (ran = true))));
    expect(Exit.isFailure(exit) && (Cause.squash(exit.cause) as { _tag: string })._tag).toBe(
      "FormInvalidError",
    );
    expect(ran).toBe(false);
    expect(peek(form.$isSubmitting)).toBe(false);
    Realm.dispose(realm);
  });

  test("interrupting the submit releases the form", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const fiber = Effect.runFork(form.submit(() => Effect.never));
    await sleep(15);
    expect(peek(form.$isSubmitting)).toBe(true);
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(peek(form.$isSubmitting)).toBe(false);
    Realm.dispose(realm);
  });

  test("$isSubmitting and $isBusy follow in a watch: one run per change", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    using recording = record(
      realm,
      (read) => [read(form.$isSubmitting), read(form.$isBusy)] as const,
    );
    await Effect.runPromise(form.submit(() => Effect.void));
    expect(recording.values).toContainEqual([true, true]);
    expect(recording.values.at(-1)).toEqual([false, false]);
    Realm.dispose(realm);
  });

  test("a submit started inside an update is held once the update ends", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    let effect: Effect.Effect<unknown, unknown> = Effect.void;
    Realm.update(realm, () => {
      form.fields.email.change("c@d");
      effect = form.submit((value) => Effect.succeed(value.email));
      return undefined;
    });
    expect(await Effect.runPromise(effect)).toBe("c@d");
    Realm.dispose(realm);
  });

  test("forms in two realms hold separately", async () => {
    const left = Realm.make();
    const right = Realm.make();
    const a = SignIn.make(left);
    const b = SignIn.make(right);
    const fiber = Effect.runFork(a.submit(() => Effect.never));
    await sleep(15);
    expect(peek(a.$isSubmitting)).toBe(true);
    expect(peek(b.$isSubmitting)).toBe(false);
    expect(await Effect.runPromise(b.submit(() => Effect.succeed(1)))).toBe(1);
    await Effect.runPromise(Fiber.interrupt(fiber));
    Realm.dispose(left);
    Realm.dispose(right);
  });

  test("a derivation over $isBusy follows it with another box", async () => {
    const realm = Realm.make();
    class Quick extends Form.Class({
      name: "quick",
      fields: {
        email: Form.field(Required, { initial: "a@b" }),
      },
    }) {}
    const form = Quick.make(realm);
    const $online = Box.make(realm, true);
    const $canSend = Computed.make(realm, (read) => read($online) && !read(form.$isBusy));
    expect(peek($canSend)).toBe(true);
    const fiber = Effect.runFork(form.submit(() => Effect.never));
    await sleep(1);
    expect(peek($canSend)).toBe(false);
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(peek($canSend)).toBe(true);
    Realm.dispose(realm);
  });
});

describe("Form.dispose", () => {
  test("interrupts a waiting validation and a submit's run, and is safe to call twice", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const validation = Effect.runPromiseExit(form.validate());
    const submit = Effect.runPromiseExit(form.submit(() => Effect.never));
    await sleep(1);
    expect(Form.status(form)).toBe("open");
    Form.dispose(form);
    Form.dispose(form);
    expect(Form.status(form)).toBe("disposed");
    for (const exit of [await validation, await submit]) {
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }
    expect(peek(form.$isSubmitting)).toBe(false);
    Realm.dispose(realm);
  });

  test("interrupts a run past validation", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    let interrupted = false;
    const submit = Effect.runPromiseExit(
      form.submit(() =>
        Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => (interrupted = true)))),
      ),
    );
    await sleep(20);
    expect(peek(form.$isSubmitting)).toBe(true);
    Form.dispose(form);
    const exit = await submit;
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    expect(interrupted).toBe(true);
    Realm.dispose(realm);
  });

  test("interrupts the effectful decodes it runs and starts none again", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const stop = Source.observe(form.$decoded);
    expect(peek(form.$isValidating)).toBe(true);
    Form.dispose(form);
    form.fields.slow.change("y");
    await sleep(30);
    // Nothing answered: the run was interrupted, and the new input started none.
    expect(peek(form.fields.slow.$decoded)).toBeUndefined();
    stop();
    Realm.dispose(realm);
  });

  test("later calls end interrupted; the state stays readable and writable", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    Form.dispose(form);
    for (const call of [() => form.submit(), () => form.validate(), () => form.reveal()]) {
      const exit = await Effect.runPromiseExit(call());
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }
    form.fields.email.change("e@f");
    expect(peek(form.fields.email.$value)).toBe("e@f");
    Realm.dispose(realm);
  });

  test("a disposed realm reads as a disposed form", () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    Realm.dispose(realm);
    expect(Form.status(form)).toBe("disposed");
    Form.dispose(form);
  });

  test("a form disposed under testRealm leaves nothing running once unobserved", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const stop = Source.observe(form.$decoded);
    Form.dispose(form);
    stop();
  });
});

describe("disposing the realm", () => {
  test("ends a submit whose run is past validation, interrupted", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const submit = Effect.runPromiseExit(form.submit(() => Effect.never));
    await sleep(20);
    expect(peek(form.$isSubmitting)).toBe(true);
    Realm.dispose(realm);
    const exit = await submit;
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    expect(Form.status(form)).toBe("disposed");
  });
});

test("a form registers nothing on its realm until a submit runs, and releases it after", async () => {
  const realm = Realm.make();
  const listeners = () => (realm as unknown as ObservableRealm).disposeListeners.size;
  const before = listeners();
  // StrictMode builds a form twice and keeps one: the other must hold nothing.
  SignIn.make(realm);
  const form = SignIn.make(realm);
  expect(listeners()).toBe(before);
  await Effect.runPromise(form.submit(() => Effect.void));
  expect(listeners()).toBe(before);
  Realm.dispose(realm);
});
