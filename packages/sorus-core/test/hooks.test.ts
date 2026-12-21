import { describe, expect, test } from "bun:test";
import { Graph, readCell, readDerived } from "../src/graph.ts";
import { captureReports } from "./reports.ts";

describe("the graph keeps begun hooks", () => {
  test("a hook added by the only start waits for the next settle pass", () => {
    const graph = new Graph();
    const first = graph.cell(1);
    const second = graph.cell(2);
    const events: string[] = [];
    graph.onObserved(first, () => {
      events.push("first");
      graph.onObserved(first, () => {
        events.push("later");
        return undefined;
      });
      return undefined;
    });
    graph.onObserved(second, () => {
      events.push("second");
      return undefined;
    });
    const stop = graph.watch(() => readCell(first) + readCell(second));
    expect(events).toEqual(["first", "second", "later"]);
    stop();
  });

  test("a new hook on a previously hooked source keeps the source's place in the batch", () => {
    const graph = new Graph();
    const first = graph.cell(1);
    const second = graph.cell(2);
    graph.onObserved(first, () => undefined)();
    const stopSecond = graph.watch(() => readCell(second));
    const events: number[] = [];
    const stopFirst = graph.batch(() => {
      const stop = graph.watch(() => readCell(first));
      graph.onObserved(second, () => {
        events.push(2);
        return undefined;
      });
      graph.onObserved(first, () => {
        events.push(1);
        return undefined;
      });
      return stop;
    });
    expect(events).toEqual([1, 2]);
    stopFirst();
    stopSecond();
  });

  test("sources share empty hook storage only after the last removal", () => {
    const graph = new Graph();
    const source = graph.cell(1);
    const second = graph.cell(2);
    graph.onObserved(second, () => undefined)();
    const remove = graph.onObserved(source, () => undefined);
    const other = graph.onObserved(source, () => undefined);
    remove();
    expect(source.hooks?.starts).toHaveLength(1);
    other();
    expect(source.hooks).toBe(second.hooks);
    graph.batch(() => {
      const stop = graph.watch(() => readCell(source));
      expect(second.hooks?.due).toBe(false);
      stop();
    });
    expect(source.hooks).toBe(second.hooks);
  });

  test("reusing a registration does not carry over an observed source or its cleanup", () => {
    const graph = new Graph();
    const first = graph.cell(1);
    const second = graph.cell(2);
    const events: string[] = [];
    const stop = graph.watch(() => readCell(first));
    const remove = graph.onObserved(first, () => () => events.push("first"));
    const storage = first.hooks;
    remove();
    const removeSecond = graph.onObserved(second, () => {
      events.push("start");
      return () => events.push("end");
    });
    expect(second.hooks).toBe(storage);
    expect(events).toEqual(["first"]);
    remove();
    stop();
    graph.watch(() => readCell(second))();
    removeSecond();
    expect(events).toEqual(["first", "start", "end"]);
    expect(graph.begunHooks.size).toBe(0);
  });

  test("a queued hook removed before it starts leaves no registration after settle", () => {
    const graph = new Graph();
    const source = graph.cell(0);
    let starts = 0;
    const remove = graph.onObserved(source, () => {
      starts++;
      return undefined;
    });
    const stop = graph.batch(() => {
      const release = graph.watch(() => readCell(source));
      remove();
      return release;
    });
    expect(starts).toBe(0);
    expect(source.hooks?.starts).toHaveLength(0);
    expect(source.hooks?.due).toBe(false);
    stop();
  });

  test("removal during a compute keeps the hook until its deferred cleanup", () => {
    const graph = new Graph();
    const source = graph.cell(0);
    let ends = 0;
    const remove = graph.onObserved(source, () => () => {
      ends++;
    });
    const stop = graph.watch(() => readCell(source));
    const value = graph.derived(() => {
      remove();
      return ends;
    });
    expect(readDerived(value)).toBe(0);
    expect(ends).toBe(1);
    expect(source.hooks?.begun).toHaveLength(0);
    stop();
    expect(ends).toBe(1);
  });

  test("a cleanup that replaces the hooks keeps the new registration", () => {
    const graph = new Graph();
    const source = graph.cell(0);
    const events: string[] = [];
    let removeLast = () => {};
    const removeFirst = graph.onObserved(source, () => () => {
      removeLast();
      removeLast = graph.onObserved(source, () => {
        events.push("start");
        return () => events.push("end");
      });
    });
    removeLast = graph.onObserved(source, () => undefined);
    const stop = graph.watch(() => readCell(source));
    removeFirst();
    expect(events).toEqual(["start"]);
    stop();
    expect(events).toEqual(["start", "end"]);
    removeLast();
    expect(source.hooks?.starts).toHaveLength(0);
  });

  test("an immediate hook can remove its own registration during startup", () => {
    const graph = new Graph();
    const source = graph.cell(0);
    let ends = 0;
    const start = () => {
      graph.onObserved(source, start)();
      return () => {
        ends++;
      };
    };
    graph.batch(() => graph.onObservedNow(source, start));
    expect(ends).toBe(1);
    expect(source.hooks?.starts).toHaveLength(0);
  });

  test("endBegunHooks ends each begun hook once, the last begun first", () => {
    const graph = new Graph();
    const first = graph.cell(0);
    const second = graph.cell(0);
    const events: Array<string> = [];
    graph.onObserved(first, () => () => events.push("first A"));
    graph.onObserved(second, () => () => events.push("second"));
    const stopFirst = graph.watch(() => readCell(first));
    const stopSecond = graph.watch(() => readCell(second));
    graph.onObserved(first, () => () => events.push("first B"));
    expect(graph.begunHooks.size).toBe(3);
    graph.closed = true;
    graph.endBegunHooks();
    expect(events).toEqual(["first B", "second", "first A"]);
    expect(graph.begunHooks.size).toBe(0);
    // The graph ended them: the watches stopping later end nothing again.
    stopFirst();
    stopSecond();
    expect(events).toHaveLength(3);
  });

  test("a closed graph begins no hook", () => {
    const graph = new Graph();
    const source = graph.cell(0);
    const stop = graph.watch(() => readCell(source));
    graph.closed = true;
    let began = 0;
    graph.onObserved(source, () => {
      began++;
      return undefined;
    });
    expect(began).toBe(0);
    expect(graph.begunHooks.size).toBe(0);
    stop();
  });

  test("a cleanup that throws goes aside, and the rest still end", () => {
    const graph = new Graph();
    const source = graph.cell(0);
    const ended: Array<string> = [];
    graph.onObserved(source, () => () => ended.push("kept"));
    graph.onObserved(source, () => () => {
      throw new Error("cleanup");
    });
    const stop = graph.watch(() => readCell(source));
    graph.closed = true;
    const reported = captureReports(() => graph.endBegunHooks());
    expect(ended).toEqual(["kept"]);
    expect(reported).toHaveLength(1);
    stop();
  });
});
