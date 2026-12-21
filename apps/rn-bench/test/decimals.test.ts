import { expect, test } from "bun:test";
import Big from "big.js";
import { equalBig, toPlainTicks } from "../src/data/plain.ts";
import { makeRows, makeTicks } from "../src/data/wire.ts";

test("decimal equality agrees with Big for zeros, scales, signs and matching final digits", () => {
  const values = [
    "0",
    "-0",
    "0.00",
    "1",
    "-1",
    "1.00",
    "1e+8",
    "1e-8",
    "10",
    "10.0000",
    "1.23",
    "1.2300",
    "1.33",
    "-1.23",
    "1.2301",
    "123",
    "0.00123",
    "9007199254740992",
    "9007199254740993",
    "1e-1000",
    "1e+1000",
  ].map((text) => new Big(text));
  for (const a of values) {
    for (const b of values) expect(equalBig(a, b)).toBe(a.eq(b));
  }
});

test("every price and change comparison in the market stream agrees with Big", () => {
  for (const size of [1000, 10000]) {
    const rows = makeRows(size, 1);
    const last = new Map(toPlainTicks(rows).map((row) => [row.id, row]));
    for (const batch of makeTicks(rows, 660, 50, 6)) {
      for (const next of toPlainTicks(batch)) {
        const previous = last.get(next.id);
        if (!previous) throw Error("Unknown tick id");
        expect(equalBig(previous.price, next.price)).toBe(previous.price.eq(next.price));
        expect(equalBig(previous.diff24, next.diff24)).toBe(previous.diff24.eq(next.diff24));
        last.set(next.id, next);
      }
    }
  }
});
