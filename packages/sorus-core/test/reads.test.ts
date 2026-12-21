import { describe, expect, test } from "bun:test";
import {
  Graph,
  type Node,
  observerCount,
  readCell,
  readDerived,
  restoreCell,
  writeCell,
} from "../src/graph.ts";
import { captureReports } from "./reports.ts";
import { expectAtRest } from "./rest.ts";

type DependencyEdge = NonNullable<Node["cursor"]>;

/** Counts reads of the next dependency with a test-only accessor. */
const countEdgeTraversals = (edge: DependencyEdge, counted: { traversals: number }) => {
  let next = edge.nextDependency;
  Object.defineProperty(edge, "nextDependency", {
    configurable: true,
    get: () => {
      counted.traversals++;
      return next;
    },
    set: (value: typeof next) => {
      next = value;
    },
  });
  return next;
};

const countTraversals = (node: Node) => {
  const counted = { traversals: 0 };
  for (let edge = node.dependenciesHead; edge !== undefined; ) {
    edge = countEdgeTraversals(edge, counted);
  }
  return counted;
};

describe("observed cache validity", () => {
  test("fresh rows stay current across unrelated writes until the final release", () => {
    const graph = new Graph();
    const outside = graph.cell(0);
    const cells = Array.from({ length: 256 }, () => graph.cell(1));
    const rows = cells.map((cell) => graph.derived(() => readCell(cell) * 2));
    const sum = graph.derived(() => rows.reduce((total, row) => total + readDerived(row), 0));
    const seen: number[] = [];
    const stop = graph.watch(
      () => readDerived(sum),
      (value) => seen.push(value),
    );
    const second = graph.watch(() => readDerived(sum));
    writeCell(outside, 1);
    expect(readDerived(sum)).toBe(512);
    const counted = countTraversals(sum);
    second();
    for (let turn = 2; turn <= 12; turn++) {
      writeCell(outside, turn);
      expect(readDerived(sum)).toBe(512);
    }
    expect(counted.traversals).toBe(0);
    const last = cells.at(-1);
    if (!last) throw new Error("missing row");
    writeCell(last, 5);
    expect(seen).toEqual([520]);
    writeCell(outside, 13);
    expect(readDerived(sum)).toBe(520);
    stop();
    writeCell(last, 6);
    expect(readDerived(sum)).toBe(522);
    expectAtRest(graph);
  });

  test("a repeated write reaches a value validated between two writes in a batch", () => {
    const graph = new Graph();
    const input = graph.cell(1);
    const other = graph.cell(0);
    const doubled = graph.derived(() => readCell(input) * 2);
    const result = graph.derived(() => readDerived(doubled) + 1);
    const seen: number[] = [];
    const stop = graph.watch(
      () => readDerived(result),
      (value) => seen.push(value),
    );
    graph.batch(() => {
      writeCell(input, 2);
      expect(readDerived(result)).toBe(5);
      writeCell(other, 1);
      expect(readDerived(result)).toBe(5);
      writeCell(input, 3);
      expect(readDerived(result)).toBe(7);
      writeCell(input, 4);
    });
    expect(seen).toEqual([9]);
    stop();
    expectAtRest(graph);
  });

  test("a restore and a second write through a checked branch both reach its parent", () => {
    const graph = new Graph();
    const input = graph.cell(1);
    const initial = input.version;
    const row = graph.derived(() => readCell(input) % 2);
    const total = graph.derived(() => readDerived(row) + 10);
    const seen: number[] = [];
    const stop = graph.watch(
      () => readDerived(total),
      (value) => seen.push(value),
    );
    graph.batch(() => {
      writeCell(input, 2);
      restoreCell(input, 1, initial);
      expect(readDerived(total)).toBe(11);
      writeCell(input, 4);
      expect(readDerived(total)).toBe(10);
      restoreCell(input, 1, initial);
      expect(readDerived(total)).toBe(11);
    });
    expect(seen).toEqual([]);
    stop();
    expectAtRest(graph);
  });

  test("a fallback follows an errored input through rollback and recovery", () => {
    const graph = new Graph();
    const input = graph.cell(1);
    const initial = input.version;
    const broken = graph.cell(true);
    const row = graph.derived(() => {
      const value = readCell(input);
      if (readCell(broken)) throw new Error("offline");
      return value;
    });
    const result = graph.derived(() => {
      try {
        return readDerived(row);
      } catch {
        return -1;
      }
    });
    const seen: number[] = [];
    const stop = graph.watch(
      () => readDerived(result),
      (value) => seen.push(value),
    );
    graph.batch(() => {
      writeCell(input, 2);
      expect(readDerived(result)).toBe(-1);
      restoreCell(input, 1, initial);
    });
    writeCell(broken, false);
    expect(seen).toEqual([1]);
    stop();
    expectAtRest(graph);
  });
});

describe("wide nested reads", () => {
  test("dropping one tail read leaves the shared links in place", () => {
    const graph = new Graph();
    const branch = graph.cell(true);
    const extra = graph.cell(1);
    const cells = Array.from({ length: 128 }, () => graph.cell(1));
    const sum = graph.derived(() => {
      const include = readCell(branch);
      let total = 0;
      for (const cell of cells) total += readCell(cell);
      return include ? total + readCell(extra) : total;
    });
    const seen: number[] = [];
    const stop = graph.watch(
      () => readDerived(sum),
      (value) => seen.push(value),
    );
    const counted = countTraversals(sum);
    writeCell(branch, false);
    // One walk of the prefix, plus the branch and tail bookkeeping.
    expect(counted.traversals).toBeLessThanOrEqual(cells.length + 5);
    expect(observerCount(extra)).toBe(0);
    for (const cell of cells) expect(observerCount(cell)).toBe(1);
    writeCell(extra, 4);
    writeCell(branch, true);
    expect(seen).toEqual([128, 132]);
    stop();
    expectAtRest(graph);
  });

  test("switching and restoring one read reuses the shared tail during each run", () => {
    const graph = new Graph();
    const branch = graph.cell(false);
    const initial = branch.version;
    const left = graph.cell(1);
    const right = graph.cell(1);
    const cells = Array.from({ length: 128 }, () => graph.cell(1));
    const edges: DependencyEdge[] = [];
    let replacements = 0;
    const sum = graph.derived(() => {
      let total = readCell(readCell(branch) ? right : left);
      for (const [index, cell] of cells.entries()) {
        total += readCell(cell);
        // Reconciliation can restore the original edge after the run.
        const edge = graph.active?.cursor;
        if (!edge) throw new Error("missing edge");
        if (edges[index] === undefined) edges.push(edge);
        else if (edges[index] !== edge) replacements++;
      }
      return total;
    });
    const seen: number[] = [];
    const stop = graph.watch(
      () => readDerived(sum),
      (value) => seen.push(value),
    );
    graph.batch(() => {
      writeCell(branch, true);
      expect(readDerived(sum)).toBe(129);
      expect(observerCount(left)).toBe(0);
      expect(observerCount(right)).toBe(1);
      restoreCell(branch, false, initial);
      expect(readDerived(sum)).toBe(129);
    });
    expect(observerCount(left)).toBe(1);
    expect(observerCount(right)).toBe(0);
    expect(replacements).toBe(0);
    writeCell(right, 2);
    writeCell(left, 3);
    expect(seen).toEqual([131]);
    stop();
    for (const cell of cells) expect(observerCount(cell)).toBe(0);
    expectAtRest(graph);
  });

  test("a failed reordered run checks each nested read in linear work and keeps its unread tail", () => {
    const graph = new Graph(() => {});
    const width = 512;
    const order = graph.cell(false);
    const tail = graph.cell(0);
    const cells = Array.from({ length: width }, (_, index) => graph.cell(index));
    const backwards = cells.slice().reverse();
    const sum = graph.derived(() => {
      let total = Number(readCell(order));
      for (const cell of cells) total += readCell(cell);
      return total;
    });
    const counted = { traversals: 0 };
    const seen: number[] = [];
    let failing = false;
    const stop = graph.watch(() => {
      const reverse = readCell(order);
      let total = 0;
      for (const cell of reverse ? backwards : cells) {
        total += readCell(cell);
        if (failing) {
          const edge = graph.active?.cursor;
          if (!edge) throw new Error("missing edge");
          countEdgeTraversals(edge, counted);
        }
      }
      total += readDerived(sum);
      if (failing) throw new Error("reordered");
      seen.push(total + readCell(tail));
    });

    failing = true;
    writeCell(order, true);
    expect(counted.traversals).toBeGreaterThan(width);
    expect(counted.traversals).toBeLessThan(6 * width);
    expect(observerCount(tail)).toBe(1);
    for (const cell of cells) expect(observerCount(cell)).toBe(2);
    failing = false;
    writeCell(tail, 1);
    expect(seen).toEqual([width * (width - 1), width * (width - 1) + 2]);
    stop();
    expect(observerCount(tail)).toBe(0);
    for (const cell of cells) expect(observerCount(cell)).toBe(0);
    expectAtRest(graph);
  });

  test("keeps first computed-then-source reads within the growth budget", () => {
    const countFirstRead = (width: number): number => {
      const graph = new Graph();
      const rows = Array.from({ length: width }, (_, index) => {
        const source = graph.cell(index);
        return { source, derived: graph.derived(() => 2 * readCell(source)) };
      });
      const aggregate = graph.derived(() => {
        let total = 0;
        for (const { source, derived } of rows) total += readDerived(derived) + readCell(source);
        return total;
      });
      const counted = { traversals: 0 };
      const wrapped = new WeakSet<DependencyEdge>();
      let cursor = aggregate.cursor;
      // A fresh read creates its edges as it runs. Wrap each edge as the cursor reaches it.
      Object.defineProperty(aggregate, "cursor", {
        get: () => cursor,
        set: (edge: Node["cursor"]) => {
          cursor = edge;
          if (edge === undefined || wrapped.has(edge)) return;
          countEdgeTraversals(edge, counted);
          wrapped.add(edge);
        },
      });

      expect(readDerived(aggregate)).toBe((3 * width * (width - 1)) / 2);
      const { traversals } = counted;
      let dependencies = 0;
      for (let edge = aggregate.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
        expect(wrapped.has(edge)).toBe(true);
        dependencies++;
      }
      expect(dependencies).toBe(2 * width);
      expectAtRest(graph);
      return traversals;
    };

    // Doubling the width of a head scan per row takes about four times the work.
    const narrow = countFirstRead(256);
    const wide = countFirstRead(512);
    expect(wide).toBeLessThanOrEqual(3 * narrow);
  });

  for (const kind of ["derived", "watch"] as const) {
    for (const ending of ["stable", "drop", "throw"] as const) {
      test(`${kind} scans linearly and clears its index after a ${ending} run`, () => {
        const graph = new Graph();
        const width = 512;
        const rows = Array.from({ length: width }, (_, index) => {
          const source = graph.cell(index);
          return { source, derived: graph.derived(() => 2 * readCell(source)) };
        });
        const count = graph.cell(width);
        const failing = graph.cell(false);
        let observer: Node | undefined;
        let indexed = false;
        const compute = () => {
          observer = graph.active;
          const length = readCell(count);
          const failure = readCell(failing);
          let total = 0;
          for (let index = 0; index < length; index++) {
            const row = rows[index] as (typeof rows)[number];
            total += readCell(row.source) + readDerived(row.derived) + readCell(row.source);
          }
          indexed = observer?.readIndex !== undefined;
          if (failure) throw new Error("wide run failed");
          return total;
        };
        const aggregate = graph.derived(compute);
        const stop = graph.watch(kind === "derived" ? () => readDerived(aggregate) : compute);
        const node = observer as unknown as Node;
        const counted = countTraversals(node);
        const length = ending === "drop" ? width / 2 : width;
        const reports = captureReports(() =>
          graph.batch(() => {
            writeCell(count, length);
            writeCell(failing, ending === "throw");
            for (const row of rows) writeCell(row.source, readCell(row.source) + 1);
          }),
        );

        // A head scan per repeated read takes over width squared steps.
        expect(counted.traversals).toBeLessThan(width * 16);
        expect(indexed).toBe(true);
        expect(node.readIndex).toBeUndefined();
        expect(reports.map((error) => (error as Error).message)).toEqual(
          ending === "throw" ? ["wide run failed"] : [],
        );
        writeCell(failing, false);
        if (kind === "derived") {
          expect(readDerived(aggregate)).toBe(2 * length * (length + 1));
        }
        for (let index = 0; index < width; index++) {
          const row = rows[index] as (typeof rows)[number];
          expect(observerCount(row.source)).toBe(index < length ? 2 : 0);
        }
        stop();
        expect(node.readIndex).toBeUndefined();
        expectAtRest(graph);
      });
    }
  }
});
