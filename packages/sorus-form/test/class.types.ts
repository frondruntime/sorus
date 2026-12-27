/**
 * Type contract for `Form.Class`, `Form.rules`, `Form.group`, and
 * `Form.list`, checked by `bun run typecheck`. Each `@ts-expect-error` is a
 * mistake the type checker must refuse at its own line; the rest must
 * compile with no annotation in an entry.
 */

import { Computed, type Read, type Realm, Source } from "@frondruntime/sorus";
import { Effect, Schema } from "effect";
import {
  Form,
  type FormInvalidError,
  type FormRejectedError,
  type FormSubmittingError,
} from "../src/index.ts";

declare const realm: Realm;
declare const $last: Computed<number>;

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const expectType = <T extends true>(_proof?: T): void => undefined;

const Amount = Schema.NumberFromString;

// A group with its own rules: reused, and the item of a list. Its fields
// declare their starts; its entries read its own parts, typed from its
// declaration.
const Leg = Form.group(
  {
    fields: {
      side: Form.field(Schema.Literals(["buy", "sell"]), { initial: "buy" }),
      size: Form.field(Amount, { initial: "" }),
    },
  },
  (group) => ({
    size: {
      $isDisabled: Computed.make(group.realm, (read) => read(group.fields.side.$value) === "sell"),
    },
  }),
);

class Ticket extends Form.Class({
  name: "ticket",
  dependencies: Form.dependencies<{ readonly $last: Computed<number> }>(),
  fields: {
    type: Form.field(Schema.Literals(["limit", "market"]), { initial: "limit" }),
    price: Form.field(Amount, { optional: true }),
    amount: Form.field(Amount, { initial: "", normalize: (input) => input.trim() }),
    legs: Form.list(Leg),
  },
}) {
  readonly rules = Form.rules(this, {
    price: {
      $isIncluded: Computed.make(this.realm, (read) => read(this.fields.type.$value) === "limit"),
    },
    amount: {
      $issues: Computed.make(this.realm, (read) => {
        // $output reads undefined until the part decodes: an entry handles it.
        const amount = read(this.fields.amount.$output);
        const price = read(this.fields.price.$output) ?? read(this.dependencies.$last);
        return amount !== undefined && amount * price > 1000 ? ["too_large"] : [];
      }),
    },
  });
}

// price declares no start: make gives it, read from the dependencies.
const ticket = Ticket.make(realm, { price: String(Source.peek($last)) }, { $last });

expectType<Equal<typeof ticket.fields.type.$value, Computed<"limit" | "market">>>();
expectType<Equal<typeof ticket.fields.amount.$output, Computed<number | undefined>>>();
// The member is the entries as given: each rule keeps the type its entry answers.
expectType<Equal<typeof ticket.rules.amount.$issues, Computed<string[]>>>();
// `ReturnType` would read the last overload of `submit`, the one with a run.
const ticketSubmit = ticket.submit();
expectType<
  Equal<
    typeof ticketSubmit,
    Effect.Effect<
      {
        readonly type: "limit" | "market";
        readonly amount: number;
        readonly legs: ReadonlyArray<{ readonly side: "buy" | "sell"; readonly size: number }>;
        readonly price?: number;
      },
      FormInvalidError | FormSubmittingError
    >
  >
>();
// A run can be rejected: its submit adds FormRejectedError; submit() never runs one.
const ticketRun = ticket.submit(() => Effect.succeed(1 as const));
expectType<
  Equal<
    typeof ticketRun,
    Effect.Effect<1, FormInvalidError | FormRejectedError | FormSubmittingError, never>
  >
>();
ticket.fields.legs.add();
ticket.fields.legs.add({ side: "sell", size: "1" });
// @ts-expect-error an item's input is the group's record of inputs
ticket.fields.legs.add({ side: "short", size: "1" });
// @ts-expect-error a group's change takes inputs, not decoded values
ticket.change({ amount: 5 });
// @ts-expect-error make takes the dependencies the class declares
Ticket.make(realm, { price: "1" });
// @ts-expect-error price declares no start: make gives it
Ticket.make(realm, {}, { $last });
// @ts-expect-error the old boolean names are gone
void ticket.$valid;
// @ts-expect-error the old member is gone
void ticket.state;

class Plain extends Form.Class({
  name: "plain",
  fields: {
    name: Form.field(Schema.String, { initial: "" }),
    tags: Form.list(Form.field(Schema.String)),
  },
}) {}
const plain = Plain.make(realm);
// @ts-expect-error a form with no dependencies takes none
Plain.make(realm, {}, {});
// A list of fields whose item declares no start takes the item's input.
plain.fields.tags.add("new");
// @ts-expect-error add on a list of fields with no start takes the field's input
plain.fields.tags.add();

class Mapped extends Form.Class({
  name: "mapped",
  fields: { from: Form.field(Amount, { initial: "1" }), to: Form.field(Amount, { initial: "2" }) },
  schema: (struct) =>
    struct.check(
      Schema.makeFilter(({ from, to }) =>
        to > from ? undefined : { path: ["to"], issue: "order" },
      ),
    ),
}) {}
const mappedSubmit = Mapped.make(realm).submit();
expectType<
  Equal<
    typeof mappedSubmit,
    Effect.Effect<
      { readonly from: number; readonly to: number },
      FormInvalidError | FormSubmittingError
    >
  >
>();

// A group names the dependencies its rules read; a form that does not give
// them does not compile, at any depth.
interface Catalog {
  readonly has: (sku: string) => boolean;
}
const Line = Form.group(
  {
    dependencies: Form.dependencies<{ readonly catalog: Catalog }>(),
    fields: { sku: Form.field(Schema.String, { initial: "" }) },
  },
  (group) => ({
    sku: {
      $issues: Computed.make(group.realm, (read) => {
        const sku = read(group.fields.sku.$output);
        return sku === undefined || group.dependencies.catalog.has(sku) ? [] : ["sku_unknown"];
      }),
    },
  }),
);
const Wrap = Form.group(
  {
    dependencies: Form.dependencies<{ readonly catalog: Catalog }>(),
    fields: { line: Line },
  },
  () => ({}),
);
Form.Class({
  name: "fits",
  dependencies: Form.dependencies<{ readonly catalog: Catalog; readonly currency: string }>(),
  fields: { lines: Form.list(Line), wrap: Wrap },
});
Form.Class({
  name: "no-catalog",
  // @ts-expect-error the form gives no catalog
  fields: { lines: Form.list(Line) },
});
Form.Class({
  name: "other",
  dependencies: Form.dependencies<{ readonly currency: string }>(),
  // @ts-expect-error the form gives other dependencies
  fields: { wrap: Wrap },
});
Form.group({
  // @ts-expect-error a group nesting the line names the catalog too
  fields: { line: Line },
});

// An Effect check: one field's output, placed as that field's $issues.
interface Accounts {
  readonly emailTaken: (email: string) => Effect.Effect<boolean, "Offline">;
}
class SignUp extends Form.Class({
  name: "sign-up",
  dependencies: Form.dependencies<Accounts>(),
  fields: {
    email: Form.field(Schema.String, { initial: "" }),
    password: Form.field(Schema.String, { initial: "" }),
    confirm: Form.field(Schema.String, { initial: "" }),
  },
}) {
  readonly rules = Form.rules(this, {
    email: {
      $issues: Form.checkEffect(
        this.fields.email,
        (email) =>
          this.dependencies.emailTaken(email).pipe(Effect.map((taken) => (taken ? ["taken"] : []))),
        { debounce: "300 millis" },
      ),
    },
    confirm: {
      $issues: Computed.make(this.realm, (read) =>
        read(this.fields.confirm.$value) === read(this.fields.password.$value) ? [] : ["mismatch"],
      ),
    },
  });
}
void SignUp;

// $dirtyDecoded: a record of the dirty parts, a group with no schema in part,
// a group with a schema and a list whole.
class Patch extends Form.Class({
  name: "patch",
  fields: {
    name: Form.field(Schema.String, { initial: "" }),
    size: Form.group({ fields: { width: Form.field(Amount, { initial: "1" }) } }),
    tags: Form.list(Form.field(Schema.String)),
  },
}) {}
expectType<
  Equal<
    typeof Patch.prototype.$dirtyDecoded,
    Computed<
      | {
          readonly name?: string;
          readonly size?: { readonly width?: number };
          readonly tags?: ReadonlyArray<string>;
        }
      | undefined
    >
  >
>();
expectType<
  Equal<
    typeof Mapped.prototype.$dirtyDecoded,
    Computed<{ readonly from: number; readonly to: number } | undefined>
  >
>();

// at(path) answers any part, narrowed by kind.
const found = Patch.make(realm).at(["size", "width"]);
if (found?.kind === "field") {
  expectType<Equal<typeof found.$value, Computed<unknown>>>();
}

// A start is an input: a number field's start is its text.
Form.field(Form.NumberInput, {
  // @ts-expect-error: 3 is the decoded value; the declared start is the input.
  initial: 3,
});
class Start extends Form.Class({
  name: "start",
  fields: { quantity: Form.field(Form.NumberInput) },
}) {}
// @ts-expect-error: 3 is the decoded value; `Schema.encodeSync(Form.NumberInput)(3)` gives the input.
Start.make(realm, { quantity: 3 });
const encoded = Start.make(realm, { quantity: Schema.encodeSync(Form.NumberInput)(3) });
// A field's encode gives the input another form starts from.
Start.make(realm, { quantity: encoded.fields.quantity.encode(3) });

// A derived baseline, and a group its holder rules, two levels deep.
interface Saved {
  readonly customer: string;
  readonly country: "" | "DE" | "US";
}
const Country = Schema.Literals(["", "DE", "US"]).pipe(
  Schema.check(Schema.makeFilter((country) => (country === "" ? "required" : undefined))),
);
class Invoice extends Form.Class({
  name: "invoice",
  dependencies: Form.dependencies<{
    readonly catalog: Catalog;
    readonly $isLocked: Computed<boolean>;
    readonly $saved: Computed<Saved>;
    readonly $suggested: Computed<string>;
  }>(),
  fields: {
    customer: Form.field(Schema.String),
    reference: Form.field(Schema.String),
    delivery: Form.group({
      optional: true,
      fields: {
        country: Form.field(Country),
        postalCode: Form.field(Schema.String, { initial: "" }),
        express: Form.group({
          fields: { enabled: Form.field(Schema.Boolean, { initial: false }) },
        }),
      },
    }),
    first: Line,
    lines: Form.list(Line, { key: (line) => line.sku }),
  },
}) {
  readonly $needsDelivery = Computed.make(
    this.realm,
    (read) => read(this.fields.lines.$value).length > 0,
  );

  readonly rules = Form.rules(this, {
    reference: { $initial: this.dependencies.$suggested },
    delivery: {
      $isIncluded: this.$needsDelivery,
      fields: {
        postalCode: {
          $issues: Computed.make(this.realm, (read) =>
            read(this.fields.delivery.fields.country.$output) === "DE" &&
            read(this.fields.delivery.fields.postalCode.$value).length !== 5
              ? ["postal_code"]
              : [],
          ),
        },
      },
    },
    first: { $isDisabled: this.dependencies.$isLocked },
    lines: { $isDisabled: this.dependencies.$isLocked },
  });
}
declare const invoiceDependencies: {
  readonly catalog: Catalog;
  readonly $isLocked: Computed<boolean>;
  readonly $saved: Computed<Saved>;
  readonly $suggested: Computed<string>;
};
// The saved record, read once: the baseline does not follow it.
const saved = Source.peek(invoiceDependencies.$saved);
const invoiceStart = {
  customer: saved.customer,
  delivery: { country: saved.country },
  first: { sku: "A" },
};
const invoice = Invoice.make(realm, invoiceStart, invoiceDependencies);
// @ts-expect-error reference's rules give $initial: make takes no start for it
Invoice.make(realm, { ...invoiceStart, reference: "R" }, invoiceDependencies);
// @ts-expect-error country declares no start: the holder's make record gives it
Invoice.make(realm, { ...invoiceStart, delivery: {} }, invoiceDependencies);
void invoice.submit((output) => {
  const country: "" | "DE" | "US" | undefined = output.delivery?.country;
  const express: boolean | undefined = output.delivery?.express.enabled;
  const sku: string | undefined = output.lines[0]?.sku;
  void country;
  void express;
  void sku;
  return Effect.succeed("saved");
});

// ---------------------------------------------------------------------------
// Deliberate mistakes, from the types-only stub. Each line below must fail.
const Count = Schema.NumberFromString;
const Direction = Schema.Literals(["long", "short"]);
const yes = Computed.make(realm, () => true);
const one = Computed.make(realm, () => "1");
const Ruled = Form.group({ fields: { c: Form.field(Schema.String, { initial: "" }) } }, () => ({}));
// A group its holder rules, with a part that must have rules and a field with no start.
const Section = Form.group({
  fields: {
    d: Form.field(Schema.String, { initial: "" }),
    e: Form.field(Count, { initial: "", optional: true }),
    f: Form.field(Schema.String),
  },
});
const M = {
  name: "m",
  fields: {
    a: Form.field(Count, { initial: "" }),
    b: Form.field(Count, { initial: "", optional: true }),
    n: Form.field(Count),
    side: Form.field(Direction, { initial: "long" }),
    g: Ruled,
    s: Section,
    l: Form.list(Ruled),
  },
} as const;
const good = {
  b: { $isIncluded: yes },
  s: { fields: { e: { $isIncluded: yes } } },
} as const;
const start = { n: "", s: { f: "" } } as const;

export class NoRules extends Form.Class(M) {}
// @ts-expect-error M1 a form with an optional part and no `rules` member
NoRules.make(realm, start);
export class Misnamed extends Form.Class(M) {
  readonly rule = Form.rules(this, good);
}
// @ts-expect-error M2 the member under another name
Misnamed.make(realm, start);
// @ts-expect-error M3 `new` on the answer of Form.Class itself
const direct = new (Form.Class(M))(realm);
const m4 = Form.group({
  fields: { c: Form.field(Schema.String) },
  // @ts-expect-error M4 `initial` in a group's declaration: its fields declare their own
  initial: { c: "" },
});
const m5 = Form.list(
  // @ts-expect-error M5 a list of a group whose part must have rules, with no rules function
  Section,
);
const m6 = Form.group(
  { fields: { c: Form.field(Schema.String), d: Form.field(Schema.String) } },
  // @ts-expect-error M6 a group's rules function that gives one field with no start no $initial
  () => ({ c: { $initial: one } }),
);
// @ts-expect-error M7 a group's rules function that gives a field no start
const m7 = Form.group({ fields: { c: Form.field(Schema.String) } }, () => ({ c: {} }));
// @ts-expect-error M8 a declared normalize of the wrong type: the input is a string
const m8 = Form.field(Count, { normalize: (input: number) => input });
// @ts-expect-error M9 make with no dependencies on a form that declares them
const m9 = Invoice.make(realm, invoiceStart);
// @ts-expect-error M12 a declared `initial` of the wrong type: the input is a string
const m12 = Form.field(Count, { initial: 1 });
// @ts-expect-error M13 a declared `initial` outside the input's literals
const m13 = Form.field(Direction, { initial: "up" });
void direct;
void m4;
void m5;
void m6;
void m7;
void m8;
void m9;
void m12;
void m13;

export class Follows extends Form.Class(M) {
  readonly rules = Form.rules(this, { ...good, n: { $initial: one } });
}
Follows.make(realm, { s: { f: "" } });
// @ts-expect-error M35 a start for a field whose rules give $initial
Follows.make(realm, { n: "", s: { f: "" } });

export class Mistakes extends Form.Class(M) {
  readonly rules = Form.rules(this, good);
  // @ts-expect-error M11 `initial` in rules: a start is declared or given to make
  readonly s11 = Form.rules(this, { ...good, a: { initial: "" } });
  // @ts-expect-error M14 `$initial` of the wrong type
  readonly s14 = Form.rules(this, { ...good, a: { $initial: yes } });
  // @ts-expect-error M15 a function where a computed value goes
  readonly s15 = Form.rules(this, { ...good, a: { $initial: (read: Read) => read(one) } });
  // @ts-expect-error M16 a part that must have rules with no entry
  readonly s16 = Form.rules(this, { b: good.b });
  // @ts-expect-error M17 an entry for a part the form does not declare
  readonly s17 = Form.rules(this, { ...good, nope: {} });
  // @ts-expect-error M18 an optional part with no $isIncluded
  readonly s18 = Form.rules(this, { ...good, b: {} });
  // @ts-expect-error M19 $isIncluded on a part that is not optional
  readonly s19 = Form.rules(this, { ...good, a: { $isIncluded: yes } });
  // @ts-expect-error M20 a misspelled key
  readonly s20 = Form.rules(this, { ...good, a: { $isDisbled: yes } });
  readonly s21 = Form.rules(this, {
    ...good,
    // @ts-expect-error M21 $issues that answers one issue, not an array
    a: { $issues: Computed.make(this.realm, () => "x") },
  });
  // @ts-expect-error M22 a group its holder rules, with a part that must have rules, and no `fields`
  readonly s22 = Form.rules(this, { ...good, s: {} });
  // @ts-expect-error M23 a nested part that must have rules with no entry
  readonly s23 = Form.rules(this, { ...good, s: { fields: {} } });
  // @ts-expect-error M25 `initial` on a group its holder rules: each field declares its own
  readonly s25 = Form.rules(this, { ...good, s: { initial: { d: "" }, fields: good.s.fields } });
  // @ts-expect-error M26 `fields` on a group with its own rules
  readonly s26 = Form.rules(this, { ...good, g: { fields: { c: {} } } });
  // @ts-expect-error M28 `$initial` on a group
  readonly s28 = Form.rules(this, { ...good, g: { $initial: yes } });
  // @ts-expect-error M29 `initial` in a list's rules: the list declares it, or make gives it
  readonly s29 = Form.rules(this, { ...good, l: { initial: [] } });
  readonly s31 = Form.rules(this, {
    ...good,
    // @ts-expect-error M31 normalize on a group
    g: { normalize: (_read: Read, input: unknown) => input },
  });
  // @ts-expect-error M32 a member handed over above its declaration
  readonly s32 = Form.rules(this, { ...good, a: { $isDisabled: this.$below } });
  readonly $below = Computed.make(this.realm, () => true);
  // @ts-expect-error M33 the old wrapper
  readonly s33 = Form.rules(this, { initial: () => ({}), fields: good });
  // @ts-expect-error M34 the old member's call is gone
  readonly state = Form.state(this, good);
  // @ts-expect-error the old per-rule constructor is gone
  readonly check = Form.check;
}
Mistakes.make(realm, start);
// @ts-expect-error M10 a field with no declared start, no `$initial`, and no start in make
Mistakes.make(realm, { s: { f: "" } });
// @ts-expect-error M24 a nested field with no declared start and no start in make
Mistakes.make(realm, { n: "", s: {} });
// @ts-expect-error M27 a group's start naming a part it does not hold
Mistakes.make(realm, { ...start, g: { nope: "" } });
// @ts-expect-error M30 a list's start of the wrong item type
Mistakes.make(realm, { ...start, l: [{ c: 1 }] });

// @ts-expect-error the old second argument of Form.Class is gone
Form.Class({ name: "rules", fields: { a: Form.field(Count) } }, { disabled: {} });
