import { describe, expect, test } from "bun:test";
import { Box, Collection, Computed, Realm, Stage, StageConflictError } from "../src/index.ts";
import { testRealm } from "../src/testing/index.ts";

const setup = () => {
  const realm = testRealm();
  const $count = Box.make(realm, 10, { name: "count" });
  const $double = Computed.make(realm, (read) => read($count) * 2);
  const seen: Array<number> = [];
  const stop = Realm.watch(
    realm,
    (read) => read($double),
    (value) => {
      seen.push(value);
    },
  );
  const now = () => Realm.untracked(realm, (read) => read($count));
  const visible = (name: string) => Stage.make(realm, { name, visible: true });
  const add = (stage: Stage, by: number) =>
    Stage.update(stage, (read, write) => write($count, read($count) + by));
  return {
    realm,
    $count,
    seen,
    now,
    visible,
    add,
    [Symbol.dispose]: () => {
      stop();
      realm[Symbol.dispose]();
    },
  };
};

describe("stage depth and partial replay", () => {
  test("dropping a visible parent closes a deep branch and its siblings", () => {
    using realm = Realm.make();
    const value = Box.make(realm, 0);
    const parent = Stage.make(realm, { visible: true });
    Stage.update(parent, (_read, write) => write(value, 1));
    const first = Stage.make(parent);
    let deepest = first;
    for (let index = 0; index < 50_000; index++) deepest = Stage.make(deepest);
    const last = Stage.make(parent);
    Stage.drop(parent);
    for (const stage of [parent, first, deepest, last]) {
      expect(Stage.status(stage)).toBe("dropped");
      expect(Stage.inspect(stage).children).toBe(0);
    }
    expect(Realm.untracked(realm, (read) => read(value))).toBe(0);
  });

  test("a deep child reads and replaces a row inherited through the whole chain", () => {
    using realm = Realm.make();
    const rows = Collection.make<number, { id: number; value: number }>(realm, {
      keyOf: (row) => row.id,
    });
    const kept = { id: 1, value: 7 };
    Realm.update(realm, (_read, write) => write.replaceAll(rows, [{ id: 0, value: 0 }, kept]));
    const parent = Stage.make(realm, { visible: true });
    let stage = parent;
    for (let index = 1; index <= 12_000; index++) {
      stage = Stage.make(stage);
      Stage.update(stage, (_read, write) => write.upsert(rows, { id: 0, value: index }));
    }
    expect(Stage.read(stage, (read) => read.row(rows, 1))).toBe(kept);
    Stage.update(stage, (_read, write) => write.upsert(rows, { id: 1, value: 8 }));
    expect(Stage.read(stage, (read) => read.row(rows, 1)?.value)).toBe(8);
    Stage.update(stage, (_read, write) => write.replaceAll(rows, []));
    expect(Stage.read(stage, (read) => read(rows.rows))).toEqual([]);
    Stage.drop(parent);
    expect(Realm.untracked(realm, (read) => read.row(rows, 1))).toBe(kept);
  });

  test("a partial replay skips consecutive conflicts and keeps the surviving recipes", () => {
    using context = setup();
    const { realm, $count, visible, add, seen, now } = context;
    const lower = visible("lower");
    add(lower, 1);
    const first = Stage.make(realm, { visible: true, conflicts: "fail" });
    const second = Stage.make(realm, { visible: true, conflicts: "fail" });
    add(first, 10);
    add(second, 100);
    const upper = visible("upper");
    Stage.update(upper, (read, write) => write($count, 2 * read($count)));
    const last = visible("last");
    add(last, 3);
    expect(now()).toBe(245);
    seen.length = 0;
    Realm.update(realm, (_read, write) => {
      write($count, 20);
      expect(Stage.read(upper, (read) => read($count))).toBe(42);
    });
    expect(now()).toBe(45);
    Realm.update(realm, (_read, write) => write($count, 30));
    expect(seen).toEqual([90, 130]);
    for (const stage of [first, second]) {
      expect(Stage.inspect(stage).failure).toBeInstanceOf(StageConflictError);
      Stage.drop(stage);
    }
    for (const stage of [lower, upper, last]) {
      expect(Stage.inspect(stage).recipes).toBe(1);
      Stage.apply(stage);
    }
    expect(now()).toBe(65);
    expect(seen).toEqual([90, 130]);
  });
});
