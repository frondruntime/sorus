/**
 * The one hand-written source of `skills/`: for each skill its name, its
 * trigger description, the slices of the hub (`packages/sorus/AGENTS.md`)
 * it prints, the `docs/public` pages it carries, its neighbors, and the
 * prompts that must and must not load it. `build.ts` writes every file of
 * `skills/` from this list; a sentence a skill needs goes into the hub or a
 * page, never into this file.
 */

/** Hub text: a numbered rule, or a closing section by its heading. */
export type HubSlice =
  | {
      readonly rule: number;
      /** The bullets to print by their opening words; the rule's lead always prints. */
      readonly parts?: ReadonlyArray<string>;
      readonly omit?: ReadonlyArray<string>;
    }
  | {
      readonly section: string;
      /** The blocks to print by their opening words. */
      readonly parts?: ReadonlyArray<string>;
      readonly omit?: ReadonlyArray<string>;
    };

export interface Reference {
  /** The file's name under `references/`. */
  readonly file: string;
  /** The page, relative to `docs/public`. */
  readonly page: string;
  /** The `## ` sections to carry; the whole page when left out. */
  readonly sections?: ReadonlyArray<string>;
  /** When to open a part of a page; a whole page uses its own `description`. */
  readonly when?: string;
}

export interface Skill {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** One sentence: what the skill is for. */
  readonly claim: string;
  readonly hub: ReadonlyArray<HubSlice>;
  readonly references: ReadonlyArray<Reference>;
  readonly neighbors: ReadonlyArray<{ readonly skill: string; readonly when: string }>;
  /** The most lines the body of `SKILL.md` may have. */
  readonly budget: number;
  readonly prompts: {
    readonly loads: ReadonlyArray<string>;
    readonly skips: ReadonlyArray<{ readonly prompt: string; readonly expected: string }>;
  };
}

export const skills: ReadonlyArray<Skill> = [
  {
    name: "sorus-overview",
    title: "Sorus overview: where each call lives",
    description:
      "Use first for any work with Sorus (@frondruntime/sorus, not Pinia): every module and its calls, what read and write hand out, the hooks, the testing entry, and which skill covers each task. Then load the task's skill, such as sorus-state or sorus-react-components.",
    claim:
      "Maps the whole library: each module and its members, what each package adds, and the call and the skill for each kind of task.",
    hub: [{ section: "Where each call lives" }],
    references: [
      { file: "why.md", page: "start/why.md" },
      { file: "skills.md", page: "start/skills.md" },
      { file: "vocabulary.md", page: "reference/vocabulary.md" },
    ],
    neighbors: [
      {
        skill: "sorus-state",
        when: "declaring, writing, or reacting to state: boxes, computed values, models, collections, views, watches, and autoruns",
      },
      { skill: "sorus-react-components", when: "a React component that shows or changes state" },
      {
        skill: "sorus-with-effect",
        when: "a value checked by Effect Schema, decoded from the wire, or run by an Effect program",
      },
      {
        skill: "sorus-stages-and-live-data",
        when: "writes that wait for asynchronous work or show optimistically, state from a request or a socket, and recipes for server data, services, and third-party clients",
      },
      {
        skill: "sorus-saving-and-history",
        when: "saving and restoring state, undo, redo, or a log of every write",
      },
      {
        skill: "sorus-forms",
        when: "a form: fields, validation, issue codes, and submit, with `@frondruntime/sorus-form`",
      },
      {
        skill: "sorus-machines",
        when: "state that moves through named steps, and the work each step asks for, with `@frondruntime/sorus-machine`",
      },
      { skill: "sorus-testing-and-errors", when: "a test of code on Sorus, or an error to trace" },
      { skill: "sorus-from-mobx", when: "code moving from MobX" },
    ],
    budget: 130,
    prompts: {
      loads: [
        "Which Sorus module holds the function that reads a value without tracking",
        "List every call Sorus exports",
        "Where in Sorus is the call for a sorted list over rows",
        "What does @frondruntime/sorus-effect add over @frondruntime/sorus",
        "Which Sorus skill covers optimistic writes",
      ],
      skips: [
        { prompt: "Add a Pinia store for the user", expected: "none" },
        { prompt: "Port this MobX store to Sorus", expected: "sorus-from-mobx" },
        { prompt: "Write tests for the cart model", expected: "sorus-testing-and-errors" },
        { prompt: "Add undo and redo to the canvas", expected: "sorus-saving-and-history" },
        {
          prompt: "Show the cart total in the header component",
          expected: "sorus-react-components",
        },
      ],
    },
  },
  {
    name: "sorus-state",
    title: "Sorus state, collections, and watches",
    description:
      "Use when declaring, writing, or reacting to Sorus state (@frondruntime/sorus, not Pinia): a realm, Box.make, Computed.make, a Model, Realm.update, rows by key, views, Realm.watch, Realm.autorun. For components use sorus-react-components; for Effect use sorus-with-effect.",
    claim:
      "Declares the state an application starts from, writes it, keeps rows by key and the lists over them, and runs code when it changes.",
    hub: [
      { rule: 1 },
      { rule: 2 },
      { rule: 3 },
      { rule: 4 },
      { rule: 5 },
      {
        rule: 6,
        parts: [
          "Without Effect, it extends",
          "A method writes with",
          "A collection changes its key order",
          "A list of models is a",
          "A list sorted or filtered",
          "Any other value kept a row at a time",
          "A list written whole on each refetch",
        ],
      },
      { rule: 10 },
      { section: "In a component", parts: ["In a handler or an update, look a row up"] },
    ],
    references: [
      { file: "start.md", page: "start/index.md" },
      { file: "realms.md", page: "state/realms.md" },
      { file: "boxes.md", page: "state/boxes.md" },
      { file: "updates.md", page: "state/updates.md" },
      { file: "collections.md", page: "state/collections.md" },
      { file: "views.md", page: "state/views.md" },
      { file: "reacting.md", page: "state/reacting.md" },
    ],
    neighbors: [
      { skill: "sorus-react-components", when: "a component that shows or changes the state" },
      {
        skill: "sorus-with-effect",
        when: "a value checked by Effect Schema, decoded from the wire, or run by an Effect program",
      },
      {
        skill: "sorus-stages-and-live-data",
        when: "writes that wait for asynchronous work, show optimistically, or come from a request or a socket",
      },
      {
        skill: "sorus-saving-and-history",
        when: "saving and restoring state, undo, redo, or a log of every write",
      },
    ],
    budget: 220,
    prompts: {
      loads: [
        "Add a `discount` field to the cart model and a total that includes it",
        "Set up Sorus in this app and make a counter",
        "This box holds an array; append an item",
        "Write the selected user and the selected tab together so nothing sees one without the other",
        "Cache the full name derived from first and last name on the profile model",
        "Keep 10,000 quotes by symbol and update one at a time",
        "Show the top 50 rows by volume, filtered by sector",
        "Count and total the orders per account",
        "Log to analytics whenever the selected tab changes",
        "Redraw the chart at most once a frame when prices change",
      ],
      skips: [
        {
          prompt: "Validate the price from the API before storing it",
          expected: "sorus-with-effect",
        },
        { prompt: "Add a Pinia store for the user", expected: "none" },
        { prompt: "Undo the last change to the drawing", expected: "sorus-saving-and-history" },
        { prompt: "Port this MobX store to Sorus", expected: "sorus-from-mobx" },
        {
          prompt: "Render each row without rerendering the list",
          expected: "sorus-react-components",
        },
        {
          prompt: "Open the socket only while the ticker is on screen",
          expected: "sorus-stages-and-live-data",
        },
      ],
    },
  },
  {
    name: "sorus-react-components",
    title: "Sorus in React components",
    description:
      "Use when a React component shows or changes Sorus state: useValue, useValues, useSelect, useRealm, RealmProvider, reads in event handlers, rerendering less. For the model behind the component use sorus-state; to test that model without rendering use sorus-testing-and-errors.",
    claim:
      "Shows state in React and changes it from handlers, through `@frondruntime/sorus-react`.",
    hub: [
      { rule: 9 },
      { section: "In a component", omit: ["In a handler or an update, look a row up"] },
      { section: "No lint rule for reads in render" },
    ],
    references: [{ file: "hooks.md", page: "react/hooks.md" }],
    neighbors: [
      {
        skill: "sorus-state",
        when: "the model behind the component; a value several components need is a `Computed.make` on it, and a row by key is `read.row`",
      },
      { skill: "sorus-testing-and-errors", when: "tests of the models a component reads" },
      { skill: "sorus-from-mobx", when: "a component wrapped in MobX's `observer`" },
      { skill: "sorus-stages-and-live-data", when: "data a screen fetches when it opens" },
    ],
    budget: 130,
    prompts: {
      loads: [
        "Show the cart total in the header component",
        "This list rerenders on every keystroke; fix it",
        "Read the current filter inside the click handler",
        "Make the realm for this screen and dispose it when the screen unmounts",
        "Use the realm from context in a nested component",
      ],
      skips: [
        {
          prompt: "Write a test for the cart component's model",
          expected: "sorus-testing-and-errors",
        },
        { prompt: "Convert this `observer` component", expected: "sorus-from-mobx" },
        { prompt: "Add a computed total to the cart", expected: "sorus-state" },
        {
          prompt: "Fetch the user when the profile screen opens",
          expected: "sorus-stages-and-live-data",
        },
        { prompt: "Style the header with CSS modules", expected: "none" },
      ],
    },
  },
  {
    name: "sorus-with-effect",
    title: "Sorus with Effect",
    description:
      "Use when Sorus meets Effect: state checked by Effect Schema or decoded from the wire (Box.schema, Model.Schema, Model.decode), or Effect programs on state (Program.*, Source.observeScoped, Realm.scoped, Stage.scoped). For plain state with no schema use sorus-state.",
    claim:
      "Declares state that a schema checks, decodes wire data into it, and runs Effect programs over state for the length of a scope, through `@frondruntime/sorus-effect`.",
    hub: [
      { rule: 4 },
      {
        rule: 6,
        parts: ["With Effect, it is a", "With Effect, a class with no", "A method writes with"],
      },
      { rule: 7, parts: ["A write meant to show before the work succeeds"] },
      { rule: 8, parts: ["A request's answer is"] },
      { rule: 9 },
      { rule: 12, parts: ["In Effect,"] },
    ],
    references: [
      { file: "boxes.md", page: "effect/boxes.md" },
      { file: "classes.md", page: "effect/classes.md" },
      { file: "collections.md", page: "effect/collections.md" },
      { file: "equality.md", page: "effect/equality.md" },
      { file: "programs.md", page: "effect/programs.md" },
    ],
    neighbors: [
      { skill: "sorus-state", when: "a plain box or model that checks nothing" },
      {
        skill: "sorus-stages-and-live-data",
        when: "the plain `Stage.make`, `Source.onObserved`, and `Computed.fromPromise` the `Scoped` forms stand for; load it with this one",
      },
      { skill: "sorus-saving-and-history", when: "`Model.restore` and restoring a saved shape" },
      {
        skill: "sorus-testing-and-errors",
        when: "tests of an Effect program, and a `ValueRejectedError` or `DecodeError` to trace",
      },
    ],
    budget: 190,
    prompts: {
      loads: [
        "Decode the `/todos` response into models",
        "Make the price box reject negative numbers",
        "Two decodes of the same order are not equal; why",
        "Run an Effect each time the selected account changes",
        "Feed this `Stream` of ticks into state while a screen reads it",
        "Tie the realm's lifetime to the layer's scope",
      ],
      skips: [
        { prompt: "Restore the saved models on load", expected: "sorus-saving-and-history" },
        { prompt: "Make a plain counter box", expected: "sorus-state" },
        { prompt: "Write an Effect HTTP client with retries", expected: "none" },
        { prompt: "Open the socket with plain callbacks", expected: "sorus-stages-and-live-data" },
        { prompt: "Build an Effect CLI that reads a file", expected: "none" },
      ],
    },
  },
  {
    name: "sorus-stages-and-live-data",
    title: "Sorus stages and state from outside",
    description:
      "Use when Sorus state comes from outside or waits on it: a request, socket, or query library (Computed.fromPromise, Source.onObserved, Realm.dispose), or writes held until async work succeeds or shown optimistically (Stage.make, Stage.apply, visible stages). For Effect streams use sorus-with-effect.",
    claim:
      "Brings state in from outside while something observes it, ends it with its realm, and holds the writes of asynchronous work until it succeeds or shows them at once.",
    hub: [{ rule: 7 }, { rule: 8 }, { rule: 9 }],
    references: [
      { file: "stages.md", page: "state/stages.md" },
      { file: "lifecycles.md", page: "state/lifecycles.md" },
      { file: "live-data.md", page: "guides/live-data.md" },
      { file: "async-state.md", page: "guides/async-state.md" },
      { file: "recipes.md", page: "guides/recipes.md" },
    ],
    neighbors: [
      {
        skill: "sorus-state",
        when: "a synchronous write, one `Realm.update`, or code that runs after a change",
      },
      {
        skill: "sorus-with-effect",
        when: "a feed that is an Effect or a `Stream`, and `Stage.scoped`",
      },
      { skill: "sorus-saving-and-history", when: "undo of writes that already landed" },
      { skill: "sorus-react-components", when: "making and disposing the realm in a component" },
    ],
    budget: 190,
    prompts: {
      loads: [
        "Show the renamed title at once and roll back if the save fails",
        "A wizard writes three boxes over two requests; none may show until the last succeeds",
        "Handle `StageConflictError` on apply",
        "Fetch the user when the profile screen opens and cancel when it closes",
        "Reconnect the WebSocket after a drop",
        "Copy a TanStack Query result into state",
        "Dispose the realm on logout",
      ],
      skips: [
        { prompt: "Undo the last edit", expected: "sorus-saving-and-history" },
        { prompt: "Write two boxes in one update", expected: "sorus-state" },
        { prompt: "Retry the failed request three times", expected: "none" },
        { prompt: "Run the feed as an Effect `Stream`", expected: "sorus-with-effect" },
        { prompt: "Build a server cache for the API", expected: "none" },
      ],
    },
  },
  {
    name: "sorus-saving-and-history",
    title: "Sorus snapshots, restore, and update records",
    description:
      "Use when Sorus state leaves as plain data or as records of writes: saving across a reload, hydrating, read.snapshot, write.restore, Model.restore, or undo, redo, replay, an update log, Realm.onUpdate, write.revert. For one value's side effect use sorus-state.",
    claim:
      "Takes declared state out as plain data and writes it back whole, and reads every landed update as a record for undo, redo, replay, and logs.",
    hub: [{ rule: 11 }, { rule: 12 }],
    references: [
      { file: "snapshots.md", page: "state/snapshots.md" },
      { file: "saving.md", page: "guides/saving.md" },
      { file: "changes.md", page: "state/changes.md" },
    ],
    neighbors: [
      {
        skill: "sorus-state",
        when: "the watch that runs a save, or code that runs when one value changes",
      },
      { skill: "sorus-with-effect", when: "decoding wire data into models, and `Program.updates`" },
      { skill: "sorus-stages-and-live-data", when: "rolling back a write that has not landed" },
    ],
    budget: 170,
    prompts: {
      loads: [
        "Keep the open tabs and the theme across a reload",
        "Hydrate state from the server-rendered JSON",
        "`sorus/restore-shape` on load; fix the restore",
        "Add undo and redo to the canvas",
        "Log every state change with the action's name",
        "Replay a recorded session into a fresh realm",
      ],
      skips: [
        { prompt: "Decode rows from the API", expected: "sorus-with-effect" },
        { prompt: "Refetch the list every minute", expected: "sorus-stages-and-live-data" },
        { prompt: "Set up IndexedDB with a migration", expected: "none" },
        { prompt: "Run code when one box changes", expected: "sorus-state" },
        { prompt: "Roll back an optimistic write", expected: "sorus-stages-and-live-data" },
      ],
    },
  },
  {
    name: "sorus-forms",
    title: "Forms on Sorus",
    description:
      "Use when building a form on Sorus with @frondruntime/sorus-form, built on Effect: Form.Class, make, Form.rules, fields, groups, lists, issue codes, Form.checkEffect, submit, reject, and the React hooks useForm, useField, useSubmit. For state outside a form use sorus-state.",
    claim:
      "Declares a form whose schemas are its validation, makes it from its start, gives its parts rules in the class body, shows its issues, and submits it, through `@frondruntime/sorus-form` and `@frondruntime/sorus-form-react`.",
    hub: [{ rule: 13 }],
    references: [
      {
        file: "forms.md",
        page: "forms/forms.md",
        sections: ["", "Example", "Rules"],
        when: "declaring a form, its starts, its rules, its checks, its issue codes, and its submit",
      },
      {
        file: "forms-react.md",
        page: "forms/forms.md",
        sections: ["Install", "React", "Answers", "Errors"],
        when: "installing the packages, the React hooks, every call and member a part answers, and every error the kit throws",
      },
    ],
    neighbors: [
      {
        skill: "sorus-state",
        when: "the realm a form lives in, and state outside the form that its rules read",
      },
      {
        skill: "sorus-react-components",
        when: "a component around the form that reads other state with `useValue`",
      },
      {
        skill: "sorus-with-effect",
        when: "a schema-checked box or model the form's submit writes to",
      },
      { skill: "sorus-testing-and-errors", when: "a test of a form's model" },
    ],
    budget: 120,
    prompts: {
      loads: [
        "Build a sign-up form with email, password, and confirm password",
        "Show the field error only after the user leaves the field",
        "Map the server's validation errors onto the form's fields",
        "Add a list of invoice lines to the order form, each with its own checks",
        "Disable the submit button while the form submits",
        "Check whether the email is taken while the user types",
      ],
      skips: [
        { prompt: "Add a computed total to the cart", expected: "sorus-state" },
        {
          prompt: "Show the cart total in the header component",
          expected: "sorus-react-components",
        },
        {
          prompt: "Validate the price from the API before storing it",
          expected: "sorus-with-effect",
        },
        { prompt: "Set up React Hook Form with Zod", expected: "none" },
        { prompt: "Write tests for the cart model", expected: "sorus-testing-and-errors" },
      ],
    },
  },
  {
    name: "sorus-machines",
    title: "Machines on Sorus",
    description:
      "Use when state moves through named steps on Sorus with @frondruntime/sorus-machine, built on Effect: Machine.spec, Machine.definition, the Machine class, make, send, $state, $last, commands, the runner Machine.attach or attachScoped, and Machine.check. For a plain flag or a box use sorus-state.",
    claim:
      "Declares a closed state machine whose states, events, and commands are Effect schemas, fills a cell for every state and event, writes a pure handler for each cell that moves, attaches the runner that does the work a move asks for, and checks the table with `Machine.check`, through `@frondruntime/sorus-machine`.",
    hub: [{ rule: 14 }],
    references: [
      {
        file: "machines.md",
        page: "machines/machines.md",
        sections: ["", "Install", "Example", "Rules"],
        when: "declaring a machine, its table, its handlers, its runner, and what history may write back",
      },
      {
        file: "machines-answers.md",
        page: "machines/machines.md",
        sections: ["Check", "Table shape", "Answers", "With Effect"],
        when: "checking a table with Machine.check, the table-shape lint rule, every call and member a machine answers, and the runner as a scoped Effect",
      },
    ],
    neighbors: [
      {
        skill: "sorus-state",
        when: "the realm a machine lives in, and computed values that read its state",
      },
      {
        skill: "sorus-saving-and-history",
        when: "the change stream, revert, and replay that history writes a machine through",
      },
      { skill: "sorus-testing-and-errors", when: "a test of a machine, and an error it throws" },
    ],
    budget: 100,
    prompts: {
      loads: [
        "Model the sign-in flow as a state machine with a code challenge step",
        "Make it impossible to submit while a request is in flight",
        "Ignore a late reply from an earlier attempt",
        "Run the request a transition asks for and send the result back",
        "Replace the xstate machine in the checkout flow",
      ],
      skips: [
        { prompt: "Add a computed total to the cart", expected: "sorus-state" },
        { prompt: "Build a sign-up form with email and password", expected: "sorus-forms" },
        { prompt: "Add undo and redo to the canvas", expected: "sorus-saving-and-history" },
        { prompt: "Write tests for the cart model", expected: "sorus-testing-and-errors" },
        { prompt: "Draw a state diagram in Mermaid", expected: "none" },
      ],
    },
  },
  {
    name: "sorus-testing-and-errors",
    title: "Testing Sorus code and tracing its errors",
    description:
      "Use when testing code on Sorus or when Sorus throws: testRealm, record, held, retainedKeys from @frondruntime/sorus/testing, a SorusError, a sorus/ code, ValueRejectedError, DecodeError, a message starting 'sorus: ', onError, Source.inspect. For new features use sorus-state.",
    claim:
      "Tests code on Sorus with a realm per test that reports what it left running, and traces a Sorus error from its message or code to its cause and fix.",
    hub: [{ section: "In a test" }, { section: "When it throws" }],
    references: [
      { file: "testing.md", page: "guides/testing.md" },
      { file: "messages.md", page: "reference/errors.md" },
      { file: "errors.md", page: "guides/errors.md" },
    ],
    neighbors: [
      {
        skill: "sorus-state",
        when: "the reads and writes a test makes, and the fix for a read or write kept past its place",
      },
      { skill: "sorus-stages-and-live-data", when: "the fix for a stage message" },
      {
        skill: "sorus-saving-and-history",
        when: "the fix for a snapshot, restore, or record message",
      },
      { skill: "sorus-with-effect", when: "the program under test" },
    ],
    budget: 190,
    prompts: {
      loads: [
        "Write tests for the cart model",
        "The test passes alone and fails in the suite; state leaks",
        "Assert that a removed row is let go",
        '`sorus: read("count") runs outside a place`; what is wrong',
        "Catch a rejected value and show the field error",
        "What does `sorus/foreign-realm` mean",
      ],
      skips: [
        { prompt: "Add a `clear` method to the cart", expected: "sorus-state" },
        { prompt: "Test a plain React component with no state", expected: "none" },
        { prompt: "Set up Playwright for the checkout flow", expected: "none" },
        { prompt: "A React error boundary for the page", expected: "none" },
        {
          prompt: "Handle a conflict when the stage applies",
          expected: "sorus-stages-and-live-data",
        },
      ],
    },
  },
  {
    name: "sorus-from-mobx",
    title: "Moving from MobX to Sorus",
    description:
      "Use when moving code from MobX to Sorus, or when MobX habits appear in Sorus code: observer, makeAutoObservable, action, computed getters, reaction, flow. Gives the Sorus call for each MobX one. For new code with no MobX in it use sorus-state.",
    claim:
      "Gives the Sorus call for each MobX one, and names the MobX habits that do not carry over.",
    hub: [{ section: "MobX habits that do not carry over" }],
    references: [{ file: "mobx.md", page: "start/mobx.md" }],
    neighbors: [
      {
        skill: "sorus-state",
        when: "new code with no MobX in it, and `Realm.watch` and `Realm.autorun` in detail",
      },
      { skill: "sorus-react-components", when: "the hooks that replace `observer`" },
    ],
    budget: 90,
    prompts: {
      loads: [
        "Port this MobX store to Sorus",
        "What replaces `runInAction`",
        "This code assigns `store.x = 1`; why does it not type-check",
        "Replace `makeAutoObservable` in this class",
        "What is the Sorus form of a MobX `reaction`",
      ],
      skips: [
        { prompt: "Add a field to the Sorus cart model", expected: "sorus-state" },
        { prompt: "Port this Redux slice", expected: "sorus-state" },
        {
          prompt: "Replace `mobx-react` `observer` in a file with no Sorus import",
          expected: "none",
        },
        { prompt: "Upgrade MobX from 5 to 6", expected: "none" },
        { prompt: "Fix a rerender loop in a Sorus component", expected: "sorus-react-components" },
      ],
    },
  },
];
