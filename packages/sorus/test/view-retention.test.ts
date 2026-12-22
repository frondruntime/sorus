import { expect, test } from "bun:test";
import { Collection, Realm, Source, Stage, View } from "../src/index.ts";
import { testRealm } from "../src/testing/index.ts";

const collect = async () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    await Bun.sleep(1);
    Bun.gc(true);
  }
};

const makeCollection = (realm: Realm) =>
  Collection.make(realm, { keyOf: (row: { id: number }) => row.id });

const makeView = (collection: ReturnType<typeof makeCollection>) =>
  View.ordered(collection, { compare: () => (left, right) => left.id - right.id });

test("a failed view registration leaves no row listener", () => {
  using realm = Realm.make();
  const collection = makeCollection(realm);
  const failure = new Error("Could not register the view");
  const WeakReference = globalThis.WeakRef;
  let reads = 0;
  try {
    globalThis.WeakRef = class<Target extends WeakKey> extends WeakReference<Target> {
      constructor(target: Target) {
        super(target);
        throw failure;
      }
    };
    expect(() =>
      View.ordered(collection, {
        compare: () => {
          reads++;
          return (left, right) => left.id - right.id;
        },
      }),
    ).toThrow(failure);
  } finally {
    globalThis.WeakRef = WeakReference;
  }

  Realm.update(realm, (_, write) => write.upsert(collection, { id: 1 }));
  expect(reads).toBe(0);
});

test("a dropped collection and its undisposed view are collectible in a live realm", async () => {
  using realm = Realm.make();
  const references = Array.from({ length: 500 }, () => {
    const collection = makeCollection(realm);
    const view = makeView(collection);
    return { collection: new WeakRef(collection), view: new WeakRef(view) };
  });

  await collect();
  expect({
    collections: references.filter(({ collection }) => collection.deref() !== undefined).length,
    views: references.filter(({ view }) => view.deref() !== undefined).length,
  }).toEqual({ collections: 0, views: 0 });
  expect(Realm.status(realm)).toBe("open");
});

test("a live collection updates its view after GC with only a weak view handle", async () => {
  using realm = Realm.make();
  const collection = makeCollection(realm);
  const reference = new WeakRef(makeView(collection));

  await collect();
  Realm.update(realm, (_, write) => write.upsert(collection, { id: 1 }));
  const view = reference.deref();
  if (view === undefined) throw new Error("The collection did not keep its view");
  expect(Source.peek(view.keys)).toEqual([1]);
});

test("a public row listener keeps its collection registered after GC", async () => {
  using realm = Realm.make();
  const heard: number[] = [];
  const reference = (() => {
    const collection = makeCollection(realm);
    Collection.onRowChange(collection, (change) => {
      heard.push(change.key);
    });
    return new WeakRef(collection);
  })();

  await collect();
  const collection = reference.deref();
  if (collection === undefined) throw new Error("The realm did not keep the row listener");
  Realm.update(realm, (_, write) => write.upsert(collection, { id: 1 }));
  expect(heard).toEqual([1]);
});

test("Realm.dispose stops live views in registration order, newest first", async () => {
  using realm = Realm.make();
  const first = makeView(makeCollection(realm));
  const second = makeView(makeCollection(realm));
  const seen: string[][] = [];
  Realm.autorun(realm, () => () => {
    seen.push([View.status(first), View.status(second), View.status(third), Stage.status(stage)]);
  });
  const stage = Stage.make(realm);
  const third = makeView(makeCollection(realm));
  Realm.autorun(realm, () => () => {
    seen.push([View.status(first), View.status(second), View.status(third), Stage.status(stage)]);
  });

  await collect();
  Realm.dispose(realm);
  expect(seen).toEqual([
    ["open", "open", "open", "open"],
    ["open", "open", "disposed", "dropped"],
  ]);
  expect([View.status(first), View.status(second), View.status(third)]).toEqual([
    "disposed",
    "disposed",
    "disposed",
  ]);
  expect(Stage.status(stage)).toBe("dropped");
});

test("testRealm reports an undisposed view even when its owner is dropped before GC", async () => {
  const realm = testRealm();
  makeView(makeCollection(realm));

  await collect();
  expect(() => realm[Symbol.dispose]()).toThrow("View.ordered still running");
  expect(Realm.status(realm)).toBe("disposed");
});
