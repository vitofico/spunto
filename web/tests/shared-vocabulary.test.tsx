import { it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { VocabularyOutput } from "../src/features/Vocabulary";

const fixtures = import.meta.glob("../../spec/fixtures/vocabulary/*.json", {
  eager: true,
  import: "default",
});
it("renders every canonical vocabulary example, including defaults and an offline fallback", async () => {
  const values = Object.entries(fixtures).map(
    ([path, value]) => [path.split("/").pop(), value] as const,
  );
  expect(values.map(([name]) => name).sort()).toEqual(
    ["command", "diff", "form", "markdown", "notes", "pill", "text"].map(
      (name) => name + ".json",
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  client.setQueryData(["note", "example"], { id: "example", title: "Fixture" });
  render(
    <QueryClientProvider client={client}>
      <VocabularyOutput
        onForm={() => {}}
        value={[
          ...values.map(([, value]) => value),
          {
            type: "future",
            fallback: { type: "text", text: "Offline fallback" },
          },
        ]}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByDisplayValue("08:00")).toBeTruthy();
  for (const text of [
    "Mark reviewed",
    "Before",
    "After",
    "A thought",
    "From last month",
    "#project",
    "Three open tasks",
    "Offline fallback",
  ]) {
    expect(document.body.textContent).toContain(text);
  }
});
