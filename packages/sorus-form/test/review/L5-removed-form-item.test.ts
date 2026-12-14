import { expect, test } from "bun:test";
import { Schema } from "effect";
import { Realm } from "../../../sorus/src/index.ts";
import { Form } from "../../src/index.ts";

test("changing a removed item does not clear current form issues", () => {
  const realm = Realm.make();
  try {
    class Example extends Form.Class({
      name: "example",
      fields: {
        items: Form.list(Form.field(Schema.String)),
      },
    }) {}
    const form = Example.make(realm);
    const list = form.fields.items;
    const key = list.add("first");
    const item = Realm.untracked(realm, (read) => read(list.$items)[0]?.part);
    if (item === undefined) throw new Error("the test requires a list item");
    list.remove(key);
    form.reject("The form still needs attention");
    const issues = () => Realm.untracked(realm, (read) => read(form.$issues));
    expect(issues()).toEqual([{ path: [], code: "The form still needs attention", params: {} }]);

    item.change("after removal");

    expect(issues()).toEqual([{ path: [], code: "The form still needs attention", params: {} }]);
  } finally {
    Realm.dispose(realm);
  }
});
