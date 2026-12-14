import { type Read, type Realm, Source } from "@frondruntime/sorus";
import { type Field, Form, type Issue } from "@frondruntime/sorus-form";
import { useSelect, useValue } from "@frondruntime/sorus-react";
import { BigDecimal, Effect, Exit } from "effect";
import { type ReactNode, useEffect, useState } from "react";
import { type Exchange, makeExchange } from "./exchange.ts";
import { formatDecimal, type OrderIssue, OrderTicket } from "./order-ticket.ts";
import { Renders, useRenders } from "./renders.tsx";

/**
 * The order ticket's view. The ticket decides what is valid and when an
 * error shows; this view words each issue with the numbers that explain it,
 * and adds what only markup can: segmented controls, units beside inputs, a
 * Max button, a summary, and a submit button that names the action. Whether
 * an order is being placed is the ticket's `$isSubmitting`, which `place()` holds.
 */

const grouped = (value: BigDecimal.BigDecimal, scale: number): string => {
  const [whole = "", fraction] = formatDecimal(value, scale).split(".");
  const withSeparators = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction === undefined ? withSeparators : `${withSeparators}.${fraction}`;
};

const issueCodes: ReadonlySet<string> = new Set<OrderIssue>([
  "price_required",
  "price_invalid",
  "price_positive",
  "price_out_of_band",
  "amount_required",
  "amount_invalid",
  "amount_positive",
  "below_minimum",
  "insufficient_balance",
  "take_profit_invalid",
  "take_profit_positive",
  "take_profit_wrong_side",
  "stop_loss_invalid",
  "stop_loss_positive",
  "stop_loss_wrong_side",
  "order_rejected",
]);

const isOrderIssue = (issue: string): issue is OrderIssue => issueCodes.has(issue);

/** The words for an issue the form stores; a code this view does not word shows a generic line. */
const messageOf = (read: Read, stored: Issue, ticket: OrderTicket): string => {
  const code = stored.code;
  if (!isOrderIssue(code)) {
    return "Check this value.";
  }
  const issue: OrderIssue = code;
  const { instrument } = ticket;
  const available = read(ticket.$available);
  switch (issue) {
    case "price_required":
      return "Enter a limit price.";
    case "price_invalid":
    case "price_positive":
      return "Enter a price above zero, like 67000.50.";
    case "price_out_of_band":
      return `Enter a price within ${formatDecimal(BigDecimal.multiply(instrument.priceBand, BigDecimal.fromBigInt(100n)), 0)}% of the last price.`;
    case "amount_required":
      return "Enter an amount.";
    case "amount_invalid":
    case "amount_positive":
      return "Enter an amount above zero.";
    case "below_minimum":
      return `The order must be worth at least ${grouped(instrument.minimumNotional, instrument.quoteScale)} ${instrument.quote}.`;
    case "insufficient_balance":
      return `More than your available ${grouped(available.amount, available.asset === instrument.base ? instrument.quantityScale : instrument.quoteScale)} ${available.asset}${read(ticket.fields.side.$value) === "buy" ? ", fee included, at this price" : ""}.`;
    case "take_profit_invalid":
    case "take_profit_positive":
      return "Enter a take-profit price above zero, or leave it empty.";
    case "take_profit_wrong_side":
      return read(ticket.fields.side.$value) === "buy"
        ? "A take-profit on a buy must be above the entry price."
        : "A take-profit on a sell must be below the entry price.";
    case "stop_loss_invalid":
    case "stop_loss_positive":
      return "Enter a stop-loss price above zero, or leave it empty.";
    case "stop_loss_wrong_side":
      return read(ticket.fields.side.$value) === "buy"
        ? "A stop-loss on a buy must be below the entry price."
        : "A stop-loss on a sell must be above the entry price.";
    case "order_rejected":
      return "The exchange refused the order. Nothing was placed.";
  }
};

type Choice<Value extends string> = { readonly value: Value; readonly label: string };

/** A segmented control: one button per choice, the chosen one pressed. */
const Segmented = <Value extends string>({
  label,
  value,
  choices,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  readonly choices: ReadonlyArray<Choice<Value>>;
  readonly onChange: (value: Value) => void;
}) => (
  <fieldset aria-label={label} className="segmented">
    {choices.map((choice) => (
      <button
        key={choice.value}
        type="button"
        aria-pressed={value === choice.value}
        onClick={() => onChange(choice.value)}
      >
        {choice.label}
      </button>
    ))}
  </fieldset>
);

/** A decimal input with its label, its unit, and its error. */
const DecimalField = ({
  ticket,
  field,
  label,
  unit,
  children,
}: {
  readonly ticket: OrderTicket;
  readonly field: Field<string, unknown>;
  readonly label: string;
  readonly unit: ReactNode;
  readonly children?: ReactNode;
}) => {
  const renders = useRenders();
  const binding = useSelect((read) => Form.bind(read, field));
  // Read with the error, so the message's numbers are current when it shows.
  const message = useSelect((read) => {
    const error = read(field.$error);
    return error === undefined ? undefined : messageOf(read, error, ticket);
  });
  return (
    <div className="field">
      <label htmlFor={binding.id}>
        {label} <Renders count={renders} />
      </label>
      <div className="input-row">
        <input
          id={binding.id}
          name={binding.name}
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={binding.value}
          aria-invalid={binding.invalid}
          aria-describedby={binding.invalid ? binding.errorId : undefined}
          onChange={(event) => binding.onChange(event.target.value)}
          onFocus={binding.onFocus}
          onBlur={binding.onBlur}
          ref={binding.ref}
        />
        <span className="unit">{unit}</span>
        {children}
      </div>
      {message !== undefined && (
        <p id={binding.errorId} className="error">
          {message}
        </p>
      )}
    </div>
  );
};

const Market = ({
  exchange,
  ticking,
  onTicking,
}: {
  readonly exchange: Exchange;
  readonly ticking: boolean;
  readonly onTicking: (ticking: boolean) => void;
}) => {
  const renders = useRenders();
  const last = useValue(exchange.$last);
  const balances = useValue(exchange.$balances);
  const { instrument } = exchange;
  return (
    <p>
      {instrument.base}/{instrument.quote} last{" "}
      <strong className="price">{grouped(last, instrument.priceScale)}</strong> ·{" "}
      {grouped(balances.base, instrument.quantityScale)} {instrument.base} ·{" "}
      {grouped(balances.quote, instrument.quoteScale)} {instrument.quote}{" "}
      <button type="button" aria-pressed={!ticking} onClick={() => onTicking(!ticking)}>
        {ticking ? "pause prices" : "resume prices"}
      </button>{" "}
      <Renders count={renders} />
    </p>
  );
};

const PriceField = ({
  ticket,
  exchange,
}: {
  readonly ticket: OrderTicket;
  readonly exchange: Exchange;
}) => {
  const type = useValue(ticket.fields.type.$value);
  if (type !== "limit") {
    return null;
  }
  return (
    <DecimalField
      ticket={ticket}
      field={ticket.fields.price}
      label="Limit price"
      unit={exchange.instrument.quote}
    >
      <button
        type="button"
        onClick={() =>
          ticket.fields.price.change(
            formatDecimal(Source.peek(exchange.$last), exchange.instrument.priceScale),
          )
        }
      >
        Last
      </button>
    </DecimalField>
  );
};

const AmountField = ({ ticket }: { readonly ticket: OrderTicket }) => {
  const unit = useValue(ticket.fields.unit.$value);
  const available = useValue(ticket.$available);
  const { instrument } = ticket;
  return (
    <>
      <DecimalField
        ticket={ticket}
        field={ticket.fields.amount}
        label="Amount"
        unit={
          <Segmented
            label="Amount in"
            value={unit}
            choices={[
              { value: "base", label: instrument.base },
              { value: "quote", label: instrument.quote },
            ]}
            onChange={(next) => ticket.setUnit(next)}
          />
        }
      >
        <button type="button" onClick={() => ticket.fillMaximum()}>
          Max
        </button>
      </DecimalField>
      <p className="muted">
        Available{" "}
        {grouped(
          available.amount,
          available.asset === instrument.base ? instrument.quantityScale : instrument.quoteScale,
        )}{" "}
        {available.asset}
      </p>
    </>
  );
};

const Summary = ({ ticket }: { readonly ticket: OrderTicket }) => {
  const renders = useRenders();
  const estimate = useValue(ticket.$estimate);
  const type = useValue(ticket.fields.type.$value);
  const { instrument } = ticket;
  if (estimate === undefined) {
    return null;
  }
  return (
    <dl className="summary">
      <dt>Quantity</dt>
      <dd>
        {type === "market" ? "≈ " : ""}
        {grouped(estimate.quantity, instrument.quantityScale)} {instrument.base}
      </dd>
      <dt>Value</dt>
      <dd>
        {type === "market" ? "≈ " : ""}
        {grouped(estimate.notional, instrument.quoteScale)} {instrument.quote}
      </dd>
      <dt>Fee</dt>
      <dd>
        {grouped(estimate.fee, 4)} {instrument.quote} <Renders count={renders} />
      </dd>
    </dl>
  );
};

const Protection = ({ ticket }: { readonly ticket: OrderTicket }) => {
  const protect = useValue(ticket.fields.protect.$value);
  const { instrument } = ticket;
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={protect}
          onChange={(event) => ticket.fields.protect.change(event.target.checked)}
        />{" "}
        Add take-profit and stop-loss
      </label>
      {protect && (
        <>
          <DecimalField
            ticket={ticket}
            field={ticket.fields.takeProfit}
            label="Take-profit (optional)"
            unit={instrument.quote}
          />
          <DecimalField
            ticket={ticket}
            field={ticket.fields.stopLoss}
            label="Stop-loss (optional)"
            unit={instrument.quote}
          />
        </>
      )}
    </>
  );
};

const FormError = ({ ticket }: { readonly ticket: OrderTicket }) => {
  const message = useSelect((read) => {
    const error = read(ticket.$error);
    return error === undefined ? undefined : messageOf(read, error, ticket);
  });
  return (
    <div role="alert" className="error">
      {message}
    </div>
  );
};

const PlaceButton = ({
  ticket,
  submitting,
}: {
  readonly ticket: OrderTicket;
  readonly submitting: boolean;
}) => {
  const side = useValue(ticket.fields.side.$value);
  const { base } = ticket.instrument;
  // Never disabled: placing with issues shows them and moves focus to the first.
  return (
    <button type="submit" className={side} aria-busy={submitting}>
      {submitting ? "Placing…" : `${side === "buy" ? "Buy" : "Sell"} ${base}`}
    </button>
  );
};

export const OrderTicketExample = ({ realm }: { readonly realm: Realm }) => {
  const [exchange] = useState(() => makeExchange(realm, { latency: 600 }));
  const [ticket] = useState(() => OrderTicket.for(realm, exchange));
  const [ticking, setTicking] = useState(true);
  const [status, setStatus] = useState("");
  const submitting = useValue(ticket.$isSubmitting);
  const side = useValue(ticket.fields.side.$value);
  const type = useValue(ticket.fields.type.$value);

  useEffect(() => {
    if (!ticking) {
      return undefined;
    }
    const timer = setInterval(() => exchange.tick(), 1000);
    return () => clearInterval(timer);
  }, [exchange, ticking]);

  return (
    <section>
      <h2>Order ticket · sorus-form</h2>
      <p className="muted">
        A spot ticket on a stand-in exchange. Prices tick every second; checks against the balance
        and the price follow them. Pause the prices to look at an error.
      </p>
      <Market exchange={exchange} ticking={ticking} onTicking={setTicking} />
      <form
        className="ticket"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setStatus("");
          void Effect.runPromiseExit(ticket.place()).then((exit) => {
            if (Exit.isSuccess(exit)) {
              setStatus("Order placed.");
            }
          });
        }}
      >
        <FormError ticket={ticket} />
        <Segmented
          label="Side"
          value={side}
          choices={[
            { value: "buy", label: "Buy" },
            { value: "sell", label: "Sell" },
          ]}
          onChange={(next) => ticket.fields.side.change(next)}
        />
        <Segmented
          label="Order type"
          value={type}
          choices={[
            { value: "limit", label: "Limit" },
            { value: "market", label: "Market" },
          ]}
          onChange={(next) => ticket.setType(next)}
        />
        <PriceField ticket={ticket} exchange={exchange} />
        <AmountField ticket={ticket} />
        <Summary ticket={ticket} />
        <Protection ticket={ticket} />
        <PlaceButton ticket={ticket} submitting={submitting} />
        <p role="status" className="muted">
          {status}
        </p>
      </form>
    </section>
  );
};
