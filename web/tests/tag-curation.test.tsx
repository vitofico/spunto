import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ToastProvider } from "../src/components/core/Toast";
import LabelDialog from "../src/features/LabelDialog";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import type { Suggestion } from "../src/lib/types";
import {
  SuggestionPreview,
  suggestionTitle,
} from "../src/features/SuggestionPreview";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("previews removal and counts its current impact with a null destination", async () => {
  const request = vi.spyOn(api, "request").mockResolvedValue({ notes: 2 });
  const suggestion: Suggestion = {
    id: "remove-old",
    plugin: "label-gardener",
    action: "label_change",
    note_id: null,
    note_version: null,
    confidence: null,
    reason: "Unused duplicate tag",
    status: "pending",
    created_at: "2026-10-15T00:00:00Z",
    decided_at: null,
    change_seq: 1,
    payload: { old: "old", new: null },
  };
  expect(suggestionTitle(suggestion)).toBe("Remove #old");
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <SuggestionPreview suggestion={suggestion} />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/2 notes will change/)).toBeTruthy();
  expect(screen.getByText(suggestion.reason)).toBeTruthy();
  expect(
    screen.getByText(/from affected notes, including nested labels/),
  ).toBeTruthy();
  expect(screen.queryByText(/#null/)).toBeNull();
  expect(request).toHaveBeenCalledWith("/api/v1/labels/impact", {
    method: "POST",
    body: { old: "old", new: null },
  });
  client.clear();
});

function renaming() {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.spyOn(api, "labels").mockResolvedValue({ labels: [], total: 0 } as never);
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const location = memoryLocation({ path: "/l/old" });
  render(
    <QueryClientProvider client={client}>
      <Router hook={location.hook}>
        <ToastProvider>
          <LabelDialog
            label="old"
            merge={false}
            onClose={() => {}}
            onRename={() => {}}
          />
        </ToastProvider>
      </Router>
    </QueryClientProvider>,
  );
  return {
    type: (value: string) =>
      fireEvent.change(screen.getByLabelText("New name"), {
        target: { value },
      }),
    submit: () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Rename" }),
  };
}

it("offers a retry when the affected notes can't be counted, and no rename without any", async () => {
  vi.spyOn(api, "request")
    .mockRejectedValueOnce(new Error("Counting failed"))
    .mockResolvedValueOnce({ notes: 0 })
    .mockResolvedValueOnce({ notes: 2 });
  const { type, submit } = renaming();
  type("fresh");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Counting failed",
  );
  expect(submit().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("No notes use #old yet.");
  expect(submit().disabled).toBe(true);
  type("other");
  await screen.findByText("Renames #old in 2 notes.");
  expect(submit().disabled).toBe(false);
});

it("counts the affected notes once typing pauses, with the final name", async () => {
  const request = vi.spyOn(api, "request").mockResolvedValue({ notes: 2 });
  const { type, submit } = renaming();
  vi.useFakeTimers();
  try {
    for (let length = 1; length <= 10; length++) {
      type("freshlabel".slice(0, length));
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(submit().disabled).toBe(true);
    }
    expect(request).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(250));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(submit().disabled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
  expect(request).toHaveBeenCalledExactlyOnceWith("/api/v1/labels/impact", {
    method: "POST",
    body: { old: "old", new: "freshlabel" },
    signal: expect.any(AbortSignal),
  });
});

it("clears a failed rename once another name is typed, and reports a failed undo", async () => {
  vi.spyOn(api, "request").mockResolvedValue({ notes: 2 });
  vi.spyOn(api, "renameLabel")
    .mockRejectedValueOnce(new Error("Rename failed"))
    .mockResolvedValueOnce({ rewritten: 2 } as never)
    .mockRejectedValueOnce(
      new ApiError(409, "conflict", undefined, "Too late"),
    );
  const { type, submit } = renaming();
  type("fresh");
  await waitFor(() => expect(submit().disabled).toBe(false));
  fireEvent.click(submit());
  expect((await screen.findByRole("alert")).textContent).toBe("Rename failed");
  type("other");
  await screen.findByText("Renames #old in 2 notes.");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(submit());
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(await screen.findByText("Too late")).toBeTruthy();
});
