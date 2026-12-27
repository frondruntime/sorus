import { describe, expect, test } from "bun:test";
import { SorusUsageError } from "@frondruntime/sorus";
import { Machine } from "../src/index.ts";
import { definition as signIn } from "./signin.ts";

/** A small machine: Idle sends, Sending waits for a reply, Done ends it, Orphan has no way in or out. */
const spec = Machine.spec({
  states: { Idle: {}, Sending: {}, Retrying: {}, Done: {}, Orphan: {} },
  events: { Send: {}, Sent: {}, Failed: {}, Again: {} },
  commands: { Deliver: {} },
  reject: ["busy"],
  ignore: ["late"],
});

const quiet = {
  Send: Machine.ignore("late"),
  Sent: Machine.ignore("late"),
  Failed: Machine.ignore("late"),
  Again: Machine.ignore("late"),
};

const usage = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SorusUsageError);
    expect((error as SorusUsageError).code).toBe("sorus-machine/check");
    return (error as Error).message;
  }
  throw new Error("expected a usage error");
};

describe("Machine.check", () => {
  test("a closed machine returns three empty lists", () => {
    expect(
      Machine.check(signIn, {
        initial: "Collecting",
        final: ["Collecting", "SignedIn"],
        crashed: { Submitting: "Failed", Verifying: "Failed" },
      }),
    ).toEqual({ unreachable: [], stuck: [], waitsForever: [] });
  });

  test("unreachable lists the states no path from initial enters, and stuck the states with no path to a final state", () => {
    const definition = Machine.definition(spec, {
      Idle: { ...quiet, Send: Machine.handle({ to: { Sending: ["Deliver"] } }) },
      Sending: {
        ...quiet,
        Sent: Machine.handle({ to: { Done: [] } }),
        Failed: Machine.handle({ to: { Idle: [] } }),
      },
      Retrying: { ...quiet, Again: Machine.handle({ to: { Retrying: [] } }) },
      Done: quiet,
      Orphan: quiet,
    });
    const result = Machine.check(definition, {
      initial: "Idle",
      final: ["Done"],
      crashed: { Sending: "Failed" },
    });
    expect(result).toEqual({
      unreachable: ["Retrying", "Orphan"],
      stuck: ["Retrying", "Orphan"],
      waitsForever: [],
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.stuck)).toBe(true);
  });

  test("a reachable state that cycles away from every final state is stuck", () => {
    const definition = Machine.definition(spec, {
      Idle: {
        ...quiet,
        Send: Machine.handle({ to: { Sending: ["Deliver"] } }),
        Again: Machine.handle({ to: { Retrying: [] } }),
      },
      Sending: {
        ...quiet,
        Sent: Machine.handle({ to: { Done: [] } }),
        Failed: Machine.handle({ to: { Idle: [] } }),
      },
      Retrying: { ...quiet, Again: Machine.handle({ to: { Retrying: [] } }) },
      Done: quiet,
      Orphan: { ...quiet, Send: Machine.handle({ to: { Idle: [] } }) },
    });
    expect(
      Machine.check(definition, {
        initial: "Idle",
        final: ["Done"],
        crashed: { Sending: "Failed" },
      }),
    ).toEqual({
      unreachable: ["Orphan"],
      stuck: ["Retrying"],
      waitsForever: [],
    });
  });

  describe("waitsForever", () => {
    const waitingWith = (
      failed:
        | ReturnType<typeof Machine.handle>
        | ReturnType<typeof Machine.ignore>
        | ReturnType<typeof Machine.reject>,
    ) =>
      Machine.definition(spec, {
        Idle: { ...quiet, Send: Machine.handle({ to: { Sending: ["Deliver"] } }) },
        Sending: {
          ...quiet,
          Sent: Machine.handle({ to: { Done: [] } }),
          Failed: failed as never,
          Again: Machine.handle({ to: { Retrying: ["Deliver"] } }),
        },
        Retrying: {
          ...quiet,
          Sent: Machine.handle({ to: { Done: [] } }),
          Failed: Machine.handle({ to: { Idle: [] } }),
        },
        Done: quiet,
        Orphan: { ...quiet, Send: Machine.handle({ to: { Idle: [] } }) },
      });
    const options = {
      initial: "Idle",
      final: ["Done", "Idle"],
      crashed: { Sending: "Failed", Retrying: "Failed" },
    } as const;

    test("a waiting state crashed leaves out is listed", () => {
      const definition = waitingWith(Machine.handle({ to: { Idle: [] } }));
      expect(
        Machine.check(definition, { ...options, crashed: { Sending: "Failed" } }).waitsForever,
      ).toEqual(["Retrying"]);
    });

    test("a crash event the state ignores or rejects is listed", () => {
      expect(Machine.check(waitingWith(Machine.ignore("late")), options).waitsForever).toEqual([
        "Sending",
      ]);
      expect(Machine.check(waitingWith(Machine.reject("busy")), options).waitsForever).toEqual([
        "Sending",
      ]);
    });

    test("a crash event that only moves among waiting states without commands is listed", () => {
      expect(
        Machine.check(waitingWith(Machine.handle({ to: { Retrying: [] } })), options).waitsForever,
      ).toEqual(["Sending"]);
    });

    test("a crash event that asks for commands again ends the wait", () => {
      expect(
        Machine.check(waitingWith(Machine.handle({ to: { Retrying: ["Deliver"] } })), options)
          .waitsForever,
      ).toEqual([]);
      expect(
        Machine.check(
          waitingWith(Machine.handle({ to: { Retrying: [Machine.optional("Deliver")] } })),
          options,
        ).waitsForever,
      ).toEqual([]);
      expect(
        Machine.check(
          waitingWith(
            Machine.handle({ to: { Retrying: [] }, ignore: ["late"], ignoreCommands: ["Deliver"] }),
          ),
          options,
        ).waitsForever,
      ).toEqual([]);
    });

    test("a crash event that may leave the waiting states ends the wait", () => {
      expect(
        Machine.check(waitingWith(Machine.handle({ to: { Retrying: [], Idle: [] } })), options)
          .waitsForever,
      ).toEqual([]);
    });
  });

  test("throws a usage error for options it cannot read", () => {
    const options = {
      initial: "Collecting",
      final: ["SignedIn"],
      crashed: { Submitting: "Failed", Verifying: "Failed" },
    } as const;
    expect(usage(() => Machine.check({} as never, options as never))).toContain(
      "takes a definition made by Machine.definition",
    );
    expect(usage(() => Machine.check(signIn, null as never))).toContain(
      "takes options of initial, final, and crashed",
    );
    expect(
      usage(() => Machine.check(signIn, { ...options, initial: "Nowhere" as never })),
    ).toContain('"Nowhere" is not one');
    expect(usage(() => Machine.check(signIn, { ...options, final: [] }))).toContain(
      "non-empty array",
    );
    expect(
      usage(() => Machine.check(signIn, { ...options, final: ["SignedIn", "SignedIn"] })),
    ).toContain("each state of final once");
    expect(
      usage(() => Machine.check(signIn, { ...options, final: ["Nowhere" as never] })),
    ).toContain('"Nowhere" is not one');
    expect(usage(() => Machine.check(signIn, { ...options, crashed: [] as never }))).toContain(
      "crashed as a plain object",
    );
    expect(
      usage(() => Machine.check(signIn, { ...options, crashed: { Collecting: "Failed" } })),
    ).toContain('"Collecting" is not one');
    expect(
      usage(() =>
        Machine.check(signIn, { ...options, crashed: { Submitting: "Nothing" as never } }),
      ),
    ).toContain('"Nothing" is not one');
  });
});
