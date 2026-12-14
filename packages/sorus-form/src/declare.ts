/**
 * Declarations: what a form is made of, as static data. `field`, `group`,
 * and `list` describe parts; `Form.Class` makes a form from a group's
 * declaration. A declaration says what a part is in every form that holds
 * it: its schema, whether the output may leave it out, what its input does,
 * and, if it has one, where it starts. It reads no state, so one declaration
 * makes parts in any number of forms and realms: a reusable address group is
 * declared once.
 *
 * `make` takes the starts a declaration leaves out, and may replace any
 * other. What a part reads from state is its entry in the form's rules
 * (`Form.rules`), or in the rules function of a group with its own.
 */

import { type Computed, type Read, type Realm, SorusUsageError } from "@frondruntime/sorus";
import type { Duration, Schema } from "effect";
import type { BareCode, Issue } from "./issues.ts";
import type { Field, Group, List } from "./parts-types.ts";

/** Decides whether errors are shown. The nearest one up the tree wins. */
export type Show = (context: ShowContext) => boolean;

/** What a show policy sees when it decides whether a part's errors are shown. */
export interface ShowContext {
  /** Blurred once, or submitted. */
  readonly isTouched: boolean;
  readonly isFocused: boolean;
  readonly isDirty: boolean;
  /** Writes since the last reset. */
  readonly changed: number;
  readonly submitCount: number;
  /** `validate`, `reveal`, or `submit` ran on this part or a part above since the last reset. */
  readonly isValidated: boolean;
  /**
   * The user has been shown this part's issues and has not fixed them yet:
   * set when they leave the field after editing it with an issue, or when a
   * submit or reveal finds one; cleared when a change leaves the part with none.
   */
  readonly isSeen: boolean;
  /** The app placed an issue here with `reject`, and no change has cleared it. */
  readonly isRejected: boolean;
}

/**
 * The policy used when no part on the way to the root sets one: report a
 * mistake late, clear it early.
 *
 * - Nothing shows while the user first types, or when they tab through a
 *   field without editing it.
 * - An issue shows when they leave a field they edited, or when a submit
 *   finds it, and then follows the input live, so it goes on the keystroke
 *   that fixes it.
 * - Once fixed, a new mistake waits until they leave the field again.
 * - An issue the app placed with `reject` (a server's answer) shows at
 *   once.
 */
export const defaultShow: Show = ({ isSeen, isRejected, isTouched, isFocused, changed }) =>
  isRejected || isSeen || (isTouched && !isFocused && changed > 0);

/**
 * A field: its schema, a codec whose encoded side is the input, and what its
 * input does in every form that holds it.
 */
export interface FieldDeclaration<S extends Schema.Top = Schema.Top, Optional = boolean> {
  readonly kind: "field";
  readonly schema: S;
  /** The output may leave the part out; its rules then hold `$isIncluded`. */
  readonly optional: boolean;
  /** Where the field starts in every form, unless `make` gives another start. */
  readonly initial?: S["Encoded"];
  /** Run by every `change`, unless the field's rules hold their own `normalize`. */
  readonly normalize?: (input: S["Encoded"]) => S["Encoded"];
  readonly empty?: S["Encoded"];
  readonly debounce?: Duration.Input;
  readonly show?: Show;
  readonly "~optional"?: Optional;
}

/**
 * A group: named parts, an optional schema across them, and, for a group
 * with its own rules, its rules function. `D` is the dependencies its rules
 * read; a form whose dependencies do not give them does not compile,
 * through `~dependencies`, which takes them.
 */
export interface GroupDeclaration<
  F extends Declarations = Declarations,
  Output = unknown,
  D = unknown,
  Dirty = unknown,
  Optional = boolean,
  Ruled = boolean,
> {
  readonly kind: "group";
  readonly fields: F;
  readonly optional: boolean;
  readonly show?: Show;
  // biome-ignore lint/suspicious/noExplicitAny: the struct's type is given by `group`'s signature.
  readonly schema?: (struct: any) => Schema.Top;
  /** Runs once per part made from the declaration; without it the holder rules the group's parts. */
  // biome-ignore lint/suspicious/noExplicitAny: the group's type is given by `group`'s signature.
  readonly rules?: (group: any) => unknown;
  readonly "~output"?: Output;
  readonly "~dependencies"?: (dependencies: D) => void;
  readonly "~dirty"?: Dirty;
  readonly "~optional"?: Optional;
  readonly "~ruled"?: Ruled;
  /** Whether a part of the group must have rules: a group with none may be a list's item without a rules function. */
  readonly "~needsRules"?: boolean;
}

/** A list: parts made from one declaration, in an order the user can change. */
export interface ListDeclaration<
  I extends Declaration = Declaration,
  Output = unknown,
  Optional = boolean,
> {
  readonly kind: "list";
  readonly item: I;
  readonly optional: boolean;
  /** What `change` and `reset` match items by, so a matched item keeps its part. By index otherwise. */
  readonly key?: (value: ValueOf<I>) => unknown;
  readonly schema?: (array: Schema.Top) => Schema.Top;
  readonly show?: Show;
  /** The items the list starts with in every form, unless `make` gives others. None by default. */
  readonly initial?: ReadonlyArray<ItemStartOf<I>>;
  readonly "~output"?: Output;
  readonly "~optional"?: Optional;
}

/** Any declaration, for constraints. */
export type Declaration =
  // biome-ignore lint/suspicious/noExplicitAny: the widest field, for constraints only.
  | FieldDeclaration<any, any>
  // biome-ignore lint/suspicious/noExplicitAny: the widest group, for constraints only.
  | GroupDeclaration<any, any, any, any, any, any>
  // biome-ignore lint/suspicious/noExplicitAny: the widest list, for constraints only.
  | ListDeclaration<any, any, any>;

export type Declarations = { readonly [name: string]: Declaration };

/**
 * What a list holds: a field, a group with its own rules, or a group with no
 * part that must have rules (no optional part): no holder rules an item.
 */
export type ItemDeclaration =
  // biome-ignore lint/suspicious/noExplicitAny: any field.
  | FieldDeclaration<any, any>
  // biome-ignore lint/suspicious/noExplicitAny: any group with its own rules.
  | GroupDeclaration<any, any, any, any, any, true>
  // biome-ignore lint/suspicious/noExplicitAny: a group whose parts need no rules.
  | (GroupDeclaration<any, any, any, any, any, false> & { readonly "~needsRules"?: false });

/**
 * A declaration whose groups, at any depth, read only dependencies `D`
 * gives: what a form or a group with dependencies `D` may hold.
 */
export type DeclarationFor<D> =
  // biome-ignore lint/suspicious/noExplicitAny: any field fits any dependencies.
  FieldDeclaration<any, any> | GroupFor<D> | ListFor<D>;

interface GroupFor<D> {
  readonly kind: "group";
  readonly fields: { readonly [name: string]: DeclarationFor<D> };
  readonly "~dependencies"?: (dependencies: D) => void;
}

interface ListFor<D> {
  readonly kind: "list";
  readonly item: DeclarationFor<D>;
}

/** The parts a form or a group with dependencies `D` may hold. */
export type DeclarationsFor<D> = { readonly [name: string]: DeclarationFor<D> };

/** The empty record: no rules, no starts. */
export type Empty = Record<never, never>;

/** The input a declaration's part holds. */
export type ValueOf<D> =
  D extends FieldDeclaration<infer S, infer _Optional>
    ? S["Encoded"]
    : D extends { readonly kind: "group"; readonly fields: infer F }
      ? { readonly [K in keyof F]: ValueOf<F[K]> }
      : D extends { readonly kind: "list"; readonly item: infer I }
        ? ReadonlyArray<ValueOf<I>>
        : never;

/** What a declaration's part decodes to. */
export type OutputOf<D> =
  D extends FieldDeclaration<infer S, infer _Optional>
    ? S["Type"]
    : D extends { readonly kind: "group" | "list"; readonly "~output"?: infer Output }
      ? Output
      : never;

/**
 * What a declaration's part gives `$dirtyDecoded`: a group with no schema, a
 * record of its dirty parts; a field, a list, and a group with a schema, the
 * whole decoded value.
 */
export type DirtyOf<D> =
  D extends FieldDeclaration<infer S, infer _Optional>
    ? S["Type"]
    : D extends { readonly kind: "group"; readonly "~dirty"?: infer Dirty }
      ? Dirty
      : D extends { readonly kind: "list"; readonly "~output"?: infer Output }
        ? Output
        : never;

/** A group's `$dirtyDecoded` with no schema: each dirty, included part under its key. */
export type DirtyRecord<F> = Simplify<{ readonly [K in keyof F]?: DirtyOf<F[K]> }>;

/** The part a declaration makes. */
export type PartOf<D> =
  D extends FieldDeclaration<infer S, infer _Optional>
    ? Field<S["Encoded"], S["Type"]>
    : D extends { readonly kind: "group"; readonly fields: infer F }
      ? Group<F, OutputOf<D>, DirtyOf<D>>
      : D extends { readonly kind: "list"; readonly item: infer I extends Declaration }
        ? List<I, OutputOf<D>>
        : never;

/** The parts of a group, by name. */
export type PartsOf<F> = { readonly [K in keyof F]: PartOf<F[K]> };

/** Whether a declaration says `optional: true`. */
export type IsOptional<D> = D extends { readonly "~optional"?: infer Optional }
  ? [Optional] extends [true]
    ? true
    : false
  : false;

/** The keys of a group's parts that are optional. */
export type OptionalKeys<F> = {
  [K in keyof F]: IsOptional<F[K]> extends true ? K : never;
}[keyof F];

/**
 * The decoded record of a group with no schema. A part declared with
 * `optional: true` is an optional key: an excluded part leaves its key out.
 */
export type RecordOf<F> = Simplify<
  { readonly [K in Exclude<keyof F, OptionalKeys<F>>]: OutputOf<F[K]> } & {
    readonly [K in OptionalKeys<F>]?: OutputOf<F[K]>;
  }
>;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** The struct a group's schema starts from: each part's decoded type, optional when the part is. */
export type StructFields<F> = {
  readonly [K in keyof F]: K extends OptionalKeys<F>
    ? Schema.optionalKey<Schema.Codec<OutputOf<F[K]>>>
    : Schema.Codec<OutputOf<F[K]>>;
};

// Rules: what each part reads from state

/** What a part's `$issues` rule answers: codes and issues, `[]` for none. */
export type Issues = ReadonlyArray<BareCode | Issue>;

/** What every part's rules may hold: its issues beyond its schemas', and whether it is disabled. */
interface RuleBase {
  /** Read only while the part's schemas accept its input. `Form.checkEffect` answers one. */
  readonly $issues?: Computed<Issues>;
  /** Joined with every part above. A disabled part is shown read-only, still decoded and submitted. */
  readonly $isDisabled?: Computed<boolean>;
  /** Where a part starts is its declaration's or `make`'s, never its rules'. */
  readonly initial?: never;
}

/** `$isIncluded`: required for a part declared `optional: true`, refused for any other. */
type Inclusion<Optional> = [Optional] extends [true]
  ? {
      /** Joined with every part above. An excluded part has no issues and leaves the output. */
      readonly $isIncluded: Computed<boolean>;
    }
  : { readonly $isIncluded?: never };

/** Marks a field declared with `initial`: `make` need not give it a start. */
export interface Defaulted {
  readonly "~default"?: true;
}

/** Whether a field's declaration has an `initial`. */
type HasDefault<D> = D extends { readonly "~default"?: infer X }
  ? [X] extends [true]
    ? true
    : false
  : false;

/** Whether a group declaration has its own rules function. */
type OwnsRules<D> = D extends { readonly "~ruled"?: infer R }
  ? [R] extends [true]
    ? true
    : false
  : false;

/** A part's rules, by the kind of its declaration. */
export type RuleEntry<D> = RuleBase &
  Inclusion<IsOptional<D>> &
  (D extends FieldDeclaration<infer S, infer _Optional>
    ? {
        /** The baseline follows this value until the user changes the field; `make` takes no start for it. */
        readonly $initial?: Computed<S["Encoded"]>;
        /** Run by every `change` in place of the declaration's, with that update's `read`. */
        readonly normalize?: (read: Read, input: S["Encoded"]) => S["Encoded"];
        readonly fields?: never;
      }
    : D extends GroupDeclaration<infer F, infer _Output, infer _D, infer _Dirty, infer _O>
      ? (OwnsRules<D> extends true
          ? { readonly fields?: never }
          : [NeedsRules<F>] extends [never]
            ? {
                /** The rules of the group's parts, keyed by part. */
                readonly fields?: Rules<F>;
              }
            : {
                /** The rules of the group's parts, keyed by part. */
                readonly fields: Rules<F>;
              }) & {
          readonly $initial?: never;
          readonly normalize?: never;
        }
      : D extends ListDeclaration<infer _I, infer _Output, infer _Optional>
        ? { readonly $initial?: never; readonly normalize?: never; readonly fields?: never }
        : never);

/**
 * The parts of a group that must have rules: an optional part says when it
 * is included, and so does any such part of a group its holder rules.
 */
export type NeedsRules<F> = {
  [K in keyof F]: IsOptional<F[K]> extends true
    ? K
    : F[K] extends GroupDeclaration<infer G, infer _Output, infer _D, infer _Dirty, infer _O>
      ? OwnsRules<F[K]> extends true
        ? never
        : [NeedsRules<G>] extends [never]
          ? never
          : K
      : never;
}[keyof F];

/** The rules of a form's or a group's parts: any part may have an entry, and one that must have one must. */
export type Rules<F> = Simplify<
  { readonly [K in NeedsRules<F>]: RuleEntry<F[K]> } & {
    readonly [K in Exclude<keyof F, NeedsRules<F>>]?: RuleEntry<F[K]>;
  }
>;

/** The fields of a group that declare no start. */
type Unstarted<F> = {
  [K in keyof F]: F[K] extends FieldDeclaration<infer _S, infer _O>
    ? HasDefault<F[K]> extends true
      ? never
      : K
    : never;
}[keyof F];

/**
 * What a group's rules function answers: its parts' rules, and an
 * `$initial` for each field that declares no start, since `make` does not
 * reach inside a group with its own rules.
 */
export type OwnRules<F> = Simplify<
  {
    readonly [K in Unstarted<F>]: RuleEntry<F[K]> & {
      readonly $initial: Computed<ValueOf<F[K]>>;
    };
  } & { readonly [K in Exclude<NeedsRules<F>, Unstarted<F>>]: RuleEntry<F[K]> } & {
    readonly [K in Exclude<keyof F, NeedsRules<F> | Unstarted<F>>]?: RuleEntry<F[K]>;
  }
>;

// Starts: what `make` takes

/** Whether a part's rules give `$initial`. */
type Follows<W> = W extends { readonly $initial: Computed<infer _V> } ? true : false;

/** The rules `W` give the parts of a group its holder rules. */
type FieldsOf<W> = W extends { readonly fields: infer G } ? G : Empty;

/** What `make` takes for one part, under its rules `W`. */
export type StartOf<D, W = Empty> =
  D extends FieldDeclaration<infer S, infer _O>
    ? S["Encoded"]
    : D extends GroupDeclaration<infer F, infer _Output, infer _D, infer _Dirty, infer _O>
      ? OwnsRules<D> extends true
        ? { readonly [K in keyof F]?: ValueOf<F[K]> }
        : StartRecord<F, FieldsOf<W>>
      : D extends ListDeclaration<infer I, infer _Output, infer _O>
        ? ReadonlyArray<ItemStartOf<I>>
        : never;

/**
 * What a list's item starts from, in `make`, `initial`, `add`, and
 * `insert`: a field's input; a group's record, with a start for each
 * field that declares none, unless the group has its own rules.
 */
export type ItemStartOf<I> =
  I extends FieldDeclaration<infer S, infer _O>
    ? S["Encoded"]
    : I extends GroupDeclaration<infer F, infer _Output, infer _D, infer _Dirty, infer _O>
      ? OwnsRules<I> extends true
        ? { readonly [K in keyof F]?: ValueOf<F[K]> }
        : StartRecord<F>
      : ValueOf<I>;

/** Whether `make` must give a part its start, under its rules `W`. */
type NeedsStart<D, W> =
  D extends FieldDeclaration<infer _S, infer _O>
    ? HasDefault<D> extends true
      ? false
      : Follows<W> extends true
        ? false
        : true
    : D extends GroupDeclaration<infer F, infer _Output, infer _D, infer _Dirty, infer _O>
      ? OwnsRules<D> extends true
        ? false
        : [RequiredStarts<F, FieldsOf<W>>] extends [never]
          ? false
          : true
      : false;

/** The parts of `F` whose start `make` must give, under the rules `W`. */
export type RequiredStarts<F, W = Empty> = {
  [K in keyof F]: NeedsStart<F[K], K extends keyof W ? W[K] : Empty> extends true ? K : never;
}[keyof F];

/** The fields of `F` whose rules in `W` give `$initial`: `make` takes no start for them. */
type FollowedStarts<F, W> = {
  [K in keyof F]: K extends keyof W
    ? F[K] extends FieldDeclaration<infer _S, infer _O>
      ? Follows<W[K]> extends true
        ? K
        : never
      : never
    : never;
}[keyof F];

/**
 * What `make` takes: a start for every field that declares none, a record
 * for a group its holder rules, items for a list. Any other part's start is
 * optional and replaces its declared one; a field whose rules give
 * `$initial` takes none.
 */
export type StartRecord<F, W = Empty> = Simplify<
  {
    readonly [K in RequiredStarts<F, W>]: StartOf<F[K], K extends keyof W ? W[K] : Empty>;
  } & {
    readonly [K in Exclude<keyof F, RequiredStarts<F, W> | FollowedStarts<F, W>>]?: StartOf<
      F[K],
      K extends keyof W ? W[K] : Empty
    >;
  }
>;

/** What a group's rules function receives: the part made from the declaration. */
export interface GroupCore<F, D = unknown> {
  readonly realm: Realm;
  readonly fields: PartsOf<F>;
  readonly dependencies: D;
}

// The declaration calls

/** A key outside `allowed`, thrown at the declaring call. */
export const unknownKeys = (
  call: string,
  options: object | undefined,
  allowed: ReadonlyArray<string>,
): void => {
  if (options === undefined) return;
  const unknown = Object.keys(options).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw unknownKeyError(
      `${call} got ${unknown.map((key) => `"${key}"`).join(", ")}; it takes ${allowed.map((key) => `"${key}"`).join(", ")}${
        unknown.includes("initial")
          ? ". A group's parts declare their own starts, and make takes the rest"
          : ""
      }`,
    );
  }
};

const unknownKeyError = (message: string) =>
  new SorusUsageError("sorus-form/unknown-key", `sorus-form: ${message}`);

const fieldOptions = ["initial", "optional", "normalize", "empty", "debounce", "show"] as const;

/**
 * Declares a field: `schema` decodes the input. The options hold in every
 * form: `initial`, where it starts unless `make` gives another start;
 * `optional`, the output may leave it out; `normalize`, run by every
 * `change`; `empty`, what `clear` writes; `debounce`, before an effectful
 * decode runs; `show`, when its errors show. A field with no `initial`
 * takes its start from `make`, or follows an `$initial` rule.
 */
export const field = <
  S extends Schema.Top,
  const Optional extends boolean = false,
  const Options extends { readonly initial?: S["Encoded"] } = Empty,
>(
  schema: S,
  options?: Options & {
    /** Where the field starts in every form, unless `make` gives another start. */
    readonly initial?: NoInfer<S["Encoded"]>;
    /** The output may leave the part out; its rules must then hold `$isIncluded`. */
    readonly optional?: Optional;
    /** Run by every `change`: a mask, a case, a cap on decimals. A rule's `normalize` replaces it. */
    readonly normalize?: (input: NoInfer<S["Encoded"]>) => NoInfer<S["Encoded"]>;
    /** What `clear` writes and `$isEmpty` compares with. The field's first baseline by default. */
    readonly empty?: NoInfer<S["Encoded"]>;
    /** How long the input stays put before an effectful decode runs. */
    readonly debounce?: Duration.Input;
    readonly show?: Show;
  },
): FieldDeclaration<S, NoInfer<Optional>> &
  (Options extends { readonly initial: unknown } ? Defaulted : Empty) => {
  unknownKeys("Form.field", options, fieldOptions);
  return { kind: "field", schema, ...options, optional: options?.optional === true } as never;
};

/**
 * A type carried by a value: `Form.dependencies<D>()` names the dependencies
 * a form or a group reads, as a property of the declaration, so every other
 * type is inferred in the same call. The kit reads nothing from it.
 */
export interface DependenciesType<D> {
  readonly "~dependencies"?: (dependencies: D) => D;
}

/** Names the dependencies a form or a group reads: `dependencies: Form.dependencies<Auth>()`. */
export const dependencies = <D>(): DependenciesType<D> => ({});

/** What a group's declaration holds, the first argument of `group`. */
export interface GroupShape<F, D, Optional, S> {
  readonly dependencies?: DependenciesType<D>;
  readonly fields: F;
  /** The output may leave the group out; its rules must then hold `$isIncluded`. */
  readonly optional?: Optional;
  /** Checks across the parts, with paths, and a `decodeTo` into the shape the form hands on. */
  readonly schema?: (struct: Schema.Struct<StructFields<NoInfer<F>>>) => S;
  /** When the group's errors show; its parts inherit it. */
  readonly show?: Show;
}

/** The decoded type of a group: its record, or what its schema decodes to. */
export type GroupOutput<F, S> = [S] extends [never]
  ? RecordOf<F>
  : S extends Schema.Top
    ? S["Type"]
    : never;

/** A group's `$dirtyDecoded`: a record of its dirty parts, or the whole value when a schema may reshape it. */
export type GroupDirty<F, S> = [S] extends [never] ? DirtyRecord<F> : GroupOutput<F, S>;

/**
 * `Given` with every key its rules type does not name mapped to `never`, at
 * each part and under each group's `fields`: `Given` is inferred from the
 * literal, so TypeScript's excess-property check alone does not run.
 */
export type Exact<Given, R> = {
  readonly [K in keyof Given]: K extends keyof R ? ExactEntry<Given[K], NonNullable<R[K]>> : never;
};

/** One part's rules, with an unknown rule key mapped to `never`. */
type ExactEntry<E, Entry> = {
  readonly [K in keyof E]: K extends keyof Entry
    ? K extends "fields"
      ? Exact<E[K], NonNullable<Entry[K]>>
      : E[K]
    : never;
};

/** `group`: a group its holder rules, or one with its own rules. */
interface GroupFunction {
  <
    const F extends Declarations & DeclarationsFor<D>,
    D = unknown,
    const Optional extends boolean = false,
    S extends Schema.Top = never,
  >(
    declaration: GroupShape<F, D, Optional, S>,
  ): GroupDeclaration<F, GroupOutput<F, S>, D, GroupDirty<F, S>, NoInfer<Optional>, false> & {
    readonly "~needsRules"?: [NeedsRules<F>] extends [never] ? false : true;
  };
  <
    const F extends Declarations & DeclarationsFor<D>,
    D = unknown,
    const Optional extends boolean = false,
    S extends Schema.Top = never,
    const W extends OwnRules<F> = OwnRules<F>,
  >(
    declaration: GroupShape<F, D, Optional, S>,
    rules: (group: GroupCore<NoInfer<F>, NoInfer<D>>) => W & NoInfer<Exact<W, OwnRules<F>>>,
  ): GroupDeclaration<F, GroupOutput<F, S>, D, GroupDirty<F, S>, NoInfer<Optional>, true>;
}

const groupKeys = ["dependencies", "fields", "optional", "schema", "show"] as const;

/**
 * Declares a group. Its fields declare their own starts. With a rules
 * function, `(group) => ({ ... })`, the group rules its own parts: it runs
 * once per part made from the declaration, so the group's rules go with it
 * into every form and list that holds it. Without one, the form or group
 * that holds it rules its parts under `fields` in its entry, where they read
 * the holder's body. `dependencies: Form.dependencies<D>()` types the
 * dependencies the rules read; a group that names none reads `unknown` and
 * fits any form.
 */
export const group: GroupFunction = ((
  declaration: GroupShape<Declarations, unknown, boolean, Schema.Top>,
  rules?: (group: unknown) => unknown,
) => {
  unknownKeys("Form.group", declaration, groupKeys);
  if (rules !== undefined && typeof rules !== "function") {
    throw unknownKeyError(
      "Form.group's second argument is its rules function, (group) => ({ ... })",
    );
  }
  return {
    kind: "group",
    fields: declaration.fields,
    optional: declaration.optional === true,
    ...(declaration.schema === undefined ? {} : { schema: declaration.schema }),
    ...(declaration.show === undefined ? {} : { show: declaration.show }),
    ...(rules === undefined ? {} : { rules }),
  };
}) as never;

const listKeys = ["initial", "optional", "key", "schema", "show"] as const;

/**
 * Declares a list of parts made from `item`: a field, a group with its own
 * rules, or a group with no part that must have rules. It starts with
 * `initial`, or empty; `make` may give other items.
 */
export const list = <
  I extends ItemDeclaration,
  const Optional extends boolean = false,
  S extends Schema.Top = never,
>(
  item: I,
  options?: {
    /** The items the list starts with in every form, unless `make` gives others. */
    readonly initial?: ReadonlyArray<NoInfer<ItemStartOf<I>>>;
    /** The output may leave the list out; its rules must then hold `$isIncluded`. */
    readonly optional?: Optional;
    readonly key?: (value: ValueOf<I>) => unknown;
    /** Checks across the items (at least one, no repeats), with paths. An excluded item is `undefined` in its slot. */
    readonly schema?: (array: Schema.$Array<Schema.Codec<OutputOf<I>>>) => S;
    readonly show?: Show;
  },
): ListDeclaration<
  I,
  [S] extends [never] ? ReadonlyArray<OutputOf<I>> : S["Type"],
  NoInfer<Optional>
> => {
  unknownKeys("Form.list", options, listKeys);
  return {
    kind: "list",
    item,
    ...options,
    optional: options?.optional === true,
  } as unknown as ListDeclaration<
    I,
    [S] extends [never] ? ReadonlyArray<OutputOf<I>> : S["Type"],
    NoInfer<Optional>
  >;
};
