import { describe, expect, test } from "bun:test";
import { Realm, Source } from "@frondruntime/sorus";
import { record, testRealm } from "@frondruntime/sorus/testing";
import { Cause, Data, Effect, Exit, Fiber } from "effect";
import { Form, FormInvalidError, FormRejectedError, type SubmitOutcome } from "../src/index.ts";
import { later, Required, sleep } from "./helpers.ts";

const peek = Source.peek;

class Offline extends Data.TaggedError("Offline")<Record<never, never>> {}

class SignIn extends Form.Class({
  name: "sign-in",
  fields: {
    email: Form.field(Required, { initial: "a@b" }),
    password: Form.field(Required, { initial: "x" }),
    address: Form.group({
      fields: {
        city: Form.field(Required, { initial: "Oslo" }),
      },
    }),
    tags: Form.list(Form.field(Required), { initial: ["one"] }),
  },
}) {}

const failureOf = (exit: Exit.Exit<unknown, unknown>): unknown =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;

describe("$submitOutcome: one end per row", () => {
  test("starts undefined", () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    expect(peek(form.$submitOutcome)).toBeUndefined();
  });

  test("a run that succeeds records Success with its value", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    expect(await Effect.runPromise(form.submit((value) => Effect.succeed(value.email)))).toBe(
      "a@b",
    );
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Success", value: "a@b" });
  });

  test("validation that finds issues records Invalid and fails with FormInvalidError", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    form.fields.email.change("");
    let ran = false;
    const exit = await Effect.runPromiseExit(form.submit(() => Effect.sync(() => (ran = true))));
    expect(failureOf(exit)).toBeInstanceOf(FormInvalidError);
    expect(ran).toBe(false);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Invalid" });
  });

  test("a run that fails records Failure with the error, and the caller gets the error", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const exit = await Effect.runPromiseExit(form.submit(() => Effect.fail(new Offline())));
    expect(failureOf(exit)).toBeInstanceOf(Offline);
    const outcome = peek(form.$submitOutcome);
    expect(outcome?._tag).toBe("Failure");
    expect(outcome?._tag === "Failure" && outcome.error).toBeInstanceOf(Offline);
  });

  test("a run that dies records Defect with the defect", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const bug = new Error("bug");
    const exit = await Effect.runPromiseExit(form.submit(() => Effect.die(bug)));
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Defect", defect: bug });
  });

  test("a typed failure beside a defect records Failure", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    await Effect.runPromiseExit(
      form.submit(() =>
        Effect.failCause(Cause.combine(Cause.fail(new Offline()), Cause.die("also"))),
      ),
    );
    expect(peek(form.$submitOutcome)?._tag).toBe("Failure");
  });

  test("an interrupted run records Interrupted", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const fiber = Effect.runFork(form.submit(() => Effect.never));
    await sleep(5);
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Interrupted" });
  });

  test("Form.dispose during the run records Interrupted", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const submit = Effect.runPromiseExit(form.submit(() => Effect.never));
    await sleep(5);
    Form.dispose(form);
    const exit = await submit;
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Interrupted" });
  });

  test("disposing the realm during the run writes nothing and throws nothing", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const submit = Effect.runPromiseExit(form.submit(() => Effect.never));
    await sleep(5);
    Realm.dispose(realm);
    const exit = await submit;
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    expect(peek(form.$submitOutcome)).toBeUndefined();
  });

  test("a submit refused while another holds the form leaves the outcome alone", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    await Effect.runPromise(form.submit(() => Effect.succeed(1)));
    const first = peek(form.$submitOutcome);
    const fiber = Effect.runFork(form.submit(() => Effect.never));
    await sleep(5);
    await Effect.runPromiseExit(form.submit(() => Effect.succeed(2)));
    expect(peek(form.$submitOutcome)).toBeUndefined();
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(first).toEqual({ _tag: "Success", value: 1 });
  });
});

describe("a reject inside run", () => {
  test("on the form ends the submit Rejected and fails with FormRejectedError", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const exit = await Effect.runPromiseExit(
      form.submit(() =>
        Effect.sync(() => form.reject("credentials", { reset: ["password"], focus: "password" })),
      ),
    );
    const error = failureOf(exit);
    expect(error).toBeInstanceOf(FormRejectedError);
    expect((error as FormRejectedError).issues.map((issue) => issue.code)).toContain("credentials");
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
  });

  test("on a nested field and on a list item ends it Rejected too", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    await Effect.runPromiseExit(
      form.submit(() => Effect.sync(() => form.fields.address.fields.city.reject("unserved"))),
    );
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
    form.change({ address: { city: "Bergen" } });
    await Effect.runPromiseExit(
      form.submit(() =>
        Effect.sync(() => form.reject([{ path: ["tags", 0], code: "taken", params: {} }])),
      ),
    );
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
  });

  test("with no issue still ends it Rejected: the call counts", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    for (const reject of [() => form.reject([]), () => form.fields.email.reject([])]) {
      const exit = await Effect.runPromiseExit(form.submit(() => Effect.sync(reject)));
      expect(failureOf(exit)).toBeInstanceOf(FormRejectedError);
      expect((failureOf(exit) as FormRejectedError).issues).toEqual([]);
      expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
    }
  });

  test("then another typed error ends it Failure, and the issue stays", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const offline = new Offline();
    const exit = await Effect.runPromiseExit(
      form.submit(() =>
        Effect.sync(() => form.reject("credentials")).pipe(Effect.andThen(Effect.fail(offline))),
      ),
    );
    expect(failureOf(exit)).toBe(offline);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Failure", error: offline });
    expect(peek(form.$issues).map((issue) => issue.code)).toEqual(["credentials"]);
  });

  test("then the run's own FormInvalidError or FormRejectedError ends it Rejected", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    for (const own of [new FormInvalidError([]), new FormRejectedError([])]) {
      const exit = await Effect.runPromiseExit(
        form.submit(() =>
          Effect.sync(() => form.reject("credentials")).pipe(Effect.andThen(Effect.fail(own))),
        ),
      );
      const error = failureOf(exit);
      expect(error).toBeInstanceOf(FormRejectedError);
      expect((error as FormRejectedError).issues.map((issue) => issue.code)).toEqual([
        "credentials",
      ]);
      expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
      form.change({ email: "c@d" });
    }
  });

  test("then another copy's FormInvalidError ends it Rejected too: the match is by brand", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    // A FormInvalidError from a second copy of sorus-form: its own class, the same brand and tag.
    const foreign = Object.assign(new Error("sorus-form: the form has 0 issues: "), {
      "~sorus/Error": true,
      _tag: "FormInvalidError",
      issues: [],
    });
    const exit = await Effect.runPromiseExit(
      form.submit(() =>
        Effect.sync(() => form.reject("credentials")).pipe(Effect.andThen(Effect.fail(foreign))),
      ),
    );
    expect(failureOf(exit)).toBeInstanceOf(FormRejectedError);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
  });

  test("a rejection still standing ends the next submit Invalid, and clearIssues lets it run", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    await Effect.runPromiseExit(
      form.submit(() => Effect.sync(() => form.fields.email.reject("taken"))),
    );
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
    let runs = 0;
    const again = () =>
      Effect.sync(() => {
        runs += 1;
        return "sent";
      });
    const blocked = await Effect.runPromiseExit(form.submit(again));
    expect(failureOf(blocked)).toBeInstanceOf(FormInvalidError);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Invalid" });
    expect(runs).toBe(0);
    form.clearIssues();
    expect(await Effect.runPromise(form.submit(again))).toBe("sent");
    expect(runs).toBe(1);
  });

  test("a run's own error leaves no issue, so the same input submits again", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    let calls = 0;
    const send = () =>
      Effect.suspend(() => (++calls === 1 ? Effect.fail(new Offline()) : Effect.succeed("sent")));
    await Effect.runPromiseExit(form.submit(send));
    expect(peek(form.$submitOutcome)?._tag).toBe("Failure");
    expect(await Effect.runPromise(form.submit(send))).toBe("sent");
  });

  test("a cause whose first failure is the run's own error ends Failure with it", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const offline = new Offline();
    const exit = await Effect.runPromiseExit(
      form.submit(() =>
        Effect.sync(() => form.reject([])).pipe(
          Effect.andThen(
            Effect.failCause(
              Cause.combine(Cause.fail(offline), Cause.fail(new FormInvalidError([]))),
            ),
          ),
        ),
      ),
    );
    expect(failureOf(exit)).toBe(offline);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Failure", error: offline });
  });

  test("never called, a run's own FormRejectedError ends it Failure", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const refused = new FormRejectedError([]);
    const exit = await Effect.runPromiseExit(form.submit(() => Effect.fail(refused)));
    expect(failureOf(exit)).toBe(refused);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Failure", error: refused });
  });

  test("the caller catches it by its tag, apart from validation's", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const answer = await Effect.runPromise(
      form
        .submit(() => Effect.sync(() => form.reject("credentials")))
        .pipe(
          Effect.catchTag("FormInvalidError", () => Effect.succeed("invalid")),
          Effect.catchTag("FormRejectedError", (error) => Effect.succeed(error.issues[0]?.code)),
        ),
    );
    expect(answer).toBe("credentials");
  });

  test("never called, a run's own FormInvalidError ends it Failure", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const refused = new FormInvalidError([]);
    const exit = await Effect.runPromiseExit(form.submit(() => Effect.fail(refused)));
    expect(failureOf(exit)).toBe(refused);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Failure", error: refused });
  });

  test("after the hold, outside the run, is not the submit's: it ended Failure", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    await Effect.runPromiseExit(
      form
        .submit(() => Effect.fail(new Offline()))
        .pipe(Effect.tapError(() => Effect.sync(() => form.reject("offline")))),
    );
    expect(peek(form.$submitOutcome)?._tag).toBe("Failure");
  });
});

describe("what clears it", () => {
  test("submit() clears it and records nothing", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    await Effect.runPromiseExit(form.submit(() => Effect.fail(new Offline())));
    expect(peek(form.$submitOutcome)?._tag).toBe("Failure");
    await Effect.runPromise(form.submit());
    expect(peek(form.$submitOutcome)).toBeUndefined();
    form.fields.email.change("");
    await Effect.runPromiseExit(form.submit());
    expect(peek(form.$submitOutcome)).toBeUndefined();
  });

  test("reset() clears it; reset with keepDirty and a change keep it", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    await Effect.runPromise(form.submit(() => Effect.succeed("saved")));
    form.fields.email.change("c@d");
    expect(peek(form.$submitOutcome)?._tag).toBe("Success");
    form.reset({ email: "c@d" }, { keepDirty: true });
    expect(peek(form.$submitOutcome)?._tag).toBe("Success");
    form.reset();
    expect(peek(form.$submitOutcome)).toBeUndefined();
  });

  test("a reset inside run does not clear the outcome the run's end writes", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    await Effect.runPromise(
      form.submit((value) => Effect.sync(() => form.reset(value)).pipe(Effect.as("ok"))),
    );
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Success", value: "ok" });
  });
});

describe("a reject from outside run", () => {
  test("from a watch of the hold's start is not counted: with no issue, Success", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    let calls = 0;
    const stop = Realm.watch(
      realm,
      (read) => read(form.$isSubmitting),
      (active) => {
        if (!active) return;
        calls += 1;
        form.reject([]);
      },
    );
    expect(await Effect.runPromise(form.submit(() => Effect.succeed(42)))).toBe(42);
    expect(calls).toBe(1);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Success", value: 42 });
    stop();
  });

  test("from a watch of the hold's start, with an issue: validation ends it Invalid", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const stop = Realm.watch(
      realm,
      (read) => read(form.$isSubmitting),
      (active) => {
        if (active) form.reject("credentials");
      },
    );
    let ran = false;
    const exit = await Effect.runPromiseExit(form.submit(() => Effect.sync(() => (ran = true))));
    expect(failureOf(exit)).toBeInstanceOf(FormInvalidError);
    expect(ran).toBe(false);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Invalid" });
    stop();
  });

  test("from a watch that an outer update defers, with no issue: it counts", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const stop = Realm.watch(
      realm,
      (read) => read(form.$isSubmitting),
      (active) => {
        if (active) form.reject([]);
      },
    );
    let submit: Promise<Exit.Exit<unknown, unknown>> | undefined;
    Realm.update(realm, () => {
      // The run outlasts the update: a submit that ends inside it shows no watcher its hold.
      submit = Effect.runPromiseExit(form.submit(() => Effect.sleep(5)));
      return undefined;
    });
    expect(failureOf(await (submit as NonNullable<typeof submit>))).toBeInstanceOf(
      FormRejectedError,
    );
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
    stop();
  });

  test("from a scheduled watch of the hold, with no issue: it counts", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    const stop = Realm.watch(
      realm,
      (read) => read(form.$isSubmitting),
      (active) => {
        if (active) form.reject([]);
      },
      { scheduler: queueMicrotask },
    );
    const exit = await Effect.runPromiseExit(form.submit(() => Effect.sleep(5)));
    expect(failureOf(exit)).toBeInstanceOf(FormRejectedError);
    expect((failureOf(exit) as FormRejectedError).issues).toEqual([]);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
    stop();
  });

  test("a submit that ends inside an outer update shows no watcher its hold: Success", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    let calls = 0;
    const stop = Realm.watch(
      realm,
      (read) => read(form.$isSubmitting),
      (active) => {
        if (!active) return;
        calls += 1;
        form.reject([]);
      },
    );
    let submit: Promise<number> | undefined;
    Realm.update(realm, () => {
      submit = Effect.runPromise(form.submit(() => Effect.succeed(42)));
      return undefined;
    });
    expect(await submit).toBe(42);
    expect(calls).toBe(0);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Success", value: 42 });
    stop();
  });

  test("after run has succeeded, during its cleanup: Success, the issue still placed", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    let held: boolean | undefined;
    const rejectOnInterrupt = Effect.never.pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          held = peek(form.$isSubmitting);
          form.reject("taken");
        }),
      ),
    );
    const value = await Effect.runPromise(
      form.submit(() =>
        Effect.forkChild(rejectOnInterrupt, { startImmediately: true }).pipe(Effect.as(42)),
      ),
    );
    expect(value).toBe(42);
    expect(held).toBe(true);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Success", value: 42 });
    expect(peek(form.$issues)).toHaveLength(1);
  });

  test("during validation, with no issue, ends it Rejected", async () => {
    using realm = testRealm();
    class Slow extends Form.Class({
      name: "slow",
      fields: {
        email: Form.field(
          later(20, "taken", () => false),
          { initial: "a@b" },
        ),
      },
    }) {}
    const form = Slow.make(realm);
    let ran = false;
    const submit = Effect.runPromiseExit(form.submit(() => Effect.sync(() => (ran = true))));
    await sleep(5);
    expect(ran).toBe(false);
    form.reject([]);
    expect(failureOf(await submit)).toBeInstanceOf(FormRejectedError);
    expect(ran).toBe(true);
    expect(peek(form.$submitOutcome)).toEqual({ _tag: "Rejected" });
  });
});

describe("in the realm", () => {
  test("the hold ends and the outcome lands in one update: one watch run", async () => {
    using realm = testRealm();
    const form = SignIn.make(realm);
    using recording = record(
      realm,
      (read) => [read(form.$isSubmitting), read(form.$submitOutcome)?._tag] as const,
    );
    await Effect.runPromiseExit(form.submit(() => Effect.fail(new Offline())));
    expect(recording.values).toEqual([
      [true, undefined],
      [false, "Failure"],
    ]);
  });

  test("an exhaustive switch reads every tag", () => {
    const label = (outcome: SubmitOutcome<number, Offline>): string => {
      switch (outcome._tag) {
        case "Success":
          return `saved ${outcome.value}`;
        case "Invalid":
          return "fix the form";
        case "Rejected":
          return "see the issues";
        case "Failure":
          return outcome.error._tag;
        case "Defect":
          return "bug";
        case "Interrupted":
          return "stopped";
      }
    };
    expect(label({ _tag: "Failure", error: new Offline() })).toBe("Offline");
  });
});
