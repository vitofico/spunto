import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { navigate } from "wouter/use-browser-location";
import { api } from "../src/lib/api";
import { setLanguage } from "../src/lib/i18n";
import { Palette } from "../src/components/core/Palette";
import Search from "../src/pages/Search";

let client: QueryClient;
function wrap(child: React.ReactNode) {
  return render(
    <QueryClientProvider client={client}>{child}</QueryClientProvider>,
  );
}
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  window.history.replaceState(null, "", "/");
  vi.spyOn(api, "labels").mockResolvedValue({ labels: [], total: 0 });
  vi.spyOn(api, "manifest").mockResolvedValue({
    ui: 1,
    plugins_rev: 0,
    plugins: [],
  } as Awaited<ReturnType<typeof api.manifest>>);
  vi.spyOn(api, "search").mockResolvedValue({
    hits: [],
    next_cursor: null,
    semantic: "off",
  });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

it("palette rows are chosen with the arrows and opened with Enter", async () => {
  const close = vi.fn();
  wrap(<Palette onClose={close} />);
  const input = screen.getByRole("combobox", { name: "Search and commands" });
  fireEvent.change(input, { target: { value: "trash" } });
  // The search row is active as soon as there is a query.
  await waitFor(() =>
    expect(
      document.getElementById(input.getAttribute("aria-activedescendant")!)
        ?.textContent,
    ).toMatch(/^Search for/),
  );
  fireEvent.keyDown(input, { key: "ArrowUp" });
  await waitFor(() =>
    expect(
      document.getElementById(input.getAttribute("aria-activedescendant")!)
        ?.textContent,
    ).toMatch(/^Go to Trash/),
  );
  // Rows are options and only the highlighted one is selected; its ↵ hint follows it.
  expect(screen.getAllByRole("option", { selected: true })).toEqual([
    document.getElementById(input.getAttribute("aria-activedescendant")!),
  ]);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(close).toHaveBeenCalled();
  expect(window.location.pathname).toBe("/trash");
});

it("plugin commands that load after the palette opens are options too", async () => {
  let load!: () => void;
  vi.spyOn(api, "manifest").mockReturnValue(
    new Promise((resolve) => {
      load = () =>
        resolve({
          ui: 1,
          plugins_rev: 1,
          plugins: [
            {
              id: "digest",
              name: "Digest",
              state: "enabled",
              switch: "on",
              contributes: {
                commands: [
                  { id: "digest", title: "Digest", where: ["palette"] },
                ],
              },
            },
          ],
        } as unknown as Awaited<ReturnType<typeof api.manifest>>);
    }),
  );
  wrap(<Palette onClose={() => {}} />);
  // Everything else the palette asks for has settled before the commands arrive.
  await act(() => new Promise((settle) => setTimeout(settle, 50)));
  await act(async () => load());
  expect(await screen.findByRole("option", { name: /^Digest/ })).toBeTruthy();
});

it("the highlighted row stays highlighted when plugin rows arrive above it", async () => {
  let load!: () => void;
  vi.spyOn(api, "manifest").mockReturnValue(
    new Promise((resolve) => {
      load = () =>
        resolve({
          ui: 1,
          plugins_rev: 1,
          plugins: [
            {
              id: "digest",
              name: "Digest",
              state: "enabled",
              switch: "on",
              contributes: {
                commands: [
                  { id: "digest", title: "Digest", where: ["palette"] },
                ],
              },
            },
          ],
        } as unknown as Awaited<ReturnType<typeof api.manifest>>);
    }),
  );
  const close = vi.fn();
  wrap(<Palette onClose={close} />);
  const input = screen.getByRole("combobox", { name: "Search and commands" });
  await act(() => new Promise((settle) => setTimeout(settle, 50)));
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const highlighted = () =>
    screen.getByRole("option", { selected: true }).textContent;
  expect(highlighted()).toBe("Go to Archive");
  await act(async () => load());
  await screen.findByRole("option", { name: /^Digest/ });
  expect(highlighted()).toBe("Go to Archive");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(close).toHaveBeenCalled();
  expect(window.location.pathname).toBe("/archive");
});

it("palette leaves out groups with nothing to offer", async () => {
  wrap(<Palette onClose={() => {}} />);
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "zzzz" },
  });
  const input = screen.getByRole("combobox");
  expect(input.getAttribute("aria-expanded")).toBe("true");
  // The region is there before its text, so the empty result is announced.
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("");
  await waitFor(() =>
    expect(status.textContent).toBe("No notes match this search."),
  );
  expect(screen.queryByRole("group", { name: "Actions" })).toBeNull();
  expect(screen.queryByRole("group", { name: "This note" })).toBeNull();
});

it("palette closes when anything navigates, such as a link in a result", () => {
  const close = vi.fn();
  wrap(<Palette onClose={close} />);
  expect(close).not.toHaveBeenCalled();
  act(() => navigate("/n/elsewhere"));
  expect(close).toHaveBeenCalled();
});

it("search keeps its filters in the address and checks the date range", async () => {
  window.history.replaceState(
    null,
    "",
    "/search?q=coffee&from=2026-10-10&to=2026-10-01",
  );
  wrap(<Search />);
  expect(
    await screen.findByText("The start date is after the end date."),
  ).toBeTruthy();
  expect(screen.getByLabelText("From date").getAttribute("aria-invalid")).toBe(
    "true",
  );
  const filterSummary = screen.getByText("Filters (1)", {
    selector: "summary",
  });
  expect(filterSummary.closest("details")?.open).toBe(true);
  expect(api.search).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("To date"), {
    target: { value: "2026-10-20" },
  });
  fireEvent.click(screen.getByLabelText("Include archive"));
  await waitFor(() =>
    expect(api.search).toHaveBeenCalledWith(
      "coffee",
      expect.objectContaining({
        from: "2026-10-10",
        to: "2026-10-20",
        include_archived: true,
      }),
      expect.any(AbortSignal),
    ),
  );
  expect(window.location.search).toBe(
    "?q=coffee&from=2026-10-10&to=2026-10-20&archived=1",
  );
  expect(filterSummary.textContent).toBe("Filters (2)");
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(window.location.search).toBe("?q=coffee");
  expect(document.activeElement).toBe(filterSummary);
});

it("search explains an over-long query instead of sending it", async () => {
  window.history.replaceState(null, "", "/search");
  wrap(<Search />);
  fireEvent.change(screen.getByLabelText("Search notes"), {
    target: { value: "a".repeat(501) },
  });
  expect(
    await screen.findByText(
      "Searches can be up to 500 characters. This one has 501.",
    ),
  ).toBeTruthy();
  fireEvent.submit(screen.getByRole("search"));
  expect(window.location.search).toBe("");
});

it("keeps questions as search and omits library actions from the palette", async () => {
  client.setQueryData(["manifest"], {
    ui: 1,
    plugins_rev: 1,
    plugins: [
      {
        id: "ask",
        name: "Ask your notes",
        state: "enabled",
        contributes: {
          commands: [
            { id: "ask", title: "Ask your notes", where: ["palette"] },
          ],
        },
      },
      {
        id: "library-stats",
        name: "Library stats",
        state: "enabled",
        contributes: {
          commands: [
            { id: "summary", title: "Library stats", where: ["palette"] },
          ],
        },
      },
    ],
  });
  wrap(<Palette onClose={() => {}} />);
  const input = screen.getByRole("combobox", { name: "Search and commands" });
  expect(screen.queryByRole("option", { name: /Ask your notes/ })).toBeNull();
  expect(screen.queryByRole("option", { name: /Library stats/ })).toBeNull();
  fireEvent.change(input, { target: { value: "What did I decide?" } });
  const result = await screen.findByRole("option", { selected: true });
  expect(result.textContent).toMatch(/^Search for/);
  expect(screen.queryByRole("option", { name: /Ask your notes/ })).toBeNull();
});

it("Escape that cancels an input method's composition leaves the palette open", () => {
  const close = vi.fn();
  wrap(<Palette onClose={close} />);
  const input = screen.getByRole("combobox");
  fireEvent.keyDown(input, { key: "Escape", isComposing: true });
  fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
});

it("puts the label typed in full first, then prefixes, then the most used", async () => {
  vi.mocked(api.labels).mockResolvedValue({
    labels: [
      ["artwork", 1],
      ["home/workshop", 1],
      ["homework", 2],
      ["network", 9],
      ["teamwork", 3],
      ["work", 1],
    ].map(([path, count]) => ({ key: path, path, count })),
    total: 6,
  } as Awaited<ReturnType<typeof api.labels>>);
  wrap(<Palette onClose={() => {}} />);
  await screen.findByRole("option", { name: /^#artwork/ });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "work" } });
  expect(
    screen
      .getAllByRole("option", { name: /^#/ })
      .map((row) => row.firstChild?.nextSibling?.textContent),
  ).toEqual(["work", "home/workshop", "network", "teamwork"]);
});

it("finds an action typed without its accents", async () => {
  await setLanguage("fr");
  try {
    wrap(<Palette onClose={() => {}} />);
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "reglages" },
    });
    expect(
      await screen.findByRole("option", { name: /^Réglages/ }),
    ).toBeTruthy();
  } finally {
    await act(() => setLanguage("en"));
  }
});

it("New note in the palette leaves the reader in the composer", async () => {
  const opener = document.body.appendChild(document.createElement("button"));
  const composer = document.body.appendChild(
    document.createElement("textarea"),
  );
  composer.id = "composer";
  const entries = window.history.length;
  const view = wrap(
    <Palette restoreFocus={opener} onClose={() => view.unmount()} />,
  );
  fireEvent.click(screen.getByRole("option", { name: /^New note/ }));
  await waitFor(() => expect(document.activeElement).toBe(composer));
  expect(window.history.length).toBe(entries);
  opener.remove();
  composer.remove();
});

const hit = (title: string) =>
  ({
    id: title,
    title,
    body: title,
    html: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    version: 1,
    labels: [],
    suggestions: [],
    annotations: [],
  }) as never;
/** Answers "pa" at once and holds every other search until `answer` is called. */
function holdSearches() {
  let answer!: (title: string) => void;
  vi.mocked(api.search).mockImplementation((query) =>
    query === "pa"
      ? Promise.resolve({
          hits: [hit("Pasta")],
          next_cursor: null,
          semantic: "off",
        })
      : new Promise((resolve) => {
          answer = (title) =>
            resolve({ hits: [hit(title)], next_cursor: null, semantic: "off" });
        }),
  );
  return (title: string) => act(async () => answer(title));
}

it("the palette keeps the notes it found until the next search answers", async () => {
  const answer = holdSearches();
  wrap(<Palette onClose={() => {}} />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "pa" } });
  await screen.findByRole("option", { name: /^Pasta/ });
  const group = screen.getByRole("group", { name: "Notes" });
  fireEvent.change(input, { target: { value: "pas" } });
  expect(screen.getByRole("option", { name: /^Pasta/ })).toBeTruthy();
  expect(group.getAttribute("aria-busy")).toBe("true");
  await waitFor(() => expect(api.search).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("option", { name: /^Pasta/ })).toBeTruthy();
  expect(screen.queryByText("Searching your notes…")).toBeNull();
  await answer("Passport");
  expect(await screen.findByRole("option", { name: /^Passport/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /^Pasta/ })).toBeNull();
  expect(group.getAttribute("aria-busy")).toBe("false");
});

it("the search page keeps its results until the next search answers", async () => {
  const answer = holdSearches();
  window.history.replaceState(null, "", "/search?q=pa");
  const { container } = wrap(<Search />);
  await screen.findByRole("link", { name: "Pasta" });
  const results = container.querySelector(".search-results")!;
  const count = await screen.findByText("1 note found");
  fireEvent.change(screen.getByLabelText("Search notes"), {
    target: { value: "pas" },
  });
  await waitFor(() => expect(api.search).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("link", { name: "Pasta" })).toBeTruthy();
  expect(results.getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByText("Searching your notes…")).toBeNull();
  expect(count.isConnected).toBe(true);
  await answer("Passport");
  await screen.findByRole("link", { name: "Passport" });
  expect(screen.queryByRole("link", { name: "Pasta" })).toBeNull();
  // The same count is a new message, so it is announced again.
  expect(count.isConnected).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  await waitFor(() =>
    expect(screen.queryByRole("link", { name: "Passport" })).toBeNull(),
  );
});

it("a first search does not count notes before it has answered", async () => {
  const answer = holdSearches();
  window.history.replaceState(null, "", "/search?q=pas");
  wrap(<Search />);
  await waitFor(() => expect(api.search).toHaveBeenCalled());
  expect(screen.queryByText(/notes? found/)).toBeNull();
  await answer("Passport");
  expect(await screen.findByText("1 note found")).toBeTruthy();
});

it("offline, a new search says so instead of showing the last results", async () => {
  holdSearches();
  window.history.replaceState(null, "", "/search?q=pa");
  const page = wrap(<Search />);
  await screen.findByRole("link", { name: "Pasta" });
  onlineManager.setOnline(false);
  fireEvent.change(screen.getByLabelText("Search notes"), {
    target: { value: "pas" },
  });
  await screen.findByText("Connect to your server to continue.");
  expect(screen.queryByRole("link", { name: "Pasta" })).toBeNull();
  expect(screen.queryByText(/notes? found/)).toBeNull();
  page.unmount();

  onlineManager.setOnline(true);
  wrap(<Palette onClose={() => {}} />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "pa" } });
  await screen.findByRole("option", { name: /^Pasta/ });
  onlineManager.setOnline(false);
  fireEvent.change(input, { target: { value: "past" } });
  await waitFor(() =>
    expect(screen.queryByRole("option", { name: /^Pasta/ })).toBeNull(),
  );
});
