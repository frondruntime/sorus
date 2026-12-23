/**
 * The API names a skill may print, read from the published packages through
 * the TypeScript checker, and the check that every name a skill prints is
 * one of them. A code span `Box.make` must name a member of a Sorus module,
 * `read.row` and `write.restore` a property of `Read` and `Write`, a
 * `use...` call a hook of `@frondruntime/sorus-react`, of
 * `@frondruntime/sorus-form-react`, or of React, and a
 * `sorus/...` code a member of `SorusUsageCode`. The names come from the
 * source through the `source` export condition, so a rename in `src` fails
 * the build of every skill that still prints the old name.
 */

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isImportDeclaration, isStringLiteral } from "typescript/unstable/ast/is";
// TypeScript 7 ships its checker only behind this API, marked unstable: the pin is exact, and a
// change to the API fails this check on the next pin move, not silently.
import { API, SymbolFlags, type Type, type Symbol as TypeSymbol } from "typescript/unstable/async";
import { fail } from "./slices.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export interface Names {
  /** Each Sorus module (`Box`, `Stage`, `Program`, ...) with its members, from every package. */
  readonly modules: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every value the packages export by name (`testRealm`, `isSorusError`, `useValue`). */
  readonly exports: ReadonlySet<string>;
  readonly read: ReadonlySet<string>;
  readonly write: ReadonlySet<string>;
  readonly codes: ReadonlySet<string>;
  /** The hooks React exports, so `useDeferredValue` passes beside `useValue`. */
  readonly reactHooks: ReadonlySet<string>;
}

const packages = [
  "@frondruntime/sorus",
  "@frondruntime/sorus-effect",
  "@frondruntime/sorus-react",
  "@frondruntime/sorus/testing",
  "@frondruntime/sorus-form",
  "@frondruntime/sorus-form-react",
  "@frondruntime/sorus-machine",
] as const;

export async function loadNames(): Promise<Names> {
  // The file sits in the playground, which depends on every published
  // package and on React, so each resolves from its dependencies. Neither it
  // nor its project exists on disk: the checker reads both from here.
  const file = join(root, "apps/playground/src/skill-names.ts");
  const project = join(root, "apps/playground/skill-names.tsconfig.json");
  const text = [
    ...packages.map((name, index) => `import * as p${index} from "${name}";`),
    `import * as react from "react";`,
    `import type { SorusUsageCode, Read, Write } from "@frondruntime/sorus";`,
    `export type Names = [${packages.map((_, index) => `typeof p${index}`).join(", ")}, typeof react, SorusUsageCode, Read, Write];`,
  ].join("\n");
  const config = JSON.stringify({
    extends: "../../tsconfig.base.json",
    compilerOptions: { types: [], noEmit: true },
    files: ["src/skill-names.ts"],
  });
  const api = new API({
    cwd: root,
    fs: {
      readFile: (name) => (name === file ? text : name === project ? config : undefined),
      fileExists: (name) => (name === file || name === project ? true : undefined),
    },
  });
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [project] });
    const checker = snapshot.getProject(project)?.checker;
    const source = await snapshot.getProject(project)?.program.getSourceFile(file);
    if (checker === undefined || source === undefined) fail("the names file did not load");

    const moduleOf = async (specifier: string): Promise<TypeSymbol> => {
      const statement = source.statements.find(
        (node) =>
          isImportDeclaration(node) &&
          isStringLiteral(node.moduleSpecifier) &&
          node.moduleSpecifier.text === specifier,
      );
      const symbol =
        statement === undefined || !isImportDeclaration(statement)
          ? undefined
          : await checker.getSymbolAtLocation(statement.moduleSpecifier);
      if (symbol === undefined) fail(`${specifier} does not resolve from ${root}`);
      return symbol;
    };
    const resolved = (symbol: TypeSymbol): Promise<TypeSymbol> | TypeSymbol =>
      symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

    const modules = new Map<string, Set<string>>();
    const exports = new Set<string>();
    for (const specifier of packages) {
      for (const exported of await checker.getExportsOfModule(await moduleOf(specifier))) {
        const symbol = await resolved(exported);
        if (!(symbol.flags & SymbolFlags.Value)) continue;
        exports.add(exported.name);
        if (!/^[A-Z]/.test(exported.name)) continue;
        const type = await checker.getTypeOfSymbol(symbol);
        const members = (type === undefined ? [] : await checker.getPropertiesOfType(type))
          .map((property) => property.name)
          .filter((name) => name !== "prototype");
        if (members.length === 0) continue;
        const known = modules.get(exported.name) ?? new Set<string>();
        for (const member of members) known.add(member);
        modules.set(exported.name, known);
      }
    }

    const sorus = await checker.getExportsOfModule(await moduleOf("@frondruntime/sorus"));
    const typeExport = async (name: string): Promise<Type> => {
      const symbol = sorus.find((candidate) => candidate.name === name);
      if (symbol === undefined) fail(`@frondruntime/sorus exports no ${name}`);
      return checker.getDeclaredTypeOfSymbol(await resolved(symbol));
    };
    const properties = async (name: string): Promise<ReadonlySet<string>> =>
      new Set(
        (await checker.getPropertiesOfType(await typeExport(name))).map(
          (property) => property.name,
        ),
      );
    const codeType = await typeExport("SorusUsageCode");
    const codes = new Set(
      (codeType.isUnionType() ? await codeType.getTypes() : [codeType]).flatMap((type) =>
        type.isStringLiteralType() && typeof type.value === "string" ? [type.value] : [],
      ),
    );
    if (codes.size === 0) fail("SorusUsageCode resolved to no string literal");
    const reactHooks = new Set(
      (await checker.getExportsOfModule(await moduleOf("react")))
        .map((symbol) => symbol.name)
        .filter((name) => /^use[A-Z]/.test(name)),
    );
    return {
      modules,
      exports,
      read: await properties("Read"),
      write: await properties("Write"),
      codes,
      reactHooks,
    };
  } finally {
    await api.close();
  }
}

/**
 * Names the docs print for another library, which resolve in none of
 * Sorus's packages: MobX's hook in the translation table of
 * `start/mobx.md`, and Effect's `Atom.batch` in `start/why.md`.
 */
const foreign: ReadonlySet<string> = new Set([
  "useLocalObservable",
  "Atom.batch",
  // Effect's error, which a ValueRejectedError and a DecodeError carry as `cause`.
  "SchemaError",
  "SuppressedError",
  // React DOM's hook, which `useSubmit`'s handler works with in `<form action>`.
  "useFormStatus",
]);

/** The packages that are not published, which no skill names. */
const unpublished = /sorus-devtools|\bDevtools|\bReduxExtension\b/;

/**
 * Every name in `text` that resolves nowhere, as `where: name`. `text` is
 * Markdown: inline code spans are checked, and prose too when `prose` is set
 * (a description, which has no code spans). Fenced code is skipped: a
 * reference's samples are regions `bun run typecheck` compiles, and the
 * hub's one hand-written sample, in "In a component", is read in review.
 */
export function unresolved(
  names: Names,
  where: string,
  text: string,
  prose = false,
): ReadonlyArray<string> {
  const problems: string[] = [];
  const outside = text.replace(/```[\s\S]*?```/g, "");
  const spans = prose ? [outside] : [...outside.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? "");
  if (unpublished.test(text)) problems.push(`${where}: names an unpublished package`);
  for (const span of spans) {
    for (const match of span.matchAll(/(?<![\w.$])([A-Z]\w*)\.([a-zA-Z]\w*)/g)) {
      const [, module = "", member = ""] = match;
      const members = names.modules.get(module);
      if (members !== undefined && !members.has(member) && !foreign.has(`${module}.${member}`)) {
        problems.push(`${where}: ${module}.${member} is no member of ${module}`);
      }
    }
    for (const match of span.matchAll(/(?<![\w.$])(read|write)\.([a-zA-Z]\w*)/g)) {
      const [, verb = "", member = ""] = match;
      if (!(verb === "read" ? names.read : names.write).has(member)) {
        problems.push(
          `${where}: ${verb}.${member} is no property of ${verb === "read" ? "Read" : "Write"}`,
        );
      }
    }
    for (const match of span.matchAll(/(?<![\w.$])(use[A-Z]\w*)/g)) {
      const hook = match[1] ?? "";
      if (!names.exports.has(hook) && !names.reactHooks.has(hook) && !foreign.has(hook)) {
        problems.push(`${where}: ${hook} is no hook of sorus-react or React`);
      }
    }
    // A span that is an error class names an export of a package.
    if (/^[A-Z]\w*Error$/.test(span) && !names.exports.has(span) && !foreign.has(span)) {
      problems.push(`${where}: ${span} is no error a package exports`);
    }
    for (const match of span.matchAll(/(?<![\w/])sorus\/([a-z][a-z-]*[a-z])/g)) {
      const code = `sorus/${match[1] ?? ""}`;
      if (!names.codes.has(code)) problems.push(`${where}: ${code} is no SorusUsageCode`);
    }
  }
  return problems;
}
