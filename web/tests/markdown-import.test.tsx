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
import { MarkdownImport } from "../src/features/MarkdownImport";
import { api } from "../src/lib/api";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
/** Serves the import state, and the given response for an upload. */
function serve(
  state: () => string | null,
  body: unknown = {},
  init: ResponseInit = {},
) {
  const uploads = vi.fn();
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (url.endsWith("/job")) return Response.json({ state: state() });
    uploads(url, options);
    return Response.json(body, init);
  });
  return uploads;
}
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MarkdownImport />
    </QueryClientProvider>,
  );
}
it("requires an uploaded preview before queueing and follows the import to its report", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let state: string | null = null;
  const uploads = serve(() => state, {
    archive_id: "synthetic-preview",
    report: {
      notes: 2,
      attachments: 1,
      attachment_bytes: 24,
      missing_links: 1,
    },
  });
  const route = vi
    .spyOn(api, "pluginRoute")
    .mockImplementation(async (_plugin, path) => {
      if (path === "import") state = "queued";
      return [
        { type: "text", text: "Created 2 notes; skipped 0 owner edits." },
      ];
    });
  const view = mount();
  expect(
    screen.queryByRole("button", { name: "Import these notes" }),
  ).toBeNull();
  fireEvent.change(screen.getByLabelText("Choose a Markdown ZIP"), {
    target: {
      files: [
        new File(["synthetic zip"], "vault.zip", { type: "application/zip" }),
      ],
    },
  });
  const submit = await screen.findByRole("button", {
    name: "Import these notes",
  });
  expect(screen.getByText("2 notes and 1 attachment (24 bytes).")).toBeTruthy();
  expect(screen.getByText(/^1 local link could not be found\./)).toBeTruthy();
  expect(uploads.mock.calls[0][0]).toBe(
    "/api/v1/plugins/markdown-import/upload",
  );
  expect(uploads.mock.calls[0][1].body).toBeInstanceOf(FormData);
  expect(route).not.toHaveBeenCalled();
  fireEvent.click(submit);
  await screen.findByText(/^Importing your notes/);
  expect(route).toHaveBeenCalledWith("markdown-import", "import", "POST", {
    archive_id: "synthetic-preview",
  });
  expect((submit as HTMLButtonElement).disabled).toBe(true);
  state = "running";
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText(/^Importing your notes/)).toBeTruthy();
  expect(route).toHaveBeenCalledTimes(1);
  state = "done";
  await act(() => vi.advanceTimersByTimeAsync(3000));
  await screen.findByText("Created 2 notes; skipped 0 owner edits.");
  expect(screen.queryByText(/^Importing your notes/)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(9000));
  expect(route).toHaveBeenCalledTimes(2);
  // Opening the page again shows the same result without a new upload.
  view.unmount();
  mount();
  await screen.findByText("Last import");
  expect(
    screen.getByText("Created 2 notes; skipped 0 owner edits."),
  ).toBeTruthy();
});
it("says when an import gave up, and nothing before the first one", async () => {
  const route = vi.spyOn(api, "pluginRoute");
  serve(() => null);
  const view = mount();
  await act(async () => {});
  expect(screen.queryByText("Last import")).toBeNull();
  view.unmount();
  serve(() => "failed");
  mount();
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /^The import stopped before it finished/,
  );
  expect(route).not.toHaveBeenCalled();
});
it("leaves out the attachment size when there is nothing to count", async () => {
  serve(() => null, {
    archive_id: "synthetic-preview",
    report: {
      notes: 2,
      attachments: 0,
      attachment_bytes: 0,
      missing_links: 0,
    },
  });
  mount();
  fireEvent.change(screen.getByLabelText("Choose a Markdown ZIP"), {
    target: { files: [new File(["synthetic zip"], "vault.zip")] },
  });
  expect(await screen.findByText("2 notes and 0 attachments.")).toBeTruthy();
});
it("surfaces upload errors without enabling an import", async () => {
  serve(
    () => null,
    {
      code: "validation_failed",
      detail: "Choose a valid ZIP.",
    },
    {
      status: 422,
      headers: { "Content-Type": "application/problem+json" },
    },
  );
  mount();
  fireEvent.change(screen.getByLabelText("Choose a Markdown ZIP"), {
    target: { files: [new File(["invalid"], "bad.zip")] },
  });
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBeTruthy(),
  );
  expect(
    screen.queryByRole("button", { name: "Import these notes" }),
  ).toBeNull();
});

it("offers source-specific import instructions and previews Evernote omissions", async () => {
  const uploads = serve(() => null, {
    archive_id: "synthetic-enex",
    report: {
      notes: 1,
      attachments: 0,
      attachment_bytes: 0,
      missing_links: 0,
      unsupported_items: 1,
      planned: {
        created: 1,
        updated: 0,
        unchanged: 0,
        skipped_owner_edits: 0,
      },
    },
  });
  mount();
  fireEvent.change(screen.getByLabelText("Source format"), {
    target: { value: "evernote" },
  });
  expect(
    screen.getByText(/Changed Evernote notes import as new notes/),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Choose an Evernote ENEX file"), {
    target: { files: [new File(["synthetic enex"], "sample.enex")] },
  });
  await screen.findByText("Skipped unsupported items: 1.");
  expect(screen.getByText(/^New: 1/)).toBeTruthy();
  expect(uploads.mock.calls[0][0]).toBe(
    "/api/v1/plugins/markdown-import/upload?source_format=evernote",
  );
});
