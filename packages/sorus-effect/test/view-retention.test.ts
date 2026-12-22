import { expect, test } from "bun:test";
import { Schema } from "effect";
import { Computed, Model, Realm, Source, View } from "../src/index.ts";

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
