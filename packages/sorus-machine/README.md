# @frondruntime/sorus-machine

Closed state machines on Sorus, a glitch-free reactive state library for
applications, built on Effect: every state, event, and command is an Effect
Schema, and no send can leave the declared table. It emphasizes:

- **The table is the whole machine.** `Machine.definition(spec, table)`
  takes a cell for every state and event: `ignore`, `reject`, or `handle`.
  A missing cell does not compile, and a table built at run time is checked
  where it is declared.
- **A handler answers only what its cell lists.** The kit a handler gets is
  typed by its cell, so a target state, a reason, or a command the cell
  does not list does not compile, and a cast that slips one through throws
  at the send.
- **A machine is plain state.** `$state` and `$last` are computed values
  over one box, read with `read` like any other state, and only `send`
  moves it.
- **Work runs after the move lands.** A handler is pure and returns
  commands; the one attached runner does them after the update lands,
  outside it, so a rolled-back update asks for nothing and replaying
  history repeats nothing.

Unlike `@frondruntime/sorus`, this package needs Effect: `@frondruntime/sorus`
and `effect` 4.1 or a later 4.x are peer dependencies. This package carries
Sorus's version and is in its 1.0 beta.

## Install

The beta installs from the `next` dist-tag.

| Package manager | Command |
| --- | --- |
| Bun | `bun add @frondruntime/sorus@next @frondruntime/sorus-machine@next effect` |
| npm | `npm install @frondruntime/sorus@next @frondruntime/sorus-machine@next effect` |
| pnpm | `pnpm add @frondruntime/sorus@next @frondruntime/sorus-machine@next effect` |
| Yarn | `yarn add @frondruntime/sorus@next @frondruntime/sorus-machine@next effect` |

## Exports

| Export | Does |
| --- | --- |
| `Machine` | Declares a spec (`Machine.spec`) and a table (`Machine.definition`, with `Machine.ignore`, `Machine.reject`, and `Machine.handle`), makes a machine class (`Machine(definition, behavior)`, then `make`), computes one step without a realm (`transition`), and attaches the runner that does a move's commands (`Machine.attach`, `Machine.attachScoped`). |

## Documentation

<https://sorus.frondruntime.dev/docs/machines/machines>. The agent skill
`sorus-machines` installs with `npx skills add frondruntime/sorus`.

## Rule for agents

The rule for an agent writing code on this package, rule 14 of
`@frondruntime/sorus`'s `AGENTS.md`, where the rest are.

- **State that moves through named steps is a machine, from
  `@frondruntime/sorus-machine`: `class X extends Machine(definition,
  behavior) {}`, made by `X.make(realm, initial)`.** The package carries
  Sorus's version and is built on Effect. A machine
  is plain state: `$state` and `$last` are computed values read with `read`,
  and only `send` moves it.
  - Declare `Machine.spec({ states, events, commands, reject, ignore })`
    with Effect field schemas, then `Machine.definition(spec, table)` with a
    cell for every state and event: `Machine.ignore(reason)`,
    `Machine.reject(reason)`, or `Machine.handle({ to, ignore, reject,
    ignoreCommands })`, whose `to` names each state's commands, exactly:
    `{ to: { Submitting: ["SendPassword"] } }`, with
    `Machine.optional("Release")` for one a move may leave out or repeat.
    An impossible pair is
    `ignore` with a reason, never left out or a do-nothing handler.
  - `behavior` holds a handler for every handle cell and no other. A handler
    is pure: it returns `kit.to(state, ...commands)` (the state's listed
    commands first, in order), `kit.ignore(reason,
    ...commands)`, or `kit.reject(reason)`, and never sends, writes,
    fetches, or reads the clock.
  - Work a move needs is a command, done by the one runner
    `Machine.attach(machine, run)` attaches, or
    `Machine.attachScoped(machine, { run, onCrash })` with Effect; the
    runner replies with `send`, and `onCrash` names the event a crashed
    command sends. Attach it before the first send that asks for a command;
    never send inside a stage recipe. A reply carries the attempt it
    answers, a field of the event and of the waiting state, and the handler
    skips a stale one with `kit.ignore`.
  - Never write the machine's box, keep its state in a second box, or track
    "loading" beside it: the waiting state is the loading flag. A refusal
    reads from `$last`, not from a throw.
  - Save `machine.peek()` and pass it to `make` to restore; `read.snapshot`
    refuses a machine.
    (<https://sorus.frondruntime.dev/docs/machines/machines>)

