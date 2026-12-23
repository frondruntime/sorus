# Machines: Answers, With Effect

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/machines/machines.md, its sections "Answers", "With Effect".

## Answers

| Call | Answers |
| --- | --- |
| `Machine.spec({ states, events, commands?, reject?, ignore? })` | The spec: each group a record of tags to records of field schemas; `reject` and `ignore` arrays of reasons. |
| `Machine.definition(spec, table)` | The definition: `table` holds a cell for every state and event. |
| `Machine.ignore(reason)`, `Machine.reject(reason)` | A cell that skips or refuses the event for `reason`. |
| `Machine.handle({ to, ignore?, reject?, commands? })` | A cell whose handler moves to a state in `to`, asking for commands among `commands`, or skips or refuses with a listed reason. |
| `Machine(definition, behavior)` | The class; `behavior` holds a handler for every handle cell. |
| `Class.make(realm, initial, { name? })` | A machine in `realm` at `initial`. `name` names its box, `<name>.state`, `<name>.last`, and each send's update `<name>.send`. |
| `Class.transition(state, event)` | One step outside any realm: `{ kind: "to", state, commands }`, `{ kind: "ignore", reason }`, or `{ kind: "reject", reason }`. |
| `Class.definition` | The definition the class was built from. |
| `machine.send(event)` | Runs the table on `event` in an update; answers `undefined`. |
| `machine.$state` | `Computed<State>`. |
| `machine.$last` | `Computed<Last \| undefined>`: `{ kind: "to", event, from, to }`, `{ kind: "ignore", event, reason }`, or `{ kind: "reject", event, reason }`; `undefined` before the first send. It rolls back with its update. |
| `machine.peek()` | The state, untracked. |
| `machine.realm` | The realm the machine lives in. |
| `Machine.attach(machine, run)` | Attaches the runner; answers detach. |
| `Machine.attached(machine)` | Whether a runner is attached. |
| `CommandOf<typeof machine>` | The union of the machine's commands. |

## With Effect

`Machine.attachScoped(machine, run)` attaches the runner for as long as the
caller's scope. `run` answers an `Effect<void, never, R>`, and each command
runs in a fiber of its own, forked after its update lands, so commands run
concurrently and start in the order they were asked for. The error type is
`never`: a failure the command expects is turned into an event, and a
defect is logged at the error level while the next command still runs.
Closing the scope detaches the runner and interrupts the commands still
running; so does `Realm.dispose`. A runner already attached fails the
effect with the defect `sorus-machine/runner-attached`.

```ts
import { Machine } from "@frondruntime/sorus-machine";
import { Effect } from "effect";

export const runSignIn = Machine.attachScoped(signIn, (command) =>
  Effect.tryPromise(() => signInRequest(command.email, command.password)).pipe(
    Effect.match({
      onSuccess: (user) => signIn.send({ _tag: "Accepted", attempt: command.attempt, user }),
      onFailure: (error) => signIn.send({ _tag: "Failed", attempt: command.attempt, error: String(error.cause) }),
    }),
  ),
);
```
