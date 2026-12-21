/// <reference types="bun" />
// Backs the claims docs/public/forms/forms.md makes about the sample in `formsReact.tsx`.
import { expect, test } from "bun:test";
import { Box, Realm } from "@frondruntime/sorus";
import { RealmProvider } from "@frondruntime/sorus-react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SignUpPage } from "./formsReact.tsx";

test("the page makes its form, the input reads it from context, and a submit shows the issue", async () => {
  const realm = Realm.make();
  const taken = Box.make<ReadonlySet<string>>(realm, new Set());
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <RealmProvider realm={realm}>
        <SignUpPage taken={taken} />
      </RealmProvider>,
    ),
  );
  const input = container.querySelector("input") as HTMLInputElement;
  expect(container.querySelectorAll("input").length).toBe(3);
  // The name, the component's useId, and the path: unique when the page renders the form twice.
  expect(input.id).toMatch(/^sign-up-.+-email$/);
  expect(input.getAttribute("aria-invalid")).toBe("false");
  await act(async () => {
    (container.querySelector("button") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  expect(input.getAttribute("aria-invalid")).toBe("true");
  act(() => root.unmount());
  container.remove();
  Realm.dispose(realm);
});
