import { expect, test } from "bun:test";
import { Context, Schema } from "effect";
import { Collection, Model, Realm, View } from "../src/index.ts";

class Catalog extends Context.Service<Catalog, Collection<number, number>>()("test/Catalog") {}

function restore(publish: boolean, restores = 1) {
  using realm = Realm.make();
  const items = Collection.make(realm, { keyOf: (value: number) => value });
  let comparisons = 0;
  const shared = new Map<string, ReturnType<typeof View.ordered<number, number>>>();

  class Item extends Model.Schema<Item>("Item")({
    catalog: Model.context(Catalog),
    $value: Model.boxField(Schema.Number),
  }) {
    readonly order = View.ordered(this.catalog, {
      compare: () => (left, right) => {
        comparisons++;
        return left - right;
      },
    });

    readonly published = (() => {
      if (publish) shared.set("order", this.order);
    })();
  }

  const context = Context.make(Catalog, items);
  Realm.update(realm, (_read, write) => write.upsert(items, 1));
  const held = Model.decode(realm, Item, context)({ value: 0 });
  shared.clear();
  for (let value = 1; value <= restores; value++) {
    Model.restore(realm, Item, context)(held, { value });
  }
  const before = comparisons;
  Realm.update(realm, (_read, write) => write.upsert(items, 2));
  const published = shared.get("order");
  const status = published === undefined ? undefined : View.status(published);
  const keys =
    published === undefined || status === "disposed"
      ? undefined
      : Realm.untracked(realm, (read) => read(published.keys));
  const value = Realm.untracked(realm, (read) => read(held.$value));
  const count = comparisons - before;
  return { value, status, keys, count };
}

test("known limitation: each restore leaves a private temporary view registered", () => {
  // Without a restore, only the held view compares the inserted row. Each
  // temporary view compares it too. An ownership API should let those views
  // stop, leaving one comparison after any number of restores.
  for (const restores of [0, 1, 3]) {
    const { value, count } = restore(false, restores);
    expect({ restores, value, count }).toEqual({ restores, value: restores, count: restores + 1 });
  }
});

test("the same restore keeps a view published through a closure", () => {
  // Publishing changes ownership without changing the writes that restore sees.
  expect(restore(true)).toEqual({ value: 1, status: "open", keys: [1, 2], count: 2 });
});
