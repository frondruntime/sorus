import { describe, expect, test } from "bun:test";
import {
  Box,
  Computed,
  Realm,
  SorusUsageError,
  Source,
  Stage,
  type UpdateRecord,
  ValueRejectedError,
} from "@frondruntime/sorus";
import { held, testRealm } from "@frondruntime/sorus/testing";
import { Schema } from "effect";
import { Box as SchemaBox } from "../../sorus-effect/src/index.ts";
import { Machine } from "../src/index.ts";
import { coreOf } from "../src/machine.ts";
import { definition, opOf, SignIn, spec } from "./signin.ts";

type Command =
  ReturnType<typeof SignIn.transition> extends infer S
    ? S extends { readonly kind: "to"; readonly commands: ReadonlyArray<infer C> }
      ? C
      : never
    : never;

const codeOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof SorusUsageError ? error.code : `not a usage error: ${String(error)}`;
  }
  return undefined;
};

/** A realm that collects what goes to `onError`, so a test can assert on it. */
const realmWithErrors = () => {
  const errors: Array<unknown> = [];
  const realm = testRealm({ onError: (error) => errors.push(error) });
  return { realm, errors };
};

const usageCodes = (errors: ReadonlyArray<unknown>) =>
  errors.map((error) => (error instanceof SorusUsageError ? error.code : String(error)));

const submit = { _tag: "Submit", op: "op-1", email: "a@b.c", password: "x" } as const;

type Kit = { readonly to: (state: unknown) => unknown };

describe("a machine alone", () => {
  test("moves through the table and hands commands to the runner after the update lands", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const delivered: Array<{ readonly command: Command; readonly state: string }> = [];
    const detach = Machine.attach(signIn, (command) => {
      delivered.push({ command, state: signIn.peek()._tag });
    });
    signIn.send(submit);
    expect(signIn.peek()).toEqual({ _tag: "Submitting", op: "op-1" });
    expect(Source.peek(signIn.$last)).toEqual({
      kind: "to",
      event: "Submit",
      from: "Collecting",
      to: "Submitting",
    });
    expect(delivered).toEqual([
      {
        command: { _tag: "SendPassword", op: "op-1", email: "a@b.c", password: "x" },
        state: "Submitting",
      },
    ]);
    signIn.send({ _tag: "CodeRequired", op: "op-1", id: "c-1" });
    signIn.send({ _tag: "Verify", op: "op-2", code: "123" });
    expect(delivered.at(-1)?.command).toEqual({
      _tag: "SendCode",
      op: "op-2",
      id: "c-1",
      code: "123",
    });
    signIn.send({ _tag: "Accepted", op: "op-2" });
    expect(signIn.peek()).toEqual({ _tag: "SignedIn" });
    detach();
  });

  test("ignore and reject leave the state and say why in $last", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    signIn.send({ _tag: "Accepted", op: "op-1" });
    expect(Source.peek(signIn.$last)).toEqual({
      kind: "ignore",
      event: "Accepted",
      reason: "late",
    });
    signIn.send({ _tag: "Verify", op: "op-1", code: "1" });
    expect(Source.peek(signIn.$last)).toEqual({
      kind: "reject",
      event: "Verify",
      reason: "inactive",
    });
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
  });

  test("a handler's ignore keeps the state: a late reply to an earlier attempt", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Submitting", op: "op-2" });
    signIn.send({ _tag: "Accepted", op: "op-1" });
    expect(Source.peek(signIn.$last)).toEqual({
      kind: "ignore",
      event: "Accepted",
      reason: "stale",
    });
    expect(signIn.peek()).toEqual({ _tag: "Submitting", op: "op-2" });
  });

  test("an ignore may ask for commands: the state stays, $last says ignore, the runner gets them", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Submitting", op: "op-2" });
    const delivered: Array<unknown> = [];
    const detach = Machine.attach(signIn, (command) => delivered.push(command));
    signIn.send({ _tag: "Accepted", op: "op-1", session: "s-1" });
    expect(signIn.peek()).toEqual({ _tag: "Submitting", op: "op-2" });
    expect(Source.peek(signIn.$last)).toEqual({
      kind: "ignore",
      event: "Accepted",
      reason: "stale",
    });
    expect(delivered).toEqual([{ _tag: "Release", session: "s-1" }]);
    expect(
      SignIn.transition(
        { _tag: "Submitting", op: "op-2" },
        { _tag: "Accepted", op: "op-1", session: "s-1" },
      ),
    ).toEqual({ kind: "ignore", reason: "stale", commands: [{ _tag: "Release", session: "s-1" }] });
    detach();
  });

  test("an ignore with commands and no runner throws no-runner and changes nothing", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Submitting", op: "op-2" });
    expect(codeOf(() => signIn.send({ _tag: "Accepted", op: "op-1", session: "s-1" }))).toBe(
      "sorus-machine/no-runner",
    );
    expect(Source.peek(signIn.$last)).toBeUndefined();
    signIn.send({ _tag: "Accepted", op: "op-1" });
    expect(Source.peek(signIn.$last)).toEqual({
      kind: "ignore",
      event: "Accepted",
      reason: "stale",
    });
  });

  test("an ignore's command outside its cell's ignoreCommands is refused", () => {
    using realm = testRealm();
    const small = Machine.spec({
      states: { A: {} },
      events: { Go: {} },
      commands: { Ping: {}, Pong: {} },
      ignore: ["skip"],
    });
    const table = Machine.definition(small, {
      A: { Go: Machine.handle({ ignore: ["skip"], ignoreCommands: ["Ping"] }) },
    });
    class Odd extends Machine(table, {
      A: { Go: (_state, _event, kit) => kit.ignore("skip", { _tag: "Pong" } as never) },
    }) {}
    const odd = Odd.make(realm, { _tag: "A" });
    const detach = Machine.attach(odd, () => {});
    expect(codeOf(() => odd.send({ _tag: "Go" }))).toBe("sorus-machine/undeclared-outcome");
    detach();
  });

  test("$last is undefined before the first send, and $state is tracked", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Submitting", op: "op-1" });
    expect(Source.peek(signIn.$last)).toBeUndefined();
    const tags: Array<string> = [];
    const stop = Realm.autorun(realm, (read) => {
      tags.push(read(signIn.$state)._tag);
    });
    signIn.send({ _tag: "Accepted", op: "op-1" });
    signIn.send({ _tag: "Restart" });
    stop();
    expect(tags).toEqual(["Submitting", "SignedIn", "Collecting"]);
  });

  test("transition is pure and matches send", () => {
    expect(SignIn.transition({ _tag: "Collecting" }, submit)).toEqual({
      kind: "to",
      state: { _tag: "Submitting", op: "op-1" },
      commands: [{ _tag: "SendPassword", op: "op-1", email: "a@b.c", password: "x" }],
    });
    expect(SignIn.transition({ _tag: "SignedIn" }, submit)).toEqual({
      kind: "reject",
      reason: "inactive",
    });
    expect(SignIn.transition({ _tag: "Collecting" }, { _tag: "Restart" })).toEqual({
      kind: "ignore",
      reason: "settled",
      commands: [],
    });
  });

  test("new is refused, and make names the machine for tools", () => {
    using realm = testRealm();
    expect(codeOf(() => new SignIn(undefined as never))).toBe("sorus-machine/make");
    const signIn = SignIn.make(realm, { _tag: "Collecting" }, { name: "signIn" });
    expect(Source.inspect(signIn.$state).name).toBe("signIn.state");
    expect(Source.inspect(signIn.$last).name).toBe("signIn.last");
    const names: Array<string | undefined> = [];
    const stop = Realm.onUpdate(realm, (record) => names.push(record.name));
    signIn.send({ _tag: "Restart" });
    stop();
    expect(names).toEqual(["signIn.send"]);
  });

  test("a subclass keeps its methods and make returns it", () => {
    using realm = testRealm();
    class Named extends SignIn {
      restart(): void {
        this.send({ _tag: "Restart" });
      }
    }
    const signIn = Named.make(realm, { _tag: "SignedIn" });
    expect(signIn).toBeInstanceOf(Named);
    signIn.restart();
    expect(signIn.peek()._tag).toBe("Collecting");
  });
});

describe("the schema decides every value", () => {
  test("make, send, and transition refuse a value the spec does not accept, extra keys included", () => {
    using realm = testRealm();
    expect(codeOf(() => SignIn.make(realm, { _tag: "Nowhere" } as never))).toBe(
      "sorus-machine/state-rejected",
    );
    expect(codeOf(() => SignIn.make(realm, { _tag: "Submitting", op: 1 } as never))).toBe(
      "sorus-machine/state-rejected",
    );
    expect(codeOf(() => SignIn.make(realm, { _tag: "SignedIn", token: "t" } as never))).toBe(
      "sorus-machine/state-rejected",
    );
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    expect(codeOf(() => signIn.send({ ...submit, admin: true } as never))).toBe(
      "sorus-machine/event-rejected",
    );
    expect(codeOf(() => signIn.send({ _tag: "Explode" } as never))).toBe(
      "sorus-machine/event-rejected",
    );
    expect(
      codeOf(() => SignIn.transition({ _tag: "Collecting" }, { _tag: "Restart", x: 1 } as never)),
    ).toBe("sorus-machine/event-rejected");
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
    expect(Source.peek(signIn.$last)).toBeUndefined();
  });

  test("a handler's state, command, and outcome are checked against its cell", () => {
    using realm = testRealm();
    const small = Machine.spec({
      states: { Off: {}, On: { level: Schema.Number } },
      events: { Toggle: {}, Set: { level: Schema.Number } },
      commands: { Beep: { times: Schema.Number } },
      reject: ["off"],
      ignore: ["same"],
    });
    const smallDefinition = Machine.definition(small, {
      Off: {
        Toggle: Machine.handle({ to: { On: ["Beep"] } }),
        Set: Machine.reject("off"),
      },
      On: {
        Toggle: Machine.handle({ to: { Off: [] } }),
        Set: Machine.handle({ to: { On: [] }, ignore: ["same"] }),
      },
    });
    let mode = "ok";
    class Lamp extends Machine(smallDefinition, {
      Off: {
        Toggle: (_state, _event, kit) => {
          if (mode === "bad-state") {
            return kit.to({ _tag: "On", level: "high" } as never, { _tag: "Beep", times: 1 });
          }
          if (mode === "bad-command") {
            return kit.to({ _tag: "On", level: 1 }, {
              _tag: "Beep",
              times: 1,
              loud: true,
            } as never);
          }
          if (mode === "undeclared-to") {
            return kit.to({ _tag: "Off" } as never, { _tag: "Beep", times: 1 });
          }
          if (mode === "undeclared-reason") {
            return kit.ignore("same" as never);
          }
          if (mode === "not-an-outcome") {
            return { kind: "to" } as never;
          }
          return kit.to({ _tag: "On", level: 1 }, { _tag: "Beep", times: 1 });
        },
      },
      On: {
        Toggle: (_state, _event, kit) => kit.to({ _tag: "Off" }),
        Set: (state, event, kit) =>
          state.level === event.level
            ? kit.ignore("same")
            : kit.to({ _tag: "On", level: event.level }),
      },
    }) {}
    const lamp = Lamp.make(realm, { _tag: "Off" });
    const detach = Machine.attach(lamp, () => {});
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["bad-state", "sorus-machine/state-rejected"],
      ["bad-command", "sorus-machine/command-rejected"],
      ["undeclared-to", "sorus-machine/undeclared-outcome"],
      ["undeclared-reason", "sorus-machine/undeclared-outcome"],
      ["not-an-outcome", "sorus-machine/handler-result"],
    ];
    for (const [name, code] of cases) {
      mode = name;
      expect([name, codeOf(() => lamp.send({ _tag: "Toggle" }))]).toEqual([name, code]);
      expect(lamp.peek()).toEqual({ _tag: "Off" });
    }
    detach();
  });

  test("a stored value is the decoded one, frozen and without extra keys", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    signIn.send({ _tag: "Restart" });
    const state = signIn.peek();
    expect(Object.isFrozen(Source.peek(signIn.$last))).toBe(true);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.keys(state)).toEqual(["_tag"]);
  });
});

describe("a move asks for exactly the commands its state lists", () => {
  const exact = Machine.spec({
    states: { Idle: {}, Held: {}, Done: {} },
    events: { Hold: { mode: Schema.String } },
    commands: { Audit: {}, Release: { item: Schema.String } },
  });
  const exactDefinition = Machine.definition(exact, {
    Idle: {
      Hold: Machine.handle({ to: { Held: ["Audit", Machine.optional("Release")], Done: [] } }),
    },
    Held: { Hold: Machine.handle({ to: { Done: [] } }) },
    Done: { Hold: Machine.handle({ to: { Idle: [] } }) },
  });
  const audit = { _tag: "Audit" } as const;
  const release = (item: string) => ({ _tag: "Release", item }) as const;
  class Holder extends Machine(exactDefinition, {
    Idle: {
      Hold: (_state, event, kit) => {
        switch (event.mode) {
          case "missing":
            return kit.to({ _tag: "Held" } as never);
          case "out-of-order":
            return kit.to({ _tag: "Held" }, release("a") as never, audit as never);
          case "extra-to-done":
            return kit.to({ _tag: "Done" } as never, audit as never);
          case "tail":
            return kit.to({ _tag: "Held" }, audit, release("a"), release("b"));
          default:
            return kit.to({ _tag: "Held" }, audit);
        }
      },
    },
    Held: { Hold: (_state, _event, kit) => kit.to({ _tag: "Done" }) },
    Done: { Hold: (_state, _event, kit) => kit.to({ _tag: "Idle" }) },
  }) {}

  test("the listed commands come first, in order, then any number of optional ones", () => {
    using realm = testRealm();
    const holder = Holder.make(realm, { _tag: "Idle" });
    const sent: Array<string> = [];
    const detach = Machine.attach(holder, (command) =>
      sent.push(command._tag === "Release" ? `Release:${command.item}` : command._tag),
    );
    holder.send({ _tag: "Hold", mode: "tail" });
    expect(holder.peek()).toEqual({ _tag: "Held" });
    expect(sent).toEqual(["Audit", "Release:a", "Release:b"]);
    detach();
  });

  test("a missing, out-of-order, or unlisted command is refused and the state stays", () => {
    using realm = testRealm();
    const holder = Holder.make(realm, { _tag: "Idle" });
    using _attached = held(Machine.attach(holder, () => {}));
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["missing", "sorus-machine/missing-command"],
      ["out-of-order", "sorus-machine/missing-command"],
      ["extra-to-done", "sorus-machine/undeclared-outcome"],
    ];
    for (const [mode, code] of cases) {
      expect([mode, codeOf(() => holder.send({ _tag: "Hold", mode }))]).toEqual([mode, code]);
      expect(holder.peek()).toEqual({ _tag: "Idle" });
    }
    expect(() => holder.send({ _tag: "Hold", mode: "missing" })).toThrow(
      /moved to Held asking for \[\]; its cell's to\.Held requires \[Audit\] first, in that order/,
    );
  });
});

describe("what a handler returns is checked, not trusted", () => {
  const two = Machine.spec({
    states: { A: {}, B: {}, C: {} },
    events: { Go: {} },
    commands: { Ping: {}, Pong: {} },
  });
  const twoDefinition = Machine.definition(two, {
    A: { Go: Machine.handle({ to: { B: ["Ping"] } }) },
    B: { Go: Machine.handle({ to: { A: [] } }) },
    C: { Go: Machine.handle({ to: { A: [] } }) },
  });
  type Any = (...args: ReadonlyArray<unknown>) => unknown;
  const machineReturning = (outcome: (kit: { to: Any }) => unknown) =>
    Machine(twoDefinition, {
      A: { Go: (_state, _event, kit) => outcome(kit as never) as never },
      B: { Go: (_state, _event, kit) => kit.to({ _tag: "A" }) },
      C: { Go: (_state, _event, kit) => kit.to({ _tag: "A" }) },
    });

  test("an outcome written by hand throws handler-result, though its shape is right", () => {
    const HandBuilt = machineReturning(() => ({ kind: "to", state: { _tag: "B" }, commands: [] }));
    expect(codeOf(() => HandBuilt.transition({ _tag: "A" }, { _tag: "Go" }))).toBe(
      "sorus-machine/handler-result",
    );
  });

  test("a kit's outcome is frozen, so a handler cannot swap its commands after the check", () => {
    const Swapped = machineReturning((kit) => {
      const outcome = kit.to({ _tag: "B" }, { _tag: "Ping" }) as { commands: Array<unknown> };
      expect(Object.isFrozen(outcome)).toBe(true);
      expect(Object.isFrozen(outcome.commands)).toBe(true);
      return outcome;
    });
    const step = Swapped.transition({ _tag: "A" }, { _tag: "Go" });
    expect(step).toMatchObject({ kind: "to", commands: [{ _tag: "Ping" }] });
  });

  test("a tag that answers one value to the check and another to the decoder is refused", () => {
    const shifty = (first: string, then: string) => {
      let reads = 0;
      return {
        get _tag() {
          reads++;
          return reads === 1 ? first : then;
        },
      };
    };
    const ShiftyCommand = machineReturning((kit) => kit.to({ _tag: "B" }, shifty("Ping", "Pong")));
    expect(codeOf(() => ShiftyCommand.transition({ _tag: "A" }, { _tag: "Go" }))).toBe(
      "sorus-machine/undeclared-outcome",
    );
    const ShiftyState = machineReturning((kit) => kit.to(shifty("B", "C"), { _tag: "Ping" }));
    expect(codeOf(() => ShiftyState.transition({ _tag: "A" }, { _tag: "Go" }))).toBe(
      "sorus-machine/undeclared-outcome",
    );
  });

  test("a state waits only when the move into it asked for a command", () => {
    const loading = Machine.spec({
      states: { Idle: {}, Loading: {}, Done: {} },
      events: { Load: { cached: Schema.Boolean }, Reset: {}, Loaded: {} },
      commands: { Fetch: {} },
      reject: ["busy"],
    });
    class Loader extends Machine(
      Machine.definition(loading, {
        Idle: {
          Load: Machine.handle({ to: { Loading: ["Fetch"], Done: [] } }),
          Reset: Machine.reject("busy"),
          Loaded: Machine.reject("busy"),
        },
        Loading: {
          Load: Machine.reject("busy"),
          Reset: Machine.reject("busy"),
          Loaded: Machine.handle({ to: { Done: [] } }),
        },
        Done: {
          Load: Machine.reject("busy"),
          Reset: Machine.handle({ to: { Idle: [] } }),
          Loaded: Machine.reject("busy"),
        },
      }),
      {
        Idle: {
          Load: (_state, event, kit) =>
            event.cached
              ? kit.to({ _tag: "Done" })
              : kit.to({ _tag: "Loading" }, { _tag: "Fetch" }),
        },
        Loading: { Loaded: (_state, _event, kit) => kit.to({ _tag: "Done" }) },
        Done: { Reset: (_state, _event, kit) => kit.to({ _tag: "Idle" }) },
      },
    ) {}
    using realm = testRealm();
    const loader = Loader.make(realm, { _tag: "Idle" });
    const fetched: Array<string> = [];
    const detach = Machine.attach(loader, (command) => fetched.push(command._tag));
    const records: Array<UpdateRecord> = [];
    const stop = Realm.onUpdate(realm, (record) => records.push(record));
    loader.send({ _tag: "Load", cached: true });
    loader.send({ _tag: "Reset" });
    // Done was reached with no command, so history may write it back.
    Realm.update(realm, (_read, write) => write.revert(records[1] as UpdateRecord));
    expect(loader.peek()).toEqual({ _tag: "Done" });
    loader.send({ _tag: "Reset" });
    loader.send({ _tag: "Load", cached: false });
    loader.send({ _tag: "Loaded" });
    stop();
    // Loading was reached with Fetch, so it waits: history cannot write it back.
    expect(() =>
      Realm.update(realm, (_read, write) => write.revert(records.at(-1) as UpdateRecord)),
    ).toThrow(/waits for a command's reply/);
    expect(fetched).toEqual(["Fetch"]);
    detach();
  });

  test("a symbol-keyed field is frozen with the rest", () => {
    const key = Symbol.for("sorus-machine/test");
    const bag = Machine.spec({
      states: { Holding: { payload: Schema.Unknown } },
      events: { Touch: {} },
      ignore: ["untouched"],
    });
    class Bag extends Machine(
      Machine.definition(bag, { Holding: { Touch: Machine.ignore("untouched") } }),
      {},
    ) {}
    using realm = testRealm();
    const inner = { level: 1 };
    Bag.make(realm, { _tag: "Holding", payload: { [key]: inner } });
    expect(Object.isFrozen(inner)).toBe(true);
  });
});

describe("the table is checked when it is built", () => {
  test("spec, definition, and Machine refuse malformed input", () => {
    expect(codeOf(() => Machine.spec({ states: {}, events: { A: {} } } as never))).toBe(
      "sorus-machine/spec",
    );
    expect(
      codeOf(() =>
        Machine.spec({ states: { A: {} }, events: { B: {} }, reject: ["x", "x"] } as never),
      ),
    ).toBe("sorus-machine/spec");
    const tiny = Machine.spec({ states: { A: {}, B: {} }, events: { Go: {} } });
    expect(
      codeOf(() =>
        Machine.definition(tiny, { A: { Go: Machine.handle({ to: { B: [] } }) } } as never),
      ),
    ).toBe("sorus-machine/table");
    expect(
      codeOf(() =>
        Machine.definition(tiny, {
          A: { Go: Machine.handle({ to: { C: [] } } as never) },
          B: { Go: Machine.handle({ to: { A: [] } }) },
        } as never),
      ),
    ).toBe("sorus-machine/table");
    expect(
      codeOf(() =>
        Machine.definition(tiny, {
          A: { Go: Machine.ignore("nope" as never) },
          B: { Go: Machine.handle({ to: { A: [] } }) },
        }),
      ),
    ).toBe("sorus-machine/table");
    const withCommands = Machine.spec({
      states: { A: {} },
      events: { Go: {} },
      commands: { Ping: {} },
      ignore: ["skip"],
    });
    const cells: ReadonlyArray<readonly [string, unknown]> = [
      [
        "a commands field",
        {
          kind: "handle",
          to: { A: [] },
          ignore: [],
          reject: [],
          commands: ["Ping"],
          ignoreCommands: [],
        },
      ],
      ["a to array", { kind: "handle", to: ["A"], ignore: [], reject: [], ignoreCommands: [] }],
      [
        "a to of no states",
        { kind: "handle", to: {}, ignore: ["skip"], reject: [], ignoreCommands: [] },
      ],
      [
        "an undeclared command",
        { kind: "handle", to: { A: ["Pong"] }, ignore: [], reject: [], ignoreCommands: [] },
      ],
      [
        "a list that is not an array",
        { kind: "handle", to: { A: "Ping" }, ignore: [], reject: [], ignoreCommands: [] },
      ],
      [
        "a command listed twice",
        {
          kind: "handle",
          to: { A: ["Ping", Machine.optional("Ping")] },
          ignore: [],
          reject: [],
          ignoreCommands: [],
        },
      ],
      [
        "an undeclared ignoreCommands entry",
        { kind: "handle", to: { A: [] }, ignore: ["skip"], reject: [], ignoreCommands: ["Pong"] },
      ],
    ];
    for (const [name, cell] of cells) {
      expect([
        name,
        codeOf(() => Machine.definition(withCommands, { A: { Go: cell } } as never)),
      ]).toEqual([name, "sorus-machine/table"]);
    }
    expect(() =>
      Machine.definition(withCommands, {
        A: { Go: Machine.handle({ to: { A: [] }, commands: ["Ping"] } as never) },
      } as never),
    ).toThrow(
      /to names each state's commands, as in \{ to: \{ Submitting: \["SendPassword"\] \} \}/,
    );
    // Machine.handle refuses the old field at its own call, not later in the definition.
    expect(() => Machine.handle({ to: { A: [] }, commands: ["Ping"] } as never)).toThrow(
      /Machine\.handle takes no commands: to names each state's commands/,
    );
    // A hidden `commands` field is still the old field.
    const hidden = Object.defineProperty(
      { kind: "handle", to: { A: [] }, ignore: [], reject: [], ignoreCommands: [] },
      "commands",
      { value: ["Ping"], enumerable: false },
    );
    expect(() => Machine.definition(withCommands, { A: { Go: hidden } } as never)).toThrow(
      /takes no commands/,
    );
    // An optional entry is a plain object, so it is read once like the rest of the cell.
    let entryReads = 0;
    const shiftyEntry = Object.create(
      { marker: true },
      {
        kind: { value: "optional", enumerable: true },
        command: {
          enumerable: true,
          get: () => (++entryReads === 1 ? "Ping" : "Pong"),
        },
      },
    );
    expect(() =>
      Machine.definition(withCommands, {
        A: {
          Go: {
            kind: "handle",
            to: { A: [shiftyEntry] },
            ignore: [],
            reject: [],
            ignoreCommands: [],
          },
        },
      } as never),
    ).toThrow(/as an array of commands, each a string or Machine\.optional/);
    // A cell is read once: a getter that answers differently on each read cannot pass the
    // check with one value and leave another in the copy or in waiting.
    let reads = 0;
    const shifty = {
      kind: "handle",
      get to() {
        reads += 1;
        return reads === 1 ? { A: [] } : { A: ["Ping", "Pong"] };
      },
      ignore: [],
      reject: [],
      ignoreCommands: [],
    };
    const steady = Machine.definition(withCommands, { A: { Go: shifty } } as never);
    expect(reads).toBe(1);
    expect((steady.table as never as { A: { Go: unknown } }).A.Go).toEqual(
      Machine.handle({ to: { A: [] } }),
    );
    expect(steady.waiting).toEqual([]);
    let listReads = 0;
    const shiftyList = {
      kind: "handle",
      to: {
        get A() {
          listReads += 1;
          return listReads === 1 ? ["Ping"] : [];
        },
      },
      ignore: [],
      reject: [],
      ignoreCommands: [],
    };
    const listed = Machine.definition(withCommands, { A: { Go: shiftyList } } as never);
    expect(listReads).toBe(1);
    expect((listed.table as never as { A: { Go: unknown } }).A.Go).toEqual(
      Machine.handle({ to: { A: ["Ping"] } }),
    );
    expect(listed.waiting).toEqual(["A"]);
    const tinyDefinition = Machine.definition(tiny, {
      A: { Go: Machine.handle({ to: { B: [] } }) },
      B: { Go: Machine.handle({ to: { A: [] } }) },
    });
    expect(
      codeOf(() =>
        Machine(tinyDefinition, {
          A: { Go: (_state: unknown, _event: unknown, kit: Kit) => kit.to({ _tag: "B" }) },
        } as never),
      ),
    ).toBe("sorus-machine/behavior");
    expect(
      codeOf(() =>
        Machine(tinyDefinition, {
          A: { Go: (_state: unknown, _event: unknown, kit: Kit) => kit.to({ _tag: "B" }) },
          B: {
            Go: (_state: unknown, _event: unknown, kit: Kit) => kit.to({ _tag: "A" }),
            Stop: () => undefined,
          },
        } as never),
      ),
    ).toBe("sorus-machine/behavior");
    expect(codeOf(() => Machine({ ...tinyDefinition } as never, {} as never))).toBe(
      "sorus-machine/behavior",
    );
  });

  test("waiting lists the states some cell's to lists commands for", () => {
    expect([...definition.waiting].sort()).toEqual(["Submitting", "Verifying"]);
    expect(spec).toBeDefined();
    const narrow = Machine.spec({
      states: { Idle: {}, Busy: {}, Held: {} },
      events: { Go: {}, Stop: {} },
      commands: { Work: {} },
    });
    const narrowDefinition = Machine.definition(narrow, {
      Idle: {
        Go: Machine.handle({ to: { Busy: ["Work"], Held: [] } }),
        Stop: Machine.handle({ to: { Held: [Machine.optional("Work")] } }),
      },
      Busy: {
        Go: Machine.handle({ to: { Idle: [] } }),
        Stop: Machine.handle({ to: { Idle: [] } }),
      },
      Held: {
        Go: Machine.handle({ to: { Idle: [] } }),
        Stop: Machine.handle({ to: { Idle: [] } }),
      },
    });
    // Held is reached with no command from Go, but Stop may ask for Work, so Held waits.
    expect([...narrowDefinition.waiting].sort()).toEqual(["Busy", "Held"]);
  });
});

describe("history writes", () => {
  const captureRecords = (realm: Realm) => {
    const records: Array<UpdateRecord> = [];
    const stop = Realm.onUpdate(realm, (record) => records.push(record));
    return { records, stop };
  };

  test("only send writes the machine's box", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const { records, stop } = captureRecords(realm);
    signIn.send({ _tag: "Verify", op: "o", code: "1" });
    stop();
    const box = (records[0] as UpdateRecord).boxes[0]?.box as Box<unknown>;
    let thrown: unknown;
    try {
      Realm.update(realm, (_read, write) => {
        write(box, { state: { _tag: "SignedIn" }, outbox: [], last: undefined });
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ValueRejectedError);
    expect(((thrown as ValueRejectedError).cause as SorusUsageError).code).toBe(
      "sorus-machine/history-write",
    );
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
  });

  test("revert and replay land a settled state, and deliver nothing again", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Challenge", id: "c-1", error: "expired" });
    const delivered: Array<Command> = [];
    const detach = Machine.attach(signIn, (command) => delivered.push(command));
    const { records, stop } = captureRecords(realm);
    signIn.send({ _tag: "Restart" });
    stop();
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
    Realm.update(realm, (_read, write) => write.revert(records[0] as UpdateRecord));
    expect(signIn.peek()).toEqual({ _tag: "Challenge", id: "c-1", error: "expired" });
    expect(Source.peek(signIn.$last)).toBeUndefined();
    Realm.update(realm, (_read, write) => write.replay(records[0] as UpdateRecord));
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
    expect(delivered).toEqual([]);
    detach();
  });

  test("history cannot write back a state that waits for a reply", () => {
    const { realm, errors } = realmWithErrors();
    using _realm = realm;
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const delivered: Array<Command> = [];
    const detach = Machine.attach(signIn, (command) => delivered.push(command));
    const { records, stop } = captureRecords(realm);
    signIn.send(submit);
    signIn.send({ _tag: "Failed", op: "op-1", error: "wrong" });
    stop();
    expect(() =>
      Realm.update(realm, (_read, write) => write.revert(records[1] as UpdateRecord)),
    ).toThrow(/waits for a command's reply/);
    expect(signIn.peek()).toEqual({ _tag: "Collecting", error: "wrong" });
    // Each write is checked, so history cannot pass through a waiting state
    // even when the update would end in a settled one: the request went out.
    expect(() =>
      Realm.update(realm, (_read, write) => {
        write.revert(records[1] as UpdateRecord);
        write.revert(records[0] as UpdateRecord);
      }),
    ).toThrow(/waits for a command's reply/);
    expect(signIn.peek()).toEqual({ _tag: "Collecting", error: "wrong" });
    expect(delivered.length).toBe(1);
    expect(errors).toEqual([]);
    detach();
  });

  test("a send inside a stage recipe throws", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const stage = Stage.make(realm);
    expect(codeOf(() => Stage.update(stage, () => signIn.send({ _tag: "Restart" })))).toBe(
      "sorus-machine/send-in-stage",
    );
    Stage.drop(stage);
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
  });

  test("a stage cannot write the box, visible or not, so the machine never shows a state send does not act on", () => {
    for (const visible of [false, true]) {
      using realm = testRealm();
      const signIn = SignIn.make(realm, { _tag: "Challenge", id: "c-1" });
      const { records, stop } = captureRecords(realm);
      signIn.send({ _tag: "Restart" });
      stop();
      const stage = Stage.make(realm, { visible });
      let thrown: unknown;
      try {
        Stage.update(stage, (_read, write) => write.revert(records[0] as UpdateRecord));
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ValueRejectedError);
      expect(((thrown as ValueRejectedError).cause as SorusUsageError).code).toBe(
        "sorus-machine/history-write",
      );
      expect(signIn.peek()).toEqual({ _tag: "Collecting" });
      Stage.drop(stage);
    }
  });

  test("history cannot write back a value of an update that rolled back", () => {
    const { realm } = realmWithErrors();
    using _realm = realm;
    // An update whose send asked for an ignore's command, then threw: its record is captured inside it.
    const skipping = Machine.spec({
      states: { A: {} },
      events: { Go: {} },
      commands: { Ping: {} },
      ignore: ["skip"],
    });
    class Skipper extends Machine(
      Machine.definition(skipping, {
        A: { Go: Machine.handle({ ignore: ["skip"], ignoreCommands: ["Ping"] }) },
      }),
      { A: { Go: (_state, _event, kit) => kit.ignore("skip", { _tag: "Ping" }) } },
    ) {}
    const skipper = Skipper.make(realm, { _tag: "A" });
    const pings: Array<string> = [];
    const detachSkipper = Machine.attach(skipper, (command) => pings.push(command._tag));
    const box = coreOf(skipper, "test").box as Box<unknown>;
    let provisional: unknown;
    expect(() =>
      Realm.update(realm, (read) => {
        skipper.send({ _tag: "Go" });
        provisional = read(box);
        throw new Error("roll back");
      }),
    ).toThrow("roll back");
    expect(pings).toEqual([]);
    let thrown: unknown;
    try {
      Realm.update(realm, (_read, write) => write(box, provisional));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ValueRejectedError);
    expect(String((thrown as ValueRejectedError).message)).toMatch(/rolled back/);
    expect(pings).toEqual([]);
    detachSkipper();
  });

  test("a send beside an open stage lands at once and stays when the stage is dropped", () => {
    for (const visible of [false, true]) {
      using realm = testRealm();
      const signIn = SignIn.make(realm, { _tag: "Collecting" });
      const count = Box.make(realm, 0);
      const delivered: Array<string> = [];
      const detach = Machine.attach(signIn, (command) => {
        delivered.push(command._tag);
      });
      const stage = Stage.make(realm, { visible });
      Stage.update(stage, (read, write) => write(count, read(count) + 1));
      signIn.send(submit);
      expect(signIn.peek()).toEqual({ _tag: "Submitting", op: "op-1" });
      expect(delivered).toEqual(["SendPassword"]);
      Stage.drop(stage);
      expect(Source.peek(count)).toBe(0);
      expect(signIn.peek()).toEqual({ _tag: "Submitting", op: "op-1" });
      expect(delivered).toEqual(["SendPassword"]);
      detach();
    }
  });

  test("snapshot and restore refuse a machine, naming the limit", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    expect(codeOf(() => Realm.update(realm, (read) => void read.snapshot({ signIn })))).toBe(
      "sorus/snapshot-not-state",
    );
  });
});

describe("against the rest of Sorus", () => {
  test("a send joins an outer update: commands wait for it to land, and its throw rolls both back", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const note = Box.make(realm, "");
    const delivered: Array<{ readonly command: string; readonly note: string }> = [];
    const detach = Machine.attach(signIn, (command) => {
      delivered.push({ command: command._tag, note: Source.peek(note) });
    });
    Realm.update(realm, (_read, write) => {
      signIn.send(submit);
      expect(delivered).toEqual([]);
      write(note, "sent");
    });
    expect(delivered).toEqual([{ command: "SendPassword", note: "sent" }]);
    signIn.send({ _tag: "Restart" });
    expect(() =>
      Realm.update(realm, () => {
        signIn.send({ ...submit, op: "op-2" });
        throw new Error("abort");
      }),
    ).toThrow("abort");
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
    expect(delivered.length).toBe(1);
    signIn.send({ ...submit, op: "op-3" });
    expect(delivered.map((entry) => entry.command)).toEqual(["SendPassword", "SendPassword"]);
    detach();
  });

  test("a send inside a handler's update throws send-in-send; a runner may send", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const detach = Machine.attach(signIn, (command) => {
      if (command._tag === "SendPassword") {
        signIn.send({ _tag: "Accepted", op: opOf(command) });
      }
    });
    signIn.send(submit);
    expect(signIn.peek()).toEqual({ _tag: "SignedIn" });
    detach();
    const tiny = Machine.spec({ states: { A: {} }, events: { Go: {} } });
    const tinyDefinition = Machine.definition(tiny, {
      A: { Go: Machine.handle({ to: { A: [] } }) },
    });
    let self: { send(event: { _tag: "Go" }): undefined } | undefined;
    class Loop extends Machine(tinyDefinition, {
      A: {
        Go: (_state, _event, kit) => {
          self?.send({ _tag: "Go" });
          return kit.to({ _tag: "A" });
        },
      },
    }) {}
    const loop = Loop.make(realm, { _tag: "A" });
    self = loop;
    expect(codeOf(() => loop.send({ _tag: "Go" }))).toBe("sorus-machine/send-in-send");
  });

  test("a send while any handler runs throws send-in-send: another machine's, or transition's", () => {
    using realm = testRealm();
    const tiny = Machine.spec({ states: { A: {}, B: {} }, events: { Go: {} } });
    const tinyDefinition = Machine.definition(tiny, {
      A: { Go: Machine.handle({ to: { B: [] } }) },
      B: { Go: Machine.handle({ to: { A: [] } }) },
    });
    let other: { send(event: { _tag: "Go" }): undefined } | undefined;
    class Outer extends Machine(tinyDefinition, {
      A: {
        Go: (_state, _event, kit) => {
          other?.send({ _tag: "Go" });
          return kit.to({ _tag: "B" });
        },
      },
      B: { Go: (_state, _event, kit) => kit.to({ _tag: "A" }) },
    }) {}
    const outer = Outer.make(realm, { _tag: "A" });
    const inner = Outer.make(realm, { _tag: "A" });
    other = inner;
    expect(codeOf(() => outer.send({ _tag: "Go" }))).toBe("sorus-machine/send-in-send");
    expect(outer.peek()).toEqual({ _tag: "A" });
    expect(inner.peek()).toEqual({ _tag: "A" });
    other = outer;
    expect(codeOf(() => Outer.transition({ _tag: "A" }, { _tag: "Go" }))).toBe(
      "sorus-machine/send-in-send",
    );
    expect(outer.peek()).toEqual({ _tag: "A" });
  });

  test("derivations and watches see each landed state once", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const busy = Computed.make(realm, (read) => {
      const tag = read(signIn.$state)._tag;
      return tag === "Submitting" || tag === "Verifying";
    });
    const seen: Array<boolean> = [];
    const stop = Realm.watch(
      realm,
      (read) => read(busy),
      (value) => {
        seen.push(value);
      },
    );
    const detach = Machine.attach(signIn, () => {});
    signIn.send(submit);
    signIn.send({ _tag: "Accepted", op: "op-1" });
    stop();
    detach();
    expect(seen).toEqual([true, false]);
  });

  test("a schema box and a machine in one update", () => {
    using realm = testRealm();
    const email = SchemaBox.schema(realm, Schema.String, "");
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const detach = Machine.attach(signIn, () => {});
    Realm.update(realm, (read, write) => {
      write(email, "a@b.c");
      signIn.send({ ...submit, email: read(email) });
    });
    expect(signIn.peek()).toEqual({ _tag: "Submitting", op: "op-1" });
    detach();
  });

  test("two realms keep two machines apart", () => {
    using first = testRealm();
    using second = testRealm();
    const a = SignIn.make(first, { _tag: "Collecting" });
    const b = SignIn.make(second, { _tag: "SignedIn" });
    a.send({ _tag: "Restart" });
    b.send({ _tag: "Restart" });
    expect(a.peek()._tag).toBe("Collecting");
    expect(b.peek()._tag).toBe("Collecting");
    expect(() =>
      Realm.update(first, (read) => {
        read(b.$state);
      }),
    ).toThrow();
  });
});

describe("the runner", () => {
  test("attach inside an update or a stage throws attach-in-update and attaches nothing", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const delivered: Array<string> = [];
    const first = Machine.attach(signIn, () => undefined);
    // A pending command of an update that landed, left by a runner that detached.
    first();
    expect(
      codeOf(() =>
        Realm.update(realm, () => {
          Machine.attach(signIn, (command) => delivered.push(command._tag));
        }),
      ),
    ).toBe("sorus-machine/attach-in-update");
    const stage = Stage.make(realm);
    expect(
      codeOf(() =>
        Stage.update(stage, () => {
          Machine.attach(signIn, (command) => delivered.push(command._tag));
        }),
      ),
    ).toBe("sorus-machine/attach-in-update");
    Stage.drop(stage);
    expect(delivered).toEqual([]);
    const detach = Machine.attach(signIn, (command) => delivered.push(command._tag));
    signIn.send(submit);
    expect(delivered).toEqual(["SendPassword"]);
    detach();
  });

  test("a pending command survives an update that reads it and rolls back", () => {
    const { realm } = realmWithErrors();
    using _realm = realm;
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const first = Machine.attach(signIn, () => first());
    Realm.update(realm, () => {
      signIn.send(submit);
      signIn.send({ _tag: "Restart" });
      signIn.send({ ...submit, op: "op-2" });
    });
    // An update that sends, then throws: the kept command must still be pending after it.
    expect(() =>
      Realm.update(realm, () => {
        signIn.send({ _tag: "Restart" });
        throw new Error("roll back");
      }),
    ).toThrow("roll back");
    const late: Array<string> = [];
    const second = Machine.attach(signIn, (command) => late.push(opOf(command)));
    expect(late).toEqual(["op-2"]);
    second();
  });

  test("a send with commands and no runner throws and changes nothing", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    expect(codeOf(() => signIn.send(submit))).toBe("sorus-machine/no-runner");
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
    expect(Machine.attached(signIn)).toBe(false);
  });

  test("attaching twice throws; detach is idempotent and frees the slot", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const detach = Machine.attach(signIn, () => {});
    expect(Machine.attached(signIn)).toBe(true);
    expect(codeOf(() => Machine.attach(signIn, () => {}))).toBe("sorus-machine/runner-attached");
    detach();
    detach();
    expect(Machine.attached(signIn)).toBe(false);
    Machine.attach(signIn, () => {})();
    expect(codeOf(() => Machine.attach({} as never, () => {}))).toBe("sorus-machine/not-a-machine");
  });

  test("a runner's throw goes to onError and the next command still runs", () => {
    const { realm, errors } = realmWithErrors();
    using _realm = realm;
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const delivered: Array<string> = [];
    const detach = Machine.attach(signIn, (command) => {
      delivered.push(opOf(command));
      if (opOf(command) === "op-1") {
        throw new Error("network");
      }
    });
    signIn.send(submit);
    signIn.send({ _tag: "Restart" });
    signIn.send({ ...submit, op: "op-2" });
    expect(delivered).toEqual(["op-1", "op-2"]);
    expect(errors.map(String)).toEqual(["Error: network"]);
    detach();
  });

  test("commands of sends in one update arrive in order, once", () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const delivered: Array<string> = [];
    const detach = Machine.attach(signIn, (command) => delivered.push(opOf(command)));
    Realm.update(realm, () => {
      signIn.send(submit);
      signIn.send({ _tag: "Restart" });
      signIn.send({ ...submit, op: "op-2" });
    });
    expect(delivered).toEqual(["op-1", "op-2"]);
    detach();
  });

  test("detaching during delivery keeps the rest for the next runner, in order", () => {
    const { realm, errors } = realmWithErrors();
    using _realm = realm;
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const delivered: Array<string> = [];
    const detach = Machine.attach(signIn, (command) => {
      delivered.push(opOf(command));
      detach();
    });
    Realm.update(realm, () => {
      signIn.send(submit);
      signIn.send({ _tag: "Restart" });
      signIn.send({ ...submit, op: "op-2" });
      signIn.send({ _tag: "Restart" });
      signIn.send({ ...submit, op: "op-3" });
    });
    expect(delivered).toEqual(["op-1"]);
    expect(usageCodes(errors)).toEqual([]);
    // A send with no runner and no commands keeps them; the next runner gets them at attach, once.
    signIn.send({ _tag: "Restart" });
    const late: Array<string> = [];
    const second = Machine.attach(signIn, (command) => late.push(opOf(command)));
    expect(late).toEqual(["op-2", "op-3"]);
    signIn.send({ _tag: "Restart" });
    expect(late).toEqual(["op-2", "op-3"]);
    second();
  });

  test("a command of an update that rolled back is never delivered", () => {
    const { realm } = realmWithErrors();
    using _realm = realm;
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const delivered: Array<string> = [];
    const detach = Machine.attach(signIn, (command) => delivered.push(opOf(command)));
    expect(() =>
      Realm.update(realm, () => {
        signIn.send(submit);
        throw new Error("abandoned");
      }),
    ).toThrow("abandoned");
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
    signIn.send({ ...submit, op: "op-2" });
    expect(delivered).toEqual(["op-2"]);
    detach();
  });

  test("a command an earlier listener reverted before delivery is not delivered", () => {
    const { realm } = realmWithErrors();
    using _realm = realm;
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const stop = Realm.onUpdate(realm, (record) => {
      stop();
      Realm.update(realm, (_read, write) => write.revert(record));
    });
    const delivered: Array<string> = [];
    const detach = Machine.attach(signIn, (command) => delivered.push(opOf(command)));
    signIn.send(submit);
    expect(signIn.peek()).toEqual({ _tag: "Collecting" });
    expect(delivered).toEqual([]);
    expect(coreOf(signIn, "test").pending.size).toBe(0);
    detach();
  });

  test("a value frozen at the top but not below is frozen to the bottom", () => {
    const bag = Machine.spec({
      states: { Holding: { payload: Schema.Unknown } },
      events: { Touch: {} },
      ignore: ["untouched"],
    });
    class Bag extends Machine(
      Machine.definition(bag, { Holding: { Touch: Machine.ignore("untouched") } }),
      {},
    ) {}
    const realm = Realm.make();
    using _realm = realm;
    const inner = { level: 1 };
    const bagged = Bag.make(realm, { _tag: "Holding", payload: Object.freeze({ inner }) });
    expect(Object.isFrozen(inner)).toBe(true);
    expect(bagged.peek()).toEqual({ _tag: "Holding", payload: { inner: { level: 1 } } });
  });

  test("a kept command survives later sends in other updates", () => {
    const { realm } = realmWithErrors();
    using _realm = realm;
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const detach = Machine.attach(signIn, () => detach());
    Realm.update(realm, () => {
      signIn.send(submit);
      signIn.send({ _tag: "Restart" });
      signIn.send({ ...submit, op: "op-2" });
    });
    signIn.send({ _tag: "Restart" });
    signIn.send({ _tag: "Restart" });
    const late: Array<string> = [];
    const second = Machine.attach(signIn, (command) => late.push(opOf(command)));
    expect(late).toEqual(["op-2"]);
    second();
  });

  test("the next send forgets the payload of an update that rolled back", () => {
    const { realm } = realmWithErrors();
    using _realm = realm;
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const detach = Machine.attach(signIn, () => undefined);
    expect(() =>
      Realm.update(realm, () => {
        signIn.send(submit);
        throw new Error("roll back");
      }),
    ).toThrow("roll back");
    expect(coreOf(signIn, "test").pending.size).toBe(1);
    signIn.send({ _tag: "Restart" });
    expect(coreOf(signIn, "test").pending.size).toBe(0);
    detach();
  });

  test("Realm.dispose discards the commands no runner took", () => {
    const realm = Realm.make();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const detach = Machine.attach(signIn, () => detach());
    Realm.update(realm, () => {
      signIn.send(submit);
      signIn.send({ _tag: "Restart" });
      signIn.send({ ...submit, op: "op-2" });
    });
    expect(coreOf(signIn, "test").pending.size).toBe(1);
    Realm.dispose(realm);
    expect(coreOf(signIn, "test").pending.size).toBe(0);
  });

  test("Realm.dispose detaches the runner", () => {
    const realm = Realm.make();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    Machine.attach(signIn, () => {});
    Realm.dispose(realm);
    expect(Machine.attached(signIn)).toBe(false);
  });

  test("a test realm reports a runner left attached", () => {
    const realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    Machine.attach(signIn, () => {});
    expect(() => realm[Symbol.dispose]()).toThrow(/Machine\.attach still running/);
    expect(Machine.attached(signIn)).toBe(false);
  });
});
