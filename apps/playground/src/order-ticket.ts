/**
 * A spot order ticket on sorus-form: buy or sell, limit or market, an amount
 * in the base or the quote asset, and an optional take-profit and stop-loss.
 *
 * It is a representative example, not a copy of any exchange. Its rules:
 *
 * - Prices and amounts are decimals (`BigDecimal`), never floating point.
 *   The input keeps what the user typed; `normalize` accepts a comma as the
 *   decimal separator, drops other characters, and caps the decimals at the
 *   tick (price) or the lot (amount in base) or the cent (amount in quote).
 * - The limit price starts at the last price, so a ticket opens ready to edit.
 * - Checks read the live last price and balances through `read`, and each
 *   names the fields it needs and lands on its key: a limit price within the
 *   band around the last price, an order value of at least the minimum, a
 *   balance that covers it (a buy includes the fee), a take-profit and a
 *   stop-loss on the right side of the entry price. Each runs once the
 *   fields it reads decode, so the balance check waits for a valid amount.
 * - Those checks read the live last price and balances, so a tick can make a
 *   valid order invalid. The error shows on a field the user has edited and
 *   left, and waits while they type in it (the kit's default show policy).
 * - The amount's unit is form state the request does not carry: a market
 *   order in quote sends `quoteQuantity`, so no rounding happens on the way;
 *   otherwise the quantity is the amount divided by the entry price, rounded
 *   down to the lot.
 * - Hidden triggers are not sent and have no issues; empty ones are not sent.
 * - A placed order clears the amount and triggers and keeps side, type, and
 *   price. A rejection lands on the field it names, or on the form.
 * - Placing is a method of the class: `submit()` answers the decoded terms,
 *   and the request, its progress, and its rejection are the ticket's own.
 */

import { Computed, type Read, Realm } from "@frondruntime/sorus";
import {
  Form,
  type FormInvalidError,
  type FormRejectedError,
  type FormSubmittingError,
  type PathIssue,
} from "@frondruntime/sorus-form";
import { BigDecimal, Data, Effect, Result, Schema, SchemaTransformation } from "effect";

export type OrderIssue =
  | "price_required"
  | "price_invalid"
  | "price_positive"
  | "price_out_of_band"
  | "amount_required"
  | "amount_invalid"
  | "amount_positive"
  | "below_minimum"
  | "insufficient_balance"
  | "take_profit_invalid"
  | "take_profit_positive"
  | "take_profit_wrong_side"
  | "stop_loss_invalid"
  | "stop_loss_positive"
  | "stop_loss_wrong_side"
  | "order_rejected";

export interface Instrument {
  readonly base: string;
  readonly quote: string;
  /** Decimals of a price: the tick is one unit in the last of them. */
  readonly priceScale: number;
  /** Decimals of a quantity: the lot. */
  readonly quantityScale: number;
  /** Decimals of an amount in the quote asset. */
  readonly quoteScale: number;
  /** The smallest order value, in the quote asset. */
  readonly minimumNotional: BigDecimal.BigDecimal;
  /** The fee a buy pays on top of its value, as a fraction. */
  readonly feeRate: BigDecimal.BigDecimal;
  /** How far a limit price may sit from the last price, as a fraction. */
  readonly priceBand: BigDecimal.BigDecimal;
}

export interface Balances {
  readonly base: BigDecimal.BigDecimal;
  readonly quote: BigDecimal.BigDecimal;
}

const Side = Schema.Literals(["buy", "sell"]);
const Triggers = {
  takeProfit: Schema.optionalKey(Schema.BigDecimal),
  stopLoss: Schema.optionalKey(Schema.BigDecimal),
};

/** What the exchange takes. */
export const OrderRequest = Schema.Union([
  Schema.Struct({
    side: Side,
    type: Schema.Literal("limit"),
    price: Schema.BigDecimal,
    quantity: Schema.BigDecimal,
    ...Triggers,
  }),
  Schema.Struct({
    side: Side,
    type: Schema.Literal("market"),
    quantity: Schema.BigDecimal,
    ...Triggers,
  }),
  Schema.Struct({
    side: Side,
    type: Schema.Literal("market"),
    quoteQuantity: Schema.BigDecimal,
    ...Triggers,
  }),
]);
export type OrderRequest = typeof OrderRequest.Type;

export class OrderRejected extends Data.TaggedError("OrderRejected")<{
  readonly issues: ReadonlyArray<PathIssue>;
}> {}

export interface OrderTicketDependencies {
  readonly instrument: Instrument;
  readonly $last: Computed<BigDecimal.BigDecimal>;
  readonly $balances: Computed<Balances>;
  readonly placeOrder: (request: OrderRequest) => Effect.Effect<void, OrderRejected>;
}

// Decimals

const zero = BigDecimal.fromBigInt(0n);
const one = BigDecimal.fromBigInt(1n);

/** A decimal as typed: digits with at most one point, and at least one digit. */
const decimalPattern = /^(?=.*\d)\d*\.?\d*$/;

const parse = (input: string): BigDecimal.BigDecimal => BigDecimal.fromStringUnsafe(input);

/** Rounds down to `scale` decimals and writes them all, never in exponent notation. */
export const formatDecimal = (value: BigDecimal.BigDecimal, scale: number): string => {
  const scaled = BigDecimal.scale(BigDecimal.round(value, { scale, mode: "floor" }), scale);
  const digits = (scaled.value < 0n ? -scaled.value : scaled.value)
    .toString()
    .padStart(scale + 1, "0");
  const sign = scaled.value < 0n ? "-" : "";
  return scale === 0
    ? `${sign}${digits}`
    : `${sign}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
};

/**
 * Keeps a typed decimal well formed: a comma becomes the point, other
 * characters go, one point stays, and the decimals stop at `scale`.
 */
export const decimalInput = (input: string, scale: number): string => {
  const [whole = "", ...rest] = input
    .replace(/,/g, ".")
    .replace(/[^\d.]/g, "")
    .split(".");
  return rest.length === 0 || scale === 0 ? whole : `${whole}.${rest.join("").slice(0, scale)}`;
};

const toDecimal = SchemaTransformation.transform<BigDecimal.BigDecimal, string>({
  decode: parse,
  encode: BigDecimal.format,
});

/** A required positive decimal, typed as a string. */
const decimal = (codes: {
  readonly required: OrderIssue;
  readonly invalid: OrderIssue;
  readonly positive: OrderIssue;
}) =>
  Schema.String.check(
    Schema.isNonEmpty({ issue: codes.required }).abort(),
    Schema.isPattern(decimalPattern, { issue: codes.invalid }).abort(),
  )
    .pipe(Schema.decodeTo(Schema.BigDecimal, toDecimal))
    .check(Schema.isGreaterThanBigDecimal(zero, { issue: codes.positive }));

/** An optional positive decimal: empty decodes to `undefined`. */
const optionalDecimal = (codes: { readonly invalid: OrderIssue; readonly positive: OrderIssue }) =>
  Schema.String.check(Schema.isPattern(/^$|^(?=.*\d)\d*\.?\d*$/, { issue: codes.invalid }).abort())
    .pipe(
      Schema.decodeTo(
        Schema.UndefinedOr(Schema.BigDecimal),
        SchemaTransformation.transform<BigDecimal.BigDecimal | undefined, string>({
          decode: (input) => (input === "" ? undefined : parse(input)),
          encode: (value) => (value === undefined ? "" : BigDecimal.format(value)),
        }),
      ),
    )
    .check(
      Schema.makeFilter((value: BigDecimal.BigDecimal | undefined) =>
        value === undefined || BigDecimal.isPositive(value) ? undefined : codes.positive,
      ),
    );

// The order a set of field values describes

type Side = "buy" | "sell";
type OrderType = "limit" | "market";
type Unit = "base" | "quote";

interface Terms {
  readonly side: Side;
  readonly type: OrderType;
  readonly price?: BigDecimal.BigDecimal | undefined;
  readonly unit: Unit;
  readonly amount: BigDecimal.BigDecimal;
  readonly takeProfit?: BigDecimal.BigDecimal | undefined;
  readonly stopLoss?: BigDecimal.BigDecimal | undefined;
}

/** The price the order is valued at: the limit price, or the last price for a market order. */
const entryOf = (
  terms: Pick<Terms, "type" | "price">,
  last: BigDecimal.BigDecimal,
): BigDecimal.BigDecimal =>
  terms.type === "limit" && terms.price !== undefined ? terms.price : last;

/** The quantity in the base asset, rounded down to the lot. */
const quantityOf = (
  terms: Terms,
  entry: BigDecimal.BigDecimal,
  instrument: Instrument,
): BigDecimal.BigDecimal =>
  terms.unit === "base"
    ? terms.amount
    : BigDecimal.round(BigDecimal.divideUnsafe(terms.amount, entry), {
        scale: instrument.quantityScale,
        mode: "floor",
      });

/** The order's value in the quote asset, before the fee. */
const notionalOf = (
  terms: Terms,
  entry: BigDecimal.BigDecimal,
  instrument: Instrument,
): BigDecimal.BigDecimal =>
  terms.unit === "quote" && terms.type === "market"
    ? terms.amount
    : BigDecimal.multiply(quantityOf(terms, entry, instrument), entry);

const withFee = (notional: BigDecimal.BigDecimal, instrument: Instrument): BigDecimal.BigDecimal =>
  BigDecimal.multiply(notional, BigDecimal.sum(one, instrument.feeRate));

const requestOf = (
  terms: Terms,
  last: BigDecimal.BigDecimal,
  instrument: Instrument,
): OrderRequest => {
  const triggers = {
    ...(terms.takeProfit === undefined ? {} : { takeProfit: terms.takeProfit }),
    ...(terms.stopLoss === undefined ? {} : { stopLoss: terms.stopLoss }),
  };
  const entry = entryOf(terms, last);
  if (terms.type === "limit") {
    return {
      side: terms.side,
      type: "limit",
      price: entry,
      quantity: quantityOf(terms, entry, instrument),
      ...triggers,
    };
  }
  return terms.unit === "quote"
    ? { side: terms.side, type: "market", quoteQuantity: terms.amount, ...triggers }
    : { side: terms.side, type: "market", quantity: terms.amount, ...triggers };
};

// The form

/** The entry price while it is known: the limit price once it decodes, or the last price. */
const currentEntry = (
  read: Read,
  fields: {
    readonly type: { readonly $value: Computed<OrderType> };
    readonly price: {
      readonly $decoded: Computed<Result.Result<BigDecimal.BigDecimal, unknown> | undefined>;
    };
  },
  dependencies: OrderTicketDependencies,
): BigDecimal.BigDecimal | undefined => {
  if (read(fields.type.$value) === "market") {
    return read(dependencies.$last);
  }
  const price = read(fields.price.$decoded);
  return price !== undefined && Result.isSuccess(price) ? price.success : undefined;
};

export class OrderTicket extends Form.Class({
  name: "order",
  dependencies: Form.dependencies<OrderTicketDependencies>(),
  fields: {
    side: Form.field(Side, { initial: "buy" }),
    type: Form.field(Schema.Literals(["limit", "market"]), { initial: "limit" }),
    price: Form.field(
      decimal({
        required: "price_required",
        invalid: "price_invalid",
        positive: "price_positive",
      }),
      { optional: true },
    ),
    unit: Form.field(Schema.Literals(["base", "quote"]), { initial: "base" }),
    amount: Form.field(
      decimal({
        required: "amount_required",
        invalid: "amount_invalid",
        positive: "amount_positive",
      }),
      { initial: "" },
    ),
    protect: Form.field(Schema.Boolean, { initial: false }),
    takeProfit: Form.field(
      optionalDecimal({ invalid: "take_profit_invalid", positive: "take_profit_positive" }),
      { initial: "", optional: true },
    ),
    stopLoss: Form.field(
      optionalDecimal({ invalid: "stop_loss_invalid", positive: "stop_loss_positive" }),
      { initial: "", optional: true },
    ),
  },
}) {
  /** Makes the ticket; the price starts at the last price, read once, so a tick leaves it. */
  static for(realm: Realm, dependencies: OrderTicketDependencies): OrderTicket {
    const price = Realm.untracked(realm, (read) =>
      formatDecimal(read(dependencies.$last), dependencies.instrument.priceScale),
    );
    return OrderTicket.make(realm, { price }, dependencies);
  }

  /**
   * The terms the checks across fields read, once each of them decodes; an
   * excluded price reads `undefined`.
   */
  private readonly $terms: Computed<Omit<Terms, "takeProfit" | "stopLoss"> | undefined> =
    Computed.make(this.realm, (read) => {
      const { side, type, price, unit, amount } = this.fields;
      const terms = {
        side: read(side.$output),
        type: read(type.$output),
        price: read(price.$output),
        unit: read(unit.$output),
        amount: read(amount.$output),
      };
      return terms.side === undefined ||
        terms.type === undefined ||
        terms.unit === undefined ||
        terms.amount === undefined ||
        (read(price.$isIncluded) && terms.price === undefined)
        ? undefined
        : { ...terms, side: terms.side, type: terms.type, unit: terms.unit, amount: terms.amount };
    });

  /** The side and the entry price the triggers are placed against, once they decode. */
  private readonly $trigger = Computed.make(this.realm, (read) => {
    const side = read(this.fields.side.$output);
    const type = read(this.fields.type.$output);
    const price = read(this.fields.price.$output);
    return side === undefined ||
      type === undefined ||
      (read(this.fields.price.$isIncluded) && price === undefined)
      ? undefined
      : { side, entry: entryOf({ type, price }, read(this.dependencies.$last)) };
  });

  private readonly $protect = Computed.make(this.realm, (read) => read(this.fields.protect.$value));

  private readonly priceInput = (_read: Read, input: string) =>
    decimalInput(input, this.dependencies.instrument.priceScale);

  // Each check reads the fields it needs once they decode, and lands on its
  // part. They read the live last price or balances, so a tick reruns them.
  readonly rules = Form.rules(this, {
    price: {
      $isIncluded: Computed.make(this.realm, (read) => read(this.fields.type.$value) === "limit"),
      normalize: this.priceInput,
      $issues: Computed.make(this.realm, (read) => {
        const price = read(this.fields.price.$output);
        if (price === undefined) {
          return [];
        }
        const last = read(this.dependencies.$last);
        const distance = BigDecimal.abs(BigDecimal.subtract(price, last));
        return BigDecimal.isGreaterThan(
          distance,
          BigDecimal.multiply(last, this.dependencies.instrument.priceBand),
        )
          ? ["price_out_of_band"]
          : [];
      }),
    },
    amount: {
      normalize: (read, input) =>
        decimalInput(
          input,
          read(this.fields.unit.$value) === "base"
            ? this.dependencies.instrument.quantityScale
            : this.dependencies.instrument.quoteScale,
        ),
      $issues: Computed.make(this.realm, (read) => {
        const terms = read(this.$terms);
        if (terms === undefined) {
          return [];
        }
        const { instrument, $last, $balances } = this.dependencies;
        const entry = entryOf(terms, read($last));
        const quantity = quantityOf(terms, entry, instrument);
        const notional = notionalOf(terms, entry, instrument);
        if (
          BigDecimal.isZero(quantity) ||
          BigDecimal.isLessThan(notional, instrument.minimumNotional)
        ) {
          return ["below_minimum"];
        }
        const balances = read($balances);
        const short =
          terms.side === "buy"
            ? BigDecimal.isGreaterThan(withFee(notional, instrument), balances.quote)
            : BigDecimal.isGreaterThan(quantity, balances.base);
        return short ? ["insufficient_balance"] : [];
      }),
    },
    takeProfit: {
      $isIncluded: this.$protect,
      normalize: this.priceInput,
      $issues: Computed.make(this.realm, (read) => {
        const trigger = read(this.$trigger);
        const takeProfit = read(this.fields.takeProfit.$output);
        if (trigger === undefined || takeProfit === undefined) {
          return [];
        }
        const wrong =
          trigger.side === "buy"
            ? BigDecimal.isLessThanOrEqualTo(takeProfit, trigger.entry)
            : BigDecimal.isGreaterThanOrEqualTo(takeProfit, trigger.entry);
        return wrong ? ["take_profit_wrong_side"] : [];
      }),
    },
    stopLoss: {
      $isIncluded: this.$protect,
      normalize: this.priceInput,
      $issues: Computed.make(this.realm, (read) => {
        const trigger = read(this.$trigger);
        const stopLoss = read(this.fields.stopLoss.$output);
        if (trigger === undefined || stopLoss === undefined) {
          return [];
        }
        const wrong =
          trigger.side === "buy"
            ? BigDecimal.isGreaterThanOrEqualTo(stopLoss, trigger.entry)
            : BigDecimal.isLessThanOrEqualTo(stopLoss, trigger.entry);
        return wrong ? ["stop_loss_wrong_side"] : [];
      }),
    },
  });

  get instrument(): Instrument {
    return this.dependencies.instrument;
  }

  /** The entry price while it is known. */
  readonly $entry: Computed<BigDecimal.BigDecimal | undefined> = Computed.make(this.realm, (read) =>
    currentEntry(read, this.fields, this.dependencies),
  );

  /** The request the order would send, while the form is valid: for a review step. */
  readonly $request: Computed<OrderRequest | undefined> = Computed.make(this.realm, (read) => {
    // `$decoded` answers the schemas alone; a check's issue shows in `$isValid`.
    const decoded = read(this.$decoded);
    return read(this.$isValid) && decoded !== undefined && Result.isSuccess(decoded)
      ? requestOf(decoded.success, read(this.dependencies.$last), this.instrument)
      : undefined;
  });

  /** The estimated quantity and value, for the summary under the amount. */
  readonly $estimate: Computed<
    | {
        readonly quantity: BigDecimal.BigDecimal;
        readonly notional: BigDecimal.BigDecimal;
        readonly fee: BigDecimal.BigDecimal;
      }
    | undefined
  > = Computed.make(this.realm, (read) => {
    const entry = read(this.$entry);
    const amount = read(this.fields.amount.$decoded);
    if (entry === undefined || amount === undefined || !Result.isSuccess(amount)) {
      return undefined;
    }
    const terms: Terms = {
      side: read(this.fields.side.$value),
      type: read(this.fields.type.$value),
      price: entry,
      unit: read(this.fields.unit.$value),
      amount: amount.success,
    };
    const notional = notionalOf(terms, entry, this.instrument);
    return {
      quantity: quantityOf(terms, entry, this.instrument),
      notional,
      fee: BigDecimal.multiply(notional, this.instrument.feeRate),
    };
  });

  /** What the side can spend: the quote balance for a buy, the base balance for a sell. */
  readonly $available: Computed<{
    readonly amount: BigDecimal.BigDecimal;
    readonly asset: string;
  }> = Computed.make(this.realm, (read) => {
    const balances = read(this.dependencies.$balances);
    return read(this.fields.side.$value) === "buy"
      ? { amount: balances.quote, asset: this.instrument.quote }
      : { amount: balances.base, asset: this.instrument.base };
  });

  /**
   * Submits and places the order, holding `$isSubmitting` until the exchange
   * answers, so a second click is refused. A placed order clears the amount
   * and the triggers; side, type, and price stay. A rejection lands where its
   * paths point.
   */
  place(): Effect.Effect<void, FormInvalidError | FormRejectedError | FormSubmittingError> {
    // The rejection is placed inside the run, so the submit ends `Rejected`
    // and fails with FormRejectedError, which carries the form's issues.
    return this.submit((terms) =>
      Effect.suspend(() =>
        this.dependencies.placeOrder(
          requestOf(
            terms,
            Realm.untracked(this.realm, (read) => read(this.dependencies.$last)),
            this.instrument,
          ),
        ),
      ).pipe(
        Effect.catchTag("OrderRejected", (error) => Effect.sync(() => this.reject(error.issues))),
      ),
    ).pipe(
      Effect.tap(() =>
        Effect.sync(() =>
          Realm.update(this.realm, () => {
            this.fields.amount.reset();
            this.fields.takeProfit.reset();
            this.fields.stopLoss.reset();
            return undefined;
          }),
        ),
      ),
    );
  }

  /** Switches limit and market. A limit order with no price starts at the last price. */
  setType(type: OrderType): void {
    Realm.update(this.realm, (read) => {
      this.fields.type.change(type);
      if (type === "limit" && read(this.fields.price.$value) === "") {
        this.fields.price.reset(
          formatDecimal(read(this.dependencies.$last), this.instrument.priceScale),
        );
      }
      return undefined;
    });
  }

  /** Switches the amount's unit, converting a valid amount at the entry price, rounded down. */
  setUnit(unit: Unit): void {
    Realm.update(this.realm, (read) => {
      const from = read(this.fields.unit.$value);
      const amount = read(this.fields.amount.$decoded);
      const entry = currentEntry(read, this.fields, this.dependencies);
      this.fields.unit.change(unit);
      if (
        from === unit ||
        entry === undefined ||
        amount === undefined ||
        !Result.isSuccess(amount)
      ) {
        return undefined;
      }
      this.fields.amount.change(
        unit === "quote"
          ? formatDecimal(BigDecimal.multiply(amount.success, entry), this.instrument.quoteScale)
          : formatDecimal(
              BigDecimal.divideUnsafe(amount.success, entry),
              this.instrument.quantityScale,
            ),
      );
      return undefined;
    });
  }

  /** Fills the amount with the most the balance covers: net of the fee for a buy. */
  fillMaximum(): void {
    Realm.update(this.realm, (read) => {
      const { instrument } = this;
      const entry = currentEntry(read, this.fields, this.dependencies);
      if (entry === undefined) {
        return undefined;
      }
      const balances = read(this.dependencies.$balances);
      const buying = read(this.fields.side.$value) === "buy";
      const unit = read(this.fields.unit.$value);
      const spendable = buying
        ? BigDecimal.divideUnsafe(balances.quote, BigDecimal.sum(one, instrument.feeRate))
        : balances.base;
      this.fields.amount.change(
        buying
          ? unit === "quote"
            ? formatDecimal(spendable, instrument.quoteScale)
            : formatDecimal(BigDecimal.divideUnsafe(spendable, entry), instrument.quantityScale)
          : unit === "quote"
            ? formatDecimal(BigDecimal.multiply(spendable, entry), instrument.quoteScale)
            : formatDecimal(spendable, instrument.quantityScale),
      );
      return undefined;
    });
  }
}

export type { OrderType, Side, Unit };
