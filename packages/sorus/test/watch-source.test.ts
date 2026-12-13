import { expect, test } from "bun:test";
import { Atom, Box, Computed, Realm, Source } from "../src/index.ts";
import { expectRealmAtRest } from "./rest.ts";

test("a box watch coalesces writes, rolls back and stops twice", () => {
  const realm = Realm.make();
  const input = Box.make(realm, 1);
  const seen: number[][] = [];
  const stop = Realm.watch(realm, input, (next, previous) => {
    seen.push([previous, next]);
  });
  expect(seen).toEqual([]);
  expect(Source.inspect(input).observers).toBe(1);
  Realm.update(realm, (_, write) => {
    write(input, 2);
    write(input, 3);
  });
  expect(() =>
    Realm.update(realm, (_, write) => {
      write(input, 4);
      throw new Error("rollback");
    }),
  ).toThrow("rollback");
  Realm.update(realm, (_, write) => write(input, -0));
  Realm.update(realm, (_, write) => write(input, 0));
  stop();
  stop();
  Realm.update(realm, (_, write) => write(input, 8));
  expect(seen).toEqual([
    [1, 3],
    [3, -0],
    [-0, 0],
  ]);
  expect(Source.inspect(input).observers).toBe(0);
  expectRealmAtRest(realm);
});

test("fixed watches run untracked and a write in an effect starts a new round", () => {
  const realm = Realm.make();
  const input = Box.make(realm, 0);
  const computed = Computed.make(realm, (read) => read(input) * 2);
  const seen: number[][] = [];
  const stop = Realm.watch(realm, computed, (next, previous) => {
    expect(Realm.isTracking(realm)).toBe(false);
    seen.push([previous, next]);
    if (next === 2) Realm.update(realm, (_, write) => write(input, 2));
  });
  Realm.update(realm, (_, write) => write(input, 1));
  expect(seen).toEqual([
    [0, 2],
    [2, 4],
  ]);
  stop();
  expect(Source.inspect(input).observers).toBe(0);
  expectRealmAtRest(realm);
});

test("an initial error leaves no link and a later error keeps the previous delivery", () => {
  const errors: unknown[] = [];
  const realm = Realm.make({
    onError: (error) => {
      errors.push(error);
    },
  });
  const input = Box.make(realm, -1);
  const output = Computed.make(realm, (read) => {
    const value = read(input);
    if (value < 0) throw new Error("negative");
    return value * 2;
  });
  const seen: number[][] = [];
  expect(() => Realm.watch(realm, output, () => {})).toThrow("negative");
  expect(Source.inspect(output).observers).toBe(0);
  expect(Source.inspect(input).observers).toBe(0);
  Realm.update(realm, (_, write) => write(input, 1));
  const stop = Realm.watch(realm, output, (value, previous) => {
    seen.push([previous, value]);
  });
  for (const next of [2, -1, 3]) Realm.update(realm, (_, write) => write(input, next));
  expect(errors).toHaveLength(1);
  expect(seen).toEqual([
    [2, 4],
    [4, 6],
  ]);
  stop();
  expectRealmAtRest(realm);
});

test("custom equality, initial delivery and a scheduler keep selector semantics", () => {
  const realm = Realm.make();
  const input = Box.make(realm, 1);
  const pairs: number[][] = [];
  const stop = Realm.watch(
    realm,
    input,
    (value, previous) => {
      pairs.push([previous, value]);
    },
    { equals: (a, b) => a % 2 === b % 2 },
  );
  const deferred: Array<() => void> = [];
  const seen: Array<[number | undefined, number]> = [];
  const cancel = Realm.watch(
    realm,
    input,
    (value, previous) => {
      seen.push([previous, value]);
    },
    {
      immediate: true,
      scheduler: (run) => {
        deferred.push(run);
      },
    },
  );
  for (const next of [3, 4]) Realm.update(realm, (_, write) => write(input, next));
  expect(pairs).toEqual([[3, 4]]);
  expect(seen).toEqual([[undefined, 1]]);
  expect(deferred).toHaveLength(1);
  deferred[0]?.();
  expect(seen).toEqual([
    [undefined, 1],
    [1, 4],
  ]);
  cancel();
  stop();
  expectRealmAtRest(realm);
});

test("a fixed watch rejects a foreign box and a valueless atom", () => {
  const realm = Realm.make();
  const foreign = Box.make(Realm.make(), 0);
  expect(() => Realm.watch(realm, foreign, () => {})).toThrow(/another realm/);
  const atom = Atom.make(realm);
  // @ts-expect-error An atom has no value to deliver.
  expect(() => Realm.watch(realm, atom, () => {})).toThrow(/selector/);
  expect(Source.inspect(foreign).observers).toBe(0);
  expectRealmAtRest(realm);
});
