import { describe, expect, test } from "bun:test";
import { Box, Computed, Realm, Source } from "@frondruntime/sorus";
import { Effect, Result, Schema, SchemaGetter } from "effect";
import { Form } from "../src/index.ts";
import { Amount, codes, later, Required, sleep, thrownCode } from "./helpers.ts";

const realm = Realm.make();
const peek = Source.peek;

const passwordFields = {
  password: Form.field(Required, { initial: "" }),
  confirm: Form.field(Schema.String, { initial: "" }),
};

class Passwords extends Form.Class({
  name: "passwords",
  fields: passwordFields,
  schema: (struct) =>
    struct.check(
      Schema.makeFilter(({ password, confirm }) =>
        password === confirm ? undefined : { path: ["confirm"], issue: "mismatch" },
      ),
    ),
}) {}

describe("group", () => {
  test("a part's issues block the group's schema; its issues route to the path", () => {
    const form = Passwords.make(realm);
    expect(peek(form.$issues)).toEqual([
      { path: ["password"], code: "required", params: { minLength: 1 } },
    ]);
    form.change({ password: "secret", confirm: "other" });
    expect(peek(form.fields.confirm.$issue)?.code).toBe("mismatch");
    expect(peek(form.$issue)).toBeUndefined();
    expect(peek(form.$issues)).toEqual([{ path: ["confirm"], code: "mismatch", params: {} }]);
    form.fields.confirm.change("secret");
    expect(peek(form.$isValid)).toBe(true);
    expect(peek(form.$decoded)).toEqual(Result.succeed({ password: "secret", confirm: "secret" }));
  });

  test("the group's schema may decode into the shape the form hands on", () => {
    class Range extends Form.Class({
      name: "range",
      fields: {
        from: Form.field(Amount, { initial: "1" }),
        to: Form.field(Amount, { initial: "3" }),
      },
      schema: (struct) =>
        struct.pipe(
          Schema.decodeTo(Schema.Struct({ span: Schema.Number }), {
            decode: SchemaGetter.transform(({ from, to }) => ({ span: to - from })),
            encode: SchemaGetter.forbidden(() => "one way"),
          }),
        ),
    }) {}
    expect(peek(Range.make(realm).$decoded)).toEqual(Result.succeed({ span: 2 }));
  });

  test("an effectful group schema answers after its parts decode", async () => {
    class Unique extends Form.Class({
      name: "unique",
      fields: {
        handle: Form.field(Schema.String, { initial: "ada" }),
      },
      schema: (struct) =>
        struct.pipe(
          Schema.decode({
            decode: SchemaGetter.checkEffect(({ handle }: { readonly handle: string }) =>
              Effect.sleep(2).pipe(
                Effect.as(handle === "ada" ? { path: ["handle"], issue: "taken" } : undefined),
              ),
            ),
            encode: SchemaGetter.passthrough(),
          }),
        ),
    }) {}
    const form = Unique.make(realm);
    const release = Source.observe(form.$decoded);
    expect(peek(form.$isValidating)).toBe(true);
    await sleep(20);
    expect(peek(form.fields.handle.$issue)?.code).toBe("taken");
    form.fields.handle.change("grace");
    await Effect.runPromise(form.validate());
    expect(peek(form.$decoded)).toEqual(Result.succeed({ handle: "grace" }));
    release();
  });

  test("reject places issues by path and keeps one that names nothing at the group", () => {
    const form = Passwords.make(realm);
    form.change({ password: "a", confirm: "a" });
    form.reject([
      { path: ["password"], code: "weak", params: {} },
      { path: ["nope"], code: "server", params: {} },
    ]);
    expect(peek(form.fields.password.$issue)?.code).toBe("weak");
    expect(peek(form.$issue)?.code).toBe("server");
    expect(peek(form.$issues)).toEqual([
      { path: ["nope"], code: "server", params: {} },
      { path: ["password"], code: "weak", params: {} },
    ]);
    form.fields.password.change("b");
    form.fields.confirm.change("b");
    expect(peek(form.$isValid)).toBe(true);
  });

  test("a field rejected at a path below it keeps the issue at itself", () => {
    const form = Passwords.make(realm);
    form.fields.password.reject([{ path: ["nope"], code: "server", params: {} }]);
    expect(peek(form.fields.password.$issues)).toEqual([
      { path: [], code: "required", params: { minLength: 1 } },
      { path: [], code: "server", params: {} },
    ]);
  });

  test("an issue a group's schema aims at an excluded part still makes the group invalid", () => {
    class Hidden extends Form.Class({
      name: "hidden",
      fields: {
        a: Form.field(Schema.String, { initial: "", optional: true }),
        b: Form.field(Schema.String, { initial: "" }),
      },
      schema: (struct) => struct.check(Schema.makeFilter(() => ({ path: ["a"], issue: "x" }))),
    }) {
      readonly rules = Form.rules(this, {
        a: { $isIncluded: Computed.make(this.realm, () => false) },
      });
    }
    const form = Hidden.make(realm);
    expect(peek(form.$isValid)).toBe(false);
    expect(peek(form.$issues)).toEqual([{ path: ["a"], code: "x", params: {} }]);
  });

  test("aggregates, reset, and focus on the first invalid part", () => {
    const form = Passwords.make(realm);
    const focused: Array<string> = [];
    Realm.untracked(realm, (read) => Form.bind(read, form.fields.password)).ref({
      focus: () => focused.push("password"),
    });
    expect(peek(form.$isDirty)).toBe(false);
    form.fields.confirm.change("x");
    expect(peek(form.$isDirty)).toBe(true);
    expect(peek(form.$changed)).toBe(1);
    expect(peek(form.$dirtyPaths)).toEqual([["confirm"]]);
    form.focus();
    expect(focused).toEqual(["password"]);
    form.reset();
    expect(peek(form.$isDirty)).toBe(false);
  });

  test("a group declared once is used in two forms, its rules typed against its parts", () => {
    const Address = Form.group(
      {
        fields: {
          country: Form.field(Schema.Literals(["us", "fr"]), { initial: "us" }),
          state: Form.field(Required, { initial: "", optional: true }),
        },
      },
      (group) => ({
        state: {
          $isIncluded: Computed.make(
            group.realm,
            (read) => read(group.fields.country.$value) === "us",
          ),
        },
      }),
    );
    class Shipping extends Form.Class({
      name: "shipping",
      fields: { to: Address },
    }) {}
    class Billing extends Form.Class({
      name: "billing",
      fields: {
        address: Address,
        sameAsShipping: Form.field(Schema.Boolean, { initial: false }),
      },
    }) {}
    const shipping = Shipping.make(realm);
    const billing = Billing.make(realm);
    shipping.fields.to.fields.country.change("fr");
    expect(peek(shipping.$isValid)).toBe(true);
    expect(peek(shipping.$decoded)).toEqual(Result.succeed({ to: { country: "fr" } }));
    expect(codes(peek(billing.$issues))).toEqual(["required"]);
    expect(peek(billing.$issues)[0]?.path).toEqual(["address", "state"]);
  });

  test("a group's change names an unknown part: it throws sorus-form/unknown-part", () => {
    const form = Passwords.make(realm);
    expect(thrownCode(() => form.change({ nope: "x" } as never))).toBe("sorus-form/unknown-part");
  });

  test("rules naming an undeclared part throw sorus-form/rule-unknown-part when the form is made", () => {
    class Broken extends Form.Class({
      name: "broken",
      fields: { a: Form.field(Schema.String, { initial: "" }) },
    }) {
      readonly rules = Form.rules(this, { a: {}, nope: {} } as never);
    }
    expect(thrownCode(() => Broken.make(realm))).toBe("sorus-form/rule-unknown-part");
  });
});

describe("list", () => {
  class Tags extends Form.Class({
    name: "tags",
    fields: {
      tags: Form.list(Form.field(Required), {
        initial: ["a", "b"],
        schema: (array) => array.check(Schema.isMaxLength(3, { issue: "too_many" })),
      }),
    },
  }) {}

  test("keys follow items through moves; issues carry indexes", () => {
    const { tags } = Tags.make(realm).fields;
    const keys = peek(tags.$items).map(({ key }) => key);
    tags.move(0, 1);
    expect(peek(tags.$items).map(({ key }) => key)).toEqual([...keys].reverse());
    expect(peek(tags.$value)).toEqual(["b", "a"]);
    expect(peek(peek(tags.$items)[0]?.part.$path ?? tags.$path)).toEqual(["tags", 0]);
    tags.add("");
    expect(peek(tags.$issues)).toEqual([{ path: [2], code: "required", params: { minLength: 1 } }]);
    peek(tags.$items)[2]?.part.change("c");
    tags.add("d");
    expect(peek(tags.$issue)?.code).toBe("too_many");
    tags.reset();
    expect(peek(tags.$value)).toEqual(["a", "b"]);
    expect(peek(tags.$isDirty)).toBe(false);
  });

  test("swap, insert, and their range errors", () => {
    const { tags } = Tags.make(realm).fields;
    tags.swap(0, 1);
    expect(peek(tags.$value)).toEqual(["b", "a"]);
    tags.insert(1, "z");
    expect(peek(tags.$value)).toEqual(["b", "z", "a"]);
    expect(peek(tags.$dirtyPaths)).toContainEqual([]);
    expect(() => tags.insert(9, "z")).toThrow(/insert got index 9/);
    expect(() => tags.move(0, 3)).toThrow(/move got index 3/);
    expect(() => tags.swap(-1, 0)).toThrow(/swap got index -1/);
    expect(() => tags.remove(999)).toThrow(/names no item/);
    expect(thrownCode(() => tags.insert(9, "z"))).toBe("sorus-form/index-out-of-range");
    expect(thrownCode(() => tags.move(0, 3))).toBe("sorus-form/index-out-of-range");
    expect(thrownCode(() => tags.swap(-1, 0))).toBe("sorus-form/index-out-of-range");
    expect(thrownCode(() => tags.remove(999))).toBe("sorus-form/unknown-item");
  });

  test("a list's reset brings back removed items, and $initial is what reset returns to", () => {
    const { tags } = Tags.make(realm).fields;
    tags.remove(peek(tags.$items)[0]?.key ?? -1);
    expect(peek(tags.$initial)).toEqual(["a", "b"]);
    tags.add("z");
    expect(peek(tags.$initial)).toEqual(["a", "b"]);
    tags.reset();
    expect(peek(tags.$value)).toEqual(["a", "b"]);
    expect(peek(tags.$isDirty)).toBe(false);
  });

  test("change matches items by key and keeps their parts", () => {
    class Rows extends Form.Class({
      name: "rows",
      fields: {
        rows: Form.list(
          Form.group({
            fields: {
              id: Form.field(Schema.String, { initial: "" }),
              label: Form.field(Schema.String, { initial: "" }),
            },
          }),
          {
            initial: [
              { id: "1", label: "one" },
              { id: "2", label: "two" },
            ],
            key: (row) => row.id,
          },
        ),
      },
    }) {}
    const { rows } = Rows.make(realm).fields;
    const second = peek(rows.$items)[1];
    rows.change([
      { id: "2", label: "TWO" },
      { id: "3", label: "three" },
    ]);
    expect(peek(rows.$items)[0]).toBe(second);
    expect(peek(rows.$value)).toEqual([
      { id: "2", label: "TWO" },
      { id: "3", label: "three" },
    ]);
  });

  test("an item's group rules read its own siblings; an excluded part leaves its slot", () => {
    class Legs extends Form.Class({
      name: "legs",
      fields: {
        legs: Form.list(
          Form.group(
            {
              fields: {
                kind: Form.field(Schema.Literals(["market", "limit"]), { initial: "market" }),
                price: Form.field(Amount, { initial: "", optional: true }),
              },
            },
            ({ realm, fields }) => ({
              price: {
                $isIncluded: Computed.make(realm, (read) => read(fields.kind.$value) === "limit"),
              },
            }),
          ),
          { initial: [{ kind: "market", price: "" }] },
        ),
      },
    }) {}
    const form = Legs.make(realm);
    expect(peek(form.$isValid)).toBe(true);
    form.fields.legs.add({ kind: "limit", price: "" });
    expect(peek(form.$issues)).toEqual([
      { path: ["legs", 1, "price"], code: "amount_positive", params: { exclusiveMinimum: 0 } },
    ]);
    expect(peek(form.$decoded)).toEqual(
      Result.fail([
        { path: ["legs", 1, "price"], code: "amount_positive", params: { exclusiveMinimum: 0 } },
      ]),
    );
    peek(form.fields.legs.$items)[1]?.part.fields.price.change("5");
    expect(peek(form.$decoded)).toEqual(
      Result.succeed({ legs: [{ kind: "market" }, { kind: "limit", price: 5 }] }),
    );
  });

  test("a list's encode runs each item through its codec", () => {
    class Prices extends Form.Class({
      name: "prices",
      fields: {
        prices: Form.list(Form.field(Schema.NumberFromString)),
      },
    }) {}
    const form = Prices.make(realm);
    form.reset(form.encode({ prices: [1, 2.5] }));
    expect(peek(form.fields.prices.$value)).toEqual(["1", "2.5"]);
    expect(peek(form.$isDirty)).toBe(false);
  });

  test("an effectful item decodes through the list", async () => {
    class Handles extends Form.Class({
      name: "handles",
      fields: {
        handles: Form.list(Form.field(later(2, "taken", (value) => value === "ada")), {
          initial: ["ada", "grace"],
        }),
      },
    }) {}
    const form = Handles.make(realm);
    await Effect.runPromise(form.validate());
    expect(peek(form.$issues)).toEqual([{ path: ["handles", 0], code: "taken", params: {} }]);
  });

  test("a check on a list reads the decoded array", () => {
    const $limit = Box.make(realm, 2);
    class Basket extends Form.Class({
      name: "basket",
      dependencies: Form.dependencies<{ readonly $limit: Box<number> }>(),
      fields: { items: Form.list(Form.field(Required), { initial: ["a"] }) },
    }) {
      readonly rules = Form.rules(this, {
        items: {
          $issues: Computed.make(this.realm, (read) => {
            const items = read(this.fields.items.$output);
            return items !== undefined && items.length > read(this.dependencies.$limit)
              ? ["over_limit"]
              : [];
          }),
        },
      });
    }
    const form = Basket.make(realm, {}, { $limit });
    form.fields.items.add("b");
    expect(peek(form.fields.items.$issue)).toBeUndefined();
    form.fields.items.add("c");
    expect(peek(form.fields.items.$issue)?.code).toBe("over_limit");
  });
});
