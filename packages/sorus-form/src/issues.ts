/**
 * Issues: what a form stores, read from its schemas. A part has no validator
 * list; its schema is the validation, and each failure is a code and its
 * params, never a message: turning a code into text is the renderer's. The
 * code is the check's `issue` annotation, the string a filter returns (which
 * Effect keeps as the check's `message`), or the id of an Effect check; the
 * params are the check's `representation.payload`.
 */

import { type Realm, SorusError, SorusUsageError } from "@frondruntime/sorus";
import { ObservableRealm, reportAside } from "@frondruntime/sorus/internal";
import type { SchemaAST, SchemaIssue } from "effect";

/** One segment of a path: a group's field name or a list's index. */
export type PathKey = string | number;

/** The params of a code that carries none. `{}` would do, but lint refuses it. */
export type NoParams = Readonly<Record<never, never>>;

/** What an issue carries beside its code: plain data, never text to show. */
export type IssueParamsOf = Readonly<Record<string, unknown>>;

/**
 * The codes an application stores, with the params of each. Empty in the
 * kit: an application registers its codes once by augmentation, and from then
 * on a code that is not registered does not compile.
 *
 * ```ts
 * declare module "@frondruntime/sorus-form" {
 *   interface IssueCodes {
 *     required: NoParams;
 *     too_short: CheckParams["effect/schema/isMinLength"];
 *   }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by the application.
export interface IssueCodes {}

/**
 * The params of each Effect check the kit reads, keyed by the check's id: the
 * check's `representation.payload`. A check annotated with `{ issue }` keeps
 * these params under its own code.
 */
export interface CheckParams {
  "effect/schema/isMinLength": { readonly minLength: number };
  "effect/schema/isMaxLength": { readonly maxLength: number };
  "effect/schema/isBetweenLength": { readonly minimum: number; readonly maximum: number };
  "effect/schema/isMinSize": { readonly minSize: number };
  "effect/schema/isMaxSize": { readonly maxSize: number };
  "effect/schema/isBetweenSize": { readonly minimum: number; readonly maximum: number };
  "effect/schema/isMinCodePoints": { readonly minCodePoints: number };
  "effect/schema/isMaxCodePoints": { readonly maxCodePoints: number };
  "effect/schema/isPattern": { readonly source: string; readonly flags: string };
  "effect/schema/isStartingWith": { readonly startsWith: string };
  "effect/schema/isEndingWith": { readonly endsWith: string };
  "effect/schema/isIncluding": { readonly includes: string };
  "effect/schema/isTrimmed": NoParams;
  "effect/schema/isLowercased": NoParams;
  "effect/schema/isUppercased": NoParams;
  "effect/schema/isCapitalized": NoParams;
  "effect/schema/isUncapitalized": NoParams;
  "effect/schema/isUUID": { readonly version: number | null };
  "effect/schema/isULID": NoParams;
  "effect/schema/isFinite": NoParams;
  "effect/schema/isInt": NoParams;
  "effect/schema/isMultipleOf": { readonly divisor: number };
  "effect/schema/isGreaterThan": { readonly exclusiveMinimum: number };
  "effect/schema/isGreaterThanOrEqualTo": { readonly minimum: number };
  "effect/schema/isLessThan": { readonly exclusiveMaximum: number };
  "effect/schema/isLessThanOrEqualTo": { readonly maximum: number };
  "effect/schema/isBetween": {
    readonly minimum: number;
    readonly maximum: number;
    readonly exclusiveMinimum?: true;
    readonly exclusiveMaximum?: true;
  };
  "effect/schema/isGreaterThanDate": { readonly exclusiveMinimum: string };
  "effect/schema/isGreaterThanOrEqualToDate": { readonly minimum: string };
  "effect/schema/isLessThanDate": { readonly exclusiveMaximum: string };
  "effect/schema/isLessThanOrEqualToDate": { readonly maximum: string };
  "effect/schema/isBetweenDate": {
    readonly minimum: string;
    readonly maximum: string;
    readonly exclusiveMinimum?: true;
    readonly exclusiveMaximum?: true;
  };
  "effect/schema/isUnique": NoParams;
}

/** The codes the kit itself stores, for failures no check names. */
export interface KitCodes {
  /** The input is not of the type the schema takes, such as a number where text was asked. */
  "sorus-form/type": NoParams;
  /** A value outside a set of literals; `values` are the literals the schema accepts. */
  "sorus-form/literal": { readonly values: ReadonlyArray<unknown> };
  /** A key the schema requires is missing. */
  "sorus-form/missing": NoParams;
  /** A key the schema does not declare. */
  "sorus-form/unexpected-key": NoParams;
  /**
   * The schema refused the value with neither a code nor a check id, or a
   * `Form.checkEffect` run failed or died; also reported to `onError`.
   */
  "sorus-form/unknown": NoParams;
  /** `Form.NumberInput` or `Form.DateInput` got an empty box. */
  "sorus-form/required": NoParams;
  /** `Form.NumberInput` got text that is not a finite number. */
  "sorus-form/number": NoParams;
  /** `Form.DateInput` got text that is not a date. */
  "sorus-form/date": NoParams;
}

type Registered = [keyof IssueCodes] extends [never] ? false : true;

/**
 * A code an issue may carry. Until an application registers `IssueCodes`, any
 * string; after, the registered codes, the kit's, and the ids of Effect's checks.
 */
export type IssueCode = Registered extends true
  ? keyof IssueCodes | keyof KitCodes | keyof CheckParams
  : string;

/** The params a code carries. */
export type IssueParams<C extends IssueCode> = C extends keyof IssueCodes
  ? IssueCodes[C]
  : C extends keyof KitCodes
    ? KitCodes[C]
    : C extends keyof CheckParams
      ? CheckParams[C]
      : IssueParamsOf;

/**
 * What a form stores for a failure: a code and its params, never a message.
 * A union over the codes, so a `switch` on `code` narrows `params`.
 */
export type Issue = {
  readonly [C in IssueCode]: { readonly code: C; readonly params: IssueParams<C> };
}[IssueCode];

/** An issue and where it belongs, relative to the part that reports it. */
export type PathIssue = Issue & { readonly path: ReadonlyArray<PathKey> };

/** A code whose params are empty, so it may be given alone. */
export type BareCode = { [C in IssueCode]: NoParams extends IssueParams<C> ? C : never }[IssueCode];

/** The loose shape the kit handles at run time. */
export interface AnyIssue {
  readonly code: string;
  readonly params: IssueParamsOf;
}

/** An `AnyIssue` with its path. */
export interface AnyPathIssue extends AnyIssue {
  readonly path: ReadonlyArray<PathKey>;
}

const noParams: IssueParamsOf = Object.freeze({});

/** A code given alone, or an issue, as the loose shape. */
export const issueOf = (issue: string | AnyIssue): AnyIssue =>
  typeof issue === "string" ? { code: issue, params: noParams } : issue;

/**
 * `submit` or `reveal` found the form holding issues, from its own rules or a
 * `reject` made before the run started, and a run never ran. A condition the
 * caller handles: it carries every issue
 * at or below the part, with paths relative to it.
 */
export class FormInvalidError extends SorusError {
  readonly _tag = "FormInvalidError" as const;
  readonly issues: ReadonlyArray<PathIssue>;

  constructor(issues: ReadonlyArray<AnyPathIssue>) {
    super(
      `sorus-form: the form has ${issues.length} issue${issues.length === 1 ? "" : "s"}: ${issues
        .slice(0, 5)
        .map(({ path, code }) => (path.length === 0 ? code : `${path.join(".")}: ${code}`))
        .join(", ")}`,
    );
    this.issues = issues as ReadonlyArray<PathIssue>;
  }

  override toJSON(): Record<string, unknown> {
    return { ...super.toJSON(), issues: this.issues };
  }
}

/**
 * A run of `submit(run)` called `reject`, on the form or any part of it, and
 * then succeeded or failed with `FormInvalidError` or `FormRejectedError`.
 * A condition the caller handles: it carries every issue of the form when the
 * run ended, which may be none, since `reject([])` counts too.
 */
export class FormRejectedError extends SorusError {
  readonly _tag = "FormRejectedError" as const;
  readonly issues: ReadonlyArray<PathIssue>;

  constructor(issues: ReadonlyArray<AnyPathIssue>) {
    super(
      `sorus-form: the submit was rejected with ${issues.length} issue${issues.length === 1 ? "" : "s"}${
        issues.length === 0 ? "" : ": "
      }${issues
        .slice(0, 5)
        .map(({ path, code }) => (path.length === 0 ? code : `${path.join(".")}: ${code}`))
        .join(", ")}`,
    );
    this.issues = issues as ReadonlyArray<PathIssue>;
  }

  override toJSON(): Record<string, unknown> {
    return { ...super.toJSON(), issues: this.issues };
  }
}

/**
 * A submit was refused because another one holds the form: `$isSubmitting`
 * reads true. A condition the caller handles; the running submit goes on.
 */
export class FormSubmittingError extends SorusError {
  readonly _tag = "FormSubmittingError" as const;

  constructor() {
    super("sorus-form: a submit is already running; $isSubmitting reads true until it ends");
  }
}

declare module "@frondruntime/sorus-core" {
  interface SorusErrorByTag {
    FormInvalidError: FormInvalidError;
    FormRejectedError: FormRejectedError;
    FormSubmittingError: FormSubmittingError;
  }
}

declare module "effect/Schema" {
  namespace Annotations {
    interface Augment {
      /**
       * The code a form stores when this check fails (`@frondruntime/sorus-form`).
       * Typed by the codes the application registers in `IssueCodes`.
       */
      readonly issue?: IssueCode | undefined;
    }
  }
}

interface Representation {
  readonly id?: unknown;
  readonly payload?: unknown;
}

/** The code and params a node's annotations give: `issue`, then `message`, then a check's id. */
const fromAnnotations = (annotations: unknown): AnyIssue | undefined => {
  if (typeof annotations !== "object" || annotations === null) {
    return undefined;
  }
  const { issue, message, representation } = annotations as {
    readonly issue?: unknown;
    readonly message?: unknown;
    readonly representation?: Representation;
  };
  const payload = representation?.payload;
  const params =
    typeof payload === "object" && payload !== null ? (payload as IssueParamsOf) : noParams;
  if (typeof issue === "string") {
    return { code: issue, params };
  }
  if (typeof message === "string") {
    return { code: message, params: noParams };
  }
  const id = representation?.id;
  return typeof id === "string" && id.startsWith("effect/schema/is")
    ? { code: id, params }
    : undefined;
};

const keyOf = (key: PropertyKey): PathKey => (typeof key === "symbol" ? String(key) : key);

/** The misuse a schema failure with no code is: reported to the realm's `onError`, never thrown. */
const missingCode = (path: ReadonlyArray<PathKey>, issue: SchemaIssue.Issue): SorusUsageError =>
  new SorusUsageError(
    "sorus-form/issue-without-code",
    `sorus-form: a schema failed at ${path.length === 0 ? "the part itself" : path.join(".")} with no issue code ("${String(issue)}"); give the check an { issue } annotation or have its filter return a code`,
  );

const kit = (code: keyof KitCodes, params: IssueParamsOf = noParams): AnyIssue => ({
  code,
  params,
});

/** The literals a union of literals accepts, or `undefined` when it holds anything else. */
const literalsOf = (ast: SchemaAST.AST): ReadonlyArray<unknown> | undefined => {
  if (ast._tag === "Literal") {
    return [ast.literal];
  }
  if (ast._tag === "Union") {
    const values: Array<unknown> = [];
    for (const member of ast.types) {
      if (member._tag !== "Literal") {
        return undefined;
      }
      values.push(member.literal);
    }
    return values;
  }
  return undefined;
};

/**
 * Walks a schema issue into codes with paths. Effect's text never enters an
 * issue: a failure no code names takes `sorus-form/unknown` and is reported.
 */
const collect = (
  issue: SchemaIssue.Issue,
  path: ReadonlyArray<PathKey>,
  out: Array<AnyPathIssue>,
  report: (error: unknown) => void,
): void => {
  const push = (found: AnyIssue): void => {
    out.push({ path, code: found.code, params: found.params });
  };
  const unknown = (): void => {
    report(missingCode(path, issue));
    push(kit("sorus-form/unknown"));
  };
  switch (issue._tag) {
    case "Filter": {
      const found = fromAnnotations(issue.filter.annotations);
      if (found === undefined) {
        collect(issue.issue, path, out, report);
      } else {
        push(found);
      }
      return;
    }
    case "Pointer":
      collect(issue.issue, [...path, ...issue.path.map(keyOf)], out, report);
      return;
    case "Encoding": {
      const found = fromAnnotations(issue.ast.annotations);
      if (found === undefined) {
        collect(issue.issue, path, out, report);
      } else {
        push(found);
      }
      return;
    }
    case "Composite":
    case "AnyOf": {
      const found = fromAnnotations(issue.ast.annotations);
      if (found !== undefined) {
        push(found);
        return;
      }
      if (issue._tag === "AnyOf") {
        const values = literalsOf(issue.ast);
        if (values !== undefined) {
          push(kit("sorus-form/literal", { values }));
          return;
        }
      }
      if (issue.issues.length === 0) {
        if (issue._tag === "AnyOf") {
          push(kit("sorus-form/type"));
        } else {
          unknown();
        }
        return;
      }
      for (const child of issue.issues) {
        collect(child, path, out, report);
      }
      return;
    }
    case "InvalidType": {
      const found = fromAnnotations(issue.ast.annotations);
      if (found !== undefined) {
        push(found);
        return;
      }
      const values = literalsOf(issue.ast);
      push(values === undefined ? kit("sorus-form/type") : kit("sorus-form/literal", { values }));
      return;
    }
    case "MissingKey": {
      const found = fromAnnotations(issue.annotations);
      push(found ?? kit("sorus-form/missing"));
      return;
    }
    case "UnexpectedKey": {
      const found = fromAnnotations(issue.ast.annotations);
      push(found ?? kit("sorus-form/unexpected-key"));
      return;
    }
    case "InvalidValue":
    case "Forbidden": {
      const found = fromAnnotations(issue.annotations);
      if (found === undefined) {
        unknown();
      } else {
        push(found);
      }
      return;
    }
    case "OneOf": {
      const found = fromAnnotations(issue.ast.annotations);
      if (found === undefined) {
        unknown();
      } else {
        push(found);
      }
      return;
    }
  }
};

/** The codes a schema issue holds, in the order the schema checked them. */
export const issuesOf = (
  issue: SchemaIssue.Issue,
  report: (error: unknown) => void,
): ReadonlyArray<AnyPathIssue> => {
  const out: Array<AnyPathIssue> = [];
  collect(issue, [], out, report);
  return out;
};

/** Sends an error with no caller to the realm's `onError`. */
export const reporter =
  (realm: Realm) =>
  (error: unknown): void => {
    if (realm instanceof ObservableRealm) {
      reportAside(realm, error);
    } else {
      queueMicrotask(() => {
        throw error;
      });
    }
  };

export const samePath = (left: ReadonlyArray<PathKey>, right: ReadonlyArray<PathKey>): boolean =>
  left.length === right.length && left.every((key, index) => key === right[index]);

/** Params compared as data: arrays and plain records by their entries, a `RegExp` by its source and flags. */
const sameData = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) {
    return true;
  }
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameData(value, right[index]))
    );
  }
  if (left instanceof RegExp || right instanceof RegExp) {
    return (
      left instanceof RegExp &&
      right instanceof RegExp &&
      left.source === right.source &&
      left.flags === right.flags
    );
  }
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        sameData((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
};

/** Same code and params, compared as data, so a decode that finds the same issue again changes nothing. */
export const sameIssue = (left: AnyIssue, right: AnyIssue): boolean =>
  left.code === right.code && sameData(left.params, right.params);

export const sameIssues = (
  left: ReadonlyArray<AnyPathIssue>,
  right: ReadonlyArray<AnyPathIssue>,
): boolean =>
  left.length === right.length &&
  left.every((entry, index) => {
    const other = right[index] as AnyPathIssue;
    return sameIssue(entry, other) && samePath(entry.path, other.path);
  });

export const prefix = (
  key: PathKey,
  issues: ReadonlyArray<AnyPathIssue>,
): ReadonlyArray<AnyPathIssue> =>
  issues.map(({ path, code, params }) => ({ path: [key, ...path], code, params }));
