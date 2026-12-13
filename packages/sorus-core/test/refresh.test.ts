import { expect, test } from "bun:test";
import {
  type DerivedNode,
  Graph,
  lastReason,
  readCell,
  readDerived,
  writeCell,
} from "../src/graph.ts";
import { expectAtRest } from "./rest.ts";

const chain = (graph: Graph, first: DerivedNode<number>, length: number) => {
  let tip = first;
  for (let index = 0; index < length; index++) {
    const input = tip;
    tip = graph.derived(() => readDerived(input) + 1);
  }
  return tip;
};

test("a nested walk returns to its own root while the outer walk waits", () => {
  const graph = new Graph();
  const input = graph.cell(0);
  const inner = chain(
    graph,
    graph.derived(() => readCell(input)),
    400,
  );
  const outer = chain(
    graph,
    graph.derived(() => readCell(input) + readDerived(inner)),
    400,
  );
  const parity = graph.derived(() => readDerived(outer) % 2);
  const extra = graph.cell(0);
  let runs = 0;
  const result = graph.derived(() => {
    runs++;
    return readDerived(parity) + readCell(extra);
  });
  expect(readDerived(result)).toBe(0);
  // The initial cold chain can restart at the depth limit.
  const initial = runs;
  writeCell(input, 1);
  expect(readDerived(result)).toBe(0);
  expect(readDerived(outer)).toBe(802);
  expect(runs).toBe(initial);
  expectAtRest(graph);
  graph.batch(() => {
    writeCell(input, 2);
    writeCell(extra, 7);
  });
  expect(readDerived(result)).toBe(7);
  expect(lastReason(result)).toBe(extra);
  expect(runs).toBe(initial + 1);
  expectAtRest(graph);
});

test("a cycle through a waiting parent clears both sides of the return path", () => {
  const graph = new Graph(() => {});
  const loop = graph.cell(false);
  const value = graph.cell(1);
  const leaf: DerivedNode<number> = graph.derived(() =>
    readCell(loop) ? readDerived(parent) : readCell(value),
  );
  const parent = chain(graph, leaf, 12);
  const root = chain(graph, parent, 12);
  expect(readDerived(root)).toBe(25);
  writeCell(loop, true);
  expect(() => readDerived(root)).toThrow(/cycle/);
  expectAtRest(graph);
  writeCell(value, 2);
  writeCell(loop, false);
  expect(readDerived(root)).toBe(26);
  expectAtRest(graph);
});

test("a waiting ancestor recovers even if its child's version stays equal", () => {
  const graph = new Graph();
  const loop = graph.cell(false);
  const leaf: DerivedNode<number> = graph.derived(() => (readCell(loop) ? readDerived(parent) : 1));
  const parent = chain(graph, leaf, 12);
  const root = chain(graph, parent, 12);
  expect(readDerived(root)).toBe(25);
  writeCell(loop, true);
  expect(() => readDerived(root)).toThrow(/cycle/);
  writeCell(loop, false);
  expect(readDerived(root)).toBe(25);
  expectAtRest(graph);
});
