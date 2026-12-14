// The site's docs print the regions of this file (docs/public/forms/forms.md),
// so `bun run typecheck` compiles what the page shows.
import type { Box } from "@frondruntime/sorus";
import {
  FormProvider,
  useField,
  useForm,
  useFormContext,
  usePartState,
  useSubmit,
} from "@frondruntime/sorus-form-react";
import { SignUp, send } from "./forms.ts";

// #region react
// The renderer turns an issue's code into text.
const messages: Readonly<Record<string, string>> = {
  required: "Enter an email.",
  email: "Enter a valid email.",
  taken: "This email is taken.",
  too_short: "Use at least 8 characters.",
  mismatch: "The passwords differ.",
};

export const SignUpPage = ({ taken }: { readonly taken: Box<ReadonlySet<string>> }) => {
  // One form while the page is mounted; disposed on unmount.
  const form = useForm(SignUp, {}, { taken });
  const submit = useSubmit(form, send);
  const { isBusy } = usePartState(form);
  return (
    <FormProvider form={form}>
      <form onSubmit={submit}>
        <TextInput name="email" label="Email" />
        <TextInput name="password" label="Password" />
        <TextInput name="confirm" label="Repeat password" />
        <button type="submit" disabled={isBusy}>
          Sign up
        </button>
      </form>
    </FormProvider>
  );
};

const TextInput = ({
  name,
  label,
}: {
  readonly name: "email" | "password" | "confirm";
  readonly label: string;
}) => {
  const props = useField(useFormContext(SignUp).fields[name]);
  return (
    <>
      <label htmlFor={props.id}>{label}</label>
      <input
        id={props.id}
        name={props.name}
        type={name === "email" ? "email" : "password"}
        value={props.value}
        aria-invalid={props.invalid}
        aria-describedby={props.errorId}
        onChange={(event) => props.onChange(event.target.value)}
        onFocus={props.onFocus}
        onBlur={props.onBlur}
        ref={props.ref}
      />
      {props.error === undefined ? null : (
        <p id={props.errorId}>{messages[props.error.code] ?? props.error.code}</p>
      )}
    </>
  );
};
// #endregion
