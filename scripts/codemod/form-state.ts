/**
 * Moves sorus-form's starting inputs out of declarations into the body's
 * one `state` member:
 *
 *   class A extends Form.Class({ name: "a", fields: { email: Form.field(Email, { initial: "" }) } }) {}
 *     becomes
 *   class A extends Form.Class({ name: "a", fields: { email: Form.field(Email) } }) {
 *     readonly state = Form.state(this, { email: { initial: "" } });
 *   }
 *
 * - Each `Form.field(schema, { initial })` and `Form.list(item, { initial })`
 *   loses `initial`; the value moves into its part's entry.
 * - A group written inline in `fields` is stated by its holder, under
 *   `fields` in its entry. Any other group (a constant, a list's item)
 *   states itself: `Form.group(declaration, (group) => ({ ... }))`.
 * - A field held in a constant of the same file, `const email =
 *   Form.field(...)`, keeps its constant; its `initial` moves into each
 *   entry that names it.
 * - The old second argument of `Form.Class` and `Form.group` moves into the
 *   declaration when it holds only `schema` and `show`.
 *
 *   bun scripts/codemod/form-state.ts [directory]           rewrites
 *   bun scripts/codemod/form-state.ts [directory] --check   writes nothing;
 *                                                           exits 1 when a
 *                                                           run would change
 *                                                           a file
 *
 * Reported, and that declaration left as it is: a rule (`included`,
 * `disabled`, `normalize`, `checks`, `initial`), whose move into an entry
 * needs a person (ruling 85); a spread or a computed key; a part the script
 * cannot follow to its declaration; a field with no `initial`; a class body
 * that already has a member named `state`. A form whose class already
 * states itself is skipped, so a second run changes nothing. Run
 * `bun run format` after it.
 */

import { relative, resolve } from "node:path";
import ts from "typescript-6";

export interface StateResult {
  readonly text: string;
  /** What could not be rewritten, each with its line. */
  readonly problems: ReadonlyArray<string>;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const kindOf = (fileName: string): ts.ScriptKind =>
  fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;

const nameOf = (property: ts.ObjectLiteralElementLike): string | undefined => {
  if (ts.isSpreadAssignment(property) || property.name === undefined) return undefined;
  const name = property.name;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
};

/** `Form.<member>(...)`, by syntax. */
const formCall = (node: ts.Node, member: string): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "Form" &&
  node.expression.name.text === member;

/** Thrown inside the generator; the declaration it names is left as it is. */
class Unrewritable extends Error {}

/** One file. */
export const rewriteState = (fileName: string, text: string): StateResult => {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kindOf(fileName));
  const edits: Array<Edit> = [];
  /** The edits that drop `initial` from a field constant. */
  const constantEdits = new Set<Edit>();
  const problems: Array<string> = [];
  const lineOf = (node: ts.Node) =>
    file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const source = (node: ts.Node) => node.getText(file);
  const fail = (node: ts.Node, message: string): never => {
    throw new Unrewritable(`${fileName}:${lineOf(node)}: ${message}`);
  };

  /** A property's text with the comments before it. */
  const withComments = (node: ts.Node) =>
    text
      .slice(node.getFullStart(), node.end)
      .replace(/^\s*\n/, "")
      .trim();

  // Field and group constants of the file: `const email = Form.field(...)`.
  const fieldConstants = new Map<string, string | undefined>();
  const groupConstants = new Set<string>();
  const scan = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      if (formCall(node.initializer, "field")) {
        fieldConstants.set(node.name.text, initialOf(node.initializer));
      } else if (formCall(node.initializer, "group")) {
        groupConstants.add(node.name.text);
      }
    }
    ts.forEachChild(node, scan);
  };

  /** The text of `initial` in a field's or a list's options, if any. */
  function initialOf(call: ts.CallExpression): string | undefined {
    const options = call.arguments[1];
    if (options === undefined || !ts.isObjectLiteralExpression(options)) return undefined;
    const property = options.properties.find((entry) => nameOf(entry) === "initial");
    return property !== undefined && ts.isPropertyAssignment(property)
      ? source(property.initializer)
      : undefined;
  }

  /** A field's or a list's call without `initial` in its options. */
  const withoutInitial = (call: ts.CallExpression, first: string): string => {
    const options = call.arguments[1];
    const callee = source(call.expression);
    if (options === undefined) return `${callee}(${first})`;
    if (!ts.isObjectLiteralExpression(options)) {
      return fail(call, `${callee} has options the script cannot read`);
    }
    const kept = options.properties.filter((entry) => nameOf(entry) !== "initial");
    if (kept.some((entry) => nameOf(entry) === undefined)) {
      return fail(call, `${callee} has a spread or a computed key in its options`);
    }
    return kept.length === 0
      ? `${callee}(${first})`
      : `${callee}(${first}, { ${kept.map(withComments).join(", ")} })`;
  };

  /** Moves `schema` and `show` of an old second argument into a declaration; any rule is reported. */
  const mergedDeclaration = (
    call: ts.CallExpression,
    declaration: ts.ObjectLiteralExpression,
    fields: string,
  ): string => {
    const properties: Array<string> = [];
    for (const property of declaration.properties) {
      const name = nameOf(property);
      if (name === undefined) fail(property, "a declaration has a spread or a computed key");
      properties.push(name === "fields" ? `fields: ${fields}` : withComments(property));
    }
    const rules = call.arguments[1];
    if (rules !== undefined && !ts.isArrowFunction(rules) && !ts.isFunctionExpression(rules)) {
      if (!ts.isObjectLiteralExpression(rules)) {
        fail(rules, "the second argument is not an object literal");
      }
      for (const property of (rules as ts.ObjectLiteralExpression).properties) {
        const name = nameOf(property);
        if (name === "schema" || name === "show") {
          properties.push(withComments(property));
        } else {
          fail(
            property,
            `the rule "${name ?? "?"}" moves into the entries by hand: ${
              name === "checks"
                ? "a check becomes $issues: Computed.make(...) reading $output, or Form.checkEffect"
                : name === "initial"
                  ? "each answered key becomes that part's initial"
                  : `it becomes ${name === "included" ? "$isIncluded, with optional: true on the part" : name === "disabled" ? "$isDisabled" : "the entry's normalize"}`
            }`,
          );
        }
      }
    }
    return `{\n${properties.map((entry) => `${entry},`).join("\n")}\n}`;
  };

  /**
   * The declaration's `fields` rewritten, and the entries that state them.
   * `inline` groups are stated here, under `fields`; any other states itself.
   */
  const fieldsAndEntries = (
    fields: ts.Expression,
  ): { readonly fields: string; readonly entries: string } => {
    if (!ts.isObjectLiteralExpression(fields)) {
      return fail(fields, "fields is not an object literal");
    }
    const declared: Array<string> = [];
    const entries: Array<string> = [];
    for (const property of fields.properties) {
      const name = nameOf(property);
      if (name === undefined) return fail(property, "fields has a spread or a computed key");
      const key = ts.isPropertyAssignment(property) ? source(property.name) : name;
      const value: ts.Expression = ts.isPropertyAssignment(property)
        ? property.initializer
        : ts.isShorthandPropertyAssignment(property)
          ? property.name
          : fail(property, `fields.${name} is a method`);
      const comments = withComments(property).slice(
        0,
        withComments(property).length - source(property).length,
      );
      const part = partOf(value, name);
      declared.push(`${comments}${key}: ${part.declaration}`);
      entries.push(`${key}: ${part.entry}`);
    }
    return {
      fields: `{\n${declared.map((entry) => `${entry},`).join("\n")}\n}`,
      entries: `{\n${entries.map((entry) => `${entry},`).join("\n")}\n}`,
    };
  };

  /** One part: its declaration rewritten, and its entry. */
  const partOf = (
    value: ts.Expression,
    name: string,
  ): { readonly declaration: string; readonly entry: string } => {
    if (ts.isIdentifier(value)) {
      if (fieldConstants.has(value.text)) {
        const initial = fieldConstants.get(value.text);
        if (initial === undefined) {
          return fail(value, `the field "${value.text}" has no initial in this file`);
        }
        return { declaration: value.text, entry: `{ initial: ${initial} }` };
      }
      if (groupConstants.has(value.text)) {
        return { declaration: value.text, entry: "{}" };
      }
      return fail(value, `fields.${name} names "${value.text}", which the script cannot follow`);
    }
    if (formCall(value, "field")) {
      const initial = initialOf(value);
      if (initial === undefined) return fail(value, `fields.${name} has no initial`);
      return {
        declaration: withoutInitial(value, source(value.arguments[0] as ts.Expression)),
        entry: `{ initial: ${initial} }`,
      };
    }
    if (formCall(value, "list")) {
      const initial = initialOf(value);
      if (initial === undefined) return fail(value, `fields.${name} has no initial`);
      const item = value.arguments[0] as ts.Expression;
      // A list's item starts where `add` or the list's `initial` says: a
      // field item's declared `initial` goes.
      const itemText = formCall(item, "group")
        ? statedGroup(item)
        : formCall(item, "field")
          ? withoutInitial(item, source(item.arguments[0] as ts.Expression))
          : source(item);
      return { declaration: withoutInitial(value, itemText), entry: `{ initial: ${initial} }` };
    }
    if (formCall(value, "group")) {
      const declaration = value.arguments[0];
      if (declaration === undefined || !ts.isObjectLiteralExpression(declaration)) {
        return fail(value, `fields.${name} is a group the script cannot read`);
      }
      const fieldsProperty = declaration.properties.find((entry) => nameOf(entry) === "fields");
      if (fieldsProperty === undefined || !ts.isPropertyAssignment(fieldsProperty)) {
        return fail(value, `fields.${name} is a group with no fields`);
      }
      const inner = fieldsAndEntries(fieldsProperty.initializer);
      return {
        declaration: `${source(value.expression)}(${mergedDeclaration(value, declaration, inner.fields)})`,
        entry: `{ fields: ${inner.entries} }`,
      };
    }
    return fail(value, `fields.${name} is a value the script cannot follow`);
  };

  /** A group that states itself: `Form.group(declaration, (group) => ({ ... }))`. */
  const statedGroup = (call: ts.CallExpression): string => {
    const declaration = call.arguments[0];
    if (declaration === undefined || !ts.isObjectLiteralExpression(declaration)) {
      return fail(call, "a group the script cannot read");
    }
    const fieldsProperty = declaration.properties.find((entry) => nameOf(entry) === "fields");
    if (fieldsProperty === undefined || !ts.isPropertyAssignment(fieldsProperty)) {
      return fail(call, "a group with no fields");
    }
    const inner = fieldsAndEntries(fieldsProperty.initializer);
    return `${source(call.expression)}(${mergedDeclaration(call, declaration, inner.fields)}, () => (${inner.entries}))`;
  };

  /**
   * Whether a group call is in the old shape: a second argument of rules, or
   * a field or list below it with a declared `initial`. A group in the new
   * shape with no state function is stated by its holder, and stays.
   */
  const oldShape = (call: ts.CallExpression): boolean => {
    const second = call.arguments[1];
    if (second !== undefined && ts.isObjectLiteralExpression(second)) return true;
    let found = false;
    const look = (node: ts.Node): void => {
      if ((formCall(node, "field") || formCall(node, "list")) && initialOf(node) !== undefined) {
        found = true;
      }
      if (!found) ts.forEachChild(node, look);
    };
    look(call.arguments[0] ?? call);
    return found;
  };

  const visit = (node: ts.Node): void => {
    try {
      if (ts.isClassLike(node)) {
        const heritage = node.heritageClauses?.find(
          (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
        );
        const base = heritage?.types[0]?.expression;
        if (base !== undefined && formCall(base, "Class")) {
          const hasState = node.members.some(
            (member) =>
              member.name !== undefined &&
              ts.isIdentifier(member.name) &&
              member.name.text === "state",
          );
          if (!hasState) {
            const declaration = base.arguments[0];
            if (declaration === undefined || !ts.isObjectLiteralExpression(declaration)) {
              fail(base, "Form.Class takes something other than an object literal");
            }
            const object = declaration as ts.ObjectLiteralExpression;
            const fieldsProperty = object.properties.find((entry) => nameOf(entry) === "fields");
            if (fieldsProperty === undefined || !ts.isPropertyAssignment(fieldsProperty)) {
              fail(base, "Form.Class has no fields the script can read");
            }
            const parts = fieldsAndEntries((fieldsProperty as ts.PropertyAssignment).initializer);
            const merged = mergedDeclaration(base, object, parts.fields);
            const open = node.members.pos;
            edits.push({
              start: base.getStart(file),
              end: base.end,
              text: `${source(base.expression)}(${merged})`,
            });
            edits.push({
              start: open,
              end: open,
              text: `\nreadonly state = Form.state(this, ${parts.entries});\n`,
            });
          }
          // The class's own members may hold more forms.
          for (const member of node.members) ts.forEachChild(member, visit);
          return;
        }
      }
      if (formCall(node, "Class")) {
        fail(
          node,
          "a Form.Class that is not the extends of a class: its form needs a class to state it",
        );
      }
      if (formCall(node, "group") && oldShape(node)) {
        edits.push({ start: node.getStart(file), end: node.end, text: statedGroup(node) });
        return;
      }
      if (formCall(node, "field") && initialOf(node) !== undefined) {
        const edit = {
          start: node.getStart(file),
          end: node.end,
          text: withoutInitial(node, source(node.arguments[0] as ts.Expression)),
        };
        edits.push(edit);
        constantEdits.add(edit);
        return;
      }
    } catch (error) {
      if (error instanceof Unrewritable) {
        problems.push(error.message);
        return;
      }
      throw error;
    }
    ts.forEachChild(node, visit);
  };

  scan(file);
  visit(file);
  if (edits.length === 0) return { text, problems };
  // A field constant's `initial` moves only once every form naming it moved
  // too: with a problem in the file, the constants keep theirs.
  const kept = problems.length === 0 ? edits : edits.filter((edit) => !constantEdits.has(edit));
  const applied = [...kept]
    .sort((left, right) => right.start - left.start)
    .reduce(
      (result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end),
      text,
    );
  return { text: applied, problems };
};

const main = (): void => {
  const check = process.argv.includes("--check");
  const directory = resolve(
    process.argv.slice(2).find((argument) => !argument.startsWith("--")) ?? ".",
  );
  const listed = Bun.spawnSync(["git", "ls-files", "--", "*.ts", "*.tsx"], { cwd: directory });
  if (listed.exitCode !== 0) {
    console.error(`form-state: ${directory} is not in a git repository`);
    process.exit(2);
  }
  const files = new TextDecoder()
    .decode(listed.stdout)
    .split("\n")
    .filter(
      (line) =>
        line.length > 0 && !line.includes("node_modules/") && !line.includes("scripts/codemod/"),
    )
    .map((line) => resolve(directory, line));
  const changed: Array<string> = [];
  const problems: Array<string> = [];
  for (const path of files) {
    const text = ts.sys.readFile(path);
    if (text === undefined || !/Form\.(Class|group|field|list)\b/.test(text)) continue;
    const result = rewriteState(path, text);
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
      ? "form-state: nothing to change"
      : `form-state: ${check ? "would change" : "changed"} ${changed.join(", ")}`,
  );
  if (problems.length > 0 || (check && changed.length > 0)) process.exit(1);
};

if (import.meta.main) {
  main();
}
