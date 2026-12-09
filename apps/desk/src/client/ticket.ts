import { Computed, Realm } from "@frondruntime/sorus";
import { Box } from "@frondruntime/sorus-effect";
import { Form, type Issue } from "@frondruntime/sorus-form";
import { Result, Schema } from "effect";
import { add, decimal, divide, fraction, subtract } from "./decimal.ts";
import type { Desk } from "./desk.ts";
import {
  compareDecimal,
  DateText,
  OrderValue,
  Side,
  TimeInForce,
  type WorkingOrder,
} from "./order-data.ts";
import type { Orders } from "./orders.ts";

type Editable = "notional" | "limitPrice";

/** The issue codes the ticket's fields report; `messageOf` words them. */
export type TicketIssue =
  | "side_invalid"
  | "notional_invalid"
  | "limit_price_invalid"
  | "time_in_force_invalid"
  | "expiry_invalid"
  | "note_invalid";

/**
 * A positive decimal with at most `places` decimals, as `positiveDecimal` in
 * `order-data.ts` accepts, reporting `issue` when it does not.
 */
const decimalText = (places: number | undefined, issue: TicketIssue) => {
  const pattern = new RegExp(`^\\d+(?:\\.\\d{1,${places ?? ""}})?$`);
  return Schema.String.check(
    Schema.makeFilter((value) => (pattern.test(value) && /[1-9]/.test(value) ? undefined : issue)),
  );
};

/** What the ticket reads besides its own fields. */
export interface TicketDependencies {
  readonly orders: Orders;
  readonly tile: Desk;
  /** The working order an amendment edits; absent for a new order. */
  readonly order?: WorkingOrder | undefined;
}

/**
 * A limit order ticket on sorus-form. Each field keeps what the user typed
 * and decodes through its schema; the pair's price precision and the expiry
 * date are checks, because they read the ticket's dependencies. An
 * amendment edits only the notional and the limit price, so the other
 * fields are disabled.
 */
export class OrderTicket extends Form.Class({
  name: "ticket",
  dependencies: Form.dependencies<TicketDependencies>(),
  fields: {
    side: Form.field(Side.annotate({ issue: "side_invalid" })),
    notional: Form.field(decimalText(2, "notional_invalid")),
    // Any number of places here; the pair's precision is the check below.
    limitPrice: Form.field(decimalText(undefined, "limit_price_invalid")),
    timeInForce: Form.field(TimeInForce.annotate({ issue: "time_in_force_invalid" })),
    expiry: Form.field(
      Schema.String.check(
        Schema.makeFilter((value) => (Schema.is(DateText)(value) ? undefined : "expiry_invalid")),
      ),
      { optional: true },
    ),
    note: Form.field(
      Schema.String.check(
        Schema.makeFilter((value) => (value.length <= 200 ? undefined : "note_invalid")),
      ),
    ),
  },
  // The desk reports a mistake on the keystroke that makes it.
  show: () => true,
}) {
  /**
   * Where the ticket starts, read once: an amendment starts from the order,
   * a new order from the desk's defaults.
   */
  private readonly start = Realm.untracked(this.realm, (read) => {
    const { order, orders, tile } = this.dependencies;
    const value = order ? read(order.$value) : undefined;
    const tomorrow = new Date(Date.parse(`${orders.today()}T00:00:00Z`) + 86400000)
      .toISOString()
      .slice(0, 10);
    if (value !== undefined) {
      const { side, notional, limitPrice, timeInForce, expiry, note } = value;
      return { side, notional, limitPrice, timeInForce, expiry: expiry || tomorrow, note };
    }
    return {
      side: "buy" as const,
      notional: read(orders.account.settings.$defaultNotionals)[tile.pair.symbol],
      limitPrice: read(tile.$prices).current?.bid ?? "1",
      timeInForce: "day" as const,
      expiry: tomorrow,
      note: "",
    };
  });
  /** An amendment edits the notional and the limit price alone. */
  private readonly $isAmending = Computed.make(
    this.realm,
    () => this.dependencies.order !== undefined,
  );
  readonly state = Form.state(this, {
    side: { initial: this.start.side, $isDisabled: this.$isAmending },
    notional: { initial: this.start.notional },
    limitPrice: {
      initial: this.start.limitPrice,
      $issues: Computed.make(this.realm, (read) => {
        const limitPrice = read(this.fields.limitPrice.$output);
        return limitPrice !== undefined &&
          (limitPrice.split(".")[1]?.length ?? 0) > this.dependencies.tile.pair.pricePrecision
          ? ["limit_price_invalid" as const]
          : [];
      }),
    },
    timeInForce: { initial: this.start.timeInForce, $isDisabled: this.$isAmending },
    expiry: {
      initial: this.start.expiry,
      // An expiry belongs to a good-till-date order alone.
      $isIncluded: Computed.make(
        this.realm,
        (read) => read(this.fields.timeInForce.$value) === "date",
      ),
      $isDisabled: this.$isAmending,
      $issues: Computed.make(this.realm, (read) => {
        const expiry = read(this.fields.expiry.$output);
        return expiry !== undefined && expiry <= this.dependencies.orders.today()
          ? ["expiry_invalid" as const]
          : [];
      }),
    },
    note: { initial: this.start.note, $isDisabled: this.$isAmending },
  });
  get orders(): Orders {
    return this.dependencies.orders;
  }
  get tile(): Desk {
    return this.dependencies.tile;
  }
  get order(): WorkingOrder | undefined {
    return this.dependencies.order;
  }
  /** The words for an issue the ticket stores; a code it does not word shows as a generic line. */
  messageOf(issue: Issue): string {
    const messages: Record<TicketIssue, string> = {
      side_invalid: "Choose buy or sell.",
      notional_invalid: "Use a positive decimal with at most 2 places.",
      limit_price_invalid: `Use a positive decimal with at most ${this.tile.pair.pricePrecision} places.`,
      time_in_force_invalid: "Choose day, date, or immediate.",
      expiry_invalid: "Choose a date after today.",
      note_invalid: "Use at most 200 characters.",
    };
    return Object.hasOwn(messages, issue.code)
      ? messages[issue.code as TicketIssue]
      : "Check this value.";
  }
  readonly $pending = Box.make(this.realm, false);
  readonly $confirmation = Box.make(this.realm, false);
  readonly $exchangeReason = Box.schema(this.realm, Schema.NullOr(Schema.String), null);
  readonly $localReason = Box.make<string | null>(this.realm, null);
  readonly $reason = Computed.make(
    this.realm,
    (read) => read(this.$localReason) ?? read(this.$exchangeReason),
  );
  readonly $conflicts = Box.make<Readonly<Partial<Record<Editable, string>>>>(this.realm, {});
  private readonly $base = Box.schema(
    this.realm,
    Schema.NullOr(OrderValue),
    this.order
      ? Realm.untracked(this.realm, (read) => read((this.order as WorkingOrder).$value))
      : null,
  );
  /** The terms the ticket would send while every field decodes; `undefined` while one does not. */
  readonly $terms = Computed.make(this.realm, (read) => {
    // `$decoded` answers the schemas alone; a check's issue shows in `$isValid`.
    const decoded = read(this.$decoded);
    if (!read(this.$isValid) || decoded === undefined || !Result.isSuccess(decoded))
      return undefined;
    const value = decoded.success;
    return {
      symbol: this.tile.pair.symbol,
      side: value.side,
      notional: value.notional,
      limitPrice: value.limitPrice,
      timeInForce: value.timeInForce,
      expiry: value.expiry ?? "",
      note: value.note,
    };
  });
  readonly $rules = Computed.make(
    this.realm,
    (read) => {
      const value = read(this.$terms);
      const price = read(this.tile.$prices);
      const reasons: string[] = [];
      let fillsAtOnce = false;
      if (price.current === null || price.error !== null)
        reasons.push("No live price for this pair; wait for a fresh quote.");
      // A field that does not decode shows its own error; the rules wait for it.
      if (value === undefined) return { reasons, fillsAtOnce };
      if (price.current !== null && price.error === null) {
        const mid = divide(
          add(decimal(price.current.bid), decimal(price.current.ask)),
          fraction(2n),
        );
        const difference = divide(subtract(decimal(value.limitPrice), mid), mid);
        if (
          (difference.numerator < 0n ? -difference.numerator : difference.numerator) * 10n >
          difference.denominator
        )
          reasons.push("Limit price must be within 10 percent of the live mid price.");
        fillsAtOnce =
          value.side === "buy"
            ? compareDecimal(value.limitPrice, price.current.ask) > 0
            : compareDecimal(value.limitPrice, price.current.bid) < 0;
      }
      if (value.timeInForce === "date" && value.expiry <= this.orders.today())
        reasons.push("Choose a date after today.");
      const base = read(this.$base);
      if (
        base &&
        (value.side !== base.side ||
          value.timeInForce !== base.timeInForce ||
          value.expiry !== base.expiry ||
          value.note !== base.note)
      )
        reasons.push("An amendment changes only notional and limit price.");
      if (base && compareDecimal(value.notional, base.filled) <= 0)
        reasons.push("Notional must exceed the amount already filled.");
      return { reasons, fillsAtOnce };
    },
    {
      name: "Ticket.rules",
      equals: (left, right) =>
        left.fillsAtOnce === right.fillsAtOnce &&
        left.reasons.join("\n") === right.reasons.join("\n"),
    },
  );
  readonly $canSend = Computed.make(
    this.realm,
    (read) =>
      read(this.$terms) !== undefined &&
      read(this.$rules).reasons.length === 0 &&
      !read(this.$pending) &&
      Object.keys(read(this.$conflicts)).length === 0,
  );
  readonly $needsConfirmation = Computed.make(this.realm, (read) => {
    const notional = read(this.fields.notional.$decoded);
    return (
      notional !== undefined &&
      Result.isSuccess(notional) &&
      compareDecimal(notional.success, read(this.orders.account.settings.$confirmationThreshold)) >
        0
    );
  });
  /** Takes the exchange's newer terms: an edit the user made stays, and a clash is a conflict. */
  receive(next: OrderValue) {
    Realm.update(this.realm, (read, write) => {
      const base = read(this.$base);
      const conflicts = { ...read(this.$conflicts) };
      if (base)
        for (const key of ["notional", "limitPrice"] as const) {
          if (next[key] === base[key]) continue;
          const typed = read(this.fields[key].$value);
          if (typed === base[key] || typed === next[key]) {
            this.fields[key].change(next[key]);
            delete conflicts[key];
          } else conflicts[key] = next[key];
        }
      write(this.$conflicts, conflicts);
      write(this.$base, next);
    });
  }
  choose(field: Editable, choice: "mine" | "exchange") {
    Realm.update(this.realm, (read, write) => {
      const conflicts = { ...read(this.$conflicts) };
      const exchange = conflicts[field];
      if (choice === "exchange" && exchange !== undefined) this.fields[field].change(exchange);
      delete conflicts[field];
      write(this.$conflicts, conflicts);
    });
  }
}
