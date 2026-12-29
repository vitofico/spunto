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
    "/api/v1/notes": { notes: [], next_cursor: null },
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
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </QueryClientProvider>,
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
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
