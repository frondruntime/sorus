import { describe, expect, test } from "bun:test";
import { Box, Computed, Realm, Source } from "@frondruntime/sorus";
import { Effect, Schema } from "effect";
import { Form } from "../src/index.ts";
import { Required, thrownCode } from "./helpers.ts";

const peek = Source.peek;

interface Shop {
  readonly $staff: Box<boolean>;
  readonly $defaultCity: Box<string>;
}

const Line = Form.group({
  fields: {
    sku: Form.field(Schema.String, { initial: "" }),
    quantity: Form.field(Form.NumberInput, { initial: "1" }),
  },
});

// A form with no rules has an empty body.
class SignIn extends Form.Class({
  name: "sign-in",
  fields: { email: Form.field(Required), password: Form.field(Required, { initial: "" }) },
}) {}

class Order extends Form.Class({
  name: "order",
  dependencies: Form.dependencies<Shop>(),
  fields: {
    customer: Form.field(Required),
    discount: Form.field(Form.NumberInput, { initial: "0" }),
    note: Form.field(Schema.String, { initial: "", optional: true }),
    city: Form.field(Schema.String),
    address: Form.group({ fields: { street: Form.field(Schema.String, { initial: "" }) } }),
    lines: Form.list(Line),
  },
}) {
  // A private member a rule reads.
  private readonly $limit = Computed.make(this.realm, () => 100);
  readonly $subtotal = Computed.make(
    this.realm,
    (read) => read(this.fields.lines.$items).length * 60,
  );
  readonly rules = Form.rules(this, {
    discount: {
      $isDisabled: Computed.make(this.realm, (read) => !read(this.dependencies.$staff)),
      $issues: Computed.make(this.realm, (read) =>
        read(this.$subtotal) < read(this.$limit) && read(this.fields.discount.$output) !== 0
          ? ["discount_needs_100"]
          : [],
      ),
    },
    note: {
      $isIncluded: Computed.make(this.realm, (read) => read(this.fields.discount.$output) !== 0),
    },
    city: { $initial: Computed.make(this.realm, (read) => read(this.dependencies.$defaultCity)) },
  });
}

const shopIn = (realm: Realm): Shop => ({
  $staff: Box.make(realm, false),
  $defaultCity: Box.make(realm, "Riga"),
});

describe("make", () => {
  test("writes the starts and the declared ones; rules read any member", () => {
    const realm = Realm.make();
    const signIn = SignIn.make(realm, { email: "a@b.c" });
    expect(peek(signIn.fields.email.$value)).toBe("a@b.c");
    expect(peek(signIn.fields.password.$value)).toBe("");
    expect(peek(signIn.$isDirty)).toBe(false);

    const shop = shopIn(realm);
    const order = Order.make(
      realm,
      {
        customer: "Ada",
        discount: "5",
        lines: [
          { sku: "x", quantity: "1" },
          { sku: "y", quantity: "2" },
        ],
      },
      shop,
    );
    expect(peek(order.fields.city.$value)).toBe("Riga");
    expect(peek(order.fields.discount.$isDisabled)).toBe(true);
    expect(peek(order.fields.discount.$issues)).toEqual([]);
    expect(peek(order.fields.lines.$items).length).toBe(2);
    expect(peek(order.$isDirty)).toBe(false);
    Realm.update(realm, (_read, write) => {
      write(shop.$defaultCity, "Oslo");
    });
    expect(peek(order.fields.city.$value)).toBe("Oslo");
  });

  test("new throws sorus-form/made-by-new", () => {
    const realm = Realm.make();
    // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
    expect(thrownCode(() => new (Order as any)(realm, shopIn(realm)))).toBe(
      "sorus-form/made-by-new",
    );
  });

  test("a field with no start throws sorus-form/start-missing", () => {
    const realm = Realm.make();
    // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
    expect(thrownCode(() => (Order as any).make(realm, {}, shopIn(realm)))).toBe(
      "sorus-form/start-missing",
    );
    // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
    expect(thrownCode(() => (SignIn as any).make(realm))).toBe("sorus-form/start-missing");
  });

  test("a start for an unknown part throws sorus-form/start-unknown-part", () => {
    const realm = Realm.make();
    // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
    expect(thrownCode(() => (SignIn as any).make(realm, { email: "", other: 1 }))).toBe(
      "sorus-form/start-unknown-part",
    );
  });

  test("a start for a field whose rules give $initial throws sorus-form/start-twice", () => {
    const realm = Realm.make();
    expect(
      // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
      thrownCode(() => (Order as any).make(realm, { customer: "Ada", city: "x" }, shopIn(realm))),
    ).toBe("sorus-form/start-twice");
  });
});

describe("starts land before the class body runs", () => {
  test("an eager member reads every start from its first line", () => {
    const seen: Array<unknown> = [];
    class Eager extends Form.Class({
      name: "eager",
      fields: {
        email: Form.field(Required),
        city: Form.field(Schema.String, { initial: "Riga" }),
        lines: Form.list(Line),
      },
    }) {
      readonly first = Realm.untracked(this.realm, (read) => {
        seen.push(read(this.fields.email.$value), read(this.fields.city.$value));
        return read(this.fields.lines.$items).length;
      });
    }
    const realm = Realm.make();
    const form = Eager.make(realm, { email: "a@b.c", city: "Oslo", lines: [{ sku: "x" }] });
    expect(seen).toEqual(["a@b.c", "Oslo"]);
    expect(form.first).toBe(1);
    expect(peek(form.fields.city.$isDirty)).toBe(false);
  });

  test("a checkEffect made in the body checks the start", async () => {
    const checked: Array<string> = [];
    class Checked extends Form.Class({
      name: "checked",
      fields: { email: Form.field(Required) },
    }) {
      readonly rules = Form.rules(this, {
        email: {
          $issues: Form.checkEffect(this.fields.email, (email) =>
            Effect.sync(() => {
              checked.push(email);
              return email === "taken" ? ["taken"] : [];
            }),
          ),
        },
      });
    }
    const realm = Realm.make();
    const form = Checked.make(realm, { email: "taken" });
    await Effect.runPromise(form.validate());
    expect(checked).toEqual(["taken"]);
    expect(peek(form.fields.email.$issues).map(({ code }) => code)).toEqual(["taken"]);
  });

  test("a field whose rules give $initial starts at that value, read in the body", () => {
    class Derived extends Form.Class({
      name: "derived",
      dependencies: Form.dependencies<Shop>(),
      fields: { city: Form.field(Schema.String) },
    }) {
      readonly rules = Form.rules(this, {
        city: {
          $initial: Computed.make(this.realm, (read) => read(this.dependencies.$defaultCity)),
        },
      });
      readonly city = Realm.untracked(this.realm, (read) => read(this.fields.city.$value));
    }
    const realm = Realm.make();
    const form = Derived.make(realm, {}, shopIn(realm));
    expect(form.city).toBe("Riga");
  });

  test("an empty body takes {} rules; an optional part with no rules member throws", () => {
    const realm = Realm.make();
    class Plain extends Form.Class({
      name: "plain",
      fields: { a: Form.field(Schema.String, { initial: "a" }) },
    }) {}
    expect(peek(Plain.make(realm).fields.a.$value)).toBe("a");
    class Unruled extends Form.Class({
      name: "unruled",
      fields: { b: Form.field(Schema.String, { initial: "", optional: true }) },
    }) {}
    // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
    expect(thrownCode(() => (Unruled as any).make(realm))).toBe("sorus-form/rules-incomplete");
  });

  test("a group with its own rules gives its fields' $initial; list items start from the declaration", () => {
    const Priced = Form.group(
      {
        fields: {
          sku: Form.field(Schema.String, { initial: "" }),
          price: Form.field(Form.NumberInput),
        },
      },
      (group) => ({
        price: { $initial: Computed.make(group.realm, () => "10") },
      }),
    );
    class Cart extends Form.Class({
      name: "cart",
      fields: {
        lines: Form.list(Priced, { initial: [{ sku: "a" }] }),
        extra: Priced,
      },
    }) {}
    const realm = Realm.make();
    const cart = Cart.make(realm);
    const line = peek(cart.fields.lines.$items)[0]?.part;
    expect(line === undefined ? undefined : peek(line.fields.price.$value)).toBe("10");
    expect(line === undefined ? undefined : peek(line.fields.sku.$value)).toBe("a");
    expect(peek(cart.fields.extra.fields.price.$value)).toBe("10");
    cart.fields.lines.add({ sku: "b" });
    expect(peek(cart.fields.lines.$items).length).toBe(2);
    expect(peek(cart.$isDirty)).toBe(true);
  });
});

describe("Form.rules", () => {
  test("twice throws sorus-form/rules-twice", () => {
    class Twice extends Form.Class({
      name: "twice",
      fields: { a: Form.field(Schema.String, { initial: "" }) },
    }) {
      readonly rules = Form.rules(this, {});
      readonly again = Form.rules(this, {});
    }
    // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
    expect(thrownCode(() => (Twice as any).make(Realm.make()))).toBe("sorus-form/rules-twice");
  });

  test("outside a form throws sorus-form/rules-outside", () => {
    const realm = Realm.make();
    // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
    expect(thrownCode(() => Form.rules({ realm } as any, {}))).toBe("sorus-form/rules-outside");
  });

  test("a rule for an unknown part throws sorus-form/rule-unknown-part", () => {
    class Extra extends Form.Class({
      name: "extra",
      fields: { a: Form.field(Schema.String, { initial: "" }) },
    }) {
      // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
      readonly rules = Form.rules(this, { c: {} } as any);
    }
    expect(thrownCode(() => Extra.make(Realm.make()))).toBe("sorus-form/rule-unknown-part");
  });

  test("initial in the rules throws sorus-form/initial-in-rules", () => {
    class Initial extends Form.Class({
      name: "initial",
      fields: { a: Form.field(Schema.String, { initial: "" }) },
    }) {
      // biome-ignore lint/suspicious/noExplicitAny: an untyped caller.
      readonly rules = Form.rules(this, { a: { initial: "x" } } as any);
    }
    expect(thrownCode(() => Initial.make(Realm.make()))).toBe("sorus-form/initial-in-rules");
  });
});
