// The site's docs print the regions of this file (docs/public/machines/machines.md),
// so `bun run typecheck` compiles what the page shows.
import { Box, Computed, Realm } from "@frondruntime/sorus";
import { Machine } from "@frondruntime/sorus-machine";
import { Effect, Schema } from "effect";

// #region spec
export const realm = Realm.make();

const spec = Machine.spec({
  states: {
    Collecting: { error: Schema.optional(Schema.String) },
    Submitting: { attempt: Schema.Number },
    SignedIn: { user: Schema.String },
  },
  events: {
    Submit: { attempt: Schema.Number, email: Schema.String, password: Schema.String },
    Accepted: { attempt: Schema.Number, user: Schema.String },
    Failed: { attempt: Schema.Number, error: Schema.String },
    SignOut: {},
  },
  commands: {
    SendPassword: { attempt: Schema.Number, email: Schema.String, password: Schema.String },
  },
  reject: ["busy", "signed-in"],
  ignore: ["late", "stale", "signed-out"],
});
// #endregion

// #region definition
const definition = Machine.definition(spec, {
  Collecting: {
    Submit: Machine.handle({ to: { Submitting: ["SendPassword"] } }),
    Accepted: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
    SignOut: Machine.ignore("signed-out"),
  },
  Submitting: {
    Submit: Machine.reject("busy"),
    Accepted: Machine.handle({ to: { SignedIn: [] }, ignore: ["stale"] }),
    Failed: Machine.handle({ to: { Collecting: [] }, ignore: ["stale"] }),
    SignOut: Machine.handle({ to: { Collecting: [] } }),
  },
  SignedIn: {
    Submit: Machine.reject("signed-in"),
    Accepted: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
    SignOut: Machine.handle({ to: { Collecting: [] } }),
  },
});
// #endregion

// #region class
export class SignIn extends Machine(definition, {
  Collecting: {
    Submit: (_state, event, kit) =>
      kit.to(
        { _tag: "Submitting", attempt: event.attempt },
        {
          _tag: "SendPassword",
          attempt: event.attempt,
          email: event.email,
          password: event.password,
        },
      ),
  },
  Submitting: {
    Accepted: (state, event, kit) =>
      event.attempt === state.attempt
        ? kit.to({ _tag: "SignedIn", user: event.user })
        : kit.ignore("stale"),
    Failed: (state, event, kit) =>
      event.attempt === state.attempt
        ? kit.to({ _tag: "Collecting", error: event.error })
        : kit.ignore("stale"),
    SignOut: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
  SignedIn: {
    SignOut: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
}) {
  // A class may add members; they read the machine like any value.
  readonly $isBusy = Computed.make(this.realm, (read) => read(this.$state)._tag === "Submitting");
}
// #endregion

// #region pure
// Wrong: the handler writes a box. Nothing refuses it at run time.
// SignIn.transition runs the same handler for a test, so the write lands
// there too, and the reason the state is Collecting lives outside it.
export const $error = Box.make(realm, "");

export class Impure extends Machine(definition, {
  Collecting: {
    Submit: (_state, event, kit) =>
      kit.to(
        { _tag: "Submitting", attempt: event.attempt },
        {
          _tag: "SendPassword",
          attempt: event.attempt,
          email: event.email,
          password: event.password,
        },
      ),
  },
  Submitting: {
    Accepted: (_state, event, kit) => kit.to({ _tag: "SignedIn", user: event.user }),
    Failed: (_state, event, kit) => {
      Realm.update(realm, (_read, write) => write($error, event.error));
      return kit.to({ _tag: "Collecting" });
    },
    SignOut: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
  SignedIn: { SignOut: (_state, _event, kit) => kit.to({ _tag: "Collecting" }) },
}) {}

// Right: the error is a field of the state the handler returns, as in
// SignIn: Failed returns kit.to({ _tag: "Collecting", error: event.error }).
// #endregion

// #region make
export const signIn = SignIn.make(realm, { _tag: "Collecting" }, { name: "signIn" });

// The runner does the work a move asks for, and replies with an event.
const signInRequest = (email: string, password: string): Promise<string> =>
  password === "secret" ? Promise.resolve(email) : Promise.reject(new Error("wrong password"));

export const detach = Machine.attach(signIn, (command) => {
  signInRequest(command.email, command.password).then(
    (user) => signIn.send({ _tag: "Accepted", attempt: command.attempt, user }),
    (error: Error) =>
      signIn.send({ _tag: "Failed", attempt: command.attempt, error: error.message }),
  );
});
// #endregion

// #region send
export const submit = (attempt: number, email: string, password: string): void => {
  signIn.send({ _tag: "Submit", attempt, email, password });
};

// The state is read like any value; $last says what the last send did.
export const status = Computed.make(realm, (read) => {
  const state = read(signIn.$state);
  return state._tag === "Collecting" ? (state.error ?? "") : state._tag;
});
// #endregion

// #region transition
export const step = SignIn.transition(
  { _tag: "Submitting", attempt: 1 },
  { _tag: "Accepted", attempt: 2, user: "a@b.c" },
);
// step is { kind: "ignore", reason: "stale", commands: [] }
// #endregion

// #region scoped
// A machine takes one runner at a time, so this one has its own instance.
export const scopedSignIn = SignIn.make(realm, { _tag: "Collecting" });

export const runSignIn = Machine.attachScoped(scopedSignIn, {
  run: (command) =>
    Effect.tryPromise(() => signInRequest(command.email, command.password)).pipe(
      Effect.match({
        onSuccess: (user) =>
          scopedSignIn.send({ _tag: "Accepted", attempt: command.attempt, user }),
        onFailure: (error) =>
          scopedSignIn.send({
            _tag: "Failed",
            attempt: command.attempt,
            error: String(error.cause),
          }),
      }),
    ),
  // A defect in run, or in a send it makes, still answers the attempt.
  onCrash: (command) => ({ _tag: "Failed", attempt: command.attempt, error: "crashed" }),
});
// #endregion
