/// <reference types="bun" />
// Backs the claims docs/public/guides/errors.md makes about the samples in `errors.ts`.
import { afterEach, expect, test } from "bun:test";
import { Realm, Source } from "@frondruntime/sorus";
import { inspectCanSend, kindOf } from "./errors.ts";
import { app } from "./realm.ts";
import { $composer, openRoom, typeText } from "./state.ts";

afterEach(() => {
  typeText("");
});

test("Source.inspect reports the id, name, realm, dependencies and their ids, observers, and why it last recomputed", () => {
  const inspected = inspectCanSend();
  expect(inspected).toEqual({
    id: expect.any(Number),
    name: "canSend",
    realm: "app",
    dependencies: ["composer", "connection"],
    dependencyIds: [Source.inspect($composer).id, expect.any(Number)],
    observers: 1,
    lastReason: "composer changed",
    stages: [],
  });
});

test("an error is filed by its code, its _tag, or as not Sorus's", () => {
  // A read kept past its place is a misuse.
  let kept: Parameters<Parameters<typeof Realm.untracked>[1]>[0] | undefined;
  Realm.untracked(app, (read) => {
    kept = read;
  });
  let misuse: unknown;
  try {
    kept?.($composer);
  } catch (error) {
    misuse = error;
  }
  expect(kindOf(misuse)).toBe("sorus/read-outside-place");
  let plain: unknown;
  try {
    openRoom("");
  } catch (error) {
    plain = error;
  }
  expect(kindOf(plain)).toBe("other");
});
