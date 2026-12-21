/**
 * Sorus's reactive graph: cells, derived values, watches, and reactions,
 * joined by edge objects that a rerun reuses in place. Walks are iterative
 * and the hot paths are free functions, and every feature a cached read
 * does not need stays off its path.
 *
 * Invariants the code relies on:
 *
 * - One node type. Every node is a plain `Node` object with no prototype;
 *   the functions in the public section take it by kind.
 * - An edge is in its source's observer list exactly while its observer is
 *   observed (`observers > 0`, a live watch, or an active reaction).
 *   At rest every observed derived value has a path to a watch or reaction.
 * - A node is current (`checkedAt === clock` or live) only if it holds a value no
 *   source can have changed since, and it is neither volatile nor thrown.
 *   Thrown and volatile nodes are never current, so their reads take the
 *   slow branch and nothing on the cached branch asks about them.
 * - `computing` or `cursor !== undefined` means the node is mid-run or
 *   mid-walk. A read that reaches such a node is a cycle.
 * - Linking never runs user code: it is pointer work over the lists the last
 *   runs left, and a following refresh fixes whatever was stale.
 * - An observer that still reads a source keeps its place in that source's
 *   observer list: the run-end reconcile moves the old edge instead of
 *   appending a new one.
 * - A mark is skipped only when every observer of the node was marked by the
 *   same write and no link was added since (`markFloor` moves on every link
 *   and settle step, and when a walk extends validity beyond the clock).
 *   A whole source's mark is skipped only when it was the last source
 *   marked and the floor has not moved since.
 * - Every version number comes from one graph counter and is never issued
 *   twice, so a restored cell version is safe.
 */

import { SorusError, SorusUsageError } from "./errors.ts";

export type Equals<Value> = (left: Value, right: Value) => boolean;

export interface Options<Value> {
  readonly equals?: Equals<Value> | undefined;
  readonly label?: string | undefined;
}

/**
 * A node's `kind`. The order is relied on: a kind up to `DERIVED` is a
 * source other nodes can read, and one above it only reads.
 */
const CELL = 0;
const ATOM = 1;
const DERIVED = 2;
const WATCH = 3;
const REACTION = 4;
/** The node a reaction's pending run records into: never linked, never walked. */
const PENDING = 5;
/**
 * A reaction told of every mark that reaches it, with no refresh first: its
 * owner brings the sources current later, through `changed`, at most once
 * for many marks.
 */
const NOTIFIED = 6;

/* ---------------------------------------------------------------- place */

/*
 * The place word: `Graph.place`, one integer that says what the code running
 * now may do. Each place is entered by saving the word, setting the next one
 * from the outer word and the place's kind (`nextPlace`), and restoring the
 * saved word on exit, so a place nests as a stack frame does. Every question
 * about where code runs is one mask test on it; `placeAllows` names them.
 *
 * The low bits are conditions, each the answer the fields it replaced gave:
 */
/** An update, a `Realm.untracked`, or a peek is open: a read outside a tracked run may run. */
export const placeOpen = 1;
/** An update is open: a write may run unless a derivation runs. */
export const placeUpdating = 2;
/** A derived value computes, or a stage recipe or its `equals` runs: nothing writes, observes, or releases. */
export const placeDeriving = 4;
/** The innermost derivation is a stage recipe: nothing is made, and the realm's own verbs name the recipe. */
export const placeRecipe = 8;
/** A run records the reads it makes: `Graph.active` is set. */
export const placeTracked = 16;
/** The tracked run is a select, a selector, or a compute, not an autorun's body: an update is refused. */
export const placeSelecting = 32;
/** A `Realm.untracked` read runs inside a tracked run, here or outside a hook. */
export const placeShadowed = 64;
/** That tracked run was a select or a selector: an update is refused in it too. */
export const placeUnderSelect = 128;
/** The realm is disposed: an update is refused. */
export const placeDisposed = 256;
/** `Realm.onUpdate` listeners take their records: the realm is not at rest. */
export const placeListening = 512;
/**
 * A `Realm.untracked` read runs inside a scheduled autorun's body: a reaction
 * set aside, which refuses an update once an autorun body nested inside
 * begins (the old check compared the set-aside run with the body's run).
 */
export const placeUnderScheduled = 1024;

/** The kind of the place entered last, in the bits from `placeKindShift`: for messages and `openParts`. */
export const placeKindShift = 12;
/** The condition bits of a word, without its kind. */
export const placeConditions = (1 << placeKindShift) - 1;

/**
 * The kinds of place. Each takes some conditions from the outer word and sets
 * others (`nextPlace`):
 *
 * - idle: nothing runs; the word a graph starts with.
 * - update: `Realm.update`'s recipe. Sets open and updating.
 * - untracked: `Realm.untracked` (the realm adds open). Clears tracked; under
 *   a tracked run, sets shadowed, and under-select when that run selects
 *   and is not a compute.
 * - compute: a derived value's compute. Sets deriving, tracked, selecting;
 *   clears recipe.
 * - select: a watch's select or an autorun's run. Sets tracked, selecting.
 * - selector: a reaction's run (a renderer's selector, a scheduled watch or
 *   autorun). Sets tracked, selecting.
 * - autorun: an autorun's body, inside its select. Clears selecting; under a
 *   scheduled autorun's untracked read, sets under-select.
 * - scheduledAutorun: the same inside a selector, for a scheduled autorun:
 *   an untracked read inside it sets under-scheduled.
 * - autorunUpdate: `Realm.update` inside an autorun's body, before the
 *   update's own place. Clears tracked.
 * - recipe: a stage recipe or read function. Sets deriving and recipe;
 *   clears open, tracked, selecting.
 * - recipeEquals: a box's `equals` the visible stack runs under the stage
 *   guard. Sets deriving and recipe; clears tracked, selecting.
 * - hook: an `onObserved` hook or cleanup. Keeps open, updating, disposed,
 *   and listening; clears the rest.
 * - peek: `Source.peek` of a computed value. Sets open.
 * - listening: `Realm.onUpdate` listeners. Sets listening.
 */
export const placeKind = {
  idle: 0,
  update: 1,
  untracked: 2,
  compute: 3,
  select: 4,
  selector: 5,
  autorun: 6,
  autorunUpdate: 7,
  recipe: 8,
  recipeEquals: 9,
  hook: 10,
  peek: 11,
  listening: 12,
  scheduledAutorun: 13,
} as const;

export type PlaceKind = keyof typeof placeKind;

/** The kinds by number, for `openParts`. */
export const placeKindNames: ReadonlyArray<PlaceKind> = Object.keys(placeKind) as Array<PlaceKind>;

/** What a compute keeps of the outer word; it sets deriving, tracked, and selecting. */
const computeKeeps =
  placeOpen |
  placeUpdating |
  placeShadowed |
  placeUnderSelect |
  placeUnderScheduled |
  placeDisposed |
  placeListening;
const computeWord =
  placeDeriving | placeTracked | placeSelecting | (placeKind.compute << placeKindShift);
/** A select and a selector keep every condition and set tracked and selecting. */
const selectWord = placeTracked | placeSelecting | (placeKind.select << placeKindShift);
const selectorWord = placeTracked | placeSelecting | (placeKind.selector << placeKindShift);
/** What a hook keeps: it runs outside every run and derivation. */
const hookKeeps = placeOpen | placeUpdating | placeDisposed | placeListening;

/*
 * The words the hot paths enter, written as numbers: an interpreter (Hermes,
 * JavaScriptCore without its JIT) loads a module constant from its scope on
 * each use, and `placeKind.compute` is a property load. Measured on the
 * reaction bench with the JIT off: the constants made `Reaction.track` 15%
 * slower than before the place word, the numbers none. `place.test.ts`
 * checks each number against `nextPlace`.
 */

/**
 * The word a place of `kind` runs in, entered from `outer`: the table. A port
 * reads it, and `place.test.ts` checks every kind under every outer kind
 * against what the old fields answered. The graph's own hot entries
 * (`recompute`, `runWatch`, `Reaction.track`) write their row out inline.
 */
export const nextPlace = (outer: number, kind: number): number => {
  const conditions = outer & placeConditions;
  const tag = kind << placeKindShift;
  switch (kind) {
    case placeKind.update:
      return conditions | placeOpen | placeUpdating | tag;
    case placeKind.untracked: {
      if ((conditions & placeTracked) === 0) {
        return conditions | tag;
      }
      const underSelect =
        (conditions & (placeSelecting | placeDeriving)) === placeSelecting ? placeUnderSelect : 0;
      const underScheduled =
        outer >>> placeKindShift === placeKind.scheduledAutorun ? placeUnderScheduled : 0;
      return (
        (conditions & ~(placeTracked | placeSelecting | placeUnderSelect | placeUnderScheduled)) |
        placeShadowed |
        underSelect |
        underScheduled |
        tag
      );
    }
    case placeKind.compute:
      return (conditions & computeKeeps) | computeWord;
    case placeKind.select:
      return conditions | selectWord;
    case placeKind.selector:
      return conditions | selectorWord;
    case placeKind.autorun:
    case placeKind.scheduledAutorun: {
      const scheduled = outer >>> placeKindShift === placeKind.selector;
      const underSelect = (conditions & placeUnderScheduled) !== 0 ? placeUnderSelect : 0;
      return (
        (conditions & ~placeSelecting) |
        underSelect |
        ((scheduled ? placeKind.scheduledAutorun : placeKind.autorun) << placeKindShift)
      );
    }
    case placeKind.autorunUpdate:
      return (conditions & ~placeTracked) | tag;
    case placeKind.recipe:
      return (
        (conditions & ~(placeOpen | placeTracked | placeSelecting)) |
        placeDeriving |
        placeRecipe |
        tag
      );
    case placeKind.recipeEquals:
      return (conditions & ~(placeTracked | placeSelecting)) | placeDeriving | placeRecipe | tag;
    case placeKind.hook:
      return (conditions & hookKeeps) | tag;
    case placeKind.peek:
      return conditions | placeOpen | tag;
    case placeKind.listening:
      return conditions | placeListening | tag;
    default:
      return conditions | tag;
  }
};

/**
 * Each question about where code runs, as the mask test on the word that
 * answers it. Hot paths write the test out; everything else calls these.
 */
export const placeAllows = {
  /** A read outside a tracked run (`Graph.active` unset) may run. */
  read: (place: number): boolean => (place & placeOpen) !== 0,
  /** A write verb may run. */
  write: (place: number): boolean => (place & (placeUpdating | placeDeriving)) === placeUpdating,
  /** `Realm.update` may start: refused in a derivation, a select, a selector, under one, or once disposed. */
  update: (place: number): boolean =>
    (place & (placeDeriving | placeSelecting | placeUnderSelect | placeDisposed)) === 0,
  /** An observer may start or stop. */
  observe: (place: number): boolean => (place & placeDeriving) === 0,
  /** An observable may be made. */
  make: (place: number): boolean => (place & placeRecipe) === 0,
  /** Nothing of the realm runs, but for the graph's own depth, which the caller asks apart. */
  rest: (place: number): boolean =>
    (place & (placeOpen | placeUpdating | placeDeriving | placeTracked | placeListening)) === 0,
} as const;

/** The kind of place `place` names. */
export const placeKindOf = (place: number): PlaceKind =>
  placeKindNames[(place >>> placeKindShift) & 15] as PlaceKind;

/** A node's `status`: what its last run left. */
const EMPTY = 0;
const VALUE = 1;
const ERROR = 2;

const maximumSettleRounds = 100;

/**
 * How many stale reads nest before the next one waits. A chain of first
 * computes or refreshes can recurse through user code, one call stack frame
 * set per value: past this depth the read throws `suspension`, the outermost
 * read brings the value it stopped at current from its own shallow stack,
 * then retries. Well under the depth a stack holds: about 1,000 on
 * Node and 1,100 on Hermes, less what the caller is already inside of.
 */
const maximumComputeDepth = 256;

/**
 * How often the bounded driver runs one value again within one outer read.
 * A synchronous compute cannot resume where it stopped, so a chain rebuilt
 * on every run is told from a kept one only by counting: a value that makes
 * and keeps one deep branch per run finishes in branches + 1 runs, and one
 * that rebuilds its chain throws past this many.
 */
const maximumRestarts = 64;

/**
 * Thrown by a stale read past `maximumComputeDepth`, and through every compute
 * above it, even one whose compute catches it. Each discards the unfinished
 * result, retaining a cached value only for the retry's equality check.
 * Never reaches code outside a compute.
 */
class Suspension extends SorusError {
  readonly _tag = "SorusSuspension" as const;
}

const suspension = new Suspension("sorus: a compute past the depth limit waits (internal)");

class CycleError extends SorusUsageError {
  constructor(readonly origin: Node) {
    super(
      "sorus/cycle",
      `sorus: ${origin.label ?? "a derived value"} is read while it computes (cycle)`,
    );
  }
}

/**
 * A read of `origin` mid-run. The run that read it, and each run around it,
 * rejects new links back as it ends, even if its compute catches the error, and
 * ends volatile: a value made from one the cycle empties is never current, so
 * each read walks it until it computes with no cycle.
 */
const meetCycle = (graph: Graph, origin: Node): CycleError => {
  graph.cycleRun = graph.run;
  return new CycleError(origin);
};

interface Edge {
  source: Node;
  observer: Node;
  /** The read version, or -1 to retry an interrupted cached compute. */
  version: number;
  nextDependency: Edge | undefined;
  previousObserver: Edge | undefined;
  nextObserver: Edge | undefined;
  linked: boolean;
}

/** Membership through `through` in a wide run with nested reads. */
interface ReadIndex {
  readonly sources: Set<Node>;
  through: Edge;
}

type Start = () => (() => void) | undefined;

/**
 * The `onObserved` hooks of a source, made on the first one. Each hook
 * begins at most once until it ends, so starting or stopping twice does
 * nothing.
 */
/** A hook that has begun and not ended, in `Graph.begunHooks`. */
interface BegunHook {
  readonly hooks: Hooks;
  readonly start: Start;
}

interface Hooks {
  /** The hooks, in the order they were added. */
  readonly starts: Array<Start>;
  /** One shared removal per live registration, in the same order as starts. */
  readonly removers: Array<() => void>;
  /** The hooks that have begun, in the order they began. */
  readonly begun: Array<Start>;
  /** The cleanup of each hook in `begun`, at the same index. */
  readonly cleanups: Array<(() => void) | undefined>;
  /** The graph's entry for each hook in `begun`, at the same index: `Graph.endBegunHooks` ends them. */
  readonly entries: Array<BegunHook>;
  /**
   * Whether the hooks have started, as of the last settle. The observer
   * count is not this: it moves with the links, and the hooks follow it at
   * the settle.
   */
  started: boolean;
  /** A hook removed inside a compute has begun, and ends at the settle. */
  endsDue: boolean;
  /** Queued in the graph's `hooksDue`. */
  due: boolean;
}

/** What a settle returns when no reporter threw an error it is to throw. */
const noFailure: unknown = {};

/**
 * The `nextDue` of the last watcher in the queue, and the `nextInRound` of
 * the last watcher in a round, so that a set link means a member. Only
 * compared, never read.
 */
const endOfDue = {} as Node;

/**
 * Where an error goes when a graph's owner gives no reporter, or when the
 * reporter throws: the host's `reportError`, as an uncaught error.
 */
export const reportUncaught = (error: unknown): void => {
  if (typeof globalThis.reportError === "function") {
    globalThis.reportError(error);
  } else {
    queueMicrotask(() => {
      throw error;
    });
  }
};

/** `reportUncaught` for an error that must not hide the one being thrown. */
const reportHidden = (error: unknown): void => {
  try {
    reportUncaught(error);
  } catch {
    // A host reporter that throws must not hide the error being thrown.
  }
};

/**
 * One type for every kind, in two initial shapes:
 *
 * - a cell or an atom: the common fields (kind through graph) and the source
 *   fields (readBy through hooks). The label and hooks take space only
 *   on first use.
 * - every other kind: the full layout. A derived value never uses `effect`
 *   or `nextDue`. It keeps its dirty mark in `linked` and its walk parent
 *   in `nextInRound`. A watch, reaction or pending node skips the source
 *   fields. One shape keeps every observer-side property read monomorphic, which is
 *   worth the bytes (measured on Hermes).
 *
 * Kind checks guard observer-only fields. Nodes are made by the plain
 * object literals below. On Hermes a literal is sized to its
 * fields, while assigned fields grow the storage in steps and leave the old
 * storage as garbage; on V8 a literal that sets `__proto__` goes through a
 * runtime call, which made making and disposing nodes five times slower.
 */
export interface Node {
  kind: number;
  version: number;
  value: unknown;
  equals: Equals<unknown>;
  label: string | undefined;
  /** Reads an unobserved atom, directly or below: checked again on every outermost walk. */
  volatile: boolean;
  /** The walk that last checked a node that is never current: volatile or thrown. */
  walkedAt: number;
  readonly graph: Graph;

  readBy: number;
  observersHead: Edge | undefined;
  observersTail: Edge | undefined;
  observers: number;
  /** Kept for compatibility. Reconciliation now stores edges on the graph. */
  staleEdge: Edge | undefined;
  /** One-based position in the old suffix during reconciliation. Zero at rest. */
  staleStamp: number;
  hooks: Hooks | undefined;

  /** Last clock at which a successful nonvolatile result was checked. */
  checkedAt: number;
  /** Last invalidation clock, or -1 before the first mark. */
  markedAt: number;
  /** An observed result proven current until a mark or detach. */
  live?: boolean;
  /** The clock at which a volatile or thrown result was checked in `walkedAt`. */
  walkedClock: number;
  dependenciesHead: Edge | undefined;
  cursor: Edge | undefined;
  compute: ((argument: never) => unknown) | undefined;
  /** For a derived value, the source of its last change. For a fixed watch, its sole input. */
  cause: Node | undefined;
  /**
   * `EMPTY` before a run is kept, `VALUE` while a value is, `ERROR` while an
   * error is, until a source changes. A watch or a reaction that has run is
   * `VALUE`.
   */
  status: number;
  computing: boolean;
  /** A run that added an edge, so the run end reconciles. */
  added: boolean;
  /** Allocated only for a wide run's nested-read membership checks. */
  readIndex: ReadIndex | undefined;

  effect: ((value: unknown, previous: unknown) => void) | undefined;
  /**
   * The next watcher in the queue for the next round, `endOfDue` for the
   * last, or `undefined` while this one is not in it: a watcher is due
   * exactly while this is set.
   */
  nextDue: Node | undefined;
  /**
   * The next watcher of the round being run, `endOfDue` for the last, or
   * `undefined` while this one is not waiting in it. A derived value instead
   * points to the parent waiting for its version during a freshness walk.
   */
  nextInRound: Node | undefined;
  /**
   * Two meanings, by kind:
   *
   * - a watch or a reaction: linked, its edges are in its sources' observer
   *   lists; a watch until disposed, a reaction while active. Never set on a
   *   pending node.
   * - a derived value: dirty, a cell or an atom it reads directly took a new
   *   version since its last run, so it recomputes with no walk. Set by
   *   `mark` for a write, cleared by `mark` for a restore, by the end of a
   *   run, and when it loses its last observer, so it is never set on a
   *   value nothing observes. It is read only on a value with one source.
   *   A value that keeps an error outside its own run is never dirty with
   *   one source, since the walk recomputes such a value rather than walk
   *   into it; one with more sources may stay dirty, which stays true: its
   *   edges change only in a run, and the run clears the mark.
   *
   * Every read is behind a kind check: a dirty derived value is never linked.
   */
  linked: boolean;
}

/** A cell or an atom. */
const makeSource = (graph: Graph, kind: number, value: unknown, equals: Equals<unknown>): Node =>
  ({
    kind,
    version: 0,
    value,
    equals,
    volatile: kind === ATOM,
    walkedAt: 0,
    graph,
    readBy: 0,
    observersHead: undefined,
    observersTail: undefined,
    observers: 0,
    staleStamp: 0,
  }) as Node;

/** A cell made with a label: the literal holds the field, so none is added later. */
const makeLabeledCell = (
  graph: Graph,
  value: unknown,
  equals: Equals<unknown>,
  label: string,
): Node =>
  ({
    kind: CELL,
    version: 0,
    value,
    equals,
    label,
    volatile: false,
    walkedAt: 0,
    graph,
    readBy: 0,
    observersHead: undefined,
    observersTail: undefined,
    observers: 0,
    staleStamp: 0,
  }) as Node;

/** A derived value, a watch, a reaction, or a reaction's pending node. */
const makeObserver = (
  graph: Graph,
  kind: number,
  compute: ((argument: never) => unknown) | undefined,
  effect: ((value: unknown, previous: unknown) => void) | undefined,
  equals: Equals<unknown>,
  label: string | undefined,
): Node => {
  const node = {
    kind,
    version: 0,
    value: undefined,
    equals,
    label,
    volatile: false,
    walkedAt: 0,
    graph,
    readBy: 0,
    observersHead: undefined,
    observersTail: undefined,
    observers: 0,
    staleStamp: 0,
    hooks: undefined,
    checkedAt: -1,
    markedAt: -1,
    live: false,
    walkedClock: -1,
    dependenciesHead: undefined,
    cursor: undefined,
    compute,
    cause: undefined,
    status: EMPTY,
    computing: false,
    added: false,
    readIndex: undefined,
    effect,
    nextDue: undefined,
    nextInRound: undefined,
    linked: kind === WATCH,
  } as Node;
  return node;
};

/* ---------------------------------------------------------------- edges */

const append = (edge: Edge): void => {
  // region append
  const source = edge.source;
  edge.linked = true;
  const tail = source.observersTail;
  edge.previousObserver = tail;
  edge.nextObserver = undefined;
  if (tail !== undefined) {
    tail.nextObserver = edge;
  } else {
    source.observersHead = edge;
  }
  source.observersTail = edge;
  // endregion append
};

const detach = (edge: Edge): void => {
  // region detach
  const source = edge.source;
  edge.linked = false;
  const previous = edge.previousObserver;
  const next = edge.nextObserver;
  if (previous !== undefined) {
    previous.nextObserver = next;
  } else {
    source.observersHead = next;
  }
  if (next !== undefined) {
    next.previousObserver = previous;
  } else {
    source.observersTail = previous;
  }
  edge.previousObserver = undefined;
  edge.nextObserver = undefined;
  // endregion detach
};

// Even after the last removal, a change of observation reserves a place
// in the batch for a hook added later. Share the empty states and give a
// source its own arrays again only when a hook is registered.
const makeHooks = (started: boolean, due: boolean): Hooks => ({
  starts: [],
  removers: [],
  begun: [],
  cleanups: [],
  entries: [],
  started,
  endsDue: false,
  due,
});
const emptyHooks = makeHooks(false, false);
const queuedEmptyHooks = { ...emptyHooks, due: true };

/** Queues `node`'s hooks for the settle, once. */
const queueHooks = (graph: Graph, node: Node): void => {
  const hooks = node.hooks as Hooks;
  if (!hooks.due) {
    if (hooks === emptyHooks) node.hooks = queuedEmptyHooks;
    else hooks.due = true;
    graph.hooksDue.push(node);
  }
};

/** A source lost its last observer: the counterpart of `becomeObserved`. */
const becomeUnobserved = (graph: Graph, source: Node): void => {
  if (source.kind === ATOM) {
    // Nothing tells the graph when an unobserved atom changes: every cached
    // value is checked again, and the walk gives the atom a fresh version.
    source.volatile = true;
    graph.clock++;
  }
};

/**
 * Queues the hooks of the sources a link or an unlink reached, from the
 * source up: a value's hooks are due after those of what it reads. The
 * walk visits a value, then its sources from the last; the reverse of that
 * visit is each value after its sources, in read order.
 */
const queueHooksFromSources = (graph: Graph, base: number): void => {
  const order = graph.linkOrder;
  while (order.length > base) {
    queueHooks(graph, order.pop() as Node);
  }
};

/**
 * An atom gained its first observer. Nothing told the graph what it did
 * while unobserved, so unless this walk checked it already, the link is a
 * change: whatever read it before checks it again.
 */
const becomeObserved = (graph: Graph, atom: Node): void => {
  if (atom.volatile) {
    atom.volatile = false;
    if (atom.walkedAt !== graph.walk) {
      atom.walkedAt = graph.walk;
      atom.version = ++graph.versions;
    }
  }
};

/**
 * Only a link into an already observed source can close a ring. A first
 * observer links the source's inputs afterwards. Check all such joins in
 * one subscription together, once the reader lists are complete.
 *
 * Follow readers only. Every new ring contains a join's reader. Find the
 * strongly connected components with two stacks (Gabow), iteratively so
 * a deep chain cannot exhaust the call stack. The weak set is a hint:
 * a later removal still has to prove that no owner remains.
 */
const ringCandidates = new WeakSet<Node>();

const checkJoins = (joins: Node[]): void => {
  const positions = new Map<Node, number>();
  const pending: Node[] = [];
  const roots: number[] = [];
  type Frame = { node: Node; next: Edge | undefined };
  const walk: Frame[] = [];
  const enter = (node: Node) => {
    positions.set(node, pending.length);
    roots.push(pending.length);
    pending.push(node);
    walk.push({ node, next: node.observersHead });
  };
  for (const start of joins) {
    if (positions.has(start)) continue;
    enter(start);
    while (walk.length > 0) {
      const frame = walk[walk.length - 1] as Frame;
      const edge = frame.next;
      if (edge !== undefined) {
        frame.next = edge.nextObserver;
        const reader = edge.observer;
        if (reader.kind !== DERIVED) continue;
        const position = positions.get(reader);
        if (position === undefined) {
          enter(reader);
        } else if (position >= 0) {
          // A path back to a pending node joins the intervening components.
          while ((roots[roots.length - 1] as number) > position) roots.pop();
          if (reader === frame.node) ringCandidates.add(reader);
        }
        continue;
      }
      walk.pop();
      const root = roots[roots.length - 1] as number;
      if (pending[root] !== frame.node) continue;
      roots.pop();
      const ring = pending.length > root + 1;
      while (pending.length > root) {
        const member = pending.pop() as Node;
        if (ring) ringCandidates.add(member);
        positions.set(member, -1);
      }
    }
  }
};

/** Links `edge`, and, when its source gains its first observer, the source's own edges, transitively. No user code runs. */
const subscribe = (graph: Graph, edge: Edge): void => {
  // A new observer was not marked by the writes before it: no mark is
  // skipped on its account until the next settle step.
  graph.markFloor = graph.clock;
  graph.lastMarked = undefined;
  // `append`, inline: Hermes does not inline it.
  // region append
  const source = edge.source;
  edge.linked = true;
  const tail = source.observersTail;
  edge.previousObserver = tail;
  edge.nextObserver = undefined;
  if (tail !== undefined) {
    tail.nextObserver = edge;
  } else {
    source.observersHead = edge;
  }
  source.observersTail = edge;
  // endregion append
  if (source.observers++ !== 0) {
    if (graph.cycleRun !== 0 && source.kind === DERIVED && edge.observer.kind === DERIVED) {
      checkJoins([edge.observer]);
    }
    return;
  }
  if (source.kind !== DERIVED) {
    if (source.kind === ATOM) {
      becomeObserved(graph, source);
    }
    if (source.hooks !== undefined) {
      queueHooks(graph, source);
    }
    return;
  }
  const stack = graph.linkStack;
  const order = graph.linkOrder;
  const base = stack.length;
  const orderBase = order.length;
  let joins: Node[] | undefined;
  // The source is handled first without the stack: most links reach no deeper.
  for (
    let node: Node | undefined = source;
    node !== undefined;
    node = stack.length > base ? (stack.pop() as Node) : undefined
  ) {
    if (node.hooks !== undefined) {
      order.push(node);
    }
    if (node.kind !== DERIVED) {
      if (node.kind === ATOM) {
        becomeObserved(graph, node);
      }
      continue;
    }
    for (
      let dependency = node.dependenciesHead;
      dependency !== undefined;
      dependency = dependency.nextDependency
    ) {
      append(dependency);
      const below = dependency.source;
      if (below.observers++ === 0) {
        // A cell without hooks has no further work on either transition.
        if (below.kind !== CELL || below.hooks !== undefined) stack.push(below);
      } else if (graph.cycleRun !== 0 && below.kind === DERIVED) {
        joins ??= [];
        joins.push(node);
      }
    }
  }
  if (joins !== undefined) checkJoins(joins);
  if (order.length !== orderBase) {
    queueHooksFromSources(graph, orderBase);
  }
};

/**
 * A last external reader can leave a ring of derived readers behind.
 * Walk toward readers, not inputs. Any attached watch or reaction owns
 * the whole path. A zero count belongs to an unlink already in progress:
 * its last departing edge will decide this question again.
 *
 * Otherwise the entire set is unowned. Detach its internal subscriptions
 * before following any inputs, so every member enters the normal zero-count
 * walk exactly once. Keep the read lists intact for later reads and links.
 */
const detachUnowned = (root: Node, stack: Node[]): boolean => {
  if (!ringCandidates.has(root)) return false;
  const readers = new Set<Node>([root]);
  for (const node of readers) {
    for (let edge = node.observersHead; edge !== undefined; edge = edge.nextObserver) {
      const reader = edge.observer;
      if (reader.kind !== DERIVED || reader.observers === 0) return false;
      readers.add(reader);
    }
  }
  for (const node of readers) {
    while (node.observersHead !== undefined) {
      detach(node.observersHead);
      node.observers--;
    }
    if (node !== root) stack.push(node);
  }
  return true;
};

/** Unlinks `edge`, and, when its source loses its last observer, the source's own edges, transitively. */
const unsubscribe = (graph: Graph, edge: Edge): void => {
  // `detach`, inline: Hermes does not inline it.
  // region detach
  const source = edge.source;
  edge.linked = false;
  const previous = edge.previousObserver;
  const next = edge.nextObserver;
  if (previous !== undefined) {
    previous.nextObserver = next;
  } else {
    source.observersHead = next;
  }
  if (next !== undefined) {
    next.previousObserver = previous;
  } else {
    source.observersTail = previous;
  }
  edge.previousObserver = undefined;
  edge.nextObserver = undefined;
  // endregion detach
  if (--source.observers !== 0 && (graph.cycleRun === 0 || source.kind !== DERIVED)) {
    return;
  }
  if (source.kind !== DERIVED) {
    becomeUnobserved(graph, source);
    if (source.hooks !== undefined) {
      queueHooks(graph, source);
    }
    return;
  }
  const stack = graph.linkStack;
  const order = graph.linkOrder;
  const base = stack.length;
  const orderBase = order.length;
  if (source.observers !== 0 && !detachUnowned(source, stack)) return;
  for (
    let node: Node | undefined = source;
    node !== undefined;
    node = stack.length > base ? (stack.pop() as Node) : undefined
  ) {
    if (node.hooks !== undefined) {
      order.push(node);
    }
    if (node.kind !== DERIVED) {
      becomeUnobserved(graph, node);
      continue;
    }
    if (graph.cycleRun !== 0) ringCandidates.delete(node);
    // Not dirty (`linked` on a derived value): a value nothing observes
    // hears no mark, so a restore's mark could not clear it.
    node.linked = false;
    // Without links only the current clock is guaranteed.
    node.live = false;
    for (
      let dependency = node.dependenciesHead;
      dependency !== undefined;
      dependency = dependency.nextDependency
    ) {
      // A run in progress has added this edge and not linked it yet: the
      // node lost its last observer partway through its own run.
      if (!dependency.linked) {
        continue;
      }
      detach(dependency);
      const below = dependency.source;
      if (
        (--below.observers === 0 && (below.kind !== CELL || below.hooks !== undefined)) ||
        (graph.cycleRun !== 0 && below.kind === DERIVED && detachUnowned(below, stack))
      ) {
        stack.push(below);
      }
    }
  }
  if (order.length !== orderBase) {
    queueHooksFromSources(graph, orderBase);
  }
};

/* ------------------------------------------------------------ recording */

/**
 * Records a read of `source` by the active run: the hot path. Reuses the edge
 * in place when the run reads what the last one read. `readCell` and
 * `readDerived` hold copies of it; change all three together.
 */
const record = (graph: Graph, source: Node): void => {
  const run = graph.run;
  const readBy = source.readBy;
  if (readBy >= run) {
    if (readBy !== run) {
      cold.recordAfterNested(graph, source);
    }
    return;
  }
  source.readBy = run;
  const observer = graph.active as Node;
  const cursor = observer.cursor;
  const next = cursor === undefined ? observer.dependenciesHead : cursor.nextDependency;
  if (next !== undefined && next.source === source) {
    next.version = source.version;
    observer.cursor = next;
    return;
  }
  recordMiss(observer, source, cursor, next);
};

/**
 * Paths kept out of `record` and `recompute`. A method call keeps hermesc
 * from inlining them into the hot path.
 */
const cold = {
  /** Keeps a suspended cached value for equality, but forces its unfinished compute to retry. */
  passOn(node: Node, value: unknown, cause: Node | undefined): never {
    if (value !== suspension || node.status !== VALUE) {
      node.status = EMPTY;
      node.value = undefined;
    } else {
      // The interrupted run already updated its read versions. Force a retry
      // even if the value it waited for stays equal: its own result is still
      // unfinished. A cached compute has a source that made it stale; a
      // failed run retains that edge even if it stopped reading the source.
      let retry = node.dependenciesHead as Edge;
      for (let edge: Edge | undefined = retry; edge !== undefined; edge = edge.nextDependency) {
        if (edge.source === cause) {
          retry = edge;
          break;
        }
      }
      retry.version = -1;
    }
    if (value === suspension) {
      // An interrupted volatile run was not checked, even within this walk.
      node.walkedAt = 0;
    }
    node.cause = cause;
    throw value;
  },
  /**
   * Records a read of a source that a run begun inside this one read last,
   * so this run may have read it before that run began.
   */
  recordAfterNested(graph: Graph, source: Node): void {
    source.readBy = graph.run;
    const observer = graph.active as Node;
    const cursor = observer.cursor;
    const next = cursor === undefined ? observer.dependenciesHead : cursor.nextDependency;
    // Before an insertion, every dependency occurs once: the next edge
    // cannot be in the prefix. A matching next edge needs no membership check.
    if (!observer.added && next !== undefined && next.source === source) {
      next.version = source.version;
      observer.cursor = next;
      return;
    }
    if (readBeforeIndexed(observer, source, cursor)) {
      return;
    }
    if (next !== undefined && next.source === source) {
      next.version = source.version;
      observer.cursor = next;
      return;
    }
    recordMiss(observer, source, cursor, next);
  },
};

/** Indexes wide prefixes only after a nested read needs a long membership scan. */
const readBeforeIndexed = (observer: Node, source: Node, cursor: Edge | undefined): boolean => {
  if (cursor === undefined) return false;
  let index = observer.readIndex;
  if (index === undefined) {
    let scanned = 0;
    for (let edge = observer.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
      if (edge.source === source) return true;
      if (edge === cursor) return false;
      if (++scanned === 32) {
        index = { sources: new Set(), through: edge };
        observer.readIndex = index;
        for (let prefix = observer.dependenciesHead; prefix !== edge; ) {
          index.sources.add((prefix as Edge).source);
          prefix = (prefix as Edge).nextDependency;
        }
        index.sources.add(edge.source);
        break;
      }
    }
    if (index === undefined) return false;
  }
  while (index.through !== cursor) {
    index.through = index.through.nextDependency as Edge;
    index.sources.add(index.through.source);
  }
  return index.sources.has(source);
};

/** Only a walk that meets a cycle needs these records. A forwarded error
 * has no durable result. A fallback is a result even when it is undefined.
 * The same walk may retry a closing read after its origin caught the cycle. */
interface CycleRead {
  readonly clock: number;
  forwarded: CycleError | undefined;
}

/** Identify closing edges while the run and its ancestors are still active.
 * Keep forward edges outside the loop, including the path to a stored error.
 * Only a source that is active now closes a cycle: one that was active in an
 * earlier run of this walk has finished, and its edge is the way back to the
 * inputs once the cycle is gone. */
const finishCycle = (
  graph: Graph,
  node: Node,
  clock: number,
  forwarded: CycleError | undefined,
): boolean => {
  graph.cycleReads ??= new Map();
  const reads = graph.cycleReads;
  let entry = reads.get(node);
  if (entry === undefined || entry.clock !== clock) {
    entry = { clock, forwarded };
    reads.set(node, entry);
  } else {
    entry.forwarded = forwarded;
  }
  let closed = false;
  let previous: Edge | undefined;
  for (let edge = node.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
    const source = edge.source;
    if (source.computing || source.cursor !== undefined) {
      // A second traversal can close the cycle in the opposite direction.
      // Keep a live path to the other member's inputs. A self-read or a
      // source that only reads us contributes no other input. The last
      // owner releases any surviving ring through detachUnowned.
      const first = source.dependenciesHead;
      const returnsOnlyHere = first?.source === node && first.nextDependency === undefined;
      if (edge.linked && source !== node && !returnsOnlyHere) {
        previous = edge;
        closed = true;
        continue;
      }
      if (node.cursor === edge) node.cursor = previous;
      if (previous === undefined) node.dependenciesHead = edge.nextDependency;
      else previous.nextDependency = edge.nextDependency;
      if (edge.linked) unsubscribe(graph, edge);
      closed = true;
    } else {
      previous = edge;
    }
  }
  return closed;
};

/** A forwarder cannot return its empty slot. Until the origin catches the
 * error, a second read in the walk sees the same throw. Once it has caught
 * it, retry against its fallback, keeping the original closing edge cut. */
const retryForwarded = (graph: Graph, node: Node): boolean => {
  const error = graph.cycleReads?.get(node)?.forwarded;
  if (error === undefined) return false;
  const origin = error.origin;
  if (
    origin.computing ||
    origin.cursor !== undefined ||
    (origin.status === ERROR && origin.value === error)
  ) {
    if (graph.active !== undefined) record(graph, node);
    throw error;
  }
  node.walkedAt = 0;
  return true;
};

// A branch switch needs its old links until the run finishes. Reuse
// one discarded edge on the next insertion before an existing edge.
// No lookup on an append or first run. No live endpoints in the spare.
const spareEdges = new WeakMap<Graph, { edge: Edge | undefined }>();
// Keep ordinary scratch reusable. Drop the backing storage after an
// exceptional walk (about 64 KiB of slots at eight bytes per entry).
const maximumRetainedEdges = 8192;
const detachedEndpoint = {} as Node;

// Keep the spare lookup out of the code inlined into ordinary reads.
// A spare is detached, so it counts as an insertion just like a new edge.
const takeSpare = (observer: Node, source: Node, next: Edge): Edge | undefined => {
  const spare = spareEdges.get(observer.graph);
  if (spare?.edge === undefined) return undefined;
  const edge = spare.edge;
  spare.edge = undefined;
  observer.added = true;
  edge.observer = observer;
  edge.source = source;
  edge.version = source.version;
  edge.nextDependency = next;
  return edge;
};

const recordMiss = (
  observer: Node,
  source: Node,
  cursor: Edge | undefined,
  next: Edge | undefined,
): void => {
  // A branch changed one read. Move the following match ahead of the
  // skipped edge, leaving both subscriptions intact until the run ends.
  // Each subsequent match can pass that same skipped edge in one step.
  let edge: Edge | undefined;
  if (next !== undefined) {
    const following = next.nextDependency;
    if (following !== undefined && following.source === source) {
      next.nextDependency = following.nextDependency;
      following.nextDependency = next;
      following.version = source.version;
      edge = following;
    } else {
      edge = takeSpare(observer, source, next);
    }
  }
  if (edge === undefined) {
    edge = {
      source,
      observer,
      version: source.version,
      nextDependency: next,
      previousObserver: undefined,
      nextObserver: undefined,
      linked: false,
    };
    observer.added = true;
  }
  if (cursor === undefined) {
    observer.dependenciesHead = edge;
  } else {
    cursor.nextDependency = edge;
  }
  observer.cursor = edge;
};

/** Whether `node`'s edges belong in their sources' observer lists. */
const observed = (node: Node): boolean =>
  node.kind === DERIVED ? node.observers > 0 : node.linked;

/**
 * Ends a run: drops the edges after the last one read, then, only when an
 * observed run added an edge or dropped a linked one, reconciles.
 * `recompute` and `runWatch` hold copies of its case with nothing to drop;
 * change all three together.
 */
const finishRun = (graph: Graph, node: Node): void => {
  const last = node.cursor;
  const stale = last === undefined ? node.dependenciesHead : last.nextDependency;
  if (last === undefined) {
    node.dependenciesHead = undefined;
  } else {
    last.nextDependency = undefined;
  }
  node.cursor = undefined;
  if (stale?.linked) {
    // Without an insertion all retained edges came from the same linked
    // list as the tail. Moving an edge leaves its subscription intact.
    // Reconcile still detaches the stale suffix in order.
    reconcile(graph, node, stale, node.added && observed(node));
  } else if (node.added && observed(node)) {
    reconcile(graph, node, stale, true);
  }
  node.added = false;
  node.readIndex = undefined;
};

/**
 * Ends a run numbered `failedRun` that threw. It does not know what it would
 * have read, so it keeps the edges after its last read too, but for sources
 * it read.
 */
const finishFailedRun = (graph: Graph, node: Node, failedRun: number): void => {
  const last = node.cursor;
  const stale = last === undefined ? node.dependenciesHead : last.nextDependency;
  // Without an insertion the old tail cannot duplicate a read. Keep it unchanged.
  if (!node.added) {
    node.cursor = undefined;
    node.readIndex = undefined;
    return;
  }
  if (stale !== undefined) {
    // Nested reads may have replaced any readBy in the prefix. All nested
    // runs have ended. Restore this run's mark in one pass before splitting
    // the old tail. Enclosing runs still see a later run number.
    if (last !== undefined && graph.runs !== failedRun) {
      for (
        let edge = node.dependenciesHead;
        edge !== undefined && edge !== stale;
        edge = edge.nextDependency
      ) {
        edge.source.readBy = failedRun;
      }
    }
    let kept: Edge | undefined;
    let keptEnd: Edge | undefined;
    let dropped: Edge | undefined;
    let droppedEnd: Edge | undefined;
    for (let edge: Edge | undefined = stale; edge !== undefined; ) {
      const following: Edge | undefined = edge.nextDependency;
      edge.nextDependency = undefined;
      if (edge.source.readBy === failedRun) {
        if (droppedEnd === undefined) {
          dropped = edge;
        } else {
          droppedEnd.nextDependency = edge;
        }
        droppedEnd = edge;
      } else {
        if (keptEnd === undefined) {
          kept = edge;
        } else {
          keptEnd.nextDependency = edge;
        }
        keptEnd = edge;
      }
      edge = following;
    }
    // The kept edges go back in place, the dropped ones after them, and the
    // cursor at the last kept: `finishRun` drops the rest.
    if (keptEnd !== undefined) {
      keptEnd.nextDependency = dropped;
    }
    if (last === undefined) {
      node.dependenciesHead = kept ?? dropped;
    } else {
      last.nextDependency = kept ?? dropped;
    }
    node.cursor = keptEnd ?? last;
  }
  finishRun(graph, node);
};

/**
 * Makes the observer lists match `node`'s edges. A source still read keeps
 * its old edge, and so its place among the source's observers; a source
 * newly read is linked, when `node` is `observing`; a source no longer read
 * is unlinked. The caller passes `observing`, since it often knows it already.
 */
const reconcile = (graph: Graph, node: Node, stale: Edge | undefined, observing: boolean): void => {
  // A run reads each source once. Index the old suffix by putting a
  // one-based position on each source. No mark or user callback runs
  // during reconciliation, so the mark stack is free until we return.
  const oldEdges = graph.markStack;
  let count = 0;
  if (stale?.linked) {
    for (let edge: Edge | undefined = stale; edge !== undefined; edge = edge.nextDependency) {
      oldEdges[count] = edge;
      edge.source.staleStamp = ++count;
    }
  }
  if (observing) {
    let previous: Edge | undefined;
    for (
      let edge = node.dependenciesHead;
      edge !== undefined;
      previous = edge, edge = edge.nextDependency
    ) {
      if (edge.linked) continue;
      const source = edge.source;
      if (source.staleStamp === 0) {
        subscribe(graph, edge);
      } else {
        // Restore the old subscription in the new read order. A zero
        // position tells the final pass that this edge stayed live.
        const old = oldEdges[source.staleStamp - 1] as Edge;
        source.staleStamp = 0;
        old.version = edge.version;
        old.nextDependency = edge.nextDependency;
        if (previous === undefined) {
          node.dependenciesHead = old;
        } else {
          previous.nextDependency = old;
        }
        edge = old;
      }
    }
  }
  for (let index = 0; index < count; index++) {
    const edge = oldEdges[index] as Edge;
    oldEdges[index] = undefined;
    if (edge.source.staleStamp === 0) continue;
    edge.source.staleStamp = 0;
    // An earlier unlink can detach an entire unowned ring.
    if (edge.linked) unsubscribe(graph, edge);
    if (index + 1 === count) {
      // Only a discarded tail has no successor. Clear both endpoints.
      edge.source = detachedEndpoint;
      edge.observer = detachedEndpoint;
      const spare = spareEdges.get(graph);
      if (spare === undefined) spareEdges.set(graph, { edge });
      else spare.edge = edge;
    }
  }
  if (count > maximumRetainedEdges) oldEdges.length = 0;
};

/* ------------------------------------------------------------ computing */

/** What derives now, as an error names it: a stage recipe, or the innermost computing value. */
const derivingLabel = (graph: Graph): string =>
  (graph.place & placeRecipe) !== 0
    ? "a stage recipe"
    : ((graph.place >>> placeKindShift === placeKind.compute ? graph.active : graph.shadowed)
        ?.label ?? "a derived value");

const derivingWriteError = (graph: Graph): Error =>
  new SorusUsageError(
    "sorus/write-while-computing",
    `sorus: ${derivingLabel(graph)} cannot write while it computes`,
  );

/** 4 is `placeDeriving`, written out: hooks, writes, and observes ask this. */
const isDeriving = (graph: Graph): boolean => (graph.place & 4) !== 0;

const checkObserving = (graph: Graph): void => {
  if ((graph.place & 4) !== 0) {
    throw new SorusUsageError(
      "sorus/observe-while-computing",
      `sorus: ${derivingLabel(graph)} cannot observe or release while it computes`,
    );
  }
};

/**
 * Keeps `error` as `node`'s value until a source changes. It is current as
 * of `clock`: a run's error, as of the clock the run began at, so a write a
 * hook made while it ran leaves the error due for another check.
 */
const keep = (
  graph: Graph,
  node: Node,
  error: unknown,
  cause: Node | undefined,
  clock: number,
): void => {
  node.value = error;
  node.version = ++graph.versions;
  node.status = ERROR;
  node.cause = cause;
  node.walkedAt = graph.walk;
  node.walkedClock = clock;
};

/**
 * Runs a derived value's compute and keeps the result: a value, or an error
 * kept until a source changes. A cycle error from another origin is handed
 * on: the node keeps no value, but a forward edge survives for recovery.
 */
const recompute = (graph: Graph, node: Node, cause: Node | undefined): void => {
  // Current as of the clock the run began at: a write a hook makes while it
  // runs leaves the value due for another check.
  const clock = graph.clock;
  const outer = graph.active;
  const outerPlace = graph.place;
  const outerRun = graph.run;
  graph.active = node;
  // `nextPlace` for a compute, inline: `(outer & computeKeeps) | computeWord`.
  graph.place = (outerPlace & 1987) | 12340;
  const run = ++graph.runs;
  graph.run = run;
  // Both successful and failed runs leave the cursor clear and added false.
  node.computing = true;
  let value: unknown;
  let thrown = false;
  let passedOn = false;
  let linkedBack = false;
  let same = false;
  try {
    value = (node.compute as (argument: unknown) => unknown)(graph.argument);
    if (node.status === VALUE) {
      // Equals is part of the compute, untracked: it cannot observe or write.
      graph.active = undefined;
      same = node.equals(node.value, value);
    }
  } catch (error) {
    // Equals runs with the run set aside; a cycle it hands on is the run's read.
    graph.active = node;
    thrown = true;
    value = error;
    if (error instanceof CycleError && error.origin !== node) {
      passedOn = true;
    }
  } finally {
    // A read inside the run waits: whatever the compute did with that, the
    // run discards its unfinished result and hands the wait on.
    if (graph.suspended !== undefined) {
      passedOn = true;
      value = suspension;
    }
    // Decide which edges can be linked before clearing computing. A retry
    // that used a volatile fallback still owns its earlier closing reads.
    node.volatile = graph.cycleRun >= run || graph.volatileRun === run;
    if (node.volatile || passedOn) {
      const forwarded = passedOn && value !== suspension ? (value as CycleError) : undefined;
      if (graph.cycleRun >= run || forwarded !== undefined || graph.cycleReads?.has(node)) {
        linkedBack = finishCycle(graph, node, clock, forwarded);
        node.volatile = true;
      }
    }
    node.computing = false;
    // Not dirty (`linked` on a derived value): a mark during the run leaves
    // the value stale with its clock, and the walk finds that change by its
    // version.
    node.linked = false;
    graph.active = outer;
    graph.place = outerPlace;
    graph.run = outerRun;
    if (passedOn) {
      finishFailedRun(graph, node, run);
    } else {
      // `finishRun`'s case with nothing to drop, inline: Hermes does not inline it.
      // `finishRun` and `runWatch` hold the same code; change all three together.
      // The run moved the cursor since it was cleared; TypeScript cannot see that.
      // region finish-run-clean
      const last = node.cursor as Edge | undefined;
      const stale = last === undefined ? node.dependenciesHead : last.nextDependency;
      if (stale === undefined) {
        node.cursor = undefined;
        node.readIndex = undefined;
        if (node.added) {
          // `reconcile` with nothing stale: link each new edge when observed.
          // A first compute is unobserved and links nothing.
          node.added = false;
          // region-differs: whether the node is observed, by kind
          if (node.observers > 0) {
            for (let edge = node.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
              if (!edge.linked) {
                subscribe(graph, edge);
              }
            }
          }
        }
      } else {
        finishRun(graph, node);
      }
      // endregion finish-run-clean
    }
  }
  if (node.volatile) {
    node.walkedAt = graph.walk;
    node.walkedClock = clock;
  }
  if (passedOn) {
    cold.passOn(node, value, cause);
  }
  if (thrown) {
    keep(graph, node, value, cause, clock);
    return;
  }
  if (!same) {
    node.value = value;
    node.version = ++graph.versions;
  }
  if (linkedBack) {
    node.status = EMPTY;
    node.cause = cause;
    return;
  }
  node.status = VALUE;
  node.cause = cause;
  if (!node.volatile) {
    node.checkedAt = clock;
  }
};

/**
 * A full walk that found no change can stop checking this result on
 * unrelated writes. Every derived input must already have the same
 * guarantee. In particular a cycle can cut a link needed for retry, and
 * an error can outlive the walk that caught it. Neither proves freshness.
 *
 * Promote only after a successful check, never on recomputation or link.
 * A changing value pays nothing for the proof. Do not carry the proof
 * across a write during the walk, or beyond the last observer.
 */
const canStayLive = (graph: Graph, node: Node, clock: number): boolean => {
  if (node.observers === 0 || clock !== graph.clock) return false;
  for (let edge = node.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
    if (edge.source.kind === DERIVED && !edge.source.live) return false;
  }
  // A second write in this batch must reach the newly current result,
  // even if it writes the very same source again.
  if (graph.lastMarked !== undefined) {
    graph.markFloor = clock;
    graph.lastMarked = undefined;
  }
  return true;
};

/** Refreshes a derived value inside the caller's walk. Observers only
 * compare their sources. Only derived values enter the walk, so each can
 * borrow its round link for the return path. The root has no parent. Clear
 * both fields before calling user code and unwind only this walk on error. */
const refresh = (graph: Graph, root: Node): void => {
  if (root.computing || root.cursor !== undefined) {
    throw meetCycle(graph, root);
  }
  if (root.status === EMPTY) {
    recompute(graph, root, undefined);
    return;
  }
  let first = root.dependenciesHead;
  if (root.linked && first !== undefined) {
    if (first.nextDependency === undefined) {
      recompute(graph, root, first.source);
      return;
    }
    // Cell versions decide a leading branch without opening the walk.
    // Stop at the first other kind: it might change the result or throw.
    // Leave at least one edge for the ordinary unchanged-run checks.
    while (first.source.kind === CELL) {
      if (first.source.version !== first.version) {
        recompute(graph, root, first.source);
        return;
      }
      if (first.nextDependency === undefined) break;
      first = first.nextDependency;
    }
  }
  let current: Node | undefined = root;
  const clock = graph.clock;
  const walk = graph.walk;
  if (first === undefined) {
    if (root.status === ERROR || root.volatile) {
      root.walkedAt = walk;
      root.walkedClock = clock;
    } else {
      root.checkedAt = clock;
    }
    return;
  }
  root.cursor = first;
  let cause: Node | undefined;
  // The node the walk last finished: its parent resumes at the edge to it.
  let finished: Node | undefined;
  try {
    while (current !== undefined) {
      const node: Node = current;
      let edge = node.cursor;
      let descended = false;
      // A node that resumes takes back what its edges before the walk below showed.
      let volatile = finished !== undefined && node.volatile;
      cause = undefined;
      if (finished !== undefined) {
        // The edge to the source just finished: one current or checked this
        // walk tells by its version alone, with no second visit.
        // A recompute below can move the clock (an atom lost its last
        // observer): a stamp from the later clock is at least as recent, and
        // one that failed this test would be walked again without end.
        if (
          finished.checkedAt >= clock ||
          (finished.walkedAt === walk && finished.walkedClock >= clock)
        ) {
          if (finished.version !== (edge as Edge).version) {
            // A changed child decides the parent with no look at the rest.
            current = node.nextInRound;
            node.nextInRound = undefined;
            node.cursor = undefined;
            recompute(graph, node, finished);
            finished = node;
            continue;
          }
          if (finished.volatile) {
            volatile = true;
          }
          edge = (edge as Edge).nextDependency;
        }
        finished = undefined;
      }
      while (edge !== undefined) {
        const source = edge.source;
        if (source.kind === DERIVED) {
          if (
            source.checkedAt < clock &&
            !source.live &&
            (source.walkedAt !== walk || source.walkedClock < clock)
          ) {
            if (source.computing || source.cursor !== undefined) {
              // An edge loops back to a value that computes or that this walk
              // is inside: the run that recorded it read something that reads
              // it now. The edge counts as a change, so the run runs again; a
              // run that still reads the value meets the cycle in that read.
              cause = source;
              break;
            }
            const sourceFirst = source.dependenciesHead;
            if (source.status === EMPTY) {
              recompute(graph, source, undefined);
            } else if (
              source.linked &&
              sourceFirst !== undefined &&
              sourceFirst.nextDependency === undefined
            ) {
              // Dirty (`linked` on a derived value) with one source: it
              // recomputes with no walk below.
              recompute(graph, source, sourceFirst.source);
            } else if (sourceFirst !== undefined) {
              if (node.cursor !== edge) node.cursor = edge;
              // Preserve volatility from earlier sources across the descent.
              node.volatile = volatile;
              source.cursor = sourceFirst;
              source.nextInRound = node;
              current = source;
              descended = true;
              break;
            } else if (source.status === ERROR || source.volatile) {
              source.walkedAt = walk;
              source.walkedClock = clock;
            } else {
              source.checkedAt = clock;
            }
          }
          if (source.volatile) {
            volatile = true;
            if (source.status === EMPTY) {
              // Checked this walk, and it passed a cycle's error on: its
              // version still describes the value it lost. The reader runs
              // again and meets the error in its read.
              cause = source;
              break;
            }
          }
        } else if (source.kind === ATOM && source.volatile) {
          if (source.walkedAt !== walk) {
            source.walkedAt = walk;
            source.version = ++graph.versions;
          }
          volatile = true;
        }
        if (source.version !== edge.version) {
          cause = source;
          break;
        }
        edge = edge.nextDependency;
      }
      if (descended) {
        continue;
      }
      current = node.nextInRound;
      node.nextInRound = undefined;
      node.cursor = undefined;
      finished = node;
      if (cause !== undefined) {
        recompute(graph, node, cause);
      } else {
        node.volatile = volatile;
        if (volatile || node.status === ERROR) {
          node.walkedAt = walk;
          node.walkedClock = clock;
        } else {
          node.checkedAt = clock;
          if (node.observers !== 0) node.live = canStayLive(graph, node, clock);
        }
      }
    }
  } catch (error) {
    while (current !== undefined) {
      const node: Node = current;
      current = node.nextInRound;
      node.nextInRound = undefined;
      if (error instanceof CycleError && error.origin === node) {
        // The waiting child's version still describes its old value.
        // Recovery to an equal value must also displace this error.
        const interrupted = node.cursor as Edge;
        if (interrupted.source.status === VALUE) interrupted.version = -1;
        // The cycle closed on a value mid-walk: it keeps the error, like one
        // that closed mid-compute, as of the clock the walk began at, so a
        // write a hook made during the walk leaves it due for another check.
        keep(graph, node, error, undefined, clock);
      }
      node.cursor = undefined;
    }
    throw error;
  }
};

/** Stop at the first changed version. A plain watch reports a cycle
 * during settle. A deferred reaction meets a stored cycle in its read. */
const sourcesChanged = (graph: Graph, node: Node, settling = false): boolean => {
  if (graph.walkDepth++ === 0) {
    graph.walk++;
  }
  const walk = graph.walk;
  try {
    for (let edge = node.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
      const source = edge.source;
      if (source.kind === DERIVED) {
        if (
          source.checkedAt < graph.clock &&
          !source.live &&
          (source.walkedAt !== walk || source.walkedClock !== graph.clock)
        ) {
          refresh(graph, source);
        }
      } else if (source.kind === ATOM && source.volatile && source.walkedAt !== walk) {
        source.walkedAt = walk;
        source.version = ++graph.versions;
      }
      if (source.version !== edge.version) {
        return true;
      }
    }
  } catch (error) {
    if (
      !settling &&
      error instanceof CycleError &&
      error.origin.status === ERROR &&
      error.origin.value === error
    ) {
      // The cycle closed and its origin keeps the error as its value: a
      // change like any other, and the observer hears when it resolves.
      return true;
    }
    // Report a plain watch's error here. An open cycle also propagates to its caller.
    throw error;
  } finally {
    if (--graph.walkDepth === 0 && graph.cycleReads !== undefined) graph.cycleReads = undefined;
  }
  return false;
};

/**
 * Resume the first suspended read, deepest value first. The caller keeps
 * one walk and one compute level open for all retries. Waiting values count
 * as computing so a cycle longer than the depth limit still meets itself.
 */
const resumeBounded = (graph: Graph, node: Node, stoppedAt: Node): void => {
  let target = stoppedAt;
  graph.suspended = undefined;
  node.computing = true;
  const waiting = [node];
  const outermost = graph.restarts === undefined;
  try {
    for (;;) {
      try {
        if (target.status === EMPTY) {
          recompute(graph, target, undefined);
        } else {
          refresh(graph, target);
        }
      } catch (error) {
        if (error instanceof CycleError && waiting.includes(error.origin)) {
          // The cycle closed on a value that waits: it keeps the error, as
          // one that closed mid-compute, and is settled, so it waits no more.
          error.origin.computing = false;
          keep(graph, error.origin, error, undefined, graph.clock);
          waiting.splice(waiting.indexOf(error.origin), 1);
        } else if (error !== suspension) {
          throw error;
        }
      }
      const stopped = graph.suspended;
      graph.suspended = undefined;
      if (stopped !== undefined) {
        target.computing = true;
        waiting.push(target);
        target = stopped;
        continue;
      }
      const next = waiting.pop();
      if (next === undefined) {
        return;
      }
      next.computing = false;
      countRestart(graph, next);
      target = next;
    }
  } finally {
    graph.suspended = undefined;
    if (outermost) graph.restarts = undefined;
    for (const waited of waiting) waited.computing = false;
  }
};

/**
 * Counts one more run of `target` within the outermost bounded driver's
 * read, making the map at the first restart, and throws
 * `sorus/depth-rebuilt` past `maximumRestarts`.
 */
const countRestart = (graph: Graph, target: Node): void => {
  let restarts = graph.restarts;
  if (restarts === undefined) {
    restarts = new Map();
    graph.restarts = restarts;
  }
  const count = (restarts.get(target) ?? 0) + 1;
  if (count > maximumRestarts) {
    throw rebuiltError(target);
  }
  restarts.set(target, count);
};

/**
 * What the bounded driver throws when it would run `target` again more than
 * `maximumRestarts` times in one outer read: a value that makes a new chain
 * deeper than the limit on every run never reaches the value computed for it.
 */
const rebuiltError = (target: Node): Error =>
  new SorusUsageError(
    "sorus/depth-rebuilt",
    `sorus: ${target.label ?? "a computed value"} stopped past depth ${maximumComputeDepth} and ran again more than ${maximumRestarts} times in one read, as one that makes a new chain of computed values each time it computes does; make the chain outside the computed value and read it there`,
  );

/** The slow branch of a derived read: not current. Records the read on the paths that throw, so the reader follows a value that throws. */
const refreshForRead = (graph: Graph, node: Node): void => {
  if (node.live) {
    node.checkedAt = graph.clock;
    return;
  }
  // A stamp on an empty node can represent a fallback or a forwarded
  // error. Only the former can supply a value to another read in this walk.
  if (
    node.walkedAt !== graph.walk ||
    node.walkedClock !== graph.clock ||
    graph.walkDepth === 0 ||
    (node.status === EMPTY && retryForwarded(graph, node))
  ) {
    // The outermost read is a scope: what its computes make due, write, or
    // release settles once the read is over, never in the middle of it.
    const opened = graph.depth === 0;
    if (opened) {
      graph.depth++;
    }
    let failed = true;
    try {
      if (node.computing || node.cursor !== undefined) {
        throw meetCycle(graph, node);
      } else if (
        node.status !== EMPTY &&
        graph.computeDepth === 0 &&
        // 4 is `placeDeriving`, written out: this runs on every stale read.
        (graph.place & 4) === 0
      ) {
        // A cached outer read keeps the iterative path. Only a stale read
        // reached through a compute needs the bounded retry driver.
        if (graph.walkDepth++ === 0) graph.walk++;
        try {
          refresh(graph, node);
        } finally {
          if (--graph.walkDepth === 0 && graph.cycleReads !== undefined)
            graph.cycleReads = undefined;
        }
      } else if (graph.computeDepth === 0) {
        // Try once in this frame. Only a suspended read needs the loop and
        // waiting list. Keep the same walk open across every retry.
        if (graph.walkDepth++ === 0) graph.walk++;
        graph.computeDepth = 1;
        try {
          if (node.status === EMPTY) recompute(graph, node, undefined);
          else {
            const first = node.dependenciesHead;
            if (node.linked && first !== undefined && first.nextDependency === undefined)
              recompute(graph, node, first.source);
            else refresh(graph, node);
          }
        } catch (error) {
          if (error !== suspension || graph.suspended === undefined) throw error;
          resumeBounded(graph, node, graph.suspended);
        } finally {
          graph.computeDepth = 0;
          if (--graph.walkDepth === 0 && graph.cycleReads !== undefined)
            graph.cycleReads = undefined;
        }
      } else {
        // Only reads reached through user code nest. The iterative freshness
        // walk stays lazy: a changed earlier source may drop a later branch.
        // Once a read waits, every stale read after it waits too: a compute
        // that caught the wait and read on would descend to the limit again,
        // once per catching compute above it.
        if (graph.suspended !== undefined) {
          throw suspension;
        }
        if (graph.computeDepth === maximumComputeDepth) {
          graph.suspended = node;
          throw suspension;
        }
        graph.computeDepth++;
        if (graph.walkDepth++ === 0) {
          graph.walk++;
        }
        try {
          if (node.status === EMPTY) {
            recompute(graph, node, undefined);
          } else {
            refresh(graph, node);
          }
        } finally {
          if (--graph.walkDepth === 0 && graph.cycleReads !== undefined)
            graph.cycleReads = undefined;
          graph.computeDepth--;
        }
      }
      failed = false;
    } catch (error) {
      if (graph.active !== undefined) {
        record(graph, node);
        // A selector can catch a failed refresh above the cycle. It
        // observed the throw, not the interrupted node's cached value.
        if (error instanceof CycleError && node.status === VALUE) {
          const edge = graph.active.cursor;
          if (edge?.source === node) edge.version = -1;
        }
      }
      throw error;
    } finally {
      if (opened) {
        endObserving(graph, undefined, failed);
      }
    }
  }
  if (node.volatile) {
    graph.volatileRun = graph.run;
  }
  if (node.status === ERROR) {
    if (graph.active !== undefined) {
      record(graph, node);
    }
    throw node.value;
  }
};

/* -------------------------------------------------------------- marking */

/**
 * Marks every observer reachable from `from`, in link order, depth first;
 * schedules watches and active reactions. Calls nothing. A source marked
 * again with no link or settle step since its last mark is skipped: every
 * watch and reaction that mark reached is still scheduled, since only a settle
 * step clears a schedule and only a link adds a path. A mark also ends an
 * observed value's validity across clocks. Extending that validity opens
 * the path again.
 *
 * Each derived value that reads `from` directly takes `dirty` as its dirty
 * mark: a write passes `true`, a restore `false`, since the version put back
 * may be the one the reader took. A skipped mark leaves the marks as they
 * were, and a value that is not dirty is walked, so a skip costs a walk,
 * never a missed change.
 */
const mark = (graph: Graph, from: Node, dirty: boolean): void => {
  let edge = from.observersHead;
  if (edge === undefined) {
    return;
  }
  if (from === graph.lastMarked) {
    return;
  }
  const stack = graph.markStack;
  const stamp = graph.clock;
  const floor = graph.markFloor;
  let top = 0;
  for (;;) {
    if (edge === undefined) {
      if (top === 0) {
        if (stack.length > maximumRetainedEdges) stack.length = 0;
        graph.lastMarked = from;
        return;
      }
      top--;
      edge = stack[top];
      stack[top] = undefined;
      continue;
    }
    let observer = edge.observer;
    const next = edge.nextObserver;
    if (observer.kind === DERIVED) {
      if (edge.source === from) {
        // `linked` on a derived value is its dirty mark.
        observer.linked = dirty;
      }
      if (observer.markedAt > floor && observer.markedAt > observer.checkedAt) {
        edge = next;
        continue;
      }
      observer.markedAt = stamp;
      observer.live = false;
      const first = observer.observersHead;
      if (first === undefined) {
        edge = next;
        continue;
      }
      if (first.nextObserver !== undefined || first.observer.kind === DERIVED) {
        if (next !== undefined) stack[top++] = next;
        edge = first;
        continue;
      }
      // A sole terminal observer can join the queue here. Preserve the
      // sibling in next instead of pushing it just to pop it again.
      observer = first.observer;
    }
    if (observer.nextDue === undefined) {
      // Appended to the queue for the next round, written out as in `runWatch`.
      // region queue-due (observer=node)
      observer.nextDue = endOfDue;
      const tail = graph.dueTail;
      if (tail === undefined) {
        graph.dueHead = observer;
      } else {
        tail.nextDue = observer;
      }
      graph.dueTail = observer;
      // endregion queue-due
    }
    edge = next;
  }
};

/** The settle after a write outside a batch. */
const settleIfDue = (graph: Graph): void => {
  if (graph.depth === 0 && (graph.dueHead !== undefined || graph.hooksDue.length !== 0)) {
    settle(graph, false, undefined);
  }
};

/**
 * Closes a batch and settles it. After a run that `failed`, an error the
 * settle throws goes to the host, so the run's error is the one the caller
 * sees.
 */
const endBatch = (graph: Graph, failed: boolean): void => {
  graph.depth--;
  if (graph.depth !== 0 || (graph.dueHead === undefined && graph.hooksDue.length === 0)) {
    return;
  }
  if (!failed) {
    settle(graph, false, undefined);
    return;
  }
  try {
    settle(graph, false, undefined);
  } catch (hidden) {
    reportHidden(hidden);
  }
};

/**
 * Closes an observing call's scope, or a read's, and settles it. A
 * reporter's error goes to the host, except one from `owner`'s own run,
 * which is thrown once the settle is over. When the call `failed`, every one
 * goes to the host, so the call's own error is the one thrown.
 */
const endObserving = (graph: Graph, owner: Node | undefined, failed: boolean): void => {
  graph.depth--;
  if (graph.depth !== 0 || (graph.dueHead === undefined && graph.hooksDue.length === 0)) {
    return;
  }
  settleObserving(graph, owner, failed);
};

/**
 * The settle `endObserving` runs once the outermost scope closes with work
 * due. `watch` and `disposeWatch` make that check themselves and call this
 * only when it is due, which saves a call on every watch made and disposed.
 */
const settleObserving = (graph: Graph, owner: Node | undefined, failed: boolean): void => {
  if (!failed) {
    settle(graph, true, owner);
    return;
  }
  try {
    settle(graph, true, undefined);
  } catch (hidden) {
    reportHidden(hidden);
  }
};

/* ------------------------------------------------------------- watching */

const runWatch = (graph: Graph, watch: Node): void => {
  const source = watch.cause;
  const edge = watch.dependenciesHead;
  let value: unknown;
  // A successful freshness check already read a fixed watch's only input.
  // A failed read may also have recorded a cycle origin. Run the full
  // reconciliation until the single fixed edge is restored.
  if (
    source !== undefined &&
    edge !== undefined &&
    edge.source === source &&
    edge.nextDependency === undefined &&
    (source.kind === CELL || source.checkedAt >= graph.clock || source.live)
  ) {
    edge.version = source.version;
    value = source.value;
  } else {
    if (graph.walkDepth++ === 0) {
      graph.walk++;
    }
    const outer = graph.active;
    const outerPlace = graph.place;
    const outerRun = graph.run;
    const clock = graph.clock;
    graph.active = watch;
    // `nextPlace` for a select, inline: `(outer & placeConditions) | selectWord`.
    graph.place = (outerPlace & 4095) | 16432;
    const run = ++graph.runs;
    graph.run = run;
    let failedRun = run;
    try {
      if (source === undefined) {
        value = (watch.compute as (argument: unknown) => unknown)(graph.argument);
      } else {
        value =
          source.kind === CELL
            ? readCell(source as CellNode<unknown>)
            : readDerived(source as DerivedNode<unknown>);
      }
      failedRun = 0;
    } catch (error) {
      if (error instanceof CycleError && error.origin !== watch) {
        record(graph, error.origin);
      }
      throw error;
    } finally {
      graph.active = outer;
      graph.place = outerPlace;
      graph.run = outerRun;
      if (failedRun === 0) {
        // `finishRun`'s case with nothing to drop, inline, as in `recompute`;
        // change all three together.
        // The run moved the cursor since it was cleared; TypeScript cannot see that.
        // region finish-run-clean (watch=node)
        const last = watch.cursor as Edge | undefined;
        const stale = last === undefined ? watch.dependenciesHead : last.nextDependency;
        if (stale === undefined) {
          watch.cursor = undefined;
          watch.readIndex = undefined;
          if (watch.added) {
            // `reconcile` with nothing stale: a first run links every edge here.
            watch.added = false;
            // region-differs: whether the node is observed, by kind
            if (watch.linked) {
              for (
                let edge = watch.dependenciesHead;
                edge !== undefined;
                edge = edge.nextDependency
              ) {
                if (!edge.linked) {
                  subscribe(graph, edge);
                }
              }
            }
          }
        } else {
          finishRun(graph, watch);
        }
        // endregion finish-run-clean
      } else {
        finishFailedRun(graph, watch, failedRun);
      }
      // The run wrote, as an autorun's body may: a source it read before the
      // write, through an edge linked only now, changed with no mark reaching
      // it. It runs again next round if a source changed, and a run that keeps
      // changing what it read meets the round limit.
      if (graph.clock !== clock && watch.linked && watch.nextDue === undefined) {
        // Appended to the queue for the next round, written out as in `mark`.
        // region queue-due (watch=node)
        watch.nextDue = endOfDue;
        const tail = graph.dueTail;
        if (tail === undefined) {
          graph.dueHead = watch;
        } else {
          tail.nextDue = watch;
        }
        graph.dueTail = watch;
        // endregion queue-due
      }
      if (--graph.walkDepth === 0 && graph.cycleReads !== undefined) graph.cycleReads = undefined;
    }
  }
  // Both paths deliver outside tracking, after the run has restored its caller.
  const previous = watch.value;
  watch.value = value;
  if (watch.status !== EMPTY) {
    // `linked` again after `equals`: a comparator that stops the watch ends
    // it before its effect, as a stop anywhere else in a delivery does.
    if (
      watch.linked &&
      watch.effect !== undefined &&
      !watch.equals(previous, value) &&
      watch.linked
    ) {
      watch.effect(value, previous);
    }
  } else {
    watch.status = VALUE;
  }
};

const unlinkAll = (graph: Graph, node: Node): void => {
  for (let edge = node.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
    if (edge.linked) {
      unsubscribe(graph, edge);
    }
  }
};

/** What starting an observer in a closed graph throws: its realm is disposed. */
const closedError = (graph: Graph, what: string): Error =>
  new SorusUsageError(
    "sorus/realm-disposed",
    `sorus: ${what} cannot start in the disposed realm${graph.name === undefined ? "" : ` "${graph.name}"`}; make a new realm`,
  );

const disposeWatch = (graph: Graph, watch: Node): void => {
  if (!watch.linked) {
    return;
  }
  // `checkObserving`, inline: Hermes does not inline it.
  // region check-observing
  if ((graph.place & 4) !== 0) {
    checkObserving(graph);
  }
  // endregion check-observing
  watch.linked = false;
  graph.depth++;
  let failed = true;
  try {
    unlinkAll(graph, watch);
    watch.dependenciesHead = undefined;
    failed = false;
  } finally {
    if (--graph.depth === 0 && (graph.dueHead !== undefined || graph.hooksDue.length !== 0)) {
      settleObserving(graph, undefined, failed);
    }
  }
};

/**
 * A reaction's run entered straight from a compute: sets the compute aside
 * in `shadowed`, so an error inside names it, and enters `run` from the
 * compute's conditions under no kind. Off the reaction's own path, which
 * writes no field for the label; it captures nothing, so the path makes no
 * scope for a closure.
 */
const fromCompute = <Result>(
  graph: Graph,
  reaction: Reaction,
  read: (argument: never) => Result,
  pending: boolean,
): Result => {
  const outerPlace = graph.place;
  const outerShadowed = graph.shadowed;
  graph.shadowed = graph.active;
  graph.place = outerPlace & placeConditions;
  try {
    return pending ? reaction.trackPending(read) : reaction.track(read);
  } finally {
    graph.place = outerPlace;
    graph.shadowed = outerShadowed;
  }
};

/* ---------------------------------------------------------------- hooks */

/** Hooks run outside tracking and outside any compute, inside a batch, and may write. */
const runHook = (graph: Graph, hook: () => void): void => {
  const outerActive = graph.active;
  const outerPlace = graph.place;
  graph.active = undefined;
  // `nextPlace` for a hook, written out: `(outer & hookKeeps) | hook's tag`.
  graph.place = (outerPlace & 771) | 40960;
  try {
    graph.batch(hook);
  } finally {
    graph.active = outerActive;
    graph.place = outerPlace;
  }
};

/**
 * Marked begun before it runs, so a hook that throws is not run again by
 * every settle. The placeholder is a cleanup that does nothing, made for
 * this run: when the hook ends while it starts, or ends and begins again,
 * the placeholder is gone, and the cleanup this run returns runs at once.
 */
const beginHook = (graph: Graph, hooks: Hooks, start: Start): void => {
  // A hook added again while begun keeps its one begin: a second would
  // replace, and so leak, the cleanup of the first.
  if (hooks.begun.indexOf(start) !== -1) {
    return;
  }
  // A closed graph begins no hook: one would open what no later disposal ends.
  if (graph.closed) {
    return;
  }
  const placeholder = (): void => {};
  const entry: BegunHook = { hooks, start };
  hooks.begun.push(start);
  hooks.cleanups.push(placeholder);
  hooks.entries.push(entry);
  graph.begunHooks.add(entry);
  runHook(graph, () => {
    const cleanup = start();
    const at = hooks.cleanups.indexOf(placeholder);
    if (at !== -1) {
      hooks.cleanups[at] = cleanup;
    } else if (cleanup !== undefined) {
      cleanup();
    }
  });
};

const endHook = (graph: Graph, hooks: Hooks, start: Start): void => {
  const index = hooks.begun.indexOf(start);
  if (index === -1) {
    return;
  }
  const cleanup = hooks.cleanups[index];
  graph.begunHooks.delete(hooks.entries[index] as BegunHook);
  if (index === hooks.begun.length - 1) {
    hooks.begun.pop();
    hooks.cleanups.pop();
    hooks.entries.pop();
  } else {
    hooks.begun.splice(index, 1);
    hooks.cleanups.splice(index, 1);
    hooks.entries.splice(index, 1);
  }
  if (cleanup !== undefined) {
    runHook(graph, cleanup);
  }
};

// A queued node still needs its hooks at settle, even if the last start
// was removed during a compute. A cleanup may have registered a new start.
const releaseEmptyHooks = (node: Node, hooks: Hooks): void => {
  if (!hooks.due && hooks.starts.length === 0 && hooks.begun.length === 0 && node.hooks === hooks) {
    node.hooks = emptyHooks;
    // Only reuse storage at rest. A hook or settle still on the stack
    // can hold a reference to the old arrays during a reentrant removal.
    if (node.graph.depth === 0) node.graph.spareHooks = hooks;
  }
};

/**
 * Settles one hook: ends it if it was removed or `hasObservers` is false,
 * begins it if it is kept, observed, and not begun.
 */
const settleHook = (graph: Graph, hooks: Hooks, start: Start, hasObservers: boolean): void => {
  if (!hasObservers || hooks.starts.indexOf(start) === -1) {
    endHook(graph, hooks, start);
  } else if (hooks.begun.indexOf(start) === -1) {
    graph.hooksBegun++;
    beginHook(graph, hooks, start);
  }
};

/**
 * Starts the hooks of a source observed at the settle, ending those removed
 * inside a compute; stops every hook of one no longer observed. One that
 * throws does not stop the rest: every error reaches the settle's reporter,
 * and only its first failure is kept. An earlier hook that
 * observes or releases the source only makes it due again: the next pass
 * settles what this one did.
 */
const settleHooksOf = (
  graph: Graph,
  node: Node,
  observing: boolean,
  owner: Node | undefined,
): unknown => {
  const hooks = node.hooks as Hooks;
  if (hooks === queuedEmptyHooks) {
    node.hooks = emptyHooks;
    return noFailure;
  }
  hooks.due = false;
  const hasObservers = node.observers > 0;
  hooks.started = hasObservers;
  if (
    hasObservers
      ? hooks.begun.length === hooks.starts.length && !hooks.endsDue
      : hooks.begun.length === 0
  ) {
    hooks.endsDue = false;
    releaseEmptyHooks(node, hooks);
    return noFailure;
  }
  hooks.endsDue = false;
  // For a single callback, reading it before the call is the whole
  // snapshot. Keep the original count even if it adds another hook.
  const count = hooks.begun.length + (hasObservers ? hooks.starts.length : 0);
  const each =
    count === 1
      ? hooks.begun.length === 1
        ? hooks.begun
        : hooks.starts
      : hasObservers
        ? [...hooks.begun, ...hooks.starts]
        : [...hooks.begun];
  let firstFailure = noFailure;
  for (let index = 0; index < count; index++) {
    try {
      settleHook(graph, hooks, each[index] as Start, hasObservers);
    } catch (error) {
      const failure = reportSettling(graph, error, undefined, observing, owner);
      if (firstFailure === noFailure) {
        firstFailure = failure;
      }
    }
  }
  releaseEmptyHooks(node, hooks);
  return firstFailure;
};

/**
 * Adds a hook. On a source observed as of its last settle, it begins at
 * once, or, inside a batch, a settle, or a compute, at the settle, if the
 * source is observed then; `now` begins it at once regardless. The function
 * it returns ends the hook at once, or, inside a compute, at the settle, so
 * a cleanup never runs while a computed value links. A hook or cleanup run
 * here sends its error to the reporter, so the caller still gets the
 * function that removes it.
 */
const addHook = (graph: Graph, node: Node, start: Start, now: boolean): (() => void) => {
  if (node.hooks === undefined || node.hooks === emptyHooks || node.hooks === queuedEmptyHooks) {
    const spare = graph.spareHooks;
    if (spare === undefined) {
      node.hooks = makeHooks(node.observers > 0, node.hooks === queuedEmptyHooks);
    } else {
      graph.spareHooks = undefined;
      spare.started = node.observers > 0;
      spare.due = node.hooks === queuedEmptyHooks;
      spare.endsDue = false;
      node.hooks = spare;
    }
  }
  const hooks = node.hooks;
  const index = hooks.starts.indexOf(start);
  // Publish the remover before beginHook can reenter and register again.
  const remove = index === -1 ? hookRemover(node, start) : (hooks.removers[index] as () => void);
  if (index === -1) {
    hooks.starts.push(start);
    hooks.removers.push(remove);
  }
  let begin = now;
  if (!now && (hooks.started || node.observers > 0)) {
    if (graph.depth > 0 || isDeriving(graph)) {
      queueHooks(graph, node);
    } else {
      begin = hooks.started && !hooks.due;
    }
  }
  if (begin) {
    try {
      beginHook(graph, hooks, start);
    } catch (error) {
      graph.reportAside(error);
    }
  }
  return remove;
};

const hookRemover = (node: Node, start: Start): (() => void) => {
  // A remover belongs to its own registration: once it has run, it does
  // nothing, so calling it again never ends a later registration of the
  // same start.
  // A retained remover must not keep the source or its callback alive.
  // Take both before cleanup so a reentrant removal is already a no-op.
  let source: Node | undefined = node;
  let registered: Start | undefined = start;
  return () => {
    if (source === undefined || registered === undefined) {
      return;
    }
    const target = source;
    const callback = registered;
    source = undefined;
    registered = undefined;
    const owner = target.graph;
    const active = target.hooks as Hooks;
    const index = active.starts.indexOf(callback);
    if (index !== -1) {
      if (index === active.starts.length - 1) {
        active.starts.pop();
        active.removers.pop();
      } else {
        active.starts.splice(index, 1);
        active.removers.splice(index, 1);
      }
    }
    if (isDeriving(owner) && active.begun.indexOf(callback) !== -1) {
      active.endsDue = true;
      queueHooks(owner, target);
      return;
    }
    try {
      endHook(owner, active, callback);
    } catch (error) {
      owner.reportAside(error);
    } finally {
      releaseEmptyHooks(target, active);
    }
  };
};

/* ------------------------------------------------------------- settling */

/**
 * Reports an error a settle caught, from the watcher `from` if one threw
 * it. Returns what the reporter threw, when the settle is to throw it once
 * it is over, or `noFailure`. A settle that is not `observing` follows a
 * write, so it throws the reporter's error to the writer; an observing one
 * throws only the error from `owner`'s own run, and sends the rest to the
 * host.
 */
const reportSettling = (
  graph: Graph,
  error: unknown,
  from: Node | undefined,
  observing: boolean,
  owner: Node | undefined,
): unknown => {
  try {
    graph.reporter(error);
  } catch (failure) {
    if (!observing || (from !== undefined && from === owner)) {
      return failure;
    }
    reportHidden(failure);
  }
  return noFailure;
};

/** Settles the hooks due, in one pass. Returns the first error the settle is to throw, or `noFailure`. */
const settleHooksDue = (graph: Graph, observing: boolean, owner: Node | undefined): unknown => {
  const due = graph.hooksDue;
  graph.hooksDue = graph.hooksSpare;
  let first = noFailure;
  try {
    for (let index = 0; index < due.length; index++) {
      const failure = settleHooksOf(graph, due[index] as Node, observing, owner);
      if (first === noFailure) {
        first = failure;
      }
    }
  } finally {
    empty(due);
    graph.hooksSpare = due;
  }
  graph.markFloor = graph.clock;
  graph.lastMarked = undefined;
  return first;
};

/**
 * Empties `array` and keeps its storage. On Hermes, `length = 0` frees the
 * storage, and the next round grows it again from nothing.
 */
const empty = (array: Array<Node>): void => {
  while (array.length !== 0) {
    array.pop();
  }
};

/** Clears `nextDue` on every watcher from `first` to the end of the queue. */
const dropDue = (first: Node | undefined): void => {
  let node = first;
  while (node !== undefined) {
    const after: Node | undefined = node.nextDue;
    node.nextDue = undefined;
    node = after === endOfDue ? undefined : after;
  }
};

/** Clears `nextInRound` on every watcher from `first` to the end of the round. */
const dropInRound = (first: Node | undefined): void => {
  let node = first;
  while (node !== undefined) {
    const after: Node | undefined = node.nextInRound;
    node.nextInRound = undefined;
    node = after === endOfDue ? undefined : after;
  }
};

/**
 * Runs due watchers in rounds, then the hooks due once no watcher is, until
 * nothing is due or a limit is reached. Each error is reported and the rest
 * still run; the first error a reporter threw, or without a reporter the
 * first error, is thrown once the settle is over. An `observing` settle
 * follows an observing call or a read: a reporter's error goes to the host
 * then, except one from `owner`'s own run.
 *
 * The limit on hooks counts the passes that begin one: a pass that only
 * runs cleanups ends hooks begun earlier, so a chain of cleanups settles
 * however long it is. Hooks still due at that limit wait for the next
 * settle. At the watchers' round limit, the hooks due settle without the
 * watchers, and the watchers still due are dropped.
 */
const settle = (graph: Graph, observing: boolean, owner: Node | undefined): void => {
  let unsettled: "watchers" | "hooks" | undefined;
  let watchersDropped = false;
  let firstFailure = noFailure;
  let beginningPasses = 0;
  graph.depth++;
  try {
    let round = 0;
    while (graph.dueHead !== undefined || graph.hooksDue.length !== 0) {
      if (graph.dueHead === undefined) {
        if (beginningPasses >= maximumSettleRounds) {
          unsettled = "hooks";
          break;
        }
        const begunBefore = graph.hooksBegun;
        const failure = settleHooksDue(graph, observing, owner);
        if (firstFailure === noFailure) {
          firstFailure = failure;
        }
        if (graph.hooksBegun !== begunBefore) {
          beginningPasses++;
        }
        continue;
      }
      if (round >= maximumSettleRounds || graph.closed) {
        // The watchers still due are dropped, and the hooks due settle
        // without them; a hook that schedules one again has it dropped too.
        // A closed graph runs no watcher: its realm is disposing, and a
        // cleanup's write is not a change anything is due.
        const left = graph.dueHead;
        graph.dueHead = undefined;
        graph.dueTail = undefined;
        dropDue(left);
        graph.markFloor = graph.clock;
        graph.lastMarked = undefined;
        if (!graph.closed) {
          watchersDropped = true;
        }
        continue;
      }
      round++;
      // The round takes the queue and leaves it empty, moving each watcher's
      // `nextDue` into its `nextInRound`. A watcher marked while the round
      // runs joins the queue for the next round, even one still waiting in
      // this round.
      let next: Node | undefined = graph.dueHead;
      graph.dueHead = undefined;
      graph.dueTail = undefined;
      let taken: Node | undefined = next;
      while (taken !== undefined) {
        const after: Node | undefined = taken.nextDue;
        taken.nextDue = undefined;
        taken.nextInRound = after;
        taken = after === endOfDue ? undefined : after;
      }
      graph.markFloor = graph.clock;
      graph.lastMarked = undefined;
      try {
        while (next !== undefined) {
          const node: Node = next;
          const after = node.nextInRound;
          next = after === endOfDue ? undefined : after;
          node.nextInRound = undefined;
          try {
            if (!node.linked) continue;
            if (node.kind === NOTIFIED) {
              (node.effect as () => void)();
            } else {
              // A single cell has no inputs to refresh. Compare versions
              // even after a mark: a rollback may have restored the old one.
              const edge = node.dependenciesHead;
              const changed =
                edge !== undefined && edge.source.kind === CELL && edge.nextDependency === undefined
                  ? edge.version !== edge.source.version
                  : sourcesChanged(graph, node, true);
              if (changed) {
                if (node.kind === WATCH) runWatch(graph, node);
                else (node.effect as () => void)();
              }
            }
          } catch (error) {
            const failure = reportSettling(graph, error, node, observing, owner);
            if (firstFailure === noFailure) {
              firstFailure = failure;
            }
          } finally {
            graph.markFloor = graph.clock;
            graph.lastMarked = undefined;
          }
        }
      } finally {
        // After a throw, the watchers of this round not yet run leave it.
        dropInRound(next);
      }
    }
  } finally {
    graph.depth--;
  }
  if (unsettled === undefined && watchersDropped) {
    unsettled = "watchers";
  }
  // Reported once the settle is over, so a write the reporter makes settles in turn.
  if (unsettled !== undefined && !graph.reportingUnsettled) {
    graph.reportingUnsettled = true;
    try {
      const failure = reportSettling(
        graph,
        new SorusUsageError(
          unsettled === "hooks" ? "sorus/hooks-unsettled" : "sorus/watchers-unsettled",
          unsettled === "hooks"
            ? `sorus: Source.onObserved hooks did not settle after ${maximumSettleRounds} passes`
            : `sorus: watchers did not settle after ${maximumSettleRounds} rounds`,
        ),
        undefined,
        observing,
        owner,
      );
      if (firstFailure === noFailure) {
        firstFailure = failure;
      }
    } finally {
      graph.reportingUnsettled = false;
    }
  }
  if (firstFailure !== noFailure) {
    throw firstFailure;
  }
};

/* --------------------------------------------------------------- public */

declare const cellValue: unique symbol;
declare const atomMark: unique symbol;
declare const derivedValue: unique symbol;

/** A cell holding a `Value`. A type only: every node is a plain `Node` object. */
export interface CellNode<Value> extends Node {
  readonly [cellValue]: Value;
}

/** An atom: a source with no value, changed by `touch`. */
export interface AtomNode extends Node {
  readonly [atomMark]: true;
}

/** A derived value computing a `Value`. */
export interface DerivedNode<Value> extends Node {
  readonly [derivedValue]: Value;
}

/** A node another node can read: a cell, an atom, or a derived value. */
export type Source = CellNode<unknown> | AtomNode | DerivedNode<unknown>;

/**
 * Reads a cell and records the read in the active run. Each kind has its own
 * read, so a caller that knows the kind does not branch on it.
 */
export const readCell = <Value>(cell: CellNode<Value>): Value => {
  const graph = cell.graph;
  // `record`, inline: Hermes does not inline it, and this runs on every read.
  // `record` and the other read hold the same code; change all three together.
  // region record-read (cell=source)
  const active = graph.active;
  if (active !== undefined) {
    const run = graph.run;
    const readBy = cell.readBy;
    if (readBy < run) {
      cell.readBy = run;
      const cursor = active.cursor;
      const next = cursor === undefined ? active.dependenciesHead : cursor.nextDependency;
      if (next !== undefined && next.source === cell) {
        next.version = cell.version;
        active.cursor = next;
      } else {
        recordMiss(active, cell, cursor, next);
      }
    } else if (readBy !== run) {
      cold.recordAfterNested(graph, cell);
    }
  }
  // endregion record-read
  return cell.value as Value;
};

/** Reads a derived value, refreshing it first if it is not current, and records the read. */
export const readDerived = <Value>(derived: DerivedNode<Value>): Value => {
  const graph = derived.graph;
  if (derived.checkedAt < graph.clock) {
    refreshForRead(graph, derived);
  }
  // `record`, inline: Hermes does not inline it, and this runs on every read.
  // `record` and the other read hold the same code; change all three together.
  // region record-read (derived=source)
  const active = graph.active;
  if (active !== undefined) {
    const run = graph.run;
    const readBy = derived.readBy;
    if (readBy < run) {
      derived.readBy = run;
      const cursor = active.cursor;
      const next = cursor === undefined ? active.dependenciesHead : cursor.nextDependency;
      if (next !== undefined && next.source === derived) {
        next.version = derived.version;
        active.cursor = next;
      } else {
        recordMiss(active, derived, cursor, next);
      }
    } else if (readBy !== run) {
      cold.recordAfterNested(graph, derived);
    }
  }
  // endregion record-read
  return derived.value as Value;
};

/** Records a read of an atom. An atom nothing observes makes the run volatile. */
export const readAtom = (atom: AtomNode): undefined => {
  const graph = atom.graph;
  if (graph.active !== undefined) {
    record(graph, atom);
    if (atom.volatile) {
      graph.volatileRun = graph.run;
    }
  }
  return undefined;
};

/**
 * A derived value's function, to run outside the graph: a hidden stage
 * evaluates it against its own `read`, so it writes no cache in the graph
 * and starts nothing.
 */
export const computeOf = <Value>(derived: DerivedNode<Value>): ((argument: never) => Value) =>
  derived.compute as (argument: never) => Value;

/** A cell's value, read without tracking. */
export const peekCell = <Value>(cell: CellNode<Value>): Value => cell.value as Value;

/** A derived value, read without tracking: one that is not current refreshes first. */
export const peekDerived = <Value>(derived: DerivedNode<Value>): Value => {
  const graph = derived.graph;
  const outerActive = graph.active;
  graph.active = undefined;
  try {
    if (derived.checkedAt < graph.clock) {
      refreshForRead(graph, derived);
    }
    return derived.value as Value;
  } finally {
    graph.active = outerActive;
  }
};

export const writeCell = <Value>(cell: CellNode<Value>, value: Value): void => {
  const graph = cell.graph;
  if (isDeriving(graph)) {
    throw derivingWriteError(graph);
  }
  setCell(cell, value);
};

/**
 * `writeCell` for a caller that asked the place word already: a box's write
 * tests `placeAllows.write` once, so the graph does not test again.
 */
export const setCell = <Value>(cell: CellNode<Value>, value: Value): void => {
  const graph = cell.graph;
  if (cell.equals(cell.value, value)) {
    return;
  }
  cell.value = value;
  cell.version = ++graph.versions;
  graph.clock++;
  // With no outgoing links, mark would return immediately. An open
  // batch already owns settlement. Check links after the equality callback.
  if (cell.observersHead === undefined && graph.depth !== 0) return;
  mark(graph, cell, true);
  settleIfDue(graph);
};

/** Puts back a value and the version it had. The version was issued once and is never issued again, so a reader that took it has nothing new. */
export const restoreCell = <Value>(cell: CellNode<Value>, value: Value, version: number): void => {
  const graph = cell.graph;
  if (isDeriving(graph)) {
    throw derivingWriteError(graph);
  }
  cell.value = value;
  cell.version = version;
  graph.clock++;
  // The version put back may be the one its readers took: none of them is
  // dirty, and the walk tells by version. A skip would leave a reader dirty
  // from an earlier write, so every direct reader hears this mark.
  if (graph.lastMarked === cell) {
    graph.lastMarked = undefined;
  }
  mark(graph, cell, false);
  settleIfDue(graph);
};

/** Announces a change: to an atom, or in place to a cell's current value. */
export const touchSource = (source: CellNode<unknown> | AtomNode): void => {
  const graph = source.graph;
  if (isDeriving(graph)) {
    throw derivingWriteError(graph);
  }
  source.version = ++graph.versions;
  graph.clock++;
  mark(graph, source, true);
  settleIfDue(graph);
};

/** How many observe a source: observed derived values and watches, and active reactions. */
export const observerCount = (source: Source): number => source.observers;

export const isAtom = (source: Source): source is AtomNode => source.kind === ATOM;

export const isDerived = (source: Source): source is DerivedNode<unknown> =>
  source.kind === DERIVED;

/** What the last run read, in read order. Runs nothing. */
export const dependenciesOf = (derived: DerivedNode<unknown>): ReadonlyArray<Source> => {
  const sources: Array<Source> = [];
  for (let edge = derived.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
    sources.push(edge.source as Source);
  }
  return sources;
};

/**
 * What observes a source now: each observed derived value, watch, and
 * active reaction linked to it, in link order, once per link. A read of the
 * links the graph keeps; runs nothing. For devtools.
 */
export const observersOf = (source: Node): ReadonlyArray<Node> => {
  const observers: Array<Node> = [];
  for (let edge = source.observersHead; edge !== undefined; edge = edge.nextObserver) {
    observers.push(edge.observer);
  }
  return observers;
};

/** What a node is, by name: for devtools, which shows nodes of every kind. */
export type NodeKind = "cell" | "atom" | "derived" | "watch" | "reaction";

/** The kind of a node, a reaction's pending node as a reaction. */
export const kindOf = (node: Node): NodeKind => {
  switch (node.kind) {
    case CELL:
      return "cell";
    case ATOM:
      return "atom";
    case DERIVED:
      return "derived";
    case WATCH:
      return "watch";
    default:
      return "reaction";
  }
};

/** What an observer's last run read, in read order: a derived value, a watch, or a reaction. Runs nothing. */
export const sourcesOf = (node: Node): ReadonlyArray<Node> => {
  const sources: Array<Node> = [];
  if (node.kind === CELL || node.kind === ATOM) {
    return sources;
  }
  for (let edge = node.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
    sources.push(edge.source);
  }
  return sources;
};

/**
 * The value a node holds now, without a run: a cell's value, a derived
 * value's kept value; `has` is false for an atom, a watch, a reaction, and
 * a derived value that has not run or keeps an error.
 */
export const heldValue = (node: Node): { readonly has: boolean; readonly value: unknown } => {
  if (node.kind === CELL) {
    return { has: true, value: node.value };
  }
  if (node.kind === DERIVED && node.status === VALUE) {
    return { has: true, value: node.value };
  }
  return { has: false, value: undefined };
};

/** Whether a run's value or error is kept. Runs nothing. */
export const hasRun = (derived: DerivedNode<unknown>): boolean => derived.status !== EMPTY;

/**
 * Drops the value or error a derived value nothing observes keeps, so it
 * stops holding what its last run returned; the next read runs it again.
 * Its edges stay, as a run that waited keeps them. An observed or running
 * value is left as it is: an observer is due its change, and a run its
 * result.
 */
export const forgetValue = (derived: DerivedNode<unknown>): void => {
  if (derived.observers !== 0 || derived.computing || derived.status === EMPTY) {
    return;
  }
  derived.status = EMPTY;
  derived.value = undefined;
  // Not current at any clock, nor checked in any walk: a read that found
  // either would return the dropped value without a run.
  derived.checkedAt = -1;
  derived.walkedClock = -1;
};

/** The source whose change made the last run, `undefined` for the first. */
export const lastReason = (derived: DerivedNode<unknown>): Source | undefined =>
  derived.cause as Source | undefined;

/**
 * What one run read, kept apart from every observer, with the version of
 * each source it read: a renderer's capture of one render. `run` runs a read
 * under the selector place into the capture's own node, which is never
 * linked, so the run observes nothing and starts no hook. `changed` tells
 * whether a source moved since, and `Reaction.follow` makes a reaction
 * follow the same sources. A renderer keeps one capture per render, so a
 * render it throws away leaves the followed sources as they were.
 */
export class Capture {
  /** The graph's own: the run's edges, read by `Reaction.follow`. Never linked. */
  readonly node: Node;
  /**
   * The clock before the last run, or at the last `changed` that found
   * nothing moved: while the clock stays, nothing was written, and `changed`
   * walks nothing. Before the run, so a write the run made is checked.
   */
  private checkedClock = -1;

  constructor(
    readonly graph: Graph,
    label = "capture",
  ) {
    this.node = makeObserver(graph, PENDING, undefined, undefined, Object.is, label);
  }

  /**
   * Runs `read` and records what it read, replacing the last run's record.
   * A run that throws keeps what it read, and the sources of the last run it
   * did not reach, as a reaction's run does.
   */
  run<Result>(read: (argument: never) => Result): Result {
    const graph = this.graph;
    const node = this.node;
    if (node.computing) {
      throw new SorusUsageError(
        "sorus/reentrant-run",
        `sorus: ${node.label} cannot track inside its own run`,
      );
    }
    const outerPlace = graph.place;
    const outerShadowed = graph.shadowed;
    // A compute's own kind, under the deriving bit, is set aside as
    // `fromCompute` does, so an error inside names it.
    const fromCompute = (outerPlace & 4) !== 0 && outerPlace >>> 12 === 3;
    if (fromCompute) {
      graph.shadowed = graph.active;
    }
    graph.depth++;
    if (graph.walkDepth++ === 0) {
      graph.walk++;
    }
    const outer = graph.active;
    const outerRun = graph.run;
    graph.active = node;
    // `nextPlace` for a selector, inline: `(outer & placeConditions) | selectorWord`.
    graph.place = (outerPlace & 4095) | 20528;
    const run = ++graph.runs;
    graph.run = run;
    node.cursor = undefined;
    node.added = false;
    node.computing = true;
    // The clock before the run: a selector place may write, and a cell the
    // run read and then wrote holds a version the capture did not read.
    const clock = graph.clock;
    let failed = true;
    try {
      const result = (read as (argument: unknown) => Result)(graph.argument);
      failed = false;
      return result;
    } finally {
      node.computing = false;
      graph.active = outer;
      graph.place = outerPlace;
      graph.run = outerRun;
      if (fromCompute) {
        graph.shadowed = outerShadowed;
      }
      if (failed) {
        finishFailedRun(graph, node, run);
        this.checkedClock = -1;
      } else {
        finishRun(graph, node);
        this.checkedClock = clock;
      }
      if (--graph.walkDepth === 0 && graph.cycleReads !== undefined) graph.cycleReads = undefined;
      endObserving(graph, undefined, failed);
    }
  }

  /**
   * Whether a source the last run read changed since it read it. It brings
   * each derived source current, unobserved, as a read would, and starts
   * nothing. With no write since the last check it walks nothing, so two
   * calls with nothing written agree, even over an atom nothing observes.
   * Such an atom is never current, and a walk would call it changed every
   * time: a renderer's snapshot read twice would then never settle. A
   * change of what it stands for shows at the walk that links it,
   * `Reaction.follow` or `Reaction.activate`, which reports it as a change;
   * while a reaction follows it, the atom is observed and no longer
   * volatile. A stated limit of the core API:
   * `changed` sees writes, not an unobserved atom's outside value;
   * `Reaction.follow` or `Reaction.activate` decide that.
   */
  changed(): boolean {
    const graph = this.graph;
    if (this.checkedClock === graph.clock) {
      return false;
    }
    graph.depth++;
    let changed = true;
    let failed = true;
    try {
      changed = sourcesChanged(graph, this.node);
      failed = false;
    } finally {
      endObserving(graph, undefined, failed);
    }
    if (!changed) {
      this.checkedClock = graph.clock;
    }
    return changed;
  }
}

/** Apply the reads from a pending run or capture. Linking and checking must
 * share one walk so an atom linked here cannot reuse an earlier walk's stamp.
 * A reaction that is already active has VALUE status from activate(). */
const applyReactionReads = (
  graph: Graph,
  node: Node,
  stale: Edge | undefined,
  relinked: boolean,
): boolean => {
  if (!node.linked) {
    node.status = VALUE;
    return false;
  }
  graph.depth++;
  let changed = false;
  let failed = true;
  if (graph.walkDepth++ === 0) {
    graph.walk++;
  }
  try {
    // Keep the live edge of a source shared by both reads.
    if (relinked) reconcile(graph, node, stale, true);
    changed = sourcesChanged(graph, node);
    graph.markFloor = graph.clock;
    graph.lastMarked = undefined;
    failed = false;
  } finally {
    if (--graph.walkDepth === 0 && graph.cycleReads !== undefined) graph.cycleReads = undefined;
    endObserving(graph, undefined, failed);
  }
  // A hook may have deactivated the reaction during settle.
  return node.linked && changed;
};

/**
 * A renderer's observer, or a scheduled watch's. `track` runs a read and
 * follows what it read; `trackPending` runs a read apart, into a pending
 * node, and `adopt` makes the pending reads the followed ones. `activate`
 * links, `deactivate` unlinks; only an active reaction is scheduled.
 *
 * `notify` picks when the settle calls `onChange`: `"changed"` once the
 * settle has brought what the reaction read current and found a change;
 * `"marked"` whenever a write marked it, with nothing brought current, for
 * an owner that runs later and asks `changed` then, so many writes cost one
 * refresh.
 */
export class Reaction {
  private readonly node: Node;
  /** The last pending run that returned. Its edges are never linked. */
  private pending: Node | undefined = undefined;
  /** Where the next pending run records, so one that throws leaves `pending` as it was. */
  private spare: Node | undefined = undefined;
  private pendingRan = false;
  /** Mid-track, so a nested track, pending run, or adopt of this reaction is refused. */
  private running = false;

  constructor(
    readonly graph: Graph,
    onChange: () => void,
    label = "reaction",
    notify: "changed" | "marked" = "changed",
  ) {
    this.node = makeObserver(
      graph,
      notify === "marked" ? NOTIFIED : REACTION,
      undefined,
      onChange as (value: unknown, previous: unknown) => void,
      Object.is,
      label,
    );
  }

  track<Result>(read: (argument: never) => Result): Result {
    const graph = this.graph;
    const node = this.node;
    // One read of the word answers both questions a compute raises:
    // deriving (`placeDeriving`, 4) refuses an observe, and a compute's own
    // kind (3 above `placeKindShift`, 12) sets it aside for the error's label.
    const outerPlace = graph.place;
    if ((outerPlace & 4) !== 0) {
      if (node.linked) {
        checkObserving(graph);
      }
      if (!this.running && outerPlace >>> 12 === 3) {
        return fromCompute(graph, this, read, false);
      }
    }
    if (this.running) {
      throw new SorusUsageError(
        "sorus/reentrant-run",
        `sorus: ${node.label} cannot track inside its own run`,
      );
    }
    graph.depth++;
    if (graph.walkDepth++ === 0) {
      graph.walk++;
    }
    const outer = graph.active;
    const outerRun = graph.run;
    const clock = graph.clock;
    graph.active = node;
    // `nextPlace` for a selector, inline: `(outer & placeConditions) | selectorWord`.
    graph.place = (outerPlace & 4095) | 20528;
    const run = ++graph.runs;
    graph.run = run;
    node.cursor = undefined;
    node.added = false;
    this.running = true;
    let failed = true;
    try {
      const result = (read as (argument: unknown) => Result)(graph.argument);
      failed = false;
      return result;
    } catch (error) {
      if (error instanceof CycleError) {
        record(graph, error.origin);
      }
      throw error;
    } finally {
      this.running = false;
      graph.active = outer;
      graph.place = outerPlace;
      graph.run = outerRun;
      if (failed) {
        finishFailedRun(graph, node, run);
      } else {
        finishRun(graph, node);
      }
      // The run wrote: a source it read through an edge linked only now
      // changed with no mark reaching it. As in `runWatch`.
      if (graph.clock !== clock && node.linked && node.nextDue === undefined) {
        // region queue-due
        node.nextDue = endOfDue;
        const tail = graph.dueTail;
        if (tail === undefined) {
          graph.dueHead = node;
        } else {
          tail.nextDue = node;
        }
        graph.dueTail = node;
        // endregion queue-due
      }
      if (--graph.walkDepth === 0 && graph.cycleReads !== undefined) graph.cycleReads = undefined;
      node.status = VALUE;
      endObserving(graph, undefined, failed);
    }
  }

  /**
   * Runs `read` apart from what the reaction follows, for `adopt`. A run that
   * throws leaves the last pending run as it was: a renderer may still keep
   * the render that made it.
   */
  trackPending<Result>(read: (argument: never) => Result): Result {
    const graph = this.graph;
    if (this.running) {
      throw new SorusUsageError(
        "sorus/reentrant-run",
        `sorus: ${this.node.label} cannot track inside its own run`,
      );
    }
    const outerPlace = graph.place;
    // A compute's own kind, under the deriving bit: as in `track`.
    if ((outerPlace & 4) !== 0 && outerPlace >>> 12 === 3) {
      return fromCompute(graph, this, read, true);
    }
    const into =
      this.spare ?? makeObserver(graph, PENDING, undefined, undefined, Object.is, this.node.label);
    this.spare = undefined;
    graph.depth++;
    if (graph.walkDepth++ === 0) {
      graph.walk++;
    }
    const outer = graph.active;
    const outerRun = graph.run;
    graph.active = into;
    // `nextPlace` for a selector, inline: `(outer & placeConditions) | selectorWord`.
    graph.place = (outerPlace & 4095) | 20528;
    graph.run = ++graph.runs;
    into.cursor = undefined;
    into.added = false;
    let failed = true;
    try {
      const result = (read as (argument: unknown) => Result)(graph.argument);
      failed = false;
      return result;
    } finally {
      graph.active = outer;
      graph.place = outerPlace;
      graph.run = outerRun;
      finishRun(graph, into);
      if (failed) {
        this.spare = into;
      } else {
        this.spare = this.pending;
        this.pending = into;
        this.pendingRan = true;
      }
      if (--graph.walkDepth === 0 && graph.cycleReads !== undefined) graph.cycleReads = undefined;
      endObserving(graph, undefined, failed);
    }
  }

  /**
   * Follows what the pending run read. Returns whether any of it changed
   * since, while active. A `track` between the pending run and `adopt` does
   * not cancel it: the pending run is the render the caller kept. Like
   * `activate`, it is a walk, so an atom it links counts as changed.
   */
  adopt(): boolean {
    const graph = this.graph;
    const node = this.node;
    const pending = this.pending;
    if (this.running) {
      throw new SorusUsageError(
        "sorus/reentrant-run",
        `sorus: ${node.label} cannot adopt inside its own run`,
      );
    }
    if (!this.pendingRan || pending === undefined) {
      return false;
    }
    this.pendingRan = false;
    if (node.linked) {
      checkObserving(graph);
    }
    // The pending list becomes the node's list.
    const stale = node.dependenciesHead;
    node.dependenciesHead = pending.dependenciesHead;
    pending.dependenciesHead = undefined;
    for (let edge = node.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
      edge.observer = node;
    }
    return applyReactionReads(graph, node, stale, true);
  }

  /**
   * Follows what `capture` read, in place of what the reaction followed:
   * the reaction's edges become copies of the capture's, with the versions
   * the capture read, and `capture` keeps its own. A source both read keeps
   * its live edge, so its `onObserved` hook neither stops nor starts. While
   * active, returns whether any source changed since the capture read it:
   * a write between the capture and this call. Like `activate`, it is a
   * walk, so an atom it links counts as changed.
   */
  follow(capture: Capture): boolean {
    const graph = this.graph;
    const node = this.node;
    if (this.running) {
      throw new SorusUsageError(
        "sorus/reentrant-run",
        `sorus: ${node.label} cannot adopt inside its own run`,
      );
    }
    if (node.linked) {
      checkObserving(graph);
    }
    // The same sources in the same order: the edges stay and take the
    // capture's versions, so a follow after each change allocates nothing.
    let edge = node.dependenciesHead;
    let from = capture.node.dependenciesHead;
    while (edge !== undefined && from !== undefined && edge.source === from.source) {
      edge.version = from.version;
      edge = edge.nextDependency;
      from = from.nextDependency;
    }
    const relinked = edge !== undefined || from !== undefined;
    const stale = node.dependenciesHead;
    if (relinked) {
      let head: Edge | undefined;
      let tail: Edge | undefined;
      for (from = capture.node.dependenciesHead; from !== undefined; from = from.nextDependency) {
        const copy: Edge = {
          source: from.source,
          observer: node,
          version: from.version,
          nextDependency: undefined,
          previousObserver: undefined,
          nextObserver: undefined,
          linked: false,
        };
        if (tail === undefined) {
          head = copy;
        } else {
          tail.nextDependency = copy;
        }
        tail = copy;
      }
      node.dependenciesHead = head;
    }
    return applyReactionReads(graph, node, stale, relinked);
  }

  /**
   * Links to what the last run read. Returns whether any of it changed
   * since. It is a walk: an atom it links counts as changed, whatever the
   * last walk checked, since nothing reported what the atom did unobserved.
   */
  activate(): boolean {
    const node = this.node;
    if (node.linked) {
      return false;
    }
    const graph = this.graph;
    checkObserving(graph);
    if (graph.closed) {
      throw closedError(graph, node.label ?? "a reaction");
    }
    graph.depth++;
    let changed = false;
    let failed = true;
    try {
      node.linked = true;
      node.status = VALUE;
      if (graph.walkDepth++ === 0) {
        graph.walk++;
      }
      try {
        for (let edge = node.dependenciesHead; edge !== undefined; edge = edge.nextDependency) {
          subscribe(graph, edge);
        }
        // Linked first, so the sources are observed when they are brought
        // current: an atom among them is not volatile.
        changed = sourcesChanged(graph, node);
      } catch (error) {
        // A caller that gets an error holds no release: nothing stays linked.
        node.linked = false;
        unlinkAll(graph, node);
        throw error;
      } finally {
        if (--graph.walkDepth === 0 && graph.cycleReads !== undefined) graph.cycleReads = undefined;
      }
      graph.markFloor = graph.clock;
      graph.lastMarked = undefined;
      failed = false;
    } finally {
      endObserving(graph, undefined, failed);
    }
    // A hook the settle ran may have deactivated it.
    return node.linked && changed;
  }

  /**
   * Brings what the last run read current and returns whether any of it
   * changed since, while active. For a reaction notified when marked, whose
   * settle checks nothing.
   */
  changed(): boolean {
    const node = this.node;
    if (!node.linked) {
      return false;
    }
    const graph = this.graph;
    checkObserving(graph);
    graph.depth++;
    let changed = false;
    let failed = true;
    try {
      changed = sourcesChanged(graph, node);
      graph.markFloor = graph.clock;
      graph.lastMarked = undefined;
      failed = false;
    } finally {
      endObserving(graph, undefined, failed);
    }
    return node.linked && changed;
  }

  deactivate(): void {
    const node = this.node;
    if (!node.linked) {
      return;
    }
    const graph = this.graph;
    checkObserving(graph);
    graph.depth++;
    let failed = true;
    try {
      node.linked = false;
      unlinkAll(graph, node);
      failed = false;
    } finally {
      endObserving(graph, undefined, failed);
    }
  }
}

export class Graph {
  /** Moves on every write: what `checkedAt` compares against. */
  clock = 0;
  /** Issues every version: never the same number twice. */
  versions = 0;
  run = 0;
  runs = 0;
  /** Kept for compatibility. Positions now expire at the end of each reconciliation. */
  stamps = 0;
  /** Counts outermost walks: a volatile or thrown node is checked once per walk. */
  walk = 0;
  /**
   * How many walks are entered; the outermost entry starts a new walk, so
   * every stamp taken inside is consistent. Each entry is written out where
   * it happens, `if (walkDepth++ === 0) walk++` paired with `walkDepth--`:
   * Hermes inlines only a function with one caller, and a call per walk is
   * a measured part of a watch's cost.
   */
  walkDepth = 0;
  /** Counts hooks begun: the settle's limit counts the passes that begin one. */
  hooksBegun = 0;
  /** While the settle reports that it did not settle, so that report does not report again. */
  reportingUnsettled = false;
  /** The run that read an unobserved atom, or a value over one, last. */
  volatileRun = 0;
  /** The run that met a cycle last: `meetCycle`. */
  cycleRun = 0;
  /** Allocated on the first cycle, released at the outermost walk exit. */
  cycleReads: Map<Node, CycleRead> | undefined = undefined;
  active: Node | undefined = undefined;
  /**
   * The place word: what the code running now may do (`nextPlace`,
   * `placeAllows`). Saved and restored around every place entered.
   */
  place = 0;
  /**
   * Handed to every compute and select as its one argument, so a host can
   * give each run what it reads with, without a closure per node.
   */
  argument: unknown = undefined;
  /**
   * The compute an untracked read or a reaction's run set aside, for the
   * label an error names and nothing else: inside a compute, `active` names
   * the computing value, and inside an untracked read or a reaction's run in
   * it, this does. `placeDeriving` in `place` is what refuses a write, an
   * observe, or a release. A compute writes no field for the label.
   */
  shadowed: Node | undefined = undefined;
  /** Batches, scopes, and the settle: while above zero, nothing settles. */
  depth = 0;
  /** Stale reads nested through user code: `maximumComputeDepth`. */
  computeDepth = 0;
  /** The value a compute stopped at past `maximumComputeDepth`, until the outermost reads it. */
  suspended: Node | undefined = undefined;
  /** While the outermost bounded driver runs and once it has restarted, how often each value it retried ran again. */
  restarts: Map<Node, number> | undefined = undefined;
  /**
   * A computed value marked at or before this clock is walked again by the
   * next mark that reaches it, even if it looks marked already. Each link and
   * settle step moves the floor to the clock and clears `lastMarked`.
   * Extending cache validity past the clock also ends any pending skip.
   */
  markFloor = -1;
  /**
   * The last source marked in full since `markFloor` last moved; cleared
   * wherever the floor moves, so it keeps at most one node alive, and only
   * until the floor next moves.
   */
  lastMarked: Node | undefined = undefined;
  /**
   * The queue for the next round: the first and last of the watchers and
   * reactions marked and not yet run, linked through each node's `nextDue`,
   * so scheduling allocates nothing. A scope that ends at depth zero settles
   * when this is set or `hooksDue` is not empty; that check is written out
   * at each scope's end so an empty one costs no call.
   */
  dueHead: Node | undefined = undefined;
  dueTail: Node | undefined = undefined;
  hooksDue: Array<Node> = [];
  hooksSpare: Array<Node> = [];
  /** Scratch for two non-overlapping walks. Both clear every slot they use. */
  readonly markStack: Array<Edge | undefined> = [];
  /** Kept for compatibility. Refresh now follows the parent links. */
  readonly checkStack: Array<Node> = [];
  readonly linkStack: Array<Node> = [];
  /** The sources with hooks a link or unlink reached, in the order it reached them. */
  readonly linkOrder: Array<Node> = [];
  readonly reporter: (error: unknown) => void;

  constructor(reporter: (error: unknown) => void = reportUncaught) {
    this.reporter = reporter;
  }

  cell<Value>(initial: Value, options?: Options<Value>): CellNode<Value> {
    const equals = (options?.equals ?? Object.is) as Equals<unknown>;
    const label = options?.label;
    return (
      label === undefined
        ? makeSource(this, CELL, initial, equals)
        : makeLabeledCell(this, initial, equals, label)
    ) as CellNode<Value>;
  }

  /** `cell` with `equals` alone: a host that makes many cells pays no options object per cell. */
  cellComparing<Value>(initial: Value, equals: Equals<Value>): CellNode<Value> {
    return makeSource(this, CELL, initial, equals as Equals<unknown>) as CellNode<Value>;
  }

  atom(): AtomNode {
    return makeSource(this, ATOM, undefined, Object.is) as AtomNode;
  }

  derived<Value>(
    compute: (argument: never) => Value,
    options?: Options<Value>,
  ): DerivedNode<Value> {
    return makeObserver(
      this,
      DERIVED,
      compute,
      undefined,
      (options?.equals ?? Object.is) as Equals<unknown>,
      options?.label,
    ) as DerivedNode<Value>;
  }

  watch<Value>(
    select: ((argument: never) => Value) | CellNode<Value> | DerivedNode<Value>,
    effect?: (value: Value, previous: Value) => void,
    options?: Options<Value>,
  ): () => void {
    // `checkObserving`, inline: Hermes does not inline it.
    // region check-observing (this=graph)
    if ((this.place & 4) !== 0) {
      checkObserving(this);
    }
    // endregion check-observing
    if (this.closed) {
      throw closedError(this, "a watch");
    }
    const node = makeObserver(
      this,
      WATCH,
      typeof select === "function" ? select : undefined,
      effect as ((value: unknown, previous: unknown) => void) | undefined,
      (options?.equals ?? Object.is) as Equals<unknown>,
      options?.label ?? "watch",
    );
    if (typeof select !== "function") {
      if (select.graph !== this || (select.kind !== CELL && select.kind !== DERIVED)) {
        throw new SorusUsageError(
          "sorus/foreign-source",
          "sorus: watch needs a cell or derived value from this graph",
        );
      }
      node.cause = select;
    }
    // If the first run's settle throws through a reporter, the caller gets no
    // stop function, so nothing stays watched.
    try {
      this.depth++;
      let failed = true;
      try {
        runWatch(this, node);
        failed = false;
      } catch (error) {
        disposeWatch(this, node);
        throw error;
      } finally {
        if (--this.depth === 0 && (this.dueHead !== undefined || this.hooksDue.length !== 0)) {
          settleObserving(this, failed ? undefined : node, failed);
        }
      }
    } catch (error) {
      disposeWatch(this, node);
      throw error;
    }
    // The stop may outlive its caller's entire graph. Keep only the live
    // watch. A refused stop leaves it linked and retryable, while a failure
    // reported after unlinking must not retain the watch.
    let watched: Node | undefined = node;
    return () => {
      const current = watched;
      if (current === undefined) return;
      try {
        disposeWatch(current.graph, current);
      } finally {
        if (!current.linked) watched = undefined;
      }
    };
  }

  /**
   * Defers watchers and hooks until `write` returns, then settles once. If
   * `write` throws, the settle still runs, its error goes to the host, and
   * `write`'s error is the one thrown.
   */
  batch<Result>(write: () => Result): Result {
    this.depth++;
    let result: Result;
    try {
      result = write();
    } catch (error) {
      endBatch(this, true);
      throw error;
    }
    endBatch(this, false);
    return result;
  }

  /** Batches `beginBatch` opened that `endBatch` has not closed. */
  openBatches = 0;

  beginBatch(): void {
    this.openBatches++;
    this.depth++;
  }

  /**
   * Closes a batch `beginBatch` opened, and throws when none is open. After
   * a run that `failed`, a settle's error goes to the host.
   */
  endBatch(failed: boolean): void {
    if (this.openBatches === 0) {
      throw new SorusUsageError(
        "sorus/unbalanced-batch",
        "sorus: endBatch needs a beginBatch before it",
      );
    }
    this.openBatches--;
    endBatch(this, failed);
  }

  untracked<Result>(read: (argument: never) => Result): Result {
    const outerActive = this.active;
    const outerPlace = this.place;
    const outerShadowed = this.shadowed;
    this.place = nextPlace(outerPlace, placeKind.untracked);
    if (outerPlace >>> placeKindShift === placeKind.compute) this.shadowed = outerActive;
    this.active = undefined;
    try {
      return (read as (argument: unknown) => Result)(this.argument);
    } finally {
      this.active = outerActive;
      this.place = outerPlace;
      this.shadowed = outerShadowed;
    }
  }

  isTracking(): boolean {
    return this.active !== undefined;
  }

  derivingWriteError(): Error {
    return derivingWriteError(this);
  }

  /** Inside a batch, a scope, a settle, or a compute: a hook added now begins at the settle. */
  defersHooks(): boolean {
    return this.depth > 0;
  }

  /**
   * Sends an error that is not thrown, a hook's or one hidden by another, to
   * the reporter, or to the host's if the reporter throws.
   */
  reportAside(error: unknown): void {
    try {
      this.reporter(error);
    } catch (hidden) {
      reportHidden(hidden);
    }
  }

  /**
   * Runs `start` while `node` is observed and its cleanup once it is not.
   * Inside a batch, a scope, a settle, or a compute, it begins at the settle.
   */
  onObserved(node: Node, start: Start): () => void {
    if (node.graph !== this) {
      throw new SorusUsageError(
        "sorus/foreign-source",
        "sorus: Source.onObserved needs a source from this graph",
      );
    }
    return addHook(this, node, start, false);
  }

  /**
   * Inside a batch, a settle, or a compute, begins `start` at once, as if
   * `node` were observed, and settles it when that scope ends: it ends then
   * if nothing observes `node`. For a cache that must hold an entry from the
   * moment it is made.
   */
  onObservedNow(node: Node, start: Start): () => void {
    if (node.graph !== this || node.kind > DERIVED || !this.defersHooks()) {
      throw new SorusUsageError(
        "sorus/foreign-source",
        "sorus: onObservedNow needs a source from this graph, inside a batch",
      );
    }
    const remove = addHook(this, node, start, true);
    queueHooks(this, node);
    return remove;
  }

  /**
   * Ends every begun hook, the last begun first, for the host's disposal
   * once the graph is closed. A cleanup that throws goes to
   * `reportAside`; the rest still end.
   */
  endBegunHooks(): void {
    for (const entry of [...this.begunHooks].reverse()) {
      try {
        endHook(this, entry.hooks, entry.start);
      } catch (error) {
        this.reportAside(error);
      }
    }
  }

  nextCellVersion(): number {
    return ++this.versions;
  }

  // Last, after every field the graph's hot paths read.
  /** Every hook that has begun and not ended, in the order each began. */
  readonly begunHooks = new Set<BegunHook>();
  /** At most one empty registration per graph, with no callbacks or sources. */
  spareHooks: Hooks | undefined = undefined;
  /**
   * Set once the host disposes the graph's realm: no watch starts, no
   * reaction activates, and a settle runs no watcher.
   */
  closed = false;
  /** The realm's name, for the message that refuses an observer once closed. */
  name: string | undefined = undefined;
}
