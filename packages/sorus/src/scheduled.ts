/**
 * A watch or an autorun with a scheduler: a reaction the settle tells of each
 * write that reaches it, and that runs when the application's scheduler calls
 * `run`. Every write before that joins one run, which reads the values
 * current when it starts.
 */

import {
  placeDeriving,
  placeShadowed,
  placeTracked,
  placeUpdating,
  Reaction,
  SorusUsageError,
} from "@frondruntime/sorus-core";
import type { ObservableRealm } from "./realm.ts";

/**
 * Runs `run` later, or at once: the application's choice of timing, such as
 * `(run) => requestAnimationFrame(() => run())`. Sorus ships none and reads
 * no time. A scheduler that calls `run` at once makes a plain watch.
 */
export type Scheduler = (run: () => void) => void;

/**
 * How many runs in a row a scheduled reaction may schedule for its own
 * writes before the run is reported and not scheduled: the round limit of a
 * settle, which a deferred run never reaches.
 */
const maximumOwnRuns = 100;

/** The callback owns only this pending turn. Clear the link on every exit. */
interface Schedule {
  pending: ScheduledReaction | undefined;
}

/**
 * Throws where a scheduled run would read an update's partial state or run
 * inside a tracked read: in an update recipe, a computed value, a watch's
 * select, an autorun's body, or a stage recipe.
 */
const assertAtRest = (owner: ObservableRealm, label: string): void => {
  if ((owner.core.place & (placeUpdating | placeDeriving | placeTracked | placeShadowed)) !== 0) {
    throw new SorusUsageError(
      "sorus/scheduled-run-not-at-rest",
      `sorus: ${label}'s scheduler called run inside an update, a computed value, a watch's select, an autorun, or a stage recipe, where values are not settled; call run from a frame, a timer, an event handler, or a watch's effect`,
    );
  }
};

/**
 * The machinery of one scheduled watch or autorun. `pass` runs the select or
 * the body through `track` and calls the effect; it runs once in `start`,
 * synchronously, and then once for each call of `run` that finds what it
 * read changed.
 */
export class ScheduledReaction {
  readonly reaction: Reaction;
  /**
   * The schedule whose `run` the scheduler holds and has not called, or
   * `undefined`. Each schedule hands out its own `run`, so a `run` of an
   * earlier schedule never takes a later one's turn.
   */
  private schedule: Schedule | undefined = undefined;
  stopped = false;
  /** Inside `pass`: a notice now came from the run's own write. */
  private running = false;
  /** A hook invoked a new schedule inline before this pass delivered. */
  private repeat = false;
  private ownRuns = 0;

  constructor(
    private readonly owner: ObservableRealm,
    private readonly scheduler: Scheduler,
    readonly label: string,
    private readonly pass: (reaction: Reaction) => void,
  ) {
    this.reaction = new Reaction(owner.core, this.notify, label, "marked");
  }

  /**
   * Links, then runs the first pass, so its reads are observed as it makes
   * them, as a watch's first run's are. An error is thrown and nothing stays
   * linked.
   */
  start(): void {
    const reaction = this.reaction;
    try {
      // One batch, so a first pass that throws unlinks before the settle and
      // starts no hook, as a watch whose first run throws starts none.
      this.owner.core.batch(() => {
        // Nothing read yet: activating links nothing and finds nothing changed.
        reaction.activate();
        try {
          this.pass(reaction);
        } catch (error) {
          reaction.deactivate();
          throw error;
        }
      });
    } catch (error) {
      // The batch's settle threw, as a hook's write whose scheduler throws
      // does: the caller gets no stop, so nothing stays linked or scheduled.
      this.cancel();
      this.stopped = true;
      reaction.deactivate();
      throw error;
    }
  }

  /** Unlinks; a pending run then does nothing. Stopping twice does nothing. */
  stop(): void {
    if (this.stopped) {
      return;
    }
    // Unlinked before the flag is set: a stop that throws, as one inside a
    // computed value does, leaves it running and still stoppable.
    this.reaction.deactivate();
    this.stopped = true;
    this.cancel();
  }

  private cancel(): void {
    if (this.schedule === undefined) return;
    this.schedule.pending = undefined;
    this.schedule = undefined;
  }

  /** Called by the settle for each write that reaches the reaction. */
  private readonly notify = (): void => {
    if (this.stopped) {
      return;
    }
    // Any notice from outside the run breaks the streak, scheduled or not.
    if (!this.running) {
      this.ownRuns = 0;
    }
    if (this.schedule !== undefined) {
      return;
    }
    if (this.running && ++this.ownRuns >= maximumOwnRuns) {
      // Not scheduled: the next change from outside the run schedules it.
      this.ownRuns = 0;
      this.owner.core.reportAside(
        new SorusUsageError(
          "sorus/watchers-unsettled",
          `sorus: ${this.label} ran ${maximumOwnRuns} times in a row for its own writes; it runs again at the next change from outside`,
        ),
      );
      return;
    }
    const schedule: Schedule = { pending: this };
    this.schedule = schedule;
    try {
      this.scheduler(ScheduledReaction.callback(schedule));
    } catch (error) {
      if (this.schedule === schedule) {
        this.cancel();
      }
      throw error;
    }
  };

  // Creating this in notify also retains the enclosing arrow's receiver
  // on JavaScriptCore, even after the turn no longer has an owner.
  private static callback(schedule: Schedule): () => void {
    return () => schedule.pending?.run();
  }

  /**
   * Runs the pending reaction if what it read changed. Does nothing
   * once stopped, once its realm is no longer open, or for a schedule
   * already run. A call refused as not at rest leaves the schedule pending,
   * so a later call of the same `run` still runs it. An error goes to the
   * realm's `onError`, except in a settle, where a scheduler that calls
   * `run` at once has it reported as a watch's.
   */
  private run(): void {
    const owner = this.owner;
    if (this.stopped || owner.status !== "open") {
      this.cancel();
      return;
    }
    assertAtRest(owner, this.label);
    this.cancel();
    // A deferred select can start a hook that writes and schedules this
    // reaction synchronously. Consume that turn now but deliver in order.
    if (this.running) {
      this.repeat = true;
      return;
    }
    const core = owner.core;
    const settling = core.depth !== 0;
    this.running = true;
    owner.scheduledRuns++;
    try {
      do {
        this.repeat = false;
        try {
          if (this.reaction.changed() && !this.stopped) this.pass(this.reaction);
        } catch (error) {
          if (settling) throw error;
          core.reportAside(error);
        }
      } while (this.repeat && !this.stopped);
    } finally {
      owner.scheduledRuns--;
      this.running = false;
    }
  }
}
