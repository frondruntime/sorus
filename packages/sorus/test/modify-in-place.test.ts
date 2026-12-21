import { describe, expect, test } from "bun:test";
import { Box, Computed, Model, Realm, SorusUsageError, Stage } from "../src/index.ts";
import { testRealm } from "../src/testing/index.ts";
import { expectRealmAtRest } from "./rest.ts";

/**
 * A draft copies arrays and plain objects only: a class instance inside the
 * value is handed out as it is held. Its type cannot be told from a plain
 * object's, so a draft's types let a recipe assign its fields. Such a write
 * would change the held instance in place and notify nobody, so `write.modify`
 * undoes it and throws `sorus/modify-in-place`.
 */

class Point {
  constructor(
    public x: number,
    public y: number,
    public tags: Array<string> = [],
    public meta: { label: string } = { label: "" },
  ) {}
  move(by: number): void {
    this.x += by;
  }
}

const codeOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SorusUsageError);
    return (error as SorusUsageError).code;
  }
  throw new Error("expected a throw");
};

const watched = <Value>(realm: Realm, $box: Box<Value>): Array<Value> & Disposable => {
  const seen: Array<Value> = [];
  const stop = Realm.watch(
    realm,
    (read) => read($box),
    (value) => {
      seen.push(value);
    },
  );
  return Object.assign(seen, { [Symbol.dispose]: stop });
};

describe("a class instance inside a draft", () => {
  test.each([
    ["assigns a field", (point: Point) => (point.x = 9)],
    ["calls a method that assigns a field", (point: Point) => point.move(1)],
    ["pushes onto an array the instance holds", (point: Point) => point.tags.push("a")],
    [
      "assigns inside a plain object the instance holds",
      (point: Point) => (point.meta.label = "a"),
    ],
    ["adds a key", (point: Point) => Object.assign(point, { z: 1 })],
    ["deletes a key", (point: Point) => delete (point as Partial<Point>).y],
  ])("a recipe that %s throws, and the instance, the box, and its watchers are as before", (_name, change) => {
    using realm = testRealm();
    const point = new Point(1, 2, ["t"], { label: "l" });
    const $holder = Box.make(realm, { point, count: 0 });
    const before = Realm.untracked(realm, (read) => read($holder));
    using seen = watched(realm, $holder);
    expect(
      codeOf(() =>
        Realm.update(realm, (_read, write) => {
          write.modify($holder, (draft) => {
            draft.count = 1;
            change(draft.point);
          });
        }),
      ),
    ).toBe("sorus/modify-in-place");
    expect({ ...point }).toEqual({ x: 1, y: 2, tags: ["t"], meta: { label: "l" } });
    expect(point.tags).toBe(before.point.tags);
    expect(Realm.untracked(realm, (read) => read($holder))).toBe(before);
    expect([...seen]).toEqual([]);
    expectRealmAtRest(realm);
  });

  test("an instance read from an array the draft holds, and one a shift removed, are checked", () => {
    using realm = testRealm();
    const first = new Point(1, 1);
    const second = new Point(2, 2);
    const $points = Box.make(realm, [first, second]);
    expect(
      codeOf(() =>
        Realm.update(realm, (_read, write) => {
          write.modify($points, (draft) => {
            for (const point of draft) {
              point.y = 0;
            }
          });
        }),
      ),
    ).toBe("sorus/modify-in-place");
    expect(
      codeOf(() =>
        Realm.update(realm, (_read, write) => {
          write.modify($points, (draft) => {
            const removed = draft.shift();
            if (removed !== undefined) {
              removed.x = 0;
            }
          });
        }),
      ),
    ).toBe("sorus/modify-in-place");
    expect([first.x, first.y, second.x, second.y]).toEqual([1, 1, 2, 2]);
    expect(Realm.untracked(realm, (read) => read($points))).toEqual([first, second]);
  });

  test("a recipe that throws after a write in place throws its own error and leaves the instance as before", () => {
    using realm = testRealm();
    const point = new Point(1, 2);
    const $holder = Box.make(realm, { point });
    const own = new Error("own");
    expect(() =>
      Realm.update(realm, (_read, write) => {
        write.modify($holder, (draft) => {
          draft.point.x = 5;
          throw own;
        });
      }),
    ).toThrow(own);
    expect(point.x).toBe(1);
  });

  test("a new instance assigned at the key replaces the held one and notifies", () => {
    using realm = testRealm();
    const point = new Point(1, 2);
    const $holder = Box.make(realm, { point });
    using seen = watched(realm, $holder);
    Realm.update(realm, (_read, write) => {
      write.modify($holder, (draft) => {
        draft.point = new Point(draft.point.x + 1, draft.point.y);
      });
    });
    const after = Realm.untracked(realm, (read) => read($holder));
    expect(after.point).toBeInstanceOf(Point);
    expect(after.point.x).toBe(2);
    expect(point.x).toBe(1);
    expect([...seen]).toEqual([after]);
  });

  test("an instance read, compared, and moved keeps its identity and throws nothing", () => {
    using realm = testRealm();
    const first = new Point(1, 1);
    const second = new Point(2, 2);
    const $state = Box.make(realm, {
      points: [first, second],
      selected: undefined as Point | undefined,
    });
    Realm.update(realm, (_read, write) => {
      write.modify($state, (draft) => {
        expect(draft.points.includes(second)).toBe(true);
        expect(draft.points.indexOf(second)).toBe(1);
        draft.selected = draft.points[1];
        draft.points.reverse();
      });
    });
    const after = Realm.untracked(realm, (read) => read($state));
    expect(after.points[0]).toBe(second);
    expect(after.points[1]).toBe(first);
    expect(after.selected).toBe(second);
  });

  test("an observable or a model inside the value is not checked: a box it holds is written in the recipe", () => {
    using realm = testRealm();
    class Counter extends Model.Class {
      readonly $count = Box.make(this.realm, 0);
    }
    const counter = new Counter(realm);
    const $inner = Box.make(realm, 0);
    const $double = Computed.make(realm, (read) => read($inner) * 2);
    const $state = Box.make(realm, {
      counter,
      $inner,
      $double,
      at: new Date(0),
      tags: new Set(["a"]),
    });
    Realm.update(realm, (read, write) => {
      write.modify($state, (draft) => {
        write(draft.counter.$count, 1);
        write(draft.$inner, 2);
        expect(read(draft.$double)).toBe(4);
        expect(draft.at.getTime()).toBe(0);
        expect(draft.tags.has("a")).toBe(true);
      });
    });
    expect(Realm.untracked(realm, (read) => [read(counter.$count), read($inner)])).toEqual([1, 2]);
  });

  test("a stage's write.modify checks the same way and the stage keeps nothing", () => {
    using realm = testRealm();
    const point = new Point(1, 2);
    const $holder = Box.make(realm, { point });
    const stage = Stage.make(realm);
    expect(
      codeOf(() =>
        Stage.update(stage, (_read, write) => {
          write.modify($holder, (draft) => {
            draft.point.x = 3;
          });
        }),
      ),
    ).toBe("sorus/modify-in-place");
    expect(point.x).toBe(1);
    Stage.apply(stage);
    expect(Realm.untracked(realm, (read) => read($holder)).point).toBe(point);
  });

  test("an inner write.modify's write in place is undone with the outer update", () => {
    using realm = testRealm();
    const point = new Point(1, 2);
    const $holder = Box.make(realm, { point });
    const $other = Box.make(realm, { n: 0 });
    expect(
      codeOf(() =>
        Realm.update(realm, (_read, write) => {
          write.modify($other, (outer) => {
            outer.n = 1;
            write.modify($holder, (draft) => {
              draft.point.y = 7;
            });
          });
        }),
      ),
    ).toBe("sorus/modify-in-place");
    expect(point.y).toBe(2);
    expect(Realm.untracked(realm, (read) => read($other))).toEqual({ n: 0 });
  });
});
