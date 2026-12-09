import { Box, Realm } from "@frondruntime/sorus";
import { Collection, Model } from "@frondruntime/sorus-effect";
import { Form, type Issue } from "@frondruntime/sorus-form";
import { Effect, Schema, SchemaTransformation } from "effect";
import type { Transport } from "../transport.ts";
import { Amount, type Diagnostic, object } from "./order-data.ts";
import { symbols } from "./wire.ts";

export const DisplayName = Schema.String.check(
  Schema.makeFilter((value) => value === value.trim() && value.length >= 1 && value.length <= 40),
);
export const DefaultNotionals = Schema.Struct({
  EURUSD: Amount,
  GBPUSD: Amount,
  USDJPY: Amount,
  AUDUSD: Amount,
  EURGBP: Amount,
});
export class AccountSettings extends Model.Schema<AccountSettings>("Desk.AccountSettings")({
  $displayName: Model.boxField(DisplayName),
  $defaultNotionals: Model.boxField(DefaultNotionals),
  $confirmationThreshold: Model.boxField(Amount),
}) {}
export const defaultSettings = {
  displayName: "Trader",
  defaultNotionals: {
    EURUSD: "100000",
    GBPUSD: "100000",
    USDJPY: "100000",
    AUDUSD: "100000",
    EURGBP: "100000",
  },
  confirmationThreshold: "1000000",
};
export const FieldErrors = Schema.Record(Schema.String, Schema.String);
export const SettingsAnswer = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(false), errors: FieldErrors }),
  Schema.Struct({ ok: Schema.Literal(true), settings: Schema.Unknown }),
]);
export class Account extends Model.Class {
  readonly settings = Model.decode(this.realm, AccountSettings)(defaultSettings);
  readonly $dropped = Box.make<readonly Diagnostic[]>(this.realm, []);
  readonly $form = Box.make<AccountForm | null>(this.realm, null);
  load(value: unknown) {
    const raw = object(value);
    const dropped: Diagnostic[] = [];
    const keep = <S extends Schema.Top>(
      schema: S,
      value: unknown,
      fallback: S["Type"],
      path: string,
    ): S["Type"] => {
      if (Schema.is(schema)(value)) return value;
      dropped.push({
        path,
        reason:
          path === "displayName"
            ? "expected 1 to 40 trimmed characters; using default"
            : "expected a positive decimal with at most 2 places; using default",
      });
      return fallback;
    };
    const defaultNotionals = { ...defaultSettings.defaultNotionals };
    const received = object(raw.defaultNotionals);
    for (const symbol of symbols)
      defaultNotionals[symbol] = keep(
        Amount,
        received[symbol],
        defaultNotionals[symbol],
        `defaultNotionals.${symbol}`,
      );
    const fresh = Model.decode(
      this.realm,
      AccountSettings,
    )({
      displayName: keep(DisplayName, raw.displayName, defaultSettings.displayName, "displayName"),
      defaultNotionals,
      confirmationThreshold: keep(
        Amount,
        raw.confirmationThreshold,
        defaultSettings.confirmationThreshold,
        "confirmationThreshold",
      ),
    });
    Realm.update(this.realm, (_read, write) => {
      Collection.reconcile([this.settings], [fresh], { keyOf: () => "account" });
      write(this.$dropped, dropped);
    });
  }
  open() {
    const form = AccountForm.make(this.realm, { account: this, transport: this.transport });
    Realm.update(this.realm, (_read, write) => write(this.$form, form));
    return form;
  }
  close() {
    Realm.update(this.realm, (_read, write) => write(this.$form, null));
  }
  constructor(
    realm: Realm,
    private readonly transport: Transport,
  ) {
    super(realm);
  }
}
/**
 * The issue codes the settings form stores, its own and the exchange's. The
 * form holds codes only; `messageOf` words them where they are shown.
 */
export type SettingsIssue =
  | "display_name_invalid"
  | "amount_invalid"
  | "display_name_reserved"
  | "server_rejected";
const settingsMessages: Record<SettingsIssue, string> = {
  display_name_invalid: "Use 1 to 40 characters after trimming.",
  amount_invalid: "Use a positive decimal with at most 2 places.",
  display_name_reserved: "The exchange reserves this name.",
  server_rejected: "The exchange refused this value.",
};
const isSettingsIssue = (code: string): code is SettingsIssue =>
  Object.hasOwn(settingsMessages, code);
const AmountText = Schema.String.check(
  Schema.makeFilter((value) => (Schema.is(Amount)(value) ? undefined : "amount_invalid")),
);
const amountField = Form.field(AmountText);

/**
 * The account settings form on sorus-form. The display name is trimmed when
 * it decodes, so the input keeps what the user typed. A save sends the
 * decoded settings; the server's errors land on the field their path names.
 */
export class AccountForm extends Form.Class({
  name: "settings",
  dependencies: Form.dependencies<{
    readonly account: Account;
    readonly transport: Transport;
  }>(),
  fields: {
    displayName: Form.field(
      Schema.String.pipe(Schema.decode(SchemaTransformation.trim())).check(
        Schema.makeFilter((value) =>
          Schema.is(DisplayName)(value) ? undefined : "display_name_invalid",
        ),
      ),
    ),
    defaultNotionals: Form.group({
      fields: {
        EURUSD: amountField,
        GBPUSD: amountField,
        USDJPY: amountField,
        AUDUSD: amountField,
        EURGBP: amountField,
      },
    }),
    confirmationThreshold: amountField,
  },
  // The desk reports a mistake on the keystroke that makes it.
  show: () => true,
}) {
  /** The saved settings, read once: the baseline does not follow a later save. */
  private readonly saved = Realm.untracked(this.realm, (read) => {
    const { settings } = this.dependencies.account;
    return {
      displayName: read(settings.$displayName),
      defaultNotionals: read(settings.$defaultNotionals),
      confirmationThreshold: read(settings.$confirmationThreshold),
    };
  });
  readonly state = Form.state(this, {
    displayName: { initial: this.saved.displayName },
    defaultNotionals: {
      fields: {
        EURUSD: { initial: this.saved.defaultNotionals.EURUSD },
        GBPUSD: { initial: this.saved.defaultNotionals.GBPUSD },
        USDJPY: { initial: this.saved.defaultNotionals.USDJPY },
        AUDUSD: { initial: this.saved.defaultNotionals.AUDUSD },
        EURGBP: { initial: this.saved.defaultNotionals.EURGBP },
      },
    },
    confirmationThreshold: { initial: this.saved.confirmationThreshold },
  });
  get account(): Account {
    return this.dependencies.account;
  }
  /** The words for an issue the form stores. */
  messageOf(issue: Issue): string {
    return isSettingsIssue(issue.code)
      ? settingsMessages[issue.code]
      : settingsMessages.server_rejected;
  }
  /**
   * Saves through `submit(run)`: the form holds `$isSubmitting` until the
   * exchange answers and records how the save ended in `$submitOutcome`. A
   * refusal is placed with `reject` inside the run, so the save ends
   * `Invalid`; a failed request or answer ends `Failure` with its message.
   */
  save(): Effect.Effect<void> {
    return this.submit((decoded) => {
      // Encode a schema model: runtime fields and realm never enter the request.
      const candidate = AccountSettings.make({
        realm: this.realm,
        displayName: decoded.displayName,
        defaultNotionals: DefaultNotionals.make(decoded.defaultNotionals),
        confirmationThreshold: decoded.confirmationThreshold,
      });
      const body = JSON.stringify(Schema.encodeSync(AccountSettings)(candidate));
      return this.dependencies.transport.request("/settings/save", body).pipe(
        Effect.flatMap((raw) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(SettingsAnswer))(raw),
        ),
        Effect.flatMap((answer) =>
          Effect.try({
            try: () => {
              if (!answer.ok) {
                this.reject(
                  // The exchange answers codes; one the desk does not know is stored
                  // as server_rejected, never as text.
                  Object.entries(answer.errors).map(([path, code]) => ({
                    path: path.split("."),
                    code: isSettingsIssue(code) ? code : "server_rejected",
                    params: {},
                  })),
                );
                return;
              }
              // A save is strict; partial recovery is only the startup policy.
              const fresh = Model.decode(this.realm, AccountSettings)(answer.settings);
              Realm.update(this.realm, () => {
                Collection.reconcile([this.account.settings], [fresh], {
                  keyOf: () => "account",
                });
              });
            },
            catch: String,
          }),
        ),
        Effect.mapError(String),
      );
    }).pipe(Effect.ignore);
  }
}
