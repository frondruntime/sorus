/**
 * `Machine.attachScoped`: the runner of a machine as an Effect, attached
 * for as long as the caller's scope.
 */

import { onDispose, reportAside } from "@frondruntime/sorus/internal";
import { Cause, Effect, FiberSet, type Scope } from "effect";
import { type AnyMachine, attach, type CommandOf, coreOf, type EventOf, usage } from "./machine.ts";

/** What `Machine.attachScoped` takes: the effect a command runs, and the event a crash sends. */
export interface ScopedRunner<M, R, E extends EventOf<M> = EventOf<M>> {
  /** The effect of one command. Its reply is an event it sends itself. */
  readonly run: (command: CommandOf<M>) => Effect.Effect<void, unknown, R>;
  /**
   * The event to send when `run` fails or dies, so the machine leaves the
   * state that waits for the reply; `undefined` sends nothing. Not called
   * for an interruption.
   */
  readonly onCrash: (command: CommandOf<M>, cause: Cause.Cause<unknown>) => E | undefined;
}

/**
 * Attaches a runner to `machine` until the scope closes: each command a
 * move asks for runs `run` in a fiber of its own, forked after its update
 * lands, so commands run concurrently and in the order they were asked for.
 * When `run` fails or dies, `onCrash` names the event to send; a throw in
 * `onCrash`, or a send it causes that throws, goes to the realm's `onError`.
 * Closing the scope detaches the runner and interrupts the commands still
 * running, and an interrupted command sends nothing; so does
 * `Realm.dispose`. A command not yet delivered when the scope closes stays
 * pending for the next runner. Throws, as a defect,
 * `sorus-machine/runner-attached` when a runner is attached already and
 * `sorus-machine/runner` for a runner without `run` and `onCrash`.
 */
// `E` is inferred, `const`, from what onCrash returns: a return checked
// against a type parameter's constraint would widen its `_tag` to string.
export const attachScoped = <
  M extends AnyMachine,
  R = never,
  const E extends EventOf<M> = EventOf<M>,
>(
  machine: M,
  runner: ScopedRunner<M, R, E>,
): Effect.Effect<void, never, Scope.Scope | R> =>
  Effect.gen(function* () {
    const realm = coreOf(machine, "Machine.attachScoped").realm;
    if (
      typeof runner !== "object" ||
      runner === null ||
      typeof runner.run !== "function" ||
      typeof runner.onCrash !== "function"
    ) {
      return yield* Effect.die(
        usage("runner", "Machine.attachScoped takes a runner of run and onCrash"),
      );
    }
    // A closed scope would detach at once and interrupt every fork, losing the commands pending now.
    const scope = yield* Effect.scope;
    if (scope.state._tag === "Closed") {
      return yield* Effect.die(usage("scope-closed", "Machine.attachScoped runs in an open scope"));
    }
    // The fibers close after the runner detaches: the scope releases in reverse.
    const fibers = yield* FiberSet.make<void, never>();
    const fork = yield* FiberSet.runtime(fibers)<R>();
    const crashed = (command: CommandOf<M>, cause: Cause.Cause<unknown>): void => {
      let event: EventOf<M> | undefined;
      try {
        event = runner.onCrash(command, cause);
      } catch (error) {
        reportAside(realm, error);
        return;
      }
      if (event === undefined) {
        return;
      }
      try {
        machine.send(event as never);
      } catch (error) {
        reportAside(realm, error);
      }
    };
    // Attached before this returns, so a send right after it reaches the runner.
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        attach(machine, (command) => {
          fork(
            Effect.suspend(() => runner.run(command)).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.void
                  : Effect.sync(() => crashed(command, cause)),
              ),
            ),
          );
        }),
      ),
      (detach) => Effect.sync(detach),
    );
    // Disposing the realm detaches the runner; this ends the commands it runs.
    yield* Effect.acquireRelease(
      Effect.sync(() => onDispose(realm, () => Effect.runFork(FiberSet.clear(fibers)))),
      (remove) => Effect.sync(remove),
    );
  });
