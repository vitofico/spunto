import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, it, expect, vi } from "vitest";
import Search from "../src/pages/Search";
import type { Note } from "../src/lib/types";
const results = vi.hoisted(() => ({ hybrid: false }));
const note = (id: string) =>
  ({
    id,
    title: `word ${id}`,
    body: `word ${id}`,
    html: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    version: 1,
    labels: [],
    suggestions: [],
    annotations: [],
  }) as unknown as Note;
vi.mock("../src/lib/query", async (original) => ({
  ...(await original<typeof import("../src/lib/query")>()),
  useManifest: () => ({
    data: {
      plugins: [
        {
          id: "meaning",
          state: "enabled",
          contributes: { search_source: { route: "search" } },
        },
      ],
    },
  }),
  useWorkspaceRole: () => "owner",
  useSearch: (_q: string, filters: { mode: string }) => ({
    isPending: false,
    error: null,
    hasNextPage: false,
    data:
      filters.mode === "keyword"
        ? { pages: [{ hits: [note("first")], semantic: "off" }] }
        : results.hybrid
          ? {
              pages: [
                { hits: [note("second"), note("first")], semantic: "on" },
              ],
            }
          : undefined,
  }),
}));
afterEach(() => {
  cleanup();
  results.hybrid = false;
  window.history.replaceState(null, "", "/");
});
it("holds the focused keyword result until semantic updates are explicitly accepted", async () => {
  window.history.replaceState(null, "", "/search?q=word");
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <Search />
    </QueryClientProvider>,
  );
  const first = await screen.findByRole("link", { name: "word first" });
  fireEvent.focusIn(first);
  first.focus();
  results.hybrid = true;
  view.rerender(
    <QueryClientProvider client={client}>
      <Search />
    </QueryClientProvider>,
  );
  expect(screen.queryByRole("link", { name: "word second" })).toBeNull();
  expect(document.activeElement).toBe(first);
  fireEvent.click(screen.getByRole("button", { name: /Show updated results/ }));
  await screen.findByRole("link", { name: "word second" });
  client.clear();
});

it("uses inclusive UTC calendar ranges without dropping the search", async () => {
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.parse("2026-03-02T00:01:00Z"));
  const client = new QueryClient();
  try {
    window.history.replaceState(null, "", "/search?q=word&archived=1");
    render(
      <QueryClientProvider client={client}>
        <Search />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText(/^Filters/));
    for (const [name, start, end] of [
      ["Yesterday", "2026-03-01", "2026-03-01"],
      ["Today", "2026-03-02", "2026-03-02"],
      ["Last 7 days", "2026-02-24", "2026-03-02"],
      ["Last 30 days", "2026-02-01", "2026-03-02"],
      ["This month", "2026-03-01", "2026-03-02"],
    ] as const) {
      const shortcut = screen.getByRole("button", { name });
      fireEvent.click(shortcut);
      await waitFor(() =>
        expect(shortcut.getAttribute("aria-pressed")).toBe("true"),
      );
      expect(
        Object.fromEntries(new URLSearchParams(location.search)),
      ).toMatchObject({ from: start, to: end, q: "word", archived: "1" });
    }
  } finally {
    clock.mockRestore();
    client.clear();
  }
});
