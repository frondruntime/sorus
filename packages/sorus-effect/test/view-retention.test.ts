import { expect, test } from "bun:test";
import { testRealm, held as usingStop } from "@frondruntime/sorus/testing";
import { Context, Schema, SchemaTransformation } from "effect";
import { Collection, Computed, Model, Realm, Source, View } from "../src/index.ts";

const iterations = 500;

class Row extends Model.Schema<Row>("RetentionRow")({
  id: Schema.Number,
  $value: Model.boxField(Schema.Number),
}) {
  readonly $doubled = Computed.make(this.realm, (read) => 2 * read(this.$value));
}

class List extends Model.Schema<List>("RetentionList")({
  $rows: Model.collectionField(Row, { keyOf: (row) => row.id }),
}) {}

class ViewedList extends Model.Schema<ViewedList>("RetentionViewedList")({
  $rows: Model.collectionField(Row, { keyOf: (row) => row.id }),
}) {
  private readonly direction = 1;
  readonly ordered = View.ordered(this.$rows, {
    compare: () => (left, right) => this.direction * (left.id - right.id),
  });
}

class NestedRow extends Model.Schema<NestedRow>("RetentionNestedRow")({
  id: Schema.Number,
  $children: Model.collectionField(Row, { keyOf: (row) => row.id }),
}) {
  readonly ordered = View.ordered(this.$children, {
    compare: () => (left, right) => left.id - right.id,
  });
}

class NestedList extends Model.Schema<NestedList>("RetentionNestedList")({
  $rows: Model.collectionField(NestedRow, { keyOf: (row) => row.id }),
}) {}

const input = (id: number) => ({ rows: [{ id, value: id }] });
const nestedInput = (id: number) => ({ rows: [{ id, children: input(id).rows }] });

const collect = async () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    await Bun.sleep(1);
    Bun.gc(true);
  }
};

const alive = (references: ReadonlyArray<WeakRef<object>>) =>
  references.filter((reference) => reference.deref() !== undefined).length;

const captureRow = (list: List | ViewedList, id: number) => {
  const row = Realm.untracked(list.realm, (read) => read.row(list.$rows, id));
  if (row === undefined) throw new Error("Missing restored row");
  expect(Source.peek(row.$doubled)).toBe(2 * id);
  return new WeakRef(row);
};

test("Model.restore releases replaced rows even when the decoded root constructs a view", async () => {
  using realm = Realm.make();
  const list = Model.decode(realm, ViewedList)(input(-1));
  const restore = Model.restore(realm, ViewedList);
  const rows = Array.from({ length: iterations }, (_, id) => {
    restore(list, input(id));
    return captureRow(list, id);
  });

  await collect();
  expect(alive(rows)).toBe(1);
  expect(Source.peek(list.ordered.keys)).toEqual([iterations - 1]);
});

test("Model.restore releases replaced rows with computed values", async () => {
  using realm = Realm.make();
  const list = Model.decode(realm, List)(input(-1));
  const restore = Model.restore(realm, List);
  const rows = Array.from({ length: iterations }, (_, id) => {
    restore(list, input(id));
    return captureRow(list, id);
  });

  await collect();
  expect(alive(rows)).toBe(1);
  expect(rows.at(-1)?.deref()).toBeDefined();
  expect(Source.peek(list.$rows.keys)).toEqual([iterations - 1]);
});

for (const disposeView of [true, false]) {
  test(`write.restore releases decoded roots and replaced rows (view disposed: ${disposeView})`, async () => {
    using realm = Realm.make();
    const decode = Model.decode(realm, ViewedList);
    const list = decode(input(-1));
    const references = Array.from({ length: iterations }, (_, id) => {
      const decoded = decode(input(id));
      if (disposeView) View.dispose(decoded.ordered);
      Realm.update(realm, (_, write) => write.restore(list, decoded));
      return { root: new WeakRef(decoded), row: captureRow(list, id) };
    });

    await collect();
    expect({
      roots: alive(references.map(({ root }) => root)),
      rows: alive(references.map(({ row }) => row)),
    }).toEqual({ roots: 0, rows: 1 });
    expect(Source.peek(list.ordered.keys)).toEqual([iterations - 1]);
  });
}

test("replaced rows release the child collections and views they own", async () => {
  using realm = Realm.make();
  const decode = Model.decode(realm, NestedList);
  const list = decode(nestedInput(-1));
  const restore = Model.restore(realm, NestedList);
  const references = Array.from({ length: iterations }, (_, id) => {
    restore(list, nestedInput(id));
    const row = Realm.untracked(realm, (read) => read.row(list.$rows, id));
    if (row === undefined) throw new Error("Missing restored row");
    return { collection: new WeakRef(row.$children), view: new WeakRef(row.ordered) };
  });

  await collect();
  expect({
    collections: alive(references.map(({ collection }) => collection)),
    views: alive(references.map(({ view }) => view)),
  }).toEqual({ collections: 1, views: 1 });
  expect(Source.peek(list.$rows.keys)).toEqual([iterations - 1]);
});

test("a row adopted by Model.restore keeps an open, updating view", async () => {
  using realm = Realm.make();
  const list = Model.decode(realm, NestedList)({ rows: [] });
  Model.restore(realm, NestedList)(list, nestedInput(1));

  await collect();
  const row = Realm.untracked(realm, (read) => read.row(list.$rows, 1));
  if (row === undefined) throw new Error("Missing adopted row");
  expect(View.status(row.ordered)).toBe("open");
  expect(Source.peek(row.ordered.keys)).toEqual([1]);

  const child = Model.decode(realm, Row)({ id: 2, value: 2 });
  Realm.update(realm, (_, write) => write.upsert(row.$children, child));
  expect(Source.peek(row.ordered.keys)).toEqual([1, 2]);
});

type CatalogRow = { readonly id: number };

class Catalog extends Context.Service<
  Catalog,
  {
    readonly items: Collection<number, CatalogRow>;
    readonly compare: (left: CatalogRow, right: CatalogRow) => number;
  }
>()("ViewRetentionCatalog") {}

const catalogIn = (realm: Realm) => {
  const items = Collection.make(realm, { keyOf: (row: CatalogRow) => row.id });
  let comparisons = 0;
  const context = Context.make(Catalog, {
    items,
    compare: (left, right) => {
      comparisons++;
      return left.id - right.id;
    },
  });
  Realm.update(realm, (_, write) => write.upsert(items, { id: 1 }));
  return { items, context, comparisons: () => comparisons };
};

class CatalogView extends Model.Schema<CatalogView>("RetentionCatalogView")({
  id: Schema.Number,
  catalog: Model.context(Catalog),
  $value: Model.boxField(Schema.Number),
}) {
  readonly ordered = View.ordered(this.catalog.items, { compare: () => this.catalog.compare });
}

class CatalogViews extends Model.Schema<CatalogViews>("RetentionCatalogViews")({
  catalog: Model.context(Catalog),
  $rows: Model.collectionField(CatalogView, { keyOf: (row) => row.id }),
}) {
  readonly grouped = View.grouped(this.catalog.items, { groupOf: () => "all" });
  readonly totals = View.totals(this.catalog.items, {
    project: (row) => ({ group: "all", value: row.id }),
    arithmetic: {
      zero: 0,
      add: (left, right) => left + right,
      subtract: (left, right) => left - right,
    },
  });
}

const disposeCatalogViews = (model: CatalogViews) => {
  View.dispose(model.grouped);
  View.dispose(model.totals);
  for (const row of Source.peek(model.$rows.rows)) View.dispose(row.ordered);
};

test("300 restores leave one registration and one comparison on the next insert", () => {
  using realm = testRealm();
  const catalog = catalogIn(realm);
  const held = Model.decode(realm, CatalogView, catalog.context)({ id: 1, value: -1 });
  const restore = Model.restore(realm, CatalogView, catalog.context);
  for (let value = 0; value < 300; value++) restore(held, { id: 1, value });

  const before = catalog.comparisons();
  Realm.update(realm, (_, write) => write.upsert(catalog.items, { id: 2 }));
  const comparisons = catalog.comparisons() - before;
  expect(Source.peek(held.$value)).toBe(299);
  expect(Source.peek(held.ordered.keys)).toEqual([1, 2]);
  View.dispose(held.ordered);
  expect(comparisons).toBe(1);
});

test("testRealm closes after disposing the held views of all three kinds", () => {
  using realm = testRealm();
  const catalog = catalogIn(realm);
  const held = Model.decode(realm, CatalogViews, catalog.context)({ rows: [{ id: 1, value: 1 }] });
  const row = Source.peek(held.$rows.rows)[0];
  if (row === undefined) throw new Error("missing held row");
  Model.restore(realm, CatalogViews, catalog.context)(held, { rows: [{ id: 1, value: 2 }] });

  Realm.update(realm, (_, write) => write.upsert(catalog.items, { id: 2 }));
  expect(Source.peek(held.$rows.rows)).toEqual([row]);
  expect(Source.peek(held.grouped.group("all"))).toEqual([1, 2]);
  expect(Source.peek(held.totals.group("all"))).toEqual({ count: 2, total: 3 });
  disposeCatalogViews(held);
});

class CatalogHandle {
  readonly #model: CatalogView;

  constructor(model: CatalogView) {
    this.#model = model;
  }

  get model(): CatalogView {
    return this.#model;
  }
}

const handleSchema = CatalogView.pipe(
  Schema.decodeTo(
    Schema.instanceOf(CatalogHandle),
    SchemaTransformation.transform({
      decode: (model) => new CatalogHandle(model),
      encode: (handle) => handle.model,
    }),
  ),
);

class BoxedView extends Model.Schema<BoxedView>("RetentionBoxedView")({
  $direct: Model.boxField(CatalogView),
  $wrapped: Model.boxField(handleSchema),
}) {}

test("models adopted through boxes and aliases to previous box values keep updating", () => {
  using realm = testRealm();
  const catalog = catalogIn(realm);
  const held = Model.decode(
    realm,
    BoxedView,
    catalog.context,
  )({
    direct: { id: 1, value: 1 },
    wrapped: { id: 2, value: 2 },
  });
  const previous = [Source.peek(held.$direct), Source.peek(held.$wrapped).model];
  Model.restore(
    realm,
    BoxedView,
    catalog.context,
  )(held, {
    direct: { id: 3, value: 3 },
    wrapped: { id: 4, value: 4 },
  });
  const adopted = [Source.peek(held.$direct), Source.peek(held.$wrapped).model];
  expect(adopted.map((model) => model.id)).toEqual([3, 4]);

  Realm.update(realm, (_, write) => write.upsert(catalog.items, { id: 2 }));
  for (const model of [...previous, ...adopted]) {
    expect(View.status(model.ordered)).toBe("open");
    expect(Source.peek(model.ordered.keys)).toEqual([1, 2]);
    View.dispose(model.ordered);
  }
});

test("write.restore leaves the caller's decoded instance and its view open", () => {
  using realm = testRealm();
  const catalog = catalogIn(realm);
  const decode = Model.decode(realm, CatalogView, catalog.context);
  const held = decode({ id: 1, value: 1 });
  const decoded = decode({ id: 1, value: 2 });
  Realm.update(realm, (_, write) => write.restore(held, decoded));
  Realm.update(realm, (_, write) => write.upsert(catalog.items, { id: 2 }));

  expect(Source.peek(held.$value)).toBe(2);
  expect(View.status(decoded.ordered)).toBe("open");
  expect(Source.peek(decoded.ordered.keys)).toEqual([1, 2]);
  View.dispose(decoded.ordered);
  View.dispose(held.ordered);
});

test("the enclosing rollback stops even the decoded rows that restore adopted", () => {
  using realm = testRealm();
  const catalog = catalogIn(realm);
  const held = Model.decode(realm, CatalogViews, catalog.context)({ rows: [{ id: 1, value: 1 }] });
  const restore = Model.restore(realm, CatalogViews, catalog.context);
  const original = Source.peek(held.$rows.rows);
  let adopted: CatalogView | undefined;

  expect(() =>
    Realm.update(realm, (read) => {
      restore(held, {
        rows: [
          { id: 1, value: 2 },
          { id: 2, value: 2 },
        ],
      });
      adopted = read.row(held.$rows, 2);
      if (adopted === undefined) throw new Error("missing adopted row");
      expect(View.status(adopted.ordered)).toBe("open");
      throw new Error("rollback");
    }),
  ).toThrow("rollback");
  expect(Source.peek(held.$rows.rows)).toEqual(original);
  if (adopted === undefined) throw new Error("missing adopted row");
  expect(View.status(adopted.ordered)).toBe("disposed");
  disposeCatalogViews(held);
});

class FailableView extends Model.Schema<FailableView>("RetentionFailableView")({
  id: Schema.Number,
  catalog: Model.context(Catalog),
  $row: Model.boxField(CatalogView),
}) {
  readonly grouped = View.grouped(this.catalog.items, { groupOf: () => "all" });
  readonly ready = this.check();

  private check(): true {
    if (this.id === 2) throw new Error("constructor failed");
    return true;
  }
}

for (const enclosingUpdate of [false, true]) {
  test(`failed restore releases constructed views (enclosing update: ${enclosingUpdate})`, () => {
    using realm = testRealm();
    const catalog = catalogIn(realm);
    const held = Model.decode(
      realm,
      FailableView,
      catalog.context,
    )({ id: 1, row: { id: 1, value: 1 } });
    const original = Source.peek(held.$row);
    const restore = Model.restore(realm, FailableView, catalog.context);
    const attempt = () => {
      expect(() => restore(held, { id: 2, row: { id: 2, value: 2 } })).toThrow(
        "constructor failed",
      );
      expect(() => restore(held, { id: 3, row: { id: 3, value: 3 } })).toThrow("plain field");
      return undefined;
    };
    try {
      if (enclosingUpdate) Realm.update(realm, attempt);
      else attempt();
      expect(Source.peek(held.$row)).toBe(original);
    } finally {
      View.dispose(held.grouped);
      View.dispose(original.ordered);
    }
  });
}

test("nested Model.restore keeps each construction's views separate", () => {
  using realm = testRealm();
  const catalog = catalogIn(realm);
  const decode = Model.decode(realm, CatalogView, catalog.context);
  const inner = decode({ id: 1, value: 1 });
  const restoreInner = Model.restore(realm, CatalogView, catalog.context);
  let adopted: CatalogView | undefined;

  class Outer extends Model.Schema<Outer>("RetentionOuter")({
    catalog: Model.context(Catalog),
    $runInner: Model.boxField(Schema.Boolean),
  }) {
    readonly ordered = View.ordered(this.catalog.items, { compare: () => this.catalog.compare });
    readonly adopted = Source.peek(this.$runInner) ? this.adoptAfterRestore() : undefined;
    readonly grouped = View.grouped(this.catalog.items, { groupOf: () => "all" });

    private adoptAfterRestore() {
      restoreInner(inner, { id: 1, value: 2 });
      adopted = CatalogView.make({
        id: 2,
        value: 2,
        realm,
        catalog: Context.get(catalog.context, Catalog),
      });
    }
  }

  const held = Model.decode(realm, Outer, catalog.context)({ runInner: false });
  Model.restore(realm, Outer, catalog.context)(held, { runInner: true });

  expect(Source.peek(inner.$value)).toBe(2);
  if (adopted === undefined) throw new Error("missing nested model");
  Realm.update(realm, (_, write) => write.upsert(catalog.items, { id: 2 }));
  expect(Source.peek(adopted.ordered.keys)).toEqual([1, 2]);
  View.dispose(adopted.ordered);
  View.dispose(inner.ordered);
  View.dispose(held.ordered);
  View.dispose(held.grouped);
});

test("rolling back a restore stops decoded views over a collection in another realm", () => {
  using catalogRealm = testRealm();
  using modelRealm = testRealm();
  const catalog = catalogIn(catalogRealm);
  const held = Model.decode(modelRealm, CatalogViews, catalog.context)({ rows: [] });
  const restore = Model.restore(modelRealm, CatalogViews, catalog.context);
  let adopted: CatalogView | undefined;

  expect(() =>
    Realm.update(modelRealm, (read) => {
      restore(held, { rows: [{ id: 1, value: 1 }] });
      adopted = read.row(held.$rows, 1);
      throw new Error("rollback");
    }),
  ).toThrow("rollback");
  try {
    if (adopted === undefined) throw new Error("missing adopted row");
    expect(View.status(adopted.ordered)).toBe("disposed");
    expect(Source.peek(held.$rows.rows)).toEqual([]);
  } finally {
    disposeCatalogViews(held);
  }
});

test("an adopted view stays open after a watcher throws during a committed restore", () => {
  using realm = testRealm({
    onError: (error) => {
      throw error;
    },
  });
  const catalog = catalogIn(realm);
  const held = Model.decode(realm, CatalogViews, catalog.context)({ rows: [] });
  const restore = Model.restore(realm, CatalogViews, catalog.context);

  using _watch = usingStop(
    Realm.watch(
      realm,
      (read) => read(held.$rows.keys),
      () => {
        throw new Error("watch failed");
      },
    ),
  );
  expect(() => restore(held, { rows: [{ id: 1, value: 1 }] })).toThrow("watch failed");

  try {
    const adopted = Source.peek(held.$rows.rows)[0];
    if (adopted === undefined) throw new Error("missing adopted row");
    Realm.update(realm, (_, write) => write.upsert(catalog.items, { id: 2 }));
    expect(Source.peek(adopted.ordered.keys)).toEqual([1, 2]);
  } finally {
    disposeCatalogViews(held);
  }
});

test("an aliased held row removed by restore keeps its view over the catalog", () => {
  using realm = testRealm();
  const catalog = catalogIn(realm);
  const held = Model.decode(realm, CatalogViews, catalog.context)({ rows: [{ id: 1, value: 1 }] });
  const removed = Source.peek(held.$rows.rows)[0];
  if (removed === undefined) throw new Error("missing held row");
  try {
    Model.restore(realm, CatalogViews, catalog.context)(held, { rows: [] });
    Realm.update(realm, (_, write) => write.upsert(catalog.items, { id: 2 }));
    expect(Source.peek(held.$rows.rows)).toEqual([]);
    expect(Source.peek(removed.ordered.keys)).toEqual([1, 2]);
  } finally {
    View.dispose(removed.ordered);
    disposeCatalogViews(held);
  }
});
