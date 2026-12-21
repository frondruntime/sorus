import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { Box, Model, Realm } from "../src/index.ts";

/**
 * A `Schema.Class` instance inside a drafted value is not drafted: the recipe
 * gets the held instance. Its type looks like a plain object, so the draft's
 * types let a recipe assign its fields; the write must not change the held
 * instance in place.
 */

class Person extends Schema.Class<Person>("Person")({
  name: Schema.String,
  age: Schema.Number,
}) {}

describe("a class instance inside a draft", () => {
  test("a recipe that assigns its field throws and leaves the instance and the box as they were", () => {
    const realm = Realm.make();
    const person = new Person({ name: "ada", age: 1 });
    const $holder = Box.make(realm, { person });
    const before = Realm.untracked(realm, (read) => read($holder));
    const seen: Array<unknown> = [];
    const stop = Realm.watch(
      realm,
      (read) => read($holder),
      (value) => {
        seen.push(value);
      },
    );
    expect(() =>
      Realm.update(realm, (_read, write) =>
        write.modify($holder, (draft) => {
          draft.person.name = "x";
        }),
      ),
    ).toThrow();
    expect(person.name).toBe("ada");
    expect(Realm.untracked(realm, (read) => read($holder))).toBe(before);
    expect(seen).toEqual([]);
    stop();
  });

  test("a schema box's recipe that assigns an instance's field throws and keeps the box's value", () => {
    const realm = Realm.make();
    const person = new Person({ name: "ada", age: 1 });
    const $holder = Box.schema(realm, Schema.Struct({ people: Schema.Array(Person) }), {
      people: [person],
    });
    const before = Realm.untracked(realm, (read) => read($holder));
    expect(() =>
      Realm.update(realm, (_read, write) =>
        write.modify($holder, (draft) => {
          const first = draft.people[0];
          if (first !== undefined) {
            first.age = 2;
          }
        }),
      ),
    ).toThrow("changed a value it does not draft");
    expect(person.age).toBe(1);
    expect(Realm.untracked(realm, (read) => read($holder))).toBe(before);
  });

  test("a new instance built from the held one replaces it", () => {
    const realm = Realm.make();
    const person = new Person({ name: "ada", age: 1 });
    const $holder = Box.make(realm, { person });
    Realm.update(realm, (_read, write) =>
      write.modify($holder, (draft) => {
        draft.person = new Person({ ...draft.person, name: "x" });
      }),
    );
    const after = Realm.untracked(realm, (read) => read($holder)).person;
    expect(after).toBeInstanceOf(Person);
    expect(after.name).toBe("x");
    expect(person.name).toBe("ada");
  });

  test("a Model.Schema instance inside the value is not checked: its box field is written in the recipe", () => {
    const realm = Realm.make();
    class Todo extends Model.Schema<Todo>("Todo")({
      id: Schema.String,
      $done: Model.boxField(Schema.Boolean),
    }) {}
    const todo = Todo.make({ id: "a", done: false, realm });
    const $holder = Box.make(realm, { todo });
    Realm.update(realm, (_read, write) =>
      write.modify($holder, (draft) => {
        write(draft.todo.$done, true);
      }),
    );
    expect(Realm.untracked(realm, (read) => read(todo.$done))).toBe(true);
    expect(Realm.untracked(realm, (read) => read($holder)).todo).toBe(todo);
  });
});
