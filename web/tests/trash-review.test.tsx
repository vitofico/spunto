import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import Timeline from "../src/pages/Timeline";
import { ToastProvider } from "../src/components/core/Toast";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import type { Note } from "../src/lib/types";
const trash = vi.hoisted(() => ({
  id: "one",
  title: "Trash note",
  body: "discarded",
  labels: [],
  html: null,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  version: 1,
  trashed: true,
}));
vi.mock("../src/lib/query", async (original) => ({
  ...(await original<typeof import("../src/lib/query")>()),
  useNotes: () => ({
    data: { pages: [{ notes: [trash as unknown as Note] }] },
    hasNextPage: false,
    isPending: false,
    isError: false,
  }),
  useWorkspaceRole: () => "owner",
}));
beforeEach(() => {
  vi.spyOn(api, "manifest").mockResolvedValue({ plugins: [] } as never);
  vi.spyOn(api, "labels").mockResolvedValue({ labels: [], total: 0 });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("uses one trash preview revision and requires another review after a stale refusal", async () => {
  const preview = vi
    .spyOn(api, "trashPreview")
    .mockResolvedValue({ count: 1, revision: "review-one" });
  const remove = vi
    .spyOn(api, "emptyTrash")
    .mockRejectedValue(new ApiError(409, "trash_changed"));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <Timeline view="trash" />
      </ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Empty trash" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith("review-one"));
  await screen.findByText(/Trash changed/);
  preview.mockResolvedValue({ count: 2, revision: "review-two" });
  fireEvent.click(screen.getByRole("button", { name: "Empty trash" }));
  await screen.findByRole("dialog");
  expect(remove).toHaveBeenCalledTimes(1);
  expect(dialog).not.toBe(document.querySelector("dialog"));
});
it("empties the trash from above the list and says how many notes went", async () => {
  vi.spyOn(api, "trashPreview").mockResolvedValue({
    count: 3,
    revision: "review-one",
  });
  let finish!: (value: { deleted: number }) => void;
  vi.spyOn(api, "emptyTrash").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <Timeline view="trash" />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const button = await screen.findByRole("button", { name: "Empty trash" });
  expect(
    button.compareDocumentPosition(document.querySelector("article.entry")!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(button);
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
  await waitFor(() => expect(button.textContent).toBe("Deleting notes…"));
  expect(button.hasAttribute("disabled")).toBe(true);
  finish({ deleted: 3 });
  expect(await screen.findByText("Deleted 3 notes forever")).toBeTruthy();
  await waitFor(() => expect(button.textContent).toBe("Empty trash"));
});
