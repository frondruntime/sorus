import { expect, test } from "bun:test";
import {
  type DerivedNode,
  dependenciesOf,
  Graph,
  observerCount,
  readCell,
  readDerived,
  writeCell,
} from "../src/graph.ts";
import { expectAtRest } from "./rest.ts";

function loop(length: number, initial: number) {
  const reports: unknown[] = [];
  const graph = new Graph((error) => {
    reports.push(error);
  });
  const input = graph.cell(initial);
  let tail: DerivedNode<number>;
  const root: DerivedNode<number> = graph.derived(() => readCell(input) || readDerived(tail));
  tail = root;
  for (let index = 1; index < length; index++) {
    const previous = tail;
    tail = graph.derived(() => readDerived(previous));
  }
  const forward = graph.derived(() => readDerived(root));
  return { graph, input, root, forward, reports };
}

test("a failed forwarder throws on each retry within one walk", () => {
  const { graph, input, forward } = loop(2, 0);
  const retry = graph.derived(() => {
    try {
      return readDerived(forward);
    } catch {
      return readDerived(forward);
    }
  });
  expect(() => readDerived(retry)).toThrow(/cycle/);
  writeCell(input, 42);
  expect(readDerived(retry)).toBe(42);
  expectAtRest(graph);
});

test("a self-read cannot keep an input alive after the only watch stops", () => {
  const { graph, input, root } = loop(1, 1);
  let live = 0;
  graph.onObserved(input, () => {
    live++;
    return () => {
      live--;
    };
  });
  const stop = graph.watch(() => readDerived(root));
  writeCell(input, 0);
  expect(live).toBe(1);
  stop();
  expect([observerCount(root), observerCount(input), live]).toEqual([0, 0, 0]);
  expectAtRest(graph);
});

test("only the closing link is removed when the error reaches a forwarder", () => {
  const { graph, input, root, forward, reports } = loop(2, 1);
  const seen: number[] = [];
  const stop = graph.watch(() => {
    seen.push(readDerived(forward));
  });
  writeCell(input, 0);
  expect(reports).toHaveLength(1);
  expect(dependenciesOf(forward)).toEqual([root]);
  writeCell(input, 2);
  writeCell(input, 3);
  expect(seen).toEqual([1, 2, 3]);
  stop();
  expect(observerCount(input)).toBe(0);
  expectAtRest(graph);
});

test("a caught cycle may yield undefined, even when read twice", () => {
  const { graph, root, input } = loop(1, 0);
  const fallback = graph.derived(() => {
    try {
      return readDerived(root);
    } catch {
      return undefined;
    }
  });
  const pair = graph.derived(() => [readDerived(fallback), readDerived(fallback)]);
  expect(readDerived(pair)).toEqual([undefined, undefined]);
  writeCell(input, 2);
  expect(readDerived(pair)).toEqual([2, 2]);
  expectAtRest(graph);
});

test("a caught origin lets an interrupted reader compute on its next read", () => {
  const graph = new Graph();
  let other: DerivedNode<number>;
  const origin: DerivedNode<number> = graph.derived(() => {
    try {
      return readDerived(other);
    } catch {
      return 4;
    }
  });
  other = graph.derived(() => readDerived(origin) + 1);
  const values = graph.derived(() => [readDerived(origin), readDerived(other)]);
  const seen: number[][] = [];
  const stop = graph.watch(() => {
    seen.push(readDerived(values));
  });
  expect(seen).toEqual([[4, 5]]);
  stop();
  expect([observerCount(origin), observerCount(other)]).toEqual([0, 0]);
  expectAtRest(graph);
});

test("a second peek can meet the cycle before the fallback runs", () => {
  const { graph, root, input } = loop(2, 0);
  let runs = 0;
  const fallback = graph.derived(() => {
    runs++;
    try {
      return readDerived(root);
    } catch {
      return -1;
    }
  });
  expect(readDerived(fallback)).toBe(-1);
  expect(() => readDerived(fallback)).toThrow(/cycle/);
  expect(runs).toBe(1);
  writeCell(input, 42);
  expect(readDerived(fallback)).toBe(42);
  expectAtRest(graph);
});

test("two independently repaired cycles can share a reader", () => {
  const graph = new Graph();
  const make = () => {
    const input = graph.cell(0);
    const root: DerivedNode<number> = graph.derived(() => readCell(input) || readDerived(root));
    const forwarded = graph.derived(() => readDerived(root));
    return { input, forwarded };
  };
  const left = make();
  const right = make();
  const either = (node: DerivedNode<number>) => {
    try {
      return readDerived(node);
    } catch {
      return -1;
    }
  };
  const seen: number[][] = [];
  const stop = graph.watch(() => {
    seen.push([either(left.forwarded), either(right.forwarded)]);
  });
  writeCell(left.input, 10);
  writeCell(right.input, 20);
  stop();
  expect(seen).toEqual([
    [-1, -1],
    [10, -1],
    [10, 20],
  ]);
  expect([observerCount(left.input), observerCount(right.input)]).toEqual([0, 0]);
  expectAtRest(graph);
});

test("switching away from an interrupted branch drops its observation", () => {
  const { graph, input, forward } = loop(2, 0);
  const enabled = graph.cell(true);
  const other = graph.cell(5);
  const seen: number[] = [];
  const stop = graph.watch(() => {
    try {
      seen.push(readCell(enabled) ? readDerived(forward) : readCell(other));
    } catch {
      seen.push(-1);
    }
  });
  writeCell(enabled, false);
  expect(observerCount(input)).toBe(0);
  writeCell(input, 7);
  writeCell(other, 6);
  writeCell(enabled, true);
  stop();
  expect(seen).toEqual([-1, 5, 6, 7]);
  expectAtRest(graph);
});

test("an input can change within one walk after a forwarded error", () => {
  const { graph, input, forward } = loop(2, 0);
  const seen: number[] = [];
  const stop = graph.watch(() => {
    try {
      seen.push(readDerived(forward));
    } catch {
      writeCell(input, 9);
      seen.push(readDerived(forward));
    }
  });
  stop();
  expect(seen[0]).toBe(9);
  expectAtRest(graph);
});
