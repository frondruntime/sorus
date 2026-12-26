/// <reference types="bun" />
// Backs the claims docs/public/machines/machines.md makes about the samples in `machines.ts`.
import { expect, test } from "bun:test";
import { Source } from "@frondruntime/sorus";
import { Machine } from "@frondruntime/sorus-machine";
import { Effect } from "effect";
import {
  detach,
  runSignIn,
  SignIn,
  scopedSignIn,
  signIn,
  status,
  step,
  submit,
} from "./machines.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a refused password goes back to Collecting with the error, and a right one signs in", async () => {
  submit(1, "a@b.c", "nope");
  expect(signIn.peek()).toEqual({ _tag: "Submitting", attempt: 1 });
  expect(Source.peek(signIn.$isBusy)).toBe(true);
  expect(() => submit(2, "a@b.c", "secret")).not.toThrow();
  expect(Source.peek(signIn.$last)).toEqual({ kind: "reject", event: "Submit", reason: "busy" });
  await settle();
  expect(Source.peek(status)).toBe("wrong password");
  submit(3, "a@b.c", "secret");
  await settle();
  expect(signIn.peek()).toEqual({ _tag: "SignedIn", user: "a@b.c" });
  expect(Source.peek(status)).toBe("SignedIn");
});

test("transition answers a late reply with ignore, outside any realm", () => {
  expect(step).toEqual({ kind: "ignore", reason: "stale", commands: [] });
  detach();
});

test("the scoped runner answers while its scope is open, and detaches when it closes", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* runSignIn;
        scopedSignIn.send({ _tag: "Submit", attempt: 1, email: "a@b.c", password: "secret" });
        yield* Effect.promise(settle);
        expect(scopedSignIn.peek()).toEqual({ _tag: "SignedIn", user: "a@b.c" });
      }),
    ),
  );
  // Closed scope: another runner may attach.
  Machine.attach(scopedSignIn, () => undefined)();
});

// #region check
test("the sign-in table is closed", () => {
  expect(
    Machine.check(SignIn.definition, {
      initial: "Collecting",
      final: ["SignedIn"],
      crashed: { Submitting: "Failed" },
    }),
  ).toEqual({ unreachable: [], stuck: [], waitsForever: [] });
});
// #endregion
