/**
 * `Model.restore`: decodes wire data and restores it into a held
 * `Model.Schema` instance, the whole hydration path for a schema model.
 */
import { Realm } from "@frondruntime/sorus";
import { ModelViews, type ObservableRealm, restoreShape } from "@frondruntime/sorus/internal";
import type { Schema } from "effect";
import { type DecodeContext, decode } from "./decode.ts";

/**
 * Decodes `input` with `schema` into `realm`, then restores the decoded
 * instance into `held`, as `write.restore(held, decoded)` does: each `$` field
 * takes the decoded value in place, a collection row under a held key is
 * restored in place, and a new row is the decoded instance, so nothing is
 * decoded twice. It writes in the open update, or in an update of its own.
 * Throws `DecodeError` when `input` does not fit `schema`, and
 * `sorus/restore-plain-field` when a plain field of the decoded instance
 * differs from `held`'s. Inside a stage recipe it throws
 * `sorus/made-in-recipe`, because a decode makes boxes: decode outside, and
 * restore the decoded instance with the recipe's `write.restore`.
 */
export const restore = <S extends Schema.Top>(
  realm: Realm,
  schema: S,
  ...context: DecodeContext<S>
): ((held: S["Type"], input: unknown) => undefined) => {
  const decodeInto = decode(realm, schema, ...context);
  const owner = realm as ObservableRealm;
  return (held, input) => {
    const views = new ModelViews();
    const enclosingUpdate = owner.updateDepth > 0;
    let restored = false;
    const run = () => {
      const decoded = views.decode(decodeInto, input);
      const apply = () => {
        // A view already journals its stop in its source realm. This also covers
        // views made before this update or over a service in another realm.
        if (views.hasViews) owner.recordUndo(() => views.disposeAll());
        owner.assertWritable();
        restoreShape(
          owner.place().read,
          owner.write,
          held,
          decoded,
          views.hasViews ? (model) => views.merge(model) : undefined,
        );
        views.disposeMerged();
        restored = true;
        return undefined;
      };
      if (enclosingUpdate) apply();
      else Realm.update(realm, apply);
    };
    try {
      if (enclosingUpdate) owner.undoOnThrow(run);
      else run();
    } catch (error) {
      // A failure while settling can reach the writer after its changes landed.
      // Adopted views still belong to those changes.
      if (!restored) views.disposeAll();
      throw error;
    }
    return undefined;
  };
};
