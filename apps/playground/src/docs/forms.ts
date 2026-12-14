// The site's docs print the regions of this file (docs/public/forms/forms.md),
// so `bun run typecheck` compiles what the page shows.
import { Box, Computed, type Read, Realm } from "@frondruntime/sorus";
import { Form } from "@frondruntime/sorus-form";
import { Effect, Schema } from "effect";

// #region setup
const realm = Realm.make();

const Email = Schema.String.check(
  Schema.isNonEmpty({ issue: "required" }),
  Schema.isPattern(/@/, { issue: "email" }),
);
const Password = Schema.String.check(Schema.isMinLength(8, { issue: "too_short" }));
// #endregion

// #region class
export class SignUp extends Form.Class({
  name: "sign-up",
  dependencies: Form.dependencies<{ readonly taken: Box<ReadonlySet<string>> }>(),
  fields: {
    email: Form.field(Email, { initial: "" }),
    password: Form.field(Password, { initial: "" }),
    confirm: Form.field(Schema.String, { initial: "" }),
  },
}) {
  // A part starts where its declaration says; its rules read state.
  readonly rules = Form.rules(this, {
    email: {
      $issues: Computed.make(this.realm, (read) => {
        const email = read(this.fields.email.$output);
        return email !== undefined && read(this.dependencies.taken).has(email) ? ["taken"] : [];
      }),
    },
    confirm: {
      $issues: Computed.make(this.realm, (read) =>
        read(this.fields.confirm.$value) === read(this.fields.password.$value) ? [] : ["mismatch"],
      ),
    },
  });
}

const $taken = Box.make<ReadonlySet<string>>(realm, new Set(["ada@example.com"]));
const signUp = SignUp.make(realm, {}, { taken: $taken });
// #endregion

// #region submit
export const send = (account: { readonly email: string; readonly password: string }) =>
  Effect.succeed(account.email);

// $isSubmitting reads true until send ends, and a second submit meanwhile
// fails with FormSubmittingError.
const submitSignUp = signUp.submit(send).pipe(
  // The form already shows every issue and focused the first one.
  Effect.catchTag("FormInvalidError", () => Effect.succeed(undefined)),
);
// #endregion

// #region reject
const answerServer = (issues: ReadonlyArray<{ readonly field: string; readonly code: string }>) =>
  signUp.reject(
    issues.map(({ field, code }) => ({ path: [field], code, params: {} })),
    { reset: ["password", "confirm"] },
  );
// #endregion

// #region bind
const emailProps = (read: Read) => Form.bind(read, signUp.fields.email);
// In a component, useField(signUp.fields.email) from sorus-form-react answers the same props.
// <input id={props.id} value={props.value} aria-invalid={props.invalid}
//   aria-describedby={props.errorId} onChange={(event) => props.onChange(event.target.value)}
//   onFocus={props.onFocus} onBlur={props.onBlur} ref={props.ref} />
// #endregion

// #region groups
const Address = Form.group(
  {
    fields: {
      country: Form.field(Schema.Literals(["us", "fr"]), { initial: "us" }),
      state: Form.field(Schema.String.check(Schema.isNonEmpty({ issue: "required" })), {
        initial: "",
        optional: true,
      }),
    },
  },
  // A group that rules its own parts reads only them, so it works in any form.
  ({ realm, fields }) => ({
    state: {
      $isIncluded: Computed.make(realm, (read) => read(fields.country.$value) === "us"),
    },
  }),
);

class Checkout extends Form.Class({
  name: "checkout",
  fields: {
    shipping: Address,
    lines: Form.list(
      Form.group({
        fields: {
          sku: Form.field(Schema.String, { initial: "" }),
          // Empty stores sorus-form/required, never 0; "abc" stores sorus-form/number.
          quantity: Form.field(Form.NumberInput, { initial: "1" }),
        },
      }),
      {
        key: (line) => line.sku,
        schema: (array) => array.check(Schema.isMinLength(1, { issue: "empty_cart" })),
      },
    ),
  },
}) {}

const checkout = Checkout.make(realm);
checkout.fields.lines.add({ sku: "pen", quantity: "2" });
// #endregion

// #region edit
const editAddress = (saved: { readonly country: "us" | "fr"; readonly state?: string }) => {
  // encode gives the input that decodes to the saved value; reset makes it the baseline.
  checkout.fields.shipping.reset(checkout.fields.shipping.encode(saved));
};

const refetched = (saved: { readonly country: "us" | "fr"; readonly state?: string }) => {
  // Moves the baseline and keeps what the user has typed.
  checkout.fields.shipping.reset(checkout.fields.shipping.encode(saved), { keepDirty: true });
};

// #endregion

export { answerServer, checkout, editAddress, emailProps, realm, refetched, signUp, submitSignUp };
