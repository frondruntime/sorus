/**
 * Type contract for `Machine.spec`, `Machine.definition`, and `Machine`,
 * checked by `bun run typecheck`. Each `@ts-expect-error` is a mistake the
 * type checker must refuse at its own line; the rest must compile with no
 * annotation.
 */

import type { Computed, Realm } from "@frondruntime/sorus";
import { Effect, Schema } from "effect";
import { type Last, Machine, type Spec as MachineSpec } from "../src/index.ts";
import { definition, SignIn, type spec } from "./signin.ts";

declare const realm: Realm;

// Mutual assignability, refusing any: Effect's schema types are mapped
// types, which the stricter identity check tells apart from the same
// object written by hand.
type IsAny<T> = 0 extends 1 & T ? true : false;
type Equal<A, B> =
  IsAny<A> extends true
    ? false
    : IsAny<B> extends true
      ? false
      : [A] extends [B]
        ? [B] extends [A]
          ? true
          : false
        : false;
const expectType = <T extends true>(_proof?: T): void => undefined;

type State = ReturnType<SignIn["peek"]>;

const signIn = SignIn.make(realm, { _tag: "Collecting" }, { name: "signIn" });
expectType<Equal<typeof signIn, SignIn>>();
expectType<
  Equal<
    State,
    | { readonly _tag: "Collecting"; readonly error?: string | undefined }
    | { readonly _tag: "Submitting"; readonly op: string }
    | { readonly _tag: "Challenge"; readonly id: string; readonly error?: string | undefined }
    | { readonly _tag: "Verifying"; readonly id: string; readonly op: string }
    | { readonly _tag: "SignedIn" }
  >
>();
expectType<Equal<typeof signIn.$state, Computed<State>>>();
type Spec = typeof spec extends MachineSpec<infer S> ? S : never;
expectType<Equal<typeof signIn.$last, Computed<Last<Spec> | undefined>>>();

// The initial state is one of the spec's.
// @ts-expect-error: no such state
SignIn.make(realm, { _tag: "Idle" });
// @ts-expect-error: a missing field
SignIn.make(realm, { _tag: "Submitting" });

// An event is one of the spec's, with its fields.
signIn.send({ _tag: "Submit", op: "1", email: "a@b.c", password: "x" });
// @ts-expect-error: no such event
signIn.send({ _tag: "Logout" });
// @ts-expect-error: a missing field
signIn.send({ _tag: "Submit", op: "1" });
// @ts-expect-error: a field of the wrong type
signIn.send({ _tag: "Restart", extra: 1 });

// send returns nothing to branch on; $last says what happened.
expectType<Equal<ReturnType<typeof signIn.send>, undefined>>();

// `new` is refused; make builds.
// @ts-expect-error: the constructor takes a token no caller has
new SignIn({});

// transition is pure and typed.
const step = SignIn.transition({ _tag: "Collecting" }, { _tag: "Restart" });
if (step.kind === "to") {
  expectType<Equal<typeof step.state, State>>();
} else if (step.kind === "ignore") {
  expectType<Equal<typeof step.reason, "stale" | "late" | "settled">>();
} else {
  expectType<Equal<typeof step.reason, "busy" | "inactive">>();
}

// A runner takes the spec's commands.
Machine.attach(signIn, (command) => {
  if (command._tag === "SendPassword") {
    expectType<Equal<typeof command.password, string>>();
  } else {
    expectType<Equal<typeof command._tag, "SendCode" | "Release">>();
  }
});
export const scoped = Machine.attachScoped(signIn, {
  run: (command) => Effect.log(command._tag),
  // The crash event is one of the spec's events, checked like a send.
  onCrash: (command) =>
    command._tag === "SendPassword"
      ? { _tag: "Failed", op: command.op, error: "crashed" }
      : undefined,
});
// @ts-expect-error onCrash is required
export const noCrash = Machine.attachScoped(signIn, { run: () => Effect.void });
export const outside = Machine.attachScoped(signIn, {
  run: () => Effect.void,
  // @ts-expect-error an event outside the spec
  onCrash: () => ({ _tag: "Unknown" }),
});

// The table: a cell for every state and event, nothing more.
const small = Machine.spec({
  states: { Off: {}, On: { level: Schema.Number } },
  events: { Toggle: {}, Set: { level: Schema.Number } },
  commands: { Beep: {} },
  reject: ["off"],
  ignore: ["same"],
});

Machine.definition(small, {
  Off: { Toggle: Machine.handle({ to: ["On"] }), Set: Machine.reject("off") },
  On: {
    Toggle: Machine.handle({ to: ["Off"] }),
    Set: Machine.handle({ to: ["On"], ignore: ["same"] }),
  },
});

Machine.definition(small, {
  // @ts-expect-error: a missing cell
  Off: { Toggle: Machine.handle({ to: ["On"] }) },
  On: { Toggle: Machine.handle({ to: ["Off"] }), Set: Machine.ignore("same") },
});

// @ts-expect-error: a missing state
Machine.definition(small, {
  Off: { Toggle: Machine.handle({ to: ["On"] }), Set: Machine.reject("off") },
});

Machine.definition(small, {
  Off: { Toggle: Machine.handle({ to: ["On"] }), Set: Machine.reject("off") },
  On: { Toggle: Machine.handle({ to: ["Off"] }), Set: Machine.ignore("same") },
  // @ts-expect-error: a state the spec does not declare
  Dim: {},
});

Machine.definition(small, {
  Off: {
    Toggle: Machine.handle({ to: ["On"] }),
    Set: Machine.reject("off"),
    // @ts-expect-error: an event the spec does not declare
    Kick: Machine.reject("off"),
  },
  On: { Toggle: Machine.handle({ to: ["Off"] }), Set: Machine.ignore("same") },
});

Machine.definition(small, {
  // @ts-expect-error: a reason the spec does not declare
  Off: { Toggle: Machine.handle({ to: ["On"] }), Set: Machine.reject("nope") },
  On: { Toggle: Machine.handle({ to: ["Off"] }), Set: Machine.ignore("same") },
});

Machine.definition(small, {
  // @ts-expect-error: a reject reason used as an ignore reason
  Off: { Toggle: Machine.handle({ to: ["On"] }), Set: Machine.ignore("off") },
  On: { Toggle: Machine.handle({ to: ["Off"] }), Set: Machine.ignore("same") },
});

Machine.definition(small, {
  // @ts-expect-error: a to that names no state
  Off: { Toggle: Machine.handle({ to: ["Dim"] }), Set: Machine.reject("off") },
  On: { Toggle: Machine.handle({ to: ["Off"] }), Set: Machine.ignore("same") },
});

Machine.definition(small, {
  // @ts-expect-error: a command the spec does not declare
  Off: { Toggle: Machine.handle({ to: ["On"], commands: ["Ring"] }), Set: Machine.reject("off") },
  On: { Toggle: Machine.handle({ to: ["Off"] }), Set: Machine.ignore("same") },
});

const smallDefinition = Machine.definition(small, {
  Off: { Toggle: Machine.handle({ to: ["On"], commands: ["Beep"] }), Set: Machine.reject("off") },
  On: {
    Toggle: Machine.handle({ to: ["Off"] }),
    Set: Machine.handle({ to: ["On"], ignore: ["same"] }),
  },
});

// The behavior: exactly the handle cells, each handler narrowed.
Machine(smallDefinition, {
  Off: {
    Toggle: (state, _event, kit) => {
      expectType<Equal<typeof state, { readonly _tag: "Off" }>>();
      return kit.to({ _tag: "On", level: 1 }, { _tag: "Beep" });
    },
  },
  On: {
    Toggle: (_state, _event, kit) => kit.to({ _tag: "Off" }),
    Set: (state, event, kit) => {
      expectType<Equal<typeof event, { readonly _tag: "Set"; readonly level: number }>>();
      return state.level === event.level
        ? kit.ignore("same")
        : kit.to({ _tag: "On", level: event.level });
    },
  },
});

Machine(smallDefinition, {
  Off: { Toggle: (_state, _event, kit) => kit.to({ _tag: "On", level: 1 }) },
  // @ts-expect-error: a missing handler
  On: { Toggle: (_state, _event, kit) => kit.to({ _tag: "Off" }) },
});

Machine(smallDefinition, {
  Off: {
    Toggle: (_state, _event, kit) => kit.to({ _tag: "On", level: 1 }),
    // @ts-expect-error: a handler for a reject cell
    Set: (_state: never, _event: never, kit: never) => kit,
  },
  On: {
    Toggle: (_state, _event, kit) => kit.to({ _tag: "Off" }),
    Set: (_state, _event, kit) => kit.ignore("same"),
  },
});

Machine(smallDefinition, {
  Off: { Toggle: (_state, _event, kit) => kit.to({ _tag: "On", level: 1 }) },
  On: {
    // @ts-expect-error: a move to a state the cell's to does not list
    Toggle: (_state, _event, kit) => kit.to({ _tag: "On", level: 2 }),
    Set: (_state, _event, kit) => kit.ignore("same"),
  },
});

Machine(smallDefinition, {
  Off: { Toggle: (_state, _event, kit) => kit.to({ _tag: "On", level: 1 }) },
  On: {
    Toggle: (_state, _event, kit) => kit.to({ _tag: "Off" }),
    // @ts-expect-error: a reason the cell does not list
    Set: (_state, _event, kit) => kit.reject("off"),
  },
});

Machine(smallDefinition, {
  Off: { Toggle: (_state, _event, kit) => kit.to({ _tag: "On", level: 1 }) },
  On: {
    // @ts-expect-error: a command the cell does not list
    Toggle: (_state, _event, kit) => kit.to({ _tag: "Off" }, { _tag: "Beep" }),
    Set: (_state, _event, kit) => kit.ignore("same"),
  },
});

Machine(smallDefinition, {
  Off: {
    // @ts-expect-error: an outcome not built by the kit
    Toggle: () => ({ kind: "to", state: { _tag: "Off" }, commands: [] }),
  },
  On: {
    Toggle: (_state, _event, kit) => kit.to({ _tag: "Off" }),
    Set: (_state, _event, kit) => kit.ignore("same"),
  },
});

void definition;

// An ignore carries only the commands its cell lists in ignoreCommands.
const skipping = Machine.spec({
  states: { A: {} },
  events: { Go: {} },
  commands: { Ping: {}, Pong: {} },
  ignore: ["skip"],
});
const skippingTable = Machine.definition(skipping, {
  A: { Go: Machine.handle({ ignore: ["skip"], ignoreCommands: ["Ping"] }) },
});
export class Skipping extends Machine(skippingTable, {
  A: {
    Go: (_state, _event, kit) =>
      // @ts-expect-error: Pong is not in the cell's ignoreCommands
      kit.ignore("skip", { _tag: "Pong" }) ?? kit.ignore("skip", { _tag: "Ping" }),
  },
}) {}
const skipStep = Skipping.transition({ _tag: "A" }, { _tag: "Go" });
if (skipStep.kind === "ignore") {
  expectType<Equal<(typeof skipStep.commands)[number]["_tag"], "Ping" | "Pong">>();
}

// The spec's schemas name their encoded side, field transformations included.
const counted = Machine.spec({
  states: { Counted: { count: Schema.NumberFromString } },
  events: { Bump: {} },
});
export const encodedCount: string = Schema.encodeSync(counted.State)({
  _tag: "Counted",
  count: 1,
}).count;
// @ts-expect-error: the encoded count is a string, not a number
export const encodedAsNumber: number = Schema.encodeSync(counted.State)({
  _tag: "Counted",
  count: 1,
}).count;

// An onCrash event with a key its schema does not declare: send would refuse it.
export const excessCrash = Machine.attachScoped(signIn, {
  run: () => Effect.void,
  // @ts-expect-error: extra is not a key of Restart
  onCrash: () => ({ _tag: "Restart", extra: 1 }),
});

// A handler returns what its kit built; an object written by hand does not compile.
const twoStates = Machine.spec({
  states: { A: {}, B: {} },
  events: { Go: {} },
  ignore: ["idle"],
});
const twoTable = Machine.definition(twoStates, {
  A: { Go: Machine.handle({ to: ["B"] }) },
  B: { Go: Machine.ignore("idle") },
});
export class HandBuilt extends Machine(twoTable, {
  A: {
    // @ts-expect-error: a hand-built outcome lacks the kit's brand
    Go: () => ({ kind: "to", state: { _tag: "B" }, commands: [] }),
  },
}) {}

// A table with no handle cell takes no handlers.
const quiet = Machine.spec({ states: { A: {} }, events: { Go: {} }, ignore: ["idle"] });
const quietTable = Machine.definition(quiet, { A: { Go: Machine.ignore("idle") } });
export class Quiet extends Machine(quietTable, {}) {}
export class QuietWithHandler extends Machine(quietTable, {
  // @ts-expect-error: Go is an ignore cell, so it takes no handler
  A: { Go: () => null },
}) {}

// A cell chosen by a condition may be a handle cell or not: no behavior compiles for it.
declare const handled: boolean;
const mixedTable = Machine.definition(twoStates, {
  A: { Go: handled ? Machine.handle({ to: ["B"] }) : Machine.ignore("idle") },
  B: { Go: Machine.ignore("idle") },
});
// @ts-expect-error: the mixed cell needs an entry, and no handler fits it
export class MixedWithout extends Machine(mixedTable, {}) {}
export class MixedWith extends Machine(mixedTable, {
  // @ts-expect-error: no handler is assignable to a cell that may be an ignore cell
  A: { Go: (_state, _event, kit) => kit.to({ _tag: "B" }) },
}) {}
