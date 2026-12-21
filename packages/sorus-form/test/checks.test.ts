import { describe, expect, test } from "bun:test";
import { Box, Computed, Realm, Source } from "@frondruntime/sorus";
import { Effect, Result, Schema, SchemaGetter } from "effect";
import { Form } from "../src/index.ts";
import { codes, Required, sleep } from "./helpers.ts";

const peek = Source.peek;

interface Accounts {
  readonly taken: (email: string) => Effect.Effect<boolean>;
}

/** An account service whose answer takes `milliseconds`, counting calls and interruptions. */
const accounts = (milliseconds: number, taken: ReadonlySet<string>) => {
  const counts = { calls: 0, interrupted: 0, finished: 0 };
  const service: Accounts = {
    taken: (email) =>
      Effect.sync(() => counts.calls++).pipe(
        Effect.andThen(Effect.sleep(milliseconds)),
        Effect.map(() => {
          counts.finished++;
          return taken.has(email);
        }),
        Effect.onInterrupt(() => Effect.sync(() => counts.interrupted++)),
      ),
  };
  return { counts, service };
};

class SignUp extends Form.Class({
  name: "sign-up",
  dependencies: Form.dependencies<{ readonly accounts: Accounts }>(),
  fields: { email: Form.field(Required, { initial: "" }) },
}) {
  readonly rules = Form.rules(this, {
    email: {
      $issues: Form.checkEffect(
        this.fields.email,
        (email) =>
          this.dependencies.accounts
            .taken(email)
            .pipe(Effect.map((taken) => (taken ? ["taken" as const] : []))),
        { debounce: "5 millis" },
      ),
    },
  });
}

describe("a check that answers an Effect", () => {
  test("runs while observed, after its debounce, reads the dependencies, and counts in $isValidating", async () => {
    const realm = Realm.make();
    const { counts, service } = accounts(5, new Set(["ada@example.com"]));
    const form = SignUp.make(realm, {}, { accounts: service });
    const email = form.fields.email;
    email.change("ada@example.com");
    // Unobserved: nothing runs.
    await sleep(20);
    expect(counts.calls).toBe(0);
    const stop = Source.observe(email.$issues);
    expect(peek(email.$isValidating)).toBe(true);
    expect(peek(form.$isValidating)).toBe(true);
    await sleep(30);
    expect(counts.calls).toBe(1);
    expect(codes(peek(email.$issues))).toEqual(["taken"]);
    expect(peek(email.$isValidating)).toBe(false);
    stop();
    Realm.dispose(realm);
  });

  test("newer input interrupts the run for older input", async () => {
    const realm = Realm.make();
    const { counts, service } = accounts(20, new Set());
    const form = SignUp.make(realm, {}, { accounts: service });
    const email = form.fields.email;
    const stop = Source.observe(email.$issues);
    email.change("a@b");
    await sleep(10);
    email.change("c@d");
    await sleep(60);
    expect(counts.interrupted).toBeGreaterThanOrEqual(1);
    expect(counts.finished).toBe(1);
    expect(codes(peek(email.$issues))).toEqual([]);
    stop();
    Realm.dispose(realm);
  });

  test("submit skips the debounce, waits for the answer, and stops on its issue", async () => {
    const realm = Realm.make();
    const { service } = accounts(5, new Set(["ada@example.com"]));
    class Slow extends Form.Class({
      name: "slow",
      dependencies: Form.dependencies<{ readonly accounts: Accounts }>(),
      fields: { email: Form.field(Required, { initial: "ada@example.com" }) },
    }) {
      readonly rules = Form.rules(this, {
        email: {
          $issues: Form.checkEffect(
            this.fields.email,
            (email) =>
              this.dependencies.accounts
                .taken(email)
                .pipe(Effect.map((taken) => (taken ? ["taken" as const] : []))),
            { debounce: "1 minute" },
          ),
        },
      });
    }
    const form = Slow.make(realm, {}, { accounts: service });
    const exit = await Effect.runPromiseExit(form.submit());
    expect(exit._tag).toBe("Failure");
    expect(codes(peek(form.$issues))).toEqual(["taken"]);
    Realm.dispose(realm);
  });

  test("an Effect that answers synchronously answers once observed, never in a read", () => {
    const realm = Realm.make();
    class Instant extends Form.Class({
      name: "instant",
      fields: { name: Form.field(Schema.String, { initial: "" }) },
    }) {
      readonly rules = Form.rules(this, {
        name: {
          $issues: Form.checkEffect(this.fields.name, (name) =>
            Effect.succeed(name === "" ? ["required" as const] : []),
          ),
        },
      });
    }
    const form = Instant.make(realm);
    expect(codes(peek(form.$issues))).toEqual([]);
    expect(peek(form.$isValidating)).toBe(true);
    const stop = Source.observe(form.$issues);
    expect(codes(peek(form.$issues))).toEqual(["required"]);
    expect(peek(form.$isValidating)).toBe(false);
    stop();
    Realm.dispose(realm);
  });

  test("a failure goes to onError and stores sorus-form/unknown, so submit stops", async () => {
    const errors: Array<unknown> = [];
    const realm = Realm.make({ onError: (error) => errors.push(error) });
    class Failing extends Form.Class({
      name: "failing",
      fields: { name: Form.field(Schema.String, { initial: "x" }) },
    }) {
      readonly rules = Form.rules(this, {
        name: {
          $issues: Form.checkEffect(this.fields.name, () =>
            // @effect-diagnostics-next-line globalErrorInEffectFailure:off
            Effect.sleep(1).pipe(Effect.andThen(Effect.fail(new Error("offline")))),
          ),
        },
      });
    }
    const form = Failing.make(realm);
    const exit = await Effect.runPromiseExit(form.submit());
    expect(exit._tag).toBe("Failure");
    expect(codes(peek(form.$issues))).toEqual(["sorus-form/unknown"]);
    expect(errors.map(String)).toEqual(["Error: offline"]);
    Realm.dispose(realm);
  });

  test("Form.dispose interrupts a running check", async () => {
    const realm = Realm.make();
    const { counts, service } = accounts(20, new Set());
    const form = SignUp.make(realm, {}, { accounts: service });
    form.fields.email.change("a@b");
    const stop = Source.observe(form.$issues);
    await sleep(10);
    expect(counts.calls).toBe(1);
    Form.dispose(form);
    expect(counts.interrupted).toBe(1);
    await sleep(30);
    expect(counts.finished).toBe(0);
    stop();
    Realm.dispose(realm);
  });
});

describe("a group's rules read the form's dependencies", () => {
  interface Catalog {
    readonly $stock: Box<ReadonlyMap<string, number>>;
  }

  const Line = Form.group(
    {
      dependencies: Form.dependencies<{ readonly catalog: Catalog }>(),
      fields: {
        sku: Form.field(Required, { initial: "" }),
        quantity: Form.field(Form.NumberInput, { initial: "1" }),
      },
    },
    ({ realm, fields, dependencies }) => ({
      quantity: {
        $issues: Computed.make(realm, (read) => {
          const sku = read(fields.sku.$output);
          const quantity = read(fields.quantity.$output);
          const available =
            sku === undefined ? undefined : read(dependencies.catalog.$stock).get(sku);
          return available === undefined || quantity === undefined || quantity <= available
            ? []
            : [{ code: "out_of_stock", params: { available } }];
        }),
      },
    }),
  );

  class Invoice extends Form.Class({
    name: "invoice",
    dependencies: Form.dependencies<{ readonly catalog: Catalog; readonly currency: string }>(),
    fields: {
      lines: Form.list(Line, { initial: [{ sku: "pen", quantity: "5" }] }),
    },
  }) {}

  test("an item of a list, made at any time, checks against the catalog", () => {
    const realm = Realm.make();
    const $stock = Box.make<ReadonlyMap<string, number>>(realm, new Map([["pen", 3]]));
    const form = Invoice.make(realm, {}, { catalog: { $stock }, currency: "EUR" });
    expect(peek(form.$issues)).toEqual([
      { path: ["lines", 0, "quantity"], code: "out_of_stock", params: { available: 3 } },
    ]);
    form.fields.lines.add({ sku: "pen", quantity: "9" });
    expect(peek(form.$issues).map(({ path }) => path)).toEqual([
      ["lines", 0, "quantity"],
      ["lines", 1, "quantity"],
    ]);
    Realm.update(realm, (_read, write) => write($stock, new Map([["pen", 10]])));
    expect(peek(form.$issues)).toEqual([]);
    Realm.dispose(realm);
  });
});

describe("$errors", () => {
  class Contact extends Form.Class({
    name: "contact",
    fields: {
      name: Form.field(Required, { initial: "" }),
      address: Form.group({
        fields: {
          city: Form.field(Required, { initial: "" }),
        },
      }),
      tags: Form.list(Form.field(Required), { initial: ["a", ""] }),
    },
  }) {}

  test("lists the issues the show policy lets through, with paths", () => {
    const realm = Realm.make();
    const form = Contact.make(realm);
    expect(peek(form.$issues).length).toBe(3);
    expect(peek(form.$errors)).toEqual([]);
    const name = Realm.untracked(realm, (read) => Form.bind(read, form.fields.name));
    name.onFocus();
    name.onChange("x");
    name.onChange("");
    name.onBlur();
    expect(peek(form.$errors).map(({ path }) => path)).toEqual([["name"]]);
    form.showErrors(true);
    expect(peek(form.$errors).map(({ path }) => path)).toEqual([
      ["name"],
      ["address", "city"],
      ["tags", 1],
    ]);
    expect(peek(form.fields.address.$errors)).toEqual([
      { path: ["city"], code: "required", params: { minLength: 1 } },
    ]);
    Realm.dispose(realm);
  });

  test("an error summary focuses each entry through at(path)", async () => {
    const realm = Realm.make();
    const form = Contact.make(realm);
    const focused: Array<string> = [];
    const target = (name: string) => ({ focus: () => focused.push(name) });
    Realm.untracked(realm, (read) => Form.bind(read, form.fields.address.fields.city)).ref(
      target("city"),
    );
    const second = Realm.untracked(realm, (read) => read(form.fields.tags.$items)[1]?.part);
    if (second === undefined) throw new Error("two tags");
    Realm.untracked(realm, (read) => Form.bind(read, second)).ref(target("tag 1"));
    await Effect.runPromiseExit(form.submit());
    for (const { path } of peek(form.$errors)) {
      form.at(path)?.focus();
    }
    expect(focused).toContain("city");
    expect(focused).toContain("tag 1");
    Realm.dispose(realm);
  });
});

describe("at(path)", () => {
  test("answers a group's field, a list's item, and undefined for a path that names nothing", () => {
    const realm = Realm.make();
    class Nested extends Form.Class({
      name: "nested",
      fields: {
        address: Form.group({
          fields: {
            city: Form.field(Schema.String, { initial: "" }),
          },
        }),
        lines: Form.list(
          Form.group({
            fields: {
              sku: Form.field(Schema.String, { initial: "" }),
            },
          }),
          { initial: [{ sku: "a" }] },
        ),
      },
    }) {}
    const form = Nested.make(realm);
    expect(form.at([])).toBe(form as never);
    expect(form.at(["address", "city"])).toBe(form.fields.address.fields.city as never);
    const line = form.at(["lines", 0]);
    expect(line?.kind).toBe("group");
    expect(form.at(["lines", 0, "sku"])?.kind).toBe("field");
    expect(form.fields.lines.at([0, "sku"])).toBe(form.at(["lines", 0, "sku"]));
    expect(form.at(["lines", 1])).toBeUndefined();
    expect(form.at(["missing"])).toBeUndefined();
    expect(form.at(["address", "city", "deeper"])).toBeUndefined();
    Realm.dispose(realm);
  });
});

describe("$dirtyDecoded", () => {
  class Product extends Form.Class({
    name: "product",
    fields: {
      name: Form.field(Required, { initial: "Pen" }),
      price: Form.field(Form.NumberInput, { initial: "2" }),
      size: Form.group({
        fields: {
          width: Form.field(Form.NumberInput, { initial: "1" }),
          height: Form.field(Form.NumberInput, { initial: "1" }),
        },
      }),
      range: Form.group({
        fields: {
          from: Form.field(Form.NumberInput, { initial: "1" }),
          to: Form.field(Form.NumberInput, { initial: "2" }),
        },
        schema: (struct) =>
          struct.pipe(
            Schema.decodeTo(Schema.Tuple([Schema.Number, Schema.Number]), {
              decode: SchemaGetter.transform(
                ({ from, to }: { readonly from: number; readonly to: number }) =>
                  [from, to] as const,
              ),
              encode: SchemaGetter.transform(([from, to]: readonly [number, number]) => ({
                from,
                to,
              })),
            }),
          ),
      }),
      tags: Form.list(Form.field(Schema.String), { initial: ["a"] }),
      note: Form.field(Schema.String, { initial: "", optional: true }),
    },
  }) {
    readonly rules = Form.rules(this, {
      note: {
        $isIncluded: Computed.make(
          this.realm,
          (read) => read(this.fields.name.$value) !== "hidden",
        ),
      },
    });
  }

  test("a record of the dirty parts: a nested group in part, a list and a field whole", () => {
    const realm = Realm.make();
    const form = Product.make(realm);
    // Clean: undefined, as a clean field answers, never an empty record.
    expect(peek(form.$dirtyDecoded)).toBeUndefined();
    expect(peek(form.fields.size.$dirtyDecoded)).toBeUndefined();
    form.fields.price.change("3.5");
    form.fields.size.fields.height.change("4");
    form.fields.tags.add("b");
    expect(peek(form.$dirtyDecoded)).toEqual({ price: 3.5, size: { height: 4 }, tags: ["a", "b"] });
    expect(peek(form.fields.size.$dirtyDecoded)).toEqual({ height: 4 });
    expect(peek(form.fields.price.$dirtyDecoded)).toBe(3.5);
    expect(peek(form.fields.name.$dirtyDecoded)).toBeUndefined();
    Realm.dispose(realm);
  });

  test("undefined while the form does not decode; an excluded part is left out", () => {
    const realm = Realm.make();
    const form = Product.make(realm);
    form.fields.price.change("abc");
    expect(peek(form.$dirtyDecoded)).toBeUndefined();
    form.fields.price.change("2");
    form.fields.note.change("n");
    expect(peek(form.$dirtyDecoded)).toEqual({ note: "n" });
    form.fields.name.change("hidden");
    expect(peek(form.$dirtyDecoded)).toEqual({ name: "hidden" });
    Realm.dispose(realm);
  });

  test("a group with a schema goes whole", () => {
    const realm = Realm.make();
    const form = Product.make(realm);
    const range = form.fields.range;
    const decoded = peek(range.$decoded);
    expect(decoded !== undefined && Result.isSuccess(decoded)).toBe(true);
    form.fields.range.fields.to.change("5");
    expect(peek(form.$dirtyDecoded)).toEqual({ range: [1, 5] });
    Realm.dispose(realm);
  });
});

describe("number and date inputs", () => {
  class Dates extends Form.Class({
    name: "dates",
    fields: {
      amount: Form.field(Form.NumberInput.check(Schema.isGreaterThan(0, { issue: "positive" })), {
        initial: "",
      }),
      due: Form.field(Form.DateInput, { initial: "" }),
    },
  }) {}

  test("an empty box is required, text is not a number or a date, and checks run after", () => {
    const realm = Realm.make();
    const form = Dates.make(realm);
    expect(codes(peek(form.$issues))).toEqual(["sorus-form/required", "sorus-form/required"]);
    form.change({ amount: "abc", due: "2026-02-30" });
    expect(codes(peek(form.$issues))).toEqual(["sorus-form/number", "sorus-form/date"]);
    // A month past 12 makes an invalid Date: still an issue, never a throw.
    form.change({ due: "2026-13-01" });
    expect(codes(peek(form.$issues))).toEqual(["sorus-form/number", "sorus-form/date"]);
    form.change({ amount: " -1 ", due: "2026-02-03" });
    expect(codes(peek(form.$issues))).toEqual(["positive"]);
    form.change({ amount: "2.5" });
    const decoded = peek(form.$decoded);
    expect(decoded !== undefined && Result.isSuccess(decoded) && decoded.success).toEqual({
      amount: 2.5,
      due: new Date("2026-02-03T00:00:00.000Z"),
    });
    expect(form.encode({ amount: 4, due: new Date("2026-05-06T00:00:00.000Z") })).toEqual({
      amount: "4",
      due: "2026-05-06",
    });
    Realm.dispose(realm);
  });
});

describe("an Effect check observed through $isBusy alone", () => {
  test("observing $isBusy starts the run, so a submit button that reads it is enabled again", async () => {
    const realm = Realm.make();
    const { counts, service } = accounts(1, new Set(["ada@x.io"]));
    const form = SignUp.make(realm, {}, { accounts: service });
    const stop = Source.observe(form.$isBusy);
    form.fields.email.change("ab@x.io");
    await sleep(30);
    expect(counts.calls).toBe(1);
    expect(peek(form.$isBusy)).toBe(false);
    stop();
    Realm.dispose(realm);
  });

  test("a run that interrupts itself answers sorus-form/unknown instead of staying pending", async () => {
    const errors: Array<unknown> = [];
    const realm = Realm.make({ onError: (error) => errors.push(error) });
    class Interrupting extends Form.Class({
      name: "interrupting",
      fields: { email: Form.field(Required, { initial: "a" }) },
    }) {
      readonly rules = Form.rules(this, {
        email: {
          $issues: Form.checkEffect(this.fields.email, () => Effect.interrupt),
        },
      });
    }
    const form = Interrupting.make(realm);
    const stop = Source.observe(form.$issues);
    await sleep(10);
    expect(peek(form.$isValidating)).toBe(false);
    expect(codes(peek(form.$issues))).toEqual(["sorus-form/unknown"]);
    expect(errors.length).toBe(1);
    stop();
    Realm.dispose(realm);
  });
});
