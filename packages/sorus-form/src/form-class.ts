/**
 * `Form.Class` declares a form: a root group with a name, the dependencies
 * its rules read, and `submit`. The class that extends it holds the form's
 * state, and `rules` when a part needs them; `make` is the one way to make
 * it, and takes where the parts start.
 *
 * ```ts
 * class SignIn extends Form.Class({
 *   name: "app/sign-in",
 *   dependencies: Form.dependencies<{ readonly auth: Auth }>(),
 *   fields: {
 *     email: Form.field(Email),
 *     password: Form.field(Password, { initial: "" }),
 *   },
 * }) {}
 * const form = SignIn.make(realm, { email: "" }, { auth });
 * const credentials = yield* form.submit();
 * ```
 *
 * The declaration is what each part is: its name, the dependencies' type,
 * its parts and their starts, and the form's `schema` and `show`. The body
 * is state: boxes, computed values, actions, and `rules`. A type witness,
 * `Form.dependencies<D>()`, names the dependencies, so every type is
 * inferred in one call. Submitting answers the decoded value; what the
 * application does with it, and how long that takes, is the application's.
 */

import {
  type Box,
  Computed,
  isSorusError,
  type Read,
  Realm,
  SorusUsageError,
  type Write,
} from "@frondruntime/sorus";
import { onDispose, peek } from "@frondruntime/sorus/internal";
import { Cause, Effect, Exit, type Schema } from "effect";
import {
  type Declarations,
  type DeclarationsFor,
  type DependenciesType,
  type DirtyRecord,
  type Empty,
  type GroupDeclaration,
  type GroupDirty,
  type GroupOutput,
  type NeedsRules,
  type RequiredStarts,
  type Rules,
  type Show,
  type StartRecord,
  type StructFields,
  unknownKeys,
} from "./declare.ts";
import {
  type BareCode,
  type FormInvalidError,
  FormRejectedError,
  FormSubmittingError,
  type Issue,
  type PathIssue,
} from "./issues.ts";
import { Lifetime } from "./lifetime.ts";
import {
  applyEntries,
  applyStarts,
  cell,
  GroupPart,
  verifyPlaced,
  verifyStarted,
} from "./parts.ts";
import type { Group, ResetOptions } from "./parts-types.ts";

/** Options of `reject`. */
export interface RejectOptions<F> {
  /** Parts reset before the issues are placed, such as a password after a failed sign-in. */
  readonly reset?: ReadonlyArray<keyof F>;
  /** The part focus moves to. The first part with an issue by default. */
  readonly focus?: keyof F;
}

/**
 * How a held submit, `submit(run)`, ended. The tags and fields are those of
 * an Effect `Exit` read case by case, so an outcome of another library with
 * the same four cases reads with the same `switch`.
 *
 * - `Success`: `run` answered `value`.
 * - `Invalid`: the form held issues, from its rules or a `reject` still
 *   standing, and `run` never ran.
 * - `Rejected`: `reject` was called during the hold, even with `[]`, and
 *   `run` then succeeded or failed with `FormInvalidError` or
 *   `FormRejectedError`.
 * - `Failure`: `run` failed with `error`.
 * - `Defect`: `run` died of `defect`.
 * - `Interrupted`: `Form.dispose`, the realm's dispose, or the caller ended it.
 */
export type SubmitOutcome<A = unknown, E = unknown> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Invalid" }
  | { readonly _tag: "Rejected" }
  | { readonly _tag: "Failure"; readonly error: E }
  | { readonly _tag: "Defect"; readonly defect: unknown }
  | { readonly _tag: "Interrupted" };

/** A form: its root group, its dependencies, and submitting. */
export interface Form<F, D, Output, Dirty = DirtyRecord<F>> extends Group<F, Output, Dirty> {
  /**
   * The name `make` gave the form's class. It starts every id `bind` makes,
   * followed by the form's number in its realm from the second form of the name on.
   */
  readonly name: string;
  readonly dependencies: D;
  /**
   * How the last `submit(run)` ended, or `undefined`: before the first, while
   * one holds the form, and after `submit()` or `reset()`. Written in the
   * update that sets `$isSubmitting` to false; `reset(value, { keepDirty: true })`
   * and a change keep it.
   */
  readonly $submitOutcome: Computed<SubmitOutcome | undefined>;
  /**
   * Counts a submit, then reveals: validates, shows every issue, focuses
   * the first, and answers the decoded value or fails with `FormInvalidError`.
   * Holds nothing, so it never sets `$isSubmitting`, and clears
   * `$submitOutcome` without recording one.
   */
  submit(): Effect.Effect<Output, FormInvalidError | FormSubmittingError>;
  /**
   * Holds the form from the start of validation to the end of `run`, which
   * receives the decoded value: `$isSubmitting` reads true meanwhile, and any
   * other submit fails with `FormSubmittingError`. `Form.dispose`
   * interrupts the run. Answers what `run` answers, and records how it ended
   * in `$submitOutcome`. A `run` that calls `reject`, on the form or any part
   * of it, even with `[]`, and then succeeds or fails with `FormInvalidError`
   * or `FormRejectedError`, ends `Rejected` and fails with `FormRejectedError`.
   * Validation that finds issues ends `Invalid` and fails with
   * `FormInvalidError` before `run` runs. Any other typed failure of `run`
   * ends `Failure`, even after `reject`, and so does a `FormInvalidError` or
   * `FormRejectedError` that `run` fails with when no `reject` was called.
   */
  submit<A, E, R>(
    run: (output: Output) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, FormInvalidError | FormRejectedError | FormSubmittingError | E, R>;
  /**
   * Answers a rejection from outside, such as a server's, in one update:
   * resets the parts named, places the issues where their paths point, and
   * moves focus. The issues clear on the next change, as a part's `reject`'s do.
   */
  reject(issues: BareCode | Issue | ReadonlyArray<PathIssue>, options?: RejectOptions<F>): void;
}

/**
 * The constructor's first parameter, which only `make` holds: `new` on a
 * form class does not compile, and throws `sorus-form/made-by-new` for a
 * caller with no types.
 */
export type Door = symbol & { readonly "~door": true };

const door = Symbol("sorus-form/make") as unknown as Door;

/**
 * What `make` takes besides the realm: the starts, then the dependencies a
 * form names. A form with no dependencies whose every part has a start
 * takes none.
 */
export type MakeArguments<F, D, W = Empty> = [D] extends [undefined]
  ? [RequiredStarts<F, W>] extends [never]
    ? [start?: StartRecord<F, W>]
    : [start: StartRecord<F, W>]
  : [start: StartRecord<F, W>, dependencies: D];

/** The rules the class body states, whose `$initial` fields `make` takes no start for. */
export type Followed<Self> = Self extends { readonly rules: infer R } ? R : Empty;

/** A form with a part that must have rules has the member that gives them. */
export type HasRules<F, Self> = [NeedsRules<F>] extends [never]
  ? unknown
  : Self extends { readonly rules: object }
    ? unknown
    : "sorus-form: a part of this form must have rules, so its body needs `readonly rules = Form.rules(this, { ... })`";

/** The instance type of the class `Form.Class` answers. */
export interface FormBase<F, D, Output, Dirty> extends Form<F, D, Output, Dirty> {
  /** Carries the rules' type, so `Form.rules` reads it from the form. */
  readonly "~rules"?: Rules<F>;
  /** Carries the form's type parameters for `FormInstance`. */
  readonly "~form"?: Form<F, D, Output, Dirty>;
}

/** The class `Form.Class` answers: `make` makes the subclass it is called on. */
export type FormClass<F, D, Output, Dirty = DirtyRecord<F>> = (new (
  door: Door,
  realm: Realm,
  start: unknown,
  dependencies: D,
) => FormBase<F, D, Output, Dirty>) & {
  /**
   * Makes the form in a realm, where the parts start. Called on a subclass,
   * it makes the subclass. Every start is written before the class body
   * runs, so a member reads every part's value from its first line.
   */
  make<Self>(
    this: (new (
      door: Door,
      realm: Realm,
      start: unknown,
      dependencies: D,
    ) => Self) &
      HasRules<F, Self>,
    realm: Realm,
    ...rest: MakeArguments<F, D, Followed<Self>>
  ): Self;
};

/** What a form's declaration holds, the one argument of `Form.Class`. */
export interface ClassShape<F, D, S> {
  /**
   * Names the form; it starts every id `bind` makes, so two form classes on a
   * page keep distinct ids. Two forms of one class differ by their number.
   */
  readonly name: string;
  readonly dependencies?: DependenciesType<D>;
  readonly fields: F;
  /** Checks across the parts, with paths, and a `decodeTo` into the shape the form hands on. */
  readonly schema?: (struct: Schema.Struct<StructFields<NoInfer<F>>>) => S;
  /** When the form's errors show; its parts inherit it. */
  readonly show?: Show;
}

/** `Form.Class`: a form with no `dependencies` takes none in `make`. */
type ClassFunction = <
  const F extends Declarations & DeclarationsFor<D>,
  D = undefined,
  S extends Schema.Top = never,
>(
  declaration: ClassShape<F, D, S>,
) => FormClass<F, D, GroupOutput<F, S>, GroupDirty<F, S>>;

/** The run-time members `Form.dispose`, `Form.status`, and `Form.rules` reach. */
export interface FormRoot {
  readonly realm: Realm;
  readonly lifetime: Lifetime;
  readonly name: string;
  /** `Form.rules` ran, or `make` gave the form none. */
  "~ruled": boolean;
}

const classKeys = ["name", "dependencies", "fields", "schema", "show"] as const;

/**
 * Applies a form's rules, once, in one update: each part reads its `$`
 * values from then on. Then every field has a start, or it throws
 * `sorus-form/start-missing`.
 */
export const applyRules = (form: unknown, entries: unknown): void => {
  const root = form as GroupPart & FormRoot;
  if (!(root instanceof GroupPart) || !("~ruled" in root)) {
    throw new SorusUsageError(
      "sorus-form/rules-outside",
      "sorus-form: Form.rules takes the form it rules, `this` in the body of a class that extends Form.Class",
    );
  }
  if (root["~ruled"]) {
    throw new SorusUsageError(
      "sorus-form/rules-twice",
      `sorus-form: the form "${root.name}" got its rules twice; a form's rules are stated once, by \`readonly rules = Form.rules(this, { ... })\` in its class body`,
    );
  }
  root["~ruled"] = true;
  Realm.update(root.realm, (read, write) => {
    applyEntries(read, write, root, entries, "Form.rules");
    verifyStarted(read, root, "");
    return undefined;
  });
  verifyPlaced(root.scope, root);
};

/** The id starts each realm has given, and how many forms of each name it has made. */
const idStarts = new WeakMap<
  Realm,
  { readonly counts: Map<string, number>; readonly used: Set<string> }
>();

/** The key the next form made takes, set by `withIdKey` for the length of one construction. */
let pendingIdKey: string | undefined;

/**
 * Makes a form with `make`, starting its ids with its name and `key` instead
 * of its number in the realm. The key is read in the form's constructor,
 * before its class body runs, so every id the form binds carries it.
 */
export const withIdKey = <Made>(key: string, make: () => Made): Made => {
  const previous = pendingIdKey;
  pendingIdKey = key;
  try {
    return make();
  } finally {
    pendingIdKey = previous;
  }
};

/**
 * What a form starts its ids with. With a key, the name and the key. Without
 * one, the first form of a name in a realm starts with the name, and each
 * later one adds its number, skipping a start another form already holds,
 * such as a form named `sign-up-2`; so a class rendered twice never binds one
 * id twice. Counted per realm, so a page that makes its forms in one order in
 * a fresh realm binds the same ids on the server and on the client.
 */
const idStartFor = (realm: Realm, name: string, key: string | undefined): string => {
  let given = idStarts.get(realm);
  if (given === undefined) {
    given = { counts: new Map(), used: new Set() };
    idStarts.set(realm, given);
  }
  if (key !== undefined) {
    const keyed = `${name}-${key}`;
    given.used.add(keyed);
    return keyed;
  }
  let count = given.counts.get(name) ?? 0;
  let start: string;
  do {
    count += 1;
    start = count === 1 ? name : `${name}-${count}`;
  } while (given.used.has(start));
  given.counts.set(name, count);
  given.used.add(start);
  return start;
};

/**
 * Declares a form class from what it holds. The type `dependencies` names is
 * what `make` takes besides the realm; a form that names none takes none.
 */
export const Class: ClassFunction = ((
  shape: ClassShape<Declarations, unknown, Schema.Top>,
  ...rest: ReadonlyArray<unknown>
) => {
  unknownKeys("Form.Class", shape, classKeys);
  if (rest.length > 0) {
    throw new SorusUsageError(
      "sorus-form/unknown-key",
      "sorus-form: Form.Class takes one argument, the declaration; what a part reads from state is its entry in Form.rules, in the class body",
    );
  }
  const { name, fields } = shape;
  const declaration: GroupDeclaration = {
    kind: "group",
    fields,
    optional: false,
    ...(shape.schema === undefined ? {} : { schema: shape.schema }),
    ...(shape.show === undefined ? {} : { show: shape.show }),
  };
  return class FormClass extends GroupPart {
    static make(
      this: new (
        door: Door,
        realm: Realm,
        start: unknown,
        dependencies: unknown,
      ) => unknown,
      realm: Realm,
      start?: unknown,
      dependencies?: unknown,
    ) {
      // `this` is the subclass the application declared, with its own members.
      // biome-ignore lint/complexity/noThisInStatic: make builds the subclass it is called on.
      const form = new this(door, realm, start, dependencies) as FormRoot;
      // A body with no `rules`: every part gets none.
      if (!form["~ruled"]) {
        applyRules(form, {});
      }
      return form;
    }

    "~ruled" = false;
    readonly name: string;
    readonly dependencies: unknown;
    readonly $submitOutcome: Computed<SubmitOutcome | undefined>;
    private readonly outcomeBox: Box<SubmitOutcome | undefined>;

    constructor(given: unknown, realm: Realm, start?: unknown, dependencies?: unknown) {
      if (given !== door) {
        throw new SorusUsageError(
          "sorus-form/made-by-new",
          `sorus-form: the form "${name}" was made with new; a form is made by its class's make, \`Class.make(realm, start, dependencies)\``,
        );
      }
      super(realm, declaration, name, {
        lifetime: new Lifetime(),
        dependencies,
        rejections: { count: 0 },
        checkEffects: [],
      });
      this.name = name;
      // Taken here, before the class body runs, and cleared, so a form the
      // body makes takes its own start.
      const key = pendingIdKey;
      pendingIdKey = undefined;
      this["~idStart"] = idStartFor(realm, name, key);
      this.dependencies = dependencies;
      this.submittingBox = cell(realm, false);
      this.outcomeBox = cell<SubmitOutcome | undefined>(realm, undefined);
      const outcome = this.outcomeBox;
      this.$submitOutcome = Computed.make(realm, (read) => read(outcome));
      // The starts land here, before the subclass's members are made, so
      // every member reads every part's value from its first line.
      Realm.update(realm, (read, write) => {
        this.installRules(write);
        if (start !== undefined) {
          applyStarts(read, write, this, start, "");
        }
        return undefined;
      });
    }

    submit(
      run?: (output: unknown) => Effect.Effect<unknown, unknown, unknown>,
    ): Effect.Effect<unknown, unknown, unknown> {
      return Effect.suspend(() => {
        if (Realm.status(this.realm) !== "open" || !this.lifetime.open) return Effect.interrupt;
        const holder = this.submittingBox as NonNullable<typeof this.submittingBox>;
        if (peek(holder)) {
          return Effect.fail(new FormSubmittingError());
        }
        Realm.update(this.realm, (read, write) => {
          write(this.$submits, read(this.$submits) + 1);
          write(this.outcomeBox, undefined);
          if (run !== undefined) {
            write(holder, true);
          }
          return undefined;
        });
        if (run === undefined) {
          return this.reveal();
        }
        // Disposing the realm ends the form, so a run past validation ends
        // interrupted. The listener lives only while this submit runs, so
        // a form that is never submitted registers nothing on the realm.
        const lifetime = this.lifetime;
        const forget = onDispose(this.realm, () => lifetime.dispose());
        const rejectionsBefore = this.scope.rejections.count;
        let ran = false;
        // Each FormRejectedError this submit built: the outcome is `Rejected`
        // only when the error the caller receives is one of them, so a cause
        // that holds another failure first reads as that failure.
        const refusals = new Set<unknown>();
        const rejected = (): boolean => this.scope.rejections.count !== rejectionsBefore;
        const refuse = (): FormRejectedError => {
          const refusal = new FormRejectedError(peek(this.$issues));
          refusals.add(refusal);
          return refusal;
        };
        const held = this.reveal().pipe(
          Effect.flatMap((output) => {
            ran = true;
            return run(output);
          }),
          // A `reject` call during the hold refused the run, whatever it
          // answered: the caller sees the form's issues as a rejection.
          Effect.flatMap((value) => (rejected() ? Effect.fail(refuse()) : Effect.succeed(value))),
          // `mapError` keeps a defect beside the error, where a catch would
          // turn the error into a defect.
          Effect.mapError((error) =>
            !refusals.has(error) && ran && rejected() && isRefusal(error) ? refuse() : error,
          ),
        );
        return this.lifetime.until(held).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              forget();
              if (Realm.status(this.realm) === "open") {
                // One update ends the hold and records how it ended, so no
                // reader sees the form released with no outcome.
                Realm.update(this.realm, (_read, write) => {
                  write(holder, false);
                  write(this.outcomeBox, outcomeOf(exit, ran, refusals));
                  return undefined;
                });
              }
            }),
          ),
        );
      });
    }

    override resetIn(read: Read, write: Write, initial: unknown, options: ResetOptions): void {
      super.resetIn(read, write, initial, options);
      // A reset form has no last submit; a baseline moved under the user's
      // edits, as a record arriving after a save, keeps it.
      if (options.keepDirty !== true) {
        write(this.outcomeBox, undefined);
      }
    }

    override reject(
      issues: BareCode | Issue | ReadonlyArray<PathIssue>,
      rejectOptions: RejectOptions<Declarations> = {},
    ): void {
      Realm.update(this.realm, (read, write) => {
        for (const key of rejectOptions.reset ?? []) {
          const part = this.fields[key as string];
          if (part === undefined) {
            throw new SorusUsageError(
              "sorus-form/unknown-part",
              `sorus-form: reject resets "${String(key)}", which the form does not declare`,
            );
          }
          part.resetIn(read, write, undefined, {});
        }
        super.reject(issues);
        return undefined;
      });
      const focus = rejectOptions.focus;
      if (focus === undefined) {
        this.focus();
      } else {
        this.fields[focus as string]?.focus();
      }
    }
  };
}) as never;

/**
 * How a held submit's exit reads as an outcome. A typed failure wins over a
 * defect beside it; validation's `FormInvalidError` is `Invalid`, and the
 * `FormRejectedError` that follows a `reject` call is `Rejected`.
 */
const outcomeOf = (
  exit: Exit.Exit<unknown, unknown>,
  ran: boolean,
  refusals: ReadonlySet<unknown>,
): SubmitOutcome => {
  if (Exit.isSuccess(exit)) return { _tag: "Success", value: exit.value };
  const cause = exit.cause;
  if (Cause.hasFails(cause)) {
    const error = Cause.findErrorOption(cause);
    const value = error._tag === "Some" ? error.value : undefined;
    if (!ran && tagOf(value) === "FormInvalidError") return { _tag: "Invalid" };
    if (refusals.has(value)) return { _tag: "Rejected" };
    return { _tag: "Failure", error: value };
  }
  if (Cause.hasDies(cause)) {
    const defect = Cause.findDefect(cause);
    return { _tag: "Defect", defect: defect._tag === "Success" ? defect.success : undefined };
  }
  return { _tag: "Interrupted" };
};

/** An error a run fails with that a `reject` call before it turns into `FormRejectedError`. */
const isRefusal = (error: unknown): boolean =>
  tagOf(error) === "FormInvalidError" || tagOf(error) === "FormRejectedError";

/**
 * A Sorus error's `_tag`, matched by brand so a copy of sorus-form bundled
 * apart from this one still counts. The tag is read untyped: a package
 * that compiles this file without sorus-core in its graph does not see the
 * form's `SorusErrorByTag` entries.
 */
const tagOf = (error: unknown): unknown =>
  isSorusError(error) ? (error as { readonly _tag?: unknown })._tag : undefined;

/** A form made by `Form.Class`. */
// biome-ignore lint/suspicious/noExplicitAny: any form, for `dispose` and `status`.
type AnyForm = Form<any, any, any, any>;

/**
 * Ends a form: interrupts every effectful decode and check it runs, every
 * `validate`, `reveal`, and `submit` waiting on it, and every `submit(run)`'s
 * run, and starts none again: a later `validate` or `submit` ends
 * interrupted. Its state stays readable and writable. A second call does
 * nothing. Disposing the realm ends the form too.
 */
export const dispose = (form: AnyForm): void => {
  (form as unknown as FormRoot).lifetime.dispose();
};

/** `"open"`, or `"disposed"` once `Form.dispose` ran or the form's realm was disposed. */
export const status = (form: AnyForm): "open" | "disposed" => {
  const root = form as unknown as FormRoot;
  return root.lifetime.open && Realm.status(root.realm) === "open" ? "open" : "disposed";
};
