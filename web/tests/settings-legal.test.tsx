import { expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { LegalDocument } from "../src/features/About";

it("cycles through matching paragraphs and restores the complete text", () => {
  const text = "One example\n\nTwo items\n\nAnother example";
  render(<LegalDocument title="Example terms" text={text} />);
  fireEvent.click(screen.getByText("Example terms"));
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "EXAMPLE" },
  });
  expect(screen.getByText("One example")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next match" }));
  expect(screen.getByText("Another example")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(document.querySelector(".legal-text")?.textContent).toEqual(text);
});
