import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../src/lib/api";
import LibraryDialog from "../src/features/LibraryDialog";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("loads library stats only on request and renders them through the existing result sheet", async () => {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  client.setQueryData(["manifest"], {
    ui: 1,
    plugins_rev: 1,
    plugins: [
      {
        id: "library-stats",
        name: "Library stats",
        version: "1.0.0",
        category: "organize",
        kind: "server",
        permissions: ["notes.read"],
        state: "enabled",
        switch: "on",
        position: 0,
        contributes: {
          commands: [
            {
              id: "summary",
              title: "Library stats",
              where: ["palette"],
              online: true,
            },
          ],
        },
      },
    ],
  });
  const command = vi.spyOn(api, "command").mockResolvedValue({
    ui: 1,
    items: [
      { type: "text", text: "Saved notes: 8 · Active: 7 · Archived: 1" },
      { type: "text", text: "Created in the last 30 days: 5" },
      { type: "text", text: "Active notes without labels: 5" },
      { type: "text", text: "Active pinned notes: 1" },
      { type: "text", text: "Open tasks in active notes: 3" },
    ],
  });
  const create = vi.spyOn(api, "createNote");
  const note = vi.spyOn(api, "note");
  expect(command).not.toHaveBeenCalled();
  render(
    <QueryClientProvider client={client}>
      <LibraryDialog
        owner="test-owner"
        onClose={() => {}}
        restoreFocus={{ current: null }}
      />
    </QueryClientProvider>,
  );
  expect(
    await screen.findByText("Saved notes: 8 · Active: 7 · Archived: 1"),
  ).toBeTruthy();
  expect(screen.getByText("Created in the last 30 days: 5")).toBeTruthy();
  expect(screen.getByText("Active notes without labels: 5")).toBeTruthy();
  expect(screen.getByText("Open tasks in active notes: 3")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy text" })).toBeTruthy();
  await waitFor(() =>
    expect(command).toHaveBeenCalledExactlyOnceWith(
      "library-stats",
      "summary",
      {},
    ),
  );
  expect(create).not.toHaveBeenCalled();
  expect(note).not.toHaveBeenCalled();
  client.clear();
});

it("links only the recognized active counts in a server summary", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["manifest"], { plugins: [] });
  vi.spyOn(api, "command").mockResolvedValue({
    ui: 1,
    items: ["Saved", "Recent", "Without labels", "Pinned", "Tasks"].map(
      (text) => ({ type: "text", text }),
    ),
    destinations: {
      0: "active-pinned",
      2: "active-unlabeled",
      3: "active-pinned",
      4: "other",
    },
  });
  const openView = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <LibraryDialog
        owner="test-owner"
        openView={openView}
        onClose={() => {}}
        restoreFocus={{ current: null }}
      />
    </QueryClientProvider>,
  );
  (await screen.findByRole("button", { name: "Without labels" })).click();
  screen.getByRole("button", { name: "Pinned" }).click();
  expect(openView.mock.calls).toEqual([
    ["active-unlabeled"],
    ["active-pinned"],
  ]);
  expect(screen.queryByRole("button", { name: /^Saved$|^Tasks$/ })).toBeNull();
  client.clear();
});
