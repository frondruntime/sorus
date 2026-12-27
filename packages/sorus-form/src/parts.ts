/**
 * The parts at run time: a field, a group, and a list, built from their
 * declarations in a realm. Each is plain state in that realm: boxes for what
 * the user did, and computed values for everything derived from it, so every
 * member is read with `read` and follows what it reads.
 */

import {
  type Box,
  Computed,
  type Read,
  Realm,
  SorusUsageError,
  Source,
  type Write,
} from "@frondruntime/sorus";
import {
  acceptAll,
  makeBox as makeSorusBox,
  onDispose,
  peek,
  realmOf,
} from "@frondruntime/sorus/internal";
import { Effect, Result, Schema } from "effect";
import {
  type Declaration,
  defaultShow,
  type FieldDeclaration,
  type GroupDeclaration,
  type ListDeclaration,
  type Show,
} from "./declare.ts";
import { type AnyDecoded, decoding, type Gate, type Runner } from "./decoding.ts";
import {
  type AnyIssue,
  type AnyPathIssue,
  FormInvalidError,
  issueOf,
  type PathKey,
  prefix,
  sameIssue,
  sameIssues,
  samePath,
} from "./issues.ts";
import type { Lifetime } from "./lifetime.ts";
import type { AnyPart, Focusable, ResetOptions } from "./parts-types.ts";

/** What every part of one form shares: its lifetime and the dependencies its state reads. */
export interface Scope {
  readonly lifetime: Lifetime;
  readonly dependencies: unknown;
  /** Every `Form.checkEffect` made on a part of the form, so one left out of its entry throws. */
  readonly checkEffects: Array<CheckEffect>;
  /**
   * How many times `reject` ran on a part of the form. A submit takes it once
   * it has written its hold and compares it when its run ends: a call
   * counted between them ends it `Rejected` when the run succeeds or fails with
   * `FormInvalidError` or `FormRejectedError`, and any other failure of the run
   * keeps its own outcome.
   * Not tracked: nothing reads it in a read.
   */
  readonly rejections: { count: number };
}

/** The code and params of an issue with a path, or `undefined`. */
const issueAt = (issue: AnyPathIssue | undefined): AnyIssue | undefined =>
  issue === undefined ? undefined : { code: issue.code, params: issue.params };

const sameOptionalIssue = (left: AnyIssue | undefined, right: AnyIssue | undefined): boolean =>
  left === undefined || right === undefined ? left === right : sameIssue(left, right);

/** A box the form keeps for itself, compared by identity. */
export const cell = <Value>(realm: Realm, initial: Value): Box<Value> =>
  makeSorusBox(realm, acceptAll, Object.is, initial, undefined);

/**
 * Waits until `ready` reads true. A realm that is disposed, or already is,
 * never validates again, so the wait ends interrupted instead of hanging.
 */
const waitUntil = (realm: Realm, ready: (read: Read) => boolean): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (Realm.status(realm) !== "open") {
      resume(Effect.interrupt);
      return;
    }
    if (Realm.untracked(realm, ready)) {
      resume(Effect.void);
      return;
    }
    let stop: (() => void) | undefined;
    let forget: (() => void) | undefined;
    let done = false;
    stop = Realm.watch(realm, ready, (value) => {
      if (value && !done) {
        done = true;
        queueMicrotask(() => stop?.());
        forget?.();
        resume(Effect.void);
      }
      return undefined;
    });
    forget = onDispose(realm, () => {
      if (done) return;
      done = true;
      resume(Effect.interrupt);
    });
    return Effect.sync(() => {
      stop?.();
      stop = undefined;
      forget?.();
      forget = undefined;
    });
  });

const outOfRange = (call: string, index: number, length: number): SorusUsageError =>
  new SorusUsageError(
    "sorus-form/index-out-of-range",
    `sorus-form: ${call} got index ${index}, outside a list of ${length} item${length === 1 ? "" : "s"}`,
  );

// The tree

interface Attachment {
  readonly container: Branch;
  readonly key: PathKey;
}

/** What a part's entry in `state` gives it, read in tracked places. */
export interface Rules {
  readonly included?: Computed<boolean>;
  readonly disabled?: Computed<boolean>;
  /** The entry's `$issues`, checked to be an array when read. */
  readonly issues?: Computed<unknown>;
  /** The run behind a `Form.checkEffect` placed as the entry's `$issues`: its issues, `undefined` while it runs. */
  readonly check?: Runner<ReadonlyArray<AnyIssue>>;
  readonly normalize?: (read: Read, input: unknown) => unknown;
}

/** A `Form.checkEffect`: the field it reads and the run behind it. */
export interface CheckEffect {
  readonly field: Base;
  readonly runner: Runner<ReadonlyArray<AnyIssue>>;
  placed: boolean;
}

/** The check effects by the computed value `Form.checkEffect` answered. */
export const checkEffects = new WeakMap<object, CheckEffect>();

/** The issues the Effect check of a part puts on it, none while it runs. */
const checked = (rules: Rules, read: Read): ReadonlyArray<AnyPathIssue> =>
  rules.check === undefined
    ? []
    : (read(rules.check.$value) ?? []).map(({ code, params }) => ({ path: [], code, params }));

/** What an entry's `$issues` answered, as issues; anything but an array of codes and issues throws. */
export const issuesAnswer = (answer: unknown): ReadonlyArray<AnyIssue> => {
  const refuse = (what: unknown): SorusUsageError =>
    new SorusUsageError(
      "sorus-form/issues-not-array",
      `sorus-form: an entry's $issues answered ${describe(what)}; it answers an array of codes and { code, params } issues, [] for none`,
    );
  if (!Array.isArray(answer)) throw refuse(answer);
  return answer.map((item: unknown) => {
    if (typeof item === "string") return issueOf(item);
    if (typeof item === "object" && item !== null && typeof (item as AnyIssue).code === "string") {
      const { code, params } = item as AnyIssue;
      return params === undefined ? issueOf(code) : { code, params };
    }
    throw refuse(item);
  });
};

const describe = (value: unknown): string =>
  value === undefined
    ? "undefined"
    : typeof value === "string"
      ? `"${value}", one code`
      : Effect.isEffect(value)
        ? "an Effect; a check that needs a service is Form.checkEffect"
        : typeof value === "object" && value !== null && "code" in value
          ? "one issue"
          : typeof value;

/** The issues of a part's entry, read only while its schemas accept the input. */
const entryIssues = (rules: Rules, read: Read): ReadonlyArray<AnyPathIssue> =>
  rules.issues === undefined
    ? []
    : issuesAnswer(read(rules.issues)).map(({ code, params }) => ({ path: [], code, params }));

const noRules: Rules = {};

/** A kit member that reads rules, read before the form's rules ran. */
const rulesMissing = (): SorusUsageError =>
  new SorusUsageError(
    "sorus-form/rules-missing",
    "sorus-form: a part's issues or flags were read before its form's rules ran; `readonly rules = Form.rules(this, { ... })` runs in the body, so a member that reads them when it is made comes after it",
  );

/** A field with no start: no `initial` in its declaration, none from `make`, and no `$initial` rule. */
export const startMissing = (where: string): SorusUsageError =>
  new SorusUsageError(
    "sorus-form/start-missing",
    `sorus-form: ${where} has no start; declare one with Form.field(schema, { initial }), give it to make, or give the field an $initial rule`,
  );

/** A start given to a field whose rules give `$initial`. */
export const startTwice = (where: string): SorusUsageError =>
  new SorusUsageError(
    "sorus-form/start-twice",
    `sorus-form: ${where} got a start, and its rules give $initial; the field follows $initial, so make takes no start for it`,
  );

/** Whether `value` is a box, a computed value, or an atom Sorus made. */
const isObservable = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  try {
    realmOf(value as Computed<unknown>);
    return true;
  } catch {
    return false;
  }
};

const notObservable = (label: string, key: string, value: unknown): SorusUsageError =>
  new SorusUsageError(
    "sorus-form/not-observable",
    `sorus-form: ${label} gives ${key} ${typeof value === "function" ? "a function" : describe(value)}; a $ key takes a computed value, an existing $ member or Computed.make(realm, (read) => ...)`,
  );

const rulesIncomplete = (message: string): SorusUsageError =>
  new SorusUsageError("sorus-form/rules-incomplete", `sorus-form: ${message}`);

const unknownKey = (message: string): SorusUsageError =>
  new SorusUsageError("sorus-form/unknown-key", `sorus-form: ${message}`);

const commonKeys = ["$issues", "$isDisabled", "$isIncluded"] as const;

/** An entry as the kit reads it at run time. */
interface EntryRecord {
  readonly initial?: unknown;
  readonly $initial?: unknown;
  readonly $issues?: unknown;
  readonly $isDisabled?: unknown;
  readonly $isIncluded?: unknown;
  readonly normalize?: unknown;
  readonly fields?: unknown;
}

/**
 * Applies a group's rules: an entry for any of its parts, `{}` for the rest.
 * `label` names where they were written, for the messages.
 */
export const applyEntries = (
  read: Read,
  write: Write,
  group: GroupPart,
  entries: unknown,
  label: string,
): void => {
  if (typeof entries !== "object" || entries === null) {
    throw rulesIncomplete(`${label} is not a record of rules, keyed by part`);
  }
  const unknown = Object.keys(entries).filter((key) => !Object.hasOwn(group.fields, key));
  if (unknown.length > 0) {
    throw new SorusUsageError(
      "sorus-form/rule-unknown-part",
      `sorus-form: ${label} gives rules for ${unknown.map((key) => `"${key}"`).join(", ")}, which the group does not declare; rules are keyed by part`,
    );
  }
  for (const [key, part] of Object.entries(group.fields)) {
    const entry = (entries as Record<string, unknown>)[key];
    part.applyEntry(read, write, entry === undefined ? {} : entry, `${label}, "${key}"`);
  }
};

/**
 * Writes the starts `make` gives, below `group`: a field's input, a list's
 * items, a group's record. Runs before the class body, so a member reads
 * every value from its first line.
 */
export const applyStarts = (
  read: Read,
  write: Write,
  group: GroupPart,
  starts: unknown,
  where: string,
): void => {
  if (typeof starts !== "object" || starts === null) {
    throw new SorusUsageError(
      "sorus-form/start-unknown-part",
      `sorus-form: ${where === "" ? "make" : where} got ${describe(starts)} as its start; a group's start is a record keyed by part`,
    );
  }
  for (const [key, value] of Object.entries(starts)) {
    const part = group.fields[key];
    const at = where === "" ? `"${key}"` : `${where}."${key}"`;
    if (part === undefined) {
      throw new SorusUsageError(
        "sorus-form/start-unknown-part",
        `sorus-form: make got a start for ${at}, which the form does not declare`,
      );
    }
    if (value === undefined) continue;
    if (part instanceof FieldPart) {
      if (part.derives()) throw startTwice(`the field ${at}`);
      part.start(write, value);
    } else if (part instanceof GroupPart) {
      applyStarts(read, write, part, value, at);
    } else if (part instanceof ListPart) {
      if (!Array.isArray(value)) {
        throw new SorusUsageError(
          "sorus-form/start-unknown-part",
          `sorus-form: make got ${describe(value)} for the list ${at}; a list's start is an array of items`,
        );
      }
      part.resetIn(read, write, value, {});
    }
  }
};

/** Throws `sorus-form/start-missing` for the first field at or below `part` with no start. */
export const verifyStarted = (read: Read, part: Base, where: string): void => {
  if (part instanceof FieldPart) {
    if (!part.hasStart()) throw startMissing(where === "" ? "a list's item" : `the field ${where}`);
    return;
  }
  for (const [key, child] of (part as Branch).children(read)) {
    verifyStarted(read, child, where === "" ? `"${String(key)}"` : `${where}."${String(key)}"`);
  }
};

/** Whether `part` is `root` or sits below it. */
const isWithin = (part: Base, root: Base): boolean => {
  let current: Base | undefined = part;
  while (current !== undefined) {
    if (current === root) return true;
    current = peek(current.$parent)?.container;
  }
  return false;
};

/**
 * Throws when an Effect check made for a field at or below `root` was not
 * taken by that field's entry. Checks below `root` leave the scope's list.
 */
export const verifyPlaced = (scope: Scope, root: Base): void => {
  const below = scope.checkEffects.filter((check) => isWithin(check.field, root));
  const unplaced = below.filter((check) => !check.placed);
  for (const check of below) {
    scope.checkEffects.splice(scope.checkEffects.indexOf(check), 1);
  }
  if (unplaced.length > 0) {
    throw new SorusUsageError(
      "sorus-form/check-effect-unplaced",
      "sorus-form: a Form.checkEffect was not placed as the $issues of its own field's entry; it runs only there",
    );
  }
};

/** What field, group, and list share: their place in the tree and their show and rejection state. */
export abstract class Base {
  abstract readonly kind: "field" | "group" | "list";
  readonly realm: Realm;
  readonly $path: Computed<ReadonlyArray<PathKey>>;
  readonly $name: Computed<string>;
  readonly $isDisabled: Computed<boolean>;
  readonly $isIncluded: Computed<boolean>;
  readonly $submitCount: Computed<number>;
  readonly $isValid: Computed<boolean>;
  readonly $isErrorShown: Computed<boolean>;
  readonly $error: Computed<AnyIssue | undefined>;
  readonly $isSubmitting: Computed<boolean>;
  readonly $isBusy: Computed<boolean>;
  readonly lifetime: Lifetime;
  readonly scope: Scope;

  readonly $output: Computed<unknown>;
  /** Whether the output may leave the part out: its entry then holds `$isIncluded`. */
  readonly optional: boolean;

  abstract readonly $value: Computed<unknown>;
  abstract readonly $initial: Computed<unknown>;
  abstract readonly $decoded: Computed<AnyDecoded | undefined>;
  abstract readonly $issues: Computed<ReadonlyArray<AnyPathIssue>>;
  abstract readonly $errors: Computed<ReadonlyArray<AnyPathIssue>>;
  abstract readonly $issue: Computed<AnyIssue | undefined>;
  abstract readonly $isDirty: Computed<boolean>;
  abstract readonly $dirtyDecoded: Computed<unknown>;
  abstract readonly $dirtyPaths: Computed<ReadonlyArray<ReadonlyArray<PathKey>>>;
  abstract readonly $isTouched: Computed<boolean>;
  abstract readonly $isFocused: Computed<boolean>;
  abstract readonly $changed: Computed<number>;
  abstract readonly $isEmpty: Computed<boolean>;
  abstract readonly $isValidating: Computed<boolean>;

  readonly $parent: Box<Attachment | undefined>;
  /** Submits counted at this part: only a form's root counts them. */
  readonly $submits: Box<number>;
  /** A form's root holds a submit here; every other part reads the root's. */
  protected submittingBox: Box<boolean> | undefined;
  protected readonly $forced: Box<boolean | undefined>;
  protected readonly $invalid: Box<ReadonlyArray<AnyPathIssue>>;
  protected readonly $validated: Box<boolean>;
  /** See `ShowContext.isSeen`. */
  protected readonly $seen: Box<boolean>;
  /**
   * What the part's entry gives it; `undefined` until its form's or group's
   * state stated it. Named with `~` so a member of a form class's body, such
   * as an application's own `$entry`, never shadows it.
   */
  protected readonly "~entry": Box<Rules | undefined>;
  /**
   * What a form's root starts every id with: its name, then its number in the
   * realm or the key `useForm` gives it. Set in the form's constructor, before
   * its class body runs.
   */
  "~idStart": string | undefined;
  private urgency = 0;

  constructor(
    realm: Realm,
    optional: boolean,
    private readonly ownShow: Show | undefined,
    name: string | undefined,
    scope: Scope,
  ) {
    this.realm = realm;
    this.optional = optional;
    this.scope = scope;
    this["~entry"] = cell<Rules | undefined>(realm, undefined);
    this.lifetime = scope.lifetime;
    this.$parent = cell<Attachment | undefined>(realm, undefined);
    this.$submits = cell(realm, 0);
    this.$forced = cell<boolean | undefined>(realm, undefined);
    this.$invalid = cell<ReadonlyArray<AnyPathIssue>>(realm, []);
    this.$validated = cell(realm, false);
    this.$seen = cell(realm, false);

    this.$path = Computed.make(
      realm,
      (read) => {
        const parent = read(this.$parent);
        if (parent === undefined) {
          return [];
        }
        const segment = parent.container.segmentOf(read, parent.key);
        return segment === undefined
          ? read(parent.container.$path)
          : [...read(parent.container.$path), segment];
      },
      { equals: samePath },
    );
    // Only the root's id start begins an id.
    this.$name = Computed.make(realm, (read) => {
      const parent = read(this.$parent);
      return parent === undefined
        ? (this["~idStart"] ?? name ?? "form")
        : read(parent.container.$name);
    });
    this.$isDisabled = Computed.make(realm, (read) => {
      const disabled = this.rulesOf(read).disabled;
      if (disabled !== undefined && read(disabled)) {
        return true;
      }
      const parent = read(this.$parent);
      return parent === undefined ? false : read(parent.container.$isDisabled);
    });
    this.$isIncluded = Computed.make(realm, (read) => {
      const included = this.rulesOf(read).included;
      if (included !== undefined && !read(included)) {
        return false;
      }
      const parent = read(this.$parent);
      return parent === undefined ? true : read(parent.container.$isIncluded);
    });
    this.$submitCount = Computed.make(realm, (read) => {
      const parent = read(this.$parent);
      return read(this.$submits) + (parent === undefined ? 0 : read(parent.container.$submitCount));
    });
    // A failure with no issues (an effectful run that failed for another
    // reason) is not valid either, so `$isValid` agrees with what submit does.
    this.$isValid = Computed.make(realm, (read) => {
      if (read(this.$issues).length > 0) {
        return false;
      }
      const decoded = read(this.$decoded);
      return decoded === undefined || Result.isSuccess(decoded);
    });
    this.$isErrorShown = Computed.make(realm, (read) => {
      const forced = read(this.$forced);
      if (forced !== undefined) {
        return forced;
      }
      return this.show(read)({
        isTouched: read(this.$isTouched),
        isFocused: read(this.$isFocused),
        isDirty: read(this.$isDirty),
        changed: read(this.$changed),
        submitCount: read(this.$submitCount),
        isValidated: this.validated(read),
        isSeen: read(this.$seen),
        isRejected: read(this.$invalid).length > 0,
      });
    });
    this.$error = Computed.make(realm, (read) =>
      read(this.$isErrorShown) ? read(this.$issue) : undefined,
    );
    this.$isSubmitting = Computed.make(realm, (read) => {
      const parent = read(this.$parent);
      if (parent !== undefined) {
        return read(parent.container.$isSubmitting);
      }
      return this.submittingBox === undefined ? false : read(this.submittingBox);
    });
    this.$isBusy = Computed.make(
      realm,
      (read) => read(this.$isSubmitting) || read(this.$isValidating),
    );
    this.$output = Computed.make(realm, (read) => {
      const decoded = read(this.$decoded);
      return decoded !== undefined && Result.isSuccess(decoded) ? decoded.success : undefined;
    });
  }

  /** What the part's rules give it; throws `sorus-form/rules-missing` before its rules ran. */
  protected rulesOf(read: Read): Rules {
    const rules = read(this["~entry"]);
    if (rules === undefined) {
      throw rulesMissing();
    }
    return rules;
  }

  /** What the entry gives, read without tracking: `{}` before its state ran. */
  protected currentRules(): Rules {
    return peek(this["~entry"]) ?? noRules;
  }

  /** Whether a state gave the part its entry. Not tracked. */
  hasEntry(): boolean {
    return peek(this["~entry"]) !== undefined;
  }

  /** Gives the part what an entry states for it; a list item or a form's root takes none. */
  installRules(write: Write, rules: Rules = noRules): void {
    write(this["~entry"], rules);
  }

  /** Applies this part's entry in a `state`: its `$` keys, and where it starts. */
  abstract applyEntry(read: Read, write: Write, entry: unknown, label: string): void;

  /**
   * Reads the keys every entry shares, refusing any key outside `commonKeys`
   * and `own`. A `Form.checkEffect` as `$issues` is taken only by its own field.
   */
  protected readEntry(
    entry: unknown,
    label: string,
    own: ReadonlyArray<string>,
  ): { readonly rules: Rules; readonly entry: EntryRecord } {
    if (typeof entry !== "object" || entry === null) {
      throw rulesIncomplete(`${label} is not a record of rules; a part with none is {}`);
    }
    const record = entry as EntryRecord;
    for (const key of Object.keys(record)) {
      if (key === "initial") {
        throw new SorusUsageError(
          "sorus-form/initial-in-rules",
          `sorus-form: ${label} holds initial; rules say nothing of where a part starts: declare it with Form.field(schema, { initial }) or Form.list(item, { initial }), or give it to make`,
        );
      }
      if (key === "normalize" && this.kind !== "field") {
        throw new SorusUsageError(
          "sorus-form/normalize-not-field",
          `sorus-form: ${label} holds normalize, and the part is a ${this.kind}; only a field normalizes its input`,
        );
      }
      if (!(commonKeys as ReadonlyArray<string>).includes(key) && !own.includes(key)) {
        throw unknownKey(
          `${label} holds "${key}"; a ${this.kind}'s entry takes ${[...commonKeys, ...own].map((name) => `"${name}"`).join(", ")}`,
        );
      }
    }
    for (const key of [...commonKeys, ...(own.includes("$initial") ? ["$initial"] : [])]) {
      const value = (record as Readonly<Record<string, unknown>>)[key];
      if (value !== undefined && !isObservable(value)) {
        throw notObservable(label, key, value);
      }
    }
    if (record.$isIncluded !== undefined && !this.optional) {
      throw new SorusUsageError(
        "sorus-form/is-included-not-optional",
        `sorus-form: ${label} holds $isIncluded, and the part is not declared optional; declare it with optional: true`,
      );
    }
    if (record.$isIncluded === undefined && this.optional) {
      throw rulesIncomplete(
        `${label} has no $isIncluded, and the part is declared optional: true; its rules state when it is included`,
      );
    }
    const issues = record.$issues as Computed<unknown> | undefined;
    const check = issues === undefined ? undefined : checkEffects.get(issues);
    if (check !== undefined) {
      if (check.field !== this) {
        throw new SorusUsageError(
          "sorus-form/check-effect-unplaced",
          `sorus-form: ${label} takes a Form.checkEffect made for another field; a check effect is the $issues of its own field's entry`,
        );
      }
      check.placed = true;
    }
    const rules: Rules = {
      ...(record.$isIncluded === undefined
        ? {}
        : { included: record.$isIncluded as Computed<boolean> }),
      ...(record.$isDisabled === undefined
        ? {}
        : { disabled: record.$isDisabled as Computed<boolean> }),
      ...(issues === undefined ? {} : check === undefined ? { issues } : { check: check.runner }),
    };
    return { rules, entry: record };
  }

  /** Validated here or at a part above. */
  validated(read: Read): boolean {
    if (read(this.$validated)) {
      return true;
    }
    const parent = read(this.$parent);
    return parent === undefined ? false : parent.container.validated(read);
  }

  /** A `validate()` on this part or a part above is waiting: effectful runs skip their debounce. */
  urgent(): boolean {
    return this.urgency > 0 || (peek(this.$parent)?.container.urgent() ?? false);
  }

  show(read: Read): Show {
    if (this.ownShow !== undefined) {
      return this.ownShow;
    }
    const parent = read(this.$parent);
    return parent === undefined ? defaultShow : parent.container.show(read);
  }

  /** Issues for this part from the schemas and checks above it. */
  protected routed(read: Read): ReadonlyArray<AnyPathIssue> {
    const parent = read(this.$parent);
    return parent === undefined ? [] : parent.container.routedTo(read, parent.key);
  }

  /** The part under `path`, or `undefined`. */
  abstract select(path: ReadonlyArray<PathKey>): Base | undefined;

  at(path: ReadonlyArray<PathKey>): AnyPart | undefined {
    return this.select(path) as AnyPart | undefined;
  }
  /** Adds issues at this part itself. */
  abstract place(write: Write, issues: ReadonlyArray<AnyPathIssue>): void;
  abstract skipDebounce(): void;
  abstract markValidated(write: Write): void;
  /** Touches every field and marks the issues shown, as a submit does. */
  abstract submitted(read: Read, write: Write): void;
  abstract clearIssuesIn(write: Write): void;
  abstract forceIn(write: Write, on: boolean | undefined): void;
  abstract resetIn(read: Read, write: Write, initial: unknown, options: ResetOptions): void;
  abstract changeIn(read: Read, write: Write, value: unknown): void;
  abstract clearIn(read: Read, write: Write): void;
  abstract encode(output: unknown): unknown;
  abstract focus(): void;
  /** The issues this part's own error shows: a field's, or a group's or list's at itself. */
  protected abstract ownIssues(read: Read): ReadonlyArray<AnyPathIssue>;

  reject(issues: string | AnyIssue | ReadonlyArray<AnyPathIssue>): void {
    const entries: ReadonlyArray<AnyPathIssue> =
      typeof issues === "string" || !Array.isArray(issues)
        ? [{ path: [], ...issueOf(issues as string | AnyIssue) }]
        : (issues as ReadonlyArray<AnyPathIssue>);
    this.scope.rejections.count += 1;
    Realm.update(this.realm, (_read, write) => {
      const kept: Array<AnyPathIssue> = [];
      for (const entry of entries) {
        const target = entry.path.length === 0 ? undefined : this.select(entry.path);
        if (target === undefined) {
          kept.push(entry);
        } else {
          target.place(write, [{ path: [], code: entry.code, params: entry.params }]);
        }
      }
      if (kept.length > 0) {
        this.place(write, kept);
      }
      return undefined;
    });
  }

  clearIssues(): void {
    Realm.update(this.realm, (_read, write) => {
      this.clearIssuesIn(write);
      return undefined;
    });
  }

  showErrors(on?: boolean): void {
    Realm.update(this.realm, (_read, write) => {
      this.forceIn(write, on);
      return undefined;
    });
  }

  change(value: unknown): void {
    Realm.update(this.realm, (read, write) => {
      this.changeIn(read, write, value);
      return undefined;
    });
  }

  reset(initial?: unknown, options: ResetOptions = {}): void {
    Realm.update(this.realm, (read, write) => {
      this.resetIn(read, write, initial, options);
      return undefined;
    });
  }

  clear(): void {
    Realm.update(this.realm, (read, write) => {
      this.clearIn(read, write);
      return undefined;
    });
  }

  validate(): Effect.Effect<void> {
    return Effect.suspend(() => {
      // A disposed realm or form never validates, and observing or updating
      // a disposed realm throws.
      if (Realm.status(this.realm) !== "open" || !this.lifetime.open) return Effect.interrupt;
      // Observing the decoded value starts its effectful runs and, through a
      // group's or list's decoded value, those of every part below; observing
      // the issues starts the effectful checks at and below.
      const releaseDecoded = observeOnce(this.$decoded);
      const releaseIssues = observeOnce(this.$issues);
      const release = (): void => {
        releaseDecoded();
        releaseIssues();
      };
      this.urgency += 1;
      Realm.update(this.realm, (_read, write) => {
        this.markValidated(write);
        return undefined;
      });
      this.skipDebounce();
      return this.lifetime.until(waitUntil(this.realm, (read) => !read(this.$isValidating))).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.urgency -= 1;
            release();
          }),
        ),
      );
    });
  }

  reveal(): Effect.Effect<unknown, FormInvalidError> {
    return this.validate().pipe(
      Effect.andThen(
        Effect.suspend((): Effect.Effect<unknown, FormInvalidError> => {
          // After validation, so the issues of effectful decodes are revealed too.
          Realm.update(this.realm, (read, write) => {
            this.submitted(read, write);
            return undefined;
          });
          const decoded = peek(this.$decoded);
          if (!peek(this.$isValid) || decoded === undefined || Result.isFailure(decoded)) {
            // The user lands on the first thing to fix, in the order the parts were declared.
            this.focus();
            return Effect.fail(new FormInvalidError(peek(this.$issues)));
          }
          return Effect.succeed(decoded.success);
        }),
      ),
    );
  }

  /** Marks the issues the user is now shown, so they follow the input until fixed. */
  protected see(read: Read, write: Write): void {
    if (this.ownIssues(read).length > 0) {
      write(this.$seen, true);
    }
  }

  /**
   * After a change at or below: drops the rejections here and on every
   * part above, and what the user was shown wherever the change fixed it. A
   * part its container no longer holds (a removed list item) stops there: the
   * form above does not see its changes.
   */
  changed(read: Read, write: Write): void {
    write(this.$invalid, []);
    if (read(this.$seen) && this.ownIssues(read).length === 0) {
      write(this.$seen, false);
    }
    const parent = peek(this.$parent);
    if (parent !== undefined && parent.container.segmentOf(read, parent.key) !== undefined) {
      parent.container.changed(read, write);
    }
  }

  /** Clears the state a reset clears at this part itself. */
  protected resetOwn(write: Write): void {
    write(this.$submits, 0);
    write(this.$invalid, []);
    write(this.$forced, undefined);
    write(this.$validated, false);
    write(this.$seen, false);
  }

  attach(write: Write, attachment: Attachment): void {
    write(this.$parent, attachment);
  }
}

/** Observes `observable` until the returned release runs; releasing twice does nothing. */
const observeOnce = (observable: Computed<unknown>): (() => void) => {
  let stop: (() => void) | undefined = Source.observe(observable);
  return () => {
    stop?.();
    stop = undefined;
  };
};

// Field

export class FieldPart extends Base {
  readonly kind = "field";
  readonly $value: Computed<unknown>;
  readonly $initial: Computed<unknown>;
  readonly $isTouched: Box<boolean>;
  readonly $isFocused: Box<boolean>;
  readonly $changed: Box<number>;
  readonly $decoded: Computed<AnyDecoded | undefined>;
  readonly $issues: Computed<ReadonlyArray<AnyPathIssue>>;
  readonly $errors: Computed<ReadonlyArray<AnyPathIssue>>;
  readonly $issue: Computed<AnyIssue | undefined>;
  readonly $isDirty: Computed<boolean>;
  readonly $dirtyDecoded: Computed<unknown>;
  readonly $dirtyPaths: Computed<ReadonlyArray<ReadonlyArray<PathKey>>>;
  readonly $isEmpty: Computed<boolean>;
  readonly $isValidating: Computed<boolean>;
  /** What the user typed, or where the field started: `undefined` until its state ran. */
  private readonly $input: Box<unknown>;
  /** The baseline an entry's `initial`, or a reset with a value, set. */
  private readonly $start: Box<unknown>;
  /** The entry's `$initial`, which the baseline follows; `undefined` for a field started by `initial`. */
  private readonly $derived: Box<Computed<unknown> | undefined>;
  private readonly decoding: Runner<AnyDecoded>;
  /** The field's start, declared or given to `make`: what `empty` defaults to. */
  private first: { readonly value: unknown } | undefined;
  private readonly declaration: FieldDeclaration;
  private target: Focusable | null = null;

  constructor(realm: Realm, declaration: FieldDeclaration, scope: Scope) {
    super(realm, declaration.optional, declaration.show, undefined, scope);
    this.declaration = declaration;
    const equivalence = Schema.toEquivalence(Schema.toEncoded(declaration.schema));
    const equals = (left: unknown, right: unknown): boolean =>
      Object.is(left, right) ||
      (left !== undefined && right !== undefined && equivalence(left, right));
    // A declared start is where the field starts in every form; `make` may replace it.
    const declared = Object.hasOwn(declaration, "initial");
    this.$input = cell<unknown>(realm, declared ? declaration.initial : undefined);
    this.$start = cell<unknown>(realm, declared ? declaration.initial : undefined);
    if (declared) {
      this.first = { value: declaration.initial };
    }
    this.$derived = cell<Computed<unknown> | undefined>(realm, undefined);
    this.$isTouched = cell(realm, false);
    this.$isFocused = cell(realm, false);
    this.$changed = cell(realm, 0);
    this.$initial = Computed.make(realm, (read) => {
      const derived = read(this.$derived);
      return derived === undefined ? read(this.$start) : read(derived);
    });
    // A field with `$initial` shows its baseline until the user changes it.
    this.$value = Computed.make(realm, (read) => {
      const derived = read(this.$derived);
      return derived !== undefined && read(this.$changed) === 0 ? read(derived) : read(this.$input);
    });

    this.decoding = decoding(
      realm,
      declaration.schema,
      (read): Gate => ({ kind: "input", value: read(this.$value) }),
      {
        active: (read) => read(this.$isIncluded),
        debounce: declaration.debounce,
        urgent: () => this.urgent(),
        lifetime: scope.lifetime,
        makeBox: (value) => cell(realm, value),
      },
    );
    this.$decoded = this.decoding.$value;
    this.$isValidating = Computed.make(realm, (read) => {
      const check = this.rulesOf(read).check;
      return (
        read(this.decoding.$pending) ||
        (check !== undefined && read(this.$isIncluded) && read(check.$pending))
      );
    });
    this.$issues = Computed.make(
      realm,
      (read): ReadonlyArray<AnyPathIssue> => {
        const rules = this.rulesOf(read);
        if (!read(this.$isIncluded)) {
          return [];
        }
        const decoded = read(this.$decoded);
        const failed = decoded !== undefined && Result.isFailure(decoded);
        const own = failed ? decoded.failure : [];
        // The entry's issues are read only while the schemas accept the input.
        const stated =
          decoded !== undefined && !failed
            ? [...entryIssues(rules, read), ...checked(rules, read)]
            : [];
        return [...own, ...this.routed(read), ...stated, ...read(this.$invalid)];
      },
      { equals: sameIssues },
    );
    this.$errors = Computed.make(
      realm,
      (read) => (read(this.$isErrorShown) ? read(this.$issues) : []),
      {
        equals: sameIssues,
      },
    );
    this.$issue = Computed.make(realm, (read) => issueAt(read(this.$issues)[0]), {
      equals: sameOptionalIssue,
    });
    this.$isDirty = Computed.make(realm, (read) => !equals(read(this.$value), read(this.$initial)));
    this.$dirtyPaths = Computed.make(realm, (read) => (read(this.$isDirty) ? [[]] : []));
    this.$dirtyDecoded = wholeIfDirty(realm, this);
    this.$isEmpty = Computed.make(realm, (read) => equals(read(this.$value), this.emptyOf(read)));
  }

  /**
   * What `clear` writes and `$isEmpty` compares with: the declared `empty`,
   * else the first baseline `initial` wrote, else, for a field with
   * `$initial`, its baseline now.
   */
  private emptyOf(read: Read): unknown {
    if ("empty" in this.declaration) {
      return this.declaration.empty;
    }
    if (read(this.$derived) !== undefined) {
      return read(this.$initial);
    }
    return this.first?.value;
  }

  /** Writes a starting input, from `make` or an item's value, as the baseline and the input. */
  start(write: Write, value: unknown): void {
    write(this.$start, value);
    write(this.$input, value);
    this.first = { value };
    this.given = true;
  }

  /** `make` or a list gave this field a start: its rules may not give `$initial`. */
  private given = false;

  /** Whether the field has somewhere to start: declared, given, or an `$initial` rule. */
  hasStart(): boolean {
    return this.first !== undefined || this.derives();
  }

  applyEntry(_read: Read, write: Write, entry: unknown, label: string): void {
    const { rules, entry: record } = this.readEntry(entry, label, ["$initial", "normalize"]);
    const derived = record.$initial as Computed<unknown> | undefined;
    if (derived !== undefined && this.given) {
      throw startTwice(label);
    }
    const normalize = record.normalize;
    this.installRules(
      write,
      normalize === undefined
        ? rules
        : { ...rules, normalize: normalize as (read: Read, input: unknown) => unknown },
    );
    if (derived !== undefined) {
      write(this.$derived, derived);
    }
  }

  select(path: ReadonlyArray<PathKey>): Base | undefined {
    return path.length === 0 ? this : undefined;
  }

  // A field's own issues have the empty path: one that names nothing below stays here.
  place(write: Write, issues: ReadonlyArray<AnyPathIssue>): void {
    write(this.$invalid, [
      ...peek(this.$invalid),
      ...issues.map(({ code, params }) => ({ path: [], code, params })),
    ]);
  }

  skipDebounce(): void {
    this.decoding.skipDebounce();
    this.currentRules().check?.skipDebounce();
  }

  markValidated(write: Write): void {
    write(this.$validated, true);
  }

  submitted(read: Read, write: Write): void {
    write(this.$isTouched, true);
    this.see(read, write);
  }

  clearIssuesIn(write: Write): void {
    write(this.$invalid, []);
  }

  forceIn(write: Write, on: boolean | undefined): void {
    write(this.$forced, on);
  }

  changeIn(read: Read, write: Write, value: unknown): void {
    const normalize = read(this["~entry"])?.normalize;
    const declared = this.declaration.normalize;
    const next =
      normalize !== undefined
        ? normalize(read, value)
        : declared !== undefined
          ? declared(value)
          : value;
    write(this.$input, next);
    write(this.$changed, read(this.$changed) + 1);
    this.changed(read, write);
  }

  clearIn(read: Read, write: Write): void {
    write(this.$input, this.emptyOf(read));
    write(this.$changed, read(this.$changed) + 1);
    this.changed(read, write);
  }

  resetIn(read: Read, write: Write, initial: unknown, options: ResetOptions): void {
    if (initial !== undefined && read(this.$derived) !== undefined) {
      throw new SorusUsageError(
        "sorus-form/initial-derived",
        "sorus-form: reset got a new baseline for a field whose entry holds $initial; its baseline is that computed value, and reset() with no value returns to it; a record from encode() leaves the field out",
      );
    }
    if (options.keepDirty === true && read(this.$isDirty)) {
      if (initial !== undefined) {
        write(this.$start, initial);
      }
      return;
    }
    if (initial !== undefined) {
      write(this.$start, initial);
      if (this.first === undefined) {
        this.first = { value: initial };
      }
    }
    write(this.$input, read(this.$start));
    write(this.$isTouched, false);
    write(this.$isFocused, false);
    write(this.$changed, 0);
    this.resetOwn(write);
  }

  encode(output: unknown): unknown {
    return Schema.encodeUnknownSync(this.declaration.schema as Schema.Codec<unknown, unknown>)(
      output,
    );
  }

  /** Whether the field's entry holds `$initial`: its baseline is that computed value. */
  derives(): boolean {
    return peek(this.$derived) !== undefined;
  }

  /** Sets the target `focus()` moves to. Stable, so a component may pass it as `ref`. */
  readonly ref = (target: Focusable | null): void => {
    this.target = target;
  };

  /** `change`, stable, so a component may pass it as a prop. */
  readonly onChange = (value: unknown): void => {
    this.change(value);
  };

  /** Records focus. */
  readonly onFocus = (): void => {
    Realm.update(this.realm, (_read, write) => {
      write(this.$isFocused, true);
      return undefined;
    });
  };

  /** Records a blur: it touches the field and, after an edit, shows its issues. */
  readonly onBlur = (): void => {
    Realm.update(this.realm, (read, write) => {
      write(this.$isFocused, false);
      write(this.$isTouched, true);
      if (read(this.$changed) > 0) {
        this.see(read, write);
      }
      return undefined;
    });
  };

  protected ownIssues(read: Read): ReadonlyArray<AnyPathIssue> {
    return read(this.$issues);
  }

  focus(): void {
    this.target?.focus();
  }
}

// Group and list

/** What a group and a list share: aggregates, routing, and actions over the parts they hold. */
export abstract class Branch extends Base {
  readonly $value: Computed<unknown>;
  readonly $initial: Computed<unknown>;
  readonly $decoded: Computed<AnyDecoded | undefined>;
  readonly $issues: Computed<ReadonlyArray<AnyPathIssue>>;
  readonly $errors: Computed<ReadonlyArray<AnyPathIssue>>;
  readonly $issue: Computed<AnyIssue | undefined>;
  readonly $isDirty: Computed<boolean>;
  readonly $dirtyDecoded: Computed<unknown>;
  readonly $dirtyPaths: Computed<ReadonlyArray<ReadonlyArray<PathKey>>>;
  readonly $isTouched: Computed<boolean>;
  readonly $isFocused: Computed<boolean>;
  readonly $changed: Computed<number>;
  readonly $isEmpty: Computed<boolean>;
  readonly $isValidating: Computed<boolean>;
  protected readonly decoding: Runner<AnyDecoded>;
  /** Issues from this part's own schema and from the schemas above, relative to this part. */
  private readonly $incoming: Computed<ReadonlyArray<AnyPathIssue>>;
  /** The issues at this part itself. */
  private readonly $own: Computed<ReadonlyArray<AnyPathIssue>>;

  constructor(
    realm: Realm,
    optional: boolean,
    show: Show | undefined,
    name: string | undefined,
    schema: Schema.Top | undefined,
    scope: Scope,
  ) {
    super(realm, optional, show, name, scope);
    const included = (read: Read): boolean => read(this.$isIncluded);
    this.decoding = decoding(realm, schema, (read) => this.gate(read), {
      active: included,
      debounce: undefined,
      urgent: () => this.urgent(),
      lifetime: scope.lifetime,
      makeBox: (value) => cell(realm, value),
    });
    this.$value = Computed.make(realm, (read) =>
      this.assemble(this.children(read).map(([key, part]) => [key, read(part.$value)])),
    );
    this.$initial = Computed.make(realm, (read) =>
      this.assemble(this.initialChildren(read).map(([key, part]) => [key, read(part.$initial)])),
    );
    this.$decoded = this.decoding.$value;
    this.$incoming = Computed.make(
      realm,
      (read) => {
        if (!included(read)) {
          return [];
        }
        const attempt = read(this.decoding.$attempt);
        const decoded = attempt.kind === "blocked" ? undefined : read(this.$decoded);
        const own = decoded !== undefined && Result.isFailure(decoded) ? decoded.failure : [];
        return [...own, ...this.routed(read)];
      },
      { equals: sameIssues },
    );
    this.$own = Computed.make(
      realm,
      (read): ReadonlyArray<AnyPathIssue> => {
        const rules = this.rulesOf(read);
        const decoded = included(read) ? read(this.$decoded) : undefined;
        return [
          // An issue aimed at an excluded part has nowhere to show; it stays
          // here, with its path, so the part is not valid.
          ...read(this.$incoming).filter(({ path }) => {
            const child = this.childAt(read, path[0]);
            return child === undefined || !read(child.$isIncluded);
          }),
          // The entry's issues are read only while the schemas accept the input.
          ...(decoded !== undefined && Result.isSuccess(decoded)
            ? [...entryIssues(rules, read), ...checked(rules, read)]
            : []),
          ...read(this.$invalid),
        ];
      },
      { equals: sameIssues },
    );
    this.$issues = Computed.make(
      realm,
      (read): ReadonlyArray<AnyPathIssue> =>
        included(read)
          ? [
              ...read(this.$own),
              ...this.children(read).flatMap(([, part]) =>
                prefix(this.segmentOfPart(read, part), read(part.$issues)),
              ),
            ]
          : [],
      { equals: sameIssues },
    );
    this.$errors = Computed.make(
      realm,
      (read): ReadonlyArray<AnyPathIssue> =>
        included(read)
          ? [
              ...(read(this.$isErrorShown) ? read(this.$own) : []),
              ...this.children(read).flatMap(([, part]) =>
                prefix(this.segmentOfPart(read, part), read(part.$errors)),
              ),
            ]
          : [],
      { equals: sameIssues },
    );
    this.$issue = Computed.make(realm, (read) => issueAt(read(this.$own)[0]), {
      equals: sameOptionalIssue,
    });
    this.$dirtyDecoded =
      schema === undefined && this instanceof GroupPart
        ? Computed.make(realm, (read) => {
            const decoded = read(this.$decoded);
            if (decoded === undefined || Result.isFailure(decoded) || !read(this.$isDirty)) {
              return undefined;
            }
            const record: Record<string, unknown> = {};
            for (const [key, part] of this.children(read)) {
              if (read(part.$isIncluded) && read(part.$isDirty)) {
                record[key as string] = read(part.$dirtyDecoded);
              }
            }
            return record;
          })
        : wholeIfDirty(realm, this);
    this.$isDirty = Computed.make(
      realm,
      (read) =>
        this.structureChanged(read) || this.children(read).some(([, part]) => read(part.$isDirty)),
    );
    this.$dirtyPaths = Computed.make(realm, (read) => [
      ...(this.structureChanged(read) ? [[]] : []),
      ...this.children(read).flatMap(([, part]) => {
        const segment = this.segmentOfPart(read, part);
        return read(part.$dirtyPaths).map((path) => [segment, ...path]);
      }),
    ]);
    this.$isTouched = Computed.make(realm, (read) =>
      this.children(read).some(([, part]) => read(part.$isTouched)),
    );
    this.$isFocused = Computed.make(realm, (read) =>
      this.children(read).some(([, part]) => read(part.$isFocused)),
    );
    this.$changed = Computed.make(
      realm,
      (read) =>
        this.structureChanges(read) +
        this.children(read).reduce((sum, [, part]) => sum + read(part.$changed), 0),
    );
    this.$isEmpty = Computed.make(realm, (read) =>
      this.children(read).every(([, part]) => !read(part.$isIncluded) || read(part.$isEmpty)),
    );
    this.$isValidating = Computed.make(realm, (read) => {
      const check = this.rulesOf(read).check;
      return (
        read(this.decoding.$pending) ||
        (check !== undefined && included(read) && read(check.$pending)) ||
        this.children(read).some(([, part]) => read(part.$isValidating))
      );
    });
  }

  /** The parts held, each under the key it was attached with. Tracked. */
  abstract children(read: Read): ReadonlyArray<readonly [PathKey, Base]>;
  /** The parts `reset` returns to, in order. Tracked. */
  protected abstract initialChildren(read: Read): ReadonlyArray<readonly [PathKey, Base]>;
  /** What an excluded part adds to the input of this part's schema, if anything. */
  protected abstract excluded(): ReadonlyArray<unknown>;
  /** The part under a path segment. Tracked. */
  abstract childAt(read: Read, segment: PathKey | undefined): Base | undefined;
  /** Builds this part's value from its parts' values, by path segment. */
  protected abstract assemble(entries: ReadonlyArray<readonly [PathKey, unknown]>): unknown;
  abstract segmentOf(read: Read, key: PathKey): PathKey | undefined;
  protected abstract structureChanged(read: Read): boolean;
  protected abstract structureChanges(read: Read): number;

  private segmentOfPart(read: Read, part: Base): PathKey {
    const attachment = read(part.$parent);
    return (attachment === undefined ? undefined : this.segmentOf(read, attachment.key)) ?? "";
  }

  /** The decoded values of the included parts, or why there are none. */
  private gate(read: Read): Gate {
    const outputs: Array<readonly [PathKey, unknown]> = [];
    const failures: Array<AnyPathIssue> = [];
    // A part can fail with no issues (a decode that died), so a failure is
    // counted apart from the issues it reports.
    let failed = false;
    let pending = false;
    for (const [, part] of this.children(read)) {
      const segment = this.segmentOfPart(read, part);
      if (!read(part.$isIncluded)) {
        for (const value of this.excluded()) {
          outputs.push([segment, value]);
        }
        continue;
      }
      const decoded = read(part.$decoded);
      if (decoded === undefined) {
        pending = true;
      } else if (Result.isSuccess(decoded)) {
        outputs.push([segment, decoded.success]);
      } else {
        failed = true;
        failures.push(...prefix(segment, decoded.failure));
      }
    }
    if (failed) {
      return { kind: "blocked", decoded: Result.fail(failures) };
    }
    if (pending) {
      return { kind: "blocked", decoded: undefined };
    }
    return { kind: "input", value: this.assemble(outputs) };
  }

  routedTo(read: Read, key: PathKey): ReadonlyArray<AnyPathIssue> {
    const segment = this.segmentOf(read, key);
    if (segment === undefined) {
      return [];
    }
    return read(this.$incoming)
      .filter(({ path }) => path[0] === segment)
      .map(({ path, code, params }) => ({ path: path.slice(1), code, params }));
  }

  select(path: ReadonlyArray<PathKey>): Base | undefined {
    if (path.length === 0) {
      return this;
    }
    const [head, ...rest] = path;
    return Realm.untracked(this.realm, (read) => this.childAt(read, head))?.select(rest);
  }

  place(write: Write, issues: ReadonlyArray<AnyPathIssue>): void {
    write(this.$invalid, [...peek(this.$invalid), ...issues]);
  }

  skipDebounce(): void {
    this.decoding.skipDebounce();
    this.currentRules().check?.skipDebounce();
    for (const [, part] of this.current()) {
      part.skipDebounce();
    }
  }

  markValidated(write: Write): void {
    write(this.$validated, true);
    for (const [, part] of this.current()) {
      part.markValidated(write);
    }
  }

  submitted(read: Read, write: Write): void {
    this.see(read, write);
    for (const [, part] of this.children(read)) {
      part.submitted(read, write);
    }
  }

  clearIssuesIn(write: Write): void {
    write(this.$invalid, []);
    for (const [, part] of this.current()) {
      part.clearIssuesIn(write);
    }
  }

  forceIn(write: Write, on: boolean | undefined): void {
    write(this.$forced, on);
    for (const [, part] of this.current()) {
      part.forceIn(write, on);
    }
  }

  clearIn(read: Read, write: Write): void {
    for (const [, part] of this.children(read)) {
      part.clearIn(read, write);
    }
  }

  focus(): void {
    const first = Realm.untracked(this.realm, (read) =>
      this.children(read).find(([, part]) => !read(part.$isValid)),
    );
    first?.[1].focus();
  }

  protected ownIssues(read: Read): ReadonlyArray<AnyPathIssue> {
    return read(this.$own);
  }

  /** The parts held now, read without tracking. */
  protected current(): ReadonlyArray<readonly [PathKey, Base]> {
    return Realm.untracked(this.realm, (read) => this.children(read));
  }
}

// Group

/** The struct a group's schema starts from, at run time: the parts already decoded their values. */
const structOf = (entries: ReadonlyArray<readonly [string, Declaration]>): Schema.Top =>
  Schema.Struct(
    Object.fromEntries(
      entries.map(([key, child]) => [
        key,
        child.optional ? Schema.optionalKey(Schema.Unknown) : Schema.Unknown,
      ]),
    ),
  );

/** A group declaration's schema, built once per declaration. */
const groupSchemas = new WeakMap<GroupDeclaration, Schema.Top | undefined>();
const groupSchemaOf = (declaration: GroupDeclaration): Schema.Top | undefined => {
  if (groupSchemas.has(declaration)) {
    return groupSchemas.get(declaration);
  }
  const make = declaration.schema;
  const schema =
    make === undefined
      ? undefined
      : make(structOf(Object.entries(declaration.fields as Record<string, Declaration>)));
  groupSchemas.set(declaration, schema);
  return schema;
};

export class GroupPart extends Branch {
  readonly kind = "group";
  readonly fields: Readonly<Record<string, Base>>;
  /** What a group's state function receives: its realm, its parts, and the form's dependencies. */
  readonly context: {
    readonly realm: Realm;
    readonly fields: Readonly<Record<string, Base>>;
    readonly dependencies: unknown;
  };
  private readonly entries: ReadonlyArray<readonly [string, Base]>;
  private readonly declaration: GroupDeclaration;

  constructor(realm: Realm, declaration: GroupDeclaration, name: string | undefined, scope: Scope) {
    super(realm, declaration.optional, declaration.show, name, groupSchemaOf(declaration), scope);
    this.declaration = declaration;
    const parts: Record<string, Base> = {};
    for (const [key, child] of Object.entries(declaration.fields as Record<string, Declaration>)) {
      parts[key] = build(realm, child, scope);
    }
    this.fields = parts;
    this.entries = Object.entries(parts);
    this.context = { realm, fields: parts, dependencies: scope.dependencies };
    Realm.update(realm, (_read, write) => {
      for (const [key, part] of this.entries) {
        part.attach(write, { container: this, key });
      }
      return undefined;
    });
    const rules = declaration.rules;
    if (rules !== undefined) {
      // A group with its own rules: once per part made from the declaration.
      // Its fields start where they are declared, or follow an `$initial` rule.
      const entries = rules(this.context);
      Realm.update(realm, (read, write) => {
        applyEntries(read, write, this, entries, "the group's rules function");
        return undefined;
      });
      verifyPlaced(scope, this);
      for (const [key, part] of this.entries) {
        if (part instanceof FieldPart && !part.hasStart()) {
          throw startMissing(`the field "${key}" of a group with a rules function`);
        }
      }
    }
  }

  /** Whether the group's declaration has a rules function, so no holder rules its parts. */
  ownsRules(): boolean {
    return this.declaration.rules !== undefined;
  }

  applyEntry(read: Read, write: Write, entry: unknown, label: string): void {
    const own = this.declaration.rules !== undefined;
    const { rules, entry: record } = this.readEntry(entry, label, own ? [] : ["fields"]);
    this.installRules(write, rules);
    if (!own) {
      applyEntries(read, write, this, record.fields ?? {}, label);
    }
  }

  children(): ReadonlyArray<readonly [PathKey, Base]> {
    return this.entries;
  }

  protected initialChildren(): ReadonlyArray<readonly [PathKey, Base]> {
    return this.entries;
  }

  /** The key is left out, which the struct's `optionalKey` allows. */
  protected excluded(): ReadonlyArray<unknown> {
    return [];
  }

  childAt(_read: Read, segment: PathKey | undefined): Base | undefined {
    return typeof segment === "string" && Object.hasOwn(this.fields, segment)
      ? this.fields[segment]
      : undefined;
  }

  protected assemble(entries: ReadonlyArray<readonly [PathKey, unknown]>): unknown {
    return Object.fromEntries(entries);
  }

  segmentOf(_read: Read, key: PathKey): PathKey | undefined {
    return key;
  }

  protected structureChanged(): boolean {
    return false;
  }

  protected structureChanges(): number {
    return 0;
  }

  changeIn(read: Read, write: Write, value: unknown): void {
    for (const [key, next] of Object.entries(value as Readonly<Record<string, unknown>>)) {
      const part = this.fields[key];
      if (part === undefined) {
        throw new SorusUsageError(
          "sorus-form/unknown-part",
          `sorus-form: change names "${key}", which the group does not declare`,
        );
      }
      part.changeIn(read, write, next);
    }
  }

  resetIn(read: Read, write: Write, initial: unknown, options: ResetOptions): void {
    const values = initial as Readonly<Record<string, unknown>> | undefined;
    for (const [key, part] of this.entries) {
      part.resetIn(read, write, values?.[key], options);
    }
    this.resetOwn(write);
  }

  encode(output: unknown): unknown {
    const schema = groupSchemaOf(this.declaration);
    const record = (
      schema === undefined
        ? output
        : Schema.encodeUnknownSync(schema as Schema.Codec<unknown, unknown>)(output)
    ) as Readonly<Record<string, unknown>>;
    return Object.fromEntries(
      this.entries
        // A field whose entry holds `$initial` takes no baseline from a
        // record: its computed value is its baseline, and `reset` with a
        // value for it throws. Left out, it follows that value again.
        .filter(([, part]) => !(part instanceof FieldPart && part.derives()))
        .map(([key, part]) => [
          key,
          Object.hasOwn(record, key) && record[key] !== undefined
            ? part.encode(record[key])
            : peek(part.$initial),
        ]),
    );
  }
}

/** A part's whole decoded value while it is dirty: a field, a list, a group whose schema may reshape it. */
const wholeIfDirty = (realm: Realm, part: Base): Computed<unknown> =>
  Computed.make(realm, (read) => {
    const decoded = read(part.$decoded);
    if (decoded === undefined || Result.isFailure(decoded) || !read(part.$isDirty)) {
      return undefined;
    }
    return decoded.success;
  });

// List

interface ListItem {
  readonly key: number;
  readonly part: Base;
}

const sameList = <Item>(left: ReadonlyArray<Item>, right: ReadonlyArray<Item>): boolean =>
  left.length === right.length && left.every((item, index) => item === right[index]);

const listSchemas = new WeakMap<ListDeclaration, Schema.Top | undefined>();
const listSchemaOf = (declaration: ListDeclaration): Schema.Top | undefined => {
  if (listSchemas.has(declaration)) {
    return listSchemas.get(declaration);
  }
  const schema = declaration.schema?.(Schema.Array(Schema.Unknown));
  listSchemas.set(declaration, schema);
  return schema;
};

export class ListPart extends Branch {
  readonly kind = "list";
  readonly $items: Box<ReadonlyArray<ListItem>>;
  /** The items `reset` returns to. A removed one keeps its part here. */
  private readonly $initialItems: Box<ReadonlyArray<ListItem>>;
  private readonly $moves: Box<number>;
  private readonly $segments: Computed<ReadonlyMap<PathKey, number>>;
  private nextKey = 0;
  private readonly declaration: ListDeclaration;

  constructor(realm: Realm, declaration: ListDeclaration, scope: Scope) {
    super(
      realm,
      declaration.optional,
      declaration.show,
      undefined,
      listSchemaOf(declaration),
      scope,
    );
    this.declaration = declaration;
    this.$items = cell<ReadonlyArray<ListItem>>(realm, []);
    this.$initialItems = cell<ReadonlyArray<ListItem>>(realm, []);
    this.$moves = cell(realm, 0);
    this.$segments = Computed.make(
      realm,
      (read) => new Map(read(this.$items).map(({ key }, index) => [key, index])),
    );
    const initial = declaration.initial;
    if (initial !== undefined && initial.length > 0) {
      Realm.update(realm, (read, write) => {
        this.resetIn(read, write, initial, {});
        return undefined;
      });
    }
  }

  applyEntry(_read: Read, write: Write, entry: unknown, label: string): void {
    const { rules } = this.readEntry(entry, label, []);
    this.installRules(write, rules);
  }

  children(read: Read): ReadonlyArray<readonly [PathKey, Base]> {
    return read(this.$items).map(({ key, part }) => [key, part]);
  }

  protected initialChildren(read: Read): ReadonlyArray<readonly [PathKey, Base]> {
    return read(this.$initialItems).map(({ key, part }) => [key, part]);
  }

  /** The item keeps its index, so the issues of the list's schema land on the right item. */
  protected excluded(): ReadonlyArray<unknown> {
    return [undefined];
  }

  childAt(read: Read, segment: PathKey | undefined): Base | undefined {
    return typeof segment === "number" ? read(this.$items)[segment]?.part : undefined;
  }

  protected assemble(entries: ReadonlyArray<readonly [PathKey, unknown]>): unknown {
    return entries.map(([, value]) => value);
  }

  segmentOf(read: Read, key: PathKey): PathKey | undefined {
    return read(this.$segments).get(key);
  }

  protected structureChanged(read: Read): boolean {
    return !sameList(read(this.$items), read(this.$initialItems));
  }

  protected structureChanges(read: Read): number {
    return read(this.$moves);
  }

  /** Matches `values` to the current items, by `key` or by index. */
  private match(
    read: Read,
    write: Write,
    values: ReadonlyArray<unknown>,
    apply: (part: Base, value: unknown) => void,
  ): ReadonlyArray<ListItem> {
    const keyOf = this.declaration.key as ((value: unknown) => unknown) | undefined;
    const reusable = new Map<unknown, ListItem>();
    read(this.$items).forEach((item, index) => {
      reusable.set(keyOf === undefined ? index : keyOf(read(item.part.$value)), item);
    });
    return values.map((value, index) => {
      const matchKey = keyOf === undefined ? index : keyOf(value);
      const found = reusable.get(matchKey);
      if (found === undefined) {
        return this.create(read, write, value);
      }
      reusable.delete(matchKey);
      apply(found.part, value);
      return found;
    });
  }

  private restructure(read: Read, write: Write, items: ReadonlyArray<ListItem>): void {
    write(this.$items, items);
    write(this.$moves, read(this.$moves) + 1);
    this.changed(read, write);
  }

  changeIn(read: Read, write: Write, values: unknown): void {
    const items = this.match(read, write, values as ReadonlyArray<unknown>, (part, value) => {
      part.changeIn(read, write, value);
    });
    if (!sameList(items, read(this.$items))) {
      this.restructure(read, write, items);
    } else {
      this.changed(read, write);
    }
  }

  resetIn(read: Read, write: Write, initial: unknown, options: ResetOptions): void {
    const values = initial as ReadonlyArray<unknown> | undefined;
    if (options.keepDirty === true && read(this.$isDirty)) {
      // The user edited the list: keep what they have, and match the new baseline to it.
      if (values !== undefined) {
        const items = this.match(read, write, values, (part, value) => {
          part.resetIn(read, write, value, options);
        });
        write(this.$initialItems, items);
      }
      return;
    }
    if (values === undefined) {
      const restored = read(this.$initialItems);
      for (const { part } of restored) {
        part.resetIn(read, write, undefined, options);
      }
      write(this.$items, restored);
    } else {
      const items = this.match(read, write, values, (part, value) => {
        part.resetIn(read, write, value, options);
      });
      write(this.$items, items);
      write(this.$initialItems, items);
    }
    write(this.$moves, 0);
    this.resetOwn(write);
  }

  encode(output: unknown): unknown {
    const schema = listSchemaOf(this.declaration);
    const array = (
      schema === undefined
        ? output
        : Schema.encodeUnknownSync(schema as Schema.Codec<unknown, unknown>)(output)
    ) as ReadonlyArray<unknown>;
    // An item held now carries its entries, so its encode leaves out what its
    // state derives. With no item held, the declaration encodes every key.
    const held = peek(this.$items)[0]?.part ?? peek(this.$initialItems)[0]?.part;
    return array.map((value) =>
      held === undefined ? encodeDeclaration(this.declaration.item, value) : held.encode(value),
    );
  }

  add(initial?: unknown): number {
    return this.insert(peek(this.$items).length, initial);
  }

  insert(index: number, initial?: unknown): number {
    let key = -1;
    Realm.update(this.realm, (read, write) => {
      const items = [...read(this.$items)];
      if (!Number.isInteger(index) || index < 0 || index > items.length) {
        throw outOfRange("insert", index, items.length);
      }
      const item = this.create(read, write, initial);
      key = item.key;
      items.splice(index, 0, item);
      this.restructure(read, write, items);
      return undefined;
    });
    return key;
  }

  remove(key: number): void {
    Realm.update(this.realm, (read, write) => {
      const current = read(this.$items);
      const items = current.filter((entry) => entry.key !== key);
      if (items.length === current.length) {
        throw new SorusUsageError(
          "sorus-form/unknown-item",
          `sorus-form: remove got key ${key}, which names no item of the list; an item's key is in $items`,
        );
      }
      this.restructure(read, write, items);
      return undefined;
    });
  }

  move(from: number, to: number): void {
    Realm.update(this.realm, (read, write) => {
      const items = [...read(this.$items)];
      for (const index of [from, to]) {
        if (!Number.isInteger(index) || index < 0 || index >= items.length) {
          throw outOfRange("move", index, items.length);
        }
      }
      if (from === to) {
        return undefined;
      }
      const [item] = items.splice(from, 1);
      items.splice(to, 0, item as ListItem);
      this.restructure(read, write, items);
      return undefined;
    });
  }

  swap(first: number, second: number): void {
    Realm.update(this.realm, (read, write) => {
      const items = [...read(this.$items)];
      for (const index of [first, second]) {
        if (!Number.isInteger(index) || index < 0 || index >= items.length) {
          throw outOfRange("swap", index, items.length);
        }
      }
      if (first === second) {
        return undefined;
      }
      const left = items[first] as ListItem;
      items[first] = items[second] as ListItem;
      items[second] = left;
      this.restructure(read, write, items);
      return undefined;
    });
  }

  /**
   * Makes an item. Its parts start where they are declared, and `initial`
   * replaces any of them; a field with no declared start takes its input
   * from `initial`, and throws `sorus-form/start-missing` without one. A
   * group item with no rules function has no rules.
   */
  private create(read: Read, write: Write, initial: unknown): ListItem {
    const key = this.nextKey++;
    const part = build(this.realm, this.declaration.item, this.scope);
    // An item's own rules are none: the list's holder rules the list.
    part.installRules(write);
    if (part instanceof GroupPart && !part.ownsRules()) {
      applyEntries(read, write, part, {}, "a list's item");
    }
    if (part instanceof FieldPart) {
      if (initial !== undefined) {
        part.start(write, initial);
      }
    } else if (initial !== undefined) {
      part.resetIn(read, write, initial, {});
    }
    verifyStarted(read, part, "");
    part.attach(write, { container: this, key });
    return { key, part };
  }
}

/** The input that decodes to `output` under a declaration, without a part. */
const encodeDeclaration = (declaration: Declaration, output: unknown): unknown => {
  switch (declaration.kind) {
    case "field":
      return Schema.encodeUnknownSync(declaration.schema as Schema.Codec<unknown, unknown>)(output);
    case "group": {
      const schema = groupSchemaOf(declaration);
      const record = (
        schema === undefined
          ? output
          : Schema.encodeUnknownSync(schema as Schema.Codec<unknown, unknown>)(output)
      ) as Readonly<Record<string, unknown>>;
      return Object.fromEntries(
        Object.entries(declaration.fields as Record<string, Declaration>).map(([key, child]) => [
          key,
          // A key the output leaves out stays undefined: an item made from
          // the record starts that part where its state starts it.
          Object.hasOwn(record, key) && record[key] !== undefined
            ? encodeDeclaration(child, record[key])
            : undefined,
        ]),
      );
    }
    case "list": {
      const schema = listSchemaOf(declaration);
      const array = (
        schema === undefined
          ? output
          : Schema.encodeUnknownSync(schema as Schema.Codec<unknown, unknown>)(output)
      ) as ReadonlyArray<unknown>;
      return array.map((value) => encodeDeclaration(declaration.item, value));
    }
  }
};

/** Makes the part a declaration describes, with no entry: its form's or group's state gives one. */
export const build = (realm: Realm, declaration: Declaration, scope: Scope): Base => {
  switch (declaration.kind) {
    case "field":
      return new FieldPart(realm, declaration, scope);
    case "group":
      return new GroupPart(realm, declaration, undefined, scope);
    case "list":
      return new ListPart(realm, declaration, scope);
  }
};
