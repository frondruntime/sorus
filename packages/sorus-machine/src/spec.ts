/**
 * `Machine.spec`: the vocabulary of a machine, declared once as Effect
 * schemas. Each state, event, and command is a tag and its fields; the
 * reasons a send may refuse or skip an event are string literals. The
 * types the rest of the package checks against are derived from these
 * schemas, and a send decodes every value against them, so a value the
 * types refuse is refused at run time too, extra fields included.
 */

import { SorusUsageError } from "@frondruntime/sorus";
import { Result, Schema } from "effect";

/** The fields of one tag: the schemas `Schema.Struct` takes, without `_tag`. */
export type Fields = Schema.Struct.Fields;

/** Fields by tag: the shape `states`, `events`, and `commands` take. */
export type FieldsByTag = { readonly [Tag: string]: Fields };

/** The value of one tag: `{ _tag, ...fields }`, as `Schema.TaggedStruct` types it. */
export type TaggedValue<Tag extends string, TagFields extends Fields> = Schema.TaggedStruct<
  Tag,
  TagFields
>["Type"];

/** The union of every tag's value in `ByTag`. */
export type UnionOf<ByTag extends FieldsByTag> = {
  readonly [Tag in keyof ByTag & string]: TaggedValue<Tag, ByTag[Tag]> extends infer Value extends {
    readonly _tag: string;
  }
    ? Value
    : never;
}[keyof ByTag & string];

/** The union of every tag's encoded value in `ByTag`: what the union's schema encodes to. */
export type EncodedUnionOf<ByTag extends FieldsByTag> = {
  readonly [Tag in keyof ByTag & string]: Schema.TaggedStruct<Tag, ByTag[Tag]>["Encoded"];
}[keyof ByTag & string];

/** What `Machine.spec` takes. */
export interface SpecInput<
  States extends FieldsByTag,
  Events extends FieldsByTag,
  Commands extends FieldsByTag,
  Reject extends string,
  Ignore extends string,
> {
  /** Each state's tag and fields. At least one. */
  readonly states: States;
  /** Each event's tag and fields. At least one. */
  readonly events: Events;
  /** Each command's tag and fields: the work a transition asks a runner for. */
  readonly commands?: Commands;
  /** The reasons a send may refuse an event: a mistake of the caller, such as a submit while busy. */
  readonly reject?: ReadonlyArray<Reject>;
  /** The reasons a send may skip an event: an expected no-op, such as a late reply. */
  readonly ignore?: ReadonlyArray<Ignore>;
}

/** The types a spec stands for. Exists only in the types. */
export interface SpecTypes {
  readonly State: { readonly _tag: string };
  readonly Event: { readonly _tag: string };
  readonly Command: { readonly _tag: string };
  readonly Reject: string;
  readonly Ignore: string;
}

/** Phantom key: a spec's types. */
export declare const specTypes: unique symbol;

/** A decoder of one union, on its type side, refusing excess keys. */
type Decode = (input: unknown) => Result.Result<unknown, Schema.SchemaError>;

/**
 * A machine's vocabulary: the schemas `Machine.spec` built, the tags and
 * reasons in declaration order, and the decoders a send runs.
 */
export interface Spec<Types extends SpecTypes = SpecTypes> {
  readonly [specTypes]: Types;
  /**
   * The union of the states, for encoding a state elsewhere, such as in
   * storage. Its encoded side is `unknown` here; the spec `Machine.spec`
   * returns names it, field transformations included.
   */
  readonly State: Schema.Codec<Types["State"], unknown>;
  readonly Event: Schema.Codec<Types["Event"], unknown>;
  readonly Command: Schema.Codec<Types["Command"], unknown>;
  readonly stateTags: ReadonlyArray<Types["State"]["_tag"]>;
  readonly eventTags: ReadonlyArray<Types["Event"]["_tag"]>;
  readonly commandTags: ReadonlyArray<Types["Command"]["_tag"]>;
  readonly reject: ReadonlyArray<Types["Reject"]>;
  readonly ignore: ReadonlyArray<Types["Ignore"]>;
}

/** The spec `Machine.spec` returns for its input. */
export type SpecOf<
  States extends FieldsByTag,
  Events extends FieldsByTag,
  Commands extends FieldsByTag,
  Reject extends string,
  Ignore extends string,
> = Spec<{
  readonly State: UnionOf<States>;
  readonly Event: UnionOf<Events>;
  readonly Command: UnionOf<Commands>;
  readonly Reject: Reject;
  readonly Ignore: Ignore;
}> & {
  readonly State: Schema.Codec<UnionOf<States>, EncodedUnionOf<States>>;
  readonly Event: Schema.Codec<UnionOf<Events>, EncodedUnionOf<Events>>;
  readonly Command: Schema.Codec<UnionOf<Commands>, EncodedUnionOf<Commands>>;
};

/** What a spec keeps for the run time, beside what it shows. */
interface Decoders {
  readonly state: Decode;
  readonly event: Decode;
  readonly command: Decode;
}

const decoders = new WeakMap<Spec, Decoders>();

const specError = (message: string): SorusUsageError =>
  new SorusUsageError("sorus-machine/spec", `sorus-machine: Machine.spec ${message}`);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const tagPattern = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Builds the union of one group's tags, checking what types cannot: a cast or plain JavaScript. */
const unionOf = (
  group: string,
  byTag: unknown,
  required: boolean,
): { readonly tags: ReadonlyArray<string>; readonly schema: Schema.Top } => {
  if (byTag === undefined && !required) {
    return { tags: [], schema: Schema.Never };
  }
  if (!isRecord(byTag)) {
    throw specError(`takes ${group} as a plain object of tags`);
  }
  const tags = Object.keys(byTag);
  if (required && tags.length === 0) {
    throw specError(`takes at least one tag in ${group}`);
  }
  const members: Array<Schema.Top> = [];
  for (const tag of tags) {
    if (!tagPattern.test(tag)) {
      throw specError(`takes ${group} tags that are identifiers; "${tag}" is not one`);
    }
    const fields = byTag[tag];
    if (!isRecord(fields)) {
      throw specError(`takes the fields of ${group}.${tag} as a plain object of schemas`);
    }
    if ("_tag" in fields) {
      throw specError(`takes no _tag field in ${group}.${tag}; the key is the tag`);
    }
    for (const [key, field] of Object.entries(fields)) {
      if (!Schema.isSchema(field)) {
        throw specError(`takes a schema for ${group}.${tag}.${key}`);
      }
    }
    members.push(Schema.TaggedStruct(tag, fields as Fields));
  }
  const schema =
    members.length === 0
      ? Schema.Never
      : members.length === 1
        ? (members[0] as Schema.Top)
        : Schema.Union(members);
  return { tags, schema };
};

const reasonsOf = (group: string, reasons: unknown): ReadonlyArray<string> => {
  if (reasons === undefined) {
    return [];
  }
  if (
    !Array.isArray(reasons) ||
    !reasons.every((reason) => typeof reason === "string" && reason !== "")
  ) {
    throw specError(`takes ${group} as an array of non-empty strings`);
  }
  if (new Set(reasons).size !== reasons.length) {
    throw specError(`takes each ${group} reason once`);
  }
  return Object.freeze([...reasons]);
};

/** A decoder of `schema`'s type side that refuses excess keys: a send's check of a value it takes or makes. */
const decoderOf = (schema: Schema.Top): Decode => {
  const decode = Schema.decodeUnknownResult(Schema.toType(schema) as Schema.Codec<unknown>, {
    onExcessProperty: "error",
  });
  return (input) => decode(input);
};

/**
 * The vocabulary of a machine: each state, event, and command as a tag and
 * its fields, and the reasons a send may refuse or skip an event. Throws
 * `SorusUsageError` (`sorus-machine/spec`) for a group that is not a plain
 * object of tags, a tag that is not an identifier, a `_tag` field, a field
 * that is not a schema, no state or no event, and a reason that is not a
 * non-empty string or appears twice.
 */
export const spec = <
  const States extends FieldsByTag,
  const Events extends FieldsByTag,
  const Commands extends FieldsByTag = {},
  const Reject extends string = never,
  const Ignore extends string = never,
>(
  input: SpecInput<States, Events, Commands, Reject, Ignore>,
): SpecOf<States, Events, Commands, Reject, Ignore> => {
  if (!isRecord(input)) {
    throw specError("takes { states, events, commands?, reject?, ignore? }");
  }
  for (const key of Object.keys(input)) {
    if (!["states", "events", "commands", "reject", "ignore"].includes(key)) {
      throw specError(`takes no "${key}"; it takes states, events, commands, reject, and ignore`);
    }
  }
  const states = unionOf("states", input.states, true);
  const events = unionOf("events", input.events, true);
  const commands = unionOf("commands", input.commands, false);
  const made = Object.freeze({
    State: states.schema,
    Event: events.schema,
    Command: commands.schema,
    stateTags: Object.freeze(states.tags),
    eventTags: Object.freeze(events.tags),
    commandTags: Object.freeze(commands.tags),
    reject: reasonsOf("reject", input.reject),
    ignore: reasonsOf("ignore", input.ignore),
  }) as unknown as SpecOf<States, Events, Commands, Reject, Ignore>;
  decoders.set(made as unknown as Spec, {
    state: decoderOf(states.schema),
    event: decoderOf(events.schema),
    command: decoderOf(commands.schema),
  });
  return made;
};

/** The decoders `spec` made for `made`; throws for an object `Machine.spec` did not make. */
export const decodersOf = (made: Spec, caller: string): Decoders => {
  const found = typeof made === "object" && made !== null ? decoders.get(made) : undefined;
  if (found === undefined) {
    throw new SorusUsageError(
      "sorus-machine/spec",
      `sorus-machine: ${caller} takes a spec made by Machine.spec`,
    );
  }
  return found;
};

/** The message of a decode's failure, on one line. */
export const issueOf = (error: Schema.SchemaError): string =>
  String(error.message).replace(/\s+/g, " ");

/** Decodes `value`, or throws `code` naming `what` and the schema's issue. */
export const decodeOrThrow = (
  decode: Decode,
  value: unknown,
  code: string,
  what: string,
): unknown => {
  const result = decode(value);
  if (Result.isFailure(result)) {
    throw new SorusUsageError(
      code,
      `sorus-machine: ${what} does not match its schema: ${issueOf(result.failure)}`,
    );
  }
  return freezeDeep(result.success);
};

/** Values `freezeDeep` froze to the bottom; a frozen parent alone says nothing of its children. */
const deepFrozen = new WeakSet<object>();

/** Freezes a decoded value and every plain object and array inside it, so a stored state cannot change under its box. */
const freezeDeep = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null || deepFrozen.has(value)) return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null)
    return value;
  // Marked before the walk, so a cycle ends.
  deepFrozen.add(value);
  // Symbol keys too: a schema may declare one.
  for (const key of Reflect.ownKeys(value))
    freezeDeep((value as Record<PropertyKey, unknown>)[key]);
  return Object.isFrozen(value) ? value : Object.freeze(value);
};
