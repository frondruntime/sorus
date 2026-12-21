import { Box, Computed, Realm, Stage } from "@frondruntime/sorus";
import { Model, Program, RealmService } from "@frondruntime/sorus-effect";
import { Effect, Schema, Stream } from "effect";
import type { Transport } from "../transport.ts";
import type { Account } from "./account.ts";
import type { Desk } from "./desk.ts";
import {
  checkOrder,
  compareDecimal,
  type Diagnostic,
  decimalSum,
  MessageError,
  OrderBook,
  OrderMessage,
  OrderWire,
  object,
  requireSchema,
  terminal,
  WorkingOrder,
} from "./order-data.ts";
import { OrderTicket } from "./ticket.ts";
import type { TradeBook } from "./trades.ts";
import { PositiveDecimal, Trade } from "./wire.ts";

const Answer = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(false), reason: Schema.String }),
  Schema.Struct({ ok: Schema.Literal(true), message: Schema.Unknown }),
]);
export class Orders extends Model.Class {
  readonly book = OrderBook.make({ realm: this.realm, orders: [], acknowledgments: [] });
  readonly $orders = this.book.$orders;
  readonly $ticket = Box.make<OrderTicket | null>(this.realm, null);
  readonly $notice = Box.make<string | null>(this.realm, null);
  readonly $rejections = Box.make<{ readonly count: number; readonly latest: Diagnostic | null }>(
    this.realm,
    { count: 0, latest: null },
  );
  readonly $loaded = Box.make(this.realm, false);
  // Written by an amendment's guess alone, so an id shows as pending exactly
  // while its guess shows.
  private readonly $pending = Box.make<ReadonlySet<string>>(this.realm, new Set());
  readonly $isPending = Computed.fn(this.realm, (read, id: string) => read(this.$pending).has(id));
  readonly $keys = Computed.make(this.realm, (read) => {
    read(this.$feed);
    return read(this.$orders.keys);
  });
  constructor(
    realm: Realm,
    private readonly transport: Transport,
    readonly trades: TradeBook,
    private readonly $feed: Computed<number>,
    readonly today: () => string,
    readonly run: (program: Effect.Effect<void>) => unknown,
    readonly account: Account,
  ) {
    super(realm);
  }
  private sequence = 0;
  open(tile: Desk, order?: WorkingOrder) {
    if (order && Realm.untracked(this.realm, (read) => terminal(read(order.$value).status)))
      return null;
    const ticket = OrderTicket.for(this.realm, { orders: this, tile, order });
    Realm.update(this.realm, (_read, write) => {
      write(this.$ticket, ticket);
      write(this.$notice, null);
    });
    return ticket;
  }
  close() {
    Realm.update(this.realm, (_read, write) => write(this.$ticket, null));
  }
  reject(error: unknown) {
    const latest =
      error instanceof MessageError
        ? { path: error.path, reason: error.reason }
        : { path: "$", reason: String(error) };
    Realm.update(this.realm, (read, write) =>
      write(this.$rejections, { count: read(this.$rejections).count + 1, latest }),
    );
  }
  snapshot(value: unknown) {
    try {
      if (!Array.isArray(value)) throw new MessageError("orders", "expected an array");
      const checked = value.map((row, index) => checkOrder(row, `orders[${index}]`));
      if (new Set(checked.map((row) => row.id)).size !== checked.length)
        throw new MessageError("orders", "duplicate order identifier");
      const fresh = checked.map((row) => Model.decode(this.realm, WorkingOrder)(row));
      Realm.update(this.realm, (read, write) => {
        // A topic may already have advanced the held revision while the snapshot was in flight.
        for (const row of fresh) {
          const held = read.row(this.$orders, row.id);
          if (!held || read(row.$value).revision > read(held.$value).revision)
            write.upsert(this.$orders, row, { at: "end" });
        }
        write(this.$loaded, true);
      });
    } catch (error) {
      this.reject(error);
    }
  }
  accept(value: unknown): boolean {
    try {
      const envelope = object(value);
      requireSchema(OrderMessage.fields.kind, envelope.kind, "kind", "unknown message kind");
      const checkedOrder = checkOrder(envelope.order);
      if (envelope.fill !== null) {
        const fill = object(envelope.fill);
        requireSchema(PositiveDecimal, fill.notional, "fill.notional", "invalid fill notional");
      }
      requireSchema(Schema.NullOr(Trade), envelope.fill, "fill", "invalid fill trade");
      const message = requireSchema(OrderMessage, value, "$", "invalid order message");
      const fresh = Model.decode(this.realm, WorkingOrder)(checkedOrder);
      Realm.update(this.realm, (read, write) => {
        // An update reads the confirmed order, under any amendment's guess.
        const held = read.row(this.$orders, fresh.id);
        const previous = held ? read(held.$value) : undefined;
        const next = read(fresh.$value);
        if (!previous && message.kind !== "accepted")
          throw new MessageError("order.id", "unknown order");
        if (previous && next.revision <= previous.revision) {
          if (
            next.revision === previous.revision &&
            Schema.toEquivalence(OrderWire)({ id: fresh.id, value: previous }, checkedOrder) &&
            message.fill === null
          )
            return;
          throw new MessageError("order.value.revision", "stale or repeated revision");
        }
        if (previous && terminal(previous.status))
          throw new MessageError("order.value.status", "order is already terminal");
        if (
          previous &&
          (next.symbol !== previous.symbol ||
            next.side !== previous.side ||
            next.timeInForce !== previous.timeInForce ||
            next.expiry !== previous.expiry ||
            next.note !== previous.note)
        )
          throw new MessageError("order.value", "immutable order fields changed");
        if (previous && message.kind === "accepted")
          throw new MessageError("order.id", "order already exists");
        if (message.kind === "partial" || message.kind === "filled") {
          const fill = message.fill;
          if (!previous || !fill) throw new MessageError("fill", "missing fill");
          if (
            fill.symbol !== next.symbol ||
            fill.direction !== next.side ||
            fill.status !== "done" ||
            fill.desk !== "local" ||
            read.row(this.trades.$trades, fill.id)
          )
            throw new MessageError("fill", "mismatched or repeated fill");
          if (compareDecimal(decimalSum(previous.filled, fill.notional), previous.notional) > 0)
            throw new MessageError("fill.notional", "fill exceeds remaining amount");
          if (
            (next.side === "buy" && compareDecimal(fill.rate, next.limitPrice) > 0) ||
            (next.side === "sell" && compareDecimal(fill.rate, next.limitPrice) < 0)
          )
            throw new MessageError("fill.rate", "fill violates limit price");
          if (compareDecimal(decimalSum(previous.filled, fill.notional), next.filled) !== 0)
            throw new MessageError("order.value.filled", "filled amount does not match fill");
          if (
            next.status !== message.kind ||
            next.notional !== previous.notional ||
            next.limitPrice !== previous.limitPrice
          )
            throw new MessageError("order.value", "inconsistent fill transition");
        } else {
          if (message.fill !== null) throw new MessageError("fill", "unexpected fill");
          if (previous && next.filled !== previous.filled)
            throw new MessageError("order.value.filled", "amount changed without a fill");
          if (
            message.kind === "accepted" &&
            (next.status !== "working" || compareDecimal(next.filled, "0") !== 0)
          )
            throw new MessageError("order.value.status", "invalid acceptance");
          if (
            (message.kind === "cancelled" || message.kind === "expired") &&
            next.status !== message.kind
          )
            throw new MessageError("order.value.status", "status does not match message");
          if (
            previous &&
            message.kind !== "amended" &&
            (next.notional !== previous.notional || next.limitPrice !== previous.limitPrice)
          )
            throw new MessageError("order.value", "terms changed without amendment");
          if (
            message.kind === "amended" &&
            next.status !== (compareDecimal(next.filled, "0") === 0 ? "working" : "partial")
          )
            throw new MessageError("order.value.status", "invalid amendment status");
        }
        const ticket = read(this.$ticket);
        if (ticket?.order?.id === fresh.id) {
          if (terminal(next.status)) {
            write(this.$ticket, null);
            write(this.$notice, `Edit closed: order ${next.status}.`);
          } else ticket.receive(next);
        }
        // CollectionField merges the BoxField into the held model, preserving row identity.
        write.upsert(this.$orders, fresh, { at: "end" });
        if (message.kind === "accepted" || message.kind === "amended")
          write.upsert(this.book.$acknowledgments, checkedOrder);
        if (message.fill) write.upsert(this.trades.$trades, message.fill);
      });
      return true;
    } catch (error) {
      this.reject(error);
      return false;
    }
  }
  submit(ticket: OrderTicket, confirmed = false) {
    const orders = this;
    return Effect.gen(function* () {
      const input = Realm.untracked(orders.realm, (read) => ({
        allowed: read(ticket.$canSend),
        confirm: read(ticket.$needsConfirmation),
        value: read(ticket.$terms),
      }));
      const value = input.value;
      if (!input.allowed || value === undefined) return;
      if (value.timeInForce === "date" && value.expiry <= orders.today()) {
        Realm.update(orders.realm, (_read, write) =>
          write(ticket.$localReason, "Choose a date after today."),
        );
        return;
      }
      if (input.confirm && !confirmed) {
        Realm.update(orders.realm, (_read, write) => write(ticket.$confirmation, true));
        return;
      }
      const id = ticket.order?.id ?? `limit-local-${++orders.sequence}`;
      const heldOrder = ticket.order;
      // The revision a guess never changes: the confirmed one, as the request needs.
      const before = heldOrder
        ? Realm.untracked(orders.realm, (read) => read(heldOrder.$value))
        : undefined;
      let accepted = false;
      // The guess is made in the acquire and dropped in the release, so no
      // interruption between the two leaves it showing.
      yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          // An amendment's new terms show at once over the confirmed order;
          // fills and later changes from the feed land under them, and the
          // guess replays over each.
          const guess =
            heldOrder && Stage.make(orders.realm, { name: `amend ${id} (guess)`, visible: true });
          try {
            // One update: the ticket and the guess show together.
            Realm.update(orders.realm, (_read, write) => {
              write(ticket.$pending, true);
              write(ticket.$confirmation, false);
              write(ticket.$localReason, null);
              write(ticket.$exchangeReason, null);
              if (guess && heldOrder) {
                Stage.update(guess, (read, write) => {
                  write(heldOrder.$value, {
                    ...read(heldOrder.$value),
                    notional: value.notional,
                    limitPrice: value.limitPrice,
                  });
                  write(orders.$pending, new Set(read(orders.$pending)).add(id));
                });
              }
            });
          } catch (error) {
            if (guess) Stage.drop(guess);
            throw error;
          }
          return guess;
        }),
        () =>
          orders.transport
            .request(
              ticket.order ? "/orders/amend" : "/orders/place",
              JSON.stringify({
                id,
                ...value,
                ...(before ? { revision: before.revision } : {}),
              }),
            )
            .pipe(
              Effect.flatMap((raw) =>
                Schema.decodeUnknownEffect(Schema.fromJsonString(Answer))(raw).pipe(
                  Effect.tapError((error) => Effect.sync(() => orders.reject(error))),
                ),
              ),
              Effect.flatMap((answer) =>
                Effect.try({
                  try: () => {
                    if (!answer.ok) return answer;
                    checkOrder(object(answer.message).order, "message.order");
                    return {
                      ok: true as const,
                      message: requireSchema(
                        OrderMessage,
                        answer.message,
                        "message",
                        "invalid acknowledgment",
                      ),
                    };
                  },
                  // The helpers throw MessageError; anything else gets the path the
                  // rejection log already gives it, so the failure stays typed.
                  catch: (error) => {
                    const failure =
                      error instanceof MessageError ? error : new MessageError("$", String(error));
                    orders.reject(failure);
                    return failure;
                  },
                }),
              ),
              Effect.tap((answer) =>
                Effect.sync(() => {
                  if (!answer.ok)
                    Realm.update(orders.realm, (_read, write) =>
                      write(ticket.$exchangeReason, answer.reason),
                    );
                  else if (
                    answer.message.order.id !== id ||
                    answer.message.kind !== (ticket.order ? "amended" : "accepted") ||
                    answer.message.fill !== null ||
                    answer.message.order.value.symbol !== value.symbol ||
                    answer.message.order.value.side !== value.side ||
                    answer.message.order.value.notional !== value.notional ||
                    answer.message.order.value.timeInForce !== value.timeInForce ||
                    answer.message.order.value.expiry !== value.expiry ||
                    answer.message.order.value.note !== value.note ||
                    (!ticket.order && answer.message.order.value.limitPrice !== value.limitPrice)
                  ) {
                    orders.reject(new MessageError("order.id", "mismatched response"));
                    Realm.update(orders.realm, (_read, write) =>
                      write(ticket.$localReason, "Mismatched exchange response."),
                    );
                  } else {
                    // A matching topic acknowledgment may have arrived first.
                    const acknowledgment = Realm.untracked(orders.realm, (read) =>
                      read.row(orders.book.$acknowledgments, id),
                    );
                    const same =
                      acknowledgment &&
                      Schema.toEquivalence(OrderWire)(acknowledgment, answer.message.order);
                    accepted = !!same || orders.accept(answer.message);
                    if (!accepted)
                      Realm.update(orders.realm, (_read, write) =>
                        write(ticket.$localReason, "Invalid exchange response."),
                      );
                  }
                }),
              ),
              Effect.catch((error) =>
                Effect.sync(() =>
                  Realm.update(orders.realm, (_read, write) =>
                    write(ticket.$localReason, String(error)),
                  ),
                ),
              ),
            ),
        (guess) =>
          Effect.sync(() =>
            Realm.update(orders.realm, (read, write) => {
              // Accepted, the answer has landed under the guess; refused, the
              // confirmed order shows again, fills and later changes kept.
              if (guess) Stage.drop(guess);
              write(ticket.$pending, false);
              if (accepted && read(orders.$ticket) === ticket) {
                write(orders.$ticket, null);
                write(orders.$notice, "Order accepted.");
              }
            }),
          ),
      );
    });
  }
}
export const makeOrders = (
  transport: Transport,
  trades: TradeBook,
  today: () => string,
  run: (program: Effect.Effect<void>) => unknown,
  account: Account,
) =>
  Effect.gen(function* () {
    const realm = yield* RealmService;
    const $feed: Computed<number> = yield* Program.fromStream(
      realm,
      Stream.callback<number>(() =>
        Effect.gen(function* () {
          yield* transport.subscribe("orders").pipe(
            Stream.runForEach((raw) =>
              Effect.sync(() => {
                try {
                  orders.accept(JSON.parse(raw));
                } catch (error) {
                  orders.reject(error);
                }
              }),
            ),
            Effect.catch((error) => Effect.sync(() => orders.reject(error))),
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* transport.request("/orders", "").pipe(
            Effect.tap((raw) =>
              Effect.sync(() => {
                try {
                  orders.snapshot(JSON.parse(raw));
                } catch (error) {
                  orders.reject(error);
                }
              }),
            ),
            Effect.catch((error) => Effect.sync(() => orders.reject(error))),
          );
        }),
      ),
      0,
      { name: "Orders.feed" },
    );
    const orders = new Orders(realm, transport, trades, $feed, today, run, account);
    yield* transport.request("/settings", "").pipe(
      Effect.tap((raw) =>
        Effect.sync(() => {
          try {
            orders.account.load(JSON.parse(raw));
          } catch {
            orders.account.load(null);
          }
        }),
      ),
      Effect.catch(() => Effect.sync(() => orders.account.load(null))),
    );
    return orders;
  });
