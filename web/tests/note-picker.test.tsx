import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NotePicker } from "../src/features/NotePicker";
import { api } from "../src/lib/api";
import type { Note } from "../src/lib/types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("submits the selected note while a background sync refetches the list", async () => {
  const note = {
    id: "n1",
    version: 1,
    title: "Target",
    body: "Target",
    created_at: "2026-11-09T20:03:00Z",
  } as Note;
  const search = vi
    .spyOn(api, "search")
    .mockResolvedValueOnce({ hits: [note], next_cursor: null } as never)
    .mockReturnValue(new Promise(() => {}));
  const client = new QueryClient();
  const onSelect = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <NotePicker
        exclude={[]}
        action="Add source"
        busy={false}
        onSelect={onSelect}
      />
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole("radio", { name: /Target/ }));
  // The live change feed invalidates the picker on every remote change.
  void client.invalidateQueries({ queryKey: ["note-picker"] });
  await waitFor(() => expect(search).toHaveBeenCalledTimes(2));
  await userEvent.click(screen.getByRole("button", { name: "Add source" }));
  expect(onSelect).toHaveBeenCalledWith(note);
  client.clear();
});

it("keeps batch notes visible across searches and supports removal and reset", async () => {
  const fixtures = ["Train", "Boat", "Bike"].map(
    (title) =>
      ({
        title,
        body: title + "\nTravel",
        id: title,
        version: 1,
        labels: ["transport"],
        archived: title === "Train",
        created_at: "2026-01-01T10:00:00Z",
      }) as Note,
  );
  vi.spyOn(api, "search").mockImplementation(async (query) => ({
    hits: fixtures.filter((note) => note.title.startsWith(query)),
    semantic: "off",
    next_cursor: null,
  }));
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <NotePicker
        exclude={[]}
        action="Add"
        busy={false}
        onSelectMany={vi.fn()}
        maxSelection={2}
      />
    </QueryClientProvider>,
  );
  await userEvent.click(
    await screen.findByRole("checkbox", { name: /Train.*Archived.*transport/ }),
  );
  await userEvent.type(screen.getByRole("searchbox"), "B");
  await userEvent.click(await screen.findByRole("checkbox", { name: /Boat/ }));
  expect(screen.getByRole("checkbox", { name: /Bike/ })).toHaveProperty(
    "disabled",
    true,
  );
  await userEvent.click(screen.getByRole("button", { name: "Remove Train" }));
  await userEvent.click(screen.getByRole("checkbox", { name: /Bike/ }));
  await userEvent.click(
    screen.getByRole("button", { name: "Clear selection" }),
  );
  expect(screen.getByRole("button", { name: "Add" })).toHaveProperty(
    "disabled",
    true,
  );
  client.clear();
});

it("keeps a chosen note usable when loading more results fails", async () => {
  const note = {
    id: "n1",
    version: 1,
    title: "Target",
    body: "Target",
    created_at: "2026-11-09T20:03:00Z",
  } as Note;
  vi.spyOn(api, "search")
    .mockResolvedValueOnce({ hits: [note], next_cursor: "more" } as never)
    .mockRejectedValue(new Error("Connection lost"));
  const onSelect = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NotePicker
        exclude={[]}
        action="Add source"
        busy={false}
        onSelect={onSelect}
      />
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole("radio", { name: /Target/ }));
  await userEvent.click(
    screen.getByRole("button", { name: "Load more results" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Connection lost",
  );
  await userEvent.click(screen.getByRole("button", { name: "Add source" }));
  expect(onSelect).toHaveBeenCalledWith(note);
});
