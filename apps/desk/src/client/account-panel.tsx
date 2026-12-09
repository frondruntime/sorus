import type { Issue } from "@frondruntime/sorus-form";
import { useValues } from "@frondruntime/sorus-react";
import { memo, useCallback } from "react";
import type { AccountForm } from "./account.ts";
import type { Orders } from "./orders.ts";
import { Field } from "./orders-panel.tsx";
import { symbols } from "./wire.ts";

const SettingsForm = memo(function SettingsForm({
  form,
  orders,
}: {
  readonly form: AccountForm;
  readonly orders: Orders;
}) {
  const [valid, pending, outcome] = useValues([
    form.$isValid,
    form.$isSubmitting,
    form.$submitOutcome,
  ]);
  const messageOf = useCallback((issue: Issue) => form.messageOf(issue), [form]);
  return (
    <div className="settings-form">
      <Field field={form.fields.displayName} label="Display name" messageOf={messageOf} />
      {symbols.map((symbol) => (
        <Field
          key={symbol}
          field={form.fields.defaultNotionals.fields[symbol]}
          label={`Default ${symbol} notional`}
          messageOf={messageOf}
        />
      ))}
      <Field
        field={form.fields.confirmationThreshold}
        label="Confirmation threshold"
        messageOf={messageOf}
      />
      <button type="button" disabled={!valid || pending} onClick={() => orders.run(form.save())}>
        {pending ? "Saving…" : "Save settings"}
      </button>
      <button type="button" onClick={() => orders.account.close()}>
        Close settings
      </button>
      {outcome?._tag === "Success" && <p role="status">Settings saved.</p>}
      {outcome?._tag === "Failure" && <p role="status">{String(outcome.error)}</p>}
    </div>
  );
});
export const AccountPanel = memo(function AccountPanel({ orders }: { readonly orders: Orders }) {
  const [name, dropped, form] = useValues([
    orders.account.settings.$displayName,
    orders.account.$dropped,
    orders.account.$form,
  ]);
  return (
    <section aria-label="Account settings">
      <h2>Account · {name}</h2>
      {dropped.length > 0 && (
        <ul aria-label="Dropped settings">
          {dropped.map((item) => (
            <li key={item.path}>
              {item.path}: {item.reason}
            </li>
          ))}
        </ul>
      )}
      <button type="button" onClick={() => orders.account.open()}>
        Edit account settings
      </button>
      {form && <SettingsForm form={form} orders={orders} />}
    </section>
  );
});
