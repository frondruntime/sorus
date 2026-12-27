/**
 * `Machine.check`: what the types cannot see in a definition. It walks the
 * table's handle cells as a graph of states and returns the states no path
 * enters, the states with no path to a final state, and the waiting states
 * a crash does not end. Pure: it reads the definition alone and runs
 * nothing, so a test asserts its result is empty.
 */

import { SorusUsageError } from "@frondruntime/sorus";
import {
  type AnyHandleCell,
  type Definition,
  isDefinition,
  type Table,
  type TagOf,
} from "./definition.ts";
import type { Spec, SpecTypes } from "./spec.ts";

/** What `Machine.check` takes besides the definition. */
// JSON.stringify throws on a bigint, which a JavaScript caller can pass.
const shown = (value: unknown): string =>
  typeof value === "bigint" ? `${value}n` : String(JSON.stringify(value));

export interface CheckOptions<State extends string, Event extends string> {
  /** The state a machine is made in. */
  readonly initial: State;
  /** The states a machine may end in; at least one. */
  readonly final: ReadonlyArray<State>;
  /**
   * For each waiting state, the event the runner's crash handler sends
   * from it. A waiting state left out is reported in `waitsForever`.
   */
  readonly crashed: { readonly [Key in State]?: Event };
}

/** What `Machine.check` returns: each list empty for a closed machine, in the spec's state order. */
export interface CheckResult<State extends string> {
  /** States no path of handle cells from `initial` enters. */
  readonly unreachable: ReadonlyArray<State>;
  /** States with no path of handle cells to a final state. */
  readonly stuck: ReadonlyArray<State>;
  /**
   * Waiting states whose crash event can neither move to a state that does
   * not wait nor ask for commands again, or that `crashed` leaves out.
   */
  readonly waitsForever: ReadonlyArray<State>;
}

const checkError = (message: string): SorusUsageError =>
  new SorusUsageError("sorus-machine/check", `sorus-machine: Machine.check ${message}`);

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** The states reachable from `from` along `edges`, `from` included. */
const reach = (from: Iterable<string>, edges: ReadonlyMap<string, ReadonlySet<string>>) => {
  const seen = new Set<string>(from);
  const queue = [...seen];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const to of edges.get(next) ?? []) {
      if (!seen.has(to)) {
        seen.add(to);
        queue.push(to);
      }
    }
  }
  return seen;
};

/**
 * Checks `definition` for what its types cannot refuse: `unreachable`, the
 * states no path from `initial` enters; `stuck`, the states with no path to
 * a state in `final`; and `waitsForever`, the waiting states (those some
 * cell's `to` lists commands for) whose event in `crashed` cannot end the
 * wait. An event ends it when its cell is a handle cell that may move to a
 * state that does not wait, or may ask for commands again (a list of its
 * `to` or its `ignoreCommands`). A path follows the `to` of handle cells;
 * `ignore` and `reject` cells keep the state. Each list judges every state
 * on its own, so an unreachable state with no path to a final state is in
 * both. Throws `SorusUsageError` (`sorus-machine/check`) for a definition
 * not made by `Machine.definition`, an `initial` or a `final` state the
 * spec does not declare, an empty or repeated `final`, or a `crashed` entry
 * whose key is not a waiting state or whose value is not a declared event.
 */
export const check = <S extends SpecTypes, T extends Table<S>>(
  definition: Definition<S, T>,
  options: CheckOptions<TagOf<S["State"]>, TagOf<S["Event"]>>,
): CheckResult<TagOf<S["State"]>> => {
  if (!isDefinition(definition)) {
    throw checkError("takes a definition made by Machine.definition");
  }
  const spec = definition.spec as unknown as Spec;
  const table = definition.table as unknown as Readonly<
    Record<string, Readonly<Record<string, { readonly kind: string }>>>
  >;
  const waiting = new Set<string>(definition.waiting);
  if (!isPlainObject(options)) {
    throw checkError("takes options of initial, final, and crashed");
  }
  const { initial, final, crashed } = options as CheckOptions<string, string>;
  if (typeof initial !== "string" || !spec.stateTags.includes(initial)) {
    throw checkError(`takes as initial a state the spec declares; ${shown(initial)} is not one`);
  }
  if (!Array.isArray(final) || final.length === 0) {
    throw checkError("takes final as a non-empty array of states");
  }
  if (new Set(final).size !== final.length) {
    throw checkError("takes each state of final once");
  }
  for (const state of final) {
    if (typeof state !== "string" || !spec.stateTags.includes(state)) {
      throw checkError(`takes in final only states the spec declares; ${shown(state)} is not one`);
    }
  }
  if (!isPlainObject(crashed)) {
    throw checkError("takes crashed as a plain object of waiting states");
  }
  for (const [state, event] of Object.entries(crashed)) {
    if (!waiting.has(state)) {
      throw checkError(
        `takes in crashed only waiting states, those some cell's to lists commands for; "${state}" is not one`,
      );
    }
    if (typeof event !== "string" || !spec.eventTags.includes(event)) {
      throw checkError(
        `takes at crashed.${state} an event the spec declares; ${shown(event)} is not one`,
      );
    }
  }

  const forward = new Map<string, Set<string>>();
  const backward = new Map<string, Set<string>>();
  for (const state of spec.stateTags) {
    for (const event of spec.eventTags) {
      const cell = table[state]?.[event];
      if (cell?.kind !== "handle") {
        continue;
      }
      for (const to of Object.keys((cell as AnyHandleCell).to)) {
        forward.set(state, (forward.get(state) ?? new Set()).add(to));
        backward.set(to, (backward.get(to) ?? new Set()).add(state));
      }
    }
  }
  const reachable = reach([initial], forward);
  const reachesFinal = reach(final, backward);

  const endsWait = (state: string): boolean => {
    const event = (crashed as Readonly<Record<string, string | undefined>>)[state];
    if (event === undefined) {
      return false;
    }
    const cell = table[state]?.[event];
    if (cell?.kind !== "handle") {
      return false;
    }
    const handled = cell as AnyHandleCell;
    const moves = Object.entries(handled.to);
    return (
      moves.some(([to]) => !waiting.has(to)) ||
      moves.some(([, list]) => (list ?? []).length > 0) ||
      handled.ignoreCommands.length > 0
    );
  };

  type State = TagOf<S["State"]>;
  const states = spec.stateTags as ReadonlyArray<State>;
  return Object.freeze({
    unreachable: Object.freeze(states.filter((state) => !reachable.has(state))),
    stuck: Object.freeze(states.filter((state) => !reachesFinal.has(state))),
    waitsForever: Object.freeze(states.filter((state) => waiting.has(state) && !endsWait(state))),
  });
};
