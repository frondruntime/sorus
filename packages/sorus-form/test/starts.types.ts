/**
 * Type contract for starts and rules: what `make` takes, and what
 * `Form.rules` refuses, checked by `bun run typecheck`. Each
 * `@ts-expect-error` is a mistake the type checker must refuse at its own
 * line; the rest must compile with no annotation.
 */

import { type Box, Computed, type Realm } from "@frondruntime/sorus";
import { Schema } from "effect";
import { Form } from "../src/index.ts";

declare const realm: Realm;

interface Shop {
  readonly $staff: Box<boolean>;
  readonly $defaultCity: Box<string>;
}
declare const shop: Shop;

const Line = Form.group({
  fields: {
    sku: Form.field(Schema.String, { initial: "" }),
    quantity: Form.field(Form.NumberInput, { initial: "1" }),
  },
});

const Priced = Form.group(
  { fields: { sku: Form.field(Schema.String), price: Form.field(Form.NumberInput) } },
  (group) => ({
    sku: { $initial: Computed.make(group.realm, () => "") },
    price: { $initial: Computed.make(group.realm, () => "10") },
  }),
);

class SignIn extends Form.Class({
  name: "sign-in",
  fields: {
    email: Form.field(Schema.String),
    password: Form.field(Schema.String, { initial: "" }),
  },
}) {}

class Order extends Form.Class({
  name: "order",
  dependencies: Form.dependencies<Shop>(),
  fields: {
    customer: Form.field(Schema.String),
    note: Form.field(Schema.String, { initial: "", optional: true }),
    city: Form.field(Schema.String),
    address: Form.group({ fields: { street: Form.field(Schema.String) } }),
    lines: Form.list(Line, { initial: [{ sku: "a" }] }),
    priced: Form.list(Priced),
  },
}) {
  readonly rules = Form.rules(this, {
    note: { $isIncluded: Computed.make(this.realm, () => true) },
    city: { $initial: Computed.make(this.realm, (read) => read(this.dependencies.$defaultCity)) },
  });
}

export const starts = () => {
  SignIn.make(realm, { email: "" });
  SignIn.make(realm, { email: "", password: "x" });
  // @ts-expect-error email declares no start
  SignIn.make(realm);
  // @ts-expect-error email declares no start
  SignIn.make(realm, {});
  // @ts-expect-error a field's start is its input
  SignIn.make(realm, { email: 1 });
  // @ts-expect-error other is not a part
  SignIn.make(realm, { email: "", other: 1 });
  // @ts-expect-error make is the one door
  new SignIn(realm);

  const order = Order.make(realm, { customer: "Ada", address: { street: "Main" } }, shop);
  // A holder-ruled group's field with no start takes it from make.
  // @ts-expect-error street declares no start
  Order.make(realm, { customer: "Ada", address: {} }, shop);
  // @ts-expect-error customer declares no start
  Order.make(realm, { address: { street: "" } }, shop);
  // @ts-expect-error city's rules give $initial: make takes no start for it
  Order.make(realm, { customer: "Ada", address: { street: "" }, city: "x" }, shop);
  // @ts-expect-error the dependencies are required
  Order.make(realm, { customer: "Ada", address: { street: "" } });

  // A list item starts from a partial record when its fields declare starts.
  order.fields.lines.add();
  order.fields.lines.add({ sku: "b" });
  order.fields.priced.add();
  Order.make(realm, { customer: "", address: { street: "" }, lines: [{}] }, shop);
};

export const rules = () => {
  class Wrong extends Form.Class({
    name: "wrong",
    fields: {
      a: Form.field(Schema.String, { initial: "" }),
      b: Form.field(Schema.String, { initial: "", optional: true }),
    },
  }) {
    readonly rules = Form.rules(this, {
      // @ts-expect-error a check answers issues, not a boolean
      a: { $issues: Computed.make(this.realm, () => true) },
      b: { $isIncluded: Computed.make(this.realm, () => true) },
    });
  }
  class Extra extends Form.Class({
    name: "extra",
    fields: { a: Form.field(Schema.String, { initial: "" }) },
  }) {
    readonly rules = Form.rules(this, {
      // @ts-expect-error c is not a part
      c: {},
    });
  }
  class ExtraBeside extends Form.Class({
    name: "extra-beside",
    fields: {
      a: Form.field(Schema.String, { initial: "" }),
      g: Form.group({ fields: { b: Form.field(Schema.String, { initial: "" }) } }),
    },
  }) {
    readonly rules = Form.rules(this, {
      a: {},
      // @ts-expect-error c is not a part, beside a part that is
      c: {},
      g: {
        fields: {
          b: {},
          // @ts-expect-error d is not a part of the group
          d: {},
        },
      },
    });
  }
  class Initial extends Form.Class({
    name: "initial",
    fields: { a: Form.field(Schema.String, { initial: "" }) },
  }) {
    readonly rules = Form.rules(this, {
      // @ts-expect-error a start is declared in the field or given to make
      a: { initial: "x" },
    });
  }
  class NotOptional extends Form.Class({
    name: "not-optional",
    fields: { a: Form.field(Schema.String, { initial: "" }) },
  }) {
    readonly rules = Form.rules(this, {
      // @ts-expect-error $isIncluded is only an optional part's
      a: { $isIncluded: Computed.make(this.realm, () => true) },
    });
  }
  class Missing extends Form.Class({
    name: "missing",
    fields: { b: Form.field(Schema.String, { initial: "", optional: true }) },
  }) {}
  // @ts-expect-error an optional part needs a rules member
  Missing.make(realm);
  class MissingEntry extends Form.Class({
    name: "missing-entry",
    fields: {
      a: Form.field(Schema.String, { initial: "" }),
      b: Form.field(Schema.String, { initial: "", optional: true }),
    },
  }) {
    // @ts-expect-error b must say when it is included
    readonly rules = Form.rules(this, { a: {} });
  }
  // A group with its own rules gives $initial to each field that declares no start.
  Form.group(
    { fields: { a: Form.field(Schema.String) } },
    // @ts-expect-error a declares no start, so its rules give $initial
    () => ({}),
  );
  const ExtraOwn = Form.group(
    { fields: { known: Form.field(Schema.String, { initial: "" }) } },
    () => ({
      known: {},
      // @ts-expect-error nope is not a part of the group
      nope: {},
    }),
  );
  return [Wrong, Extra, ExtraBeside, Initial, NotOptional, MissingEntry, ExtraOwn];
};
