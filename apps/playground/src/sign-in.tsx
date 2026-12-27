import type { Realm } from "@frondruntime/sorus";
import {
  type Field,
  Form,
  type FormInvalidError,
  type FormRejectedError,
  type FormSubmittingError,
  type Issue,
  type PathIssue,
} from "@frondruntime/sorus-form";
import { useSelect, useValue } from "@frondruntime/sorus-react";
import { Data, Effect, Exit, Schema, SchemaTransformation } from "effect";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { Renders, useRenders } from "./renders.tsx";

/**
 * The sign-in form on sorus-form. The kit decides when an error shows, where
 * focus goes after a failed submit, and the ids that tie an input to its
 * label and error. The components here do what only markup can: labels, ARIA
 * attributes, autocomplete, a password reveal, a caps lock warning, the
 * wording of each issue, and the busy state of the request, which is the
 * application's.
 */

type SignInIssue = "email_required" | "email_invalid" | "password_required" | "credentials_invalid";

const messages: Record<SignInIssue, string> = {
  email_required: "Enter your email address.",
  email_invalid: "Enter an email address like name@example.com.",
  password_required: "Enter your password.",
  credentials_invalid: "That email and password do not match. Check them and try again.",
};

/** The words for an issue the form stores; a code this view does not word shows a generic line. */
const messageOf = (issue: Issue): string =>
  Object.hasOwn(messages, issue.code)
    ? messages[issue.code as SignInIssue]
    : "Check this field and try again.";

class Rejected extends Data.TaggedError("Rejected")<{
  readonly issues: ReadonlyArray<PathIssue>;
}> {}

interface Credentials {
  readonly email: string;
  readonly password: string;
}

interface SignInDependencies {
  readonly signIn: (credentials: Credentials) => Effect.Effect<void, Rejected>;
}

/** Trimmed on decode, so the input is never rewritten under the cursor. */
const Email = Schema.String.pipe(Schema.decode(SchemaTransformation.trim())).check(
  Schema.isNonEmpty({ issue: "email_required" }),
  Schema.isPattern(/^[^\s@]+@[^\s@]+$/, { issue: "email_invalid" }),
);
const Password = Schema.String.check(Schema.isNonEmpty({ issue: "password_required" }));

class SignInForm extends Form.Class({
  name: "sign-in",
  dependencies: Form.dependencies<SignInDependencies>(),
  fields: {
    email: Form.field(Email, { initial: "" }),
    password: Form.field(Password, { initial: "" }),
  },
}) {
  /**
   * Submits, then signs in with the decoded credentials. A rejection lands on
   * the form, and the password is reset, not cleared: the empty password is
   * not the user's mistake.
   */
  signIn(): Effect.Effect<Credentials, FormInvalidError | FormRejectedError | FormSubmittingError> {
    // The rejection is placed inside the run, so the submit ends `Rejected`
    // and fails with FormRejectedError, which carries the form's issues.
    return this.submit((credentials) =>
      this.dependencies.signIn(credentials).pipe(
        Effect.as(credentials),
        Effect.catchTag("Rejected", (error) =>
          Effect.sync(() => {
            this.reject(error.issues, { reset: ["password"], focus: "password" });
            return credentials;
          }),
        ),
      ),
    );
  }
}

/** A server stand-in: one account, and a delay long enough to see the busy state. */
const fakeSignIn = (credentials: Credentials): Effect.Effect<void, Rejected> =>
  Effect.sleep("800 millis").pipe(
    Effect.andThen(
      credentials.email === "ada@example.com" && credentials.password === "lovelace"
        ? Effect.void
        : Effect.fail(
            new Rejected({ issues: [{ path: [], code: "credentials_invalid", params: {} }] }),
          ),
    ),
  );

type TextFieldProps = {
  readonly field: Field<string, string>;
  readonly label: string;
  readonly type: "email" | "password" | "text";
  readonly autoComplete: string;
  readonly onKeyUp?: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly children?: ReactNode;
};

const TextField = ({ field, label, type, autoComplete, onKeyUp, children }: TextFieldProps) => {
  const renders = useRenders();
  const binding = useSelect((read) => Form.bind(read, field));
  return (
    <div className="field">
      <label htmlFor={binding.id}>
        {label} <Renders count={renders} />
      </label>
      <input
        id={binding.id}
        name={binding.name}
        type={type}
        autoComplete={autoComplete}
        autoCapitalize="none"
        spellCheck={false}
        value={binding.value}
        disabled={binding.disabled}
        aria-invalid={binding.invalid}
        aria-describedby={binding.invalid ? binding.errorId : undefined}
        onChange={(event) => binding.onChange(event.target.value)}
        onFocus={binding.onFocus}
        onBlur={binding.onBlur}
        onKeyUp={onKeyUp}
        ref={binding.ref}
      />
      {children}
      {binding.error !== undefined && (
        <p id={binding.errorId} className="error">
          {messageOf(binding.error)}
        </p>
      )}
    </div>
  );
};

const PasswordField = ({ form }: { readonly form: SignInForm }) => {
  const [revealed, setRevealed] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  return (
    <TextField
      field={form.fields.password}
      label="Password"
      type={revealed ? "text" : "password"}
      autoComplete="current-password"
      onKeyUp={(event) => setCapsLock(event.getModifierState("CapsLock"))}
    >
      <button
        type="button"
        className="reveal"
        aria-pressed={revealed}
        onClick={() => setRevealed(!revealed)}
      >
        {revealed ? "Hide password" : "Show password"}
      </button>
      {capsLock && <p className="muted">Caps Lock is on.</p>}
    </TextField>
  );
};

const FormError = ({ form }: { readonly form: SignInForm }) => {
  const error = useValue(form.$error);
  // Always in the page, so screen readers announce what appears in it.
  return (
    <div role="alert" className="error">
      {error !== undefined && messageOf(error)}
    </div>
  );
};

export const SignInExample = ({ realm }: { readonly realm: Realm }) => {
  const [form] = useState(() => SignInForm.make(realm, {}, { signIn: fakeSignIn }));
  const submitting = useValue(form.$isSubmitting);
  const [signedIn, setSignedIn] = useState<string>();
  return (
    <section>
      <h2>Sign-in · sorus-form</h2>
      <p className="muted">
        The account is ada@example.com, password lovelace. Errors show when you leave a field you
        edited, or on submit, and go on the keystroke that fixes them.
      </p>
      {signedIn === undefined ? (
        <form
          className="sign-in"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void Effect.runPromiseExit(form.signIn()).then((exit) => {
              if (Exit.isSuccess(exit)) {
                setSignedIn(exit.value.email);
              }
            });
          }}
        >
          <FormError form={form} />
          <TextField field={form.fields.email} label="Email" type="email" autoComplete="username" />
          <PasswordField form={form} />
          {/* Never disabled: a submit with issues shows them and moves focus to the first. */}
          <button type="submit" aria-busy={submitting}>
            {submitting ? "Signing in…" : "Sign in"}
          </button>
        </form>
      ) : (
        <p>
          Signed in as {signedIn}.{" "}
          <button
            type="button"
            onClick={() => {
              form.reset();
              setSignedIn(undefined);
            }}
          >
            Sign out
          </button>
        </p>
      )}
    </section>
  );
};
