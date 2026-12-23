import { describe, expect, test } from "bun:test";
import { Realm, type SorusUsageError } from "@frondruntime/sorus";
import { testRealm } from "@frondruntime/sorus/testing";
import { Cause, Deferred, Effect, Exit, Scope } from "effect";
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
          yield* Machine.attachScoped(signIn, (command: Command) =>
            Effect.gen(function* () {
              ran.push(command._tag);
              signIn.send({ _tag: "Accepted", op: opOf(command) });
              yield* Deferred.succeed(done, undefined);
            }),
          );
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
    await Effect.runPromise(
      Machine.attachScoped(signIn, () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Effect.sync(() => (interrupted = true))),
        ),
      ).pipe(Scope.provide(scope)),
    );
    signIn.send(submit);
    await Effect.runPromise(Deferred.await(started));
    await Effect.runPromise(Scope.close(scope, Exit.void));
    expect(interrupted).toBe(true);
    expect(Machine.attached(signIn)).toBe(false);
  });

  test("a defect is logged and the next command still runs", async () => {
    using realm = testRealm();
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const ran: Array<string> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const second = yield* Deferred.make<void>();
          yield* Machine.attachScoped(signIn, (command: Command) =>
            opOf(command) === "op-1"
              ? Effect.die("boom")
              : Effect.sync(() => ran.push(opOf(command))).pipe(
                  Effect.andThen(Deferred.succeed(second, undefined)),
                ),
          );
          signIn.send(submit);
          signIn.send({ _tag: "Restart" });
          signIn.send({ ...submit, op: "op-2" });
          yield* Deferred.await(second);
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
          yield* Machine.attachScoped(signIn, () => Effect.void);
          yield* Machine.attachScoped(signIn, () => Effect.void);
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
    const signIn = SignIn.make(realm, { _tag: "Collecting" });
    const scope = Effect.runSync(Scope.make());
    let interrupted = false;
    const started = Effect.runSync(Deferred.make<void>());
    await Effect.runPromise(
      Machine.attachScoped(signIn, () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Effect.sync(() => (interrupted = true))),
        ),
      ).pipe(Scope.provide(scope)),
    );
    signIn.send(submit);
    await Effect.runPromise(Deferred.await(started));
    Realm.dispose(realm);
    await Effect.runPromise(Effect.yieldNow);
    expect(Machine.attached(signIn)).toBe(false);
    expect(interrupted).toBe(true);
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
});
