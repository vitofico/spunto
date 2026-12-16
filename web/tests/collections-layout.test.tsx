import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import Collections from "../src/pages/Collections";
import AskConversation from "../src/features/AskConversation";

vi.mock("../src/lib/query", async (original) => ({
  ...(await original<typeof import("../src/lib/query")>()),
  useOwner: () => "test-owner",
  useWorkspaceRole: () => "owner",
  useManifest: () => ({ data: { plugins: [] } }),
  useBrowserOnline: () => true,
}));

function show(element: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

it("shows unsaved changes only after entering content, including a preselected source", async () => {
  const note = vi
    .spyOn(api, "note")
    .mockResolvedValue({ id: "seed", title: "Source", version: 1 } as never);
  show(<Collections collection="new" />);
  const name = screen.getByLabelText("Collection name");
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  fireEvent.change(name, { target: { value: "Project" } });
  expect(screen.getByText("Unsaved changes")).toBeTruthy();
  fireEvent.change(name, { target: { value: "" } });
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  cleanup();
  history.replaceState(null, "", "/collections/new?note=seed");
  show(<Collections collection="new" />);
  await screen.findByText("Unsaved changes");
  expect(note).toHaveBeenCalledWith("seed");
});

it("keeps a saved draft ready to finalize without reporting false edits", async () => {
  vi.spyOn(api, "request").mockResolvedValue({
    id: "one",
    draft: true,
    title: "Plans",
    sources: [],
    goal: "",
    private: true,
  });
  show(<Collections collection="one" />);
  const save = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Save collection",
  });
  expect(save.disabled).toBe(false);
  expect(screen.queryByText("Unsaved changes")).toBeNull();
});

it("distinguishes an empty collection library from an unsuccessful search", async () => {
  vi.spyOn(api, "request").mockResolvedValue({
    collections: [],
    next_cursor: null,
  });
  show(<Collections />);
  await screen.findByText("No collections yet.");
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Rome" },
  });
  await screen.findByText("No matching collections · Rome");
});

it("keeps the optional Ask usage estimate in the scrolling transcript between header and composer", async () => {
  vi.spyOn(api, "request").mockResolvedValue({
    estimated: true,
    eligible_notes: 3,
    estimated_calls: 1,
    unlimited: true,
    remaining: null,
    resets_at: null,
  });
  vi.spyOn(api, "catalog").mockResolvedValue({ plugins: [], plugins_rev: 1 });
  show(<AskConversation page value={undefined} />);
  const estimate = await screen.findByText(/eligible notes/);
  const title = screen.getByRole("heading", { level: 1 });
  expect(estimate.parentElement?.contains(title)).toBe(true);
  expect(estimate.parentElement?.contains(screen.getByRole("textbox"))).toBe(
    false,
  );
});
