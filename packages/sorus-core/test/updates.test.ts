import { expect, test } from "bun:test";
import {
  dependenciesOf,
  Graph,
  lastReason,
  observerCount,
  observersOf,
  readCell,
  readDerived,
  restoreCell,
  writeCell,
} from "../src/graph.ts";
import { expectAtRest } from "./rest.ts";

test("a box can gain its first observer during equality", () => {
  const graph = new Graph();
  const seen: number[] = [];
  let stop: (() => void) | undefined;
  const source = graph.cell(0, {
    equals: (a, b) => {
      stop ??= graph.watch(source, (value) => seen.push(value));
      return Object.is(a, b);
    },
  });
  const quiet = graph.cell(0);
  graph.batch(() => {
    writeCell(source, 1);
    writeCell(quiet, 2);
    expect(readCell(quiet)).toBe(2);
    expect(seen).toEqual([]);
  });
  expect(seen).toEqual([1]);
  stop?.();
  expectAtRest(graph);
});

test("moving the only stale edge preserves its observer position and later insertions", () => {
  const graph = new Graph();
  const swap = graph.cell(false);
  const first = graph.cell(1);
  const last = graph.cell(2, { label: "last" });
  const extra = graph.cell(3);
  const value = graph.derived(() =>
    readCell(swap)
      ? readCell(last) + readCell(first) + readCell(extra)
      : readCell(first) + readCell(last),
  );
  const seen: number[] = [];
  const stop = graph.watch(value, (next) => seen.push(next));
  const other = graph.watch(last);
  const edge = last.observersHead;
  expect(last.label).toBe("last");
  writeCell(swap, true);
  expect(last.observersHead).toBe(edge);
  expect(dependenciesOf(value)).toEqual([swap, last, first, extra]);
  expect(observerCount(last)).toBe(2);
  writeCell(extra, 9);
  writeCell(swap, false);
  expect(seen).toEqual([6, 12, 3]);
  expect(observerCount(extra)).toBe(0);
  expectAtRest(graph);
  other();
  stop();
  expectAtRest(graph);
});

test("a branch switch releases both endpoints before another observer reuses the edge", () => {
  const graph = new Graph();
  const first = graph.cell(true);
  const second = graph.cell(true);
  const shared = graph.cell(1);
  const left = graph.cell(2);
  const right = graph.cell(3);
  const a = graph.derived(() => (readCell(first) ? readCell(shared) : readCell(left)));
  const b = graph.derived(() => (readCell(second) ? readCell(shared) : readCell(right)));
  const seen: number[] = [];
  const stopA = graph.watch(
    () => readDerived(a),
    (value) => seen.push(value),
  );
  const stopB = graph.watch(
    () => readDerived(b),
    (value) => seen.push(value),
  );
  const old = a.dependenciesHead?.nextDependency;
  if (!old) throw new Error("missing branch");
  writeCell(first, false);
  expect(old.linked).toBe(false);
  expect(old.source).not.toBe(shared);
  expect(old.observer).not.toBe(a);
  expect(old.previousObserver).toBeUndefined();
  expect(old.nextObserver).toBeUndefined();
  expect(old.nextDependency).toBeUndefined();
  expect(observersOf(shared)).toEqual([b]);
  writeCell(second, false);
  expect(b.dependenciesHead?.nextDependency).toBe(old);
  expect(old.source).toBe(right);
  expect(old.observer).toBe(b);
  expect(old.linked).toBe(true);
  expect(observerCount(shared)).toBe(0);
  writeCell(shared, 10);
  writeCell(left, 4);
  writeCell(right, 5);
  expect(seen).toEqual([2, 3, 4, 5]);
  expectAtRest(graph);
  stopA();
  stopB();
  expectAtRest(graph);
});

test("alternating branches reuse two edges without disturbing the shared prefix", () => {
  const graph = new Graph();
  const flag = graph.cell(true);
  const left = graph.cell(1);
  const right = graph.cell(2);
  const result = graph.derived(() => (readCell(flag) ? readCell(left) : readCell(right)));
  const stop = graph.watch(result);
  const prefix = result.dependenciesHead;
  const tails = new Set();
  for (let turn = 0; turn < 100; turn++) {
    const enabled = turn % 2 === 0;
    writeCell(flag, enabled);
    expect(result.dependenciesHead).toBe(prefix);
    expect(dependenciesOf(result)).toEqual([flag, enabled ? left : right]);
    expect(readDerived(result)).toBe(enabled ? 1 : 2);
    tails.add(result.dependenciesHead?.nextDependency);
  }
  expect(tails.size).toBe(2);
  stop();
  expectAtRest(graph);
});

test("the first changed source in read order wins across a cell prefix and an equal derived value", () => {
  const graph = new Graph();
  const first = graph.cell(0);
  const middle = graph.cell(0);
  const input = graph.cell(0);
  const last = graph.cell(0);
  const parity = graph.derived(() => readCell(input) % 2);
  const sum = graph.derived(
    () => readCell(first) + readCell(middle) + readDerived(parity) + readCell(last),
  );
  const seen: number[] = [];
  const stop = graph.watch(
    () => readDerived(sum),
    (value) => seen.push(value),
  );
  graph.batch(() => {
    writeCell(last, 1);
    writeCell(input, 2);
  });
  expect(lastReason(sum)).toBe(last);
  graph.batch(() => {
    writeCell(last, 2);
    writeCell(input, 3);
    writeCell(middle, 1);
  });
  expect(lastReason(sum)).toBe(middle);
  graph.batch(() => {
    writeCell(last, 3);
    writeCell(input, 4);
  });
  expect(lastReason(sum)).toBe(parity);
  expect(seen).toEqual([1, 4]);
  stop();
  expectAtRest(graph);
});

test("a sole reader stays in mark order and a restored cell skips selection", () => {
  const graph = new Graph();
  const cell = graph.cell(0);
  const initial = cell.version;
  const a = graph.derived(() => readCell(cell) + 1);
  const b = graph.derived(() => readCell(cell) + 2);
  const events: string[] = [];
  const stopA = graph.watch(a, () => events.push("first"));
  const stopCell = graph.watch(
    () => {
      events.push("select");
      return readCell(cell);
    },
    () => events.push("cell"),
  );
  const stopB = graph.watch(b, () => events.push("last"));
  events.length = 0;
  graph.batch(() => {
    writeCell(cell, 1);
    restoreCell(cell, 0, initial);
  });
  expect(events).toEqual([]);
  writeCell(cell, 2);
  expect(events).toEqual(["first", "select", "cell", "last"]);
  stopA();
  stopCell();
  stopB();
  expectAtRest(graph);
});

test("extended validity leaves the public check and mark clocks intact", () => {
  const graph = new Graph();
  const input = graph.cell(1);
  const unrelated = graph.cell(0);
  const derived = graph.derived(() => readCell(input) * 2);
  expect([derived.checkedAt, derived.markedAt]).toEqual([-1, -1]);
  const stop = graph.watch(derived);
  for (let i = 1; i <= 3; i++) {
    writeCell(unrelated, i);
    expect(readDerived(derived)).toBe(2);
    expect([derived.checkedAt, derived.markedAt]).toEqual([graph.clock, -1]);
  }
  const previous = graph.clock;
  graph.batch(() => {
    writeCell(input, 5);
    expect([derived.checkedAt, derived.markedAt]).toEqual([previous, graph.clock]);
  });
  expect(readDerived(derived)).toBe(10);
  expect([derived.checkedAt, derived.markedAt]).toEqual([graph.clock, graph.clock]);
  stop();
  expectAtRest(graph);
});

test("discarding a wide branch releases the shared scratch array's slots", () => {
  const graph = new Graph();
  const cells = Array.from({ length: 10000 }, (_, index) => graph.cell(index));
  const flag = graph.cell(true);
  const stop = graph.watch(() => {
    if (readCell(flag)) for (const cell of cells) readCell(cell);
  });
  for (let i = 0; i < 2; i++) {
    writeCell(flag, false);
    expect(graph.markStack.length).toBeLessThan(cells.length);
    expect(cells.every((cell) => cell.observers === 0)).toBe(true);
    writeCell(flag, true);
    expect(cells.every((cell) => cell.observers === 1)).toBe(true);
  }
  stop();
  expectAtRest(graph);
});
