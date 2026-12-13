import { expect, test } from "bun:test";
import { Box, Computed, Realm, Source } from "../src/index.ts";

// Keep every function a caller could keep, including expired scheduler
// callbacks. The only other surviving references to the values are weak.
const stopped = (realm: Realm, mode: string) => {
  const value = { data: new Array(128).fill(1) };
  const input = Box.make(realm, value);
  const weak = new WeakRef(value);
  const callbacks: Array<() => void> = [];
  const receive = () => undefined;
  let stop: () => void;
  switch (mode) {
    case "selector":
      stop = Realm.watch(realm, (read) => read(input), receive);
      break;
    case "direct":
      stop = Realm.watch(realm, input, receive);
      break;
    case "observe":
      stop = Source.observe(input);
      break;
    case "hook":
      stop = Source.onObserved(input, () => {
        Source.peek(input);
        return undefined;
      });
      break;
    case "autorun":
      stop = Realm.autorun(realm, (read) => {
        read(input);
        return undefined;
      });
      break;
    case "listener":
      stop = Realm.onUpdate(realm, () => {
        Source.peek(input);
      });
      break;
    default: {
      const tick = Box.make(realm, 0);
      stop = Realm.watch(realm, (read) => read(input).data.length + read(tick), receive, {
        scheduler: (run) => {
          callbacks.push(run);
        },
      });
      Realm.update(realm, (_, write) => write(tick, 1));
      expect(callbacks).toHaveLength(1);
      if (mode === "consumed") callbacks[0]?.();
    }
  }
  stop();
  expect(Source.inspect(input).observers).toBe(0);
  callbacks.push(stop);
  return { weak, callbacks, mode };
};

test("retained stops and expired schedules release their inputs", async () => {
  using realm = Realm.make();
  const control = new WeakRef({});
  const modes = [
    "selector",
    "direct",
    "observe",
    "hook",
    "autorun",
    "listener",
    "queued",
    "consumed",
  ];
  const handles = modes.map((mode) => stopped(realm, mode));
  await Bun.sleep(1);
  Bun.gc(true);
  await Bun.sleep(1);
  Bun.gc(true);
  expect(control.deref()).toBeUndefined();
  expect(handles.filter(({ weak }) => weak.deref() !== undefined).map(({ mode }) => mode)).toEqual(
    [],
  );
  for (const handle of handles) for (const callback of handle.callbacks) callback();
});

test("a stop refused during a compute still works after the compute", () => {
  using realm = Realm.make();
  const input = Box.make(realm, 0);
  const stops = [
    Realm.watch(realm, input, () => undefined),
    Realm.autorun(realm, (read) => {
      read(input);
      return undefined;
    }),
  ];
  for (const stop of stops) {
    const attempt = Computed.make(realm, () => stop());
    expect(() => Source.peek(attempt)).toThrow(/computed value/);
  }
  expect(Source.inspect(input).observers).toBe(2);
  for (const stop of stops) {
    stop();
    stop();
  }
  expect(Source.inspect(input).observers).toBe(0);
});
