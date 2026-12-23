import { expect, test } from "bun:test";
import { Glob } from "bun";

/**
 * What the package imports (rule 4): sorus, its internal entry, sorus-core,
 * and Effect, never React and never `sorus-effect`, so a machine adds no
 * package an application on Sorus and Effect does not already have.
 */

const importsOf = async (directory: string): Promise<ReadonlyArray<string>> => {
  const root = new URL(directory, import.meta.url).pathname;
  const found: Array<string> = [];
  for await (const path of new Glob("**/*.{ts,tsx}").scan(root)) {
    const text = await Bun.file(root + path).text();
    for (const match of text.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)) {
      found.push(match[1] as string);
    }
  }
  return found;
};

test("the source imports sorus, its internal entry, sorus-core, and Effect alone", async () => {
  const outside = (await importsOf("../src/")).filter((path) => !path.startsWith("./"));
  const allowed = [
    "@frondruntime/sorus",
    "@frondruntime/sorus-core",
    "@frondruntime/sorus/internal",
    "effect",
  ];
  expect([...new Set(outside)].filter((path) => !allowed.includes(path))).toEqual([]);
});
