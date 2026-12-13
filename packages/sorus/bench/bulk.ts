/**
 * Median milliseconds per refetch or Stage.apply, excluding setup.
 * bun --conditions=source packages/sorus/bench/bulk.ts
 * With the Hermes command line, from the workspace root:
 * bun -e 'import {lowerForHermes} from "./packages/sorus/bench/hermes-toolchain.ts"; console.log(await lowerForHermes("./packages/sorus/bench/bulk.ts"))' | hermes -O -
 */
import { Box, Collection, Realm, Stage, StageConflictError } from "../src/index.ts";

const clock = typeof performance === "undefined" ? Date : performance;
const sizes = [1_000, 10_000, 20_000];

const median = (samples: Array<number>): number => {
  samples.sort((left, right) => left - right);
  return samples[Math.floor(samples.length / 2)] as number;
};

interface Row {
  readonly id: number;
  readonly price: number;
}

const options = {
  keyOf: (row: Row) => row.id,
  equals: (left: Row, right: Row) => left.price === right.price,
};

for (const size of sizes) {
  const previous = Array.from({ length: size }, (_, id) => ({ id, price: id }));
  const fresh = previous.map((row) => ({ ...row }));
  const changed = fresh.map((row) => ({ ...row, price: row.price + 1 }));
  const added = fresh.map((row) => ({ ...row, id: row.id + size }));
  const count = 500_000 / size;
  for (const rows of [fresh, changed, added]) {
    const samples: Array<number> = [];
    for (let run = 0; run < 26; run++) {
      const start = clock.now();
      for (let index = 0; index < count; index++) {
        const result = Collection.reconcile(previous, rows, options);
        if (rows === fresh ? result !== previous : result[0] !== rows[0]) {
          throw new Error("unexpected row identity");
        }
      }
      if (run >= 3) samples.push((clock.now() - start) / count);
    }
    const kind = rows === fresh ? "unchanged" : rows === changed ? "changed" : "new keys";
    console.log(size, kind, median(samples).toFixed(3));
  }
}

for (const size of sizes) {
  const realm = Realm.make();
  const boxes = Array.from({ length: size }, () => Box.make(realm, 0));
  for (const conflict of [false, true]) {
    const samples: Array<number> = [];
    for (let run = 0; run < 18; run++) {
      const stage = Stage.make(realm, { conflicts: "fail" });
      Stage.read(stage, (read) => {
        for (const box of boxes) read(box);
      });
      if (conflict) {
        Realm.update(realm, (_read, write) => {
          for (const box of boxes) write(box, run + 1);
        });
      }
      const start = clock.now();
      try {
        Stage.apply(stage);
        if (conflict) throw new Error("missing conflict");
      } catch (error) {
        if (!(error instanceof StageConflictError) || !conflict || error.changed.length !== size) {
          throw error;
        }
      }
      if (run >= 3) samples.push(clock.now() - start);
    }
    console.log(size, conflict ? "all changed" : "no conflict", median(samples).toFixed(3));
  }
  Realm.dispose(realm);
}
