/// <reference types="bun" />
// Backs the table-shape rule of docs/public/machines/machines.md: the page prints
// `machineTable.grit` as it is, the samples it ships with pass it, and each shape it refuses fails it.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const grit = resolve(import.meta.dir, "machineTable.grit");
const biome = resolve(import.meta.dir, "../../../../node_modules/.bin/biome");
const page = resolve(import.meta.dir, "../../../../docs/public/machines/machines.md");

/** The plugin's messages for `source`, one per diagnostic. */
const lint = (source: string): ReadonlyArray<string> => {
  const directory = mkdtempSync(join(tmpdir(), "machine-table-"));
  try {
    writeFileSync(
      join(directory, "biome.json"),
      JSON.stringify({
        plugins: [grit],
        linter: { rules: { recommended: false } },
        formatter: { enabled: false },
        assist: { enabled: false },
      }),
    );
    writeFileSync(join(directory, "sample.ts"), source);
    const run = Bun.spawnSync([biome, "lint", "--max-diagnostics=50", "sample.ts"], {
      cwd: directory,
    });
    const output = run.stdout.toString() + run.stderr.toString();
    expect(output).not.toContain("errored");
    return [...output.matchAll(/× (sorus-machine: [^\n]+)/g)].map((match) => match[1] as string);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

test("the page prints machineTable.grit as it is", () => {
  const block = /```grit\n([\s\S]*?)```/.exec(readFileSync(page, "utf8"))?.[1];
  expect(block).toBe(readFileSync(grit, "utf8"));
});

test("the machine samples pass the table-shape rule", () => {
  expect(lint(readFileSync(resolve(import.meta.dir, "machines.ts"), "utf8"))).toEqual([]);
});

test("each shape the rule refuses fails it", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["Machine.definition(spec, table);", "write the table inline"],
    ["Machine.definition(spec, { Idle: { ...quiet } });", "no spread"],
    ["Machine.definition(spec, { [IDLE]: {} });", "literal keys"],
    ["Machine.ignore(reason);", "reason as a string literal"],
    ["Machine.reject(`busy`);", "reason as a string literal"],
    ["Machine.handle(options);", "options inline"],
    ["Machine.handle({ to: { Busy: [SEND] } });", "as string literals"],
    ["Machine.handle({ to: { [IDLE]: [] } });", "as string literals"],
    ['Machine.handle({ to: { Busy: [optional("Send")] } });', "as string literals"],
    ["Machine.handle({ to: { Idle: [] }, ...extra });", "as string literals"],
    ["const to = { Idle: [] } as const; Machine.handle({ to });", "as string literals"],
    ["Machine.handle({ to: { Busy: [Machine.optional(name)] } });", "command in Machine.optional"],
    ['Machine.handle({ to: { Busy: [Machine.optional("Audit"), SEND] } });', "as string literals"],
    [
      'Machine.handle({ to: { Busy: [{ kind: "optional", command: "Send" }] } });',
      "as string literals",
    ],
    [
      'Machine.handle({ to: { Idle: ["A"], Busy: [{ kind: "optional", command: "Send" }] } });',
      "as string literals",
    ],
    [
      'Machine.handle({ to: { Idle: [Machine.optional("A")], Busy: [Machine.optional("B"), SEND] } });',
      "as string literals",
    ],
    ["const { handle } = Machine;", "not destructured"],
    ["let { ignore } = Machine;", "not destructured"],
    ["var { reject } = Machine;", "not destructured"],
  ];
  for (const [source, message] of cases) {
    const messages = lint(source);
    expect(messages.length).toBe(1);
    expect(messages[0]).toContain(message);
  }
  expect(
    lint(
      'Machine.definition(spec, { Idle: { Send: Machine.handle({ to: { Busy: ["Send", Machine.optional("Audit")], Done: [] }, ignore: ["late"], ignoreCommands: ["Release"] }), Done: Machine.ignore("late") } });',
    ),
  ).toEqual([]);
});
