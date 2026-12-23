/**
 * `Machine(definition, behavior)`: the class of a machine. Its instances
 * hold one state of the spec in a realm; `send` runs the table on an event,
 * inside an update, and hands the commands a move asks for to the one
 * runner `attach` connects, after the update lands.
 */

import { type Box, Computed, type Read, Realm, SorusUsageError, Source } from "@frondruntime/sorus";
import {
  makeBox,
  type ObservableRealm,
  onDispose,
  peek,
  type Rejection,
  reportAside,
} from "@frondruntime/sorus/internal";
import {
  type Definition,
  type HandleCell,
  isDefinition,
  type Of,
  type Table,
  type TagOf,
} from "./definition.ts";
import { decodeOrThrow, decodersOf, type Spec, type SpecTypes } from "./spec.ts";

type Tagged = { readonly _tag: string };

/** What a handler returns: a move, a skip, or a refusal, among those its cell lists. */
export type Outcome<S extends SpecTypes, C> =
  C extends HandleCell<infer To, infer Ignore, infer Reject, infer Command, infer IgnoreCommand>
    ?
        | {
            readonly kind: "to";
            readonly state: Of<S["State"], To>;
            readonly commands: ReadonlyArray<Of<S["Command"], Command>>;
          }
        | {
            readonly kind: "ignore";
            readonly reason: Ignore;
            readonly commands: ReadonlyArray<Of<S["Command"], IgnoreCommand>>;
          }
        | { readonly kind: "reject"; readonly reason: Reject }
    : never;

/** Handed to each handler, typed by its cell: it builds only the outcomes the cell lists. */
export interface Kit<S extends SpecTypes, C> {
  /** Moves to `state`, asking the runner for `commands` once the update lands. */
  readonly to: C extends HandleCell<infer To, string, string, infer Command, string>
    ? (state: Of<S["State"], To>, ...commands: Array<Of<S["Command"], Command>>) => Outcome<S, C>
    : never;
  /** Skips the event for `reason`, asking the runner for `commands` once the update lands. */
  readonly ignore: C extends HandleCell<string, infer Ignore, string, string, infer IgnoreCommand>
    ? (reason: Ignore, ...commands: Array<Of<S["Command"], IgnoreCommand>>) => Outcome<S, C>
    : never;
  /** Refuses the event for `reason`. */
  readonly reject: C extends HandleCell<string, string, infer Reject, string, string>
    ? (reason: Reject) => Outcome<S, C>
    : never;
}

type AnyHandle = HandleCell<string, string, string, string, string>;

type HandledEvents<Row> = {
  [Event in keyof Row]: Row[Event] extends AnyHandle ? Event : never;
}[keyof Row];

/**
 * A handler for exactly the handle cells of the table: a state with none
 * has no entry, and an ignore or reject cell has no handler. Each takes the
 * state and the event narrowed to their tags, and the kit of its cell.
 */
export type Behavior<S extends SpecTypes, T extends Table<S>> = {
  readonly [State in keyof T as HandledEvents<T[State]> extends never ? never : State]: {
    readonly [Event in HandledEvents<T[State]>]: (
      state: Of<S["State"], State>,
      event: Of<S["Event"], Event>,
      kit: Kit<S, T[State][Event]>,
    ) => Outcome<S, T[State][Event]>;
  };
};

/** What the last send did, readable like any value; `undefined` before the first. It rolls back with its update. */
export type Last<S extends SpecTypes> =
  | {
      readonly kind: "to";
      readonly event: TagOf<S["Event"]>;
      readonly from: TagOf<S["State"]>;
      readonly to: TagOf<S["State"]>;
    }
  | { readonly kind: "ignore"; readonly event: TagOf<S["Event"]>; readonly reason: S["Ignore"] }
  | { readonly kind: "reject"; readonly event: TagOf<S["Event"]>; readonly reason: S["Reject"] };

/** One step of the table, outside any realm: what `transition` returns. */
export type Step<S extends SpecTypes> =
  | {
      readonly kind: "to";
      readonly state: S["State"];
      readonly commands: ReadonlyArray<S["Command"]>;
    }
  | {
      readonly kind: "ignore";
      readonly reason: S["Ignore"];
      readonly commands: ReadonlyArray<S["Command"]>;
    }
  | { readonly kind: "reject"; readonly reason: S["Reject"] };

/** What `make` takes besides the realm and the initial state. */
export interface MakeOptions {
  /**
   * A name for tools: the state's box takes it, its computed values take
   * `<name>.state` and `<name>.last`, and each send's update `<name>.send`.
   * Empty throws.
   */
  readonly name?: string;
}

/** Phantom key: a machine's spec types, so a runner's commands are inferred from the machine. */
export declare const machineTypes: unique symbol;

/** A machine: one state of its spec, in one realm. */
export interface MachineInstance<S extends SpecTypes> {
  /** Exists only in the types. */
  readonly [machineTypes]: S;
  /** The realm the machine lives in, for members a subclass adds. */
  readonly realm: Realm;
  /** The state, read like any computed value. Only `send` moves it. */
  readonly $state: Computed<S["State"]>;
  /** What the last send did; `undefined` before the first. */
  readonly $last: Computed<Last<S> | undefined>;
  /**
   * Runs the table on `event`, which is decoded against the spec first.
   * Opens an update, or joins the one it is called in; a throw rolls the
   * update back. A move's commands go to the runner after the update lands.
   */
  send(event: S["Event"]): undefined;
  /** The state now, untracked. */
  peek(): S["State"];
}

/** The class `Machine(definition, behavior)` returns. Extend it to add methods. */
export interface MachineClass<S extends SpecTypes, T extends Table<S>> {
  /** Refuses construction: `make` builds an instance. */
  new (token: never): MachineInstance<S>;
  readonly definition: Definition<S, T>;
  /**
   * A machine in `realm`, starting at `initial`, which is decoded against
   * the spec. Throws `sorus-machine/state-rejected` for a state the spec
   * refuses.
   */
  make<Self>(
    this: new (
      token: never,
    ) => Self,
    realm: Realm,
    initial: NoInfer<S["State"]>,
    options?: MakeOptions,
  ): Self;
  /**
   * One step of the table, outside any realm: decodes `state` and `event`,
   * runs the cell, and checks the outcome against it. For tests and tools.
   */
  transition(state: S["State"], event: S["Event"]): Step<S>;
}

/** A machine of any spec: what `attach` and `attachScoped` take. */
export type AnyMachine = MachineInstance<SpecTypes>;

/** The command type of a machine. */
export type CommandOf<M> = M extends { readonly [machineTypes]: infer S extends SpecTypes }
  ? S["Command"]
  : never;

/** The event type of a machine. */
export type EventOf<M> = M extends { readonly [machineTypes]: infer S extends SpecTypes }
  ? S["Event"]
  : never;

/** What a box of a machine holds. The outbox holds ids; the commands stay out of update records. */
interface Held {
  readonly state: Tagged;
  readonly outbox: ReadonlyArray<number>;
  readonly last: unknown;
}

export const usage = (code: string, message: string): SorusUsageError =>
  new SorusUsageError(`sorus-machine/${code}`, `sorus-machine: ${message}`);

const kit = Object.freeze({
  to: (state: Tagged, ...commands: Array<Tagged>) => ({ kind: "to", state, commands }),
  ignore: (reason: string, ...commands: Array<Tagged>) => ({ kind: "ignore", reason, commands }),
  reject: (reason: string) => ({ kind: "reject", reason }),
});

/** Ids of commands, never reused, so an undo or a replay cannot make one stand for another. */
let nextCommandId = 0;

const constructing = Symbol("sorus-machine/constructing");

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

type AnyStep = Step<SpecTypes>;

/** What runs the table, shared by `transition` and every instance of one class. */
interface Program {
  readonly spec: Spec;
  readonly waiting: ReadonlySet<string>;
  readonly step: (
    state: unknown,
    event: unknown,
  ) => { readonly event: Tagged; readonly from: Tagged; readonly step: AnyStep };
  readonly decodeState: (state: unknown) => Tagged;
}

const programOf = (
  definition: Definition<SpecTypes, Table<SpecTypes>>,
  behavior: unknown,
): Program => {
  const spec = definition.spec as unknown as Spec;
  const decoders = decodersOf(spec, "Machine");
  const table = definition.table as unknown as Readonly<
    Record<string, Readonly<Record<string, AnyCell>>>
  >;
  if (!isPlainObject(behavior)) {
    throw usage("behavior", "Machine takes the behavior as a plain object of states");
  }
  for (const state of Object.keys(behavior)) {
    const row = table[state];
    if (row === undefined) {
      throw usage(
        "behavior",
        `Machine takes handlers only for the states the spec declares; "${state}" is not one`,
      );
    }
    const handlers = behavior[state];
    if (!isPlainObject(handlers)) {
      throw usage("behavior", `Machine takes the handlers of ${state} as a plain object of events`);
    }
    for (const event of Object.keys(handlers)) {
      if (row[event]?.kind !== "handle") {
        throw usage(
          "behavior",
          `Machine takes handlers only for handle cells; ${state}.${event} is ${row[event] === undefined ? "not an event of the spec" : `an ${row[event]?.kind} cell`}`,
        );
      }
      if (typeof handlers[event] !== "function") {
        throw usage("behavior", `Machine takes a function for ${state}.${event}`);
      }
    }
  }
  for (const [state, row] of Object.entries(table)) {
    for (const [event, cell] of Object.entries(row)) {
      if (cell.kind === "handle") {
        const handlers = behavior[state] as Readonly<Record<string, unknown>> | undefined;
        if (handlers === undefined || typeof handlers[event] !== "function") {
          throw usage(
            "behavior",
            `Machine takes a handler for every handle cell; ${state}.${event} has none`,
          );
        }
      }
    }
  }
  const decodeState = (state: unknown): Tagged =>
    decodeOrThrow(decoders.state, state, "sorus-machine/state-rejected", "the state") as Tagged;
  const step = (rawState: unknown, rawEvent: unknown) => {
    const from = decodeState(rawState);
    const event = decodeOrThrow(
      decoders.event,
      rawEvent,
      "sorus-machine/event-rejected",
      "the event",
    ) as Tagged;
    const where = `${from._tag}.${event._tag}`;
    const cell = (table[from._tag] as Readonly<Record<string, AnyCell>>)[event._tag] as AnyCell;
    if (cell.kind === "ignore") {
      return {
        event,
        from,
        step: { kind: "ignore", reason: cell.reason, commands: Object.freeze([]) } as AnyStep,
      };
    }
    if (cell.kind === "reject") {
      return { event, from, step: { kind: "reject", reason: cell.reason } as AnyStep };
    }
    const handler = (behavior[from._tag] as Readonly<Record<string, Handler>>)[
      event._tag
    ] as Handler;
    const outcome: unknown = handler(from, event, kit);
    if (!isPlainObject(outcome)) {
      throw usage("handler-result", `the handler of ${where} returns an outcome its kit built`);
    }
    /** Checks and decodes the commands an outcome asks for, against the list its cell declares. */
    const commandsOf = (
      asked: ReadonlyArray<unknown>,
      declared: ReadonlyArray<string>,
      list: string,
    ): ReadonlyArray<Tagged> =>
      Object.freeze(
        asked.map((command) => {
          const commandTag = isPlainObject(command) ? command["_tag"] : undefined;
          if (typeof commandTag !== "string" || !declared.includes(commandTag)) {
            throw usage(
              "undeclared-outcome",
              `the handler of ${where} asked for the command ${JSON.stringify(commandTag)}, which its cell's ${list} does not list`,
            );
          }
          return decodeOrThrow(
            decoders.command,
            command,
            "sorus-machine/command-rejected",
            `the command ${commandTag} of ${where}`,
          ) as Tagged;
        }),
      );
    if (outcome["kind"] === "ignore" || outcome["kind"] === "reject") {
      const reason = outcome["reason"];
      const declared = outcome["kind"] === "ignore" ? cell.ignore : cell.reject;
      if (typeof reason !== "string" || !declared.includes(reason)) {
        throw usage(
          "undeclared-outcome",
          `the handler of ${where} returned ${outcome["kind"]}(${JSON.stringify(reason)}), which its cell does not list`,
        );
      }
      if (outcome["kind"] === "reject") {
        return { event, from, step: { kind: "reject", reason } as AnyStep };
      }
      if (!Array.isArray(outcome["commands"])) {
        throw usage("handler-result", `the handler of ${where} returns an outcome its kit built`);
      }
      const commands = commandsOf(outcome["commands"], cell.ignoreCommands, "ignoreCommands");
      return { event, from, step: { kind: "ignore", reason, commands } as AnyStep };
    }
    if (outcome["kind"] !== "to" || !Array.isArray(outcome["commands"])) {
      throw usage("handler-result", `the handler of ${where} returns an outcome its kit built`);
    }
    const target = outcome["state"];
    const targetTag = isPlainObject(target) ? target["_tag"] : undefined;
    if (typeof targetTag !== "string" || !cell.to.includes(targetTag)) {
      throw usage(
        "undeclared-outcome",
        `the handler of ${where} moved to ${JSON.stringify(targetTag)}, which its cell's to does not list`,
      );
    }
    const state = decodeOrThrow(
      decoders.state,
      target,
      "sorus-machine/state-rejected",
      `the state ${where} moved to`,
    ) as Tagged;
    const commands = commandsOf(
      outcome["commands"] as ReadonlyArray<unknown>,
      cell.commands,
      "commands",
    );
    return { event, from, step: { kind: "to", state, commands } as AnyStep };
  };
  return { spec, waiting: new Set(definition.waiting), step, decodeState };
};

type AnyCell =
  | { readonly kind: "ignore"; readonly reason: string }
  | { readonly kind: "reject"; readonly reason: string }
  | AnyHandle;
type Handler = (state: Tagged, event: Tagged, kit: unknown) => unknown;

/** The run-time half of an instance, out of reach of its public face. */
class Core {
  readonly realm: Realm;
  readonly box: Box<Held>;
  readonly program: Program;
  readonly updateName: string | undefined;
  /** Values this machine wrote, the initial one among them: the only ones history may write back. */
  readonly produced = new WeakSet<Held>();
  /**
   * The commands not yet delivered, by id, in the order they were asked for.
   * They outlive a detach: the next runner attached receives them.
   */
  readonly pending = new Map<number, Tagged>();
  /** While commands wait with no runner: drops the listener that discards them at `Realm.dispose`. */
  discardAtDispose: (() => void) | undefined = undefined;
  writing = false;
  sending = false;
  runner: ((command: Tagged) => void) | undefined = undefined;
  stopRunner: (() => void) | undefined = undefined;

  constructor(realm: Realm, program: Program, initial: Tagged, name: string | undefined) {
    this.realm = realm;
    this.program = program;
    this.updateName = name === undefined ? undefined : `${name}.send`;
    const held: Held = Object.freeze({
      state: initial,
      outbox: Object.freeze([]),
      last: undefined,
    });
    this.produced.add(held);
    // make may start in a waiting state: a restored session whose reply the
    // application sends itself. Only history is barred from writing one.
    this.writing = true;
    try {
      this.box = makeBox<Held>(realm, (value) => this.check(value), Object.is, held, name);
    } finally {
      this.writing = false;
    }
  }

  /**
   * The box's check. A send's write passes; any other write is history
   * (`Realm`'s record replayed or reverted, a stage, a tool): it may only
   * write back a value this machine held, in a state that waits for nothing.
   */
  check(value: unknown): Rejection | undefined {
    if (this.writing) {
      return undefined;
    }
    if (typeof value !== "object" || value === null || !this.produced.has(value as Held)) {
      return {
        message:
          "sorus-machine: only send writes a machine, and history writes back only a value it held",
        cause: usage(
          "history-write",
          "only send writes a machine, and history writes back only a value it held",
        ),
      };
    }
    const tag = (value as Held).state._tag;
    if (this.program.waiting.has(tag)) {
      return {
        message: `sorus-machine: history cannot write back the state ${tag}, which waits for a command's reply`,
        cause: usage(
          "history-write",
          `history cannot write back the state ${tag}, which waits for a command's reply`,
        ),
      };
    }
    return undefined;
  }

  send(event: unknown): void {
    if ((this.realm as unknown as ObservableRealm).stagedPlace !== undefined) {
      throw usage(
        "send-in-stage",
        "send runs outside a stage recipe; a stage previews writes and a send asks for work",
      );
    }
    const recipe = (read: Read, write: <V>(box: Box<V>, value: V) => void): undefined => {
      if (this.sending) {
        throw usage(
          "send-in-send",
          "send runs inside a handler's send; a handler returns an outcome, it does not send",
        );
      }
      this.sending = true;
      try {
        const held = read(this.box);
        // A pending id the box does not hold came from an update that rolled back: no record reports it.
        if (this.pending.size > 0) {
          this.prune(held.outbox);
        }
        const { event: decoded, from, step } = this.program.step(held.state, event);
        let state = held.state;
        let outbox = held.outbox;
        let last: unknown;
        if (step.kind === "to") {
          state = step.state;
          last = Object.freeze({
            kind: "to",
            event: decoded._tag,
            from: from._tag,
            to: state._tag,
          });
        } else {
          last = Object.freeze({ kind: step.kind, event: decoded._tag, reason: step.reason });
        }
        const commands = step.kind === "reject" ? [] : step.commands;
        if (commands.length > 0) {
          if (this.runner === undefined) {
            throw usage(
              "no-runner",
              `${from._tag}.${decoded._tag} asked for ${commands.map((command) => command._tag).join(", ")} and no runner is attached`,
            );
          }
          const ids = commands.map((command) => {
            const id = nextCommandId++;
            this.pending.set(id, command);
            return id;
          });
          outbox = Object.freeze([...held.outbox.filter((id) => this.pending.has(id)), ...ids]);
        }
        const next: Held = Object.freeze({ state, outbox, last });
        this.produced.add(next);
        this.writing = true;
        try {
          write(this.box, next);
        } finally {
          this.writing = false;
        }
      } finally {
        this.sending = false;
      }
      return undefined;
    };
    if (this.updateName === undefined) {
      Realm.update(this.realm, recipe);
    } else {
      Realm.update(this.realm, recipe, { name: this.updateName });
    }
  }

  /**
   * Delivers the commands `after` holds that are not delivered yet, in order,
   * and forgets those of rolled-back updates. A command left when the runner
   * detaches during delivery stays pending for the next runner.
   */
  deliver(after: Held): void {
    for (const id of after.outbox) {
      const command = this.pending.get(id);
      if (command === undefined) {
        continue;
      }
      const runner = this.runner;
      if (runner === undefined) {
        break;
      }
      // A listener before this one may have undone the update: deliver only what the box holds now.
      if (!peek(this.box).outbox.includes(id)) {
        this.pending.delete(id);
        continue;
      }
      this.pending.delete(id);
      try {
        runner(command);
      } catch (error) {
        reportAside(this.realm, error);
      }
    }
    // An id the box does not hold now came from an update that rolled back.
    if (this.pending.size > 0) {
      this.prune(peek(this.box).outbox);
    }
  }

  /** Forgets the pending commands whose ids `outbox` does not hold. */
  prune(outbox: ReadonlyArray<number>): void {
    for (const id of [...this.pending.keys()]) {
      if (!outbox.includes(id)) {
        this.pending.delete(id);
      }
    }
  }

  attach(run: (command: Tagged) => void): () => void {
    if (this.runner !== undefined) {
      throw usage(
        "runner-attached",
        "attach takes a machine with no runner; detach the one attached first",
      );
    }
    const stopUpdates = Realm.onUpdate(this.realm, (record) => {
      for (const change of record.boxes) {
        if (change.box === this.box) {
          this.deliver(change.after as Held);
        }
      }
    });
    this.runner = run;
    const stop = (): void => {
      stopUpdates();
      this.runner = undefined;
      this.stopRunner = undefined;
      // A command not yet delivered stays pending for the next runner, unless the realm is closing.
      if ((this.realm as unknown as ObservableRealm).status !== "open") {
        this.pending.clear();
      } else if (this.pending.size > 0 && this.discardAtDispose === undefined) {
        this.discardAtDispose = onDispose(this.realm, () => {
          this.pending.clear();
          this.discardAtDispose = undefined;
        });
      }
    };
    // Registered with the realm: Realm.dispose detaches, and testRealm names a runner left attached.
    const detach = (this.realm as unknown as ObservableRealm).register("Machine.attach", stop);
    this.stopRunner = detach;
    if (this.discardAtDispose !== undefined) {
      this.discardAtDispose();
      this.discardAtDispose = undefined;
    }
    // Commands a detached runner left: delivered now, outside any update (Realm.onUpdate refuses a recipe).
    if (this.pending.size > 0) {
      this.deliver(peek(this.box));
    }
    return detach;
  }
}

const cores = new WeakMap<object, Core>();

/** The run-time half of `machine`; throws for a value no `make` built. */
export const coreOf = (machine: unknown, caller: string): Core => {
  const core = typeof machine === "object" && machine !== null ? cores.get(machine) : undefined;
  if (core === undefined) {
    throw usage("not-a-machine", `${caller} takes a machine made by make`);
  }
  return core;
};

/**
 * Attaches `run` as the one runner of `machine`: each command a move asks
 * for reaches it once, after its update lands, outside any update, in the
 * order the sends asked for them; a runner may send. Returns detach, which
 * is idempotent; `Realm.dispose` detaches too. Throws
 * `sorus-machine/runner-attached` when a runner is attached already. A
 * runner that throws is reported to the realm's `onError`, the next
 * command still runs, and the state stays where the move left it: a runner
 * that can fail sends the failure event itself, or runs through
 * `Machine.attachScoped`, whose `onCrash` names that event. A command not
 * yet delivered when the runner detaches stays pending, and the next runner
 * attached receives it, at attach, in order; `Realm.dispose` discards it.
 */
export const attach = <M extends AnyMachine>(
  machine: M,
  run: (command: CommandOf<M>) => void,
): (() => void) => coreOf(machine, "Machine.attach").attach(run as (command: Tagged) => void);

/** Whether a runner is attached to `machine`. */
export const attached = (machine: AnyMachine): boolean =>
  coreOf(machine, "Machine.attached").runner !== undefined;

/**
 * The class of a machine: `class SignIn extends Machine(definition, behavior) {}`.
 * `behavior` holds a handler for exactly the handle cells of the table.
 * Throws `SorusUsageError` (`sorus-machine/behavior`) for a missing or extra
 * handler, and for a definition `Machine.definition` did not make.
 */
export const Machine = <S extends SpecTypes, T extends Table<S>>(
  definition: Definition<S, T>,
  behavior: Behavior<S, T>,
): MachineClass<S, T> => {
  if (!isDefinition(definition)) {
    throw usage("behavior", "Machine takes a definition made by Machine.definition");
  }
  const program = programOf(
    definition as unknown as Definition<SpecTypes, Table<SpecTypes>>,
    behavior,
  );
  class MachineBase {
    static readonly definition = definition;

    readonly realm: Realm;
    readonly $state: Computed<Tagged>;
    readonly $last: Computed<unknown>;

    constructor(token: never, realm?: Realm, initial?: unknown, options?: MakeOptions) {
      if ((token as unknown) !== constructing) {
        throw usage("make", "a machine is built by make, not new");
      }
      const name = options?.name;
      const state = program.decodeState(initial);
      const core = new Core(realm as Realm, program, state, name);
      cores.set(this, core);
      this.realm = realm as Realm;
      const box = core.box;
      this.$state = Computed.make(
        realm as Realm,
        (read) => read(box).state,
        name === undefined ? undefined : { name: `${name}.state` },
      );
      this.$last = Computed.make(
        realm as Realm,
        (read) => read(box).last,
        name === undefined ? undefined : { name: `${name}.last` },
      );
    }

    static make(realm: Realm, initial: unknown, options?: MakeOptions): unknown {
      // `this` is the subclass make is called on, so its fields and members are built.
      // biome-ignore lint/complexity/noThisInStatic: `MachineBase` would build the base class, not the subclass.
      return new this(constructing as never, realm, initial, options);
    }

    static transition(state: unknown, event: unknown): AnyStep {
      return program.step(state, event).step;
    }

    send(event: unknown): undefined {
      (cores.get(this) as Core).send(event);
      return undefined;
    }

    peek(): Tagged {
      return Source.peek((cores.get(this) as Core).box).state;
    }
  }
  return MachineBase as unknown as MachineClass<S, T>;
};
