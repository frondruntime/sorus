import { expect, test } from "bun:test";
import { Atom, Box, Computed, Realm, type Scheduler, Source } from "../src/index.ts";
import { expectRealmAtRest } from "./rest.ts";

function makeCycle(length: number, initial: number) {
  const reports: unknown[] = [];
  const realm = Realm.make({
    onError: (error) => {
      reports.push(error);
    },
  });
  const input = Box.make(realm, initial);
  let tail: Computed<number>;
  const root: Computed<number> = Computed.make(realm, (read) => read(input) || read(tail));
  tail = root;
  for (let i = 1; i < length; i++) {
    const previous = tail;
    tail = Computed.make(realm, (read) => read(previous));
  }
  const total = Computed.make(realm, (read) => read(root) + 1);
  const set = (next: number) => Realm.update(realm, (_, write) => write(input, next));
  return { realm, total, set, input, reports };
}

for (const length of [255, 256, 257, 512]) {
  test(`a forwarder over a cycle of ${length} throws from the first cold read`, () => {
    const { realm, total, set } = makeCycle(length, 0);
    expect(() => Source.peek(total)).toThrow(/cycle/);
    expect(() => Source.peek(total)).toThrow(/cycle/);
    set(3);
    expect(Source.peek(total)).toBe(4);
    expectRealmAtRest(realm);
    Realm.dispose(realm);
  });
}

for (const mode of ["plain", "inline", "later"]) {
  test(`${mode} watch hears both repairs without a manual read`, () => {
    const { realm, total, set, input, reports } = makeCycle(2, 1);
    const pending: Array<() => void> = [];
    const scheduler: Scheduler = (run) => {
      if (mode === "inline") run();
      else pending.push(run);
    };
    const seen: number[] = [];
    const stop = Realm.watch(
      realm,
      (read) => {
        try {
          return read(total);
        } catch {
          return -1;
        }
      },
      (next) => {
        seen.push(next);
      },
      mode === "plain" ? {} : { scheduler },
    );
    for (const next of [0, 2, 3, 0, 4]) {
      set(next);
      while (pending.length) pending.shift()?.();
    }
    expect(seen).toEqual(mode === "plain" ? [3, 4, 5] : [-1, 3, 4, -1, 5]);
    expect(reports).toHaveLength(mode === "plain" ? 2 : 0);
    stop();
    expect(Source.inspect(input).observers).toBe(0);
    expectRealmAtRest(realm);
    Realm.dispose(realm);
  });
}

test("a peek through the other member preserves the watch's path to the input", () => {
  const realm = Realm.make();
  const input = Box.make(realm, 0);
  const total: Computed<number> = Computed.make(realm, (read) => read(peer) + 1);
  const peer: Computed<number> = Computed.make(realm, (read) => read(input) || read(total));
  const set = (next: number) => Realm.update(realm, (_, write) => write(input, next));
  const seen: number[] = [];
  const stop = Realm.watch(
    realm,
    (read) => {
      try {
        return read(total);
      } catch {
        return -1;
      }
    },
    (next) => {
      seen.push(next);
    },
  );
  expect(() => Source.peek(peer)).toThrow(/cycle/);
  expect(Source.inspect(input).observers).toBe(1);
  set(10);
  set(20);
  expect(seen).toEqual([11, 21]);
  stop();
  expect(Source.inspect(input).observers).toBe(0);
  expectRealmAtRest(realm);
  Realm.dispose(realm);
});

test("a scheduled selector that caught a cycle hears the same healthy value again", () => {
  const { realm, total, set } = makeCycle(1, 1);
  const tip = Computed.make(realm, (read) => read(total) + 1);
  const seen: number[] = [];
  const stop = Realm.watch(
    realm,
    (read) => {
      try {
        return read(tip);
      } catch {
        return -1;
      }
    },
    (next) => {
      seen.push(next);
    },
    { scheduler: (run) => run() },
  );
  set(0);
  set(1);
  expect(seen).toEqual([-1, 3]);
  stop();
  expectRealmAtRest(realm);
  Realm.dispose(realm);
});

test("a fallback from a cycle that is gone gives way to the value", () => {
  const reports: unknown[] = [];
  const realm = Realm.make({
    onError: (error) => {
      reports.push(error);
    },
  });
  const open = Box.make(realm, 0);
  let guarded: Computed<number>;
  let middle: Computed<number>;
  const gate: Computed<number> = Computed.make(realm, (read) =>
    read(open) === 1 ? 1 : read(guarded),
  );
  middle = Computed.make(realm, (read): number => (read(gate) % 2 === 1 ? 7 : read(middle)));
  guarded = Computed.make(realm, (read): number => {
    try {
      return read(middle);
    } catch {
      return 0;
    }
  });
  const top = Computed.make(realm, (read): number => (read(gate) % 2 === 1 ? 1 : read(middle)));
  const set = (next: number) => Realm.update(realm, (_, write) => write(open, next));

  // Closed gate: `top` meets the cycle through `gate` and through `middle`.
  expect(() => Realm.untracked(realm, (read) => read(top))).toThrow(/cycle/);
  set(1);
  // Open gate: no value reads itself, so no fallback and no error remains.
  expect(Realm.untracked(realm, (read) => read(guarded))).toBe(7);
  expect(Realm.untracked(realm, (read) => read(middle))).toBe(7);
  expect(Realm.untracked(realm, (read) => read(top))).toBe(1);

  const seen: number[] = [];
  const stop = Realm.watch(
    realm,
    (read) => read(guarded),
    (value) => {
      seen.push(value);
    },
  );
  set(0);
  set(1);
  expect(Realm.untracked(realm, (read) => read(guarded))).toBe(7);
  stop();
  expect(Realm.untracked(realm, (read) => read(guarded))).toBe(7);
  expectRealmAtRest(realm);
});

test("a walk ends when a recompute inside it releases an atom", () => {
  const realm = Realm.make({ onError: () => {} });
  const useOutside = Box.make(realm, 1);
  const outside = Atom.make(realm);
  let runs = 0;
  // A walk that never ends would hang the suite: fail it instead.
  const count = () => {
    if (++runs > 1000) throw new Error("the walk does not end");
  };
  const source = Computed.make(realm, (read) => {
    count();
    if (read(useOutside) === 1) read(outside);
    return 0;
  });
  let top: Computed<number>;
  const fallback = Computed.make(realm, (read): number => {
    try {
      return read(top);
    } catch {
      return 0;
    }
  });
  const sum = Computed.make(realm, (read): number => {
    count();
    return read(source) + read(fallback);
  });
  top = Computed.make(realm, (read): number => {
    count();
    return read(sum);
  });
  const seen: number[] = [];
  const stop = Realm.watch(
    realm,
    (read) => read(top),
    (value) => {
      seen.push(value);
    },
  );
  runs = 0;
  // `source` stops reading `outside`, its last observer, in the walk below `top`.
  Realm.update(realm, (_, write) => write(useOutside, 0));
  expect(runs).toBeLessThan(20);
  expect(Realm.untracked(realm, (read) => read(top))).toBe(0);
  expect(seen).toEqual([]);
  stop();
  expectRealmAtRest(realm);
  Realm.dispose(realm);
});

test("a value kept from a source that passed a cycle on is not served over the cycle", () => {
  const realm = Realm.make({ onError: () => {} });
  const odd = Box.make(realm, 1);
  const outside = Atom.make(realm);
  let top: Computed<number>;
  // Reads an atom, so a walk marks it checked instead of running it again.
  const forwarder = Computed.make(realm, (read): number => {
    read(outside);
    return read(top);
  });
  const guarded = Computed.make(realm, (read): number => {
    try {
      return read(forwarder);
    } catch {
      return 0;
    }
  });
  const half = Computed.make(realm, (read): number => read(forwarder) >> 1);
  const side = Computed.make(
    realm,
    (read): number => (read(odd) === 1 ? read(half) : 0) + read(guarded),
  );
  const middle = Computed.make(realm, (read): number => 1 + read(side));
  const sum = Computed.make(realm, (read): number => read(middle) + read(odd));
  top = Computed.make(realm, (read): number => (read(odd) === 1 ? read(guarded) : 0) + read(sum));
  Realm.update(realm, (_, write) => write(odd, 0));
  // The only cycle is caught: `half` holds a value.
  expect(Realm.untracked(realm, (read) => read(half))).toBe(0);
  Realm.update(realm, (_, write) => write(odd, 1));
  // `top` reads `guarded`, which catches the cycle, then reaches `half`,
  // whose path back to `top` has no catch.
  expect(() => Realm.untracked(realm, (read) => read(top))).toThrow(/cycle/);
  Realm.update(realm, (_, write) => write(odd, 0));
  // Read from `half` again, the caught cycle gives the values back.
  expect(Realm.untracked(realm, (read) => read(half))).toBe(0);
  expect(Realm.untracked(realm, (read) => read(top))).toBe(1);
  expectRealmAtRest(realm);
  Realm.dispose(realm);
});
