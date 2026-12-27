---
title: Machines
description: Read when state moves through named steps. Built on Effect. Declare a machine's states, events, and commands with Effect schemas, give every state and event a cell, write a handler for each cell that moves, attach the runner that does the work a move asks for, and check the table with Machine.check.
---

`@frondruntime/sorus-machine` is a closed state machine on Sorus, built on
Effect: the spec's states, events, and commands are Effect schemas, and the
table names, for every state and every event, what may happen. A machine is
plain state in a realm, so its state is read with `read` like any value,
and only `send` moves it. The package imports Effect and carries Sorus's
version, in its 1.0 beta under the `next` dist-tag.

## Install

Every package installs with `@next`: `latest` names an older line, which
the beta packages' peer ranges do not accept.

```bash
bun add @frondruntime/sorus@next @frondruntime/sorus-machine@next effect
# or npm install, pnpm add, yarn add
```

## Example

The spec declares each state, event, and command as a tag and its fields,
and the reasons an event may be refused (`reject`) or skipped (`ignore`).
Each value carries its tag in `_tag`.

<!-- region machines.ts#spec -->

`Machine.definition(spec, table)` is the table: one cell for every state
and every event, so a pair nobody thought about does not compile.
`Machine.reject(reason)` refuses the event and `Machine.ignore(reason)`
skips it, both with a reason the spec declares. `Machine.handle({ to,
ignore?, reject?, ignoreCommands? })` runs a handler, which may move only
to a state `to` names, skip or refuse only with the reasons listed. `to`
names, for each state, the commands a move there asks for:
`{ Submitting: ["SendPassword"] }` is a move that must ask for
`SendPassword`, `{ SignedIn: [] }` one that asks for nothing. A command
that is needed on some paths only, or a number of times, is written
`Machine.optional("Release")`: a move may ask for it, or not.

<!-- region machines.ts#definition -->

`Machine(definition, behavior)` is the class. `behavior` holds a handler for
exactly the handle cells: a missing one and one for an `ignore` or `reject`
cell do not compile. A handler takes the state and the event, narrowed to
their tags, and a kit typed by its cell: `kit.to(state, ...commands)`,
`kit.ignore(reason, ...commands)`, `kit.reject(reason)`. `kit.to` takes the
commands its cell lists for that state first, in the order listed, then any
number of that state's commands again, optional ones included, so a move
that leaves a required command out, puts it out of order, or asks for one
the cell does not list does not compile. A list whose type does not say
which commands it holds, in order, compiles no move to that state: an
`Array<"SendPassword">`, an entry chosen by a condition, required or
optional, lists a condition chose between that name different commands,
and a cell a condition chose between two cells.
Write the list inline, or give each case its own cell. A send checks the same at run
time, for a cell JavaScript built or a cast: a missing or out-of-order
command throws `sorus-machine/missing-command` and an unlisted one
`sorus-machine/undeclared-outcome`. An ignore keeps
the state and reports the ignore in `$last`; the commands it asks for are
those the cell lists in `ignoreCommands`, such as releasing what a stale
reply carried, and they do not make the state a waiting one. A class may add members, which
read `this.realm` and the machine's computed values.

<!-- region machines.ts#class -->

`SignIn.make(realm, initial, { name? })` is the only way to make a machine;
`new` throws. The runner is attached with `Machine.attach(machine, run)`:
each command a move asks for reaches it once, after its update lands, and
the runner replies by sending an event.

<!-- region machines.ts#make -->

`send(event)` runs the cell for the current state and the event inside an
update. `$state` is the state and `$last` what the last send did, both
computed values.

<!-- region machines.ts#send -->

`SignIn.transition(state, event)` runs one step of the table outside any
realm, for tests and tools.

<!-- region machines.ts#transition -->

## Rules

- Only `send` moves a machine. `$state` and `$last` are computed values,
  and the box behind them refuses any other write: a `write`, a stage, or a
  tool throws a `ValueRejectedError` whose `cause` carries
  `sorus-machine/history-write`. A state the table does not
  reach cannot be written, and no write reaches the box while a stage is
  open in its realm, visible or not.
- Every value is decoded against the spec before it is used: the initial
  state at `make`, each event at `send`, and the state and commands a
  handler returns. A field the schema does not declare is an error, and a
  decoded value is frozen, arrays, plain objects, and symbol-keyed fields
  inside it included; an instance of a class, such as a `Date`, is kept
  as decoded, not frozen.
  A refused value throws `sorus-machine/state-rejected`,
  `sorus-machine/event-rejected`, or `sorus-machine/command-rejected`.
- A handler answers only what its cell lists. The kit is typed by the cell,
  so another state, reason, or command does not compile; a cast that gets
  one past the compiler throws `sorus-machine/undeclared-outcome` at the
  send, and a value the kit did not build throws
  `sorus-machine/handler-result`. The table is checked at
  `Machine.definition` (`sorus-machine/table`) and the handlers at
  `Machine(...)` (`sorus-machine/behavior`), so a table JavaScript built
  fails where it is declared, not on the first send.
- A handler is pure: it returns an outcome and does nothing else. It
  writes no box, opens, updates, or applies no stage, and does no outside
  work; work goes in a command, which the runner does after the update
  lands. Only a send while a handler runs, to any machine and from
  `transition` too, is refused at run time
  (`sorus-machine/send-in-send`); the rest is the author's to keep,
  because `SignIn.transition` and every send run the same handler, and a
  write there lands wherever it runs. Data that must match the state is
  a field of the state: a move and a write staged elsewhere cannot land
  together, since a send inside a stage recipe throws.

<!-- region machines.ts#pure -->

- `send` opens an update, or joins the one it is called in. A throw rolls
  the whole update back, the machine's move and its commands with it. A
  rejected event does not throw: it lands, with
  `{ kind: "reject", event, reason }` in `$last`, so a refusal is read the
  way a move is. A send inside a stage recipe of the machine's realm throws
  `sorus-machine/send-in-stage`: a stage can be dropped and replays its
  recipe when applied, so a move there would report a state that never
  lands. A machine moves around stages: a send beside an open stage lands
  at once and stays when the stage is dropped, so a move that must follow
  the staged work is sent after the stage is applied.
- A move that asks for commands throws `sorus-machine/no-runner` when no
  runner is attached, so a request for work is never lost silently.
- A command reaches the runner once, after its update lands, outside any
  update, in the order the sends asked for it. A command of an update that
  rolled back never reaches it. A runner that throws is reported to the
  realm's `onError`, and the next command still runs; the state stays
  where the move left it, so a runner whose work can fail sends the
  failure event itself, or uses `attachScoped`, whose `onCrash` names the
  event a crash sends.
- One runner per machine: a second `attach` throws
  `sorus-machine/runner-attached`. `attach` inside an update or a stage
  recipe throws `sorus-machine/attach-in-update`, since the update could
  still roll back the commands it would hand over. Detach is idempotent; `Realm.dispose`
  detaches too, and `testRealm` reports a runner left attached as
  `Machine.attach`. A command not yet delivered when its runner detaches
  stays pending, and the next runner receives it when it attaches, in
  order, so a state waiting on it still gets its reply. A pending command
  whose move history took back (an undo of the send, including one an
  earlier `Realm.onUpdate` listener makes before delivery) is not
  delivered. A command of an update that rolled back is forgotten at the
  machine's next delivery or attach outside an update, or at
  `Realm.dispose`, which discards the pending commands; until then it is
  never delivered, and no write can bring it back. A command can arrive
  after the state moved on; the table skips its late reply the way it
  skips any stale one.
- A reply from an earlier attempt carries the attempt it answers, and the
  handler compares it with the state's (`event.attempt === state.attempt`),
  skipping a stale one with `kit.ignore`. The machine does not number
  attempts itself: what identifies one is the application's.
- History writes back only what the machine held. Replaying or reverting
  a record of `Realm.onUpdate` writes a value this machine produced, and
  never a state that waits for a command's reply (a state the move into it
  asked for commands), because the reply would never come, nor a value of
  an update that rolled back: such a write is refused the same way. Each record is checked as it
  is written.
- `make` may start in any state, a waiting one included, so a restored
  session resumes where it stopped; the application then sends the reply
  itself or a `Restart` event its table declares.
- `read.snapshot` and `write.restore` do not cover a machine: its box holds
  more than its state, and restoring it would skip its checks. They throw
  `sorus/snapshot-not-state`. Save `machine.peek()` and pass it to `make`
  instead.

## Check

`Machine.check(definition, { initial, final, crashed })` reads a table for
what its types cannot refuse and answers `{ unreachable, stuck,
waitsForever }`, each empty for a closed machine, so a test asserts the
result. It is pure: it reads the definition and runs nothing.

<!-- region machines.test.ts#check -->

- `unreachable` lists the states no path from `initial` enters, and
  `stuck` the states with no path to a state in `final`. A path follows
  the `to` of handle cells; an `ignore` or `reject` cell keeps the state.
  Each list judges every state on its own, so an unreachable state with no
  path to `final` is in both.
- `waitsForever` lists the waiting states, those some cell's `to` lists
  commands for, whose crash event cannot end the wait. `crashed` names, for each
  waiting state, the event `onCrash` sends from it. The event ends the wait
  when its cell is a handle cell that may move to a state that does not
  wait, or may ask for commands again (a list in its `to`, or its
  `ignoreCommands`); an
  `ignore` or `reject` cell, or a move only among waiting states without
  commands, leaves the machine waiting for a reply no runner was asked
  for. A waiting state `crashed` leaves out is listed too, so a new
  waiting state fails the test until its crash event is named.
- A cell's `to` names where its handler may move, not where it does: a
  path the table allows counts even when the handler never takes it. A
  state waits when some cell lists commands for it, so a move there whose
  list holds only `Machine.optional` commands may ask for none and still
  wait. The check reads the table, never the handlers.
- An `initial` or a `final` state the spec does not declare, an empty or
  repeated `final`, and a `crashed` entry whose key is not a waiting state
  or whose value is not a declared event throw `sorus-machine/check`, as
  does a definition `Machine.definition` did not make.

## Table shape

Write the table out: an object literal passed to `Machine.definition`, with
literal keys and no spread; each reason in `Machine.ignore` and
`Machine.reject` a string literal; `Machine.handle`'s options an object
literal whose `to` is an object literal of states to arrays of command
names, each a string literal or `Machine.optional` of one, and whose
reasons and `ignoreCommands` are arrays of string literals;
and `Machine.handle`, `Machine.ignore`, and `Machine.reject` called on
`Machine`, not destructured from it. The table is where a reader, person
or agent, sees every move a machine may make, and a tool that reads the
source finds the cells there. A spread, a computed key, a variable, or a
destructured `Machine` type-checks, so the compiler does not refuse it,
and it hides cells from both. A cell held in a constant and reused in
several places keeps its literal shape and passes.

The rule is a [Biome](https://biomejs.dev) plugin (Biome 2). Copy it into
the project as `machine-table.grit` and list it in `biome.json` under
`"plugins": ["./machine-table.grit"]`; `biome lint` then reports each
shape above. A `Machine.handle` call with several values that are not
literals reports the first.

```grit
language js

// The shape of a sorus-machine table: every cell written out where the table is declared.
// A Biome plugin: list this file under "plugins" in biome.json.
or {
  `Machine.definition($spec, $table)` where {
    $table <: not JsObjectExpression(),
    register_diagnostic(span=$table, message="sorus-machine: write the table inline, as an object literal.")
  },
  `Machine.definition($spec, $table)` where {
    $table <: contains or {
      JsSpread(),
      JsComputedMemberName()
    } as $hidden,
    register_diagnostic(span=$hidden, message="sorus-machine: write every cell of the table out, with literal keys and no spread.")
  },
  `Machine.$cell($reason)` where {
    $cell <: or {
      `ignore`,
      `reject`
    },
    $reason <: not JsStringLiteralExpression(),
    register_diagnostic(span=$reason, message="sorus-machine: name the reason as a string literal.")
  },
  `Machine.handle($options)` where {
    $options <: not JsObjectExpression(),
    register_diagnostic(span=$options, message="sorus-machine: write Machine.handle's options inline, as an object literal.")
  },
  `Machine.handle($options)` where {
    $options <: JsObjectExpression(),
    $options <: contains or {
      JsIdentifierExpression(),
      JsShorthandPropertyObjectMember(),
      JsTemplateExpression(),
      JsStaticMemberExpression(),
      JsComputedMemberExpression(),
      JsCallExpression(),
      JsSpread(),
      JsComputedMemberName(),
      JsConditionalExpression(),
      JsLogicalExpression(),
      JsBinaryExpression()
    } as $value where { $value <: not within `Machine.optional($command)` },
    register_diagnostic(span=$value, message="sorus-machine: list states, reasons, and each state's commands in Machine.handle as string literals, wrapping a command that may be left out in Machine.optional.")
  },
  `Machine.handle($options)` where {
    $options <: contains JsObjectExpression() as $entry where {
      $entry <: within JsArrayExpression()
    },
    register_diagnostic(span=$entry, message="sorus-machine: list states, reasons, and each state's commands in Machine.handle as string literals, wrapping a command that may be left out in Machine.optional.")
  },
  `Machine.optional($command)` where {
    $command <: not JsStringLiteralExpression(),
    register_diagnostic(span=$command, message="sorus-machine: name the command in Machine.optional as a string literal.")
  },
  `$pattern = Machine` where {
    $pattern <: JsObjectBindingPattern(),
    register_diagnostic(span=$pattern, message="sorus-machine: call Machine.handle, Machine.ignore, and Machine.reject on Machine, not destructured.")
  }
}
```

## Answers

| Call | Answers |
| --- | --- |
| `Machine.spec({ states, events, commands?, reject?, ignore? })` | The spec: each group a record of tags to records of field schemas; `reject` and `ignore` arrays of reasons. |
| `Machine.definition(spec, table)` | The definition: `table` holds a cell for every state and event. |
| `Machine.ignore(reason)`, `Machine.reject(reason)` | A cell that skips or refuses the event for `reason`. |
| `Machine.handle({ to?, ignore?, reject?, ignoreCommands? })` | A cell whose handler moves to a state `to` names, asking for the commands `to` lists for it, in order, then any of them again; or skips or refuses with a listed reason. A skip may ask for commands among `ignoreCommands`. |
| `Machine.optional(command)` | An entry of a `to` list that a move may leave out or repeat. |
| `Machine(definition, behavior)` | The class; `behavior` holds a handler for every handle cell. |
| `Class.make(realm, initial, { name? })` | A machine in `realm` at `initial`. `name` names its box, `<name>.state`, `<name>.last`, and each send's update `<name>.send`. |
| `Class.transition(state, event)` | One step outside any realm: `{ kind: "to", state, commands }`, `{ kind: "ignore", reason, commands }`, or `{ kind: "reject", reason }`. |
| `Class.definition` | The definition the class was built from. |
| `machine.send(event)` | Runs the table on `event` in an update; answers `undefined`. |
| `machine.$state` | `Computed<State>`. |
| `machine.$last` | `Computed<Last \| undefined>`: `{ kind: "to", event, from, to }`, `{ kind: "ignore", event, reason }`, or `{ kind: "reject", event, reason }`; `undefined` before the first send. It rolls back with its update. |
| `machine.peek()` | The state, untracked. |
| `machine.realm` | The realm the machine lives in. |
| `Machine.attach(machine, run)` | Attaches the runner; answers detach. |
| `Machine.attached(machine)` | Whether a runner is attached. |
| `Machine.check(definition, { initial, final, crashed })` | `{ unreachable, stuck, waitsForever }`, frozen arrays of states in the spec's order; each empty for a closed machine. |
| `CheckOptions`, `CheckResult` | The types of `Machine.check`'s options and answer. |
| `CommandOf<typeof machine>`, `EventOf<typeof machine>` | The union of the machine's commands, and of its events. |

## With Effect

`Machine.attachScoped(machine, { run, onCrash })` attaches the runner for
as long as the caller's scope. `run` answers an `Effect<void, unknown, R>`,
and each command runs in a fiber of its own, forked after its update
lands, so commands run concurrently and start in the order they were asked
for. `run` sends the reply event itself. `onCrash(command, cause)` is
required: when `run` fails, dies, or is interrupted, the machine is in a state that waits
for a reply that will not come, and `onCrash` answers the event that
leaves it, or `undefined` to send nothing. The event is typed by the spec.
An interruption while the runner stays attached, such as `Effect.interrupt`
in `run`, a join of a fiber something else interrupted, or an interrupt of
the command's own fiber from outside, goes to
`onCrash` with its cause, as a failure does, since the state still waits.
A throw in `onCrash`, or a send of its event that throws, is reported to
the realm's `onError`. Closing the scope detaches the runner and
interrupts the commands still running; so does `Realm.dispose`. A command
interrupted by that detach sends nothing and `onCrash` is not called, so
its state stays waiting until the application sends the reply or a
`Restart` its table declares; a failure or defect its cleanup adds goes to
the realm's `onError`. A runner
already attached fails the effect with the defect
`sorus-machine/runner-attached`, a runner without `run` and `onCrash`
with `sorus-machine/runner`, and a scope already closed with
`sorus-machine/scope-closed`, before it takes a pending command.

<!-- region machines.ts#scoped -->

## See also

- [Boxes and computed](../state/boxes.md): what `$state` and `$last` are.
- [Updates](../state/updates.md): the update a send opens or joins.
- [Change stream](../state/changes.md): the records history replays.
- [Testing](../guides/testing.md): `testRealm` and a runner left attached.
- [Error messages](../reference/errors.md#machines): every
  `sorus-machine/` code.
