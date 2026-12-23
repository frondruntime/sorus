/**
 * `Machine.attachScoped`: the runner of a machine as an Effect, attached
 * for as long as the caller's scope.
 */

import { onDispose } from "@frondruntime/sorus/internal";
import { Cause, Effect, Queue, type Scope } from "effect";
import { type AnyMachine, attach, type CommandOf, coreOf } from "./machine.ts";

/**
 * Attaches a runner to `machine` until the scope closes: each command a
 * move asks for runs `run` in a fiber of its own, forked after its update
 * lands, so commands run concurrently and in the order they were asked for.
 * The effect's error type is `never`, so a defect is a bug: it is logged at
 * the error level and the next command still runs. Closing the scope
 * detaches the runner and interrupts the commands still running; so does
 * `Realm.dispose`. Throws `sorus-machine/runner-attached`, as a defect, when
 * a runner is attached already.
 */
export const attachScoped = <M extends AnyMachine, R = never>(
  machine: M,
  run: (command: CommandOf<M>) => Effect.Effect<void, never, R>,
): Effect.Effect<void, never, Scope.Scope | R> =>
  Effect.gen(function* () {
    const realm = coreOf(machine, "Machine.attachScoped").realm;
    // Attached before this returns, so a send right after it reaches the runner.
    const commands = yield* Queue.unbounded<CommandOf<M>>();
    yield* Effect.acquireRelease(
      Effect.sync(() => attach(machine, (command) => Queue.offerUnsafe(commands, command))),
      (detach) => Effect.sync(detach),
    );
    const fiber = yield* Effect.forkScoped(
      Effect.forever(
        Effect.flatMap(Queue.take(commands), (command) =>
          Effect.forkChild(
            Effect.suspend(() => run(command)).pipe(
              Effect.catchDefect((defect) =>
                Effect.logError("sorus-machine: a command effect died", Cause.die(defect)),
              ),
            ),
          ),
        ),
      ),
    );
    // Disposing the realm detaches the runner; this ends the commands it runs.
    yield* Effect.acquireRelease(
      Effect.sync(() => onDispose(realm, () => fiber.interruptUnsafe())),
      (remove) => Effect.sync(remove),
    );
  });
