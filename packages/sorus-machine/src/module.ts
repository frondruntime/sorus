/**
 * The `Machine` module: declaring a machine's spec and table, building its
 * class, and attaching its runner. `Machine(definition, behavior)` is the
 * class itself; the rest are its companions. `Machine.check` reads a
 * definition for the gaps its types cannot refuse.
 */

import { check } from "./check.ts";
import { definition, handle, ignore, optional, reject } from "./definition.ts";
import { attachScoped } from "./effect.ts";
import { attach, attached, Machine as machineClass } from "./machine.ts";
import { spec } from "./spec.ts";

/** `Machine(definition, behavior)` and its companions. */
export const Machine = Object.assign(machineClass, {
  spec,
  definition,
  ignore,
  reject,
  handle,
  optional,
  attach,
  attached,
  attachScoped,
  check,
});
