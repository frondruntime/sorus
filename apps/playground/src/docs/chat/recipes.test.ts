/// <reference types="bun" />
// Backs the claims docs/public/guides/recipes.md makes about the samples in `recipes.ts`.
import { expect, test } from "bun:test";
import { Model, Realm, Source } from "@frondruntime/sorus-effect";
import { Message } from "./classes.ts";
import { app } from "./realm.ts";
import { $timeZone, type ChatApi, decodeReminder, makeQuote, saveEdit } from "./recipes.ts";

const wire = (text: string) => ({ id: "r1", roomId: "general", author: "ada", text, sentAt: 1 });
const textOf = (message: Message) => Realm.untracked(app, (read) => read(message.$text));
const answering = (text: string): ChatApi => ({ edit: async () => wire(text) });
const refusing: ChatApi = { edit: async () => Promise.reject(new Error("offline")) };

test("saveEdit writes the server's copy, and a refusal changes nothing", async () => {
  const message = Model.decode(app, Message)(wire("hi"));
  await saveEdit(answering("hello!"), message, "hello");
  expect(textOf(message)).toBe("hello!");
  await expect(saveEdit(refusing, message, "bye")).rejects.toThrow("offline");
  expect(textOf(message)).toBe("hello!");
});

test("a service whose methods take read follows the time zone after a restore", () => {
  const reminder = decodeReminder({ text: "standup", at: Date.UTC(2026, 0, 1, 9, 30) });
  const release = Source.observe(reminder.$line);
  expect(Source.peek(reminder.$line)).toBe("09:30 standup");
  Realm.update(app, (_read, write) => write($timeZone, "Asia/Tokyo"));
  expect(Source.peek(reminder.$line)).toBe("18:30 standup");
  release();
  Realm.update(app, (_read, write) => write($timeZone, "UTC"));
});

test("the feed is subscribed while the price is observed, and stopped after", () => {
  const listeners = new Set<(price: number) => void>();
  const $price = makeQuote(
    {
      subscribe: (_symbol, onPrice) => {
        listeners.add(onPrice);
        return () => listeners.delete(onPrice);
      },
    },
    "ACME",
  );
  expect(listeners.size).toBe(0);
  const release = Source.observe($price);
  expect(listeners.size).toBe(1);
  for (const listener of listeners) listener(12.5);
  expect(Source.peek($price)).toBe(12.5);
  release();
  expect(listeners.size).toBe(0);
});
