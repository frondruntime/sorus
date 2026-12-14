/** The public shape of a part: what a field, a group, and a list share, and what each adds. */

import type { Computed, Realm } from "@frondruntime/sorus";
import type { Effect } from "effect";
import type {
  Declaration,
  DirtyRecord,
  ItemStartOf,
  PartsOf,
  RequiredStarts,
  ValueOf,
} from "./declare.ts";
import type { Decoded } from "./decoding.ts";
import type { BareCode, FormInvalidError, Issue, PathIssue, PathKey } from "./issues.ts";

/** What `focus()` moves focus to: an element, or anything else with `focus()`. */
export interface Focusable {
  focus(): void;
}

/** Options of `reset`. */
export interface ResetOptions {
  /**
   * Moves the baseline of every part, and writes the input only of a part
   * the user has not edited (one that is not dirty). For values that arrive
   * while the form is open, such as a refetched record.
   */
  readonly keepDirty?: boolean;
}

/** What every part has. A group's or a list's member aggregates its parts. */
export interface Part<Value, Output, Dirty = Output> {
  readonly kind: "field" | "group" | "list";
  readonly realm: Realm;
  /** Where the part sits under the root. A list item's index follows moves. */
  readonly $path: Computed<ReadonlyArray<PathKey>>;
  /** The input, as the control shows it. */
  readonly $value: Computed<Value>;
  /**
   * The value `reset` returns to: the entry's `initial`, or, for a field
   * whose entry holds `$initial`, that computed value.
   */
  readonly $initial: Computed<Value>;
  /**
   * What the schemas decode to: `undefined` while excluded, and while an
   * effectful decode has no answer yet. An issue of the part's entry and an
   * issue placed with `reject` are not in it; they show in `$issues` and `$isValid`, so a
   * value that is ready to send reads both, as `submit()` does.
   */
  readonly $decoded: Computed<Decoded<Output> | undefined>;
  /**
   * The decoded value while the part is included and its schemas accept the
   * input; `undefined` otherwise. What an entry's `$issues` reads of a part.
   */
  readonly $output: Computed<Output | undefined>;
  /**
   * The decoded value of the dirty parts alone, for a patch request:
   * `undefined` while `$decoded` is not a success. A group with no schema
   * answers a record of its dirty, included parts, `{}` when none is; a
   * field, a list, and a group with a schema answer the whole decoded value
   * while dirty, and `undefined` while not, since a schema may reshape it.
   */
  readonly $dirtyDecoded: Computed<Dirty | undefined>;
  /** Every issue at or below this part, with paths relative to it. */
  readonly $issues: Computed<ReadonlyArray<PathIssue>>;
  /**
   * The issues at or below this part that the show policy lets through, with
   * paths relative to it: what an error summary lists.
   */
  readonly $errors: Computed<ReadonlyArray<PathIssue>>;
  /** A field's first issue; a group's or list's first issue at itself. */
  readonly $issue: Computed<Issue | undefined>;
  /** Whether the show policy lets this part's errors through. */
  readonly $isErrorShown: Computed<boolean>;
  /** `$issue`, while `$isErrorShown`. */
  readonly $error: Computed<Issue | undefined>;
  readonly $isValid: Computed<boolean>;
  /** Against `$initial`, by the encoded schema's equivalence: input typed back to its start is not dirty. */
  readonly $isDirty: Computed<boolean>;
  /** The paths, relative to this part, of every dirty field, and of every list whose items were added, removed, or moved. */
  readonly $dirtyPaths: Computed<ReadonlyArray<ReadonlyArray<PathKey>>>;
  /** Blurred once, or submitted. */
  readonly $isTouched: Computed<boolean>;
  readonly $isFocused: Computed<boolean>;
  /** Writes since the last reset. */
  readonly $changed: Computed<number>;
  /** Equal to `empty`. */
  readonly $isEmpty: Computed<boolean>;
  /** Its entry's `$isDisabled`, joined with every part above. */
  readonly $isDisabled: Computed<boolean>;
  /** Its entry's `$isIncluded`, joined with every part above. */
  readonly $isIncluded: Computed<boolean>;
  /** An effectful decode is due or running at or below. */
  readonly $isValidating: Computed<boolean>;
  /** Submits of the form this part is in. */
  readonly $submitCount: Computed<number>;
  /**
   * A `submit(run)` of the form this part is in holds it: from its validation
   * to the end of `run`. Another submit is refused meanwhile.
   */
  readonly $isSubmitting: Computed<boolean>;
  /** `$isSubmitting` or `$isValidating`: what a submit button reads to show progress. */
  readonly $isBusy: Computed<boolean>;
  /** Writes the input. A group takes a partial record, a list the whole array. */
  change(value: Value): void;
  /**
   * Back to `$initial`, or to a new baseline, with no interaction recorded. A
   * group's record resets every part, and a key left out returns to its
   * baseline. A new baseline for a field whose entry holds `$initial` throws
   * `sorus-form/initial-derived`; a record from `encode` leaves that field out.
   */
  reset(initial?: Value, options?: ResetOptions): void;
  /** Writes `empty`. */
  clear(): void;
  /**
   * One issue at this part (a code alone when it has no params), or
   * `{ path, code, params }` entries placed on the part
   * each path names; a path that names nothing stays here. Cleared by the
   * next change at or below the part it landed on, by `clearIssues`, and by `reset`.
   */
  reject(issues: BareCode | Issue | ReadonlyArray<PathIssue>): void;
  /** Drops every issue `reject` placed at or below this part. */
  clearIssues(): void;
  /** Forces errors shown or hidden at and below; no argument hands back to the show policy. */
  showErrors(on?: boolean): void;
  /** Runs effectful decoding now, skipping its debounce, and waits for every answer. */
  validate(): Effect.Effect<void>;
  /**
   * Validates, then shows every issue at or below and focuses the first, in
   * declared order. Answers the decoded value, or fails with
   * `FormInvalidError`. A step of a multi-step form reveals its group.
   */
  reveal(): Effect.Effect<Output, FormInvalidError>;
  /**
   * The input that decodes to `output`, through the schemas: for editing a
   * value the app already has. A group leaves out a field whose entry holds
   * `$initial`, so `reset(encode(saved))` lets it follow its computed value;
   * a list encodes through its first item, and with no item held encodes
   * every key.
   */
  encode(output: Output): Value;
  /** Moves focus to the field's element; a group or list, to its first part with an issue. */
  focus(): void;
  /**
   * The part under `path`, relative to this one, or `undefined`: a group's
   * field name, a list's index. Read when called, not tracked. An issue's
   * path from `$issues` or `$errors` names the part it belongs to.
   */
  at(path: ReadonlyArray<PathKey>): AnyPart | undefined;
}

/** Any part, as `at` answers it: narrowed by `kind`. */
export type AnyPart =
  | Field<unknown, unknown>
  // biome-ignore lint/suspicious/noExplicitAny: a group of any parts.
  | Group<any, unknown, unknown>
  | List<Declaration, unknown>;

export interface Field<Value, Output> extends Part<Value, Output> {
  readonly kind: "field";
}

export interface Group<F, Output, Dirty = DirtyRecord<F>>
  extends Omit<Part<{ readonly [K in keyof F]: ValueOf<F[K]> }, Output, Dirty>, "encode"> {
  readonly kind: "group";
  /**
   * The record that decodes to `output`, through the schemas. A key is left
   * out for a field whose entry holds `$initial`, so the record is partial:
   * `reset(encode(saved))` lets that field follow its computed value.
   */
  encode(output: Output): Partial<{ readonly [K in keyof F]: ValueOf<F[K]> }>;
  readonly fields: PartsOf<F>;
  /** Writes each part named, in one update. */
  change(value: Partial<{ readonly [K in keyof F]: ValueOf<F[K]> }>): void;
  /** Back to `$initial`; a part named takes a new baseline. */
  reset(
    initial?: Partial<{ readonly [K in keyof F]: ValueOf<F[K]> }>,
    options?: ResetOptions,
  ): void;
}

/** A part in a list, under a key that stays with it through inserts and moves. */
export interface Item<P> {
  readonly key: number;
  readonly part: P;
}

export interface List<I extends Declaration, Output>
  extends Part<ReadonlyArray<ValueOf<I>>, Output> {
  readonly kind: "list";
  readonly $items: Computed<ReadonlyArray<Item<ItemPart<I>>>>;
  /** Writes the whole array: matched items are changed, the rest added or removed. */
  change(value: ReadonlyArray<ValueOf<I>>): void;
  /**
   * Appends an item and returns its key. An item starts where its
   * declaration starts it, and `initial` replaces any of its parts; it is
   * required for a field that declares no start, and for a group with a
   * field that declares none.
   */
  add(...initial: ItemStart<I>): number;
  /** Inserts an item at `index`, from 0 to the length, and returns its key. */
  insert(index: number, ...initial: ItemStart<I>): number;
  /** Removes the item under `key`. */
  remove(key: number): void;
  /** Moves the item at `from` to `to`. */
  move(from: number, to: number): void;
  /** Swaps the items at two indexes. */
  swap(first: number, second: number): void;
}

/**
 * What `add` and `insert` take: a field's input, required when it declares
 * no start; a group's record, required when a field it holds declares none.
 */
export type ItemStart<I> = I extends { readonly kind: "field" }
  ? [HasDeclaredStart<I>] extends [true]
    ? [initial?: ItemStartOf<I>]
    : [initial: ItemStartOf<I>]
  : I extends { readonly kind: "group"; readonly fields: infer F }
    ? [OwnsRulesOf<I>] extends [true]
      ? [initial?: ItemStartOf<I>]
      : [RequiredStarts<F>] extends [never]
        ? [initial?: ItemStartOf<I>]
        : [initial: ItemStartOf<I>]
    : [initial?: ItemStartOf<I>];

type HasDeclaredStart<I> = I extends { readonly "~default"?: infer X }
  ? [X] extends [true]
    ? true
    : false
  : false;
type OwnsRulesOf<I> = I extends { readonly "~ruled"?: infer X }
  ? [X] extends [true]
    ? true
    : false
  : false;

/** The part a list's item declaration makes. */
export type ItemPart<I> = import("./declare.ts").PartOf<I>;
