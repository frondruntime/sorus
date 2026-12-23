// The recipes the docs print (docs/public/guides/recipes.md), so `bun run typecheck` compiles
// what the page shows.
import { Box, Computed, Model, type Read, Realm, Source } from "@frondruntime/sorus-effect";
import { Context, Schema } from "effect";
import { Message } from "./classes.ts";
import { app } from "./realm.ts";

// #region change
interface ChatApi {
  // Answers the server's copy of the message, as JSON.
  readonly edit: (id: string, text: string) => Promise<unknown>;
}

// Writes the server's answer, never the guess: a refused request changes nothing.
const saveEdit = async (api: ChatApi, message: Message, text: string): Promise<void> => {
  const answer = await api.edit(message.id, text);
  Model.restore(app, Message)(message, answer);
};
// #endregion

// #region service
// Each method takes read, so a model that keeps its first service still
// follows the time zone the user picks later.
interface TimeFormat {
  readonly format: (read: Read, at: number) => string;
}

class Clock extends Context.Service<Clock, TimeFormat>()("chat/Clock") {}

// The setting comes from the caller, so each realm passes its own box.
const makeClock = ($timeZone: Box<string>): TimeFormat => ({
  format: (read, at) =>
    new Date(at).toLocaleTimeString("en-US", {
      timeZone: read($timeZone),
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
});

class Reminder extends Model.Schema<Reminder>("Reminder")({
  $text: Model.boxField(Schema.String),
  at: Schema.Number,
  clock: Model.context(Clock),
}) {
  readonly $line = Computed.make(
    this.realm,
    (read) => `${this.clock.format(read, this.at)} ${read(this.$text)}`,
  );
}

const $timeZone = Box.make(app, "UTC", { name: "timeZone" });
const decodeReminder = Model.decode(app, Reminder, Context.make(Clock, makeClock($timeZone)));
// #endregion

// #region sdk
// What a vendor's client offers: a callback per price, and a call that stops it.
interface PriceFeed {
  readonly subscribe: (symbol: string, onPrice: (price: number) => void) => () => void;
}

// The client is passed in, so a test hands in a fake one.
const makeQuote = (feed: PriceFeed, symbol: string) => {
  const $price = Box.make<number | undefined>(app, undefined, { name: `price:${symbol}` });
  // Subscribes while something reads the price, and stops when the last reader leaves.
  Source.onObserved($price, () =>
    feed.subscribe(symbol, (price) => {
      Realm.update(app, (_read, write) => {
        write($price, price);
      });
    }),
  );
  return $price;
};

// #endregion

export {
  $timeZone,
  type ChatApi,
  Clock,
  decodeReminder,
  makeClock,
  makeQuote,
  type PriceFeed,
  Reminder,
  saveEdit,
};
