import {
  act,
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import Collections from "../src/pages/Collections";
import AskConversation from "../src/features/AskConversation";

vi.mock("../src/lib/query", async (original) => ({
  ...(await original<typeof import("../src/lib/query")>()),
  useOwner: () => "test-owner",
  useWorkspaceRole: () => "owner",
  useManifest: () => ({ data: { plugins: [] } }),
}));

function show(element: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
  return client;
}
const plans = {
  id: "one",
  title: "Plans",
  intro: "",
  goal: "",
  sources: [],
  private: true,
};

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

it("keeps typed edits while the connection or a refresh fails", async () => {
  const request = vi
    .spyOn(api, "request")
    .mockResolvedValue({ ...plans, draft: true });
  const client = show(<Collections collection="one" />);
  const name =
    await screen.findByLabelText<HTMLInputElement>("Collection name");
  const save = screen.getByRole<HTMLButtonElement>("button", {
    name: "Save collection",
  });
  fireEvent.change(name, { target: { value: "Better plans" } });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => void window.dispatchEvent(new Event("offline")));
  expect(screen.getByText(/Connect to the server/)).toBeTruthy();
  expect(save.disabled).toBe(true);
  online.mockReturnValue(true);
  request.mockRejectedValueOnce(new ApiError(503, "request_failed"));
  act(() => void window.dispatchEvent(new Event("online")));
  await act(() =>
    client.refetchQueries(
      { queryKey: ["collection"] },
      { cancelRefetch: false },
    ),
  );
  await screen.findByRole("alert");
  expect(name.isConnected).toBe(true);
  expect(name.value).toBe("Better plans");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(save.disabled).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(name.value).toBe("Better plans");
});

it("loads a collection again where it failed and names the page after it", async () => {
  vi.spyOn(api, "request")
    .mockRejectedValueOnce(new ApiError(503, "request_failed"))
    .mockResolvedValue(plans);
  show(<Collections collection="one" />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Plans" });
  expect(document.title).toBe("Plans · Spunto");
  cleanup();
  vi.mocked(api.request).mockResolvedValue({
    collections: [],
    next_cursor: null,
  });
  show(<Collections />);
  expect(document.title).toBe("Collections · Spunto");
});

it("asks before leaving a collection with unsaved edits", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return !event.defaultPrevented;
  };
  history.replaceState(null, "", "/collections/new");
  show(<Collections collection="new" />);
  expect(leave()).toBe(true);
  fireEvent.change(screen.getByLabelText("Collection name"), {
    target: { value: "Project" },
  });
  expect(leave()).toBe(false);
  // Opening the list in a new tab leaves the edits here, so nothing is asked.
  const back = screen.getByRole("link", { name: "Collections" });
  expect(fireEvent.click(back, { metaKey: true })).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(back);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(location.pathname).toBe("/collections/new");
  fireEvent.click(screen.getByRole("link", { name: "Collections" }));
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
  await waitFor(() => expect(location.pathname).toBe("/collections"));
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
