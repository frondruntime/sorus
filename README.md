# Sorus

Sorus is glitch-free reactive state for applications: granular reads,
granular updates, cached derived values, and lifecycles driven by
observation. It draws hard edges around them: one way to declare a model,
one way to write, and errors instead of silent misuse. Sorus was called Pinna through 0.2.1.

`@frondruntime/sorus` and `@frondruntime/sorus-react` import nothing from
Effect. Effect Schema support is a separate, opt-in package,
`@frondruntime/sorus-effect`, for an application already on Effect; an
application without Effect never installs it. Sorus is in its 1.0 beta, with
one application built on it so far: see [Status](#status).

## Built for agents

Sorus is built for code an agent writes and a person reviews, not for the
fewest keystrokes. Every read is a `read($x)` call, every write sits inside
`Realm.update`, and nothing is tracked implicitly, so Sorus code is longer
than the MobX code for the same state. That is the trade: a mistake becomes
a type error or an error that names the call and where it belongs, which an
agent reads and fixes, instead of a value that silently stops updating.
`packages/sorus/AGENTS.md` ships the rules with the package, and the agent
skills carry them one task at a time.

## Principles

1. **Glitch-free by construction.** A write pushes marks; a read pulls and
   validates. A derived value checks its sources' versions, in read order,
   before it recomputes, and watchers run after the write settles, so no
   reader sees a half-applied update.
2. **Reads are explicit.** What can change is an observable: a box, a
   computed value, an atom, or a collection, named with a leading `$`.
   Everything else is plain data. Every place that reads (a computed value, a
   watch's select, an autorun, `useSelect`, an update, `Realm.untracked`)
   hands its function a `read`, and `read($x)` returns the value and
   subscribes that place. There is no `read` outside a place.
3. **Writes are bounded.** A box changes only inside `Realm.update`, through
   the `write` it hands out. A `write` kept past its update throws.
4. **Misuse is loud.** A write outside `Realm.update`, or an update started
   in a computed value, a watch's select, or a selector, throws and says
   where to write instead.
5. **Observation is a lifecycle.** A source is live while something observes
   it. `Source.onObserved` is the one hook for starting and stopping work.
6. **The graph imports nothing.** `@frondruntime/sorus-core` has no runtime
   dependencies.

## Building blocks

| Concept | Made with | What it is |
| --- | --- | --- |
| Realm | `Realm.make()` | Holds every observable it makes, with its updates, tracking, watchers, and errors. There is no default realm. |
| Box | `Box.make(realm, initial)` | One value, written only inside `Realm.update`. A write equal to the current value under `Object.is` notifies nobody. |
| Computed value | `Computed.make(realm, (read) => ...)` | A cached value derived from what its function reads; it recomputes only after a source it read changes. |
| Atom | `Atom.make(realm)` | A change signal for state kept outside Sorus. It holds no value: `read($atom)` returns `undefined` and subscribes, and `write.changed($atom)` reruns what observed it. |
| Collection | `Collection.make(realm, { keyOf })` | Rows by key. `$items.keys` and `$items.rows` are computed values of the keys, and of every row, in order. |
| Model | `class Counter extends Model.Class` | A class whose fields are made against `this.realm` and whose methods write through `Realm.update`; `new Counter(realm)` makes one. |
| View | `View.ordered($items, { compare })`, `View.grouped`, `View.totals` | A sorted and filtered order, the keys of each group, or a count and total per group over a collection, kept a row at a time: a write to one row moves that row's key. |
| Stage | `Stage.make(realm)` | Holds the writes of asynchronous work: `Stage.apply` lands them in one update, `Stage.drop` discards them. A stage made with `{ visible: true }` shows its writes at once, for an optimistic write. |
| Schema model | `Model.Schema`, from `@frondruntime/sorus-effect` | An Effect `Schema.Class` whose `$` fields are boxes that check every write (`Model.boxField`) or collections that check each row (`Model.collectionField`). `Model.decode(realm, schema)(input)` makes one from wire data. |

A call that makes an observable, opens an update, or starts a watcher takes
the realm first; a call about one observable, such as `useValue` or
`Source.inspect`, takes the observable.

## Writes

A box is written only inside `Realm.update`, which runs its recipe
atomically and hands out `read` and `write`:

```ts
Realm.update(realm, (read, write) => {
  write($count, read($count) + 1);
});
```

- The recipe runs atomically: watchers see its end state once, after it ends.
- A recipe that throws is undone: every box it wrote gets its old value back.
  A `write.changed` on an atom is the exception; its watchers still run.
- A `Box.schema` or `Model.boxField` checks the value against its schema, and
  a value the schema rejects throws and undoes the update the same way.

## Quick start

```tsx
import { Box, Computed, Realm } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";

const realm = Realm.make();
const $count = Box.make(realm, 0);
const $double = Computed.make(realm, (read) => read($count) * 2);

const increment = () => {
  Realm.update(realm, (read, write) => {
    write($count, read($count) + 1);
  });
};

function Counter() {
  const double = useValue($double);
  return <button onClick={increment}>{double}</button>;
}
```

`useValue` needs no provider: the value carries its realm. With Effect,
import from `@frondruntime/sorus-effect` and make a box that checks a schema:
`Box.schema(realm, Schema.Number, 0)`. Asynchronous work whose writes must
not show until it succeeds stages them: `Stage.make`, `Stage.update`, then
`Stage.apply` lands them in one update, or `Stage.drop` discards them; with
Effect, `Stage.scoped` does both.

## Packages

| Package | For |
| --- | --- |
| `@frondruntime/sorus` | Boxes, computed values, atoms, keyed collections, models, updates, and watchers. A box checks nothing. No Effect. |
| `@frondruntime/sorus-effect` | Every name of `sorus`, plus boxes and collections that check each write against an Effect schema (`Box.schema`, `Model.Schema`), models decoded from the wire (`Model.decode`), and Effect programs that react to state. `effect` is a peer dependency. |
| `@frondruntime/sorus-react` | `useValue`, `useValues`, `useSelect`, `useRealm`, and `RealmProvider`: hooks that rerender a component when what it read changes. |
| `@frondruntime/sorus-core` | The graph the other packages build on, with no runtime dependencies. For code that builds on the graph itself. |
| `@frondruntime/sorus-form` | Forms whose Effect schemas are their validation: fields, groups, and lists stated in one class body, issues as codes, and a submit that holds the form. `effect` is a peer dependency. |
| `@frondruntime/sorus-form-react` | `useForm`, `useField`, `usePartState`, `useSubmit`, `FormProvider`, and `useFormContext` for forms in React. |
| `@frondruntime/sorus-machine` | Closed state machines: states, events, and commands as Effect schemas, a cell for every state and event, pure handlers, and a runner that does a move's work after it lands. `effect` is a peer dependency. |

## Install

Each package has the same name under every package manager, and each command
below saves it to `dependencies` with no flag.

| Package manager | Command |
| --- | --- |
| Bun | `bun add @frondruntime/sorus@next` |
| npm | `npm install @frondruntime/sorus@next` |
| pnpm | `pnpm add @frondruntime/sorus@next` |
| Yarn | `yarn add @frondruntime/sorus@next` |

With React, where `sorus` and React 19 or later are peer dependencies:

| Package manager | Command |
| --- | --- |
| Bun | `bun add @frondruntime/sorus@next @frondruntime/sorus-react@next` |
| npm | `npm install @frondruntime/sorus@next @frondruntime/sorus-react@next` |
| pnpm | `pnpm add @frondruntime/sorus@next @frondruntime/sorus-react@next` |
| Yarn | `yarn add @frondruntime/sorus@next @frondruntime/sorus-react@next` |

Optionally, with Effect Schema (`sorus-effect`), where `sorus` and `effect` 4.1
or a later 4.x are peer dependencies:

| Package manager | Command |
| --- | --- |
| Bun | `bun add @frondruntime/sorus@next @frondruntime/sorus-effect@next effect` |
| npm | `npm install @frondruntime/sorus@next @frondruntime/sorus-effect@next effect` |
| pnpm | `pnpm add @frondruntime/sorus@next @frondruntime/sorus-effect@next effect` |
| Yarn | `yarn add @frondruntime/sorus@next @frondruntime/sorus-effect@next effect` |

Forms, with Effect and React:

| Package manager | Command |
| --- | --- |
| Bun | `bun add @frondruntime/sorus@next @frondruntime/sorus-react@next @frondruntime/sorus-form@next @frondruntime/sorus-form-react@next effect` |
| npm | `npm install @frondruntime/sorus@next @frondruntime/sorus-react@next @frondruntime/sorus-form@next @frondruntime/sorus-form-react@next effect` |

Machines, with Effect:

| Package manager | Command |
| --- | --- |
| Bun | `bun add @frondruntime/sorus@next @frondruntime/sorus-machine@next effect` |
| npm | `npm install @frondruntime/sorus@next @frondruntime/sorus-machine@next effect` |

The beta installs from the `next` dist-tag; without `@next`, a package
manager installs 0.4.1, the last release before it.

Agent skills for a coding agent that writes an application on Sorus, one
per task, from [`skills/`](skills):

```bash
npx skills add frondruntime/sorus
```

## When to pick it

Sorus fits state an application models and derives: domain models, forms, flows that move through named steps,
lists loaded from a server, prices streamed into rows, sorted and totaled
views over them, and the charts drawn from them. `apps/desk`, a trading desk
on Sorus, streams quotes into a blotter seeded with 1,000 trades, and
`apps/rn-bench` keeps 10,000 rows on Hermes and ticks 50 of them at a time.

- **Large tables fit.** A write to one row reruns the readers of that row,
  and a view moves that row's key instead of sorting or summing every row.
- **Per-frame work fits.** A chart or canvas draws from its own
  `requestAnimationFrame` loop: a watch sets a flag, and the loop reads
  through `Realm.untracked` when the flag is set, so it draws at most once a
  frame. Trusted data written that often takes a plain `Box.make` or
  `Model`, which checks nothing.
- **A simulation fits with its per-entity state in plain arrays.** The step
  function mutates the positions of particles or physics bodies in place,
  and one `Realm.update` a frame writes what the UI shows: boxes hold what is
  shown, not each body.

What it costs, measured:

- **Adding or removing rows in a large collection.** Each added or removed
  key copies the collection's key order: about 15 µs at 1,000 rows and
  120 µs at 10,000 on Hermes. In `apps/rn-bench` at 10,000 rows, 100 inserts
  took 14 ms against MobX's 2.7 (2026-11-16, before the 0.2 core, not
  re-measured since). Many new rows go in through one `write.replaceAll`,
  which copies once. A workload of single-row inserts and removes into tens
  of thousands of rows pays this until appending without copying lands
  (`docs/performance.md`, "Plan, in order", item 5).
- **The schema path.** A `Box.schema` or `Model.boxField` checks every write.
  Over seven runs the schema path took 3.3 to 7.5× the plain path's time to
  build 10,000 rows, 7.2 to 12.4× to decode, and 2.5 to 3.8× on toggleAll.
  Data that needs no check goes in a plain box.
- **Explicit reads.** More code per read and write, by design: see above.

## Performance

Tracking every read and checking every schema box's write cost speed, and
Sorus does not trade them away; data that needs no check goes in a plain
`Box.make`. The cost is held to a budget measured on Hermes, the engine React
Native ships: the public layer within 2× of alien-signals' time, the graph
core within 1.6×, and faster than MobX everywhere.

- **Graph scenarios, Hermes, 0.2.0:** 1.3 to 1.9× alien-signals' time on
  seven of nine scenarios, 2.1× on make and dispose, and 0.3× on bursty
  fan-out. MobX takes 2.3 to 3.9× Sorus's time on every one.
- **js-reactivity-benchmark shapes, Hermes:** MobX takes 2.1 to 3.3× Sorus's
  time on every kairo shape, cellx, and molBench; Legend State 6.8 to 18×.
- **A React Native app** (`apps/rn-bench`, 10,000 rows, iPhone simulator):
  Sorus's store loads in 51 ms against alien-signals' 27, MobX 7.1.7's 238,
  and Legend State's 166, and runs 60 ticks of 50 updates in 28 ms against
  25, 42, and 232.
- **Where Sorus loses:** inserting 100 rows into that store takes 14 ms
  against MobX's 2.7, because the store rewrites the key list with
  `write.replaceAll` where MobX splices an array. The schema path took 3.3 to
  7.5× the plain path's time to build 10,000 rows, 7.2 to 12.4× to decode,
  and 2.5 to 3.8× on toggleAll.

`docs/performance.md` holds every table, the machine, and the command behind
each figure; the React Native figures predate the 0.2 core.

## Repository layout

| Path | Holds |
| --- | --- |
| `packages/sorus-core` | The graph, with no runtime dependencies. |
| `packages/sorus` | Boxes, computed values, updates, and the keyed collection, with no Effect; `AGENTS.md` there ships with the package. |
| `packages/sorus-effect` | Sorus on Effect Schema: `Box.schema`, `Model.Schema`, `Model.decode`, and the Effect programs. |
| `packages/sorus-react` | The hooks and `RealmProvider`. |
| `packages/sorus-form`, `packages/sorus-form-react` | Forms on Effect Schema and their React hooks. |
| `packages/sorus-machine` | Closed state machines on Effect Schema. |
| `packages/sorus-bench` | Speed and conformance against alien-signals, MobX, and Legend State on Node and Hermes. Private. |
| `apps/playground` | The demo app, and in `src/docs` the samples the site prints. |
| `apps/site` | The documentation site, built from `docs/public`. |
| `apps/desk` | A trading desk built on Sorus. |
| `apps/rn-bench` | A React Native app that measures Sorus against other stores on iOS. |
| `docs` | `public` the site's pages, `unpublished` (in the private repository only) the pages of the packages not on npm, `api.md` the decision record, `design.md` how it works, `performance.md` the measurements. |
| `scripts/release.ts` | The release command line: build, pack check, and publish. |
| `skills` | Agent skills for applications on Sorus, one per task, generated from `packages/sorus/AGENTS.md` and `docs/public`. |
| `scripts/skills` | The generator of `skills/`, its manifest, and the test that fails when `skills/` differs from what it writes. |

## Commands

| Command | Does |
| --- | --- |
| `bun install` | Installs the workspace. |
| `bun run check` | Runs `lint`, `typecheck`, and `test`: the gate for a change. |
| `bun run test` | Runs the tests of the packages, `apps/rn-bench`, and `apps/desk`. |
| `bun run typecheck` | Typechecks the packages and the apps, the site's samples among them. |
| `bun run lint`, `bun run format` | Checks, or formats, the workspace with Biome. |
| `bun run skills` | Writes `skills/` from `scripts/skills/manifest.ts`, the hub, and `docs/public`; `--check` writes nothing and exits 1 on a difference. |
| `bun run dev` | Starts the playground, `apps/playground`. |
| `bun run site` | Starts the documentation site, `apps/site`. |
| `bun run bench` | Measures Sorus, alien-signals, MobX, and Legend State on Node and Hermes, `packages/sorus-bench`; `bun run bench --help` lists its options. |
| `bun run build` | Writes each published package's `dist`: ES modules and a declaration file per source module. |
| `bun run verify:pack` | Packs the published packages, installs the tarballs into a project outside the workspace, typechecks it with `moduleResolution: "NodeNext"`, and runs it under Bun. Publishes nothing. |
| `bun run publish:npm` | Signs in to npm, asks the registry which packages are missing at their version, runs the checks and the pack check, and publishes the checked tarballs. |
| `bun run publish:npm:dry-run` | Runs every step of `publish:npm` and passes `--dry-run` to `npm publish`. |

Nothing in the workspace reads `dist`: the packages, apps, tests, and benches
resolve each other's `src` through the `source` export condition, so nothing
needs a build first. The older benchmarks stay in `packages/sorus`: the
diamond against Effect's Atom is `bun run --cwd packages/sorus bench`, the
graph alone `bench:graph`, and its Hermes form `bench:hermes-graph`. The
benchmarks that load Effect Schema run from `packages/sorus-effect`, so
`packages/sorus` does not depend on the package built on it, a cycle
release-please refuses: the data benchmark against MobX `bench:data`, its
Hermes form `bench:hermes`, `bench:blackbox` and `bench:hermes-blackbox`, and
`bench:stage`, which measures a stage against the update it replaces: a
refetch staged and replayed, and computed values read through a stage.

Publishing runs from a terminal only. CI tags a release through
release-please and publishes nothing.

## Documentation

- Site: <https://sorus.frondruntime.dev/docs/start>, from `docs/public`.
- Why Sorus: <https://sorus.frondruntime.dev/docs/start/why>.
- `docs/design.md`: how the graph works and its limits.
- `docs/performance.md`: the measurements.
- `docs/api.md`: the settled choices behind the API, with the reason for each.

## Status

Sorus is at `1.0.0-beta`: the feature set is the one meant for 1.0, and a
beta may still change the API, each change listed in its package's changelog.
Every published package, the forms and machines included, carries one version and
publishes under the `next` dist-tag until 1.0.0.
One application builds on it so far. Its performance budget, the public layer
within 2× of alien-signals' time on Hermes and the graph core within 1.6×,
is set for 1.0, and make and dispose sits just over it today (2.1×).
