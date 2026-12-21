import { afterEach, describe, expect, test } from "bun:test";
import { Realm, Source } from "@frondruntime/sorus";
import { type Field, Form, type FormInstance, type PartOf } from "@frondruntime/sorus-form";
import { RealmProvider, useValue } from "@frondruntime/sorus-react";
import { Effect, Schema } from "effect";
import { Activity, act, memo, type ReactNode, StrictMode, useState } from "react";
import { useFormStatus } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import {
  FormProvider,
  useField,
  useForm,
  useFormContext,
  usePartState,
  useSubmit,
} from "../src/index.ts";

const peek = Source.peek;

const renders = new Map<string, number>();
const count = (name: string): void => {
  renders.set(name, (renders.get(name) ?? 0) + 1);
};

let root: Root | undefined;
let container: HTMLElement | undefined;

const mount = (element: ReactNode): HTMLElement => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(element));
  renders.clear();
  return container;
};

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  renders.clear();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const Required = Schema.String.check(Schema.isNonEmpty({ issue: "required" }));

class SignIn extends Form.Class({
  name: "sign-in",
  fields: {
    email: Form.field(Required, { initial: "" }),
    password: Form.field(Required, { initial: "" }),
  },
}) {}

class Settings extends Form.Class({
  name: "settings",
  dependencies: Form.dependencies<{ readonly locale: string }>(),
  fields: {
    theme: Form.field(Schema.String),
  },
}) {}

/** Types into a controlled input the way a user does: React reads the native value setter. */
const type = (input: HTMLInputElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const TextInput = memo(function TextInput({
  name,
  field,
}: {
  readonly name: string;
  readonly field: Field<string, string>;
}) {
  count(name);
  const binding = useField(field);
  return (
    <>
      <input
        id={binding.id}
        name={binding.name}
        value={binding.value}
        aria-invalid={binding.invalid}
        onChange={(event) => binding.onChange(event.target.value)}
        onFocus={binding.onFocus}
        onBlur={binding.onBlur}
        ref={binding.ref}
      />
      {binding.error !== undefined && <p id={binding.errorId}>{binding.error.code}</p>}
    </>
  );
});

describe("useForm", () => {
  test("makes the form once, in the provider's realm, and disposes it on unmount", () => {
    const realm = Realm.make();
    const made: Array<FormInstance<unknown, unknown, unknown, unknown>> = [];
    const Host = () => {
      const form = useForm(Settings, { theme: "light" }, { locale: "de" });
      made.push(form);
      const [, setTick] = useState(0);
      count("Host");
      return (
        <button type="button" onClick={() => setTick((value) => value + 1)}>
          {form.dependencies.locale}
        </button>
      );
    };
    const element = mount(
      <RealmProvider realm={realm}>
        <Host />
      </RealmProvider>,
    );
    act(() => element.querySelector("button")?.click());
    expect(new Set(made).size).toBe(1);
    const form = made[0] as Settings;
    expect(form.realm).toBe(realm);
    expect(Form.status(form)).toBe("open");
    act(() => root?.unmount());
    root = undefined;
    return tick().then(() => {
      expect(Form.status(form)).toBe("disposed");
      Realm.dispose(realm);
    });
  });

  test("new dependencies make a new form and dispose the old; equal ones keep it", async () => {
    const realm = Realm.make();
    const made: Array<Settings> = [];
    const Host = () => {
      const [locale, setLocale] = useState("de");
      const [, setTick] = useState(0);
      const form = useForm(Settings, { theme: "light" }, { locale });
      made.push(form);
      return (
        <>
          <button type="button" id="same" onClick={() => setTick((value) => value + 1)} />
          <button type="button" id="next" onClick={() => setLocale("fr")} />
          <span>{form.dependencies.locale}</span>
        </>
      );
    };
    const element = mount(
      <StrictMode>
        <RealmProvider realm={realm}>
          <Host />
        </RealmProvider>
      </StrictMode>,
    );
    await tick();
    const first = made.at(-1) as Settings;
    first.fields.theme.change("dark");
    act(() => element.querySelector<HTMLButtonElement>("#same")?.click());
    expect(made.at(-1)).toBe(first);
    act(() => element.querySelector<HTMLButtonElement>("#next")?.click());
    await tick();
    const second = made.at(-1) as Settings;
    expect(second).not.toBe(first);
    expect(second.dependencies.locale).toBe("fr");
    expect(element.querySelector("span")?.textContent).toBe("fr");
    expect(peek(second.fields.theme.$value)).toBe("light");
    expect(Form.status(first)).toBe("disposed");
    expect(Form.status(second)).toBe("open");
    act(() => root?.unmount());
    root = undefined;
    await tick();
    expect(Form.status(second)).toBe("disposed");
    Realm.dispose(realm);
  });

  test("a new start makes a new form; an equal start literal keeps it", async () => {
    const realm = Realm.make();
    class Address extends Form.Class({
      name: "address",
      fields: {
        city: Form.field(Schema.String),
        place: Form.group({ fields: { street: Form.field(Schema.String) } }),
      },
    }) {}
    const made: Array<Address> = [];
    const Host = () => {
      const [city, setCity] = useState("Lisbon");
      const [, setTick] = useState(0);
      const form = useForm(Address, { city, place: { street: "Main" } });
      made.push(form);
      return (
        <>
          <button type="button" id="same" onClick={() => setTick((value) => value + 1)} />
          <button type="button" id="next" onClick={() => setCity("Porto")} />
        </>
      );
    };
    const element = mount(
      <RealmProvider realm={realm}>
        <Host />
      </RealmProvider>,
    );
    await tick();
    const first = made.at(-1) as Address;
    expect(peek(first.fields.city.$value)).toBe("Lisbon");
    expect(peek(first.fields.place.fields.street.$value)).toBe("Main");
    act(() => element.querySelector<HTMLButtonElement>("#same")?.click());
    expect(made.at(-1)).toBe(first);
    act(() => element.querySelector<HTMLButtonElement>("#next")?.click());
    await tick();
    const second = made.at(-1) as Address;
    expect(second).not.toBe(first);
    expect(peek(second.fields.city.$value)).toBe("Porto");
    expect(Form.status(first)).toBe("disposed");
    act(() => root?.unmount());
    root = undefined;
    await tick();
    Realm.dispose(realm);
  });

  test("a new Class with equal dependencies makes a form of that class", async () => {
    const realm = Realm.make();
    class SignInAgain extends Form.Class({
      name: "sign-in-again",
      fields: { email: Form.field(Required, { initial: "" }) },
    }) {}
    const made: Array<FormInstance<unknown, unknown, unknown, unknown>> = [];
    const Host = () => {
      const [second, setSecond] = useState(false);
      const form = useForm(second ? SignInAgain : SignIn);
      made.push(form);
      return <button type="button" onClick={() => setSecond(true)} />;
    };
    const element = mount(
      <RealmProvider realm={realm}>
        <Host />
      </RealmProvider>,
    );
    await tick();
    const first = made.at(-1) as SignIn;
    expect(first).toBeInstanceOf(SignIn);
    act(() => element.querySelector<HTMLButtonElement>("button")?.click());
    await tick();
    expect(made.at(-1)).toBeInstanceOf(SignInAgain);
    expect(Form.status(first)).toBe("disposed");
    Realm.dispose(realm);
  });

  test("StrictMode's unmount and remount of the effect keeps the form open", async () => {
    const realm = Realm.make();
    let form: SignIn | undefined;
    const Host = () => {
      form = useForm(SignIn);
      return null;
    };
    mount(
      <StrictMode>
        <RealmProvider realm={realm}>
          <Host />
        </RealmProvider>
      </StrictMode>,
    );
    await tick();
    expect(form).toBeDefined();
    expect(Form.status(form as SignIn)).toBe("open");
    // A validation still runs on it.
    expect(await Effect.runPromiseExit((form as SignIn).validate())).toMatchObject({
      _tag: "Success",
    });
    act(() => root?.unmount());
    root = undefined;
    await tick();
    expect(Form.status(form as SignIn)).toBe("disposed");
    Realm.dispose(realm);
  });
});

describe("useForm ids", () => {
  const LabeledEmail = () => {
    const form = useForm(SignIn);
    const binding = useField(form.fields.email);
    return (
      <>
        <label htmlFor={binding.id}>Email</label>
        <TextInput name="email" field={form.fields.email} />
      </>
    );
  };

  const twice = (realm: Realm) => (
    <RealmProvider realm={realm}>
      <LabeledEmail />
      <LabeledEmail />
    </RealmProvider>
  );

  test("one form class rendered twice binds a different id per form and the same name", () => {
    const element = mount(twice(Realm.make()));
    const inputs = [...element.querySelectorAll("input")];
    const labels = [...element.querySelectorAll("label")];
    expect(inputs.length).toBe(2);
    expect(inputs[0]?.id).not.toBe(inputs[1]?.id);
    expect(inputs.map((input) => input.name)).toEqual(["email", "email"]);
    // Each label reaches its own form's input.
    expect(labels.map((label) => document.getElementById(label.htmlFor))).toEqual(inputs);
  });

  test("two roots whose identifierPrefix differs only in punctuation bind distinct ids", () => {
    const realm = Realm.make();
    const roots = ["account:a", "account-a"].map((identifierPrefix) => {
      const host = document.createElement("div");
      document.body.append(host);
      const made = createRoot(host, { identifierPrefix });
      act(() =>
        made.render(
          <RealmProvider realm={realm}>
            <LabeledEmail />
          </RealmProvider>,
        ),
      );
      return { host, made };
    });
    const ids = roots.map(({ host }) => (host.querySelector("input") as HTMLInputElement).id);
    expect(new Set(ids).size).toBe(2);
    for (const { host, made } of roots) {
      act(() => made.unmount());
      host.remove();
    }
    Realm.dispose(realm);
  });

  test("StrictMode keeps the ids unique and each one stable across renders", async () => {
    const element = mount(<StrictMode>{twice(Realm.make())}</StrictMode>);
    await tick();
    const before = [...element.querySelectorAll("input")].map((input) => input.id);
    expect(new Set(before).size).toBe(2);
    const input = element.querySelector("input") as HTMLInputElement;
    type(input, "a@b");
    expect([...element.querySelectorAll("input")].map((each) => each.id)).toEqual(before);
  });

  test("the ids a server renders are the ids the client hydrates", async () => {
    const { renderToString } = await import("react-dom/server");
    const { hydrateRoot } = await import("react-dom/client");
    // A fresh realm on each side, as a server request and a page load make.
    const html = renderToString(twice(Realm.make()));
    const serverIds = [...html.matchAll(/<input[^>]* id="([^"]+)"/g)].map(
      (match) => match[1] as string,
    );
    expect(new Set(serverIds).size).toBe(2);
    container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const errors: Array<unknown> = [];
    act(() => {
      root = hydrateRoot(container as HTMLElement, twice(Realm.make()), {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    expect(errors).toEqual([]);
    expect([...container.querySelectorAll("input")].map((input) => input.id)).toEqual(serverIds);
  });

  test("an id the class body binds already carries useForm's key", () => {
    class BindsInBody extends Form.Class({
      name: "binds-in-body",
      fields: { email: Form.field(Required, { initial: "" }) },
    }) {
      readonly rules = Form.rules(this, {});
      readonly emailId = Realm.untracked(
        this.realm,
        (read) => Form.bind(read, this.fields.email).id,
      );
    }
    const realm = Realm.make();
    const seen: Array<readonly [string, string]> = [];
    const Host = () => {
      const form = useForm(BindsInBody);
      const binding = useField(form.fields.email);
      seen.push([form.emailId, binding.id]);
      return null;
    };
    mount(
      <RealmProvider realm={realm}>
        <Host />
        <Host />
      </RealmProvider>,
    );
    const [first, second] = seen;
    expect(first?.[0]).toBe(first?.[1]);
    expect(second?.[0]).toBe(second?.[1]);
    expect(first?.[1]).not.toBe(second?.[1]);
    // The key, not the realm's number: the first form's id is not the bare name and path.
    expect(first?.[1]).not.toBe("binds-in-body-email");
    Realm.dispose(realm);
  });
});

describe("useForm under Activity", () => {
  test("a hide disposes the form, and showing again makes an open one", async () => {
    const realm = Realm.make();
    const forms: Array<SignIn> = [];
    const Host = () => {
      const form = useForm(SignIn);
      if (forms.at(-1) !== form) forms.push(form);
      return null;
    };
    const Page = ({ mode }: { readonly mode: "visible" | "hidden" }) => (
      <RealmProvider realm={realm}>
        <Activity mode={mode}>
          <Host />
        </Activity>
      </RealmProvider>
    );
    mount(<Page mode="visible" />);
    await tick();
    act(() => root?.render(<Page mode="hidden" />));
    await tick();
    expect(Form.status(forms[0] as SignIn)).toBe("disposed");
    act(() => root?.render(<Page mode="visible" />));
    await tick();
    const shown = forms.at(-1) as SignIn;
    expect(shown).not.toBe(forms[0]);
    expect(Form.status(shown)).toBe("open");
    act(() => root?.unmount());
    root = undefined;
    await tick();
    expect(Form.status(shown)).toBe("disposed");
    Realm.dispose(realm);
  });
});

describe("FormProvider and useFormContext", () => {
  test("finds the nearest form of the class, passing over others", () => {
    const realm = Realm.make();
    const signIn = SignIn.make(realm);
    const settings = Settings.make(realm, { theme: "light" }, { locale: "en" });
    const found: Array<unknown> = [];
    const Reader = () => {
      found.push(useFormContext(SignIn), useFormContext(Settings));
      return null;
    };
    mount(
      <FormProvider form={signIn}>
        <FormProvider form={settings}>
          <Reader />
        </FormProvider>
      </FormProvider>,
    );
    expect(found).toEqual([signIn, settings]);
    Realm.dispose(realm);
  });

  test("throws sorus-form-react/no-form with no provider of the class", () => {
    const Reader = () => {
      useFormContext(SignIn);
      return null;
    };
    const errors: Array<unknown> = [];
    const original = console.error;
    console.error = () => undefined;
    try {
      mount(<Reader />);
    } catch (error) {
      errors.push(error);
    } finally {
      console.error = original;
    }
    expect((errors[0] as { readonly code?: string }).code).toBe("sorus-form-react/no-form");
  });
});

describe("useField", () => {
  test("needs no RealmProvider, follows the field, and moves focus through its ref", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const element = mount(<TextInput name="email" field={form.fields.email} />);
    const input = element.querySelector("input") as HTMLInputElement;
    expect(input.id).toBe("sign-in-email");
    type(input, "a@b");
    expect(Source.peek(form.fields.email.$value)).toBe("a@b");
    expect(input.value).toBe("a@b");
    type(input, "");
    await act(() => Effect.runPromiseExit(form.submit()));
    expect(element.querySelector("p")?.textContent).toBe("required");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    Realm.dispose(realm);
  });

  test("one render per keystroke in its field, none for another field", () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const element = mount(
      <>
        <TextInput name="email" field={form.fields.email} />
        <TextInput name="password" field={form.fields.password} />
      </>,
    );
    const [email] = element.querySelectorAll("input");
    for (const value of ["a", "ab", "abc"]) {
      type(email as HTMLInputElement, value);
    }
    expect(renders.get("email")).toBe(3);
    expect(renders.get("password")).toBeUndefined();
    Realm.dispose(realm);
  });
});

describe("usePartState", () => {
  test("a snapshot of flags that renders on a flag, not on each keystroke", () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    const seen: Array<ReturnType<typeof usePartState>> = [];
    const State = () => {
      count("State");
      const state = usePartState(form);
      seen.push(state);
      return null;
    };
    mount(<State />);
    expect(seen.at(-1)).toMatchObject({
      isValid: false,
      isDirty: false,
      isBusy: false,
      submitCount: 0,
    });
    for (const value of ["a", "ab", "abc"]) {
      act(() => form.fields.email.change(value));
    }
    act(() => form.fields.password.change("x"));
    // Dirty once, valid once: two flags moved, each in its own update.
    expect(renders.get("State")).toBe(2);
    expect(seen.at(-1)).toMatchObject({ isValid: true, isDirty: true });
    Realm.dispose(realm);
  });
});

describe("useSubmit", () => {
  test("as onSubmit: prevents the browser's submit, runs once, refuses a second click", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    form.change({ email: "a@b", password: "x" });
    const sent: Array<string> = [];
    let release: () => void = () => undefined;
    const View = () => {
      const submit = useSubmit(form, (credentials) =>
        Effect.callback<void>((resume) => {
          sent.push(credentials.email);
          release = () => resume(Effect.void);
        }),
      );
      const busy = useValue(form.$isBusy);
      return (
        <form onSubmit={submit}>
          <button type="submit">{busy ? "Signing in…" : "Sign in"}</button>
        </form>
      );
    };
    const element = mount(<View />);
    const button = element.querySelector("button") as HTMLButtonElement;
    await act(async () => {
      button.click();
      await tick();
    });
    expect(button.textContent).toBe("Signing in…");
    await act(async () => {
      button.click();
      await tick();
    });
    expect(sent).toEqual(["a@b"]);
    await act(async () => {
      release();
      await tick();
    });
    expect(button.textContent).toBe("Sign in");
    Realm.dispose(realm);
  });

  test("as <form action>: react-dom's useFormStatus reads pending until the run ends", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    form.change({ email: "a@b", password: "x" });
    let release: () => void = () => undefined;
    const pending: Array<boolean> = [];
    const Button = () => {
      const status = useFormStatus();
      pending.push(status.pending);
      return <button type="submit">{status.pending ? "Sending" : "Send"}</button>;
    };
    const View = () => {
      const submit = useSubmit(form, () =>
        Effect.callback<void>((resume) => {
          release = () => resume(Effect.void);
        }),
      );
      return (
        <form action={submit}>
          <Button />
        </form>
      );
    };
    const element = mount(<View />);
    const button = element.querySelector("button") as HTMLButtonElement;
    await act(async () => {
      button.click();
      await tick();
    });
    expect(button.textContent).toBe("Sending");
    expect(Source.peek(form.$isSubmitting)).toBe(true);
    await act(async () => {
      release();
      await tick();
    });
    expect(button.textContent).toBe("Send");
    expect(pending).toContain(true);
    expect(pending.at(-1)).toBe(false);
    Realm.dispose(realm);
  });

  test("issues and a typed failure resolve the handler; the failure is the outcome", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    let handler: ((event?: { preventDefault(): void }) => Promise<void>) | undefined;
    const View = () => {
      handler = useSubmit(form, () => Effect.fail("offline" as const));
      return null;
    };
    mount(<View />);
    const submit = handler as NonNullable<typeof handler>;
    await act(() => submit());
    expect(Source.peek(form.$errors).length).toBe(2);
    expect(Source.peek(form.$submitOutcome)).toEqual({ _tag: "Invalid" });
    form.change({ email: "a@b", password: "x" });
    await act(() => submit());
    expect(Source.peek(form.$submitOutcome)).toEqual({ _tag: "Failure", error: "offline" });
    Realm.dispose(realm);
  });

  test("a run that dies rejects the handler with the defect", async () => {
    const realm = Realm.make();
    const form = SignIn.make(realm);
    form.change({ email: "a@b", password: "x" });
    let handler: ((event?: { preventDefault(): void }) => Promise<void>) | undefined;
    const View = () => {
      handler = useSubmit(form, () => Effect.die(new Error("bug")));
      return null;
    };
    mount(<View />);
    const submit = handler as NonNullable<typeof handler>;
    let rejected: unknown;
    await act(() => submit().catch((error) => (rejected = error)));
    expect(String(rejected)).toContain("bug");
    expect(Source.peek(form.$submitOutcome)?._tag).toBe("Defect");
    Realm.dispose(realm);
  });
});

describe("render counts", () => {
  const LineGroup = Form.group(
    {
      fields: {
        sku: Form.field(Required, { initial: "" }),
        note: Form.field(Schema.String, { initial: "" }),
      },
    },
    () => ({}),
  );

  class Invoice extends Form.Class({
    name: "invoice",
    fields: {
      lines: Form.list(LineGroup, {
        initial: Array.from({ length: 50 }, (_, index) => ({ sku: `sku-${index}`, note: "" })),
      }),
    },
  }) {}

  const Line = memo(function Line({
    index,
    line,
  }: {
    readonly index: number;
    readonly line: PartOf<typeof LineGroup>;
  }) {
    count(`line ${index}`);
    return (
      <li>
        <TextInput name={`sku ${index}`} field={line.fields.sku} />
        <TextInput name={`note ${index}`} field={line.fields.note} />
      </li>
    );
  });

  const Status = ({ form }: { readonly form: Invoice }) => {
    count("Status");
    const state = usePartState(form);
    return <output>{state.isDirty ? "edited" : ""}</output>;
  };

  test("a 50-row list renders one input once per keystroke", () => {
    const realm = Realm.make();
    const form = Invoice.make(realm);
    const Lines = () => {
      count("Lines");
      const items = useValue(form.fields.lines.$items);
      return (
        <form>
          <ul>
            {items.map(({ key, part }, index) => (
              <Line key={key} index={index} line={part} />
            ))}
          </ul>
          <Status form={form} />
        </form>
      );
    };
    const element = mount(<Lines />);
    expect(element.querySelectorAll("input").length).toBe(100);
    const note = element.querySelectorAll("input")[7] as HTMLInputElement;
    for (const value of ["a", "ab", "abc", "abcd"]) {
      type(note, value);
    }
    // Four keystrokes, four renders of the one input. The form's dirty flag
    // moved once, so the status rendered once; no row and not the list did.
    expect(Object.fromEntries(renders)).toEqual({ "note 3": 4, Status: 1 });
    Realm.dispose(realm);
  });
});

describe("hooks that read no state render for nothing the form does", () => {
  test("useForm, useFormContext, and useSubmit: no render on input, a submit, or a flag", async () => {
    const realm = Realm.make();
    const handlers = new Set<unknown>();
    let form: SignIn | undefined;
    const Child = () => {
      count("Child");
      const found = useFormContext(SignIn);
      handlers.add(useSubmit(found, () => Effect.void));
      return null;
    };
    const Host = () => {
      count("Host");
      form = useForm(SignIn);
      return (
        <FormProvider form={form}>
          <Child />
        </FormProvider>
      );
    };
    mount(
      <RealmProvider realm={realm}>
        <Host />
      </RealmProvider>,
    );
    const made = form as SignIn;
    act(() => made.change({ email: "a@b", password: "x" }));
    await act(() => Effect.runPromise(made.submit(() => Effect.void)));
    expect(Object.fromEntries(renders)).toEqual({});
    expect(handlers.size).toBe(1);
    Realm.dispose(realm);
  });
});

// useForm takes what `make` takes after the realm, checked as `make` checks it.
export const useFormTypes = () => {
  // @ts-expect-error theme declares no start, and the dependencies are required
  useForm(Settings);
  // @ts-expect-error the dependencies are required
  useForm(Settings, { theme: "light" });
  // @ts-expect-error a field's start is its input
  useForm(Settings, { theme: 1 }, { locale: "de" });
  // @ts-expect-error other is not a part
  useForm(SignIn, { other: "" });
  const form: SignIn = useForm(SignIn);
  return form;
};
