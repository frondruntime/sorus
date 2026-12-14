import { describe, expect, test } from "bun:test";
import { Box, Computed, Realm, Source } from "@frondruntime/sorus";
import { held, record, testRealm } from "@frondruntime/sorus/testing";
import { Effect, Exit, Schema } from "effect";
import { Form } from "../src/index.ts";
import { codes, Required, sleep, thrownCode } from "./helpers.ts";

const realm = Realm.make();
const peek = Source.peek;

/** Bypasses the types, to reach the run-time backstops the types refuse. */
// biome-ignore lint/suspicious/noExplicitAny: the mistakes below do not compile.
const loose = <T>(value: T): any => value;

/** A field with no declared start: `make` gives it one, or a rule gives `$initial`. */
const Name = Form.field(Schema.String);
/** A field that starts empty in every form. */
const Blank = Form.field(Schema.String, { initial: "" });

describe("Form.rules", () => {
  test("rules the parts once, in one update, and answers its entries", () => {
    const $issues = Computed.make(realm, () => ["taken"] as const);
    class Profile extends Form.Class({
      name: "profile",
      fields: { name: Form.field(Schema.String, { initial: "Ada" }), nick: Name },
    }) {
      readonly rules = Form.rules(this, {
        nick: { $issues },
      });
    }
    const form = Profile.make(realm, { nick: "" });
    expect(form.rules.nick.$issues).toBe($issues);
    expect(peek(form.$value)).toEqual({ name: "Ada", nick: "" });
    expect(peek(form.$isDirty)).toBe(false);
    expect(codes(peek(form.$issues))).toEqual(["taken"]);
  });

  test("a part's $value reads its start before the rules run; a kit member throws sorus-form/rules-missing", () => {
    const seen: Array<unknown> = [];
    class Early extends Form.Class({
      name: "early",
      fields: { name: Form.field(Schema.String, { initial: "x" }) },
    }) {
      readonly before = seen.push(peek(this.fields.name.$value));
      readonly issues = thrownCode(() => peek(this.fields.name.$issues));
      readonly rules = Form.rules(this, {});
    }
    const form = Early.make(realm);
    expect(seen).toEqual(["x"]);
    expect(form.issues).toBe("sorus-form/rules-missing");
    // The throw is not kept: the rules ran since, and the member reads them.
    expect(peek(form.fields.name.$issues)).toEqual([]);
    expect(peek(form.fields.name.$value)).toBe("x");
  });

  test("make gives a body with no rules none; new throws sorus-form/made-by-new", () => {
    class NoRules extends Form.Class({ name: "bare", fields: { name: Name } }) {}
    const form = NoRules.make(realm, { name: "a" });
    expect(peek(form.fields.name.$isIncluded)).toBe(true);
    expect(peek(form.fields.name.$issues)).toEqual([]);
    expect(thrownCode(() => new (loose(NoRules))(realm, { name: "a" }))).toBe(
      "sorus-form/made-by-new",
    );
  });

  test("a second Form.rules for one form throws sorus-form/rules-twice", () => {
    class Twice extends Form.Class({ name: "twice", fields: { name: Blank } }) {
      readonly rules = Form.rules(this, {});
      again() {
        return Form.rules(this, {});
      }
    }
    const form = Twice.make(realm);
    expect(thrownCode(() => form.again())).toBe("sorus-form/rules-twice");
  });

  test("an undeclared part, an unknown key, and a misplaced start each throw at the call", () => {
    const codeOf = (entries: unknown): string | undefined => {
      class Broken extends Form.Class({ name: "broken", fields: { a: Name, b: Name } }) {
        readonly rules = Form.rules(this, loose(entries));
      }
      return thrownCode(() => Broken.make(realm, { a: "", b: "" }));
    };
    // Rules are partial: a part with nothing to say has no entry, or an empty one.
    expect(codeOf({})).toBeUndefined();
    expect(codeOf({ b: {} })).toBeUndefined();
    expect(codeOf({ b: 1 })).toBe("sorus-form/rules-incomplete");
    expect(codeOf({ a: {}, c: {} })).toBe("sorus-form/rule-unknown-part");
    expect(codeOf({ b: { $isDisbled: Box.make(realm, true) } })).toBe("sorus-form/unknown-key");
    expect(codeOf({ b: { initial: "" } })).toBe("sorus-form/initial-in-rules");
    // `make` gave b a start, and its rules give $initial.
    expect(codeOf({ b: { $initial: Box.make(realm, "") } })).toBe("sorus-form/start-twice");
    expect(codeOf({ b: { $isDisabled: () => true } })).toBe("sorus-form/not-observable");
    expect(codeOf({ b: { $isIncluded: Box.make(realm, true) } })).toBe(
      "sorus-form/is-included-not-optional",
    );
    // The old wrapper names two parts the form does not declare.
    expect(codeOf({ initial: () => ({}), fields: { a: {}, b: {} } })).toBe(
      "sorus-form/rule-unknown-part",
    );
  });

  test("an optional part with no $isIncluded throws; normalize on a group throws", () => {
    class Optional extends Form.Class({
      name: "optional",
      fields: { note: Form.field(Schema.String, { initial: "", optional: true }) },
    }) {
      readonly rules = Form.rules(this, loose({ note: {} }));
    }
    expect(thrownCode(() => Optional.make(realm))).toBe("sorus-form/rules-incomplete");
    class Normalized extends Form.Class({
      name: "normalized",
      fields: { address: Form.group({ fields: { city: Blank } }) },
    }) {
      readonly rules = Form.rules(this, loose({ address: { normalize: () => "" } }));
    }
    expect(thrownCode(() => Normalized.make(realm))).toBe("sorus-form/normalize-not-field");
  });

  test("a rule's $issues that is not an array throws when the part reads it", () => {
    class Single extends Form.Class({ name: "single", fields: { a: Blank } }) {
      readonly rules = Form.rules(this, {
        a: { $issues: loose(Computed.make(realm, () => "one")) },
      });
    }
    const form = Single.make(realm);
    expect(thrownCode(() => peek(form.fields.a.$issues))).toBe("sorus-form/issues-not-array");
  });

  test("a group declaration with initial, a list item that needs rules, and a second Form.Class argument throw", () => {
    expect(thrownCode(() => Form.group(loose({ fields: { a: Name }, initial: {} })))).toBe(
      "sorus-form/unknown-key",
    );
    // A list item has no holder to rule it: a group whose optional part needs
    // rules throws when an item is made.
    const Noted = Form.group({
      fields: { note: Form.field(Schema.String, { initial: "", optional: true }) },
    });
    class Notes extends Form.Class({
      name: "notes",
      fields: { notes: Form.list(loose(Noted)) },
    }) {}
    const form = Notes.make(realm);
    expect(thrownCode(() => form.fields.notes.add())).toBe("sorus-form/rules-incomplete");
    expect(thrownCode(() => loose(Form.Class)({ name: "x", fields: {} }, { disabled: {} }))).toBe(
      "sorus-form/unknown-key",
    );
  });
});

describe("$initial", () => {
  const make = (local: Realm = realm) => {
    const $quote = Box.make(local, "100");
    class Order extends Form.Class({
      name: "order",
      dependencies: Form.dependencies<{ readonly $quote: Box<string> }>(),
      fields: { stop: Form.field(Schema.NumberFromString) },
    }) {
      readonly rules = Form.rules(this, { stop: { $initial: this.dependencies.$quote } });
    }
    return { form: Order.make(local, {}, { $quote }), $quote };
  };
  const quote = ($quote: Box<string>, value: string, local: Realm = realm) =>
    Realm.update(local, (_read, write) => {
      write($quote, value);
      return undefined;
    });

  test("the baseline follows its computed value until the user changes the field", () => {
    const { form, $quote } = make();
    const stop = form.fields.stop;
    expect(peek(stop.$value)).toBe("100");
    quote($quote, "110");
    expect(peek(stop.$value)).toBe("110");
    expect(peek(stop.$initial)).toBe("110");
    expect(peek(stop.$isDirty)).toBe(false);
    stop.change("95");
    quote($quote, "120");
    expect(peek(stop.$value)).toBe("95");
    expect(peek(stop.$initial)).toBe("120");
    expect(peek(stop.$isDirty)).toBe(true);
  });

  test("reset returns to the computed value; a new baseline throws", () => {
    const { form, $quote } = make();
    form.fields.stop.change("95");
    form.fields.stop.reset();
    quote($quote, "130");
    expect(peek(form.fields.stop.$value)).toBe("130");
    expect(thrownCode(() => form.fields.stop.reset("1"))).toBe("sorus-form/initial-derived");
    expect(thrownCode(() => form.reset({ stop: "1" }))).toBe("sorus-form/initial-derived");
  });

  test("a default lands in the update that changes what it reads: a watch sees it once", () => {
    const { form, $quote } = make();
    using recording = record(realm, (read) => read(form.fields.stop.$output));
    quote($quote, "140");
    expect(recording.values).toEqual([140]);
  });

  test("an autorun and a derived value follow it, in another realm too", () => {
    const other = Realm.make();
    const { form, $quote } = make(other);
    const seen: Array<string> = [];
    using _ = held(
      Realm.autorun(other, (read) => {
        seen.push(read(form.fields.stop.$value));
        return undefined;
      }),
    );
    const $double = Computed.make(other, (read) => (read(form.fields.stop.$output) ?? 0) * 2);
    quote($quote, "7", other);
    expect(seen).toEqual(["100", "7"]);
    expect(peek($double)).toBe(14);
  });
});

describe("a refetch through encode", () => {
  interface Saved {
    readonly name: string;
    readonly amount: number;
    readonly country: string;
    readonly bank: { readonly account: string; readonly code: string };
  }
  const make = () => {
    const local = Realm.make();
    const $defaultCountry = Box.make(local, "de");
    const $bankCode = Box.make(local, "B1");
    class Beneficiary extends Form.Class({
      name: "beneficiary",
      dependencies: Form.dependencies<{
        readonly $defaultCountry: Box<string>;
        readonly $bankCode: Box<string>;
      }>(),
      fields: {
        name: Form.field(Schema.String, { initial: "A" }),
        amount: Form.field(Form.NumberInput, { initial: "15" }),
        country: Form.field(Schema.String),
        bank: Form.group({
          fields: {
            account: Form.field(Schema.String, { initial: "" }),
            code: Form.field(Schema.String),
          },
        }),
      },
    }) {
      readonly rules = Form.rules(this, {
        country: { $initial: this.dependencies.$defaultCountry },
        bank: { fields: { code: { $initial: this.dependencies.$bankCode } } },
      });
    }
    const form = Beneficiary.make(local, {}, { $defaultCountry, $bankCode });
    const set = (box: Box<string>, value: string) =>
      Realm.update(local, (_read, write) => {
        write(box, value);
        return undefined;
      });
    return { form, $defaultCountry, set };
  };
  const saved: Saved = { name: "B", amount: 20, country: "fr", bank: { account: "1", code: "C" } };

  test("reset(encode(saved), { keepDirty }) takes the record; a $initial field follows its value", () => {
    const { form, $defaultCountry, set } = make();
    form.reset(form.encode(saved), { keepDirty: true });
    expect(peek(form.fields.name.$value)).toBe("B");
    expect(peek(form.fields.amount.$value)).toBe("20");
    expect(peek(form.fields.country.$value)).toBe("de");
    expect(peek(form.fields.bank.$value)).toEqual({ account: "1", code: "B1" });
    expect(peek(form.$isDirty)).toBe(false);
    set($defaultCountry, "it");
    expect(peek(form.fields.country.$value)).toBe("it");
  });

  test("encode leaves out every field whose rules give $initial, in a nested group too", () => {
    const { form } = make();
    const record = form.encode(saved);
    expect(Object.hasOwn(record, "country")).toBe(false);
    expect(Object.hasOwn(record.bank ?? {}, "code")).toBe(false);
    // A nested group's record is typed whole; at run time it leaves the key out too.
    expect(record as unknown).toEqual({ name: "B", amount: "20", bank: { account: "1" } });
  });

  test("keepDirty keeps the user's edit of a $initial field; a plain reset follows again", () => {
    const { form, $defaultCountry, set } = make();
    form.fields.country.change("x");
    form.reset(form.encode(saved), { keepDirty: true });
    expect(peek(form.fields.country.$value)).toBe("x");
    form.reset(form.encode(saved));
    expect(peek(form.fields.country.$value)).toBe("de");
    set($defaultCountry, "it");
    expect(peek(form.fields.country.$value)).toBe("it");
  });

  test("a list encodes through the item it holds; with no item held, it throws", () => {
    const local = Realm.make();
    const $currency = Box.make(local, "EUR");
    const Line = Form.group(
      {
        dependencies: Form.dependencies<{ readonly $currency: Box<string> }>(),
        fields: {
          sku: Form.field(Schema.String, { initial: "" }),
          currency: Form.field(Schema.String),
        },
      },
      ({ dependencies }) => ({
        currency: { $initial: dependencies.$currency },
      }),
    );
    class Lines extends Form.Class({
      name: "lines",
      dependencies: Form.dependencies<{ readonly $currency: Box<string> }>(),
      fields: { lines: Form.list(Line) },
    }) {}
    const held = Lines.make(local, {}, { $currency });
    held.fields.lines.add();
    const two = [
      { sku: "b", currency: "USD" },
      { sku: "c", currency: "GBP" },
    ];
    held.reset(held.encode({ lines: two }));
    expect(peek(held.fields.lines.$value)).toEqual([
      { sku: "b", currency: "EUR" },
      { sku: "c", currency: "EUR" },
    ]);
    // Open limit: a list holding no item encodes every key of the record.
    held.fields.lines.change([]);
    held.reset({ lines: [] });
    expect(thrownCode(() => held.reset(held.encode({ lines: two })))).toBe(
      "sorus-form/initial-derived",
    );
  });
});

describe("$output", () => {
  test("reads the decoded value while included and the schemas accept the input", () => {
    class Amounts extends Form.Class({
      name: "amounts",
      fields: {
        enabled: Form.field(Schema.Boolean, { initial: true }),
        amount: Form.field(Form.NumberInput, { initial: "2", optional: true }),
        pair: Form.group({
          fields: {
            left: Form.field(Required, { initial: "" }),
            right: Form.field(Schema.String, { initial: "r" }),
          },
        }),
      },
    }) {
      readonly rules = Form.rules(this, {
        amount: { $isIncluded: this.fields.enabled.$value },
      });
    }
    const form = Amounts.make(realm);
    expect(peek(form.fields.amount.$output)).toBe(2);
    form.fields.amount.change("x");
    expect(peek(form.fields.amount.$output)).toBeUndefined();
    form.fields.amount.change("3");
    form.fields.enabled.change(false);
    expect(peek(form.fields.amount.$output)).toBeUndefined();
    expect(peek(form.fields.pair.$output)).toBeUndefined();
    form.fields.pair.fields.left.change("l");
    expect(peek(form.fields.pair.$output)).toEqual({ left: "l", right: "r" });
    expect(peek(form.$output)).toEqual({ enabled: false, pair: { left: "l", right: "r" } });
  });

  test("a rule's issues are read only while the schemas accept the input", () => {
    let runs = 0;
    class Gate extends Form.Class({
      name: "gate",
      fields: { a: Form.field(Required, { initial: "" }) },
    }) {
      readonly rules = Form.rules(this, {
        a: {
          $issues: Computed.make(this.realm, (read) => {
            runs += 1;
            return read(this.fields.a.$output) === "bad" ? ["bad"] : [];
          }),
        },
      });
    }
    const form = Gate.make(realm);
    expect(codes(peek(form.fields.a.$issues))).toEqual(["required"]);
    expect(runs).toBe(0);
    form.fields.a.change("bad");
    expect(codes(peek(form.fields.a.$issues))).toEqual(["bad"]);
  });
});

describe("groups", () => {
  const Line = Form.group(
    {
      dependencies: Form.dependencies<{ readonly $stock: Box<number> }>(),
      fields: { sku: Blank, quantity: Form.field(Schema.NumberFromString, { initial: "1" }) },
    },
    (group) => ({
      quantity: {
        $issues: Computed.make(group.realm, (read) => {
          const quantity = read(group.fields.quantity.$output);
          return quantity !== undefined && quantity > read(group.dependencies.$stock)
            ? [{ code: "out_of_stock", params: { available: read(group.dependencies.$stock) } }]
            : [];
        }),
      },
    }),
  );

  class Invoice extends Form.Class({
    name: "invoice",
    dependencies: Form.dependencies<{ readonly $stock: Box<number> }>(),
    fields: {
      first: Line,
      delivery: Form.group({
        fields: { country: Form.field(Schema.String, { initial: "DE" }), postal: Blank },
      }),
      lines: Form.list(Line, { key: (line) => line.sku, initial: [{ sku: "B", quantity: "2" }] }),
      tags: Form.list(Name, { initial: ["new"] }),
    },
  }) {
    readonly rules = Form.rules(this, {
      delivery: {
        fields: {
          postal: {
            // A group its holder rules reads the holder's other parts.
            $issues: Computed.make(this.realm, (read) =>
              read(this.fields.delivery.fields.country.$value) === "DE" &&
              read(this.fields.delivery.fields.postal.$value).length !== 5
                ? ["postal"]
                : [],
            ),
          },
        },
      },
    });
  }
  test("a group with its own rules starts where its fields declare; the holder's make moves any part", () => {
    const form = Invoice.make(realm, { first: { sku: "A" } }, { $stock: Box.make(realm, 5) });
    expect(peek(form.fields.first.$value)).toEqual({ sku: "A", quantity: "1" });
    expect(peek(form.fields.first.$isDirty)).toBe(false);
    form.fields.first.fields.quantity.change("9");
    expect(peek(form.fields.first.fields.quantity.$issues)).toEqual([
      { path: [], code: "out_of_stock", params: { available: 5 } },
    ]);
  });

  test("a group its holder rules reads the holder's body", () => {
    const form = Invoice.make(realm, { first: { sku: "A" } }, { $stock: Box.make(realm, 5) });
    expect(codes(peek(form.fields.delivery.fields.postal.$issues))).toEqual(["postal"]);
    form.fields.delivery.fields.postal.change("10115");
    expect(peek(form.fields.delivery.$isValid)).toBe(true);
  });

  test("each list item runs the item's rules function; add starts one from the declaration", () => {
    const $stock = Box.make(realm, 5);
    const form = Invoice.make(realm, { first: { sku: "A" } }, { $stock });
    const lines = form.fields.lines;
    expect(peek(lines.$value)).toEqual([{ sku: "B", quantity: "2" }]);
    const key = lines.add();
    expect(peek(lines.$value)).toEqual([
      { sku: "B", quantity: "2" },
      { sku: "", quantity: "1" },
    ]);
    const item = peek(lines.$items).find((entry) => entry.key === key);
    item?.part.fields.quantity.change("8");
    expect(codes(peek(lines.$issues))).toEqual(["out_of_stock"]);
    Realm.update(realm, (_read, write) => {
      write($stock, 10);
      return undefined;
    });
    expect(peek(lines.$issues)).toEqual([]);
    form.reset();
    expect(peek(lines.$value)).toEqual([{ sku: "B", quantity: "2" }]);
  });

  test("a list of fields with no declared start takes each item's input; one with none throws", () => {
    const form = Invoice.make(realm, { first: { sku: "A" } }, { $stock: Box.make(realm, 5) });
    form.fields.tags.add("sale");
    expect(peek(form.fields.tags.$value)).toEqual(["new", "sale"]);
    expect(thrownCode(() => loose(form.fields.tags).add())).toBe("sorus-form/start-missing");
  });

  test("a group's rules function that gives no start to a field with none throws when the group is made", () => {
    const Partial = Form.group(
      { fields: { a: Name, b: Name } },
      loose(() => ({ a: { $initial: Box.make(realm, "") } })),
    );
    class Holder extends Form.Class({ name: "holder", fields: { partial: Partial } }) {}
    expect(thrownCode(() => Holder.make(realm))).toBe("sorus-form/start-missing");
  });

  test("a group its holder rules with no start for a field, or a ruled group given fields, throws", () => {
    class NoStart extends Form.Class({
      name: "no-start",
      fields: { section: Form.group({ fields: { a: Name } }) },
    }) {}
    expect(thrownCode(() => loose(NoStart).make(realm, { section: {} }))).toBe(
      "sorus-form/start-missing",
    );
    class Both extends Form.Class({
      name: "both",
      dependencies: Form.dependencies<{ readonly $stock: Box<number> }>(),
      fields: { line: Line },
    }) {
      readonly rules = Form.rules(this, loose({ line: { fields: { sku: {} } } }));
    }
    expect(thrownCode(() => Both.make(realm, {}, { $stock: Box.make(realm, 1) }))).toBe(
      "sorus-form/unknown-key",
    );
  });
});

describe("Form.checkEffect", () => {
  const Accounts = (taken: ReadonlySet<string>, calls: Array<string>) => ({
    emailTaken: (email: string) =>
      Effect.sync(() => {
        calls.push(email);
        return taken.has(email);
      }).pipe(Effect.delay("5 millis")),
  });
  type Accounts = ReturnType<typeof Accounts>;

  class SignUp extends Form.Class({
    name: "sign-up",
    dependencies: Form.dependencies<Accounts>(),
    fields: { email: Form.field(Required, { initial: "" }) },
  }) {
    readonly rules = Form.rules(this, {
      email: {
        $issues: Form.checkEffect(
          this.fields.email,
          (email) =>
            this.dependencies
              .emailTaken(email)
              .pipe(Effect.map((taken) => (taken ? ["taken"] : []))),
          { debounce: "1 millis" },
        ),
      },
    });
  }

  test("runs for the field's output while observed, counts in $isValidating, and lands its issues", async () => {
    using local = testRealm();
    const calls: Array<string> = [];
    const form = SignUp.make(local, {}, Accounts(new Set(["a@b"]), calls));
    form.fields.email.change("a@b");
    const exit = await Effect.runPromiseExit(form.submit());
    expect(Exit.isFailure(exit)).toBe(true);
    expect(calls).toEqual(["a@b"]);
    expect(codes(peek(form.fields.email.$issues))).toEqual(["taken"]);
    form.fields.email.change("c@d");
    const release = Source.observe(form.fields.email.$issues);
    expect(peek(form.fields.email.$isValidating)).toBe(true);
    await sleep(30);
    expect(peek(form.fields.email.$isValidating)).toBe(false);
    expect(peek(form.fields.email.$issues)).toEqual([]);
    release();
  });

  test("does not run while $output reads undefined", async () => {
    const calls: Array<string> = [];
    const form = SignUp.make(realm, {}, Accounts(new Set(), calls));
    await Effect.runPromiseExit(form.submit());
    expect(calls).toEqual([]);
  });

  test("placed under another part, never placed, or made after the rules, it throws", () => {
    class Elsewhere extends Form.Class({ name: "elsewhere", fields: { a: Blank, b: Blank } }) {
      readonly rules = Form.rules(this, {
        b: { $issues: Form.checkEffect(this.fields.a, () => Effect.succeed([])) },
      });
    }
    expect(thrownCode(() => Elsewhere.make(realm))).toBe("sorus-form/check-effect-unplaced");
    class Unplaced extends Form.Class({ name: "unplaced", fields: { a: Blank } }) {
      readonly $check = Form.checkEffect(this.fields.a, () => Effect.succeed([]));
      readonly rules = Form.rules(this, {});
    }
    expect(thrownCode(() => Unplaced.make(realm))).toBe("sorus-form/check-effect-unplaced");
    class Late extends Form.Class({ name: "late", fields: { a: Blank } }) {
      readonly rules = Form.rules(this, {});
      late() {
        return Form.checkEffect(this.fields.a, () => Effect.succeed([]));
      }
    }
    expect(thrownCode(() => Late.make(realm).late())).toBe("sorus-form/check-effect-unplaced");
  });
});

describe("in the realm", () => {
  test("Form.rules inside a running update joins it", () => {
    const $locked = Box.make(realm, true);
    class Nested extends Form.Class({
      name: "nested",
      fields: { a: Form.field(Schema.String, { initial: "x" }) },
    }) {
      readonly rules = Form.rules(this, { a: { $isDisabled: $locked } });
    }
    let made: Nested | undefined;
    Realm.update(realm, () => {
      made = Nested.make(realm);
      return undefined;
    });
    expect(peek((made as Nested).fields.a.$value)).toBe("x");
    expect(peek((made as Nested).fields.a.$isDisabled)).toBe(true);
  });

  test("a rule may hand over a box as its computed value", () => {
    const $locked = Box.make(realm, false);
    class Locked extends Form.Class({
      name: "locked",
      fields: { a: Form.field(Schema.Boolean, { initial: false }) },
    }) {
      readonly rules = Form.rules(this, { a: { $isDisabled: $locked } });
    }
    const form = Locked.make(realm);
    Realm.update(realm, (_read, write) => {
      write($locked, true);
      return undefined;
    });
    expect(peek(form.fields.a.$isDisabled)).toBe(true);
  });

  test("a body member named $entry or ruled does not shadow what the kit keeps", () => {
    class Shadowing extends Form.Class({
      name: "shadowing",
      fields: { a: Form.field(Schema.String, { initial: "x" }) },
    }) {
      readonly $entry = Computed.make(this.realm, (read) => read(this.fields.a.$value));
      readonly ruled = "mine";
      readonly rules = Form.rules(this, {});
    }
    const form = Shadowing.make(realm);
    expect(peek(form.$entry)).toBe("x");
    expect(form.ruled).toBe("mine");
    expect(peek(form.fields.a.$isIncluded)).toBe(true);
    expect(peek(form.$isValid)).toBe(true);
  });
});
