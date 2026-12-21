import { expect, test } from "bun:test";
import { Glob } from "bun";

/**
 * What the package imports (ruling 81): the form kit, sorus, sorus-react,
 * Effect, and React, never `react-dom`, so React Native renders forms with
 * it; and `sorus-form` never imports React, so a form runs without it.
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

test("the source imports the kit and its internal entry, sorus, sorus-react, Effect, and React alone", async () => {
  const outside = (await importsOf("../src/")).filter((path) => !path.startsWith("./"));
  expect([...new Set(outside)].sort()).toEqual([
    "@frondruntime/sorus",
    "@frondruntime/sorus-form",
    "@frondruntime/sorus-form/internal",
    "@frondruntime/sorus-react",
    "effect",
    "react",
  ]);
});

test("sorus-form never imports React or this package", async () => {
  const imports = await importsOf("../../sorus-form/src/");
  expect(imports.filter((path) => path.startsWith("react") || path.includes("form-react"))).toEqual(
    [],
  );
});
