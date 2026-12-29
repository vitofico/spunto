import {
  afterEach,
  beforeEach,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import App from "../src/App";
import { ToastProvider } from "../src/components/core/Toast";
import { ApiError } from "../src/lib/errors";
import { markGuideCompleted } from "../src/lib/guide";
import { api, queryClient } from "../src/lib";

// The chunks of an old tab after an update, or of a page that went offline.
for (const chunk of [
  "../src/features/Collaboration",
  "../src/components/core/Palette",
  "../src/components/core/KeyboardShortcuts",
])
  vi.doMock(chunk, () => {
    throw new Error("Chunk is gone");
  });

const note = {
  id: "first",
  title: "First note",
  body: "First note",
  html: "<p>First note</p>",
  labels: [],
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  version: 1,
  suggestions: [],
  annotations: [],
  source: { kind: "web", ref: null, url: null },
};
const start = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </QueryClientProvider>,
  );
const composer = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", { name: "New note" });
let changes: MockInstance<typeof api.changes>;
const meta = { setup_pending: false, unencrypted: false, plugins_rev: 0 };
beforeEach(() => {
  markGuideCompleted();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("scrollTo", () => {});
  const answers: Record<string, unknown> = {
    "/api/v1/auth/session": {
      owner_id: "alice",
      user_id: "alice",
      credential_id: "browser",
      workspace_id: "team",
      workspace_role: "owner",
    },
    "/api/v1/plugins/manifest": { ui: 1, plugins_rev: 0, plugins: [] },
    "/api/v1/notes": { notes: [note], next_cursor: null },
    "/api/v1/labels": { labels: [], total: 0 },
    "/api/v1/settings": { theme: "carta" },
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    const answer = answers[new URL(url, "http://localhost").pathname];
    return answer
      ? Response.json(answer)
      : Response.json({ code: "not_found" }, { status: 404 });
  });
  vi.spyOn(api, "meta").mockResolvedValue(meta as never);
  changes = vi
    .spyOn(api, "changes")
    .mockImplementation(() => new Promise(() => {}));
  start();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the notes when a part of the navigation fails to load", async () => {
  expect(await screen.findByText("Something didn’t load.")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "New note" })).toBeTruthy();
});

it.each([
  ["k", { ctrlKey: true }],
  ["?", {}],
])(
  "offers a way out of an overlay that failed to load (%s)",
  async (key, modifiers) => {
    await screen.findByRole("textbox", { name: "New note" });
    fireEvent.keyDown(document.body, { key, ...modifiers });
    const dialog = await screen.findByRole("dialog", {
      name: "Something didn’t load.",
    });
    expect(document.getElementById("main")!.hasAttribute("inert")).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.getElementById("main")!.hasAttribute("inert")).toBe(false);
  },
);

it("stops saying offline once the change feed works, even if a refresh had failed", async () => {
  await screen.findByRole("textbox", { name: "New note" });
  vi.mocked(api.meta).mockRejectedValue(new ApiError(503, "unavailable"));
  await act(() => queryClient.refetchQueries({ queryKey: ["meta"] }));
  expect(queryClient.getQueryState(["meta"])?.status).toBe("error");
  changes.mockRejectedValueOnce(new ApiError(0, "unreachable"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const banner = () => screen.queryByText(/^Can’t reach the server/);
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  expect(banner()).toBeTruthy();
  changes.mockResolvedValueOnce({
    cursor: "epoch.1",
    plugins_rev: 0,
    changed: false,
  });
  await act(() => vi.advanceTimersByTimeAsync(5000));
  vi.useRealTimers();
  await waitFor(() => expect(banner()).toBeNull());
});

it("names every link of the collapsed navigation and stays collapsed next time", async () => {
  await composer();
  fireEvent.keyDown(document.body, { key: "[" });
  expect(document.querySelector(".app.collapsed")).toBeTruthy();
  const links = [...document.querySelectorAll(".rail nav a, .rail nav button")];
  expect(links.length).toBeGreaterThan(5);
  // The visible text is hidden here, so the name and the tooltip carry it.
  for (const link of links) {
    expect(link.getAttribute("aria-label")).toBeTruthy();
    expect(link.getAttribute("title")).toBeTruthy();
    expect(link.querySelector("svg")).toBeTruthy();
  }
  cleanup();
  start();
  await composer();
  expect(document.querySelector(".app.collapsed")).toBeTruthy();
});

it("forgets a g that no second key followed", async () => {
  const field = await composer();
  vi.useFakeTimers({ toFake: ["Date"] });
  fireEvent.keyDown(document.body, { key: "g" });
  vi.advanceTimersByTime(2000);
  fireEvent.keyDown(document.body, { key: "n" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  field.blur();
  fireEvent.keyDown(document.body, { key: "g" });
  vi.advanceTimersByTime(500);
  fireEvent.keyDown(document.body, { key: "t" });
  expect(location.pathname).toBe("/trash");
  act(() => history.replaceState(null, "", "/"));
});

it("undoes the last action on a note with z", async () => {
  const flags = vi.spyOn(api, "flags").mockResolvedValue(undefined as never);
  const entry = await waitFor(() => {
    const card = document.querySelector<HTMLElement>("article.entry");
    if (!card) throw new Error("No note yet");
    return card;
  });
  fireEvent.keyDown(document.body, { key: "z" });
  fireEvent.keyDown(entry, { key: "y" });
  await screen.findByRole("button", { name: "Undo" });
  expect(flags.mock.calls).toEqual([["first", { archived: true }]]);
  fireEvent.keyDown(document.body, { key: "z" });
  expect(flags).toHaveBeenLastCalledWith("first", { archived: false });
  fireEvent.keyDown(document.body, { key: "z" });
  expect(flags).toHaveBeenCalledTimes(2);
});

it("leaves the focus where it went while a capture was being saved", async () => {
  let saved!: () => void;
  vi.spyOn(api, "createNote").mockReturnValue(
    new Promise((resolve) => {
      saved = () => resolve({ ...note, id: "second" } as never);
    }),
  );
  const field = await composer();
  fireEvent.change(field, { target: { value: "A thought" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(document.activeElement).toBe(field));
  const elsewhere = screen.getByRole("link", { name: "All notes" });
  elsewhere.focus();
  await act(async () => saved());
  await waitFor(() => expect(localStorage.length).toBeGreaterThan(0));
  await act(() => new Promise((settle) => setTimeout(settle, 20)));
  expect(document.activeElement).toBe(elsewhere);
});

it("speaks up when starting takes long and then offers another try", async () => {
  await composer();
  cleanup();
  queryClient.clear();
  vi.mocked(api.meta).mockReturnValue(new Promise(() => {}));
  vi.useFakeTimers();
  start();
  expect(screen.queryByText("Connecting…")).toBeNull();
  act(() => vi.advanceTimersByTime(3000));
  expect(screen.getByText("Connecting…")).toBeTruthy();
  act(() => vi.advanceTimersByTime(12000));
  expect(screen.getByRole("alert").textContent).toBe("Can’t reach the server.");
  expect(
    screen.getByRole("button", { name: "Try again" }).hasAttribute("disabled"),
  ).toBe(false);
});
