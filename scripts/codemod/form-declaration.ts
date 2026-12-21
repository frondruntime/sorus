/**
 * Rewrites sorus-form's curried declarations into the two-argument shape:
 *
 *   Form.Class<Auth>()({ name, fields, checks })
 *     becomes Form.Class({ name, dependencies: Form.dependencies<Auth>(), fields }, { checks })
 *   Form.group<Catalog>()({ fields, schema })
 *     becomes Form.group({ dependencies: Form.dependencies<Catalog>(), fields }, { schema })
 *
 * A call with no type argument gets no `dependencies`, and a declaration
 * with no rules gets no second argument.
 *
 *   bun scripts/codemod/form-declaration.ts [directory]           rewrites
 *   bun scripts/codemod/form-declaration.ts [directory] --check   writes nothing;
 *                                                                 exits 1 when a
 *                                                                 run would change
 *                                                                 a file
 *
 * The directory defaults to the current one; the files are the `.ts` and
 * `.tsx` files git tracks under it. A call is matched by its syntax:
 * `<module>.Class<...>()(...)` or `<module>.group<...>()(...)`, where
 * `<module>` is the identifier `Form`. A declaration the script cannot
 * rewrite (not an object literal, a spread, a computed key) is reported and
 * its file left as it is. The output keeps each property's text and comments;
 * run `bun run format` after it. A second run changes nothing.
 */

import { relative, resolve } from "node:path";
import ts from "typescript-6";

export interface DeclarationResult {
  readonly text: string;
  /** What could not be rewritten, each with its line; the text is then unchanged. */
  readonly problems: ReadonlyArray<string>;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The properties that stay in the first argument, by declaring function. */
const shapeKeys: Readonly<Record<string, ReadonlyArray<string>>> = {
  Class: ["name", "fields"],
  group: ["fields"],
};

const kindOf = (fileName: string): ts.ScriptKind =>
  fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;

const propertyName = (property: ts.ObjectLiteralElementLike): string | undefined => {
  if (ts.isSpreadAssignment(property) || property.name === undefined) return undefined;
  const name = property.name;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
};

/** One pass: rewrites the outermost declarations it finds. */
const rewritePass = (fileName: string, text: string): DeclarationResult => {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kindOf(fileName));
  const edits: Array<Edit> = [];
  const problems: Array<string> = [];
  const lineOf = (node: ts.Node) =>
    file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  // A property's text with the comments before it, without the line break that starts it.
  const textOf = (node: ts.Node) =>
    text
      .slice(node.getFullStart(), node.end)
      .replace(/^\s*\n/, "")
      .trim();

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isCallExpression(node.expression) &&
      node.expression.arguments.length === 0 &&
      ts.isPropertyAccessExpression(node.expression.expression) &&
      ts.isIdentifier(node.expression.expression.expression) &&
      node.expression.expression.expression.text === "Form" &&
      Object.hasOwn(shapeKeys, node.expression.expression.name.text)
    ) {
      const inner = node.expression;
      const callee = inner.expression.getText(file);
      const kind = (inner.expression as ts.PropertyAccessExpression).name.text;
      const keys = shapeKeys[kind] as ReadonlyArray<string>;
      const [options] = node.arguments;
      if (
        node.arguments.length !== 1 ||
        options === undefined ||
        !ts.isObjectLiteralExpression(options)
      ) {
        problems.push(
          `${fileName}:${lineOf(node)}: ${callee} takes something other than one object literal`,
        );
      } else {
        const shape: Array<string> = [];
        const rules: Array<string> = [];
        let rewritable = true;
        const typeArgument = inner.typeArguments?.[0];
        for (const property of options.properties) {
          const name = propertyName(property);
          if (name === undefined) {
            problems.push(
              `${fileName}:${lineOf(property)}: ${callee} has a spread or a computed key`,
            );
            rewritable = false;
            break;
          }
          const propertyText = textOf(property);
          if (keys.includes(name)) {
            shape.push(propertyText);
            if (
              typeArgument !== undefined &&
              (name === "name" || (kind === "group" && name === "fields"))
            ) {
              const dependencies = `dependencies: ${callee.replace(/\.(Class|group)$/, "")}.dependencies<${typeArgument.getText(file)}>()`;
              if (kind === "Class") shape.push(dependencies);
              else shape.splice(shape.length - 1, 0, dependencies);
            }
          } else {
            rules.push(propertyText);
          }
        }
        if (rewritable) {
          const first = `{\n${shape.map((entry) => `${entry},`).join("\n")}\n}`;
          const second =
            rules.length === 0 ? "" : `, {\n${rules.map((entry) => `${entry},`).join("\n")}\n}`;
          edits.push({
            start: node.getStart(file),
            end: node.end,
            text: `${callee}(${first}${second})`,
          });
          // A declaration nested in the arguments is copied as written, and
          // rewritten by the next pass.
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  if (problems.length > 0) return { text, problems };
  // A nested declaration is rewritten by the next pass over the result.
  const applied = [...edits]
    .sort((left, right) => right.start - left.start)
    .reduce(
      (result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end),
      text,
    );
  if (applied === text) return { text, problems };
  return { text: applied, problems };
};

/**
 * Rewrites every declaration, a nested one by a pass after its outer one's.
 * When any pass reports a problem the text comes back as it was given, so a
 * file is rewritten whole or not at all.
 */
export const rewriteDeclarations = (fileName: string, text: string): DeclarationResult => {
  let current = text;
  for (;;) {
    const result = rewritePass(fileName, current);
    if (result.problems.length > 0) return { text, problems: result.problems };
    if (result.text === current) return { text: current, problems: [] };
    current = result.text;
  }
};

const main = (): void => {
  const check = process.argv.includes("--check");
  const directory = resolve(
    process.argv.slice(2).find((argument) => !argument.startsWith("--")) ?? ".",
  );
  const listed = Bun.spawnSync(["git", "ls-files", "--", "*.ts", "*.tsx"], { cwd: directory });
  if (listed.exitCode !== 0) {
    console.error(`form-declaration: ${directory} is not in a git repository`);
    process.exit(2);
  }
  const files = new TextDecoder()
    .decode(listed.stdout)
    .split("\n")
    .filter((line) => line.length > 0 && !line.includes("node_modules/"))
    .map((line) => resolve(directory, line));
  const changed: Array<string> = [];
  const problems: Array<string> = [];
  for (const path of files) {
    const text = ts.sys.readFile(path);
    if (text === undefined || !/Form\.(Class|group)\b/.test(text)) continue;
    const result = rewriteDeclarations(path, text);
    problems.push(
      ...result.problems.map((problem) => problem.replace(path, relative(directory, path))),
    );
    if (result.text !== text) {
      changed.push(relative(directory, path));
      if (!check) ts.sys.writeFile(path, result.text);
    }
  }
  for (const problem of problems) console.error(problem);
  console.log(
    changed.length === 0
      ? "form-declaration: nothing to change"
      : `form-declaration: ${check ? "would change" : "changed"} ${changed.join(", ")}`,
  );
  if (problems.length > 0 || (check && changed.length > 0)) process.exit(1);
};

if (import.meta.main) {
  main();
}
