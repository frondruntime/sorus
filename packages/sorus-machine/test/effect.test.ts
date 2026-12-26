import { describe, expect, test } from "bun:test";
import { Realm, type SorusUsageError } from "@frondruntime/sorus";
import { testRealm } from "@frondruntime/sorus/testing";
import { Cause, Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { Machine } from "../src/index.ts";
import { opOf, SignIn } from "./signin.ts";

type Command = Parameters<Parameters<typeof Machine.attach<SignIn>>[1]>[0];

const submit = { _tag: "Submit", op: "op-1", email: "a@b.c", password: "x" } as const;

describe("Machine.attachScoped", () => {
  test("runs each command in a fiber of its own, and a reply sent from it lands", async () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const ran: Array<string> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const done = yield* Deferred.make<void>();
          yield* Machine.attachScoped(signIn, {
            run: (command: Command) =>
              Effect.gen(function* () {
                ran.push(command._tag);
                signIn.send({ _tag: "Accepted", op: opOf(command) });
                yield* Deferred.succeed(done, undefined);
              }),
            onCrash: () => undefined,
          });
          expect(Machine.attached(signIn)).toBe(true);
          signIn.send(submit);
          yield* Deferred.await(done);
        }),
      ),
    );
    expect(ran).toEqual(["SendPassword"]);
    expect(signIn.peek()).toEqual({ _tag: "SignedIn" });
    expect(Machine.attached(signIn)).toBe(false);
  });

  test("closing the scope detaches the runner and interrupts a running command", async () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const scope = Effect.runSync(Scope.make());
    let interrupted = false;
    const started = Effect.runSync(Deferred.make<void>());
    let crashes = 0;
    await Effect.runPromise(
      Machine.attachScoped(signIn, {
        run: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Effect.sync(() => (interrupted = true))),
          ),
        onCrash: () => {
          crashes++;
          return undefined;
        },
      }).pipe(Scope.provide(scope)),
    );
    signIn.send(submit);
    await Effect.runPromise(Deferred.await(started));
    await Effect.runPromise(Scope.close(scope, Exit.void));
    expect(interrupted).toBe(true);
    expect(crashes).toBe(0);
    expect(Machine.attached(signIn)).toBe(false);
    // The interrupted command sends nothing: the state still waits.
    expect(signIn.peek()).toEqual({ _tag: "Submitting", op: "op-1" });
  });

  test("a failure or a defect sends onCrash's event, so the state does not stay waiting", async () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const causes: Array<string> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* Machine.attachScoped(signIn, {
            run: (command: Command) =>
              opOf(command) === "op-1" ? Effect.die("boom") : Effect.fail("offline"),
            onCrash: (command, cause) => {
              causes.push(String(Cause.squash(cause)));
              return { _tag: "Failed" as const, op: opOf(command), error: "crashed" };
            },
          });
          signIn.send(submit);
          yield* Effect.yieldNow;
          expect(signIn.peek()).toEqual({ _tag: "Collecting", error: "crashed" });
          signIn.send({ ...submit, op: "op-2" });
          yield* Effect.yieldNow;
          expect(signIn.peek()).toEqual({ _tag: "Collecting", error: "crashed" });
        }),
      ),
    );
    expect(causes).toEqual(["boom", "offline"]);
  });

  test("an interruption while the runner stays attached sends onCrash's event", async () => {
    // A command that interrupts itself, one that joins a fiber interrupted
    // elsewhere, and one whose own fiber something else interrupts.
    const joinsInterrupted = Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const child = yield* Effect.forkDetach(
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      );
      yield* Deferred.await(started);
      yield* Effect.forkDetach(Fiber.interrupt(child));
      return yield* Fiber.join(child);
    });
    const interruptedFromOutside = Effect.withFiber((self) =>
      Effect.forkDetach(Fiber.interrupt(self)).pipe(Effect.andThen(Effect.never)),
    );
    for (const run of [Effect.interrupt, joinsInterrupted, interruptedFromOutside]) {
      using realm = testRealm();
      const signIn = SignIn.make(realm, { _tag: "Collecting" });
      const crashes: Array<boolean> = [];
      const crash = Deferred.makeUnsafe<void>();
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* Machine.attachScoped(signIn, {
              run: () => run,
              onCrash: (command, cause) => {
                crashes.push(Cause.hasInterruptsOnly(cause));
                Deferred.doneUnsafe(crash, Exit.void);
                return { _tag: "Failed" as const, op: opOf(command), error: "interrupted" };
              },
            });
            signIn.send(submit);
            // Signaled inside onCrash; one yield lets its event be sent.
            yield* Deferred.await(crash).pipe(Effect.timeout("2 seconds"));
            yield* Effect.yieldNow;
            // The runner is still attached here.
            expect(Machine.attached(signIn)).toBe(true);
            expect(signIn.peek()).toEqual({ _tag: "Collecting", error: "interrupted" });
          }),
        ),
      );
      expect(crashes).toEqual([true]);
    }
  });

  test("a throw in onCrash, or an event it names that throws, goes to onError", async () => {
    const errors: Array<unknown> = [];
    using realm = testRealm({ onError: (error) => errors.push(error) });
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* Machine.attachScoped(signIn, {
            run: () => Effect.die("boom"),
            onCrash: (command) => {
              if (opOf(command) === "op-1") {
                throw new Error("crash handler");
              }
              return { _tag: "Unknown" } as never;
            },
          });
          signIn.send(submit);
          yield* Effect.yieldNow;
          signIn.send({ _tag: "Restart" });
          signIn.send({ ...submit, op: "op-2" });
          yield* Effect.yieldNow;
        }),
      ),
    );
    expect(errors.map((error) => (error as SorusUsageError).code ?? String(error))).toEqual([
      "Error: crash handler",
      "sorus-machine/event-rejected",
    ]);
  });

  test("a runner without run and onCrash fails as a defect with sorus-machine/runner", async () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const exit = await Effect.runPromiseExit(
      Effect.scoped(Machine.attachScoped(signIn, { run: () => Effect.void } as never)),
    );
    if (!Exit.isFailure(exit)) throw new Error("expected a failure");
    expect((Cause.squash(exit.cause) as SorusUsageError).code).toBe("sorus-machine/runner");
    expect(Machine.attached(signIn)).toBe(false);
  });

  test("a closed scope fails with sorus-machine/scope-closed and keeps the pending command", async () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const detach = Machine.attach(signIn, () => detach());
    Realm.update(realm, () => {
      signIn.send(submit);
      signIn.send({ _tag: "Restart" });
      signIn.send({ ...submit, op: "op-2" });
    });
    const scope = Scope.makeUnsafe();
    await Effect.runPromise(Scope.close(scope, Exit.void));
    const exit = await Effect.runPromiseExit(
      Machine.attachScoped(signIn, { run: () => Effect.void, onCrash: () => undefined }).pipe(
        Scope.provide(scope),
      ),
    );
    if (!Exit.isFailure(exit)) throw new Error("expected a failure");
    expect((Cause.squash(exit.cause) as SorusUsageError).code).toBe("sorus-machine/scope-closed");
    const late: Array<string> = [];
    const second = Machine.attach(signIn, (command) => late.push(opOf(command)));
    expect(late).toEqual(["op-2"]);
    second();
  });

  test("a command a detached runner left reaches the scoped runner attached next", async () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const detach = Machine.attach(signIn, () => detach());
    Realm.update(realm, () => {
      signIn.send(submit);
      signIn.send({ _tag: "Restart" });
      signIn.send({ ...submit, op: "op-2" });
    });
    const ran: Array<string> = [];
    await Effect.runPromise(
      Effect.scoped(
        Machine.attachScoped(signIn, {
          run: (command: Command) => Effect.sync(() => ran.push(opOf(command))),
          onCrash: () => undefined,
        }),
      ),
    );
    expect(ran).toEqual(["op-2"]);
  });

  test("a second runner fails as a defect with runner-attached", async () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          yield* Machine.attachScoped(signIn, { run: () => Effect.void, onCrash: () => undefined });
          yield* Machine.attachScoped(signIn, { run: () => Effect.void, onCrash: () => undefined });
        }),
      ),
    );
    if (!Exit.isFailure(exit)) throw new Error("expected a failure");
    expect((Cause.squash(exit.cause) as SorusUsageError).code).toBe(
      "sorus-machine/runner-attached",
    );
    expect(Machine.attached(signIn)).toBe(false);
  });

  test("disposing the realm detaches the runner and ends its commands", async () => {
    const realm = Realm.make();
    let crashes = 0;
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const scope = Effect.runSync(Scope.make());
    let interrupted = false;
    const started = Effect.runSync(Deferred.make<void>());
    await Effect.runPromise(
      Machine.attachScoped(signIn, {
        run: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Effect.sync(() => (interrupted = true))),
          ),
        onCrash: () => {
          crashes++;
          return undefined;
        },
      }).pipe(Scope.provide(scope)),
    );
    signIn.send(submit);
    await Effect.runPromise(Deferred.await(started));
    Realm.dispose(realm);
    await Effect.runPromise(Effect.yieldNow);
    expect(Machine.attached(signIn)).toBe(false);
    expect(interrupted).toBe(true);
    // The interruption the dispose causes is the runner detaching: onCrash is not called.
    expect(crashes).toBe(0);
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
  test("a cleanup that fails while the runner detaches calls no onCrash and goes to onError", async () => {
    for (const detach of ["scope", "dispose"] as const) {
      const errors: Array<unknown> = [];
      const realm = Realm.make({ onError: (error) => errors.push(error) });
      let crashes = 0;
      const signIn = SignIn.make(realm, { _tag: "Collecting" });
      const scope = Effect.runSync(Scope.make());
      const started = Effect.runSync(Deferred.make<void>());
      await Effect.runPromise(
        Machine.attachScoped(signIn, {
          run: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Effect.die("cleanup")),
            ),
          onCrash: () => {
            crashes++;
            return undefined;
          },
        }).pipe(Scope.provide(scope)),
      );
      signIn.send(submit);
      await Effect.runPromise(Deferred.await(started));
      if (detach === "scope") {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      } else {
        Realm.dispose(realm);
      }
      await Effect.runPromise(Effect.sleep("10 millis"));
      expect(crashes).toBe(0);
      expect(signIn.peek()._tag).toBe("Submitting");
      expect(errors).toEqual(["cleanup"]);
      if (detach === "scope") {
        Realm.dispose(realm);
      } else {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }
    }
  });
});
