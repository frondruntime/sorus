/**
 * The sign-in machine the tests share: a password step, an optional code
 * step, and replies tagged by the operation that asked for them, so a late
 * reply to an earlier attempt is ignored. A late acceptance that opened a
 * session is still ignored, and asks for that session's release.
 */

import { Schema } from "effect";
import { Machine } from "../src/index.ts";

export const spec = Machine.spec({
  states: {
    Collecting: { error: Schema.optional(Schema.String) },
    Submitting: { op: Schema.String },
    Challenge: { id: Schema.String, error: Schema.optional(Schema.String) },
    Verifying: { id: Schema.String, op: Schema.String },
    SignedIn: {},
  },
  events: {
    Submit: { op: Schema.String, email: Schema.String, password: Schema.String },
    Verify: { op: Schema.String, code: Schema.String },
    CodeRequired: { op: Schema.String, id: Schema.String },
    Accepted: { op: Schema.String, session: Schema.optional(Schema.String) },
    Failed: { op: Schema.String, error: Schema.String },
    Restart: {},
  },
  commands: {
    SendPassword: { op: Schema.String, email: Schema.String, password: Schema.String },
    SendCode: { op: Schema.String, id: Schema.String, code: Schema.String },
    Release: { session: Schema.String },
  },
  reject: ["busy", "inactive"],
  ignore: ["stale", "late", "settled"],
});

const reply = Machine.handle({
  to: { Collecting: [], Challenge: [], SignedIn: [] },
  ignore: ["stale"],
});

export const definition = Machine.definition(spec, {
  Collecting: {
    Submit: Machine.handle({ to: { Submitting: ["SendPassword"] } }),
    Verify: Machine.reject("inactive"),
    CodeRequired: Machine.ignore("late"),
    Accepted: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
    Restart: Machine.ignore("settled"),
  },
  Submitting: {
    Submit: Machine.reject("busy"),
    Verify: Machine.reject("inactive"),
    CodeRequired: Machine.handle({ to: { Challenge: [] }, ignore: ["stale"] }),
    Accepted: Machine.handle({
      to: { SignedIn: [] },
      ignore: ["stale"],
      ignoreCommands: ["Release"],
    }),
    Failed: Machine.handle({ to: { Collecting: [] }, ignore: ["stale"] }),
    Restart: Machine.handle({ to: { Collecting: [] } }),
  },
  Challenge: {
    Submit: Machine.reject("inactive"),
    Verify: Machine.handle({ to: { Verifying: ["SendCode"] } }),
    CodeRequired: Machine.ignore("late"),
    Accepted: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
    Restart: Machine.handle({ to: { Collecting: [] } }),
  },
  Verifying: {
    Submit: Machine.reject("busy"),
    Verify: Machine.reject("busy"),
    CodeRequired: Machine.ignore("late"),
    Accepted: Machine.handle({
      to: { SignedIn: [] },
      ignore: ["stale"],
      ignoreCommands: ["Release"],
    }),
    Failed: reply,
    Restart: Machine.handle({ to: { Collecting: [] } }),
  },
  SignedIn: {
    Submit: Machine.reject("inactive"),
    Verify: Machine.reject("inactive"),
    CodeRequired: Machine.ignore("late"),
    Accepted: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
    Restart: Machine.handle({ to: { Collecting: [] } }),
  },
});

export class SignIn extends Machine(definition, {
  Collecting: {
    Submit: (_state, event, kit) =>
      kit.to(
        { _tag: "Submitting", op: event.op },
        { _tag: "SendPassword", op: event.op, email: event.email, password: event.password },
      ),
  },
  Submitting: {
    CodeRequired: (state, event, kit) =>
      event.op === state.op ? kit.to({ _tag: "Challenge", id: event.id }) : kit.ignore("stale"),
    Accepted: (state, event, kit) =>
      event.op === state.op
        ? kit.to({ _tag: "SignedIn" })
        : event.session === undefined
          ? kit.ignore("stale")
          : kit.ignore("stale", { _tag: "Release", session: event.session }),
    Failed: (state, event, kit) =>
      event.op === state.op
        ? kit.to({ _tag: "Collecting", error: event.error })
        : kit.ignore("stale"),
    Restart: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
  Challenge: {
    Verify: (state, event, kit) =>
      kit.to(
        { _tag: "Verifying", id: state.id, op: event.op },
        { _tag: "SendCode", op: event.op, id: state.id, code: event.code },
      ),
    Restart: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
  Verifying: {
    Accepted: (state, event, kit) =>
      event.op === state.op
        ? kit.to({ _tag: "SignedIn" })
        : event.session === undefined
          ? kit.ignore("stale")
          : kit.ignore("stale", { _tag: "Release", session: event.session }),
    Failed: (state, event, kit) =>
      event.op === state.op
        ? kit.to({ _tag: "Challenge", id: state.id, error: event.error })
        : kit.ignore("stale"),
    Restart: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
  SignedIn: {
    Restart: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
}) {}

/** The operation a command belongs to, or its session for a release. */
export const opOf = (command: {
  readonly _tag: string;
  readonly op?: string;
  readonly session?: string;
}): string => command.op ?? command.session ?? command._tag;
