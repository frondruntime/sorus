// The site's docs print the regions of this file (docs/public/machines/machines.md),
// so `bun run typecheck` compiles what the page shows.
import { Computed, Realm } from "@frondruntime/sorus";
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
    Submit: Machine.handle({ to: ["Submitting"], commands: ["SendPassword"] }),
    Accepted: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
    SignOut: Machine.ignore("signed-out"),
  },
  Submitting: {
    Submit: Machine.reject("busy"),
    Accepted: Machine.handle({ to: ["SignedIn"], ignore: ["stale"] }),
    Failed: Machine.handle({ to: ["Collecting"], ignore: ["stale"] }),
    SignOut: Machine.handle({ to: ["Collecting"] }),
  },
  SignedIn: {
    Submit: Machine.reject("signed-in"),
    Accepted: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
    SignOut: Machine.handle({ to: ["Collecting"] }),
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
export const runSignIn = Machine.attachScoped(signIn, {
  run: (command) =>
    Effect.tryPromise(() => signInRequest(command.email, command.password)).pipe(
      Effect.match({
        onSuccess: (user) => signIn.send({ _tag: "Accepted", attempt: command.attempt, user }),
        onFailure: (error) =>
          signIn.send({ _tag: "Failed", attempt: command.attempt, error: String(error.cause) }),
      }),
    ),
  // A defect in run, or in a send it makes, still answers the attempt.
  onCrash: (command) => ({ _tag: "Failed", attempt: command.attempt, error: "crashed" }),
});
// #endregion
