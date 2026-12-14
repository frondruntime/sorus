/// <reference types="bun" />
/**
 * The order ticket's rules, one test each. The exchange starts with a last
 * price of 67,000 USDT, 2,500 USDT and 0.05 BTC, a 0.1% fee, a 5 USDT
 * minimum, and a 10% price band.
 */

import { describe, expect, test } from "bun:test";
import { type Computed, Realm, Source } from "@frondruntime/sorus";
import { type Field, Form, type PathIssue } from "@frondruntime/sorus-form";
import { BigDecimal, Effect, Exit } from "effect";
import { makeExchange } from "./exchange.ts";
import { type OrderRequest, OrderTicket } from "./order-ticket.ts";

const realm = Realm.make();
const peek = Source.peek;

const make = (options: Parameters<typeof makeExchange>[1] = {}) => {
  const exchange = makeExchange(realm, options);
  const ticket = OrderTicket.for(realm, exchange);
  return { exchange, ticket, fields: ticket.fields };
};

const decimal = BigDecimal.fromStringUnsafe;

const setLast = (exchange: ReturnType<typeof makeExchange>, price: string) => {
  Realm.update(realm, (_read, write) => {
    write(exchange.$last, decimal(price));
  });
};

/** The codes of a part's issues. */
const issuesOf = (part: { readonly $issues: Computed<ReadonlyArray<PathIssue>> }) =>
  peek(part.$issues).map(({ code }) => code);

/** What a user does to a field through its binding. */
const user = <Value>(field: Field<Value, unknown>) => {
  const binding = Realm.untracked(realm, (read) => Form.bind(read, field));
  return {
    focus: binding.onFocus,
    blur: binding.onBlur,
    type: (value: Value) => binding.onChange(value),
    /** Focus, type, and leave. */
    enter: (value: Value) => {
      binding.onFocus();
      binding.onChange(value);
      binding.onBlur();
    },
  };
};

/** A request with its decimals written out, for comparing. */
const plain = (request: OrderRequest) =>
  Object.fromEntries(
    Object.entries(request).map(([key, value]) => [
      key,
      BigDecimal.isBigDecimal(value) ? BigDecimal.format(BigDecimal.normalize(value)) : value,
    ]),
  );

const requestOf = (ticket: OrderTicket) => {
  const request = peek(ticket.$request);
  return request === undefined ? undefined : plain(request);
};

describe("opening and typing", () => {
  test("opens ready to edit: a limit buy at the last price, no amount, nothing shown", () => {
    const { ticket, fields } = make();
    expect(peek(fields.type.$value)).toBe("limit");
    expect(peek(fields.price.$value)).toBe("67000.00");
    expect(peek(fields.amount.$value)).toBe("");
    expect(issuesOf(fields.amount)).toEqual(["amount_required"]);
    expect(peek(fields.amount.$error)).toBeUndefined();
    expect(peek(ticket.$error)).toBeUndefined();
  });

  test("input accepts a comma, drops other characters, and stops at the tick or the lot", () => {
    const { ticket, fields } = make();
    fields.price.change("67 000,129");
    expect(peek(fields.price.$value)).toBe("67000.12");
    fields.amount.change("0,0012345");
    expect(peek(fields.amount.$value)).toBe("0.00123");
    ticket.setUnit("quote");
    fields.amount.change("12.345");
    expect(peek(fields.amount.$value)).toBe("12.34");
  });

  test("an amount that is not a positive decimal says which", () => {
    const { fields } = make();
    fields.amount.change("0");
    expect(issuesOf(fields.amount)).toEqual(["amount_positive"]);
    fields.amount.change(".");
    expect(issuesOf(fields.amount)).toEqual(["amount_invalid"]);
  });
});

describe("checks across fields", () => {
  test("an order worth less than the minimum is refused on the amount", () => {
    const { fields } = make();
    fields.amount.change("0.00005"); // 3.35 USDT
    expect(issuesOf(fields.amount)).toEqual(["below_minimum"]);
    fields.amount.change("0.0001"); // 6.70 USDT
    expect(issuesOf(fields.amount)).toEqual([]);
  });

  test("a buy must cover its value and the fee; a sell, its quantity", () => {
    const { fields } = make();
    fields.amount.change("0.0373"); // 2,499.10 + 2.50 fee > 2,500
    expect(issuesOf(fields.amount)).toEqual(["insufficient_balance"]);
    fields.amount.change("0.0372"); // 2,492.40 + 2.49 fee
    expect(issuesOf(fields.amount)).toEqual([]);
    fields.side.change("sell");
    fields.amount.change("0.06");
    expect(issuesOf(fields.amount)).toEqual(["insufficient_balance"]);
    fields.amount.change("0.05");
    expect(issuesOf(fields.amount)).toEqual([]);
  });

  test("a limit price outside the band is refused, and the band moves with the price", () => {
    const { exchange, ticket, fields } = make();
    fields.amount.change("0.001");
    fields.price.change("74000"); // 7,000 above 67,000; the band is 6,700
    expect(issuesOf(fields.price)).toEqual(["price_out_of_band"]);
    // Every schema decodes; the check alone holds the request back.
    expect(requestOf(ticket)).toBeUndefined();
    setLast(exchange, "68000"); // the band is 6,800 and the distance 6,000
    expect(issuesOf(fields.price)).toEqual([]);
  });

  test("a take-profit and a stop-loss must sit on the right side of the entry", () => {
    const { fields } = make();
    fields.amount.change("0.001");
    fields.protect.change(true);
    fields.takeProfit.change("66000");
    fields.stopLoss.change("68000");
    expect(issuesOf(fields.takeProfit)).toEqual(["take_profit_wrong_side"]);
    expect(issuesOf(fields.stopLoss)).toEqual(["stop_loss_wrong_side"]);
    fields.side.change("sell");
    expect(issuesOf(fields.takeProfit)).toEqual([]);
    expect(issuesOf(fields.stopLoss)).toEqual([]);
  });

  test("hidden triggers are not checked or sent; empty ones are not sent", () => {
    const { ticket, fields } = make();
    fields.amount.change("0.001");
    fields.takeProfit.change("66000");
    expect(issuesOf(ticket)).toEqual([]);
    expect(requestOf(ticket)).toEqual({
      side: "buy",
      type: "limit",
      price: "67000",
      quantity: "0.001",
    });
    fields.protect.change(true);
    fields.takeProfit.change("");
    fields.stopLoss.change("65000");
    expect(requestOf(ticket)).toEqual({
      side: "buy",
      type: "limit",
      price: "67000",
      quantity: "0.001",
      stopLoss: "65000",
    });
  });
});

describe("live prices", () => {
  test("a tick that makes an entered order invalid shows the error without the user acting", () => {
    const { exchange, ticket, fields } = make();
    ticket.setType("market");
    user(fields.amount).enter("0.0372");
    expect(peek(fields.amount.$error)).toBeUndefined();
    setLast(exchange, "67300"); // 2,503.56 + fee > 2,500
    expect(peek(fields.amount.$error)?.code).toBe("insufficient_balance");
    setLast(exchange, "67000");
    expect(peek(fields.amount.$error)).toBeUndefined();
  });

  test("while the user types in the amount, a tick's error waits for them to leave it", () => {
    const { exchange, ticket, fields } = make();
    ticket.setType("market");
    const amount = user(fields.amount);
    amount.focus();
    amount.type("0.0372");
    setLast(exchange, "67300");
    expect(peek(fields.amount.$issue)?.code).toBe("insufficient_balance");
    expect(peek(fields.amount.$error)).toBeUndefined();
    amount.blur();
    expect(peek(fields.amount.$error)?.code).toBe("insufficient_balance");
  });

  test("a limit order is valued at its own price, so a tick does not change its checks", () => {
    const { exchange, fields } = make();
    fields.amount.change("0.0372");
    setLast(exchange, "67300");
    expect(issuesOf(fields.amount)).toEqual([]);
  });
});

describe("market orders and units", () => {
  test("a market order hides the price, and its request is in the unit typed", () => {
    const { ticket, fields } = make();
    fields.price.change("");
    ticket.setType("market");
    expect(issuesOf(fields.price)).toEqual([]);
    fields.amount.change("0.001");
    expect(requestOf(ticket)).toEqual({ side: "buy", type: "market", quantity: "0.001" });
    ticket.setUnit("quote");
    fields.amount.change("100");
    expect(requestOf(ticket)).toEqual({ side: "buy", type: "market", quoteQuantity: "100" });
  });

  test("switching back to limit with no price starts at the last price", () => {
    const { exchange, ticket, fields } = make();
    ticket.setType("market");
    fields.price.change("");
    setLast(exchange, "67123.45");
    ticket.setType("limit");
    expect(peek(fields.price.$value)).toBe("67123.45");
    expect(peek(fields.price.$isDirty)).toBe(false);
  });

  test("switching the unit converts the amount at the entry price, rounding down", () => {
    const { ticket, fields } = make();
    fields.amount.change("0.001");
    ticket.setUnit("quote");
    expect(peek(fields.amount.$value)).toBe("67.00");
    fields.amount.change("100");
    ticket.setUnit("base");
    expect(peek(fields.amount.$value)).toBe("0.00149"); // 0.0014925...
  });

  test("maximum fills what the balance covers, net of the fee for a buy", () => {
    const { ticket, fields } = make();
    ticket.fillMaximum();
    expect(peek(fields.amount.$value)).toBe("0.03727"); // 2,497.50 / 67,000
    expect(issuesOf(fields.amount)).toEqual([]);
    ticket.setUnit("quote");
    ticket.fillMaximum();
    expect(peek(fields.amount.$value)).toBe("2497.50");
    fields.side.change("sell");
    ticket.setUnit("base");
    ticket.fillMaximum();
    expect(peek(fields.amount.$value)).toBe("0.05000");
  });
});

describe("placing", () => {
  test("a placed order clears the amount and triggers, and keeps side, type, and price", async () => {
    const { exchange, ticket, fields } = make();
    fields.side.change("buy");
    fields.price.change("66000");
    fields.amount.change("0.001");
    fields.protect.change(true);
    fields.stopLoss.change("65000");
    const exit = await Effect.runPromiseExit(ticket.place());
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(BigDecimal.format(peek(exchange.$balances).quote)).toBe("2433.934"); // 2,500 - 66 - 0.066
    expect(peek(fields.amount.$value)).toBe("");
    expect(peek(fields.stopLoss.$value)).toBe("");
    expect(peek(fields.price.$value)).toBe("66000");
    expect(peek(fields.protect.$value)).toBe(true);
    expect(peek(fields.amount.$error)).toBeUndefined();
  });

  test("a rejection lands on the field it names, shows at once, and goes on the next change", async () => {
    const exchange = makeExchange(realm);
    const ticket = OrderTicket.for(realm, {
      ...exchange,
      // The price moves between the ticket's check and the fill.
      placeOrder: (request) =>
        Effect.sync(() => setLast(exchange, "68000")).pipe(
          Effect.andThen(exchange.placeOrder(request)),
        ),
    });
    ticket.setType("market");
    ticket.fillMaximum();
    const exit = await Effect.runPromiseExit(ticket.place());
    expect(Exit.isFailure(exit)).toBe(true);
    expect(peek(ticket.fields.amount.$error)?.code).toBe("insufficient_balance");
    ticket.fillMaximum();
    expect(peek(ticket.fields.amount.$error)).toBeUndefined();
  });

  test("placing with issues places nothing and moves focus to the first field with one", async () => {
    const { exchange, ticket, fields } = make();
    const focused: Array<string> = [];
    Realm.untracked(realm, (read) => Form.bind(read, fields.price)).ref({
      focus: () => focused.push("price"),
    });
    Realm.untracked(realm, (read) => Form.bind(read, fields.amount)).ref({
      focus: () => focused.push("amount"),
    });
    const before = peek(exchange.$balances);
    const exit = await Effect.runPromiseExit(ticket.place());
    expect(Exit.isFailure(exit)).toBe(true);
    expect(peek(exchange.$balances)).toBe(before);
    expect(focused).toEqual(["amount"]);
    expect(peek(fields.amount.$error)?.code).toBe("amount_required");
  });
});
