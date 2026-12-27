/**
 * Closed state machines on Sorus. A machine's spec declares its states,
 * events, and commands as Effect schemas; its definition gives a cell for
 * every state and event; its behavior handles exactly the cells that decide.
 * A send decodes what it takes and makes against the spec and the table,
 * so a state, an event, or a command the machine does not declare cannot be
 * reached, at compile time or at run time.
 */

export type { CheckOptions, CheckResult } from "./check.ts";
export type {
  Cell,
  Definition,
  HandleCell,
  IgnoreCell,
  MoveCommand,
  Moves,
  NoExtra,
  Of,
  Optional,
  RejectCell,
  Table,
  TagOf,
} from "./definition.ts";
export type { ScopedRunner } from "./effect.ts";
export type {
  AnyMachine,
  Behavior,
  CommandOf,
  EventOf,
  Kit,
  Last,
  MachineClass,
  MachineInstance,
  MakeOptions,
  Outcome,
  Step,
} from "./machine.ts";
export { Machine } from "./module.ts";
export type {
  EncodedUnionOf,
  Fields,
  FieldsByTag,
  Spec,
  SpecInput,
  SpecOf,
  SpecTypes,
  TaggedValue,
  UnionOf,
} from "./spec.ts";
