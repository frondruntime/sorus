# @frondruntime/sorus-form-react

React hooks for `@frondruntime/sorus-form`, forms on Sorus, built on
Effect. It emphasizes:

- **A part acts, a hook reads.** Form state is the `$` members on a part,
  read with `useValue` from `@frondruntime/sorus-react`; this package adds
  only what needs React: a form's lifetime, handing it down the tree,
  input props, and running a submit.
- **One render per keystroke.** `useField` rerenders the input whose field
  changed and nothing else, in a list of any length.
- **Explicit parts.** Every hook takes its part; only `useFormContext`
  reads context, and no hook but `useForm` needs a `RealmProvider`.

`react` 19 or later, never `react-dom`, plus `@frondruntime/sorus`,
`@frondruntime/sorus-react`, `@frondruntime/sorus-form`, and `effect` 4.1 or
a later 4.x are peer dependencies. This package carries Sorus's version
and is in its 1.0 beta, published under the `next` dist-tag: any beta may
change the API.

## Install

The beta installs from the `next` dist-tag; without `@next`, a package
manager installs a stale alpha.

| Package manager | Command |
| --- | --- |
| Bun | `bun add @frondruntime/sorus@next @frondruntime/sorus-react@next @frondruntime/sorus-form@next @frondruntime/sorus-form-react@next effect` |
| npm | `npm install @frondruntime/sorus@next @frondruntime/sorus-react@next @frondruntime/sorus-form@next @frondruntime/sorus-form-react@next effect` |

## Exports

| Export | Does |
| --- | --- |
| `useForm(Class, start, dependencies)` | Makes a form with `Class.make` in the provider's realm for the component's lifetime, and disposes it on unmount; a new class, start, or dependencies make a new one. StrictMode keeps it. |
| `FormProvider`, `useFormContext(Class)` | Hand a form down the tree; the nearest form of the class. |
| `useField(field)` | The props an input needs, `Form.bind`'s answer. |
| `usePartState(part)` | A part's flags as one snapshot: `isValid`, `isDirty`, `isTouched`, `isBusy`, and the rest. |
| `useSubmit(form, run)` | A handler for `<form onSubmit>` or `<form action>` that runs `form.submit(run)`. |

## Documentation

<https://sorus.frondruntime.dev/docs/forms/forms#react>.

## Rule for agents

- **A form component uses these hooks, each with its part.** Make the form
  with `useForm(Class, start, dependencies)` under a `RealmProvider`, or take it
  as a prop; render each input with `useField(field)`; read a flag with
  `useValue(part.$isBusy)` or several with `usePartState(part)`; submit with
  `<form onSubmit={useSubmit(form, run)}>`, and show how it ended with
  `useValue(form.$submitOutcome)`; the handler rejects only when `run`
  dies. Never read `Form.bind` through `useSelect`, never keep a
  submitting flag or a last-submit status in `useState`, and never dispose a form `useForm` made.
