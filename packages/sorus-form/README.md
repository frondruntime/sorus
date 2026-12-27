# @frondruntime/sorus-form

Forms on Sorus, a glitch-free reactive state library for applications,
built on Effect: a part's schema is an Effect Schema, a check that reaches
a server is an Effect, and a submit is one. It emphasizes:

- **The schema is the validation.** Fields, groups, and lists are declared
  with schemas whose encoded side is the input, so one declaration checks
  and decodes.
- **A start is checked where the form is made.** A field declares its
  start, `Form.field(schema, { initial })`; a field without one gets its
  start from `Class.make(realm, start, dependencies)`, the only way to make
  a form, and a missing or wrong start does not compile.
- **Rules are computed values in the class body.** One
  `readonly rules = Form.rules(this, { ... })`, keyed by part, says what a
  part reads from state, written with `this`; a form that needs none has
  none.
- **A form is plain state.** Boxes hold what the user did and computed
  values everything derived from it, so every member is read with `read`
  and rerenders only what changed.
- **Submit decodes or fails.** `submit(run)` validates, shows and
  focuses the issues or fails with `FormInvalidError`, then runs the
  request with the decoded value, holding `$isSubmitting` until it ends,
  and records how it ended in `$submitOutcome`.

Unlike `@frondruntime/sorus`, this package needs Effect: `@frondruntime/sorus`
and `effect` 4.1 or a later 4.x are peer dependencies. This package carries
Sorus's version and is in its 1.0 beta, published under the `next`
dist-tag: any beta may change the API.

## Install

The beta installs from the `next` dist-tag; without `@next`, a package
manager installs a stale alpha.

| Package manager | Command |
| --- | --- |
| Bun | `bun add @frondruntime/sorus@next @frondruntime/sorus-form@next effect` |
| npm | `npm install @frondruntime/sorus@next @frondruntime/sorus-form@next effect` |
| pnpm | `pnpm add @frondruntime/sorus@next @frondruntime/sorus-form@next effect` |
| Yarn | `yarn add @frondruntime/sorus@next @frondruntime/sorus-form@next effect` |

## Exports

| Export | Does |
| --- | --- |
| `Form` | Declares fields, groups, and lists (`Form.Class`), gives parts their rules (`Form.rules`, `Form.checkEffect`), makes a form in a realm (`make`), binds a field to an input (`Form.bind`), ends a form (`Form.dispose`, `Form.status`), and decodes number and date inputs (`Form.NumberInput`, `Form.DateInput`). |
| `FormInvalidError` | What `submit()` and `submit(run)` fail with when the form does not decode; `run` never runs. |
| `FormRejectedError` | What `submit(run)` fails with when `run` called `reject`. |
| `FormSubmittingError` | What a submit fails with while another `submit(run)` holds the form. |

React hooks are in `@frondruntime/sorus-form-react`.

## Documentation

<https://sorus.frondruntime.dev/docs/forms/forms>. The agent skill
`sorus-forms` installs with `npx skills add frondruntime/sorus`.

## Rule for agents

The rule for an agent writing code on this package, rule 13 of
`@frondruntime/sorus`'s `AGENTS.md`, where the rest are.

- **A form is a `Form.Class`, from `@frondruntime/sorus-form`, made by
  `Class.make(realm, start, dependencies)`.**
  - Declare fields with `Form.field(schema, { initial })`, where the
    schema's encoded side is the input and each check carries an
    `{ issue }` code; nest `Form.group({ dependencies, fields })` and
    `Form.list(item, { initial })`. An issue is stored as
    `{ code, params }`, never as text: the renderer turns a code into
    text.
  - `make`, never `new`: `start` is keyed by part and holds every field
    declared without `initial`; a missing or wrong start does not compile.
  - Rules go in one `readonly rules = Form.rules(this, { ... })`, keyed
    by part, each entry partial: computed values written with `this` for
    `$issues`, `$isDisabled`, `$initial` (a start that follows state, so
    `make` takes none for it), and `$isIncluded`, which an `optional: true`
    part must have; and a field's `normalize`. A group ruled by its holder
    takes `fields`; a group with its own rules takes
    `(group) => ({ ... })`, which gives `$initial` to its fields without
    `initial`. A form whose parts need no rules has no `rules`.
  - Read across parts in those computed values, through `$output`, never
    in a schema filter; a check that reaches a server is
    `Form.checkEffect(field, run)`, placed as that field's `$issues`. A
    registered code in a computed value's array keeps its type with
    `as const`. A number or a date typed into a box is `Form.NumberInput`
    or `Form.DateInput`: Effect's string-to-number schemas alone accept
    an empty box.
  - Submit with an Effect method of the class that calls
    `this.submit(run)`, or `useSubmit(form, run)` in React: it fails with
    `FormInvalidError` after showing and focusing the issues, holds
    `$isSubmitting` until `run` ends, and refuses a second submit with
    `FormSubmittingError`. A server's refusal goes back through
    `form.reject(issues)` inside `run`, which then succeeds: the submit
    ends `Rejected` and fails with `FormRejectedError`, or `Failure` if
    `run` fails with its own error. Read
    it from `form.$submitOutcome`, never from a box of the application's.
  - A saved record's inputs go to `make`, from a static method when
    computed from the dependencies. Take a refetched record with
    `form.reset(form.encode(saved), { keepDirty: true })`; a `$initial`
    field reads it itself. Send `$dirtyDecoded` as a patch.
  - In React, make the form with `useForm(Class, start, dependencies)`
    under a `RealmProvider`, or take it as a prop; render each input
    with `useField(field)`; read a flag with `useValue(part.$isBusy)` or
    several with `usePartState(part)`; show `$error`, not `$issue`. Never
    read `Form.bind` through `useSelect`, never keep a submitting flag or
    a last-submit status in `useState`, and never dispose a form
    `useForm` made.
