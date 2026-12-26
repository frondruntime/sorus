/**
 * `Machine.attachScoped`: the runner of a machine as an Effect, attached
 * for as long as the caller's scope.
 */

import { onDispose, reportAside } from "@frondruntime/sorus/internal";
import { Cause, Effect, Exit, FiberSet, type Scope } from "effect";
import { type AnyMachine, attach, type CommandOf, coreOf, type EventOf, usage } from "./machine.ts";

/** What `Machine.attachScoped` takes: the effect a command runs, and the event a crash sends. */
export interface ScopedRunner<M, R, E extends EventOf<M> = EventOf<M>> {
  /** The effect of one command. Its reply is an event it sends itself. */
  readonly run: (command: CommandOf<M>) => Effect.Effect<void, unknown, R>;
  /**
   * The event to send when `run` fails or dies, so the machine leaves the
   * state that waits for the reply; `undefined` sends nothing. An
   * interruption the command meets while the runner stays attached, such
   * as `Effect.interrupt` or a join of a fiber interrupted elsewhere, counts
   * as a crash. Not called when the runner detaches.
   */
  readonly onCrash: (command: CommandOf<M>, cause: Cause.Cause<unknown>) => E | undefined;
}

/**
 * Attaches a runner to `machine` until the scope closes: each command a
 * move asks for runs `run` in a fiber of its own, forked after its update
 * lands, so commands run concurrently and in the order they were asked for.
 * When `run` fails, dies, or is interrupted while the runner stays
 * attached, `onCrash` names the event to send; a throw in `onCrash`, or a
 * send it causes that throws, goes to the realm's `onError`. Closing the
 * scope detaches the runner and interrupts the commands still running, and
 * a command interrupted by that detach sends nothing; so does
 * `Realm.dispose`. A command not yet delivered when the scope closes stays
 * pending for the next runner. Throws, as a defect,
 * `sorus-machine/runner-attached` when a runner is attached already and
 * `sorus-machine/runner` for a runner without `run` and `onCrash`.
 */
/** Keys an event names that its schema does not declare: `send` refuses them, so onCrash may not return them. */
type ExcessKeys<M, E> = E extends { readonly _tag: infer Tag }
  ? Exclude<keyof E, keyof Extract<EventOf<M>, { readonly _tag: Tag }>>
  : never;

/** Refuses at compile time an onCrash whose event has a key its schema does not declare. */
type CrashEventChecked<M, E> = [ExcessKeys<M, E>] extends [never]
  ? unknown
  : {
      readonly onCrash: `onCrash returns an event with a key its schema does not declare: ${ExcessKeys<M, E> & string}`;
    };

// `E` is inferred, `const`, from what onCrash returns: a return checked
// against a type parameter's constraint would widen its `_tag` to string.
export const attachScoped = <
  M extends AnyMachine,
  R = never,
  const E extends EventOf<M> = EventOf<M>,
>(
  machine: M,
  runner: ScopedRunner<M, R, E> & CrashEventChecked<M, E>,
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
    // Set before the detach interrupts the commands: only that interruption is silent.
    let detaching = false;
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
            // onExit, not catchCause: an interruption from outside the fiber
            // skips a catch, and only the exit sees it.
            Effect.suspend(() => runner.run(command)).pipe(
              Effect.onExit((exit) =>
                Effect.sync(() => {
                  if (Exit.isSuccess(exit)) {
                    return;
                  }
                  const cause = exit.cause;
                  if (!(detaching && Cause.hasInterrupts(cause))) {
                    crashed(command, cause);
                  } else if (Cause.hasFails(cause) || Cause.hasDies(cause)) {
                    // The detach interrupted it, and its cleanup failed too:
                    // nothing is sent, and the failure is not lost.
                    reportAside(realm, Cause.squash(cause));
                  }
                }),
              ),
              Effect.catchCause(() => Effect.void),
            ),
          );
        }),
      ),
      (detach) =>
        Effect.sync(() => {
          detaching = true;
          detach();
        }),
    );
    // Disposing the realm detaches the runner; this ends the commands it runs.
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        onDispose(realm, () => {
          detaching = true;
          Effect.runFork(FiberSet.clear(fibers));
        }),
      ),
      (remove) => Effect.sync(remove),
    );
  });
