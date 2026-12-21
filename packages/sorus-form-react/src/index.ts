/**
 * React for `@frondruntime/sorus-form`. A part acts, a hook reads: form state
 * is the `$` members on a part, read with `useValue` from
 * `@frondruntime/sorus-react`, and this package adds only what needs React:
 *
 * - `useForm(Class, start, dependencies)` makes a form through `Class.make`
 *   for the component's lifetime, makes a new one when the class, the start,
 *   or the dependencies change, and disposes each on unmount, StrictMode
 *   included.
 * - `FormProvider` and `useFormContext(Class)` hand a form down the tree.
 * - `useField(field)` reads the props an input needs, `Form.bind`'s answer.
 * - `usePartState(part)` reads a part's flags as one plain snapshot.
 * - `useSubmit(form, run)` answers a handler for `onSubmit` or `<form action>`.
 *
 * Every hook takes its part; only `useFormContext` reads context. A part
 * carries its realm, so no hook but `useForm` needs a `RealmProvider`.
 */

import { Computed, Realm, SorusUsageError } from "@frondruntime/sorus";
import {
  type Binding,
  type Door,
  type Field,
  type Followed,
  Form,
  type FormInstance,
  type HasRules,
  type MakeArguments,
  type Part,
} from "@frondruntime/sorus-form";
import { withIdKey } from "@frondruntime/sorus-form/internal";
import { useRealm, useValue } from "@frondruntime/sorus-react";
import { Cause, Effect, Exit } from "effect";
import {
  createContext,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/** Any form `Form.Class` makes. */
// biome-ignore lint/suspicious/noExplicitAny: any form, whatever its parts and dependencies.
type AnyForm = FormInstance<any, any, any, any>;

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" &&
  value !== null &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/** The same start: `Object.is`, or plain objects and arrays whose entries are the same start. */
const sameStart = (previous: unknown, next: unknown): boolean => {
  if (Object.is(previous, next)) return true;
  if (Array.isArray(previous) && Array.isArray(next)) {
    return (
      previous.length === next.length &&
      previous.every((before, index) => sameStart(before, next[index]))
    );
  }
  if (!isPlainObject(previous) || !isPlainObject(next)) return false;
  const keys = Object.keys(previous);
  return (
    keys.length === Object.keys(next).length &&
    keys.every((key) => Object.hasOwn(next, key) && sameStart(previous[key], next[key]))
  );
};

/** Each argument `Object.is` the old one, or a plain object with the same keys and values. */
const sameDependencies = (
  previous: ReadonlyArray<unknown>,
  next: ReadonlyArray<unknown>,
): boolean =>
  previous.length === next.length &&
  previous.every((before, index) => {
    const after = next[index];
    if (Object.is(before, after)) return true;
    if (!isPlainObject(before) || !isPlainObject(after)) return false;
    const keys = Object.keys(before);
    return (
      keys.length === Object.keys(after).length &&
      keys.every((key) => Object.hasOwn(after, key) && Object.is(before[key], after[key]))
    );
  });

/** Mounts of each form `useForm` made, so a StrictMode remount keeps it. */
const mounts = new WeakMap<AnyForm, number>();

type FieldsOf<Self> = Self extends {
  readonly "~form"?: FormInstance<infer F, infer _D, infer _Output, infer _Dirty>;
}
  ? F
  : never;
type DependenciesOf<Self> = Self extends {
  readonly "~form"?: FormInstance<infer _F, infer D, infer _Output, infer _Dirty>;
}
  ? D
  : never;

/** A class `Form.Class` answers, or a subclass of one, as `useForm` takes it. */
type MadeClass<Self> = (new (
  door: Door,
  realm: Realm,
  start: unknown,
  dependencies: DependenciesOf<Self>,
) => Self) &
  HasRules<FieldsOf<Self>, Self>;

interface Made {
  readonly form: AnyForm;
  readonly Class: unknown;
  readonly rest: ReadonlyArray<unknown>;
}

/**
 * Makes a form of `Class` with `Class.make(realm, start, dependencies)`, in
 * the realm the nearest `RealmProvider` gives, once per mounted component,
 * and disposes it (`Form.dispose`) when the component unmounts. It takes
 * what `make` takes after the realm, and the compiler checks it as it checks
 * `make`. StrictMode's unmount and remount of an effect keeps the form: the
 * dispose waits a microtask, and a remount in it cancels it.
 *
 * A render whose `Class`, start, or dependencies differ from the form's
 * makes a new form with them and disposes the old one, so the form never
 * reads stale dependencies; what the user typed into the old form is gone.
 * Two starts are the same when they are `Object.is`, or plain objects and
 * arrays whose entries are the same start, so a start literal written in
 * the render keeps the form. Two dependencies are the same when each is
 * `Object.is` the old one or, for a plain object such as `{ product, api }`,
 * when it has the same keys and each value is `Object.is` the old one. The
 * realm is the first render's.
 *
 * A start is read once, when the form is made: a start that follows the
 * dependencies is a `$initial` rule, which the form reads live.
 *
 * `<Activity mode="hidden">` removes effects and keeps state, so hiding
 * disposes the form; showing again makes a new one, with that render's
 * realm, start, and dependencies, and the input typed before the hide is
 * gone. A form that must outlive a hide is made above the `Activity` and
 * handed down with `FormProvider`.
 */
export function useForm<Self extends AnyForm>(
  Class: MadeClass<Self>,
  ...rest: MakeArguments<FieldsOf<Self>, DependenciesOf<Self>, Followed<Self>>
): Self {
  const realm = useRealm();
  // React's id as it is: unique per component across roots and their
  // identifierPrefix, which any rewriting of its characters could lose.
  const idKey = useId();
  // Each form this component makes starts its ids with the component's key,
  // which a server render and the client's hydration agree on.
  const make = (): Made => ({
    form: withIdKey(idKey, () =>
      (Class as unknown as { make(realm: Realm, ...rest: ReadonlyArray<unknown>): Self }).make(
        realm,
        ...rest,
      ),
    ),
    Class,
    rest,
  });
  const [made, setMade] = useState(make);
  let current = made;
  if (
    made.Class !== Class ||
    !sameStart(made.rest[0], rest[0]) ||
    !sameDependencies(made.rest.slice(1), rest.slice(1))
  ) {
    // Replaced during the render, so this render already reads the new form;
    // the effect below disposes the old one when its mount ends.
    current = make();
    setMade(current);
  }
  const form = current.form as Self;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a later render's realm, start, and dependencies are read only to replace a disposed form.
  useEffect(() => {
    if (Form.status(form) === "disposed") {
      // Shown again after an Activity hide disposed it: a disposed form
      // ends every submit interrupted, so the component gets a new one.
      if (Realm.status(realm) === "open") {
        setMade(make());
      }
      return;
    }
    mounts.set(form, (mounts.get(form) ?? 0) + 1);
    return () => {
      mounts.set(form, (mounts.get(form) ?? 1) - 1);
      queueMicrotask(() => {
        if (mounts.get(form) === 0) {
          Form.dispose(form);
        }
      });
    };
  }, [form]);
  return form;
}

interface Frame {
  readonly form: AnyForm;
  readonly parent: Frame | null;
}

const FormContext = createContext<Frame | null>(null);

/** Gives the components below it `form`, for `useFormContext`. Providers nest. */
export function FormProvider({
  form,
  children,
}: {
  readonly form: AnyForm;
  readonly children?: ReactNode;
}): ReactNode {
  const parent = useContext(FormContext);
  const frame = useMemo(() => ({ form, parent }), [form, parent]);
  return createElement(FormContext, { value: frame }, children);
}

/**
 * The form of `Class` the nearest `FormProvider` above gives, passing over
 * providers of other classes. Throws `sorus-form-react/no-form` when none
 * gives one.
 */
export function useFormContext<Self extends AnyForm>(
  // biome-ignore lint/suspicious/noExplicitAny: any constructor; the form is found by instanceof.
  Class: abstract new (...args: any) => Self,
): Self {
  let frame = useContext(FormContext);
  while (frame !== null) {
    if (frame.form instanceof Class) {
      return frame.form;
    }
    frame = frame.parent;
  }
  throw new SorusUsageError(
    "sorus-form-react/no-form",
    `sorus-form-react: useFormContext(${Class.name || "a form class"}) found no FormProvider above with a form of that class`,
  );
}

/** One computed value per field, shared by every component that reads it. */
const bindings = new WeakMap<object, Computed<Binding<unknown>>>();

/**
 * The props an input needs, `Form.bind`'s answer, read from `field`'s realm.
 * The component rerenders when one of them changes: once per keystroke in
 * the field, and never for another field.
 */
export function useField<Value, Output>(field: Field<Value, Output>): Binding<Value> {
  let binding = bindings.get(field);
  if (binding === undefined) {
    binding = Computed.make(field.realm, (read) => Form.bind(read, field)) as Computed<
      Binding<unknown>
    >;
    bindings.set(field, binding);
  }
  return useValue(binding) as Binding<Value>;
}

/** A part's flags, as `usePartState` reads them. */
export interface PartState {
  readonly isValid: boolean;
  readonly isDirty: boolean;
  readonly isTouched: boolean;
  readonly isFocused: boolean;
  readonly isEmpty: boolean;
  readonly isDisabled: boolean;
  readonly isIncluded: boolean;
  readonly isValidating: boolean;
  readonly isSubmitting: boolean;
  /** `isSubmitting` or `isValidating`. */
  readonly isBusy: boolean;
  readonly submitCount: number;
}

const sameState = (left: PartState, right: PartState): boolean =>
  left.isValid === right.isValid &&
  left.isDirty === right.isDirty &&
  left.isTouched === right.isTouched &&
  left.isFocused === right.isFocused &&
  left.isEmpty === right.isEmpty &&
  left.isDisabled === right.isDisabled &&
  left.isIncluded === right.isIncluded &&
  left.isValidating === right.isValidating &&
  left.isSubmitting === right.isSubmitting &&
  left.isBusy === right.isBusy &&
  left.submitCount === right.submitCount;

const states = new WeakMap<object, Computed<PartState>>();

/**
 * A part's flags as one plain snapshot, read from its realm. The component
 * rerenders when a flag changes, never when only the input does. To read
 * one flag alone, `useValue(part.$isBusy)`.
 */
export function usePartState(part: Part<unknown, unknown, unknown>): PartState {
  let state = states.get(part);
  if (state === undefined) {
    state = Computed.make(
      part.realm,
      (read): PartState => ({
        isValid: read(part.$isValid),
        isDirty: read(part.$isDirty),
        isTouched: read(part.$isTouched),
        isFocused: read(part.$isFocused),
        isEmpty: read(part.$isEmpty),
        isDisabled: read(part.$isDisabled),
        isIncluded: read(part.$isIncluded),
        isValidating: read(part.$isValidating),
        isSubmitting: read(part.$isSubmitting),
        isBusy: read(part.$isBusy),
        submitCount: read(part.$submitCount),
      }),
      { equals: sameState },
    );
    states.set(part, state);
  }
  return useValue(state);
}

/** What `onSubmit` hands a handler; `<form action>` hands it the `FormData` instead. */
export interface SubmitEventLike {
  preventDefault(): void;
}

/**
 * A handler that runs `form.submit(run)`: for `<form onSubmit>`, where it
 * prevents the browser's submit, and for `<form action>`, where React keeps
 * `useFormStatus().pending` true until the promise it answers settles. The
 * handler keeps its identity; it calls the `run` of the latest render.
 *
 * The promise rejects only when `run` dies, with the defect, so an error
 * boundary sees a bug. It resolves on every other end: a success, issues
 * (they show on the form), a refusal while another submit holds the form, an
 * interruption, and a typed failure of `run`, which the form records in
 * `$submitOutcome` for the view to read.
 */
export function useSubmit<Output, A, E>(
  // biome-ignore lint/suspicious/noExplicitAny: any form whose decoded value is Output.
  form: FormInstance<any, any, Output, any>,
  run: (output: Output) => Effect.Effect<A, E>,
): (event?: SubmitEventLike | FormData) => Promise<void> {
  const latest = useRef(run);
  useLayoutEffect(() => {
    latest.current = run;
  });
  return useCallback(
    (event?: SubmitEventLike | FormData) => {
      if (event !== undefined && !(event instanceof FormData)) {
        event.preventDefault();
      }
      return Effect.runPromiseExit(form.submit((output) => latest.current(output))).then((exit) => {
        // A typed failure wins over a defect beside it, as `$submitOutcome` reads it.
        if (Exit.isSuccess(exit) || Cause.hasFails(exit.cause) || !Cause.hasDies(exit.cause)) {
          return;
        }
        throw Cause.squash(exit.cause);
      });
    },
    [form],
  );
}
