import { expect, test } from "bun:test";
import {
  type DerivedNode,
  dependenciesOf,
  Graph,
  observerCount,
  Reaction,
  readCell,
  readDerived,
  writeCell,
} from "../src/graph.ts";
import { expectAtRest } from "./rest.ts";

// Each peek changes which closing read the run drops. Together they
// leave a linked path from fallback through sum and other to fallback.
function ring(withReaction = false) {
  const graph = new Graph();
  const enabled = graph.cell(true);
  const input = graph.cell(4);
  let sum: DerivedNode<number>;
  const fallback: DerivedNode<number> = graph.derived(() => {
    try {
      return readDerived(sum);
    } catch {
      return -1;
    }
  });
  const other = graph.derived(() => readDerived(fallback) % 3);
  const row = graph.derived(() => readCell(input) % 3);
  const outer = graph.derived(() => readDerived(sum) * 10 + 1);
  sum = graph.derived(() => readDerived(row) + readDerived(fallback) + readDerived(other));
  const members = [fallback, sum, other, row];
  const events: string[] = [];
  graph.onObserved(input, () => {
    events.push("start");
    return () => events.push("stop");
  });
  const stop = graph.watch(() => (readCell(enabled) ? readDerived(fallback) % 3 : 0));
  const reaction = new Reaction(graph, () => {});
  if (withReaction) {
    expect(() => reaction.track(() => readDerived(fallback))).toThrow(/cycle/);
    reaction.activate();
  }
  readDerived(outer);
  readDerived(fallback);
  expect(members.map(observerCount)).toEqual([withReaction ? 3 : 2, 1, 1, 1]);
  expectAtRest(graph);
  events.length = 0;
  return { graph, input, enabled, reaction, members, events, stop };
}

test("the last watch releases a ring and preserves its read lists", () => {
  const { graph, input, members, events, stop } = ring();
  const reads = members.map(dependenciesOf);
  stop();
  stop();
  expect(members.map(observerCount)).toEqual([0, 0, 0, 0]);
  expect(observerCount(input)).toBe(0);
  expect(events).toEqual(["stop"]);
  for (const [index, node] of members.entries()) {
    const after = dependenciesOf(node);
    expect(reads[index]?.length).toBe(after.length);
    for (const [place, source] of after.entries()) expect(reads[index]?.[place]).toBe(source);
  }
  expectAtRest(graph);
});

test("a branch change releases only the inputs the ring owned", () => {
  const { graph, input, enabled, members, events, stop } = ring();
  const hold = graph.watch(input);
  writeCell(enabled, false);
  expect(members.map(observerCount)).toEqual([0, 0, 0, 0]);
  expect(observerCount(input)).toBe(1);
  expect(events).toEqual([]);
  stop();
  hold();
  expect(events).toEqual(["stop"]);
  expectAtRest(graph);
});

test("an active reaction keeps a second path to the ring until deactivation", () => {
  const { graph, input, members, reaction, stop } = ring(true);
  stop();
  expect(members.map(observerCount)).toEqual([2, 1, 1, 1]);
  expectAtRest(graph);
  reaction.deactivate();
  expect(observerCount(input)).toBe(0);
  expectAtRest(graph);
  reaction.activate();
  expectAtRest(graph);
  reaction.deactivate();
  expect(observerCount(input)).toBe(0);
  expectAtRest(graph);
});

test("a failed watch inside a batch cannot start hooks through a ring", () => {
  const graph = new Graph();
  const input = graph.cell(1);
  let root: DerivedNode<number>;
  const next: DerivedNode<number> = graph.derived(() => readDerived(root) + 1);
  const row = graph.derived(() => 4 + readCell(input));
  const even = graph.derived(() =>
    readDerived(next) % 2 === 0 ? readDerived(next) : readCell(input),
  );
  const copy = graph.derived(() => readDerived(row));
  const choice = graph.derived(() => (readDerived(even) % 2 === 0 ? readDerived(copy) : 4));
  root = graph.derived(() =>
    readDerived(copy) % 2 === 0 ? readDerived(next) : readDerived(choice),
  );
  let starts = 0;
  graph.onObserved(input, () => {
    starts++;
  });
  expect(() => graph.watch(() => readDerived(root))).toThrow(/cycle/);
  graph.batch(() => {
    writeCell(input, 0);
    expect(() => graph.batch(() => graph.watch(() => readDerived(next)))).toThrow(/cycle/);
  });
  expect(starts).toBe(0);
  expect(observerCount(input)).toBe(0);
  expectAtRest(graph);
});

test("an unrelated cycle cannot make a shared chain walk every suffix", () => {
  const graph = new Graph();
  const loop: DerivedNode<number> = graph.derived(() => readDerived(loop));
  expect(() => readDerived(loop)).toThrow(/cycle/);
  const head = graph.derived(() => 1);
  let tail = head;
  const levels = [head];
  const depth = 256;
  let visits = 0;
  for (let index = 0; index < depth; index++) {
    const previous = tail;
    tail = graph.derived(() => readDerived(previous) + readDerived(head));
    readDerived(tail);
    levels.push(tail);
  }
  for (const node of levels) {
    let first = node.observersHead;
    Object.defineProperty(node, "observersHead", {
      configurable: true,
      get() {
        visits++;
        return first;
      },
      set(value: typeof first) {
        first = value;
      },
    });
  }
  const hold = graph.watch(tail);
  expect(visits).toBeLessThan(4 * depth);
  const stops = levels.map((node) => graph.watch(node));
  visits = 0;
  for (const stop of stops.reverse()) stop();
  expect(visits).toBeLessThan(4 * depth);
  expect(readDerived(tail)).toBe(depth + 1);
  hold();
  expect(observerCount(head)).toBe(0);
  expectAtRest(graph);
});
