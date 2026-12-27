import { describe, expect, test } from "bun:test";
import { Atom, Box, Computed, Realm, Source } from "../src/index.ts";
import { keptWrite } from "./kept.ts";

/**
 * `Sorus.inspect`: a value's name, what it last read, how many observe it,
 * and, for a named value, why it last recomputed.
 */

describe("Sorus.inspect", () => {
  test("a named box reports its name and no dependencies", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2, { name: "price" });
    expect(Source.inspect($price)).toEqual({
      id: expect.any(Number),
      name: "price",
      realm: undefined,
      dependencies: [],
      dependencyIds: [],
      observers: 0,
      lastReason: undefined,
      stages: [],
    });
  });

  test("a value reports the name of its realm, when the realm has one", () => {
    const realm = Realm.make({ name: "quotes" });
    expect(Source.inspect(Box.make(realm, 2)).realm).toBe("quotes");
    expect(Source.inspect(Computed.make(realm, () => 1)).realm).toBe("quotes");
    expect(Source.inspect(Atom.make(realm)).realm).toBe("quotes");
  });

  test("a realm's name is a non-empty string", () => {
    expect(() => Realm.make({ name: "" })).toThrow("sorus: a name is a non-empty string");
  });

  test("an unnamed value has no name and records no reason", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2);
    const $double = Computed.make(realm, (read) => read($price) * 2);
    Realm.untracked(realm, (read) => read($double));
    Realm.update(realm, (_read, write) => {
      write($price, 3);
    });
    Realm.untracked(realm, (read) => read($double));
    expect(Source.inspect($price).name).toBeUndefined();
    expect(Source.inspect($double).name).toBeUndefined();
    expect(Source.inspect($double).lastReason).toBeUndefined();
  });

  test("dependencies are what the last run read, each once, in read order", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2, { name: "price" });
    const $count = Box.make(realm, 3);
    const $total = Computed.make(realm, (read) => read($price) * read($count) + read($price), {
      name: "total",
    });
    Realm.untracked(realm, (read) => read($total));
    expect(Source.inspect($total).dependencies).toEqual(["price", "<anonymous>"]);
  });

  test("a named computed value records why it last recomputed", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2, { name: "price" });
    const $count = Box.make(realm, 3);
    const $total = Computed.make(realm, (read) => read($price) * read($count), { name: "total" });
    expect(Source.inspect($total).lastReason).toBeUndefined();
    Realm.untracked(realm, (read) => read($total));
    expect(Source.inspect($total).lastReason).toBe("the first run");
    Realm.update(realm, (_read, write) => {
      write($price, 5);
    });
    Realm.untracked(realm, (read) => read($total));
    expect(Source.inspect($total).lastReason).toBe("price changed");
    Realm.update(realm, (_read, write) => {
      write($count, 4);
    });
    Realm.untracked(realm, (read) => read($total));
    expect(Source.inspect($total).lastReason).toBe("<anonymous> changed");
  });

  test("the reason names the computed value that changed upstream", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2);
    const $double = Computed.make(realm, (read) => read($price) * 2, { name: "double" });
    const $label = Computed.make(realm, (read) => `${read($double)}`, { name: "label" });
    Realm.untracked(realm, (read) => read($label));
    Realm.update(realm, (_read, write) => {
      write($price, 3);
    });
    Realm.untracked(realm, (read) => read($label));
    expect(Source.inspect($label).lastReason).toBe("double changed");
  });

  test("observers counts what observes the value now", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2, { name: "price" });
    const stopFirst = Realm.watch(
      realm,
      (read) => read($price),
      () => {},
      { name: "first" },
    );
    const stopSecond = Realm.watch(
      realm,
      (read) => read($price),
      () => {},
    );
    expect(Source.inspect($price).observers).toBe(2);
    stopFirst();
    expect(Source.inspect($price).observers).toBe(1);
    stopSecond();
    expect(Source.inspect($price).observers).toBe(0);
  });

  test("inspecting runs nothing: a stale value reports its last run", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2, { name: "price" });
    const $count = Box.make(realm, 3, { name: "count" });
    let runs = 0;
    const $total = Computed.make(
      realm,
      (read) => {
        runs++;
        return read($price) > 0 ? read($price) : read($count);
      },
      { name: "total" },
    );
    expect(Source.inspect($total).dependencies).toEqual([]);
    Realm.untracked(realm, (read) => read($total));
    Realm.update(realm, (_read, write) => {
      write($price, 0);
    });
    expect(Source.inspect($total)).toEqual({
      id: expect.any(Number),
      name: "total",
      realm: undefined,
      dependencies: ["price"],
      dependencyIds: expect.any(Array),
      observers: 0,
      lastReason: "the first run",
      stages: [],
    });
    expect(runs).toBe(1);
  });

  test("a named computed value is named in the error for a write while it computes", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2);
    const write = keptWrite(realm);
    const $bad = Computed.make(
      realm,
      () => {
        write($price, 3);
        return 1;
      },
      { name: "bad" },
    );
    expect(() => Realm.untracked(realm, (read) => read($bad))).toThrow(
      'sorus: the computed value "bad" cannot write while it computes',
    );
  });

  test("each computed value a named memo makes carries the name", () => {
    const realm = Realm.make();
    const $rate = Box.make(realm, 2, { name: "rate" });
    const $times = Computed.fn(realm, (read, amount: number) => amount * read($rate), {
      name: "times",
    });
    const $three = $times(3);
    Realm.untracked(realm, (read) => read($three));
    expect(Source.inspect($three)).toEqual({
      id: expect.any(Number),
      name: "times",
      realm: undefined,
      dependencies: ["rate"],
      dependencyIds: expect.any(Array),
      observers: 0,
      lastReason: "the first run",
      stages: [],
    });
  });

  test("an atom has no name and no dependencies", () => {
    const realm = Realm.make();
    const outside = Atom.make(realm);
    expect(Source.inspect(outside)).toEqual({
      id: expect.any(Number),
      name: undefined,
      realm: undefined,
      dependencies: [],
      dependencyIds: [],
      observers: 0,
      lastReason: undefined,
      stages: [],
    });
  });

  test("an unobserved atom read first is the reason, said as such", () => {
    const realm = Realm.make();
    const outside = Atom.make(realm);
    const $price = Box.make(realm, 2, { name: "price" });
    const $total = Computed.make(
      realm,
      (read) => {
        read(outside);
        return read($price) * 2;
      },
      { name: "total" },
    );
    Realm.untracked(realm, (read) => read($total));
    Realm.untracked(realm, (read) => read($total));
    expect(Source.inspect($total).lastReason).toBe(
      "<anonymous> is an atom nothing observes, so it counts as changed",
    );
    const stop = Realm.watch(
      realm,
      (read) => read($total),
      () => {},
    );
    Realm.update(realm, (_read, write) => {
      write($price, 3);
    });
    expect(Source.inspect($total).lastReason).toBe("price changed");
    stop();
  });

  test("an empty name throws", () => {
    const realm = Realm.make();
    expect(() => Box.make(realm, 2, { name: "" })).toThrow("sorus: a name is a non-empty string");
    expect(() => Computed.make(realm, () => 1, { name: "" })).toThrow(
      "sorus: a name is a non-empty string",
    );
  });

  test("anything else throws", () => {
    expect(() => Source.inspect({} as never)).toThrow(
      "sorus: Source.inspect needs a box, a computed value, or an atom",
    );
  });
});

describe("Source.inspect ids", () => {
  test("each value has a number id, the same on every inspection", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2);
    const $double = Computed.make(realm, (read) => read($price) * 2);
    const atom = Atom.make(realm);
    const ids = [$price, $double, atom].map((value) => Source.inspect(value).id);
    expect(ids.every((id) => Number.isInteger(id) && id > 0)).toBe(true);
    expect(new Set(ids).size).toBe(3);
    expect([$price, $double, atom].map((value) => Source.inspect(value).id)).toEqual(ids);
  });

  test("an id stays through writes, recomputes, and a stop of every observer", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2);
    const $double = Computed.make(realm, (read) => read($price) * 2);
    const before = [Source.inspect($price).id, Source.inspect($double).id];
    const stop = Realm.autorun(realm, (read) => {
      read($double);
    });
    Realm.update(realm, (_read, write) => {
      write($price, 3);
    });
    stop();
    expect([Source.inspect($price).id, Source.inspect($double).id]).toEqual(before);
  });

  test("an id is never given twice, across realms too", () => {
    const first = Realm.make();
    const second = Realm.make();
    const ids = new Set<number>();
    for (let index = 0; index < 50; index++) {
      ids.add(Source.inspect(Box.make(first, index)).id);
      ids.add(Source.inspect(Box.make(second, index)).id);
    }
    expect(ids.size).toBe(100);
  });

  test("dependencyIds are the ids of what the last run read, in the order of dependencies", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2, { name: "price" });
    const $count = Box.make(realm, 3);
    const $total = Computed.make(realm, (read) => read($price) * read($count) + read($price), {
      name: "total",
    });
    const $label = Computed.make(realm, (read) => `${read($total)}`);
    Realm.untracked(realm, (read) => read($label));
    const total = Source.inspect($total);
    expect(total.dependencies).toEqual(["price", "<anonymous>"]);
    expect(total.dependencyIds).toEqual([Source.inspect($price).id, Source.inspect($count).id]);
    expect(Source.inspect($label).dependencyIds).toEqual([total.id]);
  });

  test("a box, an atom, and a computed value that never ran report no dependencyIds", () => {
    const realm = Realm.make();
    const $price = Box.make(realm, 2);
    const $double = Computed.make(realm, (read) => read($price) * 2);
    expect(Source.inspect($price).dependencyIds).toEqual([]);
    expect(Source.inspect(Atom.make(realm)).dependencyIds).toEqual([]);
    expect(Source.inspect($double).dependencyIds).toEqual([]);
  });

  test("a dependency a caller does not hold still reports an id, and inspecting runs nothing", () => {
    const realm = Realm.make();
    let runs = 0;
    const $total = (() => {
      const $hidden = Box.make(realm, 2);
      return Computed.make(realm, (read) => {
        runs++;
        return read($hidden) + 1;
      });
    })();
    Realm.untracked(realm, (read) => read($total));
    const [hidden] = Source.inspect($total).dependencyIds;
    expect(Number.isInteger(hidden)).toBe(true);
    expect(hidden).not.toBe(Source.inspect($total).id);
    expect(runs).toBe(1);
  });
});
