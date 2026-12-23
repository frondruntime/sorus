/**
 * `Machine.definition`: the table of a machine, a cell for every state and
 * event its spec declares. A cell is data a tool reads without running
 * anything: `Machine.ignore(reason)` skips the event, `Machine.reject(reason)`
 * refuses it, and `Machine.handle({ to, ignore, reject, commands,
 * ignoreCommands })` runs a handler that may return only the outcomes the
 * cell lists.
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

/** A cell whose handler decides, among the outcomes it lists. */
export interface HandleCell<
  To extends string,
  Ignore extends string,
  Reject extends string,
  Command extends string,
  IgnoreCommand extends string,
> {
  readonly kind: "handle";
  /** The states the handler may move to; empty when it only skips or refuses. */
  readonly to: ReadonlyArray<To>;
  /** The reasons the handler may skip the event for. */
  readonly ignore: ReadonlyArray<Ignore>;
  /** The reasons the handler may refuse the event for. */
  readonly reject: ReadonlyArray<Reject>;
  /** The commands a move may ask the runner for. */
  readonly commands: ReadonlyArray<Command>;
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
      TagOf<S["State"]>,
      S["Ignore"],
      S["Reject"],
      TagOf<S["Command"]>,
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

/** What `Machine.definition` returns: the spec, the table, and the states derived from it. */
export interface Definition<S extends SpecTypes, T extends Table<S>> {
  readonly spec: Spec<S>;
  readonly table: T;
  /**
   * The states some handle cell enters together with commands (its
   * `commands`, not its `ignoreCommands`): a machine in one waits for a
   * reply to work it asked for. A write of history (an undo,
   * a replay) never lands in one, since the work it waits for would not run
   * again.
   */
  readonly waiting: ReadonlyArray<TagOf<S["State"]>>;
}

/** The definition's spec types. */
export type SpecOfDefinition<D> = D extends Definition<infer S, Table<infer S>> ? S : never;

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
 * A cell whose handler decides. `to` lists the states it may move to;
 * `ignore` and `reject` the reasons it may skip or refuse the event for;
 * `commands` the commands a move may ask the runner for; `ignoreCommands`
 * the commands a skip may ask for. A cell lists at least one state in `to`
 * or one command in `ignoreCommands`: one that does neither never changes
 * anything a fixed `Machine.ignore` or `Machine.reject` would not. The
 * handler's kit builds only these. The lists are inferred from the call
 * alone, never from the table around it, so an omitted list stays empty.
 */
export const handle = <
  const To extends string = never,
  const Ignore extends string = never,
  const Reject extends string = never,
  const Command extends string = never,
  const IgnoreCommand extends string = never,
>(cell: {
  readonly to?: ReadonlyArray<To>;
  readonly ignore?: ReadonlyArray<Ignore>;
  readonly reject?: ReadonlyArray<Reject>;
  readonly commands?: ReadonlyArray<Command>;
  readonly ignoreCommands?: ReadonlyArray<IgnoreCommand>;
}): HandleCell<
  NoInfer<To>,
  NoInfer<Ignore>,
  NoInfer<Reject>,
  NoInfer<Command>,
  NoInfer<IgnoreCommand>
> =>
  Object.freeze({
    kind: "handle",
    to: Object.freeze([...(cell.to ?? [])]),
    ignore: Object.freeze([...(cell.ignore ?? [])]),
    reject: Object.freeze([...(cell.reject ?? [])]),
    commands: Object.freeze([...(cell.commands ?? [])]),
    ignoreCommands: Object.freeze([...(cell.ignoreCommands ?? [])]),
  });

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
  if (
    Object.keys(cell).some(
      (key) => !["kind", "to", "ignore", "reject", "commands", "ignoreCommands"].includes(key),
    )
  ) {
    throw tableError(
      `takes a handle cell of kind, to, ignore, reject, commands, and ignoreCommands alone at ${where}`,
    );
  }
  checkList(where, "to", cell["to"], spec.stateTags, "states");
  checkList(where, "ignore", cell["ignore"], spec.ignore, "ignore");
  checkList(where, "reject", cell["reject"], spec.reject, "reject");
  checkList(where, "commands", cell["commands"], spec.commandTags, "commands");
  checkList(where, "ignoreCommands", cell["ignoreCommands"], spec.commandTags, "commands");
  const to = cell["to"] as ReadonlyArray<string>;
  const ignoreCommands = cell["ignoreCommands"] as ReadonlyArray<string>;
  if (to.length === 0 && ignoreCommands.length === 0) {
    throw tableError(
      `takes at ${where} a state in to or a command in ignoreCommands; a cell with neither is Machine.ignore or Machine.reject`,
    );
  }
  if (to.length === 0 && (cell["commands"] as ReadonlyArray<string>).length > 0) {
    throw tableError(
      `takes commands at ${where} only with a state in to; a skip asks through ignoreCommands`,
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
      readonly [State in keyof T]: NoExtra<T[State], TagOf<S["Event"]>>;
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
      const cell = row[event];
      checkCell(where, cell, runtimeSpec);
      const checked = cell as Readonly<Record<string, unknown>>;
      if (checked["kind"] === "handle") {
        const handled = checked as unknown as HandleCell<string, string, string, string, string>;
        rowCopy[event] = handle(handled);
        if (handled.commands.length > 0) {
          for (const to of handled.to) {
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
