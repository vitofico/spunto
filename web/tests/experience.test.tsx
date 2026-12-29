import { expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { messagesForSource } from "../scripts/route-english";
import {
  mountedPages,
  TimelinePages,
} from "../src/components/core/TimelinePages";
import { ToastProvider } from "../src/components/core/Toast";
import type { Note } from "../src/lib/types";
import { sourceLocation } from "../src/features/About";

const note = {
  id: "note",
  title: "A thought",
  body: "A thought",
  html: "<p>A thought</p>",
  labels: [],
  suggestions: [],
  annotations: [],
  created_at: "2026-10-14T08:30:00Z",
  updated_at: "2026-10-14T08:30:00Z",
};
it("keeps the active page and the keyboard user's page within five mounted pages", () => {
  for (let n = 0; n < 40; n++)
    for (const focus of [0, 20, 39]) {
      const visible = mountedPages(40, n, focus);
      expect(visible.size).toBe(5);
      expect(visible.has(n)).toBe(true);
      expect(visible.has(focus)).toBe(true);
    }
  expect([...mountedPages(1, 0)]).toEqual([0]);
});

it("keeps literal, variable and prefixed fallback keys with their route", () => {
  expect(
    messagesForSource(
      {
        "guide.title": "A",
        "menu.next": "B",
        "menu.back": "C",
        "menu.close": "D",
        "other.key": "E",
      },
      't("guide.title"); const key = "menu.back"; t(`menu.${action}`)',
    ),
  ).toEqual({
    "guide.title": "A",
    "menu.next": "B",
    "menu.back": "C",
    "menu.close": "D",
  });
});

it("pins the source link to a full revision and respects a build's source location", () => {
  const revision = "0123abcd".repeat(5);
  expect(sourceLocation(revision)).toBe(
    "https://github.com/vitofico/spunto/tree/" + revision,
  );
  expect(sourceLocation("dev")).toBe("https://github.com/vitofico/spunto");
  expect(sourceLocation(revision, "https://example.org/fork/{revision}")).toBe(
    "https://example.org/fork/" + revision,
  );
  expect(sourceLocation(revision, "invalid url")).toBeUndefined();
});

it("asks once for a page that fails, then only when the reader does", async () => {
  // Like the browser, report a sentinel that is already on screen at once.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private seen: (entries: object[]) => void) {}
      observe() {
        this.seen([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  const more = vi.fn().mockRejectedValue(new Error("Refused"));
  const client = new QueryClient();
  function List() {
    const query = useInfiniteQuery({
      queryKey: ["list"],
      initialPageParam: 0,
      queryFn: ({ pageParam }) => (pageParam ? more() : [note]),
      getNextPageParam: () => 1,
      retry: false,
    });
    return query.data ? (
      <TimelinePages
        notes={query.data.pages.flat() as Note[]}
        hasNext
        loading={query.isFetchingNextPage}
        failed={query.isFetchNextPageError}
        fetchNext={query.fetchNextPage}
      />
    ) : null;
  }
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <List />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const button = await screen.findByRole("button", { name: /^Load more/ });
  await waitFor(() => expect(more).toHaveBeenCalledOnce());
  await act(() => new Promise((settle) => setTimeout(settle, 50)));
  expect(more).toHaveBeenCalledOnce();
  fireEvent.click(button);
  await waitFor(() => expect(more).toHaveBeenCalledTimes(2));
  await act(() => new Promise((settle) => setTimeout(settle, 50)));
  expect(more).toHaveBeenCalledTimes(2);
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
