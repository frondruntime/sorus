import { describe, expect, test } from "bun:test";
import { Box, Computed, Realm, Source } from "@frondruntime/sorus";
import { held, record, testRealm } from "@frondruntime/sorus/testing";
import { Effect, Exit, Schema } from "effect";
import { Form, FormInvalidError } from "../src/index.ts";
import { Email, later, Required, sleep } from "./helpers.ts";

const realm = Realm.make();
const peek = Source.peek;

class SignIn extends Form.Class({
  name: "sign-in",
  dependencies: Form.dependencies<{ readonly taken: ReadonlySet<string> }>(),
  fields: {
    email: Form.field(Email, { initial: "" }),
    password: Form.field(Required, { initial: "" }),
  },
}) {
  readonly rules = Form.rules(this, {
    email: {
      $issues: Computed.make(this.realm, (read) => {
        const email = read(this.fields.email.$output);
        return email !== undefined && this.dependencies.taken.has(email) ? ["taken"] : [];
      }),
    },
  });

  /** A class body derives, as any class does. */
  get filled(): boolean {
    return Realm.untracked(this.realm, (read) => !read(this.$isEmpty));
  }
}

describe("Form.Class", () => {
  test("make builds the parts from their declarations, in a realm, with the dependencies", () => {
    const form = SignIn.make(realm, {}, { taken: new Set() });
    expect(form).toBeInstanceOf(SignIn);
    expect(form.realm).toBe(realm);
    expect(form.name).toBe("sign-in");
    expect(peek(form.fields.email.$value)).toBe("");
    expect(form.dependencies.taken.size).toBe(0);
    expect(form.filled).toBe(false);
  });

  test("submit counts, shows every issue, focuses the first, and fails with FormInvalidError", async () => {
    const focused: Array<string> = [];
    const form = SignIn.make(realm, {}, { taken: new Set(["a@b"]) });
    Realm.untracked(realm, (read) => Form.bind(read, form.fields.email)).ref({
      focus: () => focused.push("email"),
    });
    const exit = await Effect.runPromiseExit(form.submit());
    expect(Exit.isFailure(exit)).toBe(true);
    const error = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
    expect(error?._tag === "Fail" && error.error).toBeInstanceOf(FormInvalidError);
    expect(peek(form.$submitCount)).toBe(1);
    expect(peek(form.fields.email.$submitCount)).toBe(1);
    expect(peek(form.fields.email.$isTouched)).toBe(true);
    expect(peek(form.fields.email.$error)?.code).toBe("required");
    expect(peek(form.fields.password.$error)?.code).toBe("required");
    expect(focused).toEqual(["email"]);
    form.fields.email.change("a@b");
    expect(peek(form.fields.email.$error)?.code).toBe("taken");
  });

  test("submit answers the decoded value", async () => {
    const form = SignIn.make(realm, {}, { taken: new Set() });
    form.change({ email: "a@b", password: "secret" });
    expect(await Effect.runPromise(form.submit())).toEqual({ email: "a@b", password: "secret" });
    expect(peek(form.$submitCount)).toBe(1);
  });

  test("an entry's issues read other parts' outputs, before unrelated parts are filled in", () => {
    class Order extends Form.Class({
      name: "order",
      fields: {
        price: Form.field(Schema.NumberFromString, { initial: "" }),
        stop: Form.field(Schema.NumberFromString, { initial: "" }),
        note: Form.field(Required, { initial: "" }),
      },
    }) {
      readonly rules = Form.rules(this, {
        stop: {
          $issues: Computed.make(this.realm, (read) => {
            const price = read(this.fields.price.$output);
            const stop = read(this.fields.stop.$output);
            return price !== undefined && stop !== undefined && stop >= price
              ? ["stop_above_price"]
              : [];
          }),
        },
      });
    }
    const form = Order.make(realm);
    form.change({ price: "100", stop: "120" });
    expect(peek(form.fields.note.$issue)?.code).toBe("required");
    expect(peek(form.fields.stop.$issue)?.code).toBe("stop_above_price");
    form.fields.stop.change("90");
    expect(peek(form.fields.stop.$issue)).toBeUndefined();
  });

  test("$isIncluded, $isDisabled, and normalize read siblings and dependencies", () => {
    const $locked = Box.make(realm, false);
    class Withdrawal extends Form.Class({
      name: "withdrawal",
      dependencies: Form.dependencies<{ readonly $locked: Box<boolean> }>(),
      fields: {
        method: Form.field(Schema.Literals(["address", "email"]), { initial: "address" }),
        address: Form.field(Required, { initial: "", optional: true }),
        amount: Form.field(Schema.String, { initial: "" }),
      },
    }) {
      readonly rules = Form.rules(this, {
        address: {
          $isIncluded: Computed.make(
            this.realm,
            (read) => read(this.fields.method.$value) === "address",
          ),
        },
        amount: {
          $isDisabled: this.dependencies.$locked,
          normalize: (_read, input) => input.replace(",", "."),
        },
      });
    }
    const form = Withdrawal.make(realm, {}, { $locked });
    expect(peek(form.fields.address.$issue)?.code).toBe("required");
    form.fields.method.change("email");
    expect(peek(form.fields.address.$issues)).toEqual([]);
    form.fields.amount.change("1,5");
    expect(peek(form.fields.amount.$value)).toBe("1.5");
    Realm.update(realm, (_read, write) => {
      write($locked, true);
      return undefined;
    });
    expect(peek(form.fields.amount.$isDisabled)).toBe(true);
  });

  test("a start from make starts a part once, as its baseline; a dependency moving later moves nothing", () => {
    const $last = Box.make(realm, "67000.00");
    class Ticket extends Form.Class({
      name: "ticket",
      dependencies: Form.dependencies<{ readonly $last: Box<string> }>(),
      fields: { price: Form.field(Schema.String) },
    }) {}
    const ticket = Ticket.make(realm, { price: Source.peek($last) }, { $last });
    expect(peek(ticket.fields.price.$value)).toBe("67000.00");
    expect(peek(ticket.fields.price.$isDirty)).toBe(false);
    Realm.update(realm, (_read, write) => {
      write($last, "68000.00");
      return undefined;
    });
    expect(peek(ticket.fields.price.$value)).toBe("67000.00");
  });

  test("starts hold inputs: a decoded value's input is its schema's encode", () => {
    const Quantity = Form.NumberInput.check(Schema.isGreaterThan(0, { issue: "positive" }));
    class Edit extends Form.Class({
      name: "edit",
      fields: {
        quantity: Form.field(Quantity),
        note: Form.field(Schema.String, { initial: "none" }),
        address: Form.group({
          fields: {
            city: Form.field(Schema.String, { initial: "Oslo" }),
            zip: Form.field(Schema.String, { initial: "0150" }),
          },
        }),
      },
    }) {}
    const saved = { quantity: 12.5 };
    const form = Edit.make(realm, { quantity: Schema.encodeSync(Quantity)(saved.quantity) });
    expect(peek(form.fields.quantity.$value)).toBe("12.5");
    expect(form.fields.quantity.encode(saved.quantity)).toBe("12.5");
    expect(peek(form.fields.note.$value)).toBe("none");
    expect(peek(form.fields.address.$value)).toEqual({ city: "Oslo", zip: "0150" });
    expect(peek(form.$isDirty)).toBe(false);
    form.change({ quantity: "3" });
    form.reset();
    expect(peek(form.fields.quantity.$value)).toBe("12.5");
  });

  test("reject resets, places issues by path, and focuses the part named", () => {
    const focused: Array<string> = [];
    class Ticket extends Form.Class({
      name: "ticket",
      fields: {
        amount: Form.field(Schema.String, { initial: "5" }),
        note: Form.field(Schema.String, { initial: "" }),
      },
    }) {}
    const form = Ticket.make(realm);
    Realm.untracked(realm, (read) => Form.bind(read, form.fields.amount)).ref({
      focus: () => focused.push("amount"),
    });
    form.fields.note.change("hello");
    using recording = record(realm, (read) => [read(form.fields.note.$value), read(form.$issues)]);
    form.reject([{ path: ["amount"], code: "too_large", params: {} }], { reset: ["note"] });
    expect(recording.values).toHaveLength(1);
    expect(peek(form.fields.amount.$error)?.code).toBe("too_large");
    expect(peek(form.fields.note.$value)).toBe("");
    expect(focused).toEqual(["amount"]);
    form.fields.amount.change("4");
    expect(peek(form.$isValid)).toBe(true);
  });

  test("a change while submit waits skips the debounce of the newer run too", async () => {
    class Debounced extends Form.Class({
      name: "debounced",
      fields: {
        name: Form.field(
          later(5, "taken", () => false),
          { initial: "a", debounce: "1 hour" },
        ),
      },
    }) {}
    const form = Debounced.make(realm);
    const done = Effect.runPromiseExit(form.submit());
    await sleep(1);
    form.fields.name.change("b");
    const result = await Promise.race([done, sleep(200).then(() => "hung" as const)]);
    expect(result !== "hung" && Exit.isSuccess(result) ? result.value : result).toEqual({
      name: "b",
    });
  });

  test("reveal on a nested group validates, shows, and focuses that group alone", async () => {
    class Wizard extends Form.Class({
      name: "wizard",
      fields: {
        account: Form.group({ fields: { email: Form.field(Email, { initial: "" }) } }),
        profile: Form.group({ fields: { name: Form.field(Required, { initial: "" }) } }),
      },
    }) {}
    const form = Wizard.make(realm);
    const exit = await Effect.runPromiseExit(form.fields.account.reveal());
    expect(Exit.isFailure(exit)).toBe(true);
    expect(peek(form.fields.account.fields.email.$error)?.code).toBe("required");
    expect(peek(form.fields.profile.fields.name.$error)).toBeUndefined();
    form.fields.account.fields.email.change("a@b");
    expect(await Effect.runPromise(form.fields.account.reveal())).toEqual({ email: "a@b" });
  });

  test("bind's id starts with the form's name and follows the path", () => {
    class Nested extends Form.Class({
      name: "nested",
      fields: {
        inner: Form.group({ fields: { a: Form.field(Schema.String, { initial: "" }) } }),
      },
    }) {}
    const form = Nested.make(realm);
    const binding = Realm.untracked(realm, (read) => Form.bind(read, form.fields.inner.fields.a));
    expect(binding.id).toBe("nested-inner-a");
    expect(binding.name).toBe("inner.a");
    expect(binding.errorId).toBe("nested-inner-a-error");
    expect(binding.invalid).toBe(false);
  });

  test("two forms of one class in one realm bind different ids and the same name", () => {
    class Twice extends Form.Class({
      name: "twice",
      fields: { inner: Form.group({ fields: { a: Form.field(Schema.String, { initial: "" }) } }) },
    }) {}
    const own = Realm.make();
    const bindingOf = (form: Twice) =>
      Realm.untracked(own, (read) => Form.bind(read, form.fields.inner.fields.a));
    const first = bindingOf(Twice.make(own));
    const second = bindingOf(Twice.make(own));
    const third = bindingOf(Twice.make(own));
    expect(first.id).toBe("twice-inner-a");
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    expect(new Set([first.errorId, second.errorId, third.errorId]).size).toBe(3);
    expect([second.name, third.name]).toEqual(["inner.a", "inner.a"]);
    // Another realm numbers its own forms, so a page made in a fresh realm binds the same ids.
    const other = Realm.make();
    const again = Realm.untracked(other, (read) =>
      Form.bind(read, Twice.make(other).fields.inner.fields.a),
    );
    expect(again.id).toBe(first.id);
    Realm.dispose(own);
    Realm.dispose(other);
  });

  test("a numbered id never takes the start of a form whose own name ends in a number", () => {
    const named = (name: string) =>
      class extends Form.Class({
        name,
        fields: { a: Form.field(Schema.String, { initial: "" }) },
      }) {};
    const Base = named("dup");
    const Two = named("dup-2");
    for (const order of [
      [Base, Base, Two],
      [Two, Base, Base],
      [Base, Two, Base],
    ]) {
      const own = Realm.make();
      const ids = order.map((Made) =>
        Realm.untracked(own, (read) => Form.bind(read, Made.make(own).fields.a).id),
      );
      expect(new Set(ids).size).toBe(3);
      Realm.dispose(own);
    }
  });
});

describe("in the realm", () => {
  test("changes inside one update land together: a watch runs once", () => {
    const form = SignIn.make(realm, {}, { taken: new Set() });
    using recording = record(realm, (read) => read(form.$value));
    Realm.update(realm, () => {
      form.fields.email.change("a@b");
      form.fields.password.change("x");
      return undefined;
    });
    expect(recording.values).toEqual([{ email: "a@b", password: "x" }]);
  });

  test("an autorun follows a field's error", () => {
    const form = SignIn.make(realm, {}, { taken: new Set() });
    const seen: Array<string | undefined> = [];
    using _ = held(
      Realm.autorun(realm, (read) => {
        seen.push(read(form.fields.email.$error)?.code);
        return undefined;
      }),
    );
    form.fields.email.showErrors(true);
    form.fields.email.change("a@b");
    expect(seen).toEqual([undefined, "required", undefined]);
  });

  test("a computed value derives from a form", () => {
    const form = SignIn.make(realm, {}, { taken: new Set() });
    const $ready = Computed.make(realm, (read) => read(form.$isValid) && read(form.$isDirty));
    expect(peek($ready)).toBe(false);
    form.change({ email: "a@b", password: "x" });
    expect(peek($ready)).toBe(true);
  });

  test("two forms in two realms keep their own state", () => {
    const other = Realm.make();
    const left = SignIn.make(realm, {}, { taken: new Set() });
    const right = SignIn.make(other, {}, { taken: new Set() });
    left.fields.email.change("a@b");
    expect(peek(right.fields.email.$value)).toBe("");
    expect(right.realm).toBe(other);
  });

  test("a form leaves nothing running once its observers stop", async () => {
    using local = testRealm();
    class Handle extends Form.Class({
      name: "handle",
      fields: {
        name: Form.field(
          later(1, "taken", () => true),
          { initial: "a" },
        ),
      },
    }) {}
    const form = Handle.make(local);
    await Effect.runPromise(form.validate());
    const release = Source.observe(form.$decoded);
    release();
    expect(peek(form.fields.name.$issue)?.code).toBe("taken");
  });
});
