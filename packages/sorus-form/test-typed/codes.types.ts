/**
 * Type contract for registered issue codes, in a project of its own: a
 * registration applies to the whole TypeScript program, so the kit's other
 * tests keep codes as `string`. Checked by `bun run typecheck`. Each
 * `@ts-expect-error` is a mistake the type checker must refuse.
 */

import { Computed, type Realm } from "@frondruntime/sorus";
import { Schema } from "effect";
import { type CheckParams, Form, type Issue, type NoParams } from "../src/index.ts";

declare module "../src/index.ts" {
  interface IssueCodes {
    required: NoParams;
    too_short: CheckParams["effect/schema/isMinLength"];
    taken: NoParams;
    mismatch: NoParams;
  }
}

declare const realm: Realm;

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const expectType = <T extends true>(_proof?: T): void => undefined;

// A registered code compiles in an annotation; a misspelled one does not.
const Password = Schema.String.check(Schema.isMinLength(8, { issue: "too_short" }));
// @ts-expect-error: "too_shrot" is not a registered code.
Schema.String.check(Schema.isMinLength(8, { issue: "too_shrot" }));

class SignUp extends Form.Class({
  name: "sign-up",
  fields: {
    password: Form.field(Password, { initial: "" }),
    confirm: Form.field(Schema.String, { initial: "" }),
  },
}) {
  readonly rules = Form.rules(this, {
    confirm: {
      $issues: Computed.make(this.realm, (read) =>
        read(this.fields.password.$value) === read(this.fields.confirm.$value)
          ? []
          : ["mismatch" as const],
      ),
    },
  });
}

export class Misspelled extends Form.Class({
  name: "misspelled",
  fields: { confirm: Form.field(Schema.String, { initial: "" }) },
}) {
  readonly rules = Form.rules(this, {
    confirm: {
      // @ts-expect-error: $issues answers registered codes.
      $issues: Computed.make(this.realm, () => ["mismatched"] as const),
    },
  });
}

const form = SignUp.make(realm);

// A code with no params is given alone; one with params is not.
form.fields.password.reject("taken");
// @ts-expect-error: too_short carries { minLength }.
form.fields.password.reject("too_short");
form.fields.password.reject({ code: "too_short", params: { minLength: 8 } });
// @ts-expect-error: params are checked against the code.
form.fields.password.reject({ code: "too_short", params: { min: 8 } });
form.reject([{ path: ["password"], code: "taken", params: {} }]);
// @ts-expect-error: "takne" is not a registered code.
form.reject([{ path: ["password"], code: "takne", params: {} }]);

// A switch on the code narrows the params, with no cast.
export const text = (issue: Issue): string => {
  switch (issue.code) {
    case "too_short":
      expectType<Equal<typeof issue.params, CheckParams["effect/schema/isMinLength"]>>();
      return `at least ${issue.params.minLength}`;
    case "sorus-form/literal":
      return issue.params.values.join(", ");
    case "effect/schema/isMaxLength":
      return `at most ${issue.params.maxLength}`;
    default:
      return issue.code;
  }
};

const shown = form.fields.password.$error;
expectType<Equal<typeof shown, import("@frondruntime/sorus").Computed<Issue | undefined>>>();
