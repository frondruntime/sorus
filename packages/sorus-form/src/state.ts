/**
 * `Form.rules`, what a form's parts read from state, and
 * `Form.checkEffect`, the one check that reaches a service. A form's body
 * states its parts' rules in one map, as computed values under `$` keys.
 */

import { Computed, type Realm, SorusUsageError } from "@frondruntime/sorus";
import { type Duration, Effect } from "effect";
import type { Exact, Issues } from "./declare.ts";
import { Runner } from "./decoding.ts";
import { applyRules } from "./form-class.ts";
import { type AnyIssue, issueOf, sameIssue } from "./issues.ts";
import { type Base, cell, checkEffects, issuesAnswer } from "./parts.ts";
import type { Field } from "./parts-types.ts";

/**
 * Rules a form's parts: `readonly rules = Form.rules(this, { ... })` in the
 * class body, needed only when a part must have rules (an optional part
 * says when it is included). An entry for any part, none for the rest:
 * `$issues`, `$isDisabled`, and `$isIncluded` take computed values; a
 * field's `$initial`, a computed value its baseline follows until the user
 * changes it, so `make` takes no start for it; `normalize` is a field's one
 * function; a group its holder rules takes its parts' rules under `fields`.
 * The rules may read any member of the body above them, private ones too.
 * Runs once, in one update, and answers its entries, so a test reads a
 * part's own rule: `form.rules.price.$issues`.
 */
export const rules = <R, const Given extends NoInfer<R>>(
  form: { readonly realm: Realm; readonly "~rules"?: R },
  entries: Given & Exact<Given, R>,
): Given => {
  applyRules(form, entries);
  return entries;
};

const sameIssueList = (left: ReadonlyArray<AnyIssue>, right: ReadonlyArray<AnyIssue>): boolean =>
  left.length === right.length &&
  left.every((issue, index) => sameIssue(issue, right[index] as AnyIssue));

/**
 * A check that reaches a service: the issues `run` answers for the field's
 * decoded value, as a computed value placed as that field's `$issues`. The
 * kit runs `run` while the field's issues are observed, after `debounce`,
 * interrupted by a newer input, and counted in `$isValidating`; it does not
 * run while `$output` reads `undefined`. A run that fails or dies goes to
 * the realm's `onError` and stores `sorus-form/unknown`, so submit stops.
 * Placed anywhere else, or made after the form's rules ran, it throws
 * `sorus-form/check-effect-unplaced`.
 */
export const checkEffect = <Value, Output>(
  field: Field<Value, Output>,
  run: (output: Output) => Effect.Effect<Issues, unknown>,
  options: {
    /** How long the output stays put before `run` runs. */
    readonly debounce?: Duration.Input;
  } = {},
): Computed<Issues> => {
  const part = field as unknown as Base;
  if (part.hasEntry()) {
    throw new SorusUsageError(
      "sorus-form/check-effect-unplaced",
      "sorus-form: Form.checkEffect was made for a field whose rules already ran; make it in the field's rules, as its $issues",
    );
  }
  const realm = part.realm;
  const runner = new Runner<ReadonlyArray<AnyIssue>>(
    realm,
    (read) => {
      const output = read(field.$output);
      if (output === undefined) {
        return { kind: "done", value: [] };
      }
      return {
        kind: "run",
        effect: Effect.suspend(() => run(output)).pipe(
          Effect.flatMap((answer) => Effect.sync(() => issuesAnswer(answer))),
        ),
      };
    },
    {
      active: () => true,
      debounce: options.debounce,
      urgent: () => part.urgent(),
      failed: [issueOf("sorus-form/unknown")],
      equals: sameIssueList,
      // A check's Effect may reach a server: it never runs in a read, only
      // once observed and after the debounce, so one value starts it once.
      probe: false,
      lifetime: part.lifetime,
      makeBox: (value) => cell(realm, value),
    },
  );
  const answer = Computed.make(realm, (read) => (read(runner.$value) ?? []) as Issues);
  const record = { field: part, runner, placed: false };
  checkEffects.set(answer, record);
  part.scope.checkEffects.push(record);
  return answer;
};
