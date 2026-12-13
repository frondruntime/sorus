/**
 * `Collection.reconcile` keeps row identity across a refetch: an item whose key and
 * value are unchanged is the previous instance, so a box of the result
 * notifies nobody and a row's component does not rerender.
 */

import { SorusUsageError } from "@frondruntime/sorus-core";
import { keyName } from "./collection.ts";

export interface ReconcileOptions<Item, Key> {
  /** The item's identity across fetches; a key repeated in `next` throws. */
  readonly keyOf: (item: Item) => Key;
  /**
   * Whether an item with the same key as a previous one, and not the same
   * instance, is unchanged. Required: a refetch builds new objects, so
   * identity alone would keep nothing.
   */
  readonly equals: (previous: Item, next: Item) => boolean;
}

/**
 * `next` in its own order, with the previous instance wherever an item's key
 * is unchanged and `equals` holds. Returns `previous` itself when nothing
 * changed. Throws when `next` repeats a key.
 */
export const reconcile = <Item, Key>(
  previous: ReadonlyArray<Item>,
  next: ReadonlyArray<Item>,
  options: ReconcileOptions<Item, Key>,
): ReadonlyArray<Item> => {
  const { keyOf, equals } = options;
  // Mark a held key as taken with -1. Only new keys need a separate set,
  // so a refetch of the same keys builds one index and never grows it.
  const byKey = new Map<Key, number>();
  for (let index = 0; index < previous.length; index++) {
    byKey.set(keyOf(previous[index] as Item), index);
  }
  let added: Set<Key> | undefined;
  let result = previous.length === next.length ? undefined : new Array<Item>(next.length);
  for (let index = 0; index < next.length; index++) {
    const item = next[index] as Item;
    const key = keyOf(item);
    const position = byKey.get(key);
    if (position === -1 || (position === undefined && added?.has(key))) {
      throw new SorusUsageError(
        "sorus/repeated-key",
        `sorus: reconcile: the key ${keyName(key)} appears twice`,
      );
    }
    let chosen = item;
    if (position === undefined) {
      added ??= new Set();
      added.add(key);
    } else {
      byKey.set(key, -1);
      const kept = previous[position] as Item;
      if (Object.is(kept, item) || equals(kept, item)) chosen = kept;
    }
    if (result === undefined) {
      if (Object.is(chosen, previous[index])) continue;
      result = new Array<Item>(next.length);
      for (let before = 0; before < index; before++) {
        result[before] = previous[before] as Item;
      }
    }
    result[index] = chosen;
  }
  return result ?? previous;
};
