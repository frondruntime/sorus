/**
 * The errors every Sorus package throws, each branded with `sorusErrorKey`. A condition that code handles has
 * its own class with a literal `_tag` equal to its exported name, such as
 * `StageConflictError`; misuse, a bug in the caller, is one
 * `SorusUsageError` with a `code`. Both are `SorusError`s, plain `Error`
 * subclasses with no Effect dependency, so an Effect program matches them by
 * `_tag` and plain code by `isSorusError` and `_tag`.
 *
 * Match by brand, never by `instanceof`: two copies of Sorus in one
 * application, from two versions or an add-on bundling its own, each have
 * their own classes, and `instanceof` fails across them.
 */

/** The string key that brands every `SorusError`, kept the same in every copy of Sorus. */
export const sorusErrorKey = "~sorus/Error";

/**
 * Each `_tag` a Sorus package throws, with its class. A package that adds an
 * error class adds its tag here through module augmentation, so
 * `isSorusError(value, tag)` narrows to that class:
 *
 * ```ts
 * declare module "@frondruntime/sorus-core" {
 *   interface SorusErrorByTag {
 *     StageConflictError: StageConflictError;
 *   }
 * }
 * ```
 */
export interface SorusErrorByTag {
  SorusUsageError: SorusUsageError;
}

/** A `_tag` some Sorus package throws. */
export type SorusErrorTag = keyof SorusErrorByTag;

/**
 * The base of every error Sorus throws. Abstract: each concrete class writes
 * its `_tag` out, never derived from `constructor.name`, because minifiers
 * rename classes. `toJSON` gives `_tag`, `name`, `message`, and each class's
 * own fields, so a structured logger records more than `{}`.
 */
export abstract class SorusError extends Error {
  readonly [sorusErrorKey] = true as const;
  /** The exported name of the concrete class, such as `"StageConflictError"`. */
  abstract readonly _tag: string;

  toJSON(): Record<string, unknown> {
    return { _tag: this._tag, name: this.name, message: this.message };
  }
}

/**
 * Whether `value` is an error Sorus threw, from this copy of Sorus or any
 * other, by its brand. With `tag`, whether it is that error, narrowed to its
 * class.
 */
export function isSorusError(value: unknown): value is SorusError;
export function isSorusError<Tag extends SorusErrorTag>(
  value: unknown,
  tag: Tag,
): value is SorusErrorByTag[Tag];
export function isSorusError(value: unknown, tag?: string): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { readonly [sorusErrorKey]?: unknown })[sorusErrorKey] === true &&
    (tag === undefined || (value as { readonly _tag?: unknown })._tag === tag)
  );
}

/**
 * The codes Sorus documents for a `SorusUsageError`, each prefixed by the
 * package whose call the caller made. `docs/public/reference/errors.md`
 * lists each with its message, cause, and fix. A minor version may add a
 * code, so `SorusUsageError.code` is typed open.
 */
export type SorusUsageCode =
  // Reading and writing
  | "sorus/read-outside-place"
  | "sorus/write-outside-update"
  | "sorus/foreign-realm"
  | "sorus/not-made-by-sorus"
  | "sorus/peek-in-recipe"
  | "sorus/peek-while-tracking"
  // Updates and derivations
  | "sorus/update-in-derivation"
  | "sorus/async-recipe"
  | "sorus/recipe-returns-value"
  | "sorus/write-while-computing"
  | "sorus/observe-while-computing"
  | "sorus/cycle"
  | "sorus/depth-rebuilt"
  | "sorus/watchers-unsettled"
  | "sorus/hooks-unsettled"
  | "sorus/reentrant-run"
  | "sorus/scheduled-run-not-at-rest"
  | "sorus/watch-immediate-in-update"
  | "sorus/unbalanced-batch"
  | "sorus/foreign-source"
  // Disposal
  | "sorus/realm-disposed"
  | "sorus/dispose-not-at-rest"
  // Stages
  | "sorus/stage-handle-kept"
  | "sorus/stage-read-writes"
  | "sorus/stage-child-open"
  | "sorus/stage-conflicts-option"
  | "sorus/stage-visible-option"
  | "sorus/realm-read-in-recipe"
  | "sorus/realm-write-in-recipe"
  | "sorus/made-in-recipe"
  | "sorus/call-in-recipe"
  // Drafts
  | "sorus/modify-not-draftable"
  | "sorus/modify-in-place"
  | "sorus/draft-kept"
  | "sorus/draft-unsupported"
  | "sorus/draft-at-two-keys"
  | "sorus/draft-of-another-recipe"
  | "sorus/draft-in-write"
  // Declaring and values
  | "sorus/empty-name"
  | "sorus/box-takes-schema"
  // Collections
  | "sorus/undefined-row"
  | "sorus/repeated-key"
  | "sorus/row-listener-reentrant"
  | "sorus/row-listener-returns-value"
  // Views
  | "sorus/view-disposed"
  | "sorus/view-tie"
  | "sorus/view-compare-result"
  | "sorus/view-out-of-step"
  | "sorus/view-range"
  | "sorus/view-staged-rows"
  // Snapshots
  | "sorus/snapshot-not-state"
  | "sorus/snapshot-cycle"
  | "sorus/restore-shape"
  | "sorus/restore-plain-field"
  | "sorus/restore-cannot-make-row"
  // Change stream
  | "sorus/record-not-applicable"
  // Testing
  | "sorus/test-realm-not-at-rest"
  // sorus-effect
  | "sorus-effect/not-a-realm"
  | "sorus-effect/field-named-realm"
  | "sorus-effect/wire-key-twice"
  | "sorus-effect/box-field-undeclared"
  | "sorus-effect/box-field-unprefixed"
  | "sorus-effect/unsupported-static"
  | "sorus-effect/make-takes-instance"
  | "sorus-effect/make-takes-wire-key"
  | "sorus-effect/schema-class-changed"
  // sorus-react
  | "sorus-react/no-provider"
  | "sorus-react/not-a-realm"
  | "sorus-react/mixed-realms";

/**
 * Misuse: a bug in the caller, never a condition to recover from, so it
 * stays out of every Effect error channel as a defect. `code` names the
 * misuse; tests and handlers match on it, never on the message, whose
 * wording may change.
 */
export class SorusUsageError extends SorusError {
  readonly _tag = "SorusUsageError" as const;
  /** Which misuse, from the documented list; a minor version may add one. */
  readonly code: SorusUsageCode | (string & {});

  constructor(code: SorusUsageCode | (string & {}), message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SorusUsageError";
    this.code = code;
  }

  override toJSON(): Record<string, unknown> {
    return { ...super.toJSON(), code: this.code };
  }
}
