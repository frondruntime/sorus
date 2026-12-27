/**
 * `Machine.definition`: the table of a machine, a cell for every state and
 * event its spec declares. A cell is data a tool reads without running
 * anything: `Machine.ignore(reason)` skips the event, `Machine.reject(reason)`
 * refuses it, and `Machine.handle({ to, ignore, reject, ignoreCommands })`
 * runs a handler that may return only the outcomes the cell lists. `to`
 * names, for each state, the commands a move there asks for; one marked
 * `Machine.optional(command)` it may ask for.
 */

import { SorusUsageError } from "@frondruntime/sorus";
import type { Spec, SpecTypes } from "./spec.ts";
import { decodersOf } from "./spec.ts";

type Tagged = { readonly _tag: string };

/** The tags of a union of tagged values. */
export type TagOf<T extends Tagged> = T["_tag"];

/** The member of `T` whose tag is `Tag`. */
export type Of<T extends Tagged, Tag> = Extract<T, { readonly _tag: Tag }>;

/** A cell that skips the event: an expected no-op, such as a reply that arrives late. */
export interface IgnoreCell<Reason extends string> {
  readonly kind: "ignore";
  readonly reason: Reason;
}

/** A cell that refuses the event: a mistake of the caller, such as a submit while busy. */
export interface RejectCell<Reason extends string> {
  readonly kind: "reject";
  readonly reason: Reason;
}

/** A command a move may ask for, or not: `Machine.optional(command)` in a list of `to`. */
export interface Optional<Command extends string> {
  readonly kind: "optional";
  readonly command: Command;
}

/** An entry of a list of `to`: a command a move asks for, or one it may ask for. */
export type MoveCommand<Command extends string> = Command | Optional<Command>;

/** The `to` of a handle cell: for each state a move may enter, the commands it asks for there. */
export type Moves<State extends string, Command extends string> = {
  readonly [Key in State]?: ReadonlyArray<MoveCommand<Command>>;
};

/** The commands a list of `to` names, required or optional. */
export type CommandsOfList<List> =
  List extends ReadonlyArray<infer Entry>
    ? Entry extends Optional<infer Command>
      ? Command
      : Entry
    : never;

// The required commands of one list type, in order: `never` when its type lost the order (a
// widened array) and it may hold a required command, or when an entry's type says no single
// command (a condition's two entries, required or optional), since no move could be checked
// against it.
type RequiredOfTuple<List> = List extends readonly []
  ? []
  : List extends readonly [infer Head, ...infer Rest]
    ? IsUnknownEntry<Head> extends true
      ? never
      : [Head] extends [Optional<string>]
        ? RequiredOfTuple<Rest>
        : [Head, ...RequiredOfTuple<Rest>]
    : List extends ReadonlyArray<infer Entry>
      ? IsUnknownEntry<Entry> extends true
        ? never
        : [Entry] extends [Optional<string>]
          ? []
          : never
      : never;

// An entry whose type names more than one command, so which one the list holds is not known.
type IsUnknownEntry<Entry> =
  IsUnion<Entry> extends true
    ? true
    : [Entry] extends [Optional<infer Command>]
      ? IsUnion<Command>
      : false;

type IsUnion<T> = [T] extends [UnionToIntersection<T>] ? false : true;

type UnionToIntersection<U> = (U extends unknown ? (union: U) => void : never) extends (
  intersection: infer I,
) => void
  ? I
  : never;

/**
 * The commands a list of `to` requires, in the order listed: a move asks for
 * them first. `never`, so no move compiles, when the list's type does not say
 * them: a widened array that may hold one, an entry or a list a condition
 * chose, lists a condition chose between that require or name different
 * commands, or a cell a condition chose between two cells (`Kit.to`).
 */
export type RequiredOfList<List> =
  // Each list wrapped with the commands it names, so one that requires an unknown list
  // (`never`) is not lost in the union, and lists a condition chose between that name
  // different commands leave the union too.
  (
    List extends unknown
      ? [RequiredOfTuple<List>, CommandsOfList<List>]
      : never
  ) extends infer Wrapped
    ? IsUnion<Wrapped> extends true
      ? never
      : Wrapped extends [infer Required, unknown]
        ? Required
        : never
    : never;

/** A cell whose handler decides, among the outcomes it lists. */
export interface HandleCell<
  To extends Moves<string, string>,
  Ignore extends string,
  Reject extends string,
  IgnoreCommand extends string,
> {
  readonly kind: "handle";
  /**
   * The states the handler may move to, each with the commands a move there
   * asks for: the required ones first, in the order listed, then any more of
   * the state's commands. Empty when the handler only skips or refuses.
   */
  readonly to: To;
  /** The reasons the handler may skip the event for. */
  readonly ignore: ReadonlyArray<Ignore>;
  /** The reasons the handler may refuse the event for. */
  readonly reject: ReadonlyArray<Reject>;
  /**
   * The commands a skip may ask the runner for: work the event still calls
   * for when the state stays, such as releasing what a late reply holds.
   */
  readonly ignoreCommands: ReadonlyArray<IgnoreCommand>;
}

/** Any cell a spec allows. */
export type Cell<S extends SpecTypes> =
  | IgnoreCell<S["Ignore"]>
  | RejectCell<S["Reject"]>
  | HandleCell<
      Moves<TagOf<S["State"]>, TagOf<S["Command"]>>,
      S["Ignore"],
      S["Reject"],
      TagOf<S["Command"]>
    >;

/** A cell for every state and every event of a spec. */
export type Table<S extends SpecTypes> = {
  readonly [State in TagOf<S["State"]>]: { readonly [Event in TagOf<S["Event"]>]: Cell<S> };
};

/** Refuses the keys of `T` outside `Allowed`: a misspelled state or event. */
export type NoExtra<T, Allowed extends PropertyKey> = {
  readonly [Key in Exclude<keyof T, Allowed>]: never;
};

// Refuses a state in a handle cell's `to` that the spec does not declare: `Moves` has only
// optional keys, so an extra key next to a declared one would pass it.
type NoExtraMoves<C, States extends PropertyKey> =
  C extends HandleCell<infer To, string, string, string>
    ? { readonly to: NoExtra<To, States> }
    : unknown;

/** What `Machine.definition` returns: the spec, the table, and the states derived from it. */
export interface Definition<S extends SpecTypes, T extends Table<S>> {
  readonly spec: Spec<S>;
  readonly table: T;
  /**
   * The states some handle cell lists commands for in `to` (not in its
   * `ignoreCommands`), optional ones included: a machine in one may wait for
   * a reply to work it asked for. A move there whose list holds only optional
   * commands may ask for none, and the state still counts. A write of history (an undo,
   * a replay) never lands in one, since the work it waits for would not run
   * again.
   */
  readonly waiting: ReadonlyArray<TagOf<S["State"]>>;
}

/** The definition's spec types. */
export type SpecOfDefinition<D> = D extends Definition<infer S, Table<infer S>> ? S : never;

/** A handle cell of any spec. */
export type AnyHandleCell = HandleCell<Moves<string, string>, string, string, string>;

const tableError = (message: string): SorusUsageError =>
  new SorusUsageError("sorus-machine/table", `sorus-machine: Machine.definition ${message}`);

const definitions = new WeakSet<object>();

/** Whether `Machine.definition` made `value`. */
export const isDefinition = (value: unknown): value is Definition<SpecTypes, Table<SpecTypes>> =>
  typeof value === "object" && value !== null && definitions.has(value);

/** A cell that skips the event, for `reason`, which the spec's `ignore` declares. */
export const ignore = <const Reason extends string>(reason: Reason): IgnoreCell<Reason> =>
  Object.freeze({ kind: "ignore", reason });

/** A cell that refuses the event, for `reason`, which the spec's `reject` declares. */
export const reject = <const Reason extends string>(reason: Reason): RejectCell<Reason> =>
  Object.freeze({ kind: "reject", reason });

/**
 * A command a move may ask for, or not, in a list of `to`: a release per
 * held item, or work one branch of the handler needs.
 */
export const optional = <const Command extends string>(command: Command): Optional<Command> =>
  Object.freeze({ kind: "optional", command });

const isOptional = (entry: unknown): entry is Optional<string> =>
  isPlainObject(entry) &&
  (entry as { kind?: unknown }).kind === "optional" &&
  Object.keys(entry).length === 2 &&
  typeof (entry as { command?: unknown }).command === "string";

const commandOf = (entry: MoveCommand<string>): string =>
  typeof entry === "string" ? entry : entry.command;

/**
 * A cell whose handler decides. `to` names the states it may move to, each
 * with the commands a move there asks for: the required ones first, in the
 * order listed, then any more of that state's commands, so one marked
 * `Machine.optional` may come any number of times. `ignore` and `reject`
 * name the reasons it may skip or refuse the event for; `ignoreCommands`
 * the commands a skip may ask for. A cell lists at least one state in `to`
 * or one command in `ignoreCommands`: one that does neither never changes
 * anything a fixed `Machine.ignore` or `Machine.reject` would not. The
 * handler's kit builds only these. The lists are inferred from the call
 * alone, never from the table around it, so an omitted list stays empty.
 */
export const handle = <
  // biome-ignore lint/complexity/noBannedTypes: an omitted `to` names no state
  const To extends Moves<string, string> = {},
  const Ignore extends string = never,
  const Reject extends string = never,
  const IgnoreCommand extends string = never,
>(cell: {
  readonly to?: To;
  readonly ignore?: ReadonlyArray<Ignore>;
  readonly reject?: ReadonlyArray<Reject>;
  readonly ignoreCommands?: ReadonlyArray<IgnoreCommand>;
  /** Gone: `to` names each state's commands, `{ Submitting: ["SendPassword"] }`. */
  readonly commands?: never;
}): HandleCell<NoInfer<To>, NoInfer<Ignore>, NoInfer<Reject>, NoInfer<IgnoreCommand>> => {
  if ("commands" in cell) {
    throw new SorusUsageError(
      "sorus-machine/table",
      `sorus-machine: Machine.handle takes no commands: to names each state's commands, as in { to: { Submitting: ["SendPassword"] } }`,
    );
  }
  // Read once, so a getter cannot answer one value to the check and another to the copy.
  const to = cell.to;
  return Object.freeze({
    kind: "handle",
    // A malformed `to` (an array, from code written for the old shape) is
    // kept as it is, so the definition's check names it.
    to: (isPlainObject(to)
      ? Object.freeze(
          Object.fromEntries(
            Object.entries(to).map(([state, list]) => [
              state,
              Array.isArray(list)
                ? Object.freeze(
                    list.map((entry: MoveCommand<string>) =>
                      isOptional(entry) ? optional(entry.command) : entry,
                    ),
                  )
                : list,
            ]),
          ),
        )
      : (to ?? Object.freeze({}))) as unknown as To,
    ignore: Object.freeze([...(cell.ignore ?? [])]),
    reject: Object.freeze([...(cell.reject ?? [])]),
    ignoreCommands: Object.freeze([...(cell.ignoreCommands ?? [])]),
  });
};

// A copy of a cell's own entries and of its lists, each read once: the check, the copy, and
// `waiting` all read this, so a getter or a proxy on a hand-built cell cannot tell them apart.
const snapshotCell = (cell: unknown): unknown => {
  if (!isPlainObject(cell)) {
    return cell;
  }
  const entryOf = (entry: unknown): unknown =>
    isPlainObject(entry) ? Object.fromEntries(Object.entries(entry)) : entry;
  const listOf = (list: unknown): unknown => (Array.isArray(list) ? list.map(entryOf) : list);
  // Every own string key, enumerable or not, so a hidden `commands` still reaches the check.
  const copy: Record<string, unknown> = Object.fromEntries(
    Object.getOwnPropertyNames(cell).map((key) => [key, cell[key]]),
  );
  const to = copy["to"];
  if (isPlainObject(to)) {
    copy["to"] = Object.fromEntries(
      Object.entries(to).map(([state, list]) => [state, listOf(list)]),
    );
  }
  for (const key of ["ignore", "reject", "ignoreCommands"]) {
    if (key in copy) {
      copy[key] = listOf(copy[key]);
    }
  }
  return copy;
};

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isStringArray = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** Checks one list of a handle cell: each entry declared, none twice. */
const checkList = (
  where: string,
  list: string,
  entries: unknown,
  declared: ReadonlyArray<string>,
  group: string,
): void => {
  if (!isStringArray(entries)) {
    throw tableError(`takes ${where}.${list} as an array of strings`);
  }
  if (new Set(entries).size !== entries.length) {
    throw tableError(`takes each entry of ${where}.${list} once`);
  }
  for (const entry of entries) {
    if (!declared.includes(entry)) {
      throw tableError(
        `takes in ${where}.${list} only what the spec's ${group} declares; "${entry}" is not declared`,
      );
    }
  }
};

/** Checks a cell that types cannot vouch for: one built by hand, cast, or from plain JavaScript. */
const checkCell = (where: string, cell: unknown, spec: Spec): void => {
  if (!isPlainObject(cell)) {
    throw tableError(
      `takes a cell made by Machine.ignore, Machine.reject, or Machine.handle at ${where}`,
    );
  }
  if (cell["kind"] === "ignore" || cell["kind"] === "reject") {
    const kind = cell["kind"];
    if (Object.keys(cell).some((key) => key !== "kind" && key !== "reason")) {
      throw tableError(`takes an ${kind} cell of kind and reason alone at ${where}`);
    }
    const declared: ReadonlyArray<string> = kind === "ignore" ? spec.ignore : spec.reject;
    if (typeof cell["reason"] !== "string" || !declared.includes(cell["reason"])) {
      throw tableError(
        `takes at ${where} a reason the spec's ${kind} declares; ${JSON.stringify(cell["reason"])} is not declared`,
      );
    }
    return;
  }
  if (cell["kind"] !== "handle") {
    throw tableError(
      `takes a cell made by Machine.ignore, Machine.reject, or Machine.handle at ${where}`,
    );
  }
  if ("commands" in cell) {
    throw tableError(
      `takes no commands at ${where}: to names each state's commands, as in { to: { Submitting: ["SendPassword"] } }`,
    );
  }
  if (
    Object.keys(cell).some(
      (key) => !["kind", "to", "ignore", "reject", "ignoreCommands"].includes(key),
    )
  ) {
    throw tableError(
      `takes a handle cell of kind, to, ignore, reject, and ignoreCommands alone at ${where}`,
    );
  }
  const to = cell["to"];
  if (!isPlainObject(to)) {
    throw tableError(
      `takes ${where}.to as an object of states, each with its commands, as in { Submitting: ["SendPassword"] }`,
    );
  }
  for (const [state, list] of Object.entries(to)) {
    if (!spec.stateTags.includes(state)) {
      throw tableError(
        `takes in ${where}.to only what the spec's states declares; "${state}" is not declared`,
      );
    }
    const entries = Array.isArray(list) ? list : undefined;
    if (
      entries === undefined ||
      !entries.every((entry) => typeof entry === "string" || isOptional(entry))
    ) {
      throw tableError(
        `takes ${where}.to.${state} as an array of commands, each a string or Machine.optional(command)`,
      );
    }
    checkList(
      where,
      `to.${state}`,
      (entries as ReadonlyArray<MoveCommand<string>>).map(commandOf),
      spec.commandTags,
      "commands",
    );
  }
  checkList(where, "ignore", cell["ignore"], spec.ignore, "ignore");
  checkList(where, "reject", cell["reject"], spec.reject, "reject");
  checkList(where, "ignoreCommands", cell["ignoreCommands"], spec.commandTags, "commands");
  const ignoreCommands = cell["ignoreCommands"] as ReadonlyArray<string>;
  if (Object.keys(to).length === 0 && ignoreCommands.length === 0) {
    throw tableError(
      `takes at ${where} a state in to or a command in ignoreCommands; a cell with neither is Machine.ignore or Machine.reject`,
    );
  }
  if (ignoreCommands.length > 0 && (cell["ignore"] as ReadonlyArray<string>).length === 0) {
    throw tableError(`takes ignoreCommands at ${where} only with a reason in ignore`);
  }
};

/**
 * The table of a machine over `spec`: a cell for every state and every
 * event. The types refuse a missing cell, a misspelled state or event, a
 * reason or command the spec does not declare, and a `to` that names no
 * state; the same is checked at run time, for a table that a cast or plain
 * JavaScript built, and throws `SorusUsageError` (`sorus-machine/table`).
 * The cells are copied and frozen.
 */
export const definition = <S extends SpecTypes, const T extends Table<S>>(
  spec: Spec<S>,
  table: T &
    NoExtra<T, TagOf<S["State"]>> & {
      readonly [State in keyof T]: NoExtra<T[State], TagOf<S["Event"]>> & {
        readonly [Event in keyof T[State]]: NoExtraMoves<T[State][Event], TagOf<S["State"]>>;
      };
    },
): Definition<S, T> => {
  decodersOf(spec as unknown as Spec, "Machine.definition");
  const runtimeSpec = spec as unknown as Spec;
  if (!isPlainObject(table)) {
    throw tableError("takes the table as a plain object of states");
  }
  for (const key of Object.keys(table)) {
    if (!runtimeSpec.stateTags.includes(key)) {
      throw tableError(`takes only the states the spec declares; "${key}" is not one`);
    }
  }
  const copy: Record<string, Readonly<Record<string, unknown>>> = {};
  const waiting = new Set<string>();
  for (const state of runtimeSpec.stateTags) {
    const row = (table as Readonly<Record<string, unknown>>)[state];
    if (!isPlainObject(row)) {
      throw tableError(`takes a row of cells for the state ${state}; it is missing`);
    }
    for (const key of Object.keys(row)) {
      if (!runtimeSpec.eventTags.includes(key)) {
        throw tableError(
          `takes only the events the spec declares; "${key}" in ${state} is not one`,
        );
      }
    }
    const rowCopy: Record<string, unknown> = {};
    for (const event of runtimeSpec.eventTags) {
      const where = `${state}.${event}`;
      if (!(event in row)) {
        throw tableError(`takes a cell for every state and event; ${where} is missing`);
      }
      const cell = snapshotCell(row[event]);
      checkCell(where, cell, runtimeSpec);
      const checked = cell as Readonly<Record<string, unknown>>;
      if (checked["kind"] === "handle") {
        const handled = checked as unknown as AnyHandleCell;
        rowCopy[event] = handle(handled as never);
        for (const [to, list] of Object.entries(handled.to)) {
          if ((list ?? []).length > 0) {
            waiting.add(to);
          }
        }
      } else {
        rowCopy[event] = Object.freeze({ kind: checked["kind"], reason: checked["reason"] });
      }
    }
    copy[state] = Object.freeze(rowCopy);
  }
  const made = Object.freeze({
    spec,
    table: Object.freeze(copy) as unknown as T,
    waiting: Object.freeze(runtimeSpec.stateTags.filter((state) => waiting.has(state))),
  }) as Definition<S, T>;
  definitions.add(made);
  return made;
};
