import { Effect, Schema, SchemaGetter } from "effect";
import type { PathIssue } from "../src/index.ts";

export const Required = Schema.String.check(Schema.isNonEmpty({ issue: "required" }));
export const Email = Required.check(Schema.isPattern(/@/, { issue: "email" }));
/** An aborting check stops the checks after it, so "abc" reports one issue. */
export const Amount = Schema.NumberFromString.check(
  Schema.isFinite({ issue: "amount_invalid" }).abort(),
  Schema.isGreaterThan(0, { issue: "amount_positive" }),
);

export const codes = (issues: ReadonlyArray<PathIssue>): ReadonlyArray<string> =>
  issues.map(({ code }) => code);

export const sleep = (milliseconds: number): Promise<unknown> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** A string whose check answers after `milliseconds`. */
export const later = (milliseconds: number, issue: string, fails: (value: string) => boolean) =>
  Schema.String.pipe(
    Schema.decode({
      decode: SchemaGetter.checkEffect((value: string) =>
        Effect.sleep(milliseconds).pipe(Effect.as(fails(value) ? issue : undefined)),
      ),
      encode: SchemaGetter.passthrough(),
    }),
  );

/** The code a call's `SorusUsageError` carries, or `undefined` when it does not throw one. */
export const thrownCode = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return (error as { readonly code?: string }).code;
  }
  return undefined;
};
