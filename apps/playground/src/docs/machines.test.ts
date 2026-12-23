/// <reference types="bun" />
// Backs the claims docs/public/machines/machines.md makes about the samples in `machines.ts`.
import { expect, test } from "bun:test";
import { Source } from "@frondruntime/sorus";
import { detach, signIn, status, step, submit } from "./machines.ts";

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
