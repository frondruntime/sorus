import { expect, test } from "bun:test";
import {
  Box,
  Collection,
  Realm,
  Source,
  Stage,
  type UpdateRecipe,
  type UpdateRecord,
} from "../src/index.ts";
import { testRealm } from "../src/testing/index.ts";
import { expectRealmAtRest } from "./rest.ts";

for (const mode of ["update", "nested", "stage", "visible"]) {
  test(`record endpoints survive custom equality during ${mode} undo and redo`, () => {
    using realm = testRealm();
    const first = { id: 0 },
      a = { id: 1 },
      b = { id: 0 },
      last = { id: 1 };
    const box = Box.make(realm, first, { equals: (x, y) => x.id === y.id });
    const records: UpdateRecord[] = [];
    const stop = Realm.onUpdate(realm, (r) => {
      records.push(r);
    });
    for (const v of [a, b, last]) Realm.update(realm, (_, write) => write(box, v));
    stop();
    const apply = (recipe: UpdateRecipe, expected: typeof first) => {
      if (mode === "update") Realm.update(realm, recipe);
      else if (mode === "nested")
        Realm.update(realm, () => {
          Realm.update(realm, recipe);
        });
      else {
        const stage = Stage.make(realm, { visible: mode === "visible" });
        Stage.update(stage, recipe);
        expect(Stage.read(stage, (read) => read(box))).toBe(expected);
        if (mode === "visible") expect(Source.peek(box)).toBe(expected);
        Stage.apply(stage);
      }
      expect(Source.peek(box)).toBe(expected);
    };
    const [one, two, three] = records as [UpdateRecord, UpdateRecord, UpdateRecord];
    apply((_, write) => {
      write.revert(three);
      write.revert(two);
    }, a);
    apply((_, write) => {
      write.revert(one);
    }, first);
    apply((_, write) => {
      for (const r of records) write.replay(r);
    }, last);
    apply((_, write) => {
      for (const r of [...records].reverse()) write.revert(r);
    }, first);
    expectRealmAtRest(realm);
  });
}
test("a nested listener registration cannot replay a stale total", () => {
  using realm = testRealm();
  const keyOf = (row: { key: number; value: number }) => row.key;
  const outer = Collection.make(realm, { keyOf });
  const inner = Collection.make(realm, { keyOf });
  const total = Box.make(realm, 0);
  Realm.update(realm, (_, write) => {
    for (const c of [outer, inner]) write.upsert(c, { key: 1, value: 1 });
  });
  const records: UpdateRecord[] = [];
  const stop = Realm.onUpdate(realm, (r) => {
    records.push(r);
  });
  let stopInner: (() => void) | undefined;
  const stopOuter = Collection.onRowChange(outer, () => {
    stopInner = Collection.onRowChange(inner, ({ after }, _, write) => {
      write(total, after?.value ?? 0);
    });
  });
  stop();
  const r = records[0] as UpdateRecord;
  const undo = () => Realm.update(realm, (_, write) => write.revert(r));
  const redo = () => Realm.update(realm, (_, write) => write.replay(r));
  expect(undo).toThrow(expect.objectContaining({ code: "sorus/record-not-applicable" }));
  Realm.update(realm, (_, write) => write.upsert(inner, { key: 1, value: 2 }));
  expect(redo).toThrow(expect.objectContaining({ code: "sorus/record-not-applicable" }));
  expect(Source.peek(total)).toBe(2);
  stopInner?.();
  stopOuter();
  expectRealmAtRest(realm);
});
for (const scheduled of [false, true]) {
  test(`a failed autorun start delivers committed writes before throwing (scheduled: ${scheduled})`, () => {
    using realm = testRealm();
    const target = Box.make(realm, 0);
    const events: string[] = [];
    const stop = Realm.onUpdate(realm, () => {
      events.push("record");
    });
    const failure = new Error("after commit");
    try {
      Realm.autorun(
        realm,
        () => {
          Realm.update(realm, (_, write) => write(target, 1));
          throw failure;
        },
        scheduled ? { scheduler: () => {} } : undefined,
      );
    } catch (e) {
      expect(e).toBe(failure);
      events.push("caught");
    }
    stop();
    expect(events).toEqual(["record", "caught"]);
    expect(Source.peek(target)).toBe(1);
    expectRealmAtRest(realm);
  });
}
