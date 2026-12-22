import { describe, expect, test } from "bun:test";
import { Box, Computed, Realm, Source } from "@frondruntime/sorus";
import { testRealm } from "@frondruntime/sorus/testing";
import { Effect, Result, Schema, SchemaGetter } from "effect";
import { Form } from "../src/index.ts";
import { Amount, codes, Email, later, Required, sleep } from "./helpers.ts";

const realm = Realm.make();
const peek = Source.peek;

describe("field", () => {
  test("change, dirty, changed, empty, clear, and reset", () => {
    class Name extends Form.Class({
      name: "name",
      fields: {
        name: Form.field(Schema.String, { initial: "Ada", empty: "" }),
      },
    }) {}
    const { name } = Name.make(realm).fields;
    expect(peek(name.$isDirty)).toBe(false);
    name.change("Grace");
    expect(peek(name.$value)).toBe("Grace");
    expect(peek(name.$isDirty)).toBe(true);
    expect(peek(name.$changed)).toBe(1);
    name.clear();
    expect(peek(name.$value)).toBe("");
    expect(peek(name.$isEmpty)).toBe(true);
    expect(peek(name.$changed)).toBe(2);
    name.reset();
    expect(peek(name.$value)).toBe("Ada");
    expect(peek(name.$changed)).toBe(0);
    name.reset("Linus");
    expect(peek(name.$initial)).toBe("Linus");
    expect(peek(name.$value)).toBe("Linus");
    expect(peek(name.$isDirty)).toBe(false);
  });

  test("input typed back to its start is not dirty, by the encoded schema's equivalence", () => {
    class Point extends Form.Class({
      name: "point",
      fields: {
        at: Form.field(Schema.Struct({ x: Schema.Number, y: Schema.Number }), {
          initial: { x: 1, y: 2 },
        }),
      },
    }) {}
    const { at } = Point.make(realm).fields;
    at.change({ x: 3, y: 2 });
    expect(peek(at.$isDirty)).toBe(true);
    at.change({ x: 1, y: 2 });
    expect(peek(at.$isDirty)).toBe(false);
    expect(peek(at.$dirtyPaths)).toEqual([]);
  });

  test("the schema decodes the input, and its annotations are the issue codes", () => {
    class Order extends Form.Class({
      name: "order",
      fields: {
        amount: Form.field(Amount, { initial: "abc" }),
      },
    }) {}
    const { amount } = Order.make(realm).fields;
    expect(codes(peek(amount.$issues))).toEqual(["amount_invalid"]);
    amount.change("-1");
    expect(peek(amount.$issue)?.code).toBe("amount_positive");
    amount.change("12.5");
    expect(peek(amount.$isValid)).toBe(true);
    expect(peek(amount.$decoded)).toEqual(Result.succeed(12.5));
  });

  test("every failing check reports, in the order the schema checks them", () => {
    class Code extends Form.Class({
      name: "code",
      fields: {
        code: Form.field(
          Schema.String.check(
            Schema.isMinLength(3, { issue: "short" }),
            Schema.isPattern(/^\d+$/, { issue: "digits" }),
          ),
          { initial: "a" },
        ),
      },
    }) {}
    expect(codes(peek(Code.make(realm).fields.code.$issues))).toEqual(["short", "digits"]);
  });

  test("a built-in check with no annotation stores its id and payload", () => {
    const errors: Array<unknown> = [];
    const local = Realm.make({ onError: (error) => errors.push(error) });
    class Bare extends Form.Class({
      name: "bare",
      fields: {
        name: Form.field(Schema.String.check(Schema.isMinLength(3)), { initial: "" }),
      },
    }) {}
    const { name } = Bare.make(local).fields;
    expect(peek(name.$issues)).toEqual([
      { path: [], code: "effect/schema/isMinLength", params: { minLength: 3 } },
    ]);
    expect(errors).toEqual([]);
  });

  test("a check with no code and no id stores sorus-form/unknown, never Effect's text, and reports", () => {
    const errors: Array<unknown> = [];
    const local = Realm.make({ onError: (error) => errors.push(error) });
    class Bare extends Form.Class({
      name: "bare",
      fields: {
        name: Form.field(
          Schema.String.check(Schema.makeFilter((value: string) => value.length > 0)),
          { initial: "" },
        ),
      },
    }) {}
    const { name } = Bare.make(local).fields;
    expect(peek(name.$issues)).toEqual([{ path: [], code: "sorus-form/unknown", params: {} }]);
    expect(errors.map((error) => (error as { code: string }).code)).toEqual([
      "sorus-form/issue-without-code",
    ]);
  });

  test("structural failures store the kit's codes", () => {
    class Kinds extends Form.Class({
      name: "kinds",
      fields: {
        amount: Form.field(Schema.FiniteFromString, { initial: "abc" }),
        country: Form.field(Schema.Literals(["us", "fr"]) as Schema.Codec<"us" | "fr", string>, {
          initial: "de",
        }),
      },
    }) {}
    const { amount, country } = Kinds.make(realm).fields;
    expect(peek(amount.$issue)).toEqual({ code: "effect/schema/isFinite", params: {} });
    expect(peek(country.$issue)).toEqual({
      code: "sorus-form/literal",
      params: { values: ["us", "fr"] },
    });
  });

  test("an issue found again keeps its identity, params compared as data", () => {
    class Short extends Form.Class({
      name: "short",
      fields: {
        name: Form.field(Schema.String.check(Schema.isMinLength(3, { issue: "too_short" })), {
          initial: "",
        }),
      },
    }) {}
    const { name } = Short.make(realm).fields;
    const first = peek(name.$issues);
    const issue = peek(name.$issue);
    name.change("a");
    expect(peek(name.$issues)).toBe(first);
    expect(peek(name.$issue)).toBe(issue);
    expect(issue).toEqual({ code: "too_short", params: { minLength: 3 } });
  });

  test("a rule's issues read outside the field, and follow it when it changes", () => {
    const $balance = Box.make(realm, 10);
    class Withdraw extends Form.Class({
      name: "withdraw",
      dependencies: Form.dependencies<{ readonly $balance: Box<number> }>(),
      fields: { amount: Form.field(Amount, { initial: "20" }) },
    }) {
      readonly rules = Form.rules(this, {
        amount: {
          $issues: Computed.make(this.realm, (read) => {
            const amount = read(this.fields.amount.$output);
            return amount !== undefined && amount > read(this.dependencies.$balance)
              ? ["insufficient_balance"]
              : [];
          }),
        },
      });
    }
    const { amount } = Withdraw.make(realm, {}, { $balance }).fields;
    expect(peek(amount.$issue)?.code).toBe("insufficient_balance");
    Realm.update(realm, (_read, write) => {
      write($balance, 50);
      return undefined;
    });
    expect(peek(amount.$isValid)).toBe(true);
  });

  test("a rule's normalize runs on every change, with read, in place of the declaration's", () => {
    const $upper = Box.make(realm, true);
    class Code extends Form.Class({
      name: "code",
      dependencies: Form.dependencies<{ readonly $upper: Box<boolean> }>(),
      fields: {
        code: Form.field(Schema.String, { initial: "", normalize: (input) => input.trim() }),
      },
    }) {
      readonly rules = Form.rules(this, {
        code: {
          normalize: (read, input) =>
            read(this.dependencies.$upper) ? input.toUpperCase() : input,
        },
      });
    }
    const { code } = Code.make(realm, {}, { $upper }).fields;
    code.change("abc");
    expect(peek(code.$value)).toBe("ABC");
    Realm.update(realm, (_read, write) => {
      write($upper, false);
      return undefined;
    });
    // Not tracked: the input stays as it was written.
    expect(peek(code.$value)).toBe("ABC");
    code.change("abc");
    expect(peek(code.$value)).toBe("abc");
  });

  test("an excluded field has no issues and no decoded value; disabled is inherited", () => {
    const $on = Box.make(realm, false);
    const $locked = Box.make(realm, true);
    const Note = Form.group(
      { fields: { note: Form.field(Required, { initial: "", optional: true }) } },
      () => ({ note: { $isIncluded: $on } }),
    );
    class Notes extends Form.Class({
      name: "notes",
      fields: { box: Note },
    }) {
      readonly rules = Form.rules(this, { box: { $isDisabled: $locked } });
    }
    const form = Notes.make(realm);
    const { note } = form.fields.box.fields;
    expect(peek(note.$issues)).toEqual([]);
    expect(peek(note.$decoded)).toBeUndefined();
    expect(peek(note.$isDisabled)).toBe(true);
    expect(peek(form.$decoded)).toEqual(Result.succeed({ box: {} }));
    Realm.update(realm, (_read, write) => {
      write($on, true);
      return undefined;
    });
    expect(codes(peek(note.$issues))).toEqual(["required"]);
  });

  test("a disabled field stays writable: change, the binding's onChange, clear, reset", () => {
    class Locked extends Form.Class({
      name: "locked",
      fields: { code: Form.field(Schema.String, { initial: "a" }) },
    }) {
      readonly rules = Form.rules(this, { code: { $isDisabled: Box.make(this.realm, true) } });
    }
    const { code } = Locked.make(realm).fields;
    const binding = Realm.untracked(realm, (read) => Form.bind(read, code));
    expect(binding.disabled).toBe(true);
    code.change("b");
    expect(peek(code.$value)).toBe("b");
    binding.onChange("c");
    expect(peek(code.$value)).toBe("c");
    code.clear();
    expect(peek(code.$value)).toBe("a");
    code.change("d");
    code.reset();
    expect(peek(code.$value)).toBe("a");
    expect(peek(code.$isDisabled)).toBe(true);
  });

  test("reject holds until the next change; clearIssues drops it", () => {
    class SignUp extends Form.Class({
      name: "sign-up",
      fields: {
        email: Form.field(Email, { initial: "a@b" }),
      },
    }) {}
    const { email } = SignUp.make(realm).fields;
    email.reject("taken");
    expect(peek(email.$issue)?.code).toBe("taken");
    expect(peek(email.$error)?.code).toBe("taken");
    email.change("c@d");
    expect(peek(email.$isValid)).toBe(true);
    email.reject("taken");
    email.clearIssues();
    expect(peek(email.$isValid)).toBe(true);
  });

  test("errors show after an edit and a blur; showErrors forces and hands back", () => {
    class SignUp extends Form.Class({
      name: "sign-up",
      fields: {
        email: Form.field(Email, { initial: "" }),
      },
    }) {}
    const { email } = SignUp.make(realm).fields;
    expect(peek(email.$error)).toBeUndefined();
    email.showErrors(true);
    expect(peek(email.$error)?.code).toBe("required");
    email.showErrors(false);
    expect(peek(email.$isErrorShown)).toBe(false);
    email.showErrors();
    const binding = Realm.untracked(realm, (read) => Form.bind(read, email));
    binding.onFocus();
    expect(peek(email.$isFocused)).toBe(true);
    // Tabbing through without editing shows nothing.
    binding.onBlur();
    expect(peek(email.$error)).toBeUndefined();
    binding.onFocus();
    binding.onChange("x");
    binding.onChange("");
    expect(peek(email.$error)).toBeUndefined();
    binding.onBlur();
    expect(peek(email.$isTouched)).toBe(true);
    expect(peek(email.$error)?.code).toBe("required");
    // Seen: the issue follows the input live and goes on the keystroke that fixes it.
    binding.onFocus();
    email.change("a");
    expect(peek(email.$error)?.code).toBe("email");
    email.change("a@b");
    expect(peek(email.$error)).toBeUndefined();
    // Fixed: a new mistake waits for the next blur.
    email.change("a");
    expect(peek(email.$error)).toBeUndefined();
  });

  test("a show policy on the field wins over the default", () => {
    class Live extends Form.Class({
      name: "live",
      fields: {
        email: Form.field(Email, { initial: "", show: ({ changed }) => changed > 0 }),
      },
    }) {}
    const { email } = Live.make(realm).fields;
    expect(peek(email.$error)).toBeUndefined();
    email.change("x");
    expect(peek(email.$error)?.code).toBe("email");
  });

  test("clear counts as a change and leaves a forced show alone", () => {
    class Name extends Form.Class({
      name: "name",
      fields: {
        name: Form.field(Required, { initial: "a", empty: "" }),
      },
    }) {}
    const { name } = Name.make(realm).fields;
    name.showErrors(true);
    name.clear();
    expect(peek(name.$changed)).toBe(1);
    expect(peek(name.$error)?.code).toBe("required");
  });

  test("reset with keepDirty moves the baseline and keeps what the user typed", () => {
    class Profile extends Form.Class({
      name: "profile",
      fields: {
        name: Form.field(Schema.String, { initial: "Ada" }),
        city: Form.field(Schema.String, { initial: "London" }),
      },
    }) {}
    const form = Profile.make(realm);
    form.fields.name.change("Grace");
    form.reset({ name: "Augusta", city: "Paris" }, { keepDirty: true });
    expect(peek(form.$value)).toEqual({ name: "Grace", city: "Paris" });
    expect(peek(form.fields.name.$initial)).toBe("Augusta");
    expect(peek(form.fields.city.$isDirty)).toBe(false);
    expect(peek(form.$dirtyPaths)).toEqual([["name"]]);
  });

  test("encode gives the input that decodes to a value, through the codec", () => {
    class Order extends Form.Class({
      name: "order",
      fields: {
        amount: Form.field(Schema.NumberFromString, { initial: "" }),
      },
    }) {}
    const form = Order.make(realm);
    expect(form.fields.amount.encode(12.5)).toBe("12.5");
    form.reset(form.encode({ amount: 3 }));
    expect(peek(form.fields.amount.$value)).toBe("3");
    expect(peek(form.$isDirty)).toBe(false);
  });
});

describe("effectful decoding", () => {
  test("waits for the debounce, then answers; $isValidating covers the wait", async () => {
    class Handle extends Form.Class({
      name: "handle",
      fields: {
        name: Form.field(
          later(5, "taken", (value) => value === "ada"),
          { initial: "ada", debounce: "10 millis" },
        ),
      },
    }) {}
    const { name } = Handle.make(realm).fields;
    const release = Source.observe(name.$decoded);
    expect(peek(name.$isValidating)).toBe(true);
    expect(peek(name.$decoded)).toBeUndefined();
    await sleep(40);
    expect(peek(name.$isValidating)).toBe(false);
    expect(peek(name.$issue)?.code).toBe("taken");
    name.change("grace");
    expect(peek(name.$isValidating)).toBe(true);
    await sleep(40);
    expect(peek(name.$decoded)).toEqual(Result.succeed("grace"));
    release();
  });

  test("nothing runs while nothing observes the decoded value", async () => {
    let runs = 0;
    class Handle extends Form.Class({
      name: "handle",
      fields: {
        name: Form.field(
          Schema.String.pipe(
            Schema.decode({
              decode: SchemaGetter.checkEffect(() =>
                Effect.sync(() => {
                  runs += 1;
                }).pipe(Effect.andThen(Effect.sleep(1)), Effect.as(undefined)),
              ),
              encode: SchemaGetter.passthrough(),
            }),
          ),
          { initial: "a" },
        ),
      },
    }) {}
    const { name } = Handle.make(realm).fields;
    await sleep(10);
    // The synchronous attempt starts the run once and interrupts it at its first async step.
    const before = runs;
    await sleep(10);
    expect(runs).toBe(before);
    expect(peek(name.$decoded)).toBeUndefined();
  });

  test("a newer input interrupts the run for an older one", async () => {
    const runs: Array<string> = [];
    class Handle extends Form.Class({
      name: "handle",
      fields: {
        name: Form.field(
          Schema.String.pipe(
            Schema.decode({
              decode: SchemaGetter.checkEffect((value: string) =>
                Effect.sleep(10).pipe(
                  Effect.andThen(Effect.sync(() => runs.push(value))),
                  Effect.as(undefined),
                ),
              ),
              encode: SchemaGetter.passthrough(),
            }),
          ),
          { initial: "a" },
        ),
      },
    }) {}
    const { name } = Handle.make(realm).fields;
    const release = Source.observe(name.$decoded);
    name.change("b");
    name.change("c");
    await sleep(40);
    expect(runs).toEqual(["c"]);
    expect(peek(name.$decoded)).toEqual(Result.succeed("c"));
    release();
  });

  test("a run that fails with something other than a schema issue goes to onError", async () => {
    const errors: Array<unknown> = [];
    const local = Realm.make({ onError: (error) => errors.push(error) });
    class Handle extends Form.Class({
      name: "handle",
      fields: {
        name: Form.field(
          Schema.String.pipe(
            Schema.decode({
              decode: SchemaGetter.checkEffect(() =>
                Effect.sleep(1).pipe(Effect.andThen(Effect.die(new Error("offline")))),
              ),
              encode: SchemaGetter.passthrough(),
            }),
          ),
          { initial: "a" },
        ),
      },
    }) {}
    const { name } = Handle.make(local).fields;
    const release = Source.observe(name.$decoded);
    await sleep(20);
    expect(errors.map((error) => (error as Error).message)).toEqual(["offline"]);
    expect(peek(name.$decoded)).toEqual(Result.fail([]));
    expect(peek(name.$isValid)).toBe(false);
    expect(peek(name.$isValidating)).toBe(false);
    release();
  });

  test("a field whose run dies blocks its group and submit, with no issues", async () => {
    const local = Realm.make({ onError: () => {} });
    class Handle extends Form.Class({
      name: "handle",
      fields: {
        name: Form.field(
          Schema.String.pipe(
            Schema.decode({
              decode: SchemaGetter.checkEffect(() =>
                Effect.sleep(1).pipe(Effect.andThen(Effect.die(new Error("offline")))),
              ),
              encode: SchemaGetter.passthrough(),
            }),
          ),
          { initial: "a" },
        ),
        note: Form.field(Schema.String, { initial: "b" }),
      },
    }) {}
    const form = Handle.make(local);
    const release = Source.observe(form.$decoded);
    await sleep(20);
    expect(peek(form.$decoded)).toEqual(Result.fail([]));
    expect(peek(form.$isValid)).toBe(false);
    const runs: Array<unknown> = [];
    await Effect.runPromiseExit(form.submit((value) => Effect.sync(() => runs.push(value))));
    expect(runs).toEqual([]);
    release();
  });

  test("a run that dies without suspending goes to onError and fails with no issues", () => {
    const errors: Array<unknown> = [];
    const local = Realm.make({ onError: (error) => errors.push(error) });
    class Handle extends Form.Class({
      name: "handle",
      fields: {
        name: Form.field(
          Schema.String.pipe(
            Schema.decode({
              decode: SchemaGetter.checkEffect(() => Effect.die(new Error("offline"))),
              encode: SchemaGetter.passthrough(),
            }),
          ),
          { initial: "a" },
        ),
      },
    }) {}
    const { name } = Handle.make(local).fields;
    expect(peek(name.$decoded)).toEqual(Result.fail([]));
    expect(peek(name.$isValid)).toBe(false);
    expect(errors.map((error) => (error as Error).message)).toEqual(["offline"]);
  });

  test("initial: undefined starts a field whose input takes undefined", () => {
    class Note extends Form.Class({
      name: "note",
      fields: { note: Form.field(Schema.UndefinedOr(Schema.String), { initial: undefined }) },
    }) {}
    const { note } = Note.make(realm).fields;
    expect(peek(note.$value)).toBeUndefined();
    expect(peek(note.$decoded)).toEqual(Result.succeed(undefined));
  });

  test("validate skips the debounce and waits for the answer", async () => {
    class Handle extends Form.Class({
      name: "handle",
      fields: {
        name: Form.field(
          later(1, "taken", () => true),
          { initial: "ada", debounce: "1 hour" },
        ),
      },
    }) {}
    const { name } = Handle.make(realm).fields;
    await Effect.runPromise(name.validate());
    expect(peek(name.$issue)?.code).toBe("taken");
  });

  describe("the run's lifecycle", () => {
    /**
     * A decode that counts its starts, finishes, and interruptions. A run
     * left going would finish after its 10 ms sleep.
     */
    const counted = () => {
      const counts = { started: 0, finished: 0, interrupted: 0 };
      class Handle extends Form.Class({
        name: "handle",
        fields: {
          name: Form.field(
            Schema.String.pipe(
              Schema.decode({
                decode: SchemaGetter.checkEffect(() =>
                  Effect.sync(() => {
                    counts.started += 1;
                  }).pipe(
                    Effect.andThen(Effect.sleep(10)),
                    Effect.andThen(
                      Effect.sync(() => {
                        counts.finished += 1;
                      }),
                    ),
                    Effect.onInterrupt(() =>
                      Effect.sync(() => {
                        counts.interrupted += 1;
                      }),
                    ),
                    Effect.as(undefined),
                  ),
                ),
                encode: SchemaGetter.passthrough(),
              }),
            ),
            { initial: "a" },
          ),
        },
      }) {}
      return { counts, Handle };
    };

    test("the last observer leaving interrupts the run", async () => {
      const local = Realm.make();
      const { counts, Handle } = counted();
      const { name } = Handle.make(local).fields;
      const release = Source.observe(name.$decoded);
      expect(peek(name.$isValidating)).toBe(true);
      expect(counts.interrupted).toBeLessThan(counts.started);
      release();
      // The synchronous attempt and the forked run: each stopped at its sleep.
      expect(counts.interrupted).toBe(counts.started);
      await sleep(30);
      expect(counts.finished).toBe(0);
      expect(peek(name.$decoded)).toBeUndefined();
      Realm.dispose(local);
    });

    test("Realm.dispose interrupts the run", async () => {
      const local = Realm.make();
      const { counts, Handle } = counted();
      const { name } = Handle.make(local).fields;
      Source.observe(name.$decoded);
      expect(counts.interrupted).toBeLessThan(counts.started);
      Realm.dispose(local);
      expect(counts.interrupted).toBe(counts.started);
      await sleep(30);
      expect(counts.finished).toBe(0);
    });

    test("testRealm reports a run left observed, and interrupts it", async () => {
      const { counts, Handle } = counted();
      const local = testRealm();
      const { name } = Handle.make(local).fields;
      Source.observe(name.$decoded);
      expect(counts.interrupted).toBeLessThan(counts.started);
      // The decode's autorun, and the observation that holds it.
      expect(() => local[Symbol.dispose]()).toThrow(
        "The test realm is not at rest: autorun still running; watch still running.",
      );
      expect(counts.interrupted).toBe(counts.started);
      await sleep(30);
      expect(counts.finished).toBe(0);
    });
  });

  test("a run that answers after the realm is disposed writes nothing", async () => {
    const local = Realm.make();
    class Handle extends Form.Class({
      name: "handle",
      fields: {
        name: Form.field(
          later(5, "taken", () => true),
          { initial: "a" },
        ),
      },
    }) {}
    const { name } = Handle.make(local).fields;
    Source.observe(name.$decoded);
    Realm.dispose(local);
    await sleep(20);
    expect(Realm.status(local)).toBe("disposed");
  });
});
